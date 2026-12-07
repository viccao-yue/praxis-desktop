// OW-08 知识库材料辅助引用服务单测（issue-008）：真实存储栈 + KnowledgeService 桩。
// 覆盖验收：正常引用（search → KbCitation 绑定落新修订）、历史修订引用保持原样、
// 重复去重不落空修订、无授权拒绝（ow/kb-unauthorized）、跨组织掩码拒绝（ow/kb-not-found，
// 错误信息区分不存在与无权限）、知识库不可用明确失败（ow/knowledge-unavailable）、
// 检索失败透传（ow/kb-search-failed）、无命中不落空引用（ow/citation-no-match）、
// searchMaterials 只读、乐观并发与非法入参拒绝。无外部进程。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "citation");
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
const { OfficialWritingService, mapKnowledgeError, mapLibraryError, libraryHitToCitation } = await import(
  pathToFileURL(path.join(artifact, "service.js"))
);
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");

const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });
const CITE_A = Object.freeze({
  documentId: "doc-1", assetId: "asset-1", revisionId: "rev-1", chunkId: "chunk-1",
  name: "公文处理办法.md", location: "第三章", excerpt: "公文种类", score: 0.83,
});
const CITE_B = Object.freeze({
  documentId: "doc-2", assetId: "asset-2", revisionId: "rev-2", chunkId: "chunk-2",
  name: "应急预案.md", location: "第一节", excerpt: "值班要求", score: 0.77,
});

/**
 * KnowledgeService 桩（D17 公开契约面）：记录调用、按 kbId 返回候选或抛错。
 * 覆盖 search 一个方法即可——official-writing 只允许消费公开契约，桩即契约边界。
 */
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

/**
 * LibraryService 桩（P1-06 公开契约面，2026-11-02 资料库材料引用）：只覆盖
 * `search`——official-writing 只允许消费公开契约，桩即契约边界。
 */
class FakeLibrary {
  constructor({ results = [], errors = [] } = {}) {
    this.results = results;
    this.errors = errors;
    this.calls = [];
  }

  async search(actor, query, filters, signal) {
    this.calls.push({ actor: { ...actor }, query, filters, signal });
    const error = this.errors.shift();
    if (error !== undefined) throw error;
    return this.results;
  }
}

/** 资料库检索命中（`LibrarySearchHit` 契约形态：无 documentId/chunkId）。 */
const LIBRARY_HIT = Object.freeze({
  assetId: "lib-asset-1",
  revisionId: "lib-rev-1",
  nodeId: "lib-node-1",
  name: "汛期值班制度.docx",
  kind: "docx",
  source: "imported",
  updatedAt: "2026-11-01T08:00:00.000Z",
  folderPath: "我的资料 / 制度汇编",
  location: "第三章 值班安排",
  excerpt: "汛期实行24小时值班制。",
  score: 2,
});

async function boot(root, { knowledge, library } = {}) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root });
  await ctx.plugin(StorageDomain, { backend: "json" });
  await ctx.plugin(OfficialWritingService);
  if (knowledge !== undefined) {
    // Cordis provide 存提供方 fiber 的 store，裸读只沿祖先链可见——服务侧协作引用
    // 统一经 attachCollaborators 注入（生产路径由 index.ts 的 attach scope 完成）。
    ctx.provide("workdshKnowledge", knowledge);
    ctx.workdshOfficialWriting.attachCollaborators({ knowledge });
  }
  if (library !== undefined) {
    ctx.provide("workdshLibrary", library);
    ctx.workdshOfficialWriting.attachCollaborators({ library });
  }
  return { ctx, service: ctx.workdshOfficialWriting };
}

async function withService(run, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-cite-"));
  try {
    const { ctx, service } = await boot(path.join(root, "storage"), options);
    try {
      return await run(service, ctx);
    } finally {
      await ctx.fiber.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function codeOf(thrown) {
  return thrown?.code;
}

async function errorCode(promise) {
  return codeOf(await promise.then(() => null, (error) => error));
}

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

/** 建会 → 提纲 → 初稿（无引用），返回 { session, outline, draft }。 */
async function seedDraft(service) {
  const actor = { ...ACTOR };
  const session = await service.createSession(actor, { docType: "notice", subject: "汛期安全生产工作" });
  const outline = await service.proposeOutline(actor, session.id, OUTLINE);
  const draft = await service.generateDraft(actor, session.id, outline.id, NOTICE_BLOCKS, []);
  return { actor, session, outline, draft };
}

test("citeFrom 正常引用：search 全量绑定为 KbCitation，落新修订且正文逐字节不变（AC1）", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A, CITE_B]]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const before = draft;
    const controller = new AbortController();
    const result = await service.citeFrom(actor, draft.id, "kb-1", "值班值守 要求", { signal: controller.signal });
    assert.equal(result.added.length, 2, "两条候选全部新增");
    assert.deepEqual(
      result.added.map((citation) => [citation.documentId, citation.chunkId]),
      [["doc-1", "chunk-1"], ["doc-2", "chunk-2"]],
    );
    assert.equal(result.draft.revision, before.revision + 1, "引用绑定落新修订");
    assert.equal(result.draft.content, before.content, "正文逐字节不变");
    assert.equal(result.draft.citations.length, 2, "头修订携带合并后的引用");
    // 报告复检绑定新修订（runNormalization 复检在绑定修订上）。
    assert.equal(result.draft.normReport.draftRevision, result.draft.revision);
    // 检索走公开契约：actor 与 KbQuery（kbId/text/topK 缺省不伪造）原样透传。
    assert.equal(knowledge.calls.length, 1);
    assert.equal(knowledge.calls[0].actor.principalId, "user-1");
    assert.equal(knowledge.calls[0].actor.organizationId, "org-1");
    assert.deepEqual(knowledge.calls[0].query, { kbId: "kb-1", text: "值班值守 要求" });
    assert.equal(knowledge.calls[0].signal, controller.signal, "citeFrom 的 signal 选项透传到契约第三参");
  }, { knowledge });
});

test("citeFrom 编号顺延与去重：既有引用在前，重复候选不落空修订（AC2/AC 去重）", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A, CITE_B]]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    // 先经 bindCitations 绑定一条既有引用（模拟 ow_draft 阶段已带引用）。
    const first = await service.bindCitations(actor, draft.id, draft.revision, [CITE_A]);
    assert.equal(first.added.length, 1);
    // 再次检索到 A+B：A 重复、B 新增 → 仅 B 落修订，编号顺延为 2。
    const second = await service.citeFrom(actor, draft.id, "kb-1", "值班值守 要求");
    assert.deepEqual(second.added.map((citation) => citation.chunkId), ["chunk-2"], "重复候选不重复绑定");
    assert.equal(second.draft.revision, first.draft.revision + 1);
    assert.deepEqual(
      second.draft.citations.map((citation) => [citation.chunkId, citation.name]),
      [["chunk-1", "公文处理办法.md"], ["chunk-2", "应急预案.md"]],
      "既有引用沿用在前、新增在后，【引用N】序号稳定",
    );
    // 第三次全部重复：不产生空修订，返回当前头修订。
    const third = await service.citeFrom(actor, draft.id, "kb-1", "值班值守 要求");
    assert.equal(third.added.length, 0, "全部重复时新增为空");
    assert.equal(third.draft.revision, second.draft.revision, "不以空引用冒充新修订");
  }, { knowledge });
});

test("citeFrom 历史修订只读：引用随新修订追加，旧修订引用保持原样（AC2）", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A, CITE_B]]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const bound = await service.citeFrom(actor, draft.id, "kb-1", "值班值守 要求");
    const revisions = await service.listDraftRevisions(actor, draft.id);
    assert.equal(revisions.length, 2);
    const head = revisions[revisions.length - 1];
    assert.equal(head.revision, bound.draft.revision);
    assert.equal(head.citations.length, 2, "新修订携带引用");
    const older = revisions[0];
    assert.equal(older.revision, draft.revision);
    assert.deepEqual(older.citations, [], "历史修订引用保持原样（只追加）");
    assert.equal(older.content, head.content, "历史修订正文不被改写");
  }, { knowledge });
});

test("citeFrom 无授权拒绝：ow/kb-unauthorized，明确拒绝且不落修订（AC3）", async () => {
  const knowledge = new FakeKnowledge({ errors: new Map([["kb-1", kbError("KB_UNAUTHORIZED", "无权限")]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const error = await service.citeFrom(actor, draft.id, "kb-1", "值班值守").then(() => null, (e) => e);
    assert.equal(error.code, "ow/kb-unauthorized");
    assert.match(error.message, /无访问权限/);
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision, "拒绝时不落新修订");
    assert.deepEqual(head.citations, [], "拒绝时不返回引用冒充成功");
  }, { knowledge });
});

test("citeFrom 跨组织掩码拒绝：KB_NOT_FOUND → ow/kb-not-found，错误信息区分不存在与无权限（AC4）", async () => {
  const knowledge = new FakeKnowledge({ errors: new Map([["kb-x", kbError("KB_NOT_FOUND", "知识库不存在")]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const error = await service.citeFrom(actor, draft.id, "kb-x", "值班值守").then(() => null, (e) => e);
    assert.equal(error.code, "ow/kb-not-found");
    assert.match(error.message, /不存在或对当前主体不可见/);
    assert.match(error.message, /跨组织访问按不存在拒绝/);
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision);
  }, { knowledge });
});

test("citeFrom 知识库不可用明确失败：ow/knowledge-unavailable，无匿名兜底（AC4/AC7）", async () => {
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const error = await service.citeFrom(actor, draft.id, "kb-1", "值班值守").then(() => null, (e) => e);
    assert.equal(error.code, "ow/knowledge-unavailable");
    assert.match(error.message, /workdshKnowledge 未装配/);
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision);
  });
});

test("citeFrom 检索失败透传：KB_RETRIEVAL_UNAVAILABLE → ow/kb-search-failed（附原始码）", async () => {
  const knowledge = new FakeKnowledge({
    errors: new Map([["kb-1", kbError("KB_RETRIEVAL_UNAVAILABLE", "检索引擎不可用")]]),
  });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const error = await service.citeFrom(actor, draft.id, "kb-1", "值班值守").then(() => null, (e) => e);
    assert.equal(error.code, "ow/kb-search-failed");
    assert.match(error.message, /检索引擎不可用/);
    assert.deepEqual(error.details, { kbId: "kb-1", knowledgeCode: "KB_RETRIEVAL_UNAVAILABLE" });
  }, { knowledge });
});

test("citeFrom 无命中明确失败：ow/citation-no-match，不落空引用修订（AC3/AC7）", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", []]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const error = await service.citeFrom(actor, draft.id, "kb-1", "不相关问题").then(() => null, (e) => e);
    assert.equal(error.code, "ow/citation-no-match");
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision);
    assert.deepEqual(head.citations, []);
  }, { knowledge });
});

test("searchMaterials 只读取候选：不落修订；空 kbId/query 以 ow/citation-invalid 拒绝", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A]]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const controller = new AbortController();
    const candidates = await service.searchMaterials(actor, "kb-1", "值班值守", 3, controller.signal);
    assert.deepEqual(candidates, [CITE_A]);
    assert.deepEqual(knowledge.calls[0].query, { kbId: "kb-1", text: "值班值守", topK: 3 }, "topK 透传契约");
    assert.equal(knowledge.calls[0].signal, controller.signal, "signal 透传契约第三参");
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision, "只读不落修订");
    assert.equal(await errorCode(service.searchMaterials(actor, "", "q")), "ow/citation-invalid");
    assert.equal(await errorCode(service.searchMaterials(actor, "kb-1", "   ")), "ow/citation-invalid");
    assert.equal(await errorCode(service.searchMaterials(actor, "kb-1", "q", 0)), "ow/citation-invalid");
  }, { knowledge });
});

test("bindCitations 乐观并发与非法入参：修订冲突 / 空数组 / 非法引用结构拒绝", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A]]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    assert.equal(await errorCode(service.bindCitations(actor, draft.id, draft.revision + 5, [CITE_A])), "ow/revision-conflict");
    assert.equal(await errorCode(service.bindCitations(actor, draft.id, draft.revision, [])), "ow/citation-invalid");
    assert.equal(
      await errorCode(service.bindCitations(actor, draft.id, draft.revision, [{ ...CITE_A, chunkId: "" }])),
      "ow/citation-invalid",
      "非法引用结构拒绝（chunkId 必填）",
    );
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision, "全部拒绝路径均不落修订");
  }, { knowledge });
});

test("bindCitations 非数组/普通字符串入参拒绝；新增引用字段深拷贝不串改", async () => {
  const knowledge = new FakeKnowledge({ results: new Map([["kb-1", [CITE_A]]]) });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    assert.equal(await errorCode(service.bindCitations(actor, draft.id, draft.revision, "nope")), "ow/citation-invalid");
    const result = await service.bindCitations(actor, draft.id, draft.revision, [CITE_A]);
    result.added[0].name = "篡改";
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.citations[0].name, "公文处理办法.md", "返回值不串改存储态");
  }, { knowledge });
});

test("mapKnowledgeError：非 KB 前缀未知错误归 ow/kb-search-failed；普通错误不带 knowledgeCode", async () => {
  const unknown = mapKnowledgeError(Object.assign(new Error("boom"), { code: "OTHER" }), "kb-1");
  assert.equal(unknown.code, "ow/kb-search-failed");
  assert.deepEqual(unknown.details, { kbId: "kb-1" });
  const plain = mapKnowledgeError(new Error("boom"), "kb-1");
  assert.equal(plain.code, "ow/kb-search-failed");
  assert.equal(plain.details.knowledgeCode, undefined);
});

// ---- 资料库材料引用（2026-11-02：除知识库外还可引用资料库） ---------------------

test("libraryHitToCitation：字段语义映射（documentId=nodeId、chunkId=revisionId）与 score 归一", () => {
  assert.deepEqual(libraryHitToCitation(LIBRARY_HIT), {
    documentId: "lib-node-1",
    assetId: "lib-asset-1",
    revisionId: "lib-rev-1",
    chunkId: "lib-rev-1",
    name: "汛期值班制度.docx",
    location: "第三章 值班安排",
    excerpt: "汛期实行24小时值班制。",
    score: 1,
  });
  // 无标题位置 → 回退目录路径；正文命中 1 → 0.6；空检索词 0 → 0。
  const fallback = libraryHitToCitation({ ...LIBRARY_HIT, location: undefined, score: 1 });
  assert.equal(fallback.location, "我的资料 / 制度汇编");
  assert.equal(fallback.score, 0.6);
  const blank = libraryHitToCitation({ ...LIBRARY_HIT, location: "", score: 0 });
  assert.equal(blank.location, "我的资料 / 制度汇编");
  assert.equal(blank.score, 0);
});

test("searchLibraryMaterials 只读取候选：命中映射为 KbCitation，不落修订；空检索词拒绝", async () => {
  const library = new FakeLibrary({ results: [LIBRARY_HIT] });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const controller = new AbortController();
    const candidates = await service.searchLibraryMaterials(actor, "值班制度", controller.signal);
    assert.deepEqual(candidates, [libraryHitToCitation(LIBRARY_HIT)], "候选与知识库同形");
    assert.equal(library.calls[0].query, "值班制度", "检索词透传契约");
    assert.deepEqual(library.calls[0].filters, {}, "空过滤条件（当前主体可见全库）");
    assert.equal(library.calls[0].signal, controller.signal, "signal 透传契约第四参");
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision, "只读不落修订");
    assert.equal(await errorCode(service.searchLibraryMaterials(actor, "   ")), "ow/citation-invalid");
  }, { library });
});

test("资料库候选可直接绑定：与知识库引用共用 bindCitations 去重与【引用N】链路", async () => {
  const library = new FakeLibrary({ results: [LIBRARY_HIT] });
  await withService(async (service) => {
    const { actor, draft } = await seedDraft(service);
    const candidates = await service.searchLibraryMaterials(actor, "值班制度");
    const bound = await service.bindCitations(actor, draft.id, draft.revision, candidates);
    assert.equal(bound.added.length, 1);
    assert.equal(bound.added[0].documentId, "lib-node-1");
    const head = await service.getDraft(actor, draft.id);
    assert.equal(head.revision, draft.revision + 1, "绑定落新修订");
    assert.equal(head.citations.length, 1);
    // 同来源重复绑定不落空修订（去重键 documentId|revisionId|chunkId）。
    const again = await service.bindCitations(actor, head.id, head.revision, candidates);
    assert.deepEqual(again.added, []);
    assert.equal((await service.getDraft(actor, head.id)).revision, head.revision);
  }, { library });
});

test("资料库不可用/检索失败：明确领域码，不静默返回空候选", async () => {
  await withService(async (service) => {
    const { actor } = await seedDraft(service);
    assert.equal(await errorCode(service.searchLibraryMaterials(actor, "值班")), "ow/library-unavailable");
  });
  const failing = new FakeLibrary({ errors: [new Error("library/unavailable: 存储不可用")] });
  await withService(async (service) => {
    const { actor } = await seedDraft(service);
    assert.equal(await errorCode(service.searchLibraryMaterials(actor, "值班")), "ow/library-unavailable");
  }, { library: failing });
});

test("mapLibraryError：library/* 前缀映射为可区分领域码，未知错误归 ow/library-search-failed", () => {
  const notFound = mapLibraryError(new Error("library/not-found: 节点不存在"), "asset-9");
  assert.equal(notFound.code, "ow/library-not-found");
  assert.deepEqual(notFound.details, { assetId: "asset-9", libraryCode: "library/not-found" });
  assert.equal(mapLibraryError(new Error("library/disabled: 已停用")).code, "ow/library-disabled");
  assert.equal(mapLibraryError(new Error("library/unavailable: 不可用")).code, "ow/library-unavailable");
  const unknown = mapLibraryError(new Error("library/quota-exceeded: 超限"));
  assert.equal(unknown.code, "ow/library-search-failed");
  assert.deepEqual(unknown.details, { libraryCode: "library/quota-exceeded" });
  const plain = mapLibraryError(new Error("boom"));
  assert.equal(plain.code, "ow/library-search-failed");
  assert.equal(plain.details.libraryCode, undefined, "非 library/* 错误不带 libraryCode");
});
