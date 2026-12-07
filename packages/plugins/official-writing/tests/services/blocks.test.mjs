// OW-06 结构化块投影单测（issue-006）：模型声明块的规范化、规范正文的确定性
// 解析（分类器）、文本 round-trip 无损与块 ID/段落号稳定性。纯函数、无 IO。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "blocks");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { blocks: path.join(packageRoot, "src/services/structured-blocks.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const {
  BLOCK_KINDS,
  normalizeGeneratedBlocks,
  assignBlockIds,
  serializeBlocks,
  parseBlocks,
} = await import(pathToFileURL(path.join(artifact, "blocks.js")));

// 规范正文样例（通知）：标题 → 称谓 → 四级标题各一 → 段落 → 附件 → 落款。
const NOTICE = [
  "关于加强汛期安全生产工作的通知",
  "各成员单位：",
  "一、总体要求",
  "（一）坚持人民至上、生命至上。",
  "1.压实属地管理责任。",
  "（1）落实24小时值班值守。",
  "请各单位即刻开展自查，发现重大隐患立即上报【引用1】。",
  "附件：汛期值班表",
  "某某市应急管理局",
  "2026年10月25日",
].join("\n");

test("normalizeGeneratedBlocks：合法块通过；heading 必带 level 1-4；非 heading 禁带 level", () => {
  const shapes = normalizeGeneratedBlocks([
    { kind: "title", text: "  关于XX的通知  " },
    { kind: "salutation", text: "各成员单位：" },
    { kind: "heading", text: "一、总体要求", level: 1 },
    { kind: "paragraph", text: "正文内容。" },
  ]);
  assert.deepEqual(
    shapes.map((shape) => shape.kind),
    ["title", "salutation", "heading", "paragraph"],
  );
  assert.equal(shapes[0].text, "关于XX的通知", "文本必须 trim");
  assert.equal(shapes[2].level, 1);

  const cases = [
    undefined, // 块列表缺失
    [], // 空数组
    "x", // 非数组
    [{},], // 非对象元素（空对象缺 kind/text）
    [{ kind: "title" }], // 缺 text
    [{ kind: "chapter", text: "x" }], // 未知 kind
    [{ kind: "heading", text: "一、", level: 5 }], // level 越界
    [{ kind: "heading", text: "一、", level: 1.5 }], // level 非整数
    [{ kind: "heading", text: "一、" }], // heading 缺 level
    [{ kind: "paragraph", text: "x", level: 2 }], // 非 heading 带 level
  ];
  for (const input of cases) {
    assert.throws(() => normalizeGeneratedBlocks(input));
  }
});

test("normalizeGeneratedBlocks：块内换行按行拆分（一行一块），空行丢弃，全空拒绝", () => {
  const shapes = normalizeGeneratedBlocks([{ kind: "paragraph", text: "第一段。\n\n第二段。\n" }]);
  assert.deepEqual(
    shapes.map((shape) => shape.text),
    ["第一段。", "第二段。"],
  );
  assert.equal(shapes[0].kind, "paragraph");
  assert.throws(() => normalizeGeneratedBlocks([{ kind: "paragraph", text: "\n\n" }]));
});

test("assignBlockIds：ID 按位置 b1..bn，paragraph 独立计数", () => {
  const blocks = assignBlockIds([
    { kind: "title", text: "标题" },
    { kind: "paragraph", text: "一" },
    { kind: "heading", text: "一、x", level: 1 },
    { kind: "paragraph", text: "二" },
  ]);
  assert.deepEqual(blocks.map((block) => block.id), ["b1", "b2", "b3", "b4"]);
  assert.deepEqual(
    blocks.filter((block) => block.kind === "paragraph").map((block) => block.paragraph),
    [1, 2],
  );
  assert.equal(blocks[2].paragraph, undefined, "非 paragraph 块不得携带段落号");
});

test("parseBlocks：规范通知正文得到完整分类（标题/称谓/四级标题/段落/附件/署名/日期）", () => {
  const blocks = parseBlocks(NOTICE);
  assert.deepEqual(
    blocks.map((block) => `${block.id}:${block.kind}${block.level === undefined ? "" : `@${block.level}`}`),
    [
      "b1:title",
      "b2:salutation",
      "b3:heading@1",
      "b4:heading@2",
      "b5:heading@3",
      "b6:heading@4",
      "b7:paragraph",
      "b8:attachment",
      "b9:signature",
      "b10:date",
    ],
  );
  assert.equal(blocks[6].paragraph, 1, "段落块携带段落号");
});

test("parseBlocks：以正文中段编号开头的长行按段落处理（三级标题长度上限）", () => {
  const longLine =
    "1.各单位要高度重视汛期安全生产工作，把责任落实到岗到人，并按期报送自查结果与整改台账，确保问题闭环整改。";
  assert.ok(longLine.length > 50, "样例行必须超过三级标题长度上限");
  const blocks = parseBlocks(["标题", "各成员单位：", longLine].join("\n"));
  assert.equal(blocks[2].kind, "paragraph");
});

test("round-trip：serialize(parse(x)) === x，且二次投影 kinds 稳定（确定性）", () => {
  const once = parseBlocks(NOTICE);
  const text = serializeBlocks(once);
  assert.equal(text, NOTICE, "规范正文 round-trip 必须逐字节一致");
  const twice = parseBlocks(text);
  assert.deepEqual(once, twice, "同一输入两次解析结果必须一致");
});

test("serializeBlocks 与空行：规范正文不含空行；解析侧丢弃空行", () => {
  const blocks = parseBlocks("标题\n\n正文一段。\n\n2026年10月25日");
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["title", "paragraph", "date"],
    "文末段以句号结尾不会被误判为署名（署名行禁止句末标点）",
  );
});

test("BLOCK_KINDS 与规则引擎 NormBlockKind 同一集合", () => {
  assert.deepEqual([...BLOCK_KINDS], ["title", "heading", "paragraph", "salutation", "date", "signature", "attachment"]);
});
