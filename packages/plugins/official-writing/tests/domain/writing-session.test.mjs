// OW-04 写作会话业务服务单测（issue-004）：createWritingSession 的登记键/别名解析、
// 主题拒绝（空/超长）、所有权校验、会话构造；sessionLayoutCheck 证明版式参数唯一来自
// src/layout/gb9704.ts。esbuild 打包后以 node:test 运行。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "services");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { services: path.join(packageRoot, "src/services/index.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const {
  createWritingSession,
  sessionLayoutCheck,
  WritingSessionError,
} = await import(pathToFileURL(path.join(artifact, "services.js")));

const OWNER = Object.freeze({ organizationId: "org-1", ownerPrincipalId: "user-1", scope: "personal" });

function errorCode(fn) {
  try {
    fn();
  } catch (error) {
    if (error instanceof WritingSessionError) return error.code;
    throw error;
  }
  return undefined;
}

test("createWritingSession：登记键 + 合法主题构造会话，canonical 键落 docType", () => {
  const session = createWritingSession({
    docType: "report",
    subject: "  关于2026年度工作总结的报告  ",
    owner: OWNER,
    id: "ow-session-fixed",
    now: "2026-10-25T00:00:00.000Z",
  });
  assert.equal(session.id, "ow-session-fixed");
  assert.equal(session.docType, "report");
  assert.equal(session.subject, "关于2026年度工作总结的报告");
  assert.deepEqual({ ...session.owner }, { ...OWNER });
  assert.equal(session.createdAt, "2026-10-25T00:00:00.000Z");
  assert.equal(session.updatedAt, session.createdAt);
  assert.ok(!Number.isNaN(Date.parse(session.createdAt)), "时间戳必须为 ISO 8601");
  assert.equal(session.currentDraftId, undefined, "未生成草稿时不得伪造 currentDraftId");
});

test("createWritingSession：中文别名归一到登记键（通知→notice、总结→summary 等）", () => {
  const aliases = {
    通知: "notice",
    报告: "report",
    请示: "request",
    批复: "reply",
    纪要: "minutes",
    简报: "briefing",
    总结: "summary",
    函: "letter",
    回复: "response",
  };
  for (const [alias, key] of Object.entries(aliases)) {
    const session = createWritingSession({ docType: alias, subject: "主题", owner: OWNER });
    assert.equal(session.docType, key, alias);
  }
});

test("createWritingSession：未登记文种明确拒绝（ow/doc-type-unknown），不静默接受开放字符串", () => {
  for (const docType of ["announcement", "公告", ""]) {
    assert.equal(errorCode(() => createWritingSession({ docType, subject: "主题", owner: OWNER })), "ow/doc-type-unknown");
  }
  try {
    createWritingSession({ docType: "公告", subject: "主题", owner: OWNER });
    assert.fail("必须抛出 WritingSessionError");
  } catch (error) {
    assert.ok(error instanceof WritingSessionError);
    assert.ok(error.message.includes("未登记"));
  }
});

test("createWritingSession：空主题与超长主题分别以专用错误码拒绝", () => {
  assert.equal(errorCode(() => createWritingSession({ docType: "report", subject: "", owner: OWNER })), "ow/subject-empty");
  assert.equal(errorCode(() => createWritingSession({ docType: "report", subject: "   ", owner: OWNER })), "ow/subject-empty");
  assert.equal(
    errorCode(() => createWritingSession({ docType: "report", subject: "长".repeat(121), owner: OWNER })),
    "ow/subject-too-long",
  );
  // 边界：120 码点通过。
  const session = createWritingSession({ docType: "report", subject: "长".repeat(120), owner: OWNER });
  assert.equal(session.subject.length, 120);
});

test("createWritingSession：所有权不合法拒绝（ow/owner-invalid），复用官方治理契约校验", () => {
  assert.equal(
    errorCode(() => createWritingSession({ docType: "report", subject: "主题", owner: { ownerPrincipalId: "u", scope: "personal" } })),
    "ow/owner-invalid",
  );
  assert.equal(
    errorCode(() => createWritingSession({ docType: "report", subject: "主题", owner: { ...OWNER, scope: "project" } })),
    "ow/owner-invalid",
    "project scope 缺 projectId 必须拒绝",
  );
});

test("createWritingSession：缺省 id/now 生成 ow-session-<uuid> 与 ISO 时间戳", () => {
  const a = createWritingSession({ docType: "notice", subject: "主题", owner: OWNER });
  const b = createWritingSession({ docType: "notice", subject: "主题", owner: OWNER });
  assert.ok(a.id.startsWith("ow-session-"));
  assert.notEqual(a.id, b.id, "默认 id 必须唯一");
  assert.ok(!Number.isNaN(Date.parse(a.createdAt)));
});

test("sessionLayoutCheck：版式参数唯一来自 src/layout/gb9704.ts（国标默认值可复核）", () => {
  const check = sessionLayoutCheck();
  assert.equal(check.ok, true);
  // 以下数值是 gb9704.ts 国标表的值：若服务层出现第二套参数表，此处即失败。
  assert.deepEqual({ ...check.params.paper }, { widthMm: 210, heightMm: 297 });
  assert.equal(check.params.lineSpacingPt, 29);
  assert.equal(check.params.firstLineIndentChars, 2);
  assert.equal(check.params.defaultFont?.eastAsia, "仿宋_GB2312");
  assert.equal(check.params.defaultFont?.sizePt, 16);
  assert.equal(check.params.pageNumber?.decorator, "一字线");
});

test("sessionLayoutCheck：机关覆盖项透传且仍经版式校验，不自建校验规则", () => {
  // 容差内覆盖：天头 38mm（297−38−35 = 224，与版心高相差 1mm ≤ ±1mm 容差）。
  const within = sessionLayoutCheck({ marginMm: { top: 38 } });
  assert.equal(within.params.marginMm.top, 38, "覆盖项必须生效");
  assert.equal(within.ok, true);
  // 越界覆盖：天头 40mm 使版心高反算不符，必须以违规表达（不自建第二套校验兜底）。
  const beyond = sessionLayoutCheck({ marginMm: { top: 40 } });
  assert.equal(beyond.params.marginMm.top, 40);
  assert.equal(beyond.ok, false);
  assert.ok(beyond.violations.some((v) => v.rule === "text-area-height"));
});
