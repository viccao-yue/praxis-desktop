// 页面按钮生成初稿（compose）纯函数单测：提示词组装（文种/主题/提纲/材料注入、
// 引用占位序号对应）与模型产出解析（同一结构化块分类器、块数下限、明确失败码）。
// 无运行时依赖：esbuild 打包后以 node:test 运行（与 domain/rules 同一模式）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "compose");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { compose: path.join(packageRoot, "src/services/compose.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const { buildComposePrompt, buildMaterialCompressPrompt, materialBudgetChars, modelTextToBlocks, selectMaterialsByBudget } =
  await import(pathToFileURL(path.join(artifact, "compose.js")));

const OWNER = Object.freeze({ organizationId: "org-1", principalId: "user-1" });
const SESSION = Object.freeze({
  id: "ow-session-1",
  docType: "notice",
  subject: "开展季度安全检查",
  owner: OWNER,
  createdAt: "2026-10-27T00:00:00.000Z",
  updatedAt: "2026-10-27T00:00:00.000Z",
});
const OUTLINE = Object.freeze({
  id: "ow-outline-1",
  sessionId: "ow-session-1",
  revision: 1,
  sections: Object.freeze([
    { title: "检查范围", points: Object.freeze(["各部门机房", "消防通道"]) },
    { title: "时间安排", points: Object.freeze([]) },
  ]),
  createdAt: "2026-10-27T00:00:00.000Z",
  updatedAt: "2026-10-27T00:00:00.000Z",
});
const MATERIAL = Object.freeze({
  documentId: "doc-1",
  assetId: "asset-1",
  revisionId: "rev-1",
  chunkId: "chunk-1",
  name: "安全检查办法.md",
  location: "第二章",
  excerpt: "每季度至少开展一次全面检查。",
  score: 0.9,
});
const EXEMPLAR = Object.freeze({
  documentId: "doc-2",
  assetId: "asset-2",
  revisionId: "rev-2",
  chunkId: "rev-2",
  name: "9月份工作总结.docx",
  excerpt: "一、总体情况……二、主要工作……三、存在问题……四、下月打算……",
  score: 0.88,
  role: "imitate",
});

/** 2026-11-04 方案 B：提示词材料 = { 引用, 注入内容 }（整篇全文或压缩要点），不再是裸引用。 */
const citeMaterial = (citation = MATERIAL, content = citation.excerpt) => ({ citation, content });
const imitateMaterial = (citation = EXEMPLAR, content = citation.excerpt) => ({ citation, content });

test("buildComposePrompt：双模式分区——范文独立 [范文M] 编号，引用材料 [材料N] 编号互不干扰（2026-11-04）", () => {
  const prompt = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [citeMaterial(), imitateMaterial()],
  }).user;
  assert.match(prompt, /\[范文1\] 9月份工作总结\.docx/);
  assert.match(prompt, /\[材料1\] 安全检查办法\.md/);
  assert.doesNotMatch(prompt, /\[材料2\]/);
  assert.match(prompt, /仿写范文（以下是往期范文，只仿其结构骨架/);
  assert.match(prompt, /只仿其结构骨架、标题层级、开头结尾、数字与套话表述习惯；禁止沿用范文中的具体数据与事项/);
  // 2026-11-16：正文不写引用标记——默认说明改为「来源融入正文，不出现引用标记」。
  assert.match(prompt, /请优先引用材料中的原文数据，把来源信息自然融入正文表述；正文中不要出现【引用N】等任何引用标记/);
});

test("buildComposePrompt：双模式说明各自可编辑注入；无仿写材料不出范文区块（2026-11-04）", () => {
  const custom = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [imitateMaterial()],
    imitateInstruction: "严格按范文三段式成文",
    materialInstruction: "",
  }).user;
  assert.match(custom, /仿写范文（严格按范文三段式成文）：/);
  assert.doesNotMatch(custom, /请优先引用材料中的原文数据/);
  assert.doesNotMatch(custom, /参考资料/);
  const citeOnly = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [citeMaterial()],
  }).user;
  assert.doesNotMatch(citeOnly, /范文/);
  assert.match(citeOnly, /\[材料1\]/);
});

test("buildComposePrompt：注入文种、主题与提纲各节（标题 + 要点）", () => {
  const prompt = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [] });
  assert.ok(prompt.system.includes("公文起草助手"));
  assert.ok(prompt.user.includes("文种：notice"));
  assert.ok(prompt.user.includes("主题（事由）：开展季度安全检查"));
  assert.ok(prompt.user.includes("- 检查范围（各部门机房；消防通道）"));
  assert.ok(prompt.user.includes("- 时间安排"));
});

test("buildComposePrompt：有材料时按序注入 [材料N] 且明确禁止正文引用标记；无材料时不出现引用要求（2026-11-16）", () => {
  const withMaterials = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [citeMaterial()] });
  assert.ok(withMaterials.user.includes("[材料1] 安全检查办法.md·第二章"));
  assert.ok(withMaterials.user.includes("每季度至少开展一次全面检查。"));
  assert.ok(withMaterials.user.includes("正文中不要出现【引用N】等任何引用标记"), "user 必须明确禁止引用标记");
  assert.ok(withMaterials.system.includes("正文一律不要出现「【引用1】」「引用1」「【引用】」等任何引用标记"), "system 必须禁止引用标记");
  assert.doesNotMatch(withMaterials.system, /写【引用N】/, "system 不得再要求写引用占位");

  const withoutMaterials = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [] });
  assert.ok(!withoutMaterials.user.includes("参考资料"));
  assert.ok(!withoutMaterials.user.includes("【引用"));
});

test("buildComposePrompt：材料引用说明注入提示词；留白说明与缺省不注入（需求③）", () => {
  const withInstruction = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [],
    materialInstruction: "仅仿写知识库风格，不直接引用原文。",
  });
  assert.ok(withInstruction.user.includes("材料使用说明"), "说明必须以独立行注入");
  assert.ok(withInstruction.user.includes("仅仿写知识库风格，不直接引用原文。"));
  // 纯空白说明视同未填写。
  const blank = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [], materialInstruction: "   " });
  assert.ok(!blank.user.includes("材料使用说明"));
  const omitted = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [] });
  assert.ok(!omitted.user.includes("材料使用说明"));
});

test("buildComposePrompt：文种模板要求注入提示词；留白与缺省不注入（第七轮需求⑤）", () => {
  const withGuide = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [],
    templateGuide: "标题居中；主送机关后接「现将有关事项通知如下」；分条以一二三列出。",
  });
  assert.ok(withGuide.user.includes("文种模板要求"), "模板要求必须以独立行注入");
  assert.ok(withGuide.user.includes("依据客户范文提炼"));
  assert.ok(withGuide.user.includes("现将有关事项通知如下"));
  // 纯空白指引视同未登记；未覆盖文种不声明字段，走缺省路径。
  const blank = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [], templateGuide: "   " });
  assert.ok(!blank.user.includes("文种模板要求"));
  const omitted2 = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [] });
  assert.ok(!omitted2.user.includes("文种模板要求"));
});

test("buildComposePrompt：详细内容（事由）注入独立区块 + 优先级行；与材料共存（2026-11-04）", () => {
  const prompt = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [citeMaterial()],
    subjectDetail: "领导批示要求 11 月底前完成整改；生产科与安环科牵头。",
  }).user;
  assert.match(prompt, /详细内容（事由补充说明，主题装不下的完整背景、数据与要求）：\n领导批示要求 11 月底前完成整改/);
  assert.match(prompt, /与参考资料冲突时，以详细内容为准。/);
  assert.match(prompt, /\[材料1\] 安全检查办法\.md/, "材料区块不受详细内容影响");
});

test("buildComposePrompt：详细内容留白或缺省不注入（旧调用零兼容成本，2026-11-04）", () => {
  const blank = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [], subjectDetail: "   " }).user;
  assert.doesNotMatch(blank, /事由补充说明/);
  assert.doesNotMatch(blank, /以详细内容为准/);
  const omitted = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [] }).user;
  assert.doesNotMatch(omitted, /事由补充说明/);
  assert.doesNotMatch(omitted, /以详细内容为准/);
});

test("buildComposePrompt：详细内容超 2000 码点——纯函数不截断，上限校验在存储/端点层（2026-11-04）", () => {
  const longDetail = "查".repeat(2001);
  const prompt = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [], subjectDetail: longDetail }).user;
  assert.ok(prompt.includes(longDetail), "提示词层不静默截断用户输入，超出 2000 在 schema/端点层拒绝");
});

test("buildComposePrompt：空提纲明确拒绝（ow/generation-invalid），不产出空提示词", () => {
  assert.throws(
    () => buildComposePrompt({ session: SESSION, outline: { ...OUTLINE, sections: [] }, materials: [] }),
    (error) => error.code === "ow/generation-invalid",
  );
});

test("buildComposePrompt：整篇全文注入不截断；超预算压缩稿带标注（2026-11-04 方案 B）", () => {
  const fullText = "全文".repeat(1500); // 3000 字整篇，不再按 1200 截断
  const prompt = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [citeMaterial(MATERIAL, fullText)] });
  assert.ok(prompt.user.includes(fullText), "整篇全文原样注入，不出现截断省略号");
  const compressed = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [{ citation: MATERIAL, content: "数据指标\n- 检查 12 次", compressed: true }],
  }).user;
  assert.match(compressed, /\[材料1\] 安全检查办法\.md·第二章（要点压缩稿）/);
});

test("buildComposePrompt：omittedMaterials 注入「未纳入」声明行；缺省不出现（2026-11-04 方案 B）", () => {
  const withOmitted = buildComposePrompt({
    session: SESSION,
    outline: OUTLINE,
    materials: [citeMaterial()],
    omittedMaterials: ["10月生产科总结.docx", "11月计划.docx"],
  }).user;
  assert.match(withOmitted, /另有 2 篇材料因总篇幅预算未纳入本次生成：10月生产科总结\.docx、11月计划\.docx/);
  assert.match(withOmitted, /不作为事实依据/);
  const without = buildComposePrompt({ session: SESSION, outline: OUTLINE, materials: [citeMaterial()] }).user;
  assert.doesNotMatch(without, /未纳入本次生成/);
});

test("selectMaterialsByBudget：先减篇数不减内容；单篇超预算进 oversized（2026-11-04 方案 B）", () => {
  const a = { citation: { ...MATERIAL, name: "A" }, content: "字".repeat(3000) };
  const b = { citation: { ...MATERIAL, name: "B" }, content: "字".repeat(3000) };
  const c = { citation: { ...MATERIAL, name: "C" }, content: "字".repeat(3000) };
  const huge = { citation: { ...MATERIAL, name: "HUGE" }, content: "字".repeat(9000) };
  // 预算 8000：A+B 全量装下，C 装不下 → omitted；HUGE 单篇超预算 → oversized。
  const result = selectMaterialsByBudget([a, b, c, huge], 8000);
  assert.deepEqual(result.selected.map((m) => m.citation.name), ["A", "B"]);
  assert.deepEqual(result.omitted, ["C"]);
  assert.deepEqual(result.oversized.map((m) => m.citation.name), ["HUGE"]);
  const allFit = selectMaterialsByBudget([a, b, c], 24_000);
  assert.equal(allFit.omitted.length, 0, "预算充足时全部全量注入");
});

test("materialBudgetChars：跟随上下文窗口推导（0.5×1.2），clamp 8k~64k；异常回落 24k（2026-11-04 方案 B）", () => {
  assert.equal(materialBudgetChars(130_000), 78_000 > 64_000 ? 64_000 : 78_000);
  assert.equal(materialBudgetChars(130_000), 64_000, "130k 窗口 → 78000 → 上限钳到 64k");
  assert.equal(materialBudgetChars(20_000), 12_000, "小窗口按公式");
  assert.equal(materialBudgetChars(4_000), 8_000, "过小 → 下限 8k");
  assert.equal(materialBudgetChars(0), 24_000, "窗口不可读回落缺省 24k");
  assert.equal(materialBudgetChars(Number.NaN), 24_000);
});

test("buildMaterialCompressPrompt：引用 → 四类要点提取；仿写 → 风格总结，不照抄数据（2026-11-04 方案 B）", () => {
  const cite = buildMaterialCompressPrompt({ name: "A.docx", content: "……", role: "cite" });
  assert.match(cite.system, /「数据指标」/);
  assert.match(cite.system, /「已完成」/);
  assert.match(cite.system, /不得编造/);
  assert.ok(cite.user.includes("A.docx"));
  const imitate = buildMaterialCompressPrompt({ name: "范文.docx", content: "……", role: "imitate" });
  assert.match(imitate.system, /「结构骨架」/);
  assert.match(imitate.system, /不得照抄范文中的具体数据/);
  assert.ok(imitate.user.includes("待分析的范文全文"), "仿写提示词使用范文分析措辞");
  assert.ok(!imitate.user.includes("待提取要点"), "仿写提示词不使用要点提取措辞");
});

test("modelTextToBlocks：标题/主送/层级标题/落款/日期解析正确（同一分类器）", () => {
  const blocks = modelTextToBlocks(
    ["关于开展季度安全检查的通知", "各部门：", "一、检查范围", "本次检查覆盖机房与消防通道。", "开物办公室", "2026年10月27日"].join("\n"),
  );
  assert.equal(blocks[0].kind, "title");
  assert.equal(blocks[1].kind, "salutation");
  assert.equal(blocks[2].kind, "heading");
  assert.equal(blocks[2].level, 1);
  assert.equal(blocks[3].kind, "paragraph");
  assert.equal(blocks[4].kind, "signature");
  assert.equal(blocks[5].kind, "date");
});

test("modelTextToBlocks：空产出 → ow/generation-empty；块数不足 → ow/generation-invalid", () => {
  assert.throws(() => modelTextToBlocks("   \n  "), (error) => error.code === "ow/generation-empty");
  assert.throws(() => modelTextToBlocks("只有一个标题"), (error) => error.code === "ow/generation-invalid");
});

test("模型产出含【引用N】标记时解析前剥离（2026-11-16：正文一律无引用标记）", () => {
  const blocks = modelTextToBlocks(
    [
      "关于开展季度安全检查的通知",
      "各部门：",
      "一、检查范围",
      "【引用1】本次检查覆盖机房与消防通道。",
      "【引用 2】检查结果当日上报。",
      "开物办公室",
      "2026年10月27日",
    ].join("\n"),
  );
  for (const block of blocks) {
    assert.doesNotMatch(block.text, /【\s*引用/, "任何块不得残留引用标记");
  }
  assert.equal(blocks[3].text, "本次检查覆盖机房与消防通道。", "剥离标记不删内容");
});
