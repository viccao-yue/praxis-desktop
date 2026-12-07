// OW-08 引用工具单测（issue-008）：ow_cite 检索候选 / 绑定两模式。
// 覆盖验收：候选编号顺延且只读不落修订、绑定落新修订（正文不变）、重复不落空修订、
// 无授权拒绝透传（ow/kb-unauthorized）、知识库不可用明确失败、缺参与修订缺失拒绝。
// 沿用 ocr/ow 工具测试守卫：工具只经 ctx.tools 注册进入 prompt 组装。无外部进程。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "ow-cite");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: {
    tools: path.join(packageRoot, "src/tools/ow-tools.ts"),
    service: path.join(packageRoot, "src/services/official-writing-service.ts"),
  },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const { registerOwTools, OW_TOOL_NAMES } = await import(pathToFileURL(path.join(artifact, "tools.js")));
const { OfficialWritingService } = await import(pathToFileURL(path.join(artifact, "service.js")));
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");
const Tools = (await import("@deepseek-ai/dsh-tools")).default;

const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });

const identity = {
  async resolve(input) {
    return { ...ACTOR, sessionId: input?.sessionId };
  },
};

const CITE_A = Object.freeze({
  documentId: "doc-1", assetId: "asset-1", revisionId: "rev-1", chunkId: "chunk-1",
  name: "公文处理办法.md", location: "第三章", excerpt: "公文种类", score: 0.83,
});
const CITE_B = Object.freeze({
  documentId: "doc-2", assetId: "asset-2", revisionId: "rev-2", chunkId: "chunk-2",
  name: "应急预案.md", location: "第一节", excerpt: "值班要求", score: 0.77,
});

/** KnowledgeService 桩（公开契约面）：可配置候选/错误，记录调用。 */
class FakeKnowledge {
  constructor({ results = new Map(), errors = new Map() } = {}) {
    this.results = results;
    this.errors = errors;
    this.calls = [];
  }

  async search(actor, query, signal) {
    this.calls.push({ actor: { ...actor }, query: { ...query }, signal });
    const error = this.errors.get(query.kbId);
    if (error !== undefined) throw error;
    return this.results.get(query.kbId) ?? [];
  }
}

function kbError(code, message) {
  return Object.assign(new Error(message ?? `kb error ${code}`), { code });
}

async function boot(root, { knowledge } = {}) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root });
  await ctx.plugin(StorageDomain, { backend: "json" });
  // 治理栈可选化：identity 桩必须在服务 init 之前 provide（装配期 reflect 快照判定模式）。
  ctx.provide("workdshIdentity", identity);
  await ctx.plugin(OfficialWritingService);
  if (knowledge !== undefined) {
    // 协作引用经 attachCollaborators 注入（生产路径由 index.ts 的 attach scope 完成；
    // Cordis 兄弟作用域服务裸读不可见）。
    ctx.provide("workdshKnowledge", knowledge);
    ctx.workdshOfficialWriting.attachCollaborators({ knowledge });
  }
  const sections = new Map();
  ctx.provide("systemPrompt", {
    tools() {},
    section(value) {
      sections.set(value.name, value);
      return () => sections.delete(value.name);
    },
    getSectionOrder() {
      return 0;
    },
  });
  await ctx.plugin(Tools);
  await ctx.plugin({
    name: "workdsh-ow-cite-tools",
    inject: ["tools", "workdshOfficialWriting"],
    apply(tools) {
      registerOwTools(tools);
    },
  });
  return { ctx, sections };
}

async function withTools(run, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-cite-tool-"));
  let h;
  try {
    h = await boot(path.join(root, "storage"), options);
    return await run(h);
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

const exec = (sessionId = "ow-cite-session") => ({
  agent: { id: sessionId },
  signal: new AbortController().signal,
  callId: "ow-cite-test-call",
});

const OUTLINE = [
  { title: "标题", points: ["关于加强汛期安全生产工作的通知"] },
  { title: "主送机关", points: ["各成员单位"] },
  { title: "通知事项", points: ["自查要求", "隐患上报", "值班值守"] },
  { title: "落款", points: ["某某市应急管理局", "2026年10月25日"] },
];

const NOTICE_BLOCKS = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "heading", text: "一、总体要求", level: 1 },
  { kind: "paragraph", text: "坚持人民至上、生命至上，压实属地管理责任。" },
  { kind: "heading", text: "二、具体安排", level: 1 },
  { kind: "heading", text: "（一）值班值守。", level: 2 },
  { kind: "paragraph", text: "实行24小时值班值守，重大隐患即刻上报。" },
  { kind: "attachment", text: "附件：汛期值班表" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

async function seedDraft(ctx) {
  const service = ctx.workdshOfficialWriting;
  const actor = { ...ACTOR };
  const session = await service.createSession(actor, { docType: "notice", subject: "汛期安全生产工作" });
  const outline = await service.proposeOutline(actor, session.id, OUTLINE);
  const draft = await service.generateDraft(actor, session.id, outline.id, NOTICE_BLOCKS, []);
  return { service, actor, session, draft };
}

async function errorCode(promise) {
  return (await promise.then(() => null, (error) => error))?.code;
}

test("ow_cite 已注册（OW_TOOL_NAMES 六工具），不注入 systemPrompt section", async () => {
  await withTools(async ({ ctx, sections }) => {
    assert.ok(OW_TOOL_NAMES.includes("ow_cite"));
    for (const name of OW_TOOL_NAMES) assert.ok(ctx.tools.get(name), `${name} 必须已注册`);
    assert.equal(sections.size, 0, "工具必须只经 ctx.tools 进入 prompt 组装");
  });
});

test("ow_cite 检索候选：编号顺延、只读不落修订、透传 KbQuery 与 signal（AC1/AC5）", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A, CITE_B]]]) });
  await withTools(async ({ ctx }) => {
    const { actor, draft } = await seedDraft(ctx);
    const call = exec();
    const result = await ctx.tools
      .get("ow_cite")
      .execute({ draft_id: draft.id, kb_id: "kb-1", query: "值班值守 要求", top_k: 5 }, call);
    assert.equal(result.mode, "candidates");
    assert.equal(result.revision, draft.revision, "只读不落修订");
    assert.equal(result.existing_count, 0);
    assert.deepEqual(
      result.candidates.map((candidate) => [candidate.number, candidate.documentId, candidate.chunkId]),
      [[1, "doc-1", "chunk-1"], [2, "doc-2", "chunk-2"]],
      "候选带【引用N】整体序号，字段与 KbCitation 契约同形（可原样回传绑定）",
    );
    assert.equal(result.candidates[0].excerpt, "公文种类");
    assert.equal(result.candidates[0].score, 0.83);
    assert.deepEqual(knowledge.calls[0].query, { kbId: "kb-1", text: "值班值守 要求", topK: 5 }, "topK 透传契约");
    assert.equal(knowledge.calls[0].signal, call.signal, "取消信号透传契约第三参（检索可中断）");
    const head = await ctx.workdshOfficialWriting.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision);
    assert.deepEqual(head.citations, []);
  }, { knowledge });
});

test("ow_cite 绑定：回传候选对象 + expected_revision 落新修订，正文不变（AC1/AC2/AC6）", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A, CITE_B]]]) });
  await withTools(async ({ ctx }) => {
    const { actor, draft } = await seedDraft(ctx);
    const candidates = await ctx.tools
      .get("ow_cite")
      .execute({ draft_id: draft.id, kb_id: "kb-1", query: "值班值守" }, exec());
    // 只绑定第二个候选（选择式绑定，不回传第一个）。
    const bound = await ctx.tools.get("ow_cite").execute(
      { draft_id: draft.id, expected_revision: candidates.revision, citations: [candidates.candidates[1]] },
      exec(),
    );
    assert.equal(bound.mode, "bound");
    assert.equal(bound.revision, candidates.revision + 1, "绑定落新修订");
    assert.equal(bound.added.length, 1);
    // 只绑定第二个候选时，它在引用数组中的序号按「既有引用数 + 本次绑定顺序」重排为 1
    // （prepare 的候选序号是全选预排；绑定回执的 N 才是正文【引用N】的权威序号）。
    assert.equal(bound.added[0].number, 1);
    assert.equal(bound.added[0].name, "应急预案.md");
    assert.equal(bound.draft.content, draft.content, "正文逐字节不变");
    assert.equal(bound.draft.citation_count, 1, "工具层 DTO 携带引用计数");
    assert.equal(bound.draft.norm_report.draft_revision, bound.revision, "报告复检绑定新修订");
    // 引用明细经服务端回读（同一业务服务）：头修订携带绑定引用。
    const head = await ctx.workdshOfficialWriting.getDraft(actor, draft.id);
    assert.equal(head.citations.length, 1);
    assert.equal(head.citations[0].chunkId, "chunk-2");
  }, { knowledge });
});

test("ow_cite 绑定全部重复：不落空修订，duplicate_count 如实返回", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A, CITE_B]]]) });
  await withTools(async ({ ctx }) => {
    const { draft } = await seedDraft(ctx);
    const candidates = await ctx.tools
      .get("ow_cite")
      .execute({ draft_id: draft.id, kb_id: "kb-1", query: "值班值守" }, exec());
    const first = await ctx.tools.get("ow_cite").execute(
      { draft_id: draft.id, expected_revision: candidates.revision, citations: candidates.candidates },
      exec(),
    );
    assert.equal(first.added.length, 2);
    const second = await ctx.tools.get("ow_cite").execute(
      { draft_id: draft.id, expected_revision: first.revision, citations: candidates.candidates },
      exec(),
    );
    assert.equal(second.added.length, 0, "重复候选不重复绑定");
    assert.equal(second.revision, first.revision, "不落空修订");
    assert.equal(second.duplicate_count, 2);
  }, { knowledge });
});

test("ow_cite 无授权拒绝透传：ow/kb-unauthorized 明确报错，不返回空候选（AC3）", async () => {
  const knowledge = new FakeKnowledge({ errors: new Map([["kb-1", kbError("KB_UNAUTHORIZED", "无权限")]]) });
  await withTools(async ({ ctx }) => {
    const { draft } = await seedDraft(ctx);
    const code = await errorCode(
      ctx.tools.get("ow_cite").execute({ draft_id: draft.id, kb_id: "kb-1", query: "值班值守" }, exec()),
    );
    assert.equal(code, "ow/kb-unauthorized");
  }, { knowledge });
});

test("ow_cite 知识库不可用明确失败：ow/knowledge-unavailable，无匿名兜底（AC4/AC7）", async () => {
  await withTools(async ({ ctx }) => {
    const { draft } = await seedDraft(ctx);
    const code = await errorCode(
      ctx.tools.get("ow_cite").execute({ draft_id: draft.id, kb_id: "kb-1", query: "值班值守" }, exec()),
    );
    assert.equal(code, "ow/knowledge-unavailable");
  });
});

test("ow_cite 缺参拒绝：无 kb_id/query 且无 citations、绑定缺 expected_revision 均拒绝", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A]]]) });
  await withTools(async ({ ctx }) => {
    const { draft } = await seedDraft(ctx);
    const cite = ctx.tools.get("ow_cite");
    await assert.rejects(cite.execute({ draft_id: draft.id }, exec()), /ow\/cite-args-required/, "无 kb_id/query 且无 citations 拒绝");
    await assert.rejects(
      cite.execute({ draft_id: draft.id, citations: [{ ...CITE_A }] }, exec()),
      /ow\/revision-required/,
      "绑定缺 expected_revision 拒绝",
    );
  }, { knowledge });
});
