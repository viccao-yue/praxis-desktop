/**
 * 页面按钮生成初稿（compose）：把会话（文种 + 主题）、提纲与选定的知识库材料
 * 组装为一次性模型请求提示词，并把模型产出解析为结构化块。
 *
 * 与会话内工具流（ow_draft）共用同一结构化块规范（BLOCK_KIND_GUIDANCE）与
 * 引用占位约定（CITATION_PLACEHOLDER）；模型调用本身走官方 `llm` 运行时与
 * `agentDefaultModel` 默认模型（组织管理-模型配置的真源），本模块不自带模型
 * 路由、不读凭据、不做传输。纯函数、无 IO。
 */
import type { KbCitation } from "workdsh-contracts/knowledge";
import type { Outline, WritingSession } from "workdsh-contracts/official-writing";
import { parseBlocks } from "./structured-blocks.js";
import type { BlockShape } from "./structured-blocks.js";
import { stripCitationMarks } from "../domain/draft.js";
import { OfficialWritingError } from "../domain/errors.js";

/** 模型单条材料摘录注入长度上限（码点）：仅用于 readText 失败回落 excerpt 的服务层防线。 */
export const EXCERPT_MAX_CODE_POINTS = 1200;
/** 提纲单节要点注入上限：防御异常超长提纲，超出部分截断标注。 */
const POINTS_MAX = 8;

/** 材料区总预算缺省值（字）：模型上下文窗口解析失败时的回落（2026-11-04 方案 B）。 */
export const DEFAULT_MATERIAL_BUDGET_CHARS = 24_000;
/** 材料区预算护栏：下限 8k / 上限 64k 字——窗口登记异常时钳制，不放大也不挤占输出。 */
export const MATERIAL_BUDGET_MIN_CHARS = 8_000;
export const MATERIAL_BUDGET_MAX_CHARS = 64_000;
/**
 * 材料预算公式（2026-11-04 方案 B，跟随组织管理-模型配置）：上下文窗口的一半留给材料区，
 * tokens→中文字按保守密度 1 token ≈ 1.2 字换算；结果钳制在 8k~64k 字。窗口不可读时由
 * 调用方回落 DEFAULT_MATERIAL_BUDGET_CHARS。
 */
export function materialBudgetChars(contextWindowTokens: number): number {
  if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) return DEFAULT_MATERIAL_BUDGET_CHARS;
  const raw = Math.round(contextWindowTokens * 0.5 * 1.2);
  return Math.min(MATERIAL_BUDGET_MAX_CHARS, Math.max(MATERIAL_BUDGET_MIN_CHARS, raw));
}

/** 引用模式默认说明（2026-11-04 双模式；2026-11-16 起正文不写引用标记）：用户未编辑引用说明时使用。 */
export const DEFAULT_CITE_INSTRUCTION =
  "请优先引用材料中的原文数据，把来源信息自然融入正文表述；正文中不要出现【引用N】等任何引用标记。";
/** 仿写模式默认说明（2026-11-04 双模式）：用户未编辑仿写说明时使用。 */
export const DEFAULT_IMITATE_INSTRUCTION =
  "以下是往期范文，只仿其结构骨架、标题层级、开头结尾、数字与套话表述习惯；禁止沿用范文中的具体数据与事项。";

/** 提纲一节的注入行：节标题 + 要点（要点超上限截断标注）。 */
function outlineSectionLine(section: Outline["sections"][number]): string {
  const points = section.points.slice(0, POINTS_MAX);
  const omitted = section.points.length - points.length;
  const body = points.length > 0 ? `（${points.join("；")}${omitted > 0 ? `；等共 ${section.points.length} 条` : ""}）` : "";
  return `- ${section.title}${body}`;
}

/** 材料注入块：序号（引用占位 N 与之对应）+ 名称/位置 + 全文或压缩要点（2026-11-04 方案 B：不再截断）。 */
function materialLine(material: ComposeMaterial, index: number): string {
  const citation = material.citation;
  const where = citation.location === undefined ? citation.name : `${citation.name}·${citation.location}`;
  const tag = material.compressed === true ? "（要点压缩稿）" : "";
  return `[材料${index + 1}] ${where}${tag}\n${material.content}`;
}

/** 范文注入行（2026-11-04 双模式）：[范文M] 独立编号，不参与【引用N】占位；整篇或风格总结。 */
function exemplarLine(material: ComposeMaterial, index: number): string {
  const tag = material.compressed === true ? "（风格要点总结）" : "";
  return `[范文${index + 1}] ${material.citation.name}${tag}\n${material.content}`;
}

/**
 * 组装后的单条材料（2026-11-04 方案 B）：服务层已按 assetId/revisionId 解析整篇全文
 * （或超预算压缩要点）；提示词构建不再接触 excerpt 截断。
 */
export interface ComposeMaterial {
  /** 代表引用（同文档多条 chunk 命中取第一条；location/name 用于标注）。 */
  readonly citation: KbCitation;
  /** 注入内容：整篇全文，或超预算压缩后的要点/风格总结。 */
  readonly content: string;
  /** true = 内容经过结构化压缩（要点/风格），提示词里加标注。 */
  readonly compressed?: boolean;
}

/** 生成初稿的完整输入（服务组装后传入；纯提示词构建不接触存储）。 */
export interface ComposePromptInput {
  readonly session: WritingSession;
  readonly outline: Outline;
  /** 选定的材料（按文档分组并解析全文后的注入列表）；可为空。 */
  readonly materials: readonly ComposeMaterial[];
  /**
   * 因材料区总预算未纳入本次生成的材料名（2026-11-04 方案 B：先减篇数不减内容）；
   * 非空时在提示词尾部明确告知模型，不静默丢弃。
   */
  readonly omittedMaterials?: readonly string[];
  /**
   * 材料引用说明（2026-10-27 需求③，可选）：引用模式（role=cite 材料）的使用说明；
   * 非空时注入引用区块（2026-11-04 双模式：空则回落 DEFAULT_CITE_INSTRUCTION）。
   */
  readonly materialInstruction?: string;
  /**
   * 仿写说明（2026-11-04 双模式，可选）：作用于 role=imitate 的范文材料；空则回落
   * DEFAULT_IMITATE_INSTRUCTION。仅存在仿写材料时注入范文区块。
   */
  readonly imitateInstruction?: string;
  /**
   * 详细内容（事由，2026-11-04，可选）：主题（≤120 字）装不下的完整背景说明；
   * 非空时注入独立区块，且与材料冲突时以详细内容为准。
   */
  readonly subjectDetail?: string;
  /**
   * 文种模板指引（2026-10-27 第七轮需求⑤，可选）：客户范文提炼的结构与固定句式
   * 要求（文种登记表 `templateGuide`），非空时注入提示词。
   */
  readonly templateGuide?: string;
}

/** 一次性模型请求的提示词对（system + user）。 */
export interface ComposePrompt {
  readonly system: string;
  readonly user: string;
}

/** system 提示词：结构化块输出纪律（与 ow_draft 同一规范的人读版）。 */
const COMPOSE_SYSTEM_PROMPT = [
  "你是党政机关公文起草助手。根据给定文种、主题、提纲与参考资料起草一篇完整公文。",
  "输出格式硬性要求：",
  "1. 只输出公文正文本身，不要输出任何解释、前后缀或 Markdown 标记（不要 #、*、-、``` 等）；",
  "2. 每个自然段单独一行，段落之间不要空行；",
  "3. 第一行是公文标题（不加序号前缀）；",
  "4. 有主送机关时，第二行为主送机关并以全角冒号结尾；",
  "5. 结构层级标题单独成行，使用「一、」「（一）」「1.」「（1）」序号前缀，不要自造层级；",
  "6. 结尾为落款：倒数第二行是发文机关署名（短行），最后一行是成文日期，格式为 YYYY年M月D日；",
  "7. 正文一律不要出现「【引用1】」「引用1」「【引用】」等任何引用标记或引用编号字样；参考资料只作为事实与表述依据自然融入正文。",
].join("\n");

/** 组装生成初稿的提示词（文种/主题/提纲/材料 → system + user）。 */
export function buildComposePrompt(input: ComposePromptInput): ComposePrompt {
  const docName = input.session.docType;
  const sections = input.outline.sections;
  if (sections.length === 0) {
    throw new OfficialWritingError("ow/generation-invalid", "提纲为空，无法生成初稿：请先保存提纲。");
  }
  const allMaterials = input.materials;
  // 双模式分区（2026-11-04）：role=imitate 进范文区块（独立 [范文M] 编号，不参与【引用N】），
  // 其余（含缺省 role）进参考资料区块，编号即【引用N】。旧数据无 role 全部落引用区块，行为不变。
  const exemplars = allMaterials.filter((material) => material.citation.role === "imitate");
  const materials = allMaterials.filter((material) => material.citation.role !== "imitate");
  const exemplarBlock =
    exemplars.length > 0
      ? [
          "",
          `仿写范文（${input.imitateInstruction?.trim() || DEFAULT_IMITATE_INSTRUCTION}）：`,
          ...exemplars.map(exemplarLine),
        ].join("\n")
      : "";
  const materialBlock =
    materials.length > 0
      ? ["", "参考资料（引用占位以序号对应）：", ...materials.map((citation, index) => materialLine(citation, index))].join("\n")
      : "";
  const instruction = input.materialInstruction?.trim() || (materials.length > 0 ? DEFAULT_CITE_INSTRUCTION : undefined);
  // 模板指引（2026-10-27 第七轮需求⑤）：客户范文提炼的文种模板要求，优先级高于默认写法。
  const templateGuide = input.templateGuide?.trim();
  // 详细内容（事由，2026-11-04）：主题装不下的完整背景说明；与材料冲突时以详细内容为准。
  const subjectDetail = input.subjectDetail?.trim();
  const user = [
    `文种：${docName}`,
    `主题（事由）：${input.session.subject}`,
    ...(subjectDetail !== undefined && subjectDetail !== ""
      ? [
          "",
          "详细内容（事由补充说明，主题装不下的完整背景、数据与要求）：",
          subjectDetail,
        ]
      : []),
    ...(templateGuide !== undefined && templateGuide !== ""
      ? ["", `文种模板要求（依据客户范文提炼，结构与固定句式必须遵循）：${templateGuide}`]
      : []),
    "",
    "提纲（按此结构成文，可对文字做必要润色，不得遗漏结构）：",
    ...sections.map(outlineSectionLine),
    materials.length > 0
      ? "写作要求：贴合主题与提纲展开成文；事实性表述优先依据参考资料，正文中不要出现【引用N】等任何引用标记。"
      : "写作要求：贴合主题与提纲展开成文，内容具体、条理清晰。",
    // 详细内容优先级（2026-11-04）：用户给出的背景/数据/要求必须落实，与材料冲突时以详细内容为准。
    ...(subjectDetail !== undefined && subjectDetail !== ""
      ? ["详细内容（事由补充说明）中给出的背景、数据与要求必须落实；与参考资料冲突时，以详细内容为准。"]
      : []),
    // 材料引用说明（2026-11-04 双模式）：用户编辑值或引用材料存在时的默认值；与旧语义一致，用户自定义说明不受材料数限制。
    ...(instruction !== undefined && instruction !== ""
      ? [`材料使用说明（决定参考资料如何参与写作，优先级高于默认引用规则）：${instruction}`]
      : []),
    ...(exemplarBlock === "" ? [] : [exemplarBlock]),
    ...(materialBlock === "" ? [] : [materialBlock]),
    ...(input.omittedMaterials !== undefined && input.omittedMaterials.length > 0
      ? [`另有 ${input.omittedMaterials.length} 篇材料因总篇幅预算未纳入本次生成：${input.omittedMaterials.join("、")}。未纳入的材料不作为事实依据。`]
      : []),
  ].join("\n");
  return { system: COMPOSE_SYSTEM_PROMPT, user };
}

/**
 * 材料预算选择（2026-11-04 方案 B）：按用户给定顺序贪心装填——先减篇数、不减内容。
 * 单篇自己就超总预算的不进 selected，也不计 omitted（由服务层压缩后重选）。
 */
export function selectMaterialsByBudget(
  items: readonly ComposeMaterial[],
  budgetChars: number,
): { selected: ComposeMaterial[]; omitted: string[]; oversized: ComposeMaterial[] } {
  const selected: ComposeMaterial[] = [];
  const omitted: string[] = [];
  const oversized: ComposeMaterial[] = [];
  let remaining = budgetChars;
  for (const item of items) {
    if (item.content.length > budgetChars) {
      oversized.push(item);
      continue;
    }
    if (item.content.length <= remaining) {
      selected.push(item);
      remaining -= item.content.length;
    } else {
      omitted.push(item.citation.name);
    }
  }
  return { selected, omitted, oversized };
}

/** 引用材料的结构化压缩 system 提示词（2026-11-04 方案 B：关思考、秒级；四类要点换表示、不丢事实）。 */
const MATERIAL_COMPRESS_SYSTEM_PROMPT = [
  "你是公文材料要点提取助手。从给定材料中提取四类要点，供后续公文起草使用。",
  "输出格式硬性要求：",
  "1. 依次输出四个小节标题，各占一行：「数据指标」「已完成」「存在问题」「下一步安排」；",
  "2. 每个小节下用「-」开头的要点行，逐条给出，保留原文中的具体数字、时间、单位与责任主体；",
  "3. 材料中某类没有内容时，该小节标题下写「（无）」；",
  "4. 只输出要点本身，不要任何解释、评论或 Markdown 标记；不得编造材料中没有的事实。",
].join("\n");

/** 范文（仿写）材料的风格总结 system 提示词（2026-11-04 方案 B：换表示为风格要点，不带具体事项）。 */
const STYLE_SUMMARY_SYSTEM_PROMPT = [
  "你是公文写作风格分析助手。总结给定范文的写作风格，供后续按同风格起草新公文使用。",
  "输出格式硬性要求：",
  "1. 依次输出四个小节标题，各占一行：「结构骨架」「标题层级」「开头结尾」「语言风格」；",
  "2. 每个小节下用「-」开头的要点行描述该范文的写法惯例（如：开头如何引据、结尾如何落款、惯用句式与套话）；",
  "3. 不得照抄范文中的具体数据、项目名称与人名——风格要点要能套用到新主题；",
  "4. 只输出要点本身，不要任何解释、评论或 Markdown 标记。",
].join("\n");

/** 超预算材料的压缩提示词（role=cite → 四类要点；role=imitate → 风格总结）。 */
export function buildMaterialCompressPrompt(input: {
  readonly name: string;
  readonly content: string;
  readonly role?: "cite" | "imitate";
}): ComposePrompt {
  const imitate = input.role === "imitate";
  const user = [`材料名称：${input.name}`, "", imitate ? "待分析的范文全文：" : "待提取要点的材料全文：", input.content].join("\n");
  return { system: imitate ? STYLE_SUMMARY_SYSTEM_PROMPT : MATERIAL_COMPRESS_SYSTEM_PROMPT, user };
}

/** 模型产出解析下限：标题 + 至少两块（短于此按生成失败处理，不落空稿）。 */
const COMPOSE_MIN_BLOCKS = 3;

/** 优化/改写共用 system：与初稿同一条输出纪律（纯正文、逐行成段、无 Markdown 标记）。 */
const REWRITE_SYSTEM_PROMPT = [
  "你是党政机关公文修改助手。根据给定要求对公文进行改写或优化。",
  "输出格式硬性要求：",
  "1. 只输出修改后的公文正文本身，不要输出任何解释、修改说明、前后缀或 Markdown 标记（不要 #、*、-、``` 等）；",
  "2. 每个自然段单独一行，段落之间不要空行；",
  "3. 第一行保持公文标题；",
  "4. 保留原文的结构层级（「一、」「（一）」等序号标题单独成行）、主送机关与落款格式；",
  "5. 只按给定方向修改需要调整的内容，其余部分尽量保留原文表述，不要无端重写全文；",
  // 2026-11-16：源文可能带「【引用1】」等引用标记（旧稿/粘贴残留）——改写输出
  // 禁止沿用；写入层 stripCitationMarks 兜底，此处明确禁令降低模型沿用概率。
  "6. 正文一律不要出现「【引用1】」「引用1」「【引用】」等任何引用标记或引用编号字样。",
].join("\n");

/** 按优化方向优化既有草稿的提示词（初稿后的人工「优化内容」通道）。 */
export function buildOptimizePrompt(input: {
  readonly docType: string;
  readonly subject: string;
  readonly content: string;
  readonly direction: string;
  /** 最新提纲（2026-10-27 第五轮需求①，可选）：存在时注入，要求优化结果贴合提纲结构。 */
  readonly outline?: Outline;
}): ComposePrompt {
  const outlineSections = input.outline?.sections ?? [];
  const user = [
    `文种：${input.docType}`,
    `主题（事由）：${input.subject}`,
    "",
    "当前公文正文：",
    input.content,
    "",
    // 最新提纲（第五轮需求①）：优化时须结合提纲结构，但保留无提纲草稿的优化能力。
    ...(outlineSections.length > 0
      ? ["最新提纲（优化结果应贴合此结构，不得遗漏结构；方向与此冲突时优先满足提纲）：", ...outlineSections.map(outlineSectionLine), ""]
      : []),
    `优化方向（按此修改，未涉及的部分保持原样）：${input.direction}`,
  ].join("\n");
  return { system: REWRITE_SYSTEM_PROMPT, user };
}

/** 公文改写页提示词：外部正文（粘贴或 docx 提取）+ 用户优化方向。 */
export function buildRewritePrompt(input: { readonly content: string; readonly direction: string }): ComposePrompt {
  const user = [
    "待改写的公文正文（可能含少量转换产生的 Markdown 标记，输出时须去除）：",
    input.content,
    "",
    `优化方向（按此改写，未涉及的部分保持原样）：${input.direction}`,
  ].join("\n");
  return { system: REWRITE_SYSTEM_PROMPT, user };
}

/** 审校提示词：错别字/标点/语病/格式逐条指出；不重写全文。 */
export function buildCheckPrompt(input: { readonly content: string }): ComposePrompt {
  const system = [
    "你是党政机关公文审校助手。逐句审读给定公文，找出错别字、用词不当、标点错误、语病与格式问题。",
    "输出格式硬性要求：",
    "1. 每条问题一个块，依次包含：位置（可定位的原文短语）、原文、问题类型（错别字/标点/语病/格式/其他）、修改建议；",
    "2. 只报告确定或高度可疑的问题，不要罗列猜测；不要改动与问题无关的内容；",
    "3. 不要输出与审读无关的解释、开场白或 Markdown 标记；",
    "4. 全文没有问题时，第一行只输出：未发现明显问题。",
  ].join("\n");
  const user = ["待审读的公文正文：", input.content].join("\n");
  return { system, user };
}

/**
 * 把模型产出文本解析为结构化块输入（与 generateDraft 的 GeneratedBlockInput 同形）：
 * 逐行确定性分类（parseBlocks 同一分类器）；块数不足或无内容时以
 * `ow/generation-invalid` / `ow/generation-empty` 明确失败，不落半成品稿。
 */
export function modelTextToBlocks(text: string): { kind: string; text: string; level?: number }[] {
  if (typeof text !== "string" || text.trim() === "") {
    throw new OfficialWritingError("ow/generation-empty", "模型未返回任何正文内容。");
  }
  // 2026-11-16：模型仍可能违令写出「【引用1】」等标记——解析前先剥离，
  // 保证复检与落库正文均无引用标记（写入层 domain 再兜底一次）。
  const shapes: BlockShape[] = parseBlocks(stripCitationMarks(text));
  if (shapes.length < COMPOSE_MIN_BLOCKS) {
    throw new OfficialWritingError(
      "ow/generation-invalid",
      `模型产出过短（${shapes.length} 块，不足 ${COMPOSE_MIN_BLOCKS} 块），不落半成品草稿。`,
      { blocks: shapes.length },
    );
  }
  return shapes.map((shape) => ({
    kind: shape.kind,
    text: shape.text,
    ...(shape.level === undefined ? {} : { level: shape.level }),
  }));
}
