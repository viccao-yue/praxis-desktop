// OW-02 版式引擎单测（issue-002）：单位换算精度、默认版式映射、行距自洽（29pt 通过 / 33pt 拒绝）、
// 异常纸张拒绝、边距反算不符拒绝、页码单双页参数、机关覆盖项、非法输入不抛异常不模糊成功。
// 纯 TS 模块，无运行时依赖：esbuild 打包后以 node:test 运行（与 office 插件测试同一模式）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "layout");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { layout: path.join(packageRoot, "src/layout/index.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const {
  mmToTwips,
  ptToHalfPoints,
  charsToTwips,
  ptToMm,
  DEFAULT_GB9704_PARAMS,
  resolveGb9704Params,
  validateGb9704,
  checkLayout,
} = await import(pathToFileURL(path.join(artifact, "layout.js")));

// ---------------------------------------------------------------------------
// 单位换算精度
// ---------------------------------------------------------------------------
test("mmToTwips 与 office 生成器（OW-01）换算逐值一致", () => {
  // 对照 docx-layout.test.mjs 产出的 pgSz/pgMar：11906×16838、top 2098 / right 1474 / bottom 1984 / left 1587
  assert.equal(mmToTwips(210), 11906);
  assert.equal(mmToTwips(297), 16838);
  assert.equal(mmToTwips(37), 2098);
  assert.equal(mmToTwips(26), 1474);
  assert.equal(mmToTwips(35), 1984);
  assert.equal(mmToTwips(28), 1587);
  assert.equal(mmToTwips(0), 0);
});

test("ptToHalfPoints / charsToTwips / ptToMm 精度", () => {
  assert.equal(ptToHalfPoints(16), 32); // 3 号
  assert.equal(ptToHalfPoints(14), 28); // 4 号
  assert.equal(ptToHalfPoints(22), 44); // 2 号
  assert.equal(charsToTwips(16, 2), 640); // 对照 docx w:firstLine="640"
  assert.equal(charsToTwips(14, 1), 280);
  assert.ok(Math.abs(ptToMm(29) - 225 / 22) < 0.01); // 29pt ≈ 版心高 ÷ 22 行
});

// ---------------------------------------------------------------------------
// 默认参数与 checkLayout（29pt 行距自洽通过）
// ---------------------------------------------------------------------------
const GB_OFFICE_LAYOUT = {
  paper: { widthMm: 210, heightMm: 297 },
  marginMm: { top: 37, right: 26, bottom: 35, left: 28 },
  lineSpacingPt: 29,
  firstLineIndentChars: 2,
  defaultFont: { eastAsia: "仿宋_GB2312", latin: "Times New Roman", sizePt: 16 },
  pageNumber: {
    format: "decimal",
    fontEastAsia: "宋体",
    sizePt: 14,
    alignment: "outside",
    decorator: "一字线",
    distanceFromBodyMm: 7,
  },
};

test("默认国标参数通过校验，toOfficeLayout 字段与方案 §4.2 一一对应", () => {
  const check = checkLayout();
  assert.equal(check.ok, true);
  assert.deepEqual(check.violations, []);
  assert.deepEqual(check.params, GB_OFFICE_LAYOUT);
});

test("resolveGb9704Params 暴露 §4.2 全部参数（含未映射 office 契约的字段）", () => {
  const params = resolveGb9704Params();
  assert.deepEqual(params.paper, { widthMm: 210, heightMm: 297 });
  assert.deepEqual(params.textAreaMm, { widthMm: 156, heightMm: 225 });
  assert.equal(params.linesPerPage, 22);
  assert.equal(params.charsPerLine, 28);
  assert.equal(params.titleFont.sizePt, 22); // §7.3.1 惯例 2 号
  assert.equal(params.headingFonts.level1.eastAsia, "黑体");
  assert.equal(params.headingFonts.level2.eastAsia, "楷体_GB2312");
  assert.equal(params.headingFonts.level3.eastAsia, "仿宋_GB2312");
  assert.equal(params.headingFonts.level3.bold, false);
  assert.equal(params.pageNumber.edgeBlankChars, 1); // §7.5 单右双左空一字
  assert.equal(DEFAULT_GB9704_PARAMS.firstLineIndentChars, 2);
});

// ---------------------------------------------------------------------------
// 行距自洽：29pt 通过 / 33pt 拒绝
// ---------------------------------------------------------------------------
test("33pt 行距使 22 行溢出版心，被 line-count-coverage 拒绝", () => {
  const check = checkLayout({ lineSpacingPt: 33 });
  assert.equal(check.ok, false);
  const violation = check.violations.find((v) => v.rule === "line-count-coverage");
  assert.ok(violation, "应包含 line-count-coverage 违规");
  assert.match(violation.message, /33pt/);
  assert.match(violation.message, /225/);
});

test("覆盖行数与行距后仍按容差判定", () => {
  // 20 行 × 33pt = 660pt ≈ 232.8mm，与版心高 225mm 差 7.8mm > 2mm，拒绝
  assert.equal(checkLayout({ linesPerPage: 20, lineSpacingPt: 33 }).ok, false);
  // 22 行 × 28.75pt ≈ 223.1mm，差 1.9mm ≤ 2mm，通过
  assert.equal(checkLayout({ lineSpacingPt: 28.75 }).ok, true);
});

// ---------------------------------------------------------------------------
// 异常纸张拒绝
// ---------------------------------------------------------------------------
test("纸张非 A4 时拒绝（Letter 与自定义尺寸）", () => {
  for (const paper of [
    { widthMm: 216, heightMm: 279 }, // Letter
    { widthMm: 210, heightMm: 300 },
    { widthMm: 119, heightMm: 297 },
  ]) {
    const check = checkLayout({ paper });
    assert.equal(check.ok, false, `${JSON.stringify(paper)} 应被拒绝`);
    assert.ok(check.violations.some((v) => v.rule === "paper-a4"));
  }
});

// ---------------------------------------------------------------------------
// 边距反算不符拒绝（版心反算 ±1mm 容差与国标 ±1mm 对齐）
// ---------------------------------------------------------------------------
test("天头 38mm（国标 ±1mm 内）通过，39mm 反算不符拒绝", () => {
  assert.equal(checkLayout({ marginMm: { top: 38 } }).ok, true);
  const check = checkLayout({ marginMm: { top: 39 } });
  assert.equal(check.ok, false);
  assert.ok(check.violations.some((v) => v.rule === "text-area-height"));
});

test("订口 25mm 使版心宽反算不符，被 text-area-width 拒绝", () => {
  const check = checkLayout({ marginMm: { left: 25 } });
  assert.equal(check.ok, false);
  assert.ok(check.violations.some((v) => v.rule === "text-area-width"));
  // 同时调整版心声明使其自洽则通过
  assert.equal(checkLayout({ marginMm: { left: 25 }, textAreaMm: { widthMm: 159 } }).ok, true);
});

// ---------------------------------------------------------------------------
// 页码单双页参数（§7.5）
// ---------------------------------------------------------------------------
test("页码参数：4 号宋体、单页右/双页左（outside）、一字线、距版心 7mm", () => {
  const { params } = checkLayout();
  assert.equal(params.pageNumber.format, "decimal");
  assert.equal(params.pageNumber.fontEastAsia, "宋体");
  assert.equal(params.pageNumber.sizePt, 14);
  assert.equal(params.pageNumber.alignment, "outside"); // outside = 单页居右、双页居左
  assert.equal(params.pageNumber.decorator, "一字线");
  assert.equal(params.pageNumber.distanceFromBodyMm, 7);
});

// ---------------------------------------------------------------------------
// 机关覆盖项（默认值即国标值，覆盖后仍须通过 validate）
// ---------------------------------------------------------------------------
test("机关模板差异（标题字号、字体族）覆盖后仍通过校验", () => {
  const check = checkLayout({
    titleFont: { sizePt: 18, eastAsia: "方正小标宋_GBK" },
    headingFonts: { level2: { eastAsia: "楷体_GB2312" } },
    marginMm: { top: 38 },
  });
  assert.equal(check.ok, true);
  // 标题字体不进 office 契约默认字体，正文默认字体不受覆盖影响
  assert.equal(check.params.defaultFont.sizePt, 16);
  const params = resolveGb9704Params({ titleFont: { sizePt: 18 } });
  assert.equal(params.titleFont.sizePt, 18);
  assert.equal(params.titleFont.latin, "Times New Roman"); // 未覆盖字段保持默认
});

// ---------------------------------------------------------------------------
// 不抛异常、不返回模糊成功
// ---------------------------------------------------------------------------
test("非法数值（NaN/Infinity）不抛异常且必判违规", () => {
  const nanCheck = checkLayout({ lineSpacingPt: NaN, marginMm: { top: NaN }, paper: { widthMm: NaN } });
  assert.equal(nanCheck.ok, false);
  assert.ok(nanCheck.violations.length >= 3);
  assert.ok(nanCheck.violations.every((v) => v.rule && v.message));

  const infinityCheck = checkLayout({ textAreaMm: { heightMm: Infinity } });
  assert.equal(infinityCheck.ok, false);
  assert.ok(infinityCheck.violations.some((v) => v.rule === "text-area-height"));

  // NaN 参与容差比较恒为 false，必须由有限性检查兜底，不得漏判
  const paperNaN = validateGb9704({ ...DEFAULT_GB9704_PARAMS, paper: { widthMm: NaN, heightMm: NaN } });
  assert.ok(paperNaN.some((v) => v.rule === "paper-a4"));
});
