// OW-10 页面桥（Host 侧）单测（issue-010）：/api/workdsh-official-writing 全端点
// 往返同一业务服务（无第二状态真源）、actor 由服务端身份派生（拒绝客户端伪造）、
// 错误映射（400 领域码 / 500 ow/internal）、路由注册经 ctx.effect 拥有且卸载可
// 完整撤销、dispose 后可重新装配（不泄漏）。装配经 src/index.ts 的 apply() 全链路。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "remote");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { index: path.join(packageRoot, "src/index.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  // 与生产 build-official-writing.mjs 对齐：包内 office（含 exceljs）内联，
  // 仅官方注入面与 node 内建保持 external。
  alias: { "workdsh-plugin-office": path.join(packageRoot, "..", "office", "src", "index.ts") },
  external: ["@deepseek-ai/*"],
  loader: { ".ttf": "binary" },
  banner: {
    js: "import { createRequire as __owCreateRequire } from 'node:module';\nconst require = __owCreateRequire(import.meta.url);",
  },
});
const host = await import(pathToFileURL(path.join(artifact, "index.js")));
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");
const Tools = (await import("@deepseek-ai/dsh-tools")).default;

const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });

const PATH = host.OFFICIAL_WRITING_MANAGEMENT_PATH;

// 身份桩：resolve 供工具层使用；profile 供页面桥派生 actor（记录调用次数）。
function makeIdentity() {
  const calls = { profile: 0 };
  return {
    calls,
    async resolve(input) {
      return { ...ACTOR, sessionId: input?.sessionId };
    },
    profile() {
      calls.profile += 1;
      return { principalId: ACTOR.principalId, organization: { id: ACTOR.organizationId }, resolvedBy: ACTOR.resolvedBy };
    },
  };
}

/** 连接桩：捕获 fetch.register 的路由与注销函数（镜像官方精确路由语义）。 */
function makeConnection() {
  const routes = new Map();
  const disposed = [];
  return {
    routes,
    disposed,
    fetch: {
      register(options) {
        const unregister = () => {
          routes.delete(options.path);
          disposed.push(options.path);
        };
        routes.set(options.path, { options, unregister });
        return unregister;
      },
    },
  };
}

async function boot(root, { knowledge, model } = {}) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root });
  await ctx.plugin(StorageDomain, { backend: "json" });
  const identity = makeIdentity();
  ctx.provide("workdshIdentity", identity);
  const connection = makeConnection();
  ctx.provide("connection", connection);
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
  // 可选协作者桩在 host.apply 之前 provide：attach scope（index.ts apply 内）经
  // inject 解析后自动注入业务服务——本组桩覆盖「协作在位」正向路径。
  if (knowledge !== undefined) ctx.provide("workdshKnowledge", knowledge);
  if (model !== undefined) {
    ctx.provide("llm", model.llm);
    ctx.provide("agentDefaultModel", model.agentDefaultModel);
  }
  return { ctx, identity, connection, sections };
}

/** 经已注册路由调用页面桥（镜像浏览器 POST {endpoint, payload} wire）。 */
function callRoute(connection, body, { raw } = {}) {
  const route = connection.routes.get(PATH);
  assert.ok(route, "页面桥路由必须已注册");
  return route.options.fetch(
    new Request(`http://host.test${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: raw ?? JSON.stringify(body),
    }),
  );
}

const exec = (sessionId) => ({ agent: { id: sessionId }, signal: new AbortController().signal, callId: "ow-remote-test" });

const SECTIONS = [
  { title: "标题", points: ["关于加强汛期安全生产工作的通知"] },
  { title: "主送机关", points: ["各成员单位"] },
  { title: "通知事项", points: ["自查要求", "隐患上报", "值班值守"] },
  { title: "落款", points: ["某某市应急管理局", "2026年10月25日"] },
];

// 半角逗号（CHK-OW001，fixable）供 applyFixes 往返验证。
const BLOCKS = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "paragraph", text: "发现问题,立即整改。" },
  { kind: "paragraph", text: "实行24小时值班值守，重大隐患即刻上报。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

const CITE_A = Object.freeze({
  documentId: "doc-1", assetId: "asset-1", revisionId: "rev-1", chunkId: "chunk-1",
  name: "公文处理办法.md", location: "第三章", excerpt: "公文种类", score: 0.83,
});
// 绑定步骤用与草稿初始引用不同的来源（重复候选按契约去重、不落空修订）。
const CITE_B = Object.freeze({
  documentId: "doc-2", assetId: "asset-2", revisionId: "rev-2", chunkId: "chunk-2",
  name: "应急预案.md", location: "第一节", excerpt: "值班要求", score: 0.77,
});

test("OW-10 装配：7 工具 + 页面桥路由；29 端点往返同一服务（无第二状态真源）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-remote-flow-"));
  let h;
  try {
    h = await boot(path.join(root, "storage"));
    await host.apply(h.ctx);

    // 装配面：路由注册参数、工具清单一致性、端点清单规模。
    const route = h.connection.routes.get(PATH);
    assert.ok(route, "页面桥路由必须已注册");
    assert.deepEqual(route.options.methods, ["POST"]);
    assert.equal(route.options.requestBody, "buffered");
    assert.equal(host.OFFICIAL_WRITING_REMOTE_ENDPOINTS.length, 29);
    for (const endpoint of ["drafts.export", "records.export"]) {
      assert.ok(host.OFFICIAL_WRITING_REMOTE_ENDPOINTS.includes(endpoint), `${endpoint} 必须在页面桥端点清单`);
    }
    for (const endpoint of ["tasks.start", "tasks.get", "tasks.list", "tasks.cancel"]) {
      assert.ok(host.OFFICIAL_WRITING_REMOTE_ENDPOINTS.includes(endpoint), `${endpoint} 必须在页面桥端点清单`);
    }
    assert.equal(host.OW_TOOL_NAMES.length, 7, "工具清单恰好 7 个");
    assert.ok(!host.OW_TOOL_NAMES.includes("ow_runtime_status"), "不存在 ow_runtime_status");
    assert.deepEqual([...host.OW_ASSEMBLED_TOOLS], [...host.OW_TOOL_NAMES], "装配清单与工具本体一致");
    for (const name of host.OW_TOOL_NAMES) assert.ok(h.ctx.tools.get(name), `${name} 必须经官方 tools 注册`);
    assert.equal(h.sections.size, 0, "工具只经 ctx.tools 进入 prompt 组装");

    const call = (endpoint, payload) => callRoute(h.connection, { endpoint, payload });

    // ---- 会话：create → get → list（actor 由服务端 profile() 派生）。
    const created = await (await call("sessions.create", { docType: "notice", subject: "汛期安全生产工作" })).json();
    assert.ok(created.ok);
    const sessionId = created.value.id;
    const got = await (await call("sessions.get", { sessionId })).json();
    assert.ok(got.ok);
    assert.equal(got.value.subject, "汛期安全生产工作");
    const listed = await (await call("sessions.list", {})).json();
    assert.ok(listed.ok);
    assert.equal(listed.value.length, 1);
    assert.ok(h.identity.calls.profile >= 3, "每个页面请求都经服务端身份派生");

    // ---- 提纲：guide → propose → list。
    const guide = await (await call("outlines.guide", { sessionId })).json();
    assert.ok(guide.ok);
    assert.ok(guide.value.skeleton.length >= 4, "骨架随指引返回（文种登记表来源）");
    const proposed = await (await call("outlines.propose", { sessionId, sections: SECTIONS })).json();
    assert.ok(proposed.ok);
    assert.equal(proposed.value.revision, 1);
    assert.equal(proposed.value.sections.length, SECTIONS.length);
    const outlineId = proposed.value.id;
    const outlines = await (await call("outlines.list", { sessionId })).json();
    assert.ok(outlines.ok);
    assert.equal(outlines.value.length, 1);

    // ---- 草稿经官方工具 ow_draft 产生（页面与工具对应同一业务服务）。
    const draftSaved = await h.ctx.tools.get("ow_draft").execute(
      { session_id: sessionId, outline_id: outlineId, blocks: BLOCKS, citations: [CITE_A] },
      exec(sessionId),
    );
    const draftId = draftSaved.draft.draft_id;

    const drafts = await (await call("drafts.list", { sessionId })).json();
    assert.ok(drafts.ok);
    assert.equal(drafts.value.length, 1);
    const draftGot = await (await call("drafts.get", { draftId })).json();
    assert.ok(draftGot.ok);
    assert.equal(draftGot.value.revision, 1);
    assert.ok(Array.isArray(draftGot.value.citations) && draftGot.value.citations.length === 1);

    // 人工编辑：改一段正文 → 落新修订（乐观并发基线）。
    const edited = draftGot.value.content.replace("重大隐患即刻上报。", "重大隐患两小时内上报。");
    const updated = await (await call("drafts.update", { draftId, expectedRevision: 1, content: edited })).json();
    assert.ok(updated.ok);
    assert.equal(updated.value.revision, 2, "人工编辑落新修订");
    assert.ok(updated.value.content.includes("两小时内上报"));

    // 再次人工编辑落 r3（规范化报告端点已随 2026-10-27 第三轮需求⑤下线；
    // 服务级 normalize/applyFixes 由 tests/services/normalize.test.mjs 覆盖）。
    const editedAgain = updated.value.content.replace("实行24小时值班值守", "实行24小时领导带班值班值守");
    const updatedAgain = await (await call("drafts.update", { draftId, expectedRevision: 2, content: editedAgain })).json();
    assert.ok(updatedAgain.ok);
    assert.equal(updatedAgain.value.revision, 3, "第二次人工编辑落 r3");
    assert.ok(updatedAgain.value.content.includes("领导带班"));

    // ---- 引用：知识库缺席时明确失败（ow/knowledge-unavailable，无匿名兜底）。
    const search = await call("citations.search", { kbId: "kb-1", query: "值班" });
    assert.equal(search.status, 400);
    const searchBody = await search.json();
    assert.equal(searchBody.ok, false);
    assert.equal(searchBody.error.code, "ow/knowledge-unavailable");

    // ---- 材料引用框：知识库缺席时同样明确失败（不伪造空表）。
    const bases = await call("materials.bases", {});
    assert.equal(bases.status, 400);
    assert.equal((await bases.json()).error.code, "ow/knowledge-unavailable");

    // ---- 资料库来源（2026-11-02）：资料库缺席时明确失败，不返回空候选冒充检索成功。
    const librarySearch = await call("materials.librarySearch", { query: "值班" });
    assert.equal(librarySearch.status, 400);
    assert.equal((await librarySearch.json()).error.code, "ow/library-unavailable");

    // ---- 页面按钮生成初稿：默认模型未配置时明确失败（ow/model-unavailable），
    // 不静默回退任何模型或传输（模型真源在组织管理-模型配置）。
    const outlineOk = await (await call("outlines.list", { sessionId })).json();
    const composeMissingModel = await call("drafts.compose", {
      sessionId,
      outlineId: outlineOk.value[0].id,
    });
    assert.equal(composeMissingModel.status, 400);
    assert.equal((await composeMissingModel.json()).error.code, "ow/model-unavailable");

    // materialInstruction（需求③材料引用说明）：可选非空字符串，非法类型 → ow/invalid-request。
    const composeBadInstruction = await call("drafts.compose", {
      sessionId,
      outlineId: outlineOk.value[0].id,
      materialInstruction: 42,
    });
    assert.equal(composeBadInstruction.status, 400);
    assert.equal((await composeBadInstruction.json()).error.code, "ow/invalid-request");

    // 引用绑定端点已随引用面板下线（2026-10-27）：citations.bind → ow/invalid-request。
    const bound = await call("citations.bind", { draftId, expectedRevision: 3, citations: [CITE_B] });
    assert.equal(bound.status, 400);
    assert.equal((await bound.json()).error.code, "ow/invalid-request");

    // 修订冲突经页面桥保持领域码（乐观并发）。
    const conflict = await call("drafts.update", { draftId, expectedRevision: 1, content: edited });
    assert.equal(conflict.status, 400);
    assert.equal((await conflict.json()).error.code, "ow/revision-conflict");

    // ---- 优化内容（需求④）：有效方向但默认模型未配置 → ow/model-unavailable（同 compose）。
    const optimizeMissingModel = await call("drafts.optimize", {
      draftId,
      expectedRevision: 3,
      direction: "压缩篇幅",
    });
    assert.equal(optimizeMissingModel.status, 400);
    assert.equal((await optimizeMissingModel.json()).error.code, "ow/model-unavailable");
    const optimizeInvalid = await call("drafts.optimize", { draftId, expectedRevision: 3, direction: "  " });
    assert.equal(optimizeInvalid.status, 400);
    assert.equal((await optimizeInvalid.json()).error.code, "ow/invalid-request");

    // ---- 公文改写（需求⑤）：粘贴正文走模型通道（模型未配置 → 明确失败）；
    // docx 字节走 library previewConversion（缺席 → ow/library-unavailable）。
    const rewriteMissingModel = await call("rewrites.run", { text: "关于加强汛期安全生产工作的通知", direction: "压缩篇幅" });
    assert.equal(rewriteMissingModel.status, 400);
    assert.equal((await rewriteMissingModel.json()).error.code, "ow/model-unavailable");
    const rewriteNoSource = await call("rewrites.run", { direction: "压缩篇幅" });
    assert.equal(rewriteNoSource.status, 400);
    assert.equal((await rewriteNoSource.json()).error.code, "ow/invalid-request");
    // 上传一份伪造 docx：解析经仓库内共享转换器（不再经资料库），所以报的是内容无效。
    const rewriteCorruptDocx = await call("rewrites.run", {
      fileName: "通知.docx",
      fileBase64: Buffer.from("PK\x03\x04docx-bytes").toString("base64"),
      direction: "压缩篇幅",
    });
    assert.equal(rewriteCorruptDocx.status, 400);
    assert.equal((await rewriteCorruptDocx.json()).error.code, "ow/content-invalid");

    // ---- 公文检查（需求⑥）：同两条输入链；非法 base64 → ow/invalid-request（不解码）。
    const checkMissingModel = await call("checks.run", { text: "关于加强汛期安全生产工作的通知" });
    assert.equal(checkMissingModel.status, 400);
    assert.equal((await checkMissingModel.json()).error.code, "ow/model-unavailable");
    const checkBadBase64 = await call("checks.run", { fileName: "通知.docx", fileBase64: "not-base64!!" });
    assert.equal(checkBadBase64.status, 400);
    assert.equal((await checkBadBase64.json()).error.code, "ow/invalid-request");

    // ---- 页面输入快照（2026-11-02 第九轮：用户输入实时保存）：会话键与空白页键各一份。
    const blankMissing = await (await call("inputs.get", {})).json();
    assert.ok(blankMissing.ok);
    assert.equal(blankMissing.value, null, "未保存过 → null（页面保持空白模板）");
    const snapshotPayload = {
      docType: "notice",
      subject: "汛期安全生产工作",
      outlineEditing: true,
      sections: [
        { title: "通知事项", points: "自查要求\n隐患上报" },
        { title: "", points: "" },
      ],
      materialInstruction: "仅仿写风格，不引用原文",
      selectedMaterials: [CITE_A],
      materialSource: "library",
      materialKbId: "",
      materialQuery: "值班",
      optimizeDirection: "压缩篇幅",
    };
    const savedInputs = await (await call("inputs.save", { sessionId, snapshot: snapshotPayload })).json();
    assert.ok(savedInputs.ok);
    assert.equal(savedInputs.value.sessionId, sessionId);
    assert.equal(savedInputs.value.sections.length, 2, "空标题的半成品编辑态原样保留");
    assert.equal(savedInputs.value.materialInstruction, "仅仿写风格，不引用原文");
    const readInputs = await (await call("inputs.get", { sessionId })).json();
    assert.ok(readInputs.ok);
    assert.deepEqual(readInputs.value.selectedMaterials, [CITE_A]);
    assert.equal(readInputs.value.materialSource, "library");
    assert.equal(readInputs.value.materialQuery, "值班");
    // 覆盖式保存：同一会话只有一份最新编辑态。
    const resaved = await (await call("inputs.save", {
      sessionId,
      snapshot: { ...snapshotPayload, subject: "汛期安全生产（修订）", materialQuery: "" },
    })).json();
    assert.ok(resaved.ok);
    assert.equal((await (await call("inputs.get", { sessionId })).json()).value.subject, "汛期安全生产（修订）");
    // 空白页快照与会话快照互不影响。
    const blankSaved = await (await call("inputs.save", { snapshot: { ...snapshotPayload, subject: "草稿主题" } })).json();
    assert.ok(blankSaved.ok);
    assert.equal(blankSaved.value.sessionId, undefined);
    assert.equal((await (await call("inputs.get", {})).json()).value.subject, "草稿主题");
    assert.equal((await (await call("inputs.get", { sessionId })).json()).value.subject, "汛期安全生产（修订）");
    // 校验：非法来源/超量 sections/非对象快照 → ow/invalid-request。
    const badSource = await call("inputs.save", { snapshot: { ...snapshotPayload, materialSource: "web" } });
    assert.equal(badSource.status, 400);
    assert.equal((await badSource.json()).error.code, "ow/invalid-request");
    const badSnapshot = await call("inputs.save", { snapshot: "nope" });
    assert.equal(badSnapshot.status, 400);
    assert.equal((await badSnapshot.json()).error.code, "ow/invalid-request");
    const missingSessionInputs = await call("inputs.get", { sessionId: "missing" });
    assert.equal(missingSessionInputs.status, 400);
    assert.equal((await missingSessionInputs.json()).error.code, "ow/session-not-found");

    // ---- 会话删除（需求③）：归档语义——列表移除、读取掩码 not-found、重复删除同码。
    const deleted = await (await call("sessions.delete", { sessionId })).json();
    assert.ok(deleted.ok);
    assert.equal(deleted.value.deleted, true);
    const listedAfterDelete = await (await call("sessions.list", {})).json();
    assert.ok(listedAfterDelete.ok);
    assert.equal(listedAfterDelete.value.length, 0, "归档会话从列表消失");
    const gotAfterDelete = await call("sessions.get", { sessionId });
    assert.equal(gotAfterDelete.status, 400);
    assert.equal((await gotAfterDelete.json()).error.code, "ow/session-not-found", "归档会话读取被掩码");
    const deletedAgain = await call("sessions.delete", { sessionId });
    assert.equal(deletedAgain.status, 400);
    assert.equal((await deletedAgain.json()).error.code, "ow/session-not-found");
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("OW-10 错误映射：非法 JSON/未知端点/缺载荷 → ow/invalid-request；领域错误 400 透码；内部异常 500 不泄漏", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-remote-errors-"));
  let h;
  try {
    h = await boot(path.join(root, "storage"));
    await host.apply(h.ctx);

    // 非法 JSON 是客户端错误，不是内部故障。
    const bad = await callRoute(h.connection, undefined, { raw: "not-json{" });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, "ow/invalid-request");

    // 未知端点。
    const unknown = await callRoute(h.connection, { endpoint: "sessions.delete", payload: {} });
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).error.code, "ow/invalid-request");

    // 缺载荷（sessions.create 无 docType）。
    const missing = await callRoute(h.connection, { endpoint: "sessions.create", payload: { subject: "x" } });
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.code, "ow/invalid-request");

    // 越界载荷（sections 非数组）。
    const badSections = await callRoute(h.connection, {
      endpoint: "outlines.propose",
      payload: { sessionId: "s1", sections: "nope" },
    });
    assert.equal(badSections.status, 400);

    // 领域错误：不存在的会话 → 400 ow/session-not-found（服务错误码原样透出）。
    const domain = await callRoute(h.connection, { endpoint: "sessions.get", payload: { sessionId: "missing" } });
    assert.equal(domain.status, 400);
    const domainBody = await domain.json();
    assert.equal(domainBody.ok, false);
    assert.equal(domainBody.error.code, "ow/session-not-found");

    // 内部异常：identity.profile 抛非领域错误 → 500 ow/internal（不泄漏内部细节）。
    h.identity.profile = () => {
      throw new Error("boom-secret");
    };
    const internal = await callRoute(h.connection, { endpoint: "sessions.list", payload: {} });
    assert.equal(internal.status, 500);
    const internalBody = await internal.json();
    assert.equal(internalBody.ok, false);
    assert.equal(internalBody.error.code, "ow/internal");
    assert.ok(!JSON.stringify(internalBody).includes("boom-secret"), "内部异常细节不得透出");
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("OW-10 生命周期：scope 注销即摘除路由；dispose 后可重新装配（不泄漏）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-remote-lifecycle-"));
  let h;
  try {
    h = await boot(path.join(root, "storage"));
    // 页面桥只依赖 connection/identity/服务引用（fetch 时才触达服务）。
    h.ctx.provide("workdshOfficialWriting", {});

    const mount = () =>
      h.ctx.plugin({
        name: "workdsh-official-writing-remote",
        inject: ["connection", "workdshOfficialWriting"],
        apply(remote) {
          host.registerOfficialWritingConnection(remote);
        },
      });

    const fiber = await mount();
    assert.ok(h.connection.routes.get(PATH), "装配后路由已注册");

    // scope 注销 → effect 释放 → 路由摘除（命名空间随之下线）。
    await fiber.dispose();
    assert.ok(!h.connection.routes.has(PATH), "scope 注销后页面桥路由必须摘除");
    assert.ok(h.connection.disposed.includes(PATH), "注销函数被调用");

    // 解除挂载后同一 ctx 可重新装配：不残留守卫、不泄漏旧路由。
    const fiber2 = await mount();
    assert.ok(h.connection.routes.get(PATH), "重新装配后路由再次可用");
    assert.equal(h.connection.routes.size, 1, "无重复残留路由");
    await fiber2.dispose();
    assert.ok(!h.connection.routes.has(PATH));
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("OW-10 协作装配：知识库经 attach scope 注入后 materials.bases 返回可见库（兄弟作用域服务裸读不可见的回归）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-remote-attach-kb-"));
  let h;
  try {
    // 最小 summarizeBases 桩：listMaterialBases 只消费 status/id/title/documentCount。
    const knowledge = {
      async summarizeBases(actor, signal) {
        return [{ id: "kb-1", title: "值班知识库", status: "active", documentCount: 3 }];
      },
    };
    h = await boot(path.join(root, "storage"), { knowledge });
    await host.apply(h.ctx);
    const bases = await (await callRoute(h.connection, { endpoint: "materials.bases", payload: {} })).json();
    assert.ok(bases.ok, "attach scope 已把知识库引用注入业务服务");
    assert.deepEqual(bases.value, [{ id: "kb-1", title: "值班知识库", documentCount: 3 }], "归档过滤与字段投影正确");
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("OW-10 协作装配：官方模型运行时经 attach scope 注入后 drafts.compose 走 llm 流并落稿（模型真源 = 组织默认模型）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-remote-attach-model-"));
  let h;
  try {
    const streamCalls = [];
    const model = {
      agentDefaultModel: { currentSelection: () => ({ provider: "test", model: "fake-model" }) },
      llm: {
        listProviders: () => [{ id: "test" }],
        async *stream(options) {
          streamCalls.push(options);
          yield {
            type: "text-delta",
            text: [
              "关于加强汛期安全生产工作的通知",
              "各成员单位：",
              "一、总体要求",
              "落实24小时值班值守要求。",
              "某某市应急管理局",
              "2026年10月25日",
            ].join("\n"),
          };
          yield { type: "finish", reason: { kind: "stop" } };
        },
      },
    };
    h = await boot(path.join(root, "storage"), { model });
    await host.apply(h.ctx);
    const call = (endpoint, payload) => callRoute(h.connection, { endpoint, payload });

    const created = await (await call("sessions.create", { docType: "notice", subject: "汛期安全生产工作" })).json();
    assert.ok(created.ok);
    const proposed = await (
      await call("outlines.propose", { sessionId: created.value.id, sections: SECTIONS })
    ).json();
    assert.ok(proposed.ok);

    const composed = await (
      await call("drafts.compose", {
        sessionId: created.value.id,
        outlineId: proposed.value.id,
        materialInstruction: "仅仿写知识库风格，不直接引用原文。",
      })
    ).json();
    assert.ok(composed.ok, `生成初稿应成功：${JSON.stringify(composed)}`);
    assert.equal(composed.value.revision, 1, "初稿落头修订");
    assert.ok(composed.value.content.includes("各成员单位："), "模型产出经结构化块解析后落稿");
    assert.equal(streamCalls.length, 1, "一次性补全恰好一次模型调用");
    assert.equal(streamCalls[0].provider, "test", "provider 取自 agentDefaultModel.currentSelection（组织管理-模型配置真源）");
    assert.equal(streamCalls[0].model, "fake-model", "model 取自 agentDefaultModel.currentSelection");
    // 需求③：材料引用说明注入提示词（引用原文 vs 风格仿写由模型按说明决定）。
    assert.ok(
      JSON.stringify(streamCalls[0]).includes("仅仿写知识库风格，不直接引用原文。"),
      "materialInstruction 必须进入模型提示词",
    );

    // ---- 公文记录（第四轮需求④）：改写/检查成功后落库，records.list/get 可回看。
    const rewriteRun = await (
      await call("rewrites.run", {
        text: "关于加强汛期安全生产工作的通知\n各成员单位：\n近期汛期来临，各单位要重视安全工作，有问题及时上报。",
        direction: "语气更正式，补充值班要求",
      })
    ).json();
    assert.ok(rewriteRun.ok, `改写应成功：${JSON.stringify(rewriteRun)}`);
    assert.ok(rewriteRun.value.content.includes("各成员单位："));
    const checkRun = await (
      await call("checks.run", {
        text: "关于加强汛期安全生产工作的通知\n各成员单位:\n近期汛期来临,各单位要重视安全工作,有问题及时上报。",
        docType: "letter",
      })
    ).json();
    assert.ok(checkRun.ok, `检查应成功：${JSON.stringify(checkRun)}`);
    const recordList = await (await call("records.list", {})).json();
    assert.ok(recordList.ok);
    assert.equal(recordList.value.length, 2, "改写与检查各落一条记录");
    assert.equal(recordList.value[0].kind, "check", "新→旧：最新记录排前");
    assert.equal(recordList.value[0].docType, "letter");
    assert.ok(recordList.value[0].subject.includes("汛期"), "标题取正文首个非空行");
    assert.equal(recordList.value[0].checkResult, undefined, "列表为摘要投影，不含结果载荷");
    assert.equal(recordList.value[1].kind, "rewrite");
    assert.equal(recordList.value[1].direction, "语气更正式，补充值班要求");
    const recordGet = await (await call("records.get", { recordId: recordList.value[0].id })).json();
    assert.ok(recordGet.ok);
    assert.ok(Array.isArray(recordGet.value.checkResult.issues), "全量记录含规范检查结果");
    assert.ok(recordGet.value.checkResult.review.trim() !== "", "全量记录含模型审读");
    const recordMissing = await call("records.get", { recordId: "ow-rec-missing" });
    assert.equal(recordMissing.status, 400);
    assert.equal((await recordMissing.json()).error.code, "ow/record-not-found");
    const recordBadPayload = await call("records.get", {});
    assert.equal(recordBadPayload.status, 400);
    assert.equal((await recordBadPayload.json()).error.code, "ow/invalid-request");

    // ---- 原地更新（第十轮需求④）：rewrites.run 带 recordId → 更新原记录而非新建条目。
    const rewriteTargetId = recordList.value[1].id;
    const rewriteRerun = await (
      await call("rewrites.run", {
        text: "关于加强汛期安全生产工作的通知\n各成员单位：\n近期汛期来临，各单位要重视安全工作，有问题及时上报。",
        direction: "压缩至一半篇幅",
        recordId: rewriteTargetId,
      })
    ).json();
    assert.ok(rewriteRerun.ok, `原记录重跑应成功：${JSON.stringify(rewriteRerun)}`);
    const afterRerun = await (await call("records.list", {})).json();
    assert.equal(afterRerun.value.length, 2, "原地更新不新增记录条目");
    assert.equal(afterRerun.value.find((r) => r.id === rewriteTargetId).direction, "压缩至一半篇幅", "原记录方向字段被更新");
    const rerunGet = await (await call("records.get", { recordId: rewriteTargetId })).json();
    assert.ok(rerunGet.ok);
    assert.ok(rerunGet.value.rewriteResult.content.includes("各成员单位："), "原记录结果载荷被替换");
    // kind 不符 → 掩码为 record-not-found（检查记录不能被改写结果覆盖）。
    const kindMismatch = await call("rewrites.run", {
      text: "关于加强汛期安全生产工作的通知",
      direction: "压缩篇幅",
      recordId: recordList.value[0].id,
    });
    assert.equal(kindMismatch.status, 400);
    assert.equal((await kindMismatch.json()).error.code, "ow/record-not-found", "kind 不符的原地更新 loud 失败");

    // ---- 公文记录删除（第九轮需求⑧）：删除 = 归档（不物理删），列表与读取即掩码。
    const recordDel = await (await call("records.delete", { recordId: recordList.value[0].id })).json();
    assert.ok(recordDel.ok);
    const afterDel = await (await call("records.list", {})).json();
    assert.equal(afterDel.value.length, 1, "归档记录从列表掩码");
    const delGet = await call("records.get", { recordId: recordList.value[0].id });
    assert.equal(delGet.status, 400);
    assert.equal((await delGet.json()).error.code, "ow/record-not-found", "归档记录读取掩码");
    const delAgain = await call("records.delete", { recordId: recordList.value[0].id });
    assert.equal(delAgain.status, 400);
    assert.equal((await delAgain.json()).error.code, "ow/record-not-found", "重复归档 loud 失败");
    const delBadPayload = await call("records.delete", {});
    assert.equal(delBadPayload.status, 400);
    assert.equal((await delBadPayload.json()).error.code, "ow/invalid-request");
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
