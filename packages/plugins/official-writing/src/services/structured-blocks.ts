/**
 * OW-06 结构化块投影（issue-006）。
 *
 * 模型在官方会话内产出**结构化块**（kind + 文本 + heading 层级），本模块负责三件事：
 * 1. 校验并规范化模型声明的块（`normalizeGeneratedBlocks`）：kind 合法、heading 必带
 *    level 1-4、非 heading 不得带 level、块内换行按行拆分（一行一块）、空行丢弃；
 * 2. 块列表与 `Draft.content`（单行块文本）的确定性互转（`serializeBlocks` /
 *    `parseBlocks`）：serialize 只做 `join('\n')`；parse 对规范正文（本插件产出的
 *    content）逐行分类，同一输入永远得到同一投影；
 * 3. 块 ID 与段落号分配（`assignBlockIds`）：`b1..bn` 按位置稳定分配，paragraph
 *    块另计段落号（规则报告 location.blockId/paragraph 由此而来）。
 *
 * 投影语义边界：`parseBlocks` 的分类器面向**本插件产出的规范正文**；生成时以模型
 * 声明的 kind 复检，续写/改写时对存量正文重新分类——同一行文本的分类只取决于
 * 行内容与位置，与写入路径无关（确定性优先于启发式完备）。本模块无 IO、无外部进程。
 */
import type { NormBlock, NormBlockKind } from "../rules/types.js";
import { OfficialWritingError } from "../domain/errors.js";

/** 全部合法块种类（与规则引擎 NormBlockKind 同一集合，单一真源在 rules/types.ts）。 */
export const BLOCK_KINDS: readonly NormBlockKind[] = Object.freeze([
  "title",
  "heading",
  "paragraph",
  "salutation",
  "date",
  "signature",
  "attachment",
]);

/** 生成层块输入（模型声明形态；kind 校验前为 string）。 */
export interface GeneratedBlockInput {
  readonly kind: string;
  readonly text: string;
  readonly level?: number;
}

/** 规范化后的块形态（尚无 id/paragraph；由 assignBlockIds 补齐）。 */
export interface BlockShape {
  readonly kind: NormBlockKind;
  readonly text: string;
  readonly level?: number;
}

/**
 * 引用占位约定（历史形态保留）：正文自 2026-11-16 起不再写「【引用N】」标记
 * （写入层剥离，见 domain/draft.ts stripCitationMarks）；本常量仅为 prepare
 * 工具回执的既有字段保留，引用来源以 citations 元数据随草稿保存。
 */
export const CITATION_PLACEHOLDER = "【引用N】";

/** 块种类使用说明（提纲/初稿/续写改写 prepare 指引的数据形态；文案不改版式参数）。 */
export const BLOCK_KIND_GUIDANCE: readonly { readonly kind: NormBlockKind; readonly usage: string }[] = Object.freeze([
  { kind: "title", usage: "公文标题，全文第一块，单独一行。" },
  { kind: "salutation", usage: "主送机关（称谓），紧随标题、顶格、以全角冒号结尾；无主送机关时省略。" },
  { kind: "heading", usage: "结构层级标题，必须携带 level（1=一、 2=（一） 3=1. 4=（1）），单独成行。" },
  { kind: "paragraph", usage: "正文段落，一段一行；资料来源只作为写作依据自然融入正文，不写任何引用标记。" },
  { kind: "signature", usage: "落款署名（发文机关），通常位于成文日期的上一行。" },
  { kind: "date", usage: "成文日期，格式 YYYY年M月D日。" },
  { kind: "attachment", usage: "附件说明行（如「附件：XXX」），位于正文之后、落款（署名与成文日期）之前。" },
]);

function invalid(message: string, details?: Readonly<Record<string, unknown>>): OfficialWritingError {
  return new OfficialWritingError("ow/draft-invalid", message, details);
}

/**
 * 校验并规范化模型声明的块：至少一块；kind 合法；heading 必带整数 level 1-4；
 * 非 heading 不得携带 level；块内换行按行拆分（每行一块、kind 沿用），空行丢弃，
 * 文本 trim。任何结构问题以 `ow/draft-invalid` 明确拒绝（不静默修整）。
 */
export function normalizeGeneratedBlocks(input: readonly GeneratedBlockInput[]): BlockShape[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw invalid("结构化块不能为空：至少需要一个内容块。");
  }
  const shapes: BlockShape[] = [];
  input.forEach((entry, entryIndex) => {
    const label = `第 ${entryIndex + 1} 块`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw invalid(`${label}必须是对象（{ kind, text, level? }）。`);
    }
    const kind = entry.kind;
    if (typeof kind !== "string" || !(BLOCK_KINDS as readonly string[]).includes(kind)) {
      throw invalid(`${label} kind 非法：${JSON.stringify(kind ?? null)}。合法值：${BLOCK_KINDS.join("、")}。`);
    }
    const blockKind = kind as NormBlockKind;
    if (typeof entry.text !== "string") {
      throw invalid(`${label} text 必须是字符串。`);
    }
    if (entry.level !== undefined && (!Number.isInteger(entry.level) || entry.level < 1 || entry.level > 4)) {
      throw invalid(`${label} level 必须为 1-4 的整数，收到 ${JSON.stringify(entry.level)}。`);
    }
    if (kind === "heading" && entry.level === undefined) {
      throw invalid(`${label}（heading）必须携带 level（1-4）。`);
    }
    if (kind !== "heading" && entry.level !== undefined) {
      throw invalid(`${label}（${kind}）不得携带 level：仅 heading 块声明层级。`);
    }
    const lines = entry.text.split(/\r?\n/);
    for (const rawLine of lines) {
      const text = rawLine.trim();
      if (text === "") continue;
      shapes.push(entry.level === undefined ? { kind: blockKind, text } : { kind: blockKind, text, level: entry.level });
    }
  });
  if (shapes.length === 0) {
    throw invalid("结构化块不能为空：所有块文本均为空白。");
  }
  return shapes;
}

/**
 * 分配块 ID 与段落号：`b1..bn` 按位置（1-based）；paragraph 块另计独立段落号
 * （location.paragraph 透传）。输入顺序即文档顺序，ID 只在单次投影内稳定。
 */
export function assignBlockIds(blocks: readonly BlockShape[]): NormBlock[] {
  let paragraph = 0;
  return blocks.map((block, index) => {
    if (block.kind === "paragraph") paragraph += 1;
    return {
      id: `b${index + 1}`,
      kind: block.kind,
      text: block.text,
      ...(block.level === undefined ? {} : { level: block.level }),
      ...(block.kind === "paragraph" ? { paragraph } : {}),
    };
  });
}

/** 规范正文：一行一块（块文本不含换行），以换行连接。 */
export function serializeBlocks(blocks: readonly { readonly text: string }[]): string {
  return blocks.map((block) => block.text).join("\n");
}

// ---------------------------------------------------------------------------
// 行分类器（parseBlocks 的确定性投影）
// ---------------------------------------------------------------------------

/** 成文日期整行形态（GB/T 9704 §7.3.6：YYYY年M月D日）。 */
const DATE_RE = /^\d{4}年\d{1,2}月\d{1,2}日$/;
/** 附件说明行前缀（「附件：」「附件1」「附件一」「附件（…」）。 */
const ATTACHMENT_RE = /^附件(?=[：:（(]|\d|[一二三四五六七八九十])/;
/** 中文序号体系（规则引擎 chineseNumbering 同源）：一级「一、」。 */
const CN_SERIAL_L1_RE = /^[一二三四五六七八九十]{1,3}、/;
/** 二级「（一）」（兼容半角括号）。 */
const CN_SERIAL_L2_RE = /^[（(][一二三四五六七八九十]{1,3}[）)]/;
/** 四级「（1）」。 */
const CN_SERIAL_L4_RE = /^[（(]\d{1,3}[）)]/;
/** 三级「1.」（兼容「１．」「1、」）；长行是编号段落而非标题。 */
const NUM_L3_RE = /^\d{1,3}[.．、]/;
/** 句末标点（有句末标点的短行不判为落款署名）。 */
const TRAILING_PUNCT_RE = /[。？！，、；：!?,,;:]$/;
/** 三级标题的长度上限：超过按编号段落处理（公文三级标题均为短行）。 */
const L3_MAX_CHARS = 50;
/** 落款署名的长度上限。 */
const SIGNATURE_MAX_CHARS = 40;

function classifyLine(text: string, index: number, next: string | undefined): BlockShape {
  if (index === 0) return { kind: "title", text };
  if (DATE_RE.test(text)) return { kind: "date", text };
  if (ATTACHMENT_RE.test(text)) return { kind: "attachment", text };
  if (CN_SERIAL_L1_RE.test(text)) return { kind: "heading", text, level: 1 };
  if (CN_SERIAL_L2_RE.test(text)) return { kind: "heading", text, level: 2 };
  if (CN_SERIAL_L4_RE.test(text)) return { kind: "heading", text, level: 4 };
  if (NUM_L3_RE.test(text) && text.length <= L3_MAX_CHARS) return { kind: "heading", text, level: 3 };
  if (index === 1 && /[：:]$/.test(text)) return { kind: "salutation", text };
  if (
    next !== undefined &&
    DATE_RE.test(next) &&
    text.length <= SIGNATURE_MAX_CHARS &&
    !TRAILING_PUNCT_RE.test(text)
  ) {
    return { kind: "signature", text };
  }
  return { kind: "paragraph", text };
}

/**
 * 把规范正文解析为块投影：按行拆分、空行丢弃、逐行确定分类。对同一输入永远
 * 返回同一结果（文本 round-trip 无损：serialize(parse(content)) === content）。
 */
export function parseBlocks(content: string): NormBlock[] {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const shapes: BlockShape[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    shapes.push(classifyLine(lines[index], index, lines[index + 1]));
  }
  return assignBlockIds(shapes);
}
