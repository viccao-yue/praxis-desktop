// OW-06 模型工具单测（issue-006）：四工具经官方 dsh-tools 注册进入 prompt 组装，
// prepare/save 两阶段全链路（提纲→初稿→续写→改写）、复检报告经工具层可见、
// 受信身份解析（无匿名兜底）、重名拒绝与 dispose 全量注销后可重新挂载。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "ow-tools");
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

// 身份桩与 ocr 工具测试同款：受信解析调用会话身份，无匿名兜底。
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

const OUTLINE = [
  { title: "标题", points: ["关于加强汛期安全生产工作的通知"] },
  { title: "主送机关", points: ["各成员单位"] },
  { title: "通知事项", points: ["自查要求", "隐患上报", "值班值守"] },
  { title: "落款", points: ["某某市应急管理局", "2026年10月25日"] },
];

// 首段含半角逗号（CHK-OW001），验证复检报告经工具层可见；改写目标为后文段落。
const NOTICE_BLOCKS_TOOL = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "heading", text: "一、总体要求", level: 1 },
  { kind: "paragraph", text: "坚持人民至上,生命至上，压实属地管理责任。" },
  { kind: "heading", text: "二、具体安排", level: 1 },
  { kind: "heading", text: "（一）值班值守。", level: 2 },
  { kind: "paragraph", text: "实行24小时值班值守，重大隐患即刻上报。" },
  { kind: "attachment", text: "附件：汛期值班表" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

async function boot(root, { identity: identityStub } = {}) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root });
  await ctx.plugin(StorageDomain, { backend: "json" });
  // 治理栈可选化：identity 桩必须在服务 init 之前 provide——模式在 [Service.init]
  // 装配期一次性探测（reflect 快照），后提供不切模式（母方案 §4.3）。
  if (identityStub !== undefined) ctx.provide("workdshIdentity", identityStub);
  await ctx.plugin(OfficialWritingService);
  return ctx;
}

/**
 * 挂载官方 Tools 注册表与 OW 工具 scope（镜像 index.ts 的 integration scope 装配）。
 * 捕获式 systemPrompt 桩用于断言工具只经 ctx.tools 注册进入 prompt 组装、
 * 绝不通过显式 section 注入（与 ocr 工具测试同款守卫）。
 */
async function bootWithTools(root, { withIdentity = true } = {}) {
  const ctx = await boot(root, { identity: withIdentity ? identity : undefined });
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
  const toolFiber = await ctx.plugin({
    name: "workdsh-ow-tools",
    inject: ["tools", "workdshOfficialWriting"],
    apply(tools) {
      registerOwTools(tools);
    },
  });
  return { ctx, toolFiber, sections };
}

const exec = (sessionId = "ow-session") => ({
  agent: { id: sessionId },
  signal: new AbortController().signal,
  callId: "ow-test-call",
});

test("OW-06 四工具全链路：prepare/save 两阶段、复检经工具层可见、引用沿用合并、跨会话拒绝", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-tools-flow-"));
  let h;
  try {
    h = await bootWithTools(path.join(root, "storage"));
    const { ctx } = h;

    // 工具面 AC1：四个工具名全部注册，且插件未注入任何 systemPrompt section。
    for (const name of OW_TOOL_NAMES) assert.ok(ctx.tools.get(name), `${name} 必须已注册`);
    assert.equal(h.sections.size, 0, "工具必须只经 ctx.tools 进入 prompt 组装");

    const service = ctx.workdshOfficialWriting;
    const actor = { ...ACTOR };
    const session = await service.createSession(actor, { docType: "notice", subject: "汛期安全生产工作" });

    // ow_outline prepare：骨架来自文种登记表，hints 回显。
    const outlineGuide = await ctx.tools
      .get("ow_outline")
      .execute({ session_id: session.id, hints: "突出值班值守" }, exec(session.id));
    assert.equal(outlineGuide.mode, "guide");
    assert.equal(outlineGuide.doc_type.key, "notice");
    assert.equal(outlineGuide.doc_type.name, "通知");
    assert.ok(outlineGuide.skeleton.length >= 4, "骨架非空（文种登记表来源）");
    assert.equal(outlineGuide.hints, "突出值班值守");

    // ow_outline save：sections 落库为新提纲对象。
    const outlineSaved = await ctx.tools
      .get("ow_outline")
      .execute({ session_id: session.id, sections: OUTLINE }, exec(session.id));
    assert.equal(outlineSaved.mode, "proposed");
    assert.equal(outlineSaved.outline.revision, 1);
    assert.equal(outlineSaved.outline.sections.length, OUTLINE.length);
    const outlineId = outlineSaved.outline.outline_id;

    // ow_draft prepare：提纲回读 + 块规范 + 引用占位。
    const draftGuide = await ctx.tools
      .get("ow_draft")
      .execute({ session_id: session.id, outline_id: outlineId }, exec(session.id));
    assert.equal(draftGuide.mode, "guide");
    assert.equal(draftGuide.outline.outline_id, outlineId);
    assert.ok(draftGuide.block_kinds.length >= 5, "块规范随指引返回");
    assert.equal(draftGuide.citation_placeholder, "【引用N】");

    // ow_draft save：块 → 规范正文 + 复检 + 会话绑定当前草稿。
    const draftSaved = await ctx.tools.get("ow_draft").execute(
      { session_id: session.id, outline_id: outlineId, blocks: NOTICE_BLOCKS_TOOL, citations: [CITE_A] },
      exec(session.id),
    );
    assert.equal(draftSaved.mode, "drafted");
    const draft = draftSaved.draft;
    assert.equal(draft.content, NOTICE_BLOCKS_TOOL.map((block) => block.text).join("\n"), "正文为块文本规范序列化");
    assert.equal(draft.citation_count, 1);
    assert.ok(draft.norm_report, "保存即自动复检");
    assert.ok(
      draft.norm_report.issues.some((issue) => issue.rule === "CHK-OW001"),
      "半角逗号违规必须经工具层可见",
    );
    const sessionAfter = await service.getSession(actor, session.id);
    assert.equal(sessionAfter.currentDraftId, draft.draft_id, "生成后绑定为会话当前草稿");

    // ow_continue prepare：当前修订与带 ID 块投影（锚点以此为准）。
    const contGuide = await ctx.tools.get("ow_continue").execute({ draft_id: draft.draft_id }, exec(session.id));
    assert.equal(contGuide.mode, "guide");
    assert.equal(contGuide.draft.revision, 1);
    assert.ok(contGuide.blocks.every((block) => typeof block.id === "string" && block.id !== ""));
    const anchor = contGuide.blocks.find((block) => block.kind === "heading" && block.level === 2);
    const anchorIndex = contGuide.blocks.findIndex((block) => block.id === anchor.id);

    // 保存续写缺 expected_revision → ow/revision-required。
    await assert.rejects(
      ctx.tools
        .get("ow_continue")
        .execute({ draft_id: draft.draft_id, blocks: [{ kind: "paragraph", text: "x" }] }, exec(session.id)),
      /ow\/revision-required/,
    );

    // ow_continue save：锚点后插入、既有引用沿用 + 新增合并。
    const continued = await ctx.tools.get("ow_continue").execute(
      {
        draft_id: draft.draft_id,
        expected_revision: 1,
        after_block_id: anchor.id,
        blocks: [{ kind: "paragraph", text: "各岗位要明确带班领导，落实交接班记录。" }],
        citations: [CITE_B],
      },
      exec(session.id),
    );
    assert.equal(continued.mode, "continued");
    assert.equal(continued.draft.revision, 2, "续写落新修订");
    const lines = continued.draft.content.split("\n");
    assert.equal(lines[anchorIndex + 1], "各岗位要明确带班领导，落实交接班记录。", "新块插在锚点之后");
    assert.equal(continued.draft.citation_count, 2, "既有引用沿用 + 新增引用合并");

    // ow_rewrite prepare：范围清单与当前块。
    const rewGuide = await ctx.tools.get("ow_rewrite").execute({ draft_id: draft.draft_id }, exec(session.id));
    assert.equal(rewGuide.mode, "guide");
    assert.deepEqual(rewGuide.scopes, ["sentence", "paragraph", "section"]);
    assert.equal(rewGuide.draft.revision, 2);

    // 无效 scope → 被拒：parameters 枚举在官方 validateArgs 先行拒绝（ToolArgsError），
    // 工具级 ow/scope-invalid 仅作纵深防御，两者都不允许非法 scope 落到服务层。
    await assert.rejects(
      ctx.tools.get("ow_rewrite").execute(
        {
          draft_id: draft.draft_id,
          scope: "document",
          expected_revision: 2,
          blocks: [{ kind: "paragraph", text: "x" }],
        },
        exec(session.id),
      ),
      (error) => String(error?.message).includes("must be one of") || /ow\/scope-invalid/.test(String(error?.message)),
    );

    // ow_rewrite save：单块改写（kind 不变），其余块保持原文。
    const paragraphBlock = contGuide.blocks.find((block) => block.text === "实行24小时值班值守，重大隐患即刻上报。");
    const rewritten = await ctx.tools.get("ow_rewrite").execute(
      {
        draft_id: draft.draft_id,
        scope: "sentence",
        block_id: paragraphBlock.id,
        expected_revision: 2,
        blocks: [{ kind: "paragraph", text: "实行24小时值班值守，重大隐患两小时内上报。" }],
      },
      exec(session.id),
    );
    assert.equal(rewritten.mode, "rewritten");
    assert.equal(rewritten.draft.revision, 3, "改写落新修订");
    assert.ok(rewritten.draft.content.includes("两小时内上报"), "改写内容已生效");

    // 跨会话绑定拒绝经工具层保持掩码（ow/binding-invalid，以领域错误码断言）。
    const sessionB = await service.createSession(actor, { docType: "report", subject: "年度安全生产工作" });
    await assert.rejects(
      ctx.tools
        .get("ow_draft")
        .execute({ session_id: sessionB.id, outline_id: outlineId }, exec(session.id)),
      (error) => error?.code === "ow/binding-invalid",
    );
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("重复挂载拒绝；dispose 全量注销且解除挂载守卫后可重新装配", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-tools-lifecycle-"));
  let h;
  try {
    h = await bootWithTools(path.join(root, "storage"));

    // 已挂载到插件实例时再次装配被拒绝（单挂载纪律，不静默遮蔽）。
    assert.throws(() => registerOwTools(h.ctx), /ow\/tool/);

    // dispose 工具 scope：全部工具注销。
    await h.toolFiber.dispose();
    for (const name of OW_TOOL_NAMES) {
      assert.equal(h.ctx.tools.get(name), undefined, `${name} 必须随作用域注销`);
    }

    // 清理 effect 已解除挂载守卫：同一 ctx 可重新装配并再次可用。
    const names = registerOwTools(h.ctx);
    assert.deepEqual(names, [...OW_TOOL_NAMES]);
    assert.ok(h.ctx.tools.get("ow_outline"), "重新挂载后工具再次可用");
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("治理栈可选化：identity 缺失时进入 single-user 模式（固定锚点 actor，不再抛 ow/identity-missing）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-tools-identity-"));
  let h;
  try {
    h = await bootWithTools(path.join(root, "storage"), { withIdentity: false });
    // 模式声明：single-user（无 identity），actor 解析成功（固定 local-owner/local）。
    assert.equal(h.ctx.workdshOfficialWriting.mode, "single-user");
    // actor 解析成功后进入业务面：s1 不存在 → ow/session-not-found（而非 identity 错误），
    // 且服务端派生 owner 为固定锚点（伪造/缺省均不可改变）。
    const failure = await h.ctx.tools.get("ow_outline").execute({ session_id: "s1" }, exec("session-a")).then(
      () => undefined,
      (error) => error,
    );
    assert.equal(failure?.code, "ow/session-not-found");
    // 用固定锚点 actor 直建会话，再走工具链路：actor 解析成功（无 identity）→ guide 正常返回。
    const anchorActor = { principalId: "local-owner", organizationId: "local", requestId: "verify", resolvedBy: "test" };
    const session = await h.ctx.workdshOfficialWriting.createSession(anchorActor, { docType: "notice", subject: "单人模式验证" });
    const guide = await h.ctx.tools.get("ow_outline").execute({ session_id: session.id }, exec(session.id));
    assert.equal(guide.mode, "guide");
    assert.equal(guide.session_id, session.id);
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

// OW-07 规范化工具夹具：半角标点（CHK-OW001，fixable）+ Markdown 残留
// （CHK-OW007，fixable）；CHK-N001（结语）不可自动修复。
const DIRTY_BLOCKS_TOOL = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "paragraph", text: "发现问题,立即整改。" },
  { kind: "paragraph", text: "落实**属地管理**责任。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

test("ow_normalize 检查模式：正文不变落新修订，报告与覆盖提示经工具层可见（issue-007）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-tools-norm-"));
  let h;
  try {
    h = await bootWithTools(path.join(root, "storage"));
    const { ctx } = h;
    const service = ctx.workdshOfficialWriting;
    const actor = { ...ACTOR };
    const session = await service.createSession(actor, { docType: "notice", subject: "汛期安全生产工作" });
    const outline = await service.proposeOutline(actor, session.id, OUTLINE);
    const draft = await service.generateDraft(actor, session.id, outline.id, DIRTY_BLOCKS_TOOL);
    assert.equal(draft.revision, 1);

    // 检查模式：只传 draft_id。
    const result = await ctx.tools.get("ow_normalize").execute({ draft_id: draft.id }, exec(session.id));
    assert.equal(result.mode, "normalized");
    assert.equal(result.draft.revision, 2, "落新修订");
    assert.equal(result.draft.content, draft.content, "正文逐字节不变");
    assert.equal(result.draft.norm_report.draft_revision, 2, "报告绑定新修订");
    assert.ok(result.draft.norm_report.issues.some((issue) => issue.rule === "CHK-OW001"), "报告问题经工具层可见");
    assert.ok(result.draft.norm_report.issues.every((issue) => issue.fixable !== undefined), "fixable 字段随问题透出");
    assert.equal(result.doc_type_notice, undefined, "已覆盖文种无覆盖提示");
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("ow_normalize 修复模式：只应用 fixable 规则并复检，not_applied 如实返回；修复缺参拒绝（issue-007）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-tools-fix-"));
  let h;
  try {
    h = await bootWithTools(path.join(root, "storage"));
    const { ctx } = h;
    const service = ctx.workdshOfficialWriting;
    const actor = { ...ACTOR };
    const session = await service.createSession(actor, { docType: "notice", subject: "汛期安全生产工作" });
    const outline = await service.proposeOutline(actor, session.id, OUTLINE);
    const draft = await service.generateDraft(actor, session.id, outline.id, DIRTY_BLOCKS_TOOL);

    // 修复缺 expected_revision → 明确拒绝（不静默当检查模式）。
    await assert.rejects(
      ctx.tools.get("ow_normalize").execute({ draft_id: draft.id, rule_ids: ["CHK-OW001"] }, exec(session.id)),
      /ow\/fix-args-required/,
    );

    // 选择性修复：CHK-OW001 + 不可修复的 CHK-N001。
    const fixed = await ctx.tools.get("ow_normalize").execute(
      { draft_id: draft.id, rule_ids: ["CHK-OW001", "CHK-N001"], expected_revision: 1 },
      exec(session.id),
    );
    assert.equal(fixed.mode, "fixed");
    assert.deepEqual([...fixed.applied], ["CHK-OW001"], "只应用 fixable 且被请求的规则");
    assert.ok(fixed.not_applied.includes("CHK-N001"), "不可修复规则如实列入 not_applied");
    assert.equal(fixed.draft.revision, 2);
    assert.equal(fixed.draft.norm_report.draft_revision, 2, "复检报告绑定新修订");
    assert.ok(!fixed.draft.norm_report.issues.some((issue) => issue.rule === "CHK-OW001"), "已修复问题消失");
    assert.ok(fixed.draft.norm_report.issues.some((issue) => issue.rule === "CHK-N001"), "未修复问题仍在报告");
    assert.ok(!fixed.draft.content.includes(","), "半角标点已修复");

    // 修订冲突经工具层保持领域码。
    const conflict = await ctx.tools.get("ow_normalize").execute(
      { draft_id: draft.id, rule_ids: ["CHK-OW007"], expected_revision: 1 },
      exec(session.id),
    ).then(() => null, (error) => error);
    assert.equal(conflict?.code, "ow/revision-conflict");
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
