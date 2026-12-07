// OW-08 多库合并检索单测（M2 优化二）：真实存储栈 + KnowledgeService 桩。
//
// 覆盖 §8 要求的三条：多 kbIds 并发合并去重、按 score 降序、单库失败降级
// （失败库随结果带回，其余库照常返回）。也覆盖「全部库失败才抛」与非法入参。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "multi-kb");
rmSync(artifact, { recursive: true, force: true });

await build({
  entryPoints: { service: path.join(packageRoot, "src/services/official-writing-service.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const { OfficialWritingService } = await import(pathToFileURL(path.join(artifact, "service.js")));
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");

const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });

const cite = (over = {}) => ({
  documentId: over.documentId ?? "doc-1",
  assetId: over.assetId ?? "asset-1",
  revisionId: over.revisionId ?? "rev-1",
  chunkId: over.chunkId ?? "chunk-1",
  name: over.name ?? "公文处理办法.md",
  excerpt: over.excerpt ?? "公文种类",
  score: over.score ?? 0.5,
  ...(over.location === undefined ? {} : { location: over.location }),
});

/**
 * KnowledgeService 桩：按 kbId 返回候选或抛错，并把每次检索的 kbId 记下来
 * （并发是否真的发出去了要看这个）。
 */
class FakeKnowledge {
  constructor({ results = new Map(), errors = new Map(), bases = [] } = {}) {
    this.results = results;
    this.errors = errors;
    this.bases = bases;
    this.calls = [];
  }

  async search(actor, query) {
    this.calls.push(query.kbId);
    const error = this.errors.get(query.kbId);
    if (error !== undefined) throw error;
    return this.results.get(query.kbId) ?? [];
  }

  async summarizeBases() {
    return this.bases;
  }
}

async function withService(knowledge, run) {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-multikb-"));
  const ctx = new Context();
  try {
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: path.join(root, "storage") });
    await ctx.plugin(StorageDomain, { backend: "json" });
    await ctx.plugin(OfficialWritingService);
    ctx.provide("workdshKnowledge", knowledge);
    ctx.workdshOfficialWriting.attachCollaborators({ knowledge });
    return await run(ctx.workdshOfficialWriting);
  } finally {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

// summarizeBases 的契约形态：只有 active 库可选材料，因此桩里也必须带 status。
const BASES = [
  { id: "kb-a", title: "制度库", documentCount: 3, status: "active" },
  { id: "kb-b", title: "预案库", documentCount: 2, status: "active" },
  { id: "kb-c", title: "坏库", documentCount: 1, status: "active" },
];

test("多库并发检索：每个库都被问到，结果按 score 降序合并", async () => {
  const knowledge = new FakeKnowledge({
    results: new Map([
      ["kb-a", [cite({ chunkId: "a1", score: 0.4 })]],
      ["kb-b", [cite({ chunkId: "b1", documentId: "doc-2", assetId: "asset-2", revisionId: "rev-2", score: 0.9 })]],
    ]),
    bases: BASES,
  });
  await withService(knowledge, async (service) => {
    const result = await service.searchMaterialsAcross(ACTOR, ["kb-a", "kb-b"], "值班值守");
    assert.deepEqual(knowledge.calls.sort(), ["kb-a", "kb-b"], "两个库都发了检索");
    assert.deepEqual(result.citations.map((item) => item.chunkId), ["b1", "a1"], "按 score 降序");
    assert.equal(result.citations[0].score, 0.9);
    assert.deepEqual(result.failures, []);
  });
});

test("跨库合并去重：同一份材料只留分数最高的一条，并保留来源库", async () => {
  const same = { documentId: "doc-x", assetId: "asset-x", revisionId: "rev-x", chunkId: "chunk-x" };
  const knowledge = new FakeKnowledge({
    results: new Map([
      ["kb-a", [cite({ ...same, score: 0.3 })]],
      ["kb-b", [cite({ ...same, score: 0.8 })]],
    ]),
    bases: BASES,
  });
  await withService(knowledge, async (service) => {
    const result = await service.searchMaterialsAcross(ACTOR, ["kb-a", "kb-b"], "值班值守");
    assert.equal(result.citations.length, 1, "同一 documentId|revisionId|chunkId 只留一条");
    assert.equal(result.citations[0].score, 0.8, "保留高分那条");
    assert.equal(result.citations[0].kbId, "kb-b");
    assert.equal(result.citations[0].kbTitle, "预案库", "卡片要能标注所属知识库名称");
  });
});

test("单库失败降级：失败库记入 failures，其余库的候选照常返回", async () => {
  const knowledge = new FakeKnowledge({
    results: new Map([["kb-a", [cite({ chunkId: "a1", score: 0.5 })]]]),
    errors: new Map([["kb-c", Object.assign(new Error("检索引擎不可用"), { code: "KB_RETRIEVAL_UNAVAILABLE" })]]),
    bases: BASES,
  });
  await withService(knowledge, async (service) => {
    const result = await service.searchMaterialsAcross(ACTOR, ["kb-a", "kb-c"], "值班值守");
    assert.deepEqual(result.citations.map((item) => item.chunkId), ["a1"], "好库的候选不受影响");
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].kbId, "kb-c");
    assert.equal(result.failures[0].title, "坏库", "失败提示带库名");
    assert.match(result.failures[0].message, /检索引擎不可用/);
  });
});

test("全部库失败时才抛错，且保留知识库侧的领域码", async () => {
  const knowledge = new FakeKnowledge({
    errors: new Map([
      ["kb-a", Object.assign(new Error("不可用"), { code: "KB_RETRIEVAL_UNAVAILABLE" })],
    ]),
    bases: BASES,
  });
  // 单库入口把失败原样抛出：错误码是知识库映射后的 ow/kb-search-failed。
  await withService(knowledge, async (service) => {
    const thrown = await service.searchMaterials(ACTOR, "kb-a", "值班值守").then(() => null, (error) => error);
    assert.equal(thrown.code, "ow/kb-search-failed");
    const acrossThrown = await service.searchMaterialsAcross(ACTOR, ["kb-a"], "值班值守").then(() => null, (error) => error);
    assert.equal(acrossThrown.code, "ow/kb-search-failed", "全挂时抛原始错误，不吞成空列表");
  });
});

test("非法入参：空库列表 / 空检索词 / topK 非法都以 ow/citation-invalid 拒绝", async () => {
  const knowledge = new FakeKnowledge({ bases: BASES });
  await withService(knowledge, async (service) => {
    const code = async (promise) => (await promise.then(() => null, (error) => error))?.code;
    assert.equal(await code(service.searchMaterialsAcross(ACTOR, [], "q")), "ow/citation-invalid");
    assert.equal(await code(service.searchMaterialsAcross(ACTOR, ["  "], "q")), "ow/citation-invalid");
    assert.equal(await code(service.searchMaterialsAcross(ACTOR, ["kb-a"], "  ")), "ow/citation-invalid");
    assert.equal(await code(service.searchMaterialsAcross(ACTOR, ["kb-a"], "q", { topK: 0 })), "ow/citation-invalid");
  });
});

test("重复 kbId 只检索一次（去重后再并发）", async () => {
  const knowledge = new FakeKnowledge({
    results: new Map([["kb-a", [cite({ chunkId: "a1", score: 0.5 })]]]),
    bases: BASES,
  });
  await withService(knowledge, async (service) => {
    const result = await service.searchMaterialsAcross(ACTOR, ["kb-a", "kb-a"], "值班值守");
    assert.deepEqual(knowledge.calls, ["kb-a"], "同一个库不会被打两次");
    assert.equal(result.citations.length, 1);
  });
});
