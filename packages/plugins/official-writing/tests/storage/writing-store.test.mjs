// OW-05 存储域单测（issue-005）：真实 Storage + JSON backend + StorageDomain 栈，
// 覆盖验收条件——对象创建/读取、修订只追加与单调递增、跨组织默认拒绝、伪造
// actor 拒绝、sessionId 外键式绑定校验、重启持久化（effect 拥有 close）。
// esbuild 打包插件源（node_modules 全部 external，保证 cordis/存储栈单一模块身份）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "storage");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { storage: path.join(packageRoot, "src/storage/index.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const {
  OfficialWritingError,
  WritingStore,
  citationBindingRecordSchema,
  citationKey,
  draftKey,
  draftRecordSchema,
  openOfficialWritingDomain,
  recordKey,
  sessionInputRecordSchema,
  sessionKey,
  taskKey,
  writingRecordSchema,
  writingSessionRecordSchema,
  writingTaskRecordSchema,
} = await import(pathToFileURL(path.join(artifact, "storage.js")));
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");

const TS = "2026-10-25T00:00:00.000Z";
const OWNER = Object.freeze({ organizationId: "org-1", ownerPrincipalId: "user-1", scope: "personal" });
const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });
const ACTOR_PEER = Object.freeze({ principalId: "user-2", organizationId: "org-1", requestId: "req-2", resolvedBy: "test-host" });
const ACTOR_ORG2 = Object.freeze({ principalId: "user-3", organizationId: "org-2", requestId: "req-3", resolvedBy: "test-host" });
const CITE = Object.freeze({
  documentId: "doc-1",
  assetId: "asset-1",
  revisionId: "rev-1",
  chunkId: "chunk-1",
  name: "公文处理办法.md",
  location: "第三章",
  excerpt: "公文种类",
  score: 0.83,
});
const SECTIONS = [{ title: "概述", points: ["背景", "目标"] }];

async function boot(storageRoot) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root: storageRoot });
  await ctx.plugin(StorageDomain, { backend: "json" });
  const domain = await openOfficialWritingDomain(ctx);
  const store = new WritingStore(domain);
  return { ctx, domain, store };
}

function codeOf(thrown) {
  return thrown instanceof OfficialWritingError ? thrown.code : thrown?.code;
}

// 便捷断言：把「调用被拒绝」规约为错误码比较。
async function errorCode(promise) {
  return codeOf(await promise.then(() => null, (error) => error));
}

test("createSession：属主由服务端从 ActorContext 派生（拒绝调用方伪造），读取回环一致", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { ctx, store } = await boot(path.join(root, "storage"));
    const session = await store.createSession(ACTOR, { docType: "report", subject: "  关于2026年度工作总结的报告  " });
    assert.deepEqual({ ...session.owner }, { ...OWNER }, "owner 必须等于 actor 的组织/主体，scope=personal");
    assert.equal(session.docType, "report");
    assert.equal(session.subject, "关于2026年度工作总结的报告");
    assert.equal(session.currentDraftId, undefined, "未生成草稿时不得伪造 currentDraftId");
    assert.deepEqual(await store.getSession(ACTOR, session.id), session);
    assert.deepEqual(await store.listSessions(ACTOR), [session]);
    assert.equal(await errorCode(store.getSession(ACTOR, "ow-session-missing")), "ow/session-not-found");
    await ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("伪造 ActorContext（客户端/模型拼装）在结构守卫处拒绝：governance/invalid-context", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { ctx, store } = await boot(path.join(root, "storage"));
    const forged = [
      undefined,
      null,
      "user-1",
      {},
      { ...ACTOR, principalId: "" },
      { ...ACTOR, organizationId: "" },
      { ...ACTOR, requestId: "" },
      { ...ACTOR, resolvedBy: "" },
    ];
    for (const actor of forged) {
      assert.equal(await errorCode(store.createSession(actor, { docType: "report", subject: "主题" })), "governance/invalid-context");
    }
    await ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("跨组织默认拒绝（ow/unauthorized）：读写全部拦截，枚举只过滤不泄漏", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { ctx, store } = await boot(path.join(root, "storage"));
    const session = await store.createSession(ACTOR, { docType: "notice", subject: "关于召开会议的通知" });
    const outline = await store.createOutline(ACTOR, session.id, SECTIONS);
    const draft = await store.createDraft(ACTOR, session.id, { content: "# 通知\n正文", citations: [CITE] });

    assert.equal(await errorCode(store.getSession(ACTOR_ORG2, session.id)), "ow/unauthorized", "跨组织读取必须大声拒绝");
    assert.equal(await errorCode(store.createOutline(ACTOR_ORG2, session.id, SECTIONS)), "ow/unauthorized");
    assert.equal(await errorCode(store.createDraft(ACTOR_ORG2, session.id, { content: "x" })), "ow/unauthorized");
    assert.equal(await errorCode(store.getOutline(ACTOR_ORG2, outline.id)), "ow/unauthorized");
    assert.equal(await errorCode(store.getDraft(ACTOR_ORG2, draft.id)), "ow/unauthorized");
    assert.equal(await errorCode(store.appendDraftRevision(ACTOR_ORG2, draft.id, 1, { content: "x" })), "ow/unauthorized");
    assert.equal(await errorCode(store.listOutlines(ACTOR_ORG2, session.id)), "ow/unauthorized");
    assert.equal(await errorCode(store.listDrafts(ACTOR_ORG2, session.id)), "ow/unauthorized");
    assert.equal(await errorCode(store.listCitations(ACTOR_ORG2, draft.id)), "ow/unauthorized");
    assert.equal(await errorCode(store.checkSessionBinding(ACTOR_ORG2, session.id)), "ow/unauthorized");
    // 枚举过滤：组织 2 的 listSessions 为空且不抛错。
    assert.deepEqual(await store.listSessions(ACTOR_ORG2), []);

    // 同组织其他主体：personal scope 仅属主可访问（同样的掩码与过滤纪律）。
    assert.equal(await errorCode(store.getSession(ACTOR_PEER, session.id)), "ow/unauthorized");
    assert.deepEqual(await store.listSessions(ACTOR_PEER), []);
    await ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("提纲/草稿/引用：sessionId 外键式约束 + 会话绑定自动接线", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { ctx, store } = await boot(path.join(root, "storage"));
    const session = await store.createSession(ACTOR, { docType: "report", subject: "年度报告" });
    const outline = await store.createOutline(ACTOR, session.id, SECTIONS);
    assert.equal(outline.sessionId, session.id);
    assert.deepEqual(outline.sections, SECTIONS);
    assert.equal(await errorCode(store.createOutline(ACTOR, "ow-session-missing", SECTIONS)), "ow/session-not-found");

    const draft = await store.createDraft(ACTOR, session.id, {
      content: "# 第一稿\n正文",
      citations: [CITE],
      normReport: { issues: [{ rule: "CHK-C001", severity: "error", message: "缺文头", fixable: true }] },
    });
    assert.equal(draft.number, 1, "首稿稿号为 1");
    assert.equal(draft.revision, 1);
    assert.deepEqual(draft.citations, [CITE]);
    assert.equal(draft.normReport.draftId, draft.id);
    assert.equal(draft.normReport.draftRevision, 1, "报告必须与草稿修订绑定");
    // currentDraftId 自动指向新稿（binding 接线）。
    assert.equal((await store.getSession(ACTOR, session.id)).currentDraftId, draft.id);
    // 引用绑定落库可查。
    const bindings = await store.listCitations(ACTOR, draft.id);
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].draftId, draft.id);
    assert.equal(bindings[0].draftRevision, 1);
    assert.deepEqual(bindings[0].citation, CITE);
    // 绑定一致性报告。
    assert.deepEqual(await store.checkSessionBinding(ACTOR, session.id), {
      sessionId: session.id,
      outlineCount: 1,
      draftCount: 1,
      citationCount: 1,
      currentDraftId: draft.id,
    });
    await ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("修订纪律：只追加不改写、revision 单调递增、过期基线冲突、历史修订保留", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { ctx, store } = await boot(path.join(root, "storage"));
    const session = await store.createSession(ACTOR, { docType: "report", subject: "年度报告" });
    const first = await store.createDraft(ACTOR, session.id, { content: "第一版" });

    const second = await store.appendDraftRevision(ACTOR, first.id, 1, { content: "第二版", citations: [CITE] });
    assert.equal(second.id, first.id, "同一草稿对象");
    assert.equal(second.number, first.number, "稿号随草稿固定");
    assert.equal(second.revision, 2, "修订号服务端计算 head+1");

    // 历史修订不可变：r1 内容原样保留（append-only 证明）。
    const r1 = await store.getDraft(ACTOR, first.id, 1);
    assert.equal(r1.content, "第一版");
    assert.equal(r1.citations.length, 0);

    // 过期/非法基线拒绝（乐观并发基线语义）。
    assert.equal(await errorCode(store.appendDraftRevision(ACTOR, first.id, 1, { content: "过期" })), "ow/revision-conflict");
    assert.equal(await errorCode(store.appendDraftRevision(ACTOR, first.id, 99, { content: "跳跃" })), "ow/revision-conflict");
    assert.equal(await errorCode(store.appendDraftRevision(ACTOR, first.id, "2", { content: "字符串" })), "ow/revision-conflict");
    assert.equal(await errorCode(store.appendDraftRevision(ACTOR, "ow-draft-missing", 1, { content: "x" })), "ow/draft-not-found");

    const third = await store.appendDraftRevision(ACTOR, first.id, 2, { content: "第三版" });
    assert.equal(third.revision, 3, "修订号单调递增");
    const history = await store.listDraftRevisions(ACTOR, first.id);
    assert.deepEqual(history.map((d) => d.revision), [1, 2, 3], "全部修订可查");
    assert.deepEqual(history.map((d) => d.content), ["第一版", "第二版", "第三版"]);
    assert.equal((await store.getDraft(ACTOR, first.id)).revision, 3, "缺省读 head");
    // 引用绑定按修订留痕：r2 的引用仍在。
    const bindings = await store.listCitations(ACTOR, first.id);
    assert.equal(bindings.filter((b) => b.draftRevision === 2).length, 1);
    await ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("第二稿稿号递增：number 会话内单调，currentDraftId 跟随最新写入", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { ctx, store } = await boot(path.join(root, "storage"));
    const session = await store.createSession(ACTOR, { docType: "briefing", subject: "简报" });
    const d1 = await store.createDraft(ACTOR, session.id, { content: "初稿" });
    await store.appendDraftRevision(ACTOR, d1.id, 1, { content: "初稿改" });
    const d2 = await store.createDraft(ACTOR, session.id, { content: "第二稿" });
    assert.deepEqual((await store.listDrafts(ACTOR, session.id)).map((d) => [d.number, d.revision]), [
      [1, 2],
      [2, 1],
    ]);
    assert.equal((await store.getSession(ACTOR, session.id)).currentDraftId, d2.id, "currentDraftId 跟随最新草稿");
    // 追加旧稿修订同样接管 currentDraftId（最后写入者生效）。
    await store.appendDraftRevision(ACTOR, d1.id, 2, { content: "初稿再改" });
    assert.equal((await store.getSession(ACTOR, session.id)).currentDraftId, d1.id);
    await ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("绑定一致性校验：破坏的指针/越界引用在 checkSessionBinding 处拒绝（ow/binding-invalid）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { ctx, domain, store } = await boot(path.join(root, "storage"));
    const session = await store.createSession(ACTOR, { docType: "report", subject: "年度报告" });
    const draft = await store.createDraft(ACTOR, session.id, { content: "初稿", citations: [CITE] });
    assert.equal((await store.checkSessionBinding(ACTOR, session.id)).draftCount, 1);

    // 场景 1：currentDraftId 指向不存在的草稿（绕过 store 直接改会话记录）。
    const sessions = domain.table("sessions");
    await sessions.put(sessionKey(session.id), { ...session, currentDraftId: "ow-draft-ghost", updatedAt: TS });
    assert.equal(await errorCode(store.checkSessionBinding(ACTOR, session.id)), "ow/binding-invalid");
    await sessions.put(sessionKey(session.id), { ...session });

    // 场景 2：引用绑定指向不存在的修订（r99）。
    const citations = domain.table("citations");
    await citations.put(citationKey("ow-cite-ghost"), {
      id: "ow-cite-ghost",
      sessionId: session.id,
      draftId: draft.id,
      draftRevision: 99,
      citation: { ...CITE },
      owner: { ...OWNER },
      boundAt: TS,
    });
    assert.equal(await errorCode(store.checkSessionBinding(ACTOR, session.id)), "ow/binding-invalid");
    await citations.delete(citationKey("ow-cite-ghost"));
    assert.ok(await store.checkSessionBinding(ACTOR, session.id), "修复后恢复一致");
    await ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("持久化：effect 拥有的 close 之后重开，追加修订保留且 heads 重建正确", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  const storageRoot = path.join(root, "storage");
  try {
    const first = await boot(storageRoot);
    const session = await first.store.createSession(ACTOR, { docType: "report", subject: "年度报告" });
    const draft = await first.store.createDraft(ACTOR, session.id, { content: "第一版", citations: [CITE] });
    await first.store.appendDraftRevision(ACTOR, draft.id, 1, { content: "第二版" });
    await first.ctx.fiber.dispose();

    const second = await boot(storageRoot);
    assert.equal((await second.store.getSession(ACTOR, session.id)).currentDraftId, draft.id, "重启后绑定关系保留");
    assert.deepEqual((await second.store.listDrafts(ACTOR, session.id)).map((d) => d.content), ["第二版"], "head 重建正确");
    const third = await second.store.appendDraftRevision(ACTOR, draft.id, 2, { content: "第三版" });
    assert.equal(third.revision, 3, "重启后追加仍单调递增");
    assert.deepEqual((await second.store.listDraftRevisions(ACTOR, draft.id)).map((d) => d.revision), [1, 2, 3]);
    assert.equal((await second.store.listCitations(ACTOR, draft.id)).length, 1);
    await second.ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const SNAPSHOT = Object.freeze({
  docType: "notice",
  subject: "汛期安全生产工作",
  outlineEditing: true,
  sections: [
    { title: "通知事项", points: "自查要求\n隐患上报" },
    { title: "", points: "" },
  ],
  materialInstruction: "仅仿写风格，不引用原文",
  selectedMaterials: [CITE],
  materialSource: "library",
  materialKbId: "",
  materialQuery: "值班",
  optimizeDirection: "压缩篇幅",
});

test("页面输入快照（第九轮）：会话键/空白页键各一份、覆盖式保存、属主派生与重启保留", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  const storageRoot = path.join(root, "storage");
  try {
    const first = await boot(storageRoot);
    const session = await first.store.createSession(ACTOR, { docType: "notice", subject: "汛期安全生产工作" });

    // 未保存过 → undefined（页面保持空白模板，不伪造空记录）。
    assert.equal(await first.store.getInputs(ACTOR, session.id), undefined);
    assert.equal(await first.store.getInputs(ACTOR, undefined), undefined);

    const saved = await first.store.saveInputs(ACTOR, session.id, SNAPSHOT);
    assert.equal(saved.sessionId, session.id);
    assert.equal(saved.docType, "notice");
    assert.equal(saved.sections.length, 2, "空标题的半成品编辑态原样保留（不受提纲 min(1) 约束）");
    assert.equal(saved.sections[1].title, "");
    assert.equal(saved.materialInstruction, "仅仿写风格，不引用原文");
    assert.deepEqual(saved.selectedMaterials, [CITE]);
    assert.equal(saved.materialSource, "library");
    assert.equal(saved.materialQuery, "值班");
    assert.ok(saved.updatedAt.length > 0);

    // 覆盖式保存：同一会话只有一份最新编辑态（不是追加修订）。
    const resaved = await first.store.saveInputs(ACTOR, session.id, { ...SNAPSHOT, subject: "修订后主题", materialQuery: "" });
    assert.equal(resaved.subject, "修订后主题");
    assert.equal((await first.store.getInputs(ACTOR, session.id)).materialQuery, "");

    // 空白页快照独立于会话快照。
    await first.store.saveInputs(ACTOR, undefined, { ...SNAPSHOT, subject: "空白页草稿" });
    assert.equal((await first.store.getInputs(ACTOR, undefined)).subject, "空白页草稿");
    assert.equal((await first.store.getInputs(ACTOR, session.id)).subject, "修订后主题");
    await first.ctx.fiber.dispose();

    // 重启后仍在（自动保存不是内存态）。
    const second = await boot(storageRoot);
    assert.equal((await second.store.getInputs(ACTOR, session.id)).materialInstruction, "仅仿写风格，不引用原文");
    assert.equal((await second.store.getInputs(ACTOR, undefined)).subject, "空白页草稿");

    // 隔离：他人不可读该会话快照（会话属主校验先行），跨组织一律拒绝；空白页键按主体分离。
    assert.equal(await errorCode(second.store.getInputs(ACTOR_PEER, session.id)), "ow/unauthorized");
    assert.equal(await errorCode(second.store.saveInputs(ACTOR_ORG2, session.id, SNAPSHOT)), "ow/unauthorized");
    assert.equal(await second.store.getInputs(ACTOR_PEER, undefined), undefined, "空白页快照按主体分键，不串用户");
    assert.equal(await errorCode(second.store.getInputs(ACTOR, "ow-session-missing")), "ow/session-not-found");
    await second.ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("输入快照 schema 边界：缺 owner、非法来源、超量章节被持久化边界拒绝", () => {
  const base = {
    id: "input-ow-session-1",
    sessionId: "ow-session-1",
    ...SNAPSHOT,
    selectedMaterials: [CITE],
    owner: { ...OWNER },
    updatedAt: TS,
  };
  assert.equal(sessionInputRecordSchema.safeParse(base).success, true);
  assert.equal(sessionInputRecordSchema.safeParse({ ...base, materialSource: "web" }).success, false);
  assert.equal(sessionInputRecordSchema.safeParse({ ...base, owner: undefined }).success, false);
  assert.equal(
    sessionInputRecordSchema.safeParse({
      ...base,
      sections: Array.from({ length: 65 }, () => ({ title: "节", points: "" })),
    }).success,
    false,
    "章节数量有上限（64）",
  );
  // 空白页快照无 sessionId 同样合法。
  assert.equal(
    sessionInputRecordSchema.safeParse({ ...base, sessionId: undefined, id: "blank-org-1-user-1" }).success,
    true,
  );
});

test("存储 schema 边界：绕过服务的坏记录被持久化边界拒绝", () => {
  const draftBase = {
    id: "ow-draft-1",
    sessionId: "ow-session-1",
    number: 1,
    revision: 1,
    content: "正文",
    citations: [],
    owner: { ...OWNER },
    createdAt: TS,
  };
  // 报告必须与草稿修订绑定。
  assert.equal(
    draftRecordSchema.safeParse({
      ...draftBase,
      normReport: { draftId: "ow-draft-other", draftRevision: 1, issues: [], summary: { errors: 0, warnings: 0, infos: 0 } },
    }).success,
    false,
    "旧报告不得挂到新修订",
  );
  // summary 必须等于 issues 计数（现算派生）。
  assert.equal(
    draftRecordSchema.safeParse({
      ...draftBase,
      normReport: { draftId: "ow-draft-1", draftRevision: 1, issues: [], summary: { errors: 1, warnings: 0, infos: 0 } },
    }).success,
    false,
  );
  // project owner 不带 projectId 拒绝（治理语义在持久化边界复验）。
  assert.equal(
    draftRecordSchema.safeParse({ ...draftBase, owner: { organizationId: "o", ownerPrincipalId: "u", scope: "project" } }).success,
    false,
  );
  const sessionBase = { id: "ow-session-1", docType: "report", subject: "主题", owner: { ...OWNER }, createdAt: TS, updatedAt: TS };
  assert.equal(writingSessionRecordSchema.safeParse(sessionBase).success, true, "合法会话记录通过");
  assert.equal(writingSessionRecordSchema.safeParse({ ...sessionBase, subject: "" }).success, false, "空主题拒绝");
  assert.equal(
    writingSessionRecordSchema.safeParse({ ...sessionBase, owner: { ...OWNER, projectId: "p-1" } }).success,
    false,
    "personal scope 不得携带 projectId",
  );
  const bindingBase = { id: "ow-cite-1", sessionId: "s-1", draftId: "d-1", draftRevision: 1, citation: { ...CITE }, owner: { ...OWNER }, boundAt: TS };
  assert.equal(citationBindingRecordSchema.safeParse(bindingBase).success, true, "合法绑定记录通过");
  assert.equal(citationBindingRecordSchema.safeParse({ ...bindingBase, draftRevision: 0 }).success, false, "修订号必须为正整数");
});

test("draftKey：修订键以 -r<revision> 结尾，不同修订互不覆盖", () => {
  assert.equal(draftKey("ow-draft-1", 1), "ow-draft-1-r1");
  assert.notEqual(draftKey("ow-draft-1", 1), draftKey("ow-draft-1", 2));
});

test("公文记录（第四轮需求④）：属主派生、新→旧摘要投影、全量回读、越权与缺失掩码", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  try {
    const { store } = await boot(path.join(root, "storage"));
    const rewrite = await store.createRecord(ACTOR, {
      kind: "rewrite",
      subject: "关于加强汛期安全生产工作的通知",
      direction: "语气更正式",
      sourceContent: "改写前的原文（第八轮需求②）",
      rewriteResult: { content: "改写后的全文" },
      warnings: ["docx 转换保留纯文本"],
    });
    assert.deepEqual({ ...rewrite.owner }, { ...OWNER }, "记录属主必须从 actor 派生（scope=personal）");
    const check = await store.createRecord(ACTOR, {
      kind: "check",
      subject: "关于召开会议的通知",
      docType: "letter",
      checkResult: {
        issues: [{ rule: "CHK-OW001", severity: "warn", message: "成文日期缺失", fixable: false }],
        summary: { errors: 0, warnings: 1, infos: 0 },
        review: "整体规范，个别标点问题。",
      },
    });
    // 摘要投影：不含结果载荷；新→旧（检查后落库排前）。
    const summaries = await store.listRecords(ACTOR);
    assert.deepEqual(
      summaries.map((record) => [record.kind, record.subject]),
      [
        ["check", "关于召开会议的通知"],
        ["rewrite", "关于加强汛期安全生产工作的通知"],
      ],
    );
    assert.equal(summaries[0].checkResult, undefined);
    assert.equal(summaries[1].rewriteResult, undefined);
    assert.equal(summaries[1].direction, "语气更正式");
    // 全量回读。
    const full = await store.getRecord(ACTOR, check.id);
    assert.deepEqual(full.checkResult.issues, [{ rule: "CHK-OW001", severity: "warn", message: "成文日期缺失", fixable: false }]);
    assert.equal(full.checkResult.review, "整体规范，个别标点问题。");
    // 第八轮需求②：原始输入正文全量回读；未携带时缺省（旧记录兼容）。
    const rewriteFull = await store.getRecord(ACTOR, rewrite.id);
    assert.equal(rewriteFull.sourceContent, "改写前的原文（第八轮需求②）");
    assert.equal(full.sourceContent, undefined, "未携带 sourceContent 的记录不得伪造该字段");
    // 越权：同组织其他主体与跨组织均掩码为 ow/unauthorized。
    assert.equal(await errorCode(store.getRecord(ACTOR_PEER, rewrite.id)), "ow/unauthorized");
    assert.equal(await errorCode(store.getRecord(ACTOR_ORG2, check.id)), "ow/unauthorized");
    assert.deepEqual(await store.listRecords(ACTOR_PEER), [], "跨主体枚举只过滤不泄漏");
    assert.deepEqual(await store.listRecords(ACTOR_ORG2), []);
    // 缺失与非法输入。
    assert.equal(await errorCode(store.getRecord(ACTOR, "ow-rec-missing")), "ow/record-not-found");
    assert.equal(await errorCode(store.createRecord(ACTOR, { kind: "rewrite", subject: "  ", rewriteResult: { content: "正文" } })), "ow/record-invalid");
    assert.equal(
      await errorCode(store.createRecord(ACTOR, { kind: "rewrite", subject: "标题" })),
      "ow/record-invalid",
      "rewrite 记录必须携带改写结果",
    );
    assert.equal(
      await errorCode(store.createRecord(ACTOR, { kind: "rewrite", subject: "标题", checkResult: { issues: [], summary: { errors: 0, warnings: 0, infos: 0 }, review: "x" } })),
      "ow/record-invalid",
      "rewrite 记录不得携带检查结果",
    );
    assert.equal(await errorCode(store.createRecord(ACTOR, { kind: "note", subject: "未知类型" })), "ow/record-invalid");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("记录 schema 边界：kind 与结果载荷强对应、缺 owner 拒绝", () => {
  const base = { id: "ow-rec-1", kind: "rewrite", subject: "标题", warnings: [], owner: { ...OWNER }, createdAt: TS };
  assert.equal(writingRecordSchema.safeParse({ ...base, rewriteResult: { content: "正文" } }).success, true, "合法改写记录通过");
  assert.equal(writingRecordSchema.safeParse({ ...base }).success, false, "rewrite 缺结果拒绝");
  assert.equal(
    writingRecordSchema.safeParse({ ...base, rewriteResult: { content: "正文" }, checkResult: { issues: [], summary: { errors: 0, warnings: 0, infos: 0 }, review: "x" } }).success,
    false,
    "rewrite 不得携带检查结果",
  );
  assert.equal(
    writingRecordSchema.safeParse({ ...base, kind: "check", checkResult: { issues: [], summary: { errors: 0, warnings: 0, infos: 0 }, review: "审读" } }).success,
    true,
    "合法检查记录通过",
  );
  assert.equal(writingRecordSchema.safeParse({ ...base, kind: "check" }).success, false, "check 缺结果拒绝");
  assert.equal(recordKey("ow-rec-1"), "ow-rec-1");
});

test("生成任务（第十轮）：属主派生、状态迁移 running→succeeded/failed/cancelled、失败保留输入、重启保留", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-store-"));
  const storageRoot = path.join(root, "storage");
  try {
    const first = await boot(storageRoot);
    const session = await first.store.createSession(ACTOR, { docType: "notice", subject: "汛期安全生产工作" });
    const outline = await first.store.createOutline(ACTOR, session.id, SECTIONS);

    // compose：会话/提纲必填，属主由 actor 派生。
    const compose = await first.store.createTask(ACTOR, {
      kind: "compose",
      label: "正在生成",
      sessionId: session.id,
      outlineId: outline.id,
      citations: [CITE],
      materialInstruction: "仅仿写风格",
    });
    assert.ok(compose.id.startsWith("owtask-"), "任务 id 前缀可辨识");
    assert.equal(compose.status, "running");
    assert.equal(compose.sessionId, session.id);
    assert.equal(compose.outlineId, outline.id);
    assert.equal(compose.finishedAt, undefined);
    assert.deepEqual((await first.store.getTask(ACTOR, compose.id)).citations, [CITE]);
    // 属主不在投影里回传给页面（页面只看到自己的任务）。
    assert.equal(compose.owner, undefined);

    // rewrite/check：携带已解析正文与告警，无写作会话字段。
    const rewrite = await first.store.createTask(ACTOR, {
      kind: "rewrite",
      label: "语气更正式",
      direction: "语气更正式",
      sourceText: "关于加强汛期安全生产工作的通知",
      sourceWarnings: ["docx 转换保留纯文本"],
    });
    assert.equal(rewrite.sessionId, undefined);
    assert.equal((await first.store.getTask(ACTOR, rewrite.id)).sourceText, "关于加强汛期安全生产工作的通知");

    // 非法组合在落库边界拒绝（半成品/错挂不写入）。
    await assert.rejects(
      first.store.createTask(ACTOR, { kind: "compose", label: "x", sessionId: session.id }),
      "compose 缺 outlineId 必须拒绝",
    );
    await assert.rejects(
      first.store.createTask(ACTOR, { kind: "rewrite", label: "x", sourceText: "正文" }),
      "rewrite 缺 direction 必须拒绝",
    );
    await assert.rejects(
      first.store.createTask(ACTOR, { kind: "check", label: "x" }),
      "check 缺 sourceText 必须拒绝",
    );
    // 会话外键：不可访问的会话不放行任务（跨组织 loud 拒绝）。
    assert.equal(
      await errorCode(first.store.createTask(ACTOR_ORG2, { kind: "compose", label: "x", sessionId: session.id, outlineId: outline.id })),
      "ow/unauthorized",
    );
    assert.equal(
      await errorCode(first.store.createTask(ACTOR, { kind: "compose", label: "x", sessionId: "ow-session-missing", outlineId: outline.id })),
      "ow/session-not-found",
    );

    // 状态迁移：成功写结果回执；失败保留输入并记错误码/文案；取消可幂等。
    const succeeded = await first.store.markTaskSucceeded(ACTOR, compose.id, { draftId: "ow-draft-1", revision: 2 });
    assert.equal(succeeded.status, "succeeded");
    assert.equal(succeeded.resultDraftId, "ow-draft-1");
    assert.equal(succeeded.resultRevision, 2);
    assert.ok(succeeded.finishedAt, "succeeded 必须带 finishedAt");
    assert.equal(succeeded.outlineId, outline.id, "成功后输入快照仍在（可重跑）");

    const failed = await first.store.markTaskFailed(ACTOR, rewrite.id, "ow/model-failed", "模型生成失败：连接中断。");
    assert.equal(failed.status, "failed");
    assert.equal(failed.errorCode, "ow/model-failed");
    assert.equal(failed.errorMessage, "模型生成失败：连接中断。");
    assert.equal(failed.sourceText, "关于加强汛期安全生产工作的通知", "失败保留输入（一键重试的数据来源）");
    assert.deepEqual(failed.sourceWarnings, ["docx 转换保留纯文本"]);
    assert.ok(failed.finishedAt);

    const checkTask = await first.store.createTask(ACTOR, { kind: "check", label: "公文检查", sourceText: "正文" });
    const cancelled = await first.store.markTaskCancelled(ACTOR, checkTask.id);
    assert.equal(cancelled.status, "cancelled");
    assert.ok(cancelled.finishedAt);
    assert.equal((await first.store.markTaskCancelled(ACTOR, checkTask.id)).status, "cancelled", "重复取消幂等");

    // 列表：只含本主体可见任务（同一毫秒内的并列按 id 稳定排序，不假定创建顺序）。
    const listed = await first.store.listTasks(ACTOR);
    assert.equal(listed.length, 3);
    assert.deepEqual(
      new Set(listed.map((task) => task.id)),
      new Set([checkTask.id, rewrite.id, compose.id]),
      "三条任务都可经 tasks.list 恢复",
    );
    assert.deepEqual(await first.store.listTasks(ACTOR_PEER), [], "同组织他主体不可见");
    assert.deepEqual(await first.store.listTasks(ACTOR_ORG2), [], "跨组织不可见");
    assert.equal(await errorCode(first.store.getTask(ACTOR_PEER, compose.id)), "ow/unauthorized");
    assert.equal(await errorCode(first.store.getTask(ACTOR_ORG2, compose.id)), "ow/unauthorized");
    assert.equal(await errorCode(first.store.markTaskSucceeded(ACTOR_ORG2, compose.id, {})), "ow/unauthorized");
    assert.equal(await errorCode(first.store.getTask(ACTOR, "owtask-missing")), "ow/task-not-found");
    await first.ctx.fiber.dispose();

    // 重启保留：进行中/失败任务都能在页面重进时恢复。
    const second = await boot(storageRoot);
    const restored = await second.store.listTasks(ACTOR);
    assert.equal(restored.length, 3, "任务落盘而非内存态");
    assert.equal((await second.store.getTask(ACTOR, compose.id)).status, "succeeded");
    assert.equal((await second.store.getTask(ACTOR, rewrite.id)).errorCode, "ow/model-failed");
    await second.ctx.fiber.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("生成任务 schema 边界：kind 与输入强对应、终态字段约束、taskKey 稳定", () => {
  const base = { id: "owtask-1", label: "正在生成", owner: { ...OWNER }, createdAt: TS, updatedAt: TS };
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "compose", status: "running", sessionId: "s-1", outlineId: "o-1" }).success,
    true,
    "合法 compose 任务通过",
  );
  assert.equal(writingTaskRecordSchema.safeParse({ ...base, kind: "compose", status: "running", sessionId: "s-1" }).success, false, "compose 缺提纲拒绝");
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "compose", status: "running", sessionId: "s-1", outlineId: "o-1", sourceText: "正文" }).success,
    false,
    "compose 不得携带改写正文",
  );
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "optimize", status: "running", sessionId: "s-1", draftId: "d-1", expectedRevision: 2, direction: "压缩" }).success,
    true,
    "合法 optimize 任务通过",
  );
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "optimize", status: "running", sessionId: "s-1", draftId: "d-1", expectedRevision: 2 }).success,
    false,
    "optimize 缺方向拒绝",
  );
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "rewrite", status: "running", sourceText: "正文", direction: "压缩" }).success,
    true,
    "合法 rewrite 任务通过",
  );
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "rewrite", status: "running", sourceText: "正文", direction: "压缩", sessionId: "s-1" }).success,
    false,
    "rewrite 不得挂写作会话",
  );
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "check", status: "succeeded", sourceText: "正文" }).success,
    false,
    "succeeded 必须带 finishedAt",
  );
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "check", status: "failed", sourceText: "正文", finishedAt: TS }).success,
    false,
    "failed 必须带错误码与文案",
  );
  assert.equal(
    writingTaskRecordSchema.safeParse({
      ...base, kind: "check", status: "failed", sourceText: "正文", errorCode: "ow/model-failed", errorMessage: "失败", finishedAt: TS,
    }).success,
    true,
    "合法失败任务通过",
  );
  assert.equal(writingTaskRecordSchema.safeParse({ ...base, kind: "check", status: "running", sourceText: "正文" }).success, true);
  assert.equal(
    writingTaskRecordSchema.safeParse({ ...base, kind: "compose", status: "running", sessionId: "s-1", outlineId: "o-1" }).success,
    true,
  );
  assert.equal(taskKey("owtask-1"), "owtask-1");
});
