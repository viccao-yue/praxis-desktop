// OW-03 规范化规则引擎单测（issue-003）：severity 映射常量、规则 ID 唯一性、docType 过滤与未知文种提示、
// P0/P1/P2 各至少 2 条规则的正反例、fix 应用幂等、fixable 语义、纯函数不改动输入、location 定位。
// 纯 TS 模块，无运行时依赖：esbuild 打包后以 node:test 运行（与 layout 测试同一模式）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "rules");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { rules: path.join(packageRoot, "src/rules/index.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const {
  SEVERITY_TO_LEVEL,
  COMMON_RULES,
  NOTICE_RULES,
  REPORT_RULES,
  REQUEST_RULES,
  getAllRules,
  assertUniqueRuleIds,
  getRulesForDocType,
  SUPPORTED_DOC_TYPES,
  runNormalization,
  applyFixes,
} = await import(pathToFileURL(path.join(artifact, "rules.js")));

/** 构造规范化块（测试数据便捷工厂）。 */
const block = (id, kind, text, extra = {}) => ({ id, kind, text, ...extra });

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

function issuesOf(report, ruleId) {
  return report.issues.filter((i) => i.rule === ruleId);
}

// ---------------------------------------------------------------------------
// severity 映射：单一常量、冻结、不散落
// ---------------------------------------------------------------------------
test("SEVERITY_TO_LEVEL 为唯一映射常量：P0→error / P1→warn / P2→info，且运行时冻结", () => {
  assert.deepEqual({ ...SEVERITY_TO_LEVEL }, { P0: "error", P1: "warn", P2: "info" });
  assert.throws(() => {
    SEVERITY_TO_LEVEL.P0 = "warn";
  });
});

// ---------------------------------------------------------------------------
// 规则 ID 唯一性
// ---------------------------------------------------------------------------
test("内置规则 ID 全局唯一；assertUniqueRuleIds 对重复 ID 抛错", () => {
  const all = getAllRules();
  assert.ok(all.length >= COMMON_RULES.length + 8); // 通用 8 条 + 文种专属 8 条（notice 3 + report 3 + request 2）
  assert.equal(new Set(all.map((r) => r.id)).size, all.length);
  assert.throws(() => assertUniqueRuleIds([{ id: "CHK-X1", severity: "P0", field: "title", expected: { kind: "required" }, message: "a" }, { id: "CHK-X1", severity: "P1", field: "title", expected: { kind: "required" }, message: "b" }]), /CHK-X1/);
});

test("首批 3 类文种规则数据与上游 YAML 条数一致（notice 3 / report 3 / request 2）", () => {
  assert.equal(NOTICE_RULES.length, 3);
  assert.equal(REPORT_RULES.length, 3);
  assert.equal(REQUEST_RULES.length, 2); // CHK-R002（一文一事）未移植
});

// ---------------------------------------------------------------------------
// docType 过滤与未知文种提示
// ---------------------------------------------------------------------------
test("getRulesForDocType：notice = 通用 + 3 条专属；未知文种仅通用规则并明确提示", () => {
  const notice = getRulesForDocType("notice");
  assert.equal(notice.docTypeCovered, true);
  assert.equal(notice.docTypeNotice, undefined);
  assert.equal(notice.rules.length, COMMON_RULES.length + NOTICE_RULES.length);
  assert.ok(notice.rules.some((r) => r.id === "CHK-N001"));

  const unknown = getRulesForDocType("函");
  assert.equal(unknown.docTypeCovered, false);
  assert.match(unknown.docTypeNotice, /该类文种专属规则未覆盖/);
  assert.deepEqual(unknown.rules, COMMON_RULES);
  assert.deepEqual([...SUPPORTED_DOC_TYPES], ["notice", "report", "request"]);
});

test("未知文种即使零违规也不冒充通过：报告携带未覆盖提示", () => {
  const blocks = [
    block("t1", "title", "关于XX的函"),
    block("s1", "salutation", "各科室："),
    block("p1", "paragraph", "正文内容如下，请遵照执行。", { paragraph: 1 }),
    block("d1", "date", "2026年10月25日"),
  ];
  const report = runNormalization(deepFreeze(blocks), { docType: "函" });
  assert.equal(report.docTypeCovered, false);
  assert.ok(report.docTypeNotice.includes("该类文种专属规则未覆盖"));
  assert.equal(report.issues.length, 0); // 通用规则全过
  assert.deepEqual(report.summary, { errors: 0, warnings: 0, infos: 0 });
});

// ---------------------------------------------------------------------------
// P0 规则正反例（CHK-OW101 标题必备 / CHK-R001 请示结语）
// ---------------------------------------------------------------------------
test("P0 CHK-OW101 标题必备：缺标题报 error 且 blockId 为空串；有标题不报", () => {
  const missing = runNormalization([block("p1", "paragraph", "正文", { paragraph: 1 })], { docType: "notice" });
  const issues = issuesOf(missing, "CHK-OW101");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "error");
  assert.equal(issues[0].fixable, false);
  assert.equal(issues[0].location.blockId, "");

  const present = runNormalization([block("t1", "title", "关于XX的通知")], { docType: "notice" });
  assert.equal(issuesOf(present, "CHK-OW101").length, 0);
});

test("P0 CHK-R001 请示结语：缺结语报 error；含「妥否，请批示。」（带句号）不报", () => {
  const without = [
    block("t1", "title", "关于申请经费的请示"),
    block("s1", "salutation", "市教育局："),
    block("p1", "paragraph", "因业务需要，申请专项经费。", { paragraph: 1 }),
  ];
  const report = runNormalization(without, { docType: "request" });
  const issues = issuesOf(report, "CHK-R001");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "error");
  assert.equal(issues[0].fixable, false);
  assert.equal(issues[0].location.blockId, "p1");

  const withEnding = [
    ...without,
    block("p2", "paragraph", "妥否，请批示。", { paragraph: 2 }),
  ];
  assert.equal(issuesOf(runNormalization(withEnding, { docType: "request" }), "CHK-R001").length, 0);
});

// ---------------------------------------------------------------------------
// P1 规则正反例（CHK-OW001 标点 / CHK-OW003 序号 / CHK-OW006 日期 / CHK-N002 标题格式 / CHK-R003 主送机关）
// ---------------------------------------------------------------------------
test("P1 CHK-OW001 半角标点：邻接汉字才判定；「3.5」与西文不受影响；range 指向首个命中", () => {
  const text = "现将有关事项通知如下,请遵照执行。";
  const blocks = [block("t1", "title", "关于XX的通知"), block("p1", "paragraph", text, { paragraph: 1 })];
  const report = runNormalization(deepFreeze(blocks), { docType: "notice" });
  const issues = issuesOf(report, "CHK-OW001");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "warn");
  assert.equal(issues[0].fixable, true);
  assert.deepEqual(issues[0].location.range, [text.indexOf(","), text.indexOf(",") + 1]);
  assert.equal(issues[0].location.blockId, "p1");

  const clean = "投入3.5亿元，见GB/T 9704-2012。";
  assert.equal(issuesOf(runNormalization([block("p1", "paragraph", clean, { paragraph: 1 })], { docType: "notice" }), "CHK-OW001").length, 0);
});

test("P1 CHK-OW003 序号体系：一级「1、」违规、「一、」合规；小数歧义（3.5亿元）跳过；无序号标题不判", () => {
  const mk = (text, level = 1) => [block("t1", "title", "关于XX的通知"), block("h1", "heading", text, { level, paragraph: 1 })];
  const bad = runNormalization(deepFreeze(mk("1、总体要求")), { docType: "notice" });
  assert.equal(issuesOf(bad, "CHK-OW003").length, 1);

  for (const [text, level] of [["一、总体要求", 1], ["（一）具体措施", 2], ["1. 检查方式", 3], ["（1）人员安排", 4], ["总体要求", 1], ["3.5亿元资金安排", 1], ["2026年工作要点", 1]]) {
    assert.equal(issuesOf(runNormalization(mk(text, level), { docType: "notice" }), "CHK-OW003").length, 0, text);
  }
});

test("P1 CHK-OW006 成文日期格式：「2026.10.25」违规，「2026年10月25日」合规；无日期块不报", () => {
  const mk = (date) => [block("t1", "title", "关于XX的通知"), block("d1", "date", date)];
  const bad = runNormalization(deepFreeze(mk("2026.10.25")), { docType: "notice" });
  const issues = issuesOf(bad, "CHK-OW006");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "warn");
  assert.equal(issues[0].fixable, true);

  for (const date of ["2026年10月25日", "2026年1月5日"]) {
    assert.equal(issuesOf(runNormalization(mk(date), { docType: "notice" }), "CHK-OW006").length, 0, date);
  }
  assert.equal(issuesOf(runNormalization([block("t1", "title", "关于XX的通知")], { docType: "notice" }), "CHK-OW006").length, 0);
});

test("P1 CHK-N002 / CHK-RPT002 / CHK-R003 专属规则正反例", () => {
  // CHK-N002：标题须含「关于」和「通知」
  const badTitle = runNormalization([block("t1", "title", "季度工作安排")], { docType: "notice" });
  assert.equal(issuesOf(badTitle, "CHK-N002").length, 1);
  const okTitle = runNormalization([block("t1", "title", "关于季度工作安排的通知")], { docType: "notice" });
  assert.equal(issuesOf(okTitle, "CHK-N002").length, 0);

  // CHK-RPT002：报告三要素（关键词组 ≥ 3）
  const badReport = runNormalization([block("p1", "paragraph", "上半年完成了一定的工作。", { paragraph: 1 })], { docType: "report" });
  assert.equal(issuesOf(badReport, "CHK-RPT002").length, 1);
  const okReport = runNormalization(
    [block("p1", "paragraph", "工作开展情况良好。", { paragraph: 1 }), block("p2", "paragraph", "仍存在不足和问题。", { paragraph: 2 }), block("p3", "paragraph", "下一步计划如下。", { paragraph: 3 })],
    { docType: "report" },
  );
  assert.equal(issuesOf(okReport, "CHK-RPT002").length, 0);

  // CHK-R003：主送机关仅一个
  const twoRecipients = [
    block("t1", "title", "关于申请经费的请示"),
    block("s1", "salutation", "市教育局："),
    block("s2", "salutation", "市财政局："),
  ];
  const report = runNormalization(twoRecipients, { docType: "request" });
  const issues = issuesOf(report, "CHK-R003");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].location.blockId, "s2");
  assert.equal(issues[0].fixable, false);
});

// ---------------------------------------------------------------------------
// P2 规则正反例（CHK-OW002 空白 / CHK-OW004 空段落 / CHK-OW005 称谓 / CHK-OW007 Markdown / CHK-N001 结语 / CHK-RPT003）
// ---------------------------------------------------------------------------
test("P2 CHK-OW002 多余空白：连续空格/首尾空白/全角空格/制表符均违规", () => {
  const cases = ["正文  双空格", " 前导空格", "尾随空格 ", "全角　空格", "制表\t符"];
  for (const text of cases) {
    const report = runNormalization([block("p1", "paragraph", text, { paragraph: 1 })], { docType: "notice" });
    assert.equal(issuesOf(report, "CHK-OW002").length, 1, text);
    assert.equal(issuesOf(report, "CHK-OW002")[0].fixable, true);
  }
  const clean = runNormalization([block("p1", "paragraph", "正文 GB/T 9704", { paragraph: 1 })], { docType: "notice" });
  assert.equal(issuesOf(clean, "CHK-OW002").length, 0);
});

test("P2 CHK-OW004 空段落：空串与纯空白段落违规，非空段落不报", () => {
  const blocks = [block("t1", "title", "关于XX的通知"), block("p1", "paragraph", "  ", { paragraph: 1 }), block("p2", "paragraph", "正文", { paragraph: 2 })];
  const report = runNormalization(deepFreeze(blocks), { docType: "notice" });
  const issues = issuesOf(report, "CHK-OW004");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].location.blockId, "p1");
  assert.deepEqual(issues[0].location.range, [0, 0]);
});

test("P2 CHK-OW005 称谓格式：前导空白或非全角冒号结尾违规；顶格全角冒号合规", () => {
  for (const text of [" 各科室", "各科室", "各科室:", "各科室。"]) {
    const report = runNormalization([block("s1", "salutation", text)], { docType: "notice" });
    assert.equal(issuesOf(report, "CHK-OW005").length, 1, text);
  }
  const clean = runNormalization([block("s1", "salutation", "各科室：")], { docType: "notice" });
  assert.equal(issuesOf(clean, "CHK-OW005").length, 0);
  // 空称谓块属内容完整性问题，不判格式（其 fix 亦不补冒号），避免「fixable 但修复清不掉」的不一致
  const empty = runNormalization([block("s1", "salutation", "")], { docType: "notice" });
  assert.equal(issuesOf(empty, "CHK-OW005").length, 0);
});

test("P2 CHK-OW007 Markdown 残留：行首 #、行首列表符、** 加粗违规；序号「1.」不误报", () => {
  for (const text of ["## 一、总体要求", "- 检查方式", "**重点**内容"]) {
    const report = runNormalization([block("p1", "paragraph", text, { paragraph: 1 })], { docType: "notice" });
    assert.equal(issuesOf(report, "CHK-OW007").length, 1, text);
  }
  const clean = runNormalization([block("p1", "paragraph", "1. 检查方式与加粗标记均不存在", { paragraph: 1 })], { docType: "notice" });
  assert.equal(issuesOf(clean, "CHK-OW007").length, 0); // 「1.」序号合法且无 Markdown 标记
});

test("P2 CHK-N001 / CHK-RPT001 / CHK-RPT003 结语与标题正反例", () => {
  // 结语检查作用于最后一个正文段落块
  const bad = [block("t1", "title", "关于XX的通知"), block("p1", "paragraph", "正文内容。", { paragraph: 1 })];
  const report = runNormalization(deepFreeze(bad), { docType: "notice" });
  const issues = issuesOf(report, "CHK-N001");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "info");
  assert.equal(issues[0].fixable, false);
  assert.equal(issues[0].location.blockId, "p1");
  const ok = [block("t1", "title", "关于XX的通知"), block("p1", "paragraph", "特此通知。", { paragraph: 1 })];
  assert.equal(issuesOf(runNormalization(ok, { docType: "notice" }), "CHK-N001").length, 0);

  const rptOk = [block("t1", "title", "关于年度工作的报告"), block("p1", "paragraph", "特此报告。", { paragraph: 1 })];
  const rptReport = runNormalization(rptOk, { docType: "report" });
  assert.equal(issuesOf(rptReport, "CHK-RPT001").length, 0);
  assert.equal(issuesOf(rptReport, "CHK-RPT003").length, 0);
  const rptBad = runNormalization([block("t1", "title", "年度工作总结")], { docType: "report" });
  assert.equal(issuesOf(rptBad, "CHK-RPT003").length, 1);
});

// ---------------------------------------------------------------------------
// 汇总计数与报告形状
// ---------------------------------------------------------------------------
test("summary 计数：1 个 P0 + 1 个 P1 + 1 个 P2 违规 → errors 1 / warnings 1 / infos 1", () => {
  const blocks = [
    block("t1", "title", "关于申请经费的请示"),
    block("s1", "salutation", "市教育局："),
    block("p1", "paragraph", "申请内容,如下  请审批。", { paragraph: 1 }),
  ];
  const report = runNormalization(deepFreeze(blocks), { docType: "request" });
  assert.deepEqual(report.summary, { errors: 1, warnings: 1, infos: 1 });
  assert.equal(report.docType, "request");
  assert.equal(report.docTypeCovered, true);
});

// ---------------------------------------------------------------------------
// applyFixes：幂等、不改语义、ruleIds 收窄、不可修复规则不进入应用列表
// ---------------------------------------------------------------------------
const FIXTURE_BLOCKS = deepFreeze([
  block("t1", "title", "关于2026年度安全生产检查的通知"),
  block("s1", "salutation", " 各科室"),
  block("p1", "paragraph", "现将有关事项通知如下,请遵照执行。", { paragraph: 1 }),
  block("h1", "heading", "1、检查时间安排", { level: 1, paragraph: 2 }),
  block("p2", "paragraph", "定于10月开展检查,  覆盖全部科室。", { paragraph: 3 }),
  block("p3", "paragraph", "  ", { paragraph: 4 }),
  block("d1", "date", "2026.10.25"),
]);

test("applyFixes：一次修复后相关规则全部清零，结语等不可修复规则如实保留", () => {
  const report = runNormalization(FIXTURE_BLOCKS, { docType: "notice" });
  const { blocks, applied } = applyFixes(FIXTURE_BLOCKS, report);
  assert.deepEqual(applied.sort(), ["CHK-OW001", "CHK-OW002", "CHK-OW003", "CHK-OW004", "CHK-OW005", "CHK-OW006"]);
  assert.deepEqual(
    blocks.map((b) => [b.kind, b.text]),
    [
      ["title", "关于2026年度安全生产检查的通知"],
      ["salutation", "各科室："],
      ["paragraph", "现将有关事项通知如下，请遵照执行。"],
      ["heading", "一、检查时间安排"],
      ["paragraph", "定于10月开展检查， 覆盖全部科室。"],
      ["date", "2026年10月25日"],
    ],
  );
  // 复检：可修复规则清零；CHK-N001 结语（语义层）如实保留
  const rechecked = runNormalization(blocks, { docType: "notice" });
  for (const ruleId of ["CHK-OW001", "CHK-OW002", "CHK-OW003", "CHK-OW004", "CHK-OW005", "CHK-OW006"]) {
    assert.equal(issuesOf(rechecked, ruleId).length, 0, ruleId);
  }
  assert.equal(issuesOf(rechecked, "CHK-N001").length, 1);
});

test("applyFixes 幂等：对已修复结果重复应用得到完全相同的块列表", () => {
  const report = runNormalization(FIXTURE_BLOCKS, { docType: "notice" });
  const once = applyFixes(FIXTURE_BLOCKS, report).blocks;
  const twice = applyFixes(once, report).blocks;
  assert.deepEqual(twice, once);
  // 幂等性在多轮后仍成立
  const thrice = applyFixes(twice, runNormalization(twice, { docType: "notice" })).blocks;
  assert.deepEqual(thrice, once);
});

test("applyFixes 不改写语义：标题/正文主体保留，仅前缀与标点变化；输入块不被改动", () => {
  const snapshot = JSON.parse(JSON.stringify(FIXTURE_BLOCKS));
  const report = runNormalization(FIXTURE_BLOCKS, { docType: "notice" });
  const { blocks } = applyFixes(FIXTURE_BLOCKS, report);
  assert.equal(blocks.find((b) => b.id === "h1").text, "一、检查时间安排"); // 尾部语义保留
  assert.equal(blocks.find((b) => b.id === "p1").text, "现将有关事项通知如下，请遵照执行。");
  assert.equal(blocks.find((b) => b.id === "t1").text, "关于2026年度安全生产检查的通知");
  assert.deepEqual(FIXTURE_BLOCKS, snapshot); // 纯函数：输入未变
});

test("applyFixes ruleIds 收窄：只应用指定规则", () => {
  const report = runNormalization(FIXTURE_BLOCKS, { docType: "notice" });
  const { blocks, applied } = applyFixes(FIXTURE_BLOCKS, report, ["CHK-OW003"]);
  assert.deepEqual(applied, ["CHK-OW003"]);
  assert.equal(blocks.find((b) => b.id === "h1").text, "一、检查时间安排");
  assert.equal(blocks.find((b) => b.id === "p1").text, "现将有关事项通知如下,请遵照执行。"); // 标点未动
});

test("applyFixes 跳过不可修复规则：仅选 fixable=false 规则时 applied 为空、块不变", () => {
  const blocks = [block("t1", "title", "季度工作安排"), block("p1", "paragraph", "特此通知。", { paragraph: 1 })];
  const report = runNormalization(blocks, { docType: "notice" });
  assert.ok(issuesOf(report, "CHK-N002").length === 1); // 不可修复（标题语义）
  const { blocks: out, applied } = applyFixes(blocks, report, ["CHK-N002"]);
  assert.deepEqual(applied, []);
  assert.deepEqual(out, blocks);
});

test("fix 动作覆盖 Markdown 残留与序号四层级互转", () => {
  const blocks = [
    block("t1", "title", "关于XX的通知"),
    block("p1", "paragraph", "## 检查安排", { paragraph: 1 }),
    block("p2", "paragraph", "**重点**是安全", { paragraph: 2 }),
    block("h1", "heading", "（一）总体要求", { level: 1, paragraph: 3 }),
    block("h2", "heading", "（1）具体措施", { level: 2, paragraph: 4 }),
    block("h3", "heading", "三、组织保障", { level: 3, paragraph: 5 }),
    block("h4", "heading", "（三）具体分工", { level: 4, paragraph: 6 }),
  ];
  const report = runNormalization(deepFreeze(blocks), { docType: "notice" });
  const { blocks: fixed, applied } = applyFixes(blocks, report);
  assert.ok(applied.includes("CHK-OW007"));
  assert.ok(applied.includes("CHK-OW003"));
  const textOf = (id) => fixed.find((b) => b.id === id).text;
  assert.equal(textOf("p1"), "检查安排");
  assert.equal(textOf("p2"), "重点是安全");
  assert.equal(textOf("h1"), "一、总体要求");
  assert.equal(textOf("h2"), "（一）具体措施");
  assert.equal(textOf("h3"), "3.组织保障");
  assert.equal(textOf("h4"), "（3）具体分工");
  assert.equal(issuesOf(runNormalization(fixed, { docType: "notice" }), "CHK-OW007").length, 0);
  assert.equal(issuesOf(runNormalization(fixed, { docType: "notice" }), "CHK-OW003").length, 0);
});

test("日期修复覆盖分隔符与全角数字变体，且不可解析文本保持原样（不谎报修复）", () => {
  const mk = (date) => [block("t1", "title", "关于XX的通知"), block("d1", "date", date)];
  for (const [raw, fixed] of [["2026-10-25", "2026年10月25日"], ["2026/1/5", "2026年1月5日"], ["２０２６年10月25日", "2026年10月25日"], ["2026年10月25", "2026年10月25日"]]) {
    const blocks = mk(raw);
    const report = runNormalization(blocks, { docType: "notice" });
    const { blocks: out } = applyFixes(blocks, report, ["CHK-OW006"]);
    assert.equal(out.find((b) => b.id === "d1").text, fixed, raw);
    assert.equal(issuesOf(runNormalization(out, { docType: "notice" }), "CHK-OW006").length, 0, raw);
  }
  const garbage = [block("t1", "title", "关于XX的通知"), block("d1", "date", "近日印发")];
  const { blocks: unchanged } = applyFixes(garbage, runNormalization(garbage, { docType: "notice" }), ["CHK-OW006"]);
  assert.equal(unchanged.find((b) => b.id === "d1").text, "近日印发");
});

test("称谓修复：前导空白剔除、半角/句号结尾归一为全角冒号；空称谓块不自动补冒号", () => {
  const mk = (text) => [block("t1", "title", "关于XX的通知"), block("s1", "salutation", text)];
  for (const [raw, fixed] of [[" 各科室", "各科室："], ["各科室:", "各科室："], ["各科室。", "各科室："], ["各科室", "各科室："]]) {
    const blocks = mk(raw);
    const { blocks: out } = applyFixes(blocks, runNormalization(blocks, { docType: "notice" }), ["CHK-OW005"]);
    assert.equal(out.find((b) => b.id === "s1").text, fixed, raw);
    assert.equal(issuesOf(runNormalization(out, { docType: "notice" }), "CHK-OW005").length, 0, raw);
  }
  const empty = [block("t1", "title", "关于XX的通知"), block("s1", "salutation", "  ")];
  const { blocks: kept } = applyFixes(empty, runNormalization(empty, { docType: "notice" }), ["CHK-OW005"]);
  assert.equal(kept.find((b) => b.id === "s1").text, "  ");
});
