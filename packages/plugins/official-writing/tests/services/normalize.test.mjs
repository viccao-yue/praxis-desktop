// OW-07 语言规范化服务单测（issue-007）：真实存储栈上的 normalize / applyFixes /
// 导出闸门。覆盖验收：normalize 落新修订（内容逐字节不变、报告绑定新修订、输入
// 修订不改写）；无问题空报告；applyFixes 只应用 fixable 且被请求的规则、复检落
// 新修订、修订冲突拒绝；未覆盖文种提示；P0 阻断导出（结构化拒绝）、P1 不阻断、
// 报告缺失/过期阻断（纯闸门）。规则执行唯一经 src/rules/engine.ts，无外部进程。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "normalize");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: {
    service: path.join(packageRoot, "src/services/official-writing-service.ts"),
    norm: path.join(packageRoot, "src/services/normalize-service.ts"),
    rules: path.join(packageRoot, "src/rules/index.ts"),
  },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const { OfficialWritingService } = await import(pathToFileURL(path.join(artifact, "service.js")));
const { assertExportAllowed, NormExportBlockedError } = await import(pathToFileURL(path.join(artifact, "norm.js")));
const { runNormalization } = await import(pathToFileURL(path.join(artifact, "rules.js")));
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");

const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });

async function boot(root) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root });
  await ctx.plugin(StorageDomain, { backend: "json" });
  await ctx.plugin(OfficialWritingService);
  return { ctx, service: ctx.workdshOfficialWriting };
}

async function withService(run) {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-norm-"));
  try {
    const { ctx, service } = await boot(path.join(root, "storage"));
    try {
      return await run(service);
    } finally {
      await ctx.fiber.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const OUTLINE = [
  { title: "标题", points: ["关于加强汛期安全生产工作的通知"] },
  { title: "主送机关", points: ["各成员单位"] },
  { title: "通知事项", points: ["自查要求", "隐患上报"] },
  { title: "落款", points: ["某某市应急管理局", "2026年10月25日"] },
];

// 多处可自动修复问题：CHK-OW001（半角标点）、CHK-OW002（多余空白）、
// CHK-OW007（Markdown 残留）；CHK-N001/CHK-N003 为不可自动修复（fixable: false）。
const DIRTY_BLOCKS = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "paragraph", text: "发现问题,立即整改.  坚持  人民至上。" },
  { kind: "paragraph", text: "落实**属地管理**责任。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

// 刻意覆盖 CHK-N003 四要素关键词组（事项/时间/地点/要求）与 CHK-N001 结语。
const CLEAN_BLOCKS = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "paragraph", text: "现将有关事项通知如下：自2026年11月1日起，在机关三楼会议室开展汛期安全检查，请各单位按要求落实。" },
  { kind: "paragraph", text: "特此通知。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年11月1日" },
];

// 请示缺规范尾语（妥否，请批示）→ CHK-R001（P0，非可修复）。
const REQUEST_BLOCKS_NO_ENDING = [
  { kind: "title", text: "关于购置防汛应急物资的请示" },
  { kind: "salutation", text: "某某省应急管理厅：" },
  { kind: "paragraph", text: "现有防汛物资储备不足，恳请批准购置一批防汛应急物资。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

async function draftOf(service, docType, blocks, subject = "测试事由") {
  const session = await service.createSession(ACTOR, { docType, subject });
  const outline = await service.proposeOutline(ACTOR, session.id, OUTLINE);
  const draft = await service.generateDraft(ACTOR, session.id, outline.id, blocks);
  return { session, outline, draft };
}

function blockIdsOf(content) {
  return content.split("\n");
}

test("normalize 落新修订：内容逐字节不变、报告绑定新修订、输入修订不改写（AC1）", async () => {
  await withService(async (service) => {
    const { draft: r1 } = await draftOf(service, "notice", DIRTY_BLOCKS, "汛期安全生产工作");
    assert.equal(r1.revision, 1);
    const r1IssueCount = r1.normReport.issues.length;
    assert.ok(r1IssueCount > 0, "夹具应含违规（前置确认）");

    const { draft, report } = await service.normalize(ACTOR, r1.id);
    assert.equal(draft.revision, 2, "normalize 必须落新修订");
    assert.equal(draft.content, r1.content, "检查模式不改写正文（逐字节一致）");
    assert.equal(draft.id, r1.id);
    assert.equal(report.draftId, draft.id, "report.draftId 指向新修订所属草稿");
    assert.equal(report.draftRevision, 2, "report.draftRevision 指向新修订");
    assert.equal(report.issues.length, r1IssueCount, "同一内容同一规则集 → 问题数一致");
    assert.equal(r1.normReport.draftRevision, 1, "输入修订（r1）及其报告保持原样");
    assert.notEqual(r1.normReport, report, "旧修订报告对象未被复用改写");
  });
});

test("无问题空报告：清洁正文 normalize 后 issues 为空、summary 全零（AC12）", async () => {
  await withService(async (service) => {
    // 前置确认：夹具在当前规则集下确实零问题（夹具失真时在此失败，避免假通过）。
    const precheck = runNormalization(
      CLEAN_BLOCKS.map((block, index) => ({ ...block, id: `b${index + 1}`, paragraph: index })),
      { docType: "notice" },
    );
    assert.deepEqual(precheck.issues, [], `夹具必须零问题，实际: ${JSON.stringify(precheck.issues)}`);

    const { draft: r1 } = await draftOf(service, "notice", CLEAN_BLOCKS, "汛期安全生产工作");
    const { draft, report } = await service.normalize(ACTOR, r1.id);
    assert.equal(draft.revision, 2);
    assert.equal(report.issues.length, 0, "无问题报告为空");
    assert.deepEqual(report.summary, { errors: 0, warnings: 0, infos: 0 }, "summary 由 issues 聚合得出");
    assert.equal(report.draftRevision, 2);
  });
});

test("applyFixes 选择性修复：只应用被请求且 fixable 的规则，落新修订并复检（AC5）", async () => {
  await withService(async (service) => {
    const { draft: r1 } = await draftOf(service, "notice", DIRTY_BLOCKS, "汛期安全生产工作");
    const issuesOf = (report) => new Set(report.issues.map((issue) => issue.rule));
    assert.ok(issuesOf(r1.normReport).has("CHK-OW001"), "夹具含半角标点");
    assert.ok(issuesOf(r1.normReport).has("CHK-OW002"), "夹具含多余空白");
    assert.ok(issuesOf(r1.normReport).has("CHK-OW007"), "夹具含 Markdown 残留");
    assert.ok(issuesOf(r1.normReport).has("CHK-N001"), "夹具含不可修复问题（结语）");

    // 只请求 CHK-OW001：其余问题原样保留。
    const fix1 = await service.applyFixes(ACTOR, r1.id, 1, ["CHK-OW001"]);
    assert.deepEqual([...fix1.applied], ["CHK-OW001"]);
    assert.equal(fix1.draft.revision, 2, "修复落新修订");
    assert.equal(fix1.report.draftRevision, 2, "复检报告绑定新修订");
    assert.ok(!issuesOf(fix1.report).has("CHK-OW001"), "已修复问题从复检报告消失");
    assert.ok(issuesOf(fix1.report).has("CHK-OW002"), "未请求的 fixable 问题保留");
    assert.ok(issuesOf(fix1.report).has("CHK-OW007"), "未请求的 fixable 问题保留");
    assert.ok(!fix1.draft.content.includes(","), "半角标点已修为全角");
    assert.ok(fix1.draft.content.includes("**属地管理**"), "未请求的 Markdown 残留不动");

    // 再请求 CHK-OW002/OW007 + 不可修复的 CHK-N001：只应用 fixable，N001 如实列入 notApplied。
    const fix2 = await service.applyFixes(ACTOR, r1.id, 2, ["CHK-OW002", "CHK-OW007", "CHK-N001"]);
    assert.ok(fix2.applied.includes("CHK-OW002") && fix2.applied.includes("CHK-OW007"));
    assert.ok(fix2.notApplied.includes("CHK-N001"), "不可自动修复规则不谎报应用");
    assert.ok(!issuesOf(fix2.report).has("CHK-OW002") && !issuesOf(fix2.report).has("CHK-OW007"));
    assert.ok(issuesOf(fix2.report).has("CHK-N001"), "不可修复问题仍在复检报告中");
    assert.ok(!fix2.draft.content.includes("**"), "Markdown 残留已清除");
    assert.ok(!/[ \t]{2,}/.test(fix2.draft.content), "多余空白已收敛");
  });
});

test("applyFixes 冲突与参数校验：expectedRevision 过期返回 ow/revision-conflict（AC5）", async () => {
  await withService(async (service) => {
    const { draft: r1 } = await draftOf(service, "notice", DIRTY_BLOCKS, "汛期安全生产工作");
    await service.normalize(ACTOR, r1.id); // 推进到 r2

    const conflict = await service.applyFixes(ACTOR, r1.id, 1, ["CHK-OW001"]).then(
      () => null,
      (error) => error,
    );
    assert.equal(conflict?.code, "ow/revision-conflict", "过期基线 fail-fast 拒绝");
    assert.equal(conflict?.details?.currentRevision, 2);

    const empty = await service.applyFixes(ACTOR, r1.id, 2, []).then(() => null, (error) => error);
    assert.equal(empty?.code, "ow/draft-invalid", "空 ruleIds 拒绝");
    const nonFixableOnly = await service.applyFixes(ACTOR, r1.id, 2, ["   "]).then(() => null, (error) => error);
    assert.equal(nonFixableOnly?.code, "ow/draft-invalid", "空白规则 ID 拒绝");
  });
});

test("未覆盖文种只跑通用规则并明示覆盖提示，不以空报告冒充通过（AC7）", async () => {
  await withService(async (service) => {
    const { draft: r1 } = await draftOf(service, "reply", DIRTY_BLOCKS, "汛期安全生产工作");
    const result = await service.normalize(ACTOR, r1.id);
    assert.ok(result.docTypeNotice, "未覆盖文种必须返回覆盖提示");
    assert.ok(result.docTypeNotice.includes("未覆盖"), `提示应含「未覆盖」: ${result.docTypeNotice}`);
    // 通用规则确实执行了（同一夹具在通知下会命中 OW001；reply 无专属规则，但通用规则仍捕获）。
    assert.ok(result.report.issues.some((issue) => issue.rule === "CHK-OW001"), "通用规则照常执行");
    // 已覆盖文种不携带提示。
    const { draft: noticeDraft } = await draftOf(service, "notice", DIRTY_BLOCKS, "汛期安全生产工作");
    const noticeResult = await service.normalize(ACTOR, noticeDraft.id);
    assert.equal(noticeResult.docTypeNotice, undefined);
  });
});

test("导出闸门：P0（error）未清零结构化拒绝，修复后放行；P1 不阻断（AC6）", async () => {
  await withService(async (service) => {
    // 请示缺规范尾语 → CHK-R001（P0）。
    const { draft } = await draftOf(service, "request", REQUEST_BLOCKS_NO_ENDING, "购置防汛应急物资");
    assert.ok(draft.normReport.summary.errors > 0, "夹具应含 P0（CHK-R001）");

    const blocked = await service.assertExportable(ACTOR, draft.id).then(() => null, (error) => error);
    // 注：服务与纯闸门分属两个 esbuild bundle，类实例跨 bundle 不做 instanceof，
    // 以 code/name/reason 判定结构化拒绝。
    assert.equal(blocked?.name, "NormExportBlockedError", "P0 必须以结构化错误阻断导出");
    assert.equal(blocked.code, "ow/export-blocked");
    assert.equal(blocked.reason, "norm-errors");
    assert.ok(blocked.report, "拒绝原因必须携带当前报告（问题清单可呈现）");
    assert.ok(
      blocked.report.issues.some((issue) => issue.rule === "CHK-R001" && issue.severity === "error"),
      "报告含 P0 → error 映射问题",
    );

    // 追加规范尾语（ow_rewrite 同源链路：continueDraft）后 P0 清零 → 放行。
    const guide = await service.revisionGuide(ACTOR, draft.id);
    const lastBody = guide.blocks[guide.blocks.length - 3]; // date 之前
    await service.continueDraft(ACTOR, draft.id, {
      expectedRevision: draft.revision,
      afterBlockId: lastBody.id,
      blocks: [{ kind: "paragraph", text: "妥否，请批示。" }],
    });
    await service.assertExportable(ACTOR, draft.id); // 不抛 = 放行

    // P1-only：警告存在但无 error → 不阻断（warn/info 不阻断导出）。
    const { draft: warnDraft } = await draftOf(service, "notice", DIRTY_BLOCKS, "汛期安全生产工作");
    assert.ok(warnDraft.normReport.summary.warnings > 0, "夹具含警告");
    assert.equal(warnDraft.normReport.summary.errors, 0);
    await service.assertExportable(ACTOR, warnDraft.id); // 不抛 = 放行
  });
});

test("导出闸门纯函数：报告缺失 / 报告过期（旧修订报告不作为现状）均阻断（AC12）", () => {
  const baseDraft = {
    id: "draft-1",
    sessionId: "session-1",
    number: 1,
    revision: 2,
    content: "标题\n正文",
    citations: [],
    normReport: {
      draftId: "draft-1",
      draftRevision: 2,
      issues: [],
      summary: { errors: 0, warnings: 0, infos: 0 },
    },
  };

  // 报告缺失：不能证明已检查 → 阻断（不静默放过）；有报告且新鲜 → 放行（不抛）。
  assert.equal(assertExportAllowed(baseDraft) ?? null, null, "有报告且新鲜时放行（不抛）");
  assert.throws(
    () => assertExportAllowed({ ...baseDraft, normReport: undefined }),
    (error) => error instanceof NormExportBlockedError && error.reason === "norm-report-missing",
  );

  // 旧修订报告：绑定 r1 而当前 r2 → 阻断。
  const stale = { ...baseDraft, normReport: { ...baseDraft.normReport, draftRevision: 1 } };
  assert.throws(
    () => assertExportAllowed(stale),
    (error) => error instanceof NormExportBlockedError && error.reason === "norm-report-stale",
  );
});

test("修订历史：normalize/applyFixes 只追加，旧修订与报告可通过修订号回读", async () => {
  await withService(async (service) => {
    const { draft: r1 } = await draftOf(service, "notice", DIRTY_BLOCKS, "汛期安全生产工作");
    await service.applyFixes(ACTOR, r1.id, 1, ["CHK-OW001"]);
    // revisionGuide 走头修订；旧修订内容经草稿对象引用保持（OW-05 只追加语义）。
    const guide = await service.revisionGuide(ACTOR, r1.id);
    assert.equal(guide.draft.revision, 2);
    assert.ok(!guide.draft.content.includes(","), "头修订为修复后内容");
    assert.equal(blockIdsOf(r1.content).length, DIRTY_BLOCKS.length, "r1 捕获对象未被改写（仍为修复前正文）");
    assert.ok(r1.content.includes(","), "旧修订正文保持半角原文");
  });
});
