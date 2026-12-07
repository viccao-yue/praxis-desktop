/**
 * OW-03 规范化执行引擎（issue-003，方案 §4.4/§6）：定位、断言、fix 应用、severity 映射、docType 过滤。
 * 纯函数、纯数据：无 spawn、无外部进程、无 IO；输入为结构化块（types.ts NormBlock），输出为报告与新块列表。
 * 断言语义与本文件的实现一一对应（types.ts NormExpectation/NormFixKind），规则数据只声明、不执行。
 */

import { COMMON_RULES } from "./common.js";
import { NOTICE_RULES } from "./types/notice.js";
import { REPORT_RULES } from "./types/report.js";
import { REQUEST_RULES } from "./types/request.js";
import type {
  NormBlock,
  NormBlockKind,
  NormField,
  NormFixKind,
  NormIssue,
  NormReport,
  NormRule,
} from "./types.js";
import { SEVERITY_TO_LEVEL } from "./severity.js";

// ---------------------------------------------------------------------------
// 规则注册表：按 docType 过滤（issue-003：未知文种只跑通用规则并明确提示）
// ---------------------------------------------------------------------------

/** 首批 3 类文种（方案 §14.4）：通知、报告、请示；其余文种按同一格式增量登记。 */
const DOC_TYPE_RULES: Readonly<Record<string, readonly NormRule[]>> = Object.freeze({
  notice: NOTICE_RULES,
  report: REPORT_RULES,
  request: REQUEST_RULES,
});

/** 已有专属规则覆盖的文种键。 */
export const SUPPORTED_DOC_TYPES: readonly string[] = Object.freeze(Object.keys(DOC_TYPE_RULES));

/** 全量规则在模块加载时做 ID 唯一性校验：重复 ID 属数据缺陷，直接失败（fail fast）。 */
const ALL_RULES: readonly NormRule[] = (() => {
  const all = [...COMMON_RULES, ...Object.values(DOC_TYPE_RULES).flat()];
  assertUniqueRuleIds(all);
  return all;
})();

const ALL_RULES_BY_ID: ReadonlyMap<string, NormRule> = new Map(ALL_RULES.map((r) => [r.id, r]));

/** 校验规则 ID 唯一性；重复时抛错（单测直接覆盖）。 */
export function assertUniqueRuleIds(rules: readonly NormRule[]): void {
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.id)) throw new Error(`规范化规则 ID 重复: ${rule.id}`);
    seen.add(rule.id);
  }
}

/** 内置全量规则（通用 + 3 类文种专属），已通过唯一性校验。 */
export function getAllRules(): readonly NormRule[] {
  return ALL_RULES;
}

/** 按文种过滤的规则集：未知文种仅通用规则，并携带明确提示（不返回空报告冒充通过）。 */
export interface NormRuleSet {
  readonly rules: readonly NormRule[];
  readonly docTypeCovered: boolean;
  readonly docTypeNotice?: string;
}

export function getRulesForDocType(docType: string): NormRuleSet {
  const docRules = DOC_TYPE_RULES[docType];
  if (docRules === undefined) {
    return {
      rules: COMMON_RULES,
      docTypeCovered: false,
      docTypeNotice: `该类文种专属规则未覆盖：${docType}。本次仅执行通用规则，未运行文种专属检查，本报告不代表完全合规。`,
    };
  }
  return { rules: [...COMMON_RULES, ...docRules], docTypeCovered: true };
}

// ---------------------------------------------------------------------------
// 断言执行
// ---------------------------------------------------------------------------

const FIELD_KIND: Record<Exclude<NormField, "ending" | "all">, NormBlockKind> = {
  title: "title",
  body: "paragraph",
  heading: "heading",
  salutation: "salutation",
  signature: "signature",
  date: "date",
  attachment: "attachment",
};

/** 按字段选块：ending = 最后一个正文段落块；all = 全部；其余按 kind 映射。 */
function blocksForField(field: NormField, blocks: readonly NormBlock[]): readonly NormBlock[] {
  if (field === "all") return blocks;
  if (field === "ending") {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].kind === "paragraph") return [blocks[i]];
    }
    return [];
  }
  const kind = FIELD_KIND[field];
  return blocks.filter((b) => b.kind === kind);
}

function makeIssue(rule: NormRule, block: NormBlock | undefined, range?: readonly [number, number]): NormIssue {
  const location = block
    ? {
        blockId: block.id,
        ...(block.paragraph !== undefined ? { paragraph: block.paragraph } : {}),
        ...(range !== undefined ? { range } : {}),
      }
    : // 无对应块可定位（如缺少标题块）：blockId 为空串并在消息中说明。
      { blockId: "" };
  return {
    rule: rule.id,
    severity: SEVERITY_TO_LEVEL[rule.severity],
    message: rule.message,
    location,
    fixable: rule.fix !== undefined,
  };
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

function isCjk(ch: string | undefined): boolean {
  return ch !== undefined && ch !== "" && CJK_RE.test(ch);
}

/** 半角标点违规的首个命中区间（口径见 CHK-OW001 注释：仅邻接汉字时判定）。 */
function findPunctuationRange(text: string): readonly [number, number] | undefined {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : undefined;
    const next = i < text.length - 1 ? text[i + 1] : undefined;
    let bad = false;
    if (ch === "," || ch === ";" || ch === ":" || ch === "?" || ch === "!") bad = isCjk(prev) || isCjk(next);
    else if (ch === ".") bad = isCjk(prev); // 「1.」序号与小数点（前后均为数字）不受影响
    else if (ch === "(") bad = isCjk(next);
    else if (ch === ")") bad = isCjk(prev);
    if (bad) return [i, i + 1];
  }
  return undefined;
}

/** 多余空白的首个命中区间：制表符、全角空格、连续空格、首尾空白。 */
function findWhitespaceRange(text: string): readonly [number, number] | undefined {
  if (text.length === 0) return undefined;
  const trimmed = text.trim();
  if (trimmed.length !== text.length) {
    const first = text.search(/\S/);
    if (first === -1) return [0, text.length]; // 纯空白块
    if (first > 0) return [0, first]; // 前导空白
    return [text.trimEnd().length, text.length]; // 尾随空白
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\t" || ch === "　") return [i, i + 1];
    if (ch === " " && text[i + 1] === " ") {
      let j = i;
      while (text[j] === " ") j++;
      return [i, j];
    }
  }
  return undefined;
}

const MARKDOWN_RESIDUES: readonly RegExp[] = [
  /(^|\n)[ \t]*#{1,6}[ \t]/, // 行首标题符（# 后须有空格，避免误伤「#1」类编号）
  /(^|\n)[ \t]*[-*+][ \t]/, // 行首列表符
  /\*\*/, // 加粗标记（成对与否都视为残留）
];

function findMarkdownRange(text: string): readonly [number, number] | undefined {
  for (const re of MARKDOWN_RESIDUES) {
    const m = re.exec(text);
    if (m) return [m.index, m.index + m[0].length];
  }
  return undefined;
}

// --- 中文序号体系（一、／（一）／1.／（1）） ---

const CN_DIGITS: readonly string[] = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function formatCnNumber(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 1 || n > 99) return undefined;
  if (n < 10) return CN_DIGITS[n];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return (tens > 1 ? CN_DIGITS[tens] : "") + "十" + (ones > 0 ? CN_DIGITS[ones] : "");
}

function parseCnNumber(s: string): number | undefined {
  if (s.length === 1) {
    const i = CN_DIGITS.indexOf(s);
    return i >= 1 ? i : undefined;
  }
  if (s === "十") return 10;
  const m = /^([一二三四五六七八九])十([一二三四五六七八九])?$/.exec(s);
  if (!m) return undefined;
  const tens = CN_DIGITS.indexOf(m[1]) * 10;
  return m[2] !== undefined ? tens + CN_DIGITS.indexOf(m[2]) : tens;
}

function parseNumberToken(s: string): number | undefined {
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isInteger(n) && n >= 1 ? n : undefined;
  }
  return parseCnNumber(s);
}

const NUM_TOKEN = String.raw`(?:\d{1,3}|[一二三四五六七八九十]{1,3})`;

/** 既有序号前缀的两种形态（模块级预编译；chineseNumbering 检查与 renumberHeadings 修复逐标题调用，避免重复解析 pattern）。 */
const PAREN_SERIAL_RE = new RegExp(`^[（(](${NUM_TOKEN})[）)]`);
const BARE_SERIAL_RE = new RegExp(`^(${NUM_TOKEN})([、.．，])`);

/** 各层级期望前缀；无法构造（数值超范围等）返回 undefined → 跳过判定。 */
function expectedSerialPrefix(level: number, value: number): string | undefined {
  switch (level) {
    case 1: {
      const cn = formatCnNumber(value);
      return cn === undefined ? undefined : `${cn}、`;
    }
    case 2: {
      const cn = formatCnNumber(value);
      return cn === undefined ? undefined : `（${cn}）`;
    }
    case 3:
      return `${value}.`;
    case 4:
      return `（${value}）`;
    default:
      return undefined;
  }
}

interface SerialMatch {
  /** 前缀在原文中的 [start, end) 码元区间。 */
  readonly range: readonly [number, number];
  readonly value: number;
  readonly paren: boolean;
}

/** 识别既有序号前缀（全/半角括号或「数字/中文数字 + 顿点」两种形态）。 */
function matchSerialPrefix(text: string): SerialMatch | undefined {
  const lead = /^[ \t　]*/.exec(text)![0].length;
  const rest = text.slice(lead);
  const paren = PAREN_SERIAL_RE.exec(rest);
  if (paren) {
    const value = parseNumberToken(paren[1]);
    if (value === undefined) return undefined;
    return { range: [lead, lead + paren[0].length], value, paren: true };
  }
  const bare = BARE_SERIAL_RE.exec(rest);
  if (bare) {
    // 小数歧义保护：「3.5亿元」不是序号（仅对半/全角句点生效，顿号无歧义）。
    const after = rest[bare[0].length];
    if ((bare[2] === "." || bare[2] === "．") && after !== undefined && /\d/.test(after)) return undefined;
    const value = parseNumberToken(bare[1]);
    if (value === undefined) return undefined;
    return { range: [lead, lead + bare[0].length], value, paren: false };
  }
  return undefined;
}

interface NumberingViolation {
  readonly range: readonly [number, number];
  readonly expectedPrefix: string;
  /** 原文前缀之后、应拼接的剩余文本（去除前缀与前导空白）。 */
  readonly tail: string;
}

function checkHeadingNumbering(text: string, level: number): NumberingViolation | undefined {
  const match = matchSerialPrefix(text);
  if (!match) return undefined; // 无序号前缀的标题不做判定（无法区分有意省略）
  const expectedPrefix = expectedSerialPrefix(level, match.value);
  if (expectedPrefix === undefined) return undefined;
  if (text.slice(match.range[0]).startsWith(expectedPrefix)) return undefined;
  return {
    range: match.range,
    expectedPrefix,
    tail: text.slice(match.range[1]).replace(/^[ \t　]+/, ""),
  };
}

// --- 单块文本修复 ---

const PUNCT_MAP: Readonly<Record<string, string>> = Object.freeze({
  ",": "，",
  ";": "；",
  ":": "：",
  "?": "？",
  "!": "！",
  ".": "。",
  "(": "（",
  ")": "）",
});

function fixPunctuationText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : undefined;
    const next = i < text.length - 1 ? text[i + 1] : undefined;
    const mapped = PUNCT_MAP[ch];
    let bad = false;
    if (mapped !== undefined) {
      if (ch === ".") bad = isCjk(prev);
      else if (ch === "(") bad = isCjk(next);
      else if (ch === ")") bad = isCjk(prev);
      else bad = isCjk(prev) || isCjk(next);
    }
    out += bad ? mapped : ch;
  }
  return out;
}

function fixWhitespaceText(text: string): string {
  return text
    .replace(/[\t　]/g, " ")
    .replace(/ {2,}/g, " ")
    .replace(/^ +| +$/g, "");
}

function fixMarkdownText(text: string): string {
  let t = text.replace(/(^|\n)[ \t]*#{1,6}[ \t]+/g, "$1");
  t = t.replace(/(^|\n)[ \t]*[-*+][ \t]+/g, "$1");
  t = t.split("**").join("");
  return t;
}

function fixSalutationText(text: string): string {
  const t = text.replace(/^[ \t　]+/, "").replace(/[ \t　]+$/, "");
  if (t === "") return text; // 空称谓块不自动补冒号，交由人工处理
  if (t.endsWith("：")) return t;
  if (t.endsWith(":")) return `${t.slice(0, -1)}：`;
  if (/[。；？！、，]$/.test(t)) return `${t.slice(0, -1)}：`;
  return `${t}：`;
}

function fixDateText(text: string): string {
  const half = text.trim().replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  const m = /^(\d{4})[年./－-](\d{1,2})[月./－-](\d{1,2})日?$/.exec(half);
  return m ? `${m[1]}年${m[2]}月${m[3]}日` : text;
}

/** 对（可选限定种类的）块做文本变换；未变化的块保持原引用。 */
function mapBlockText(
  blocks: readonly NormBlock[],
  fn: (text: string) => string,
  kinds?: readonly NormBlockKind[],
): NormBlock[] {
  return blocks.map((b) => {
    if (kinds !== undefined && !kinds.includes(b.kind)) return b;
    const text = fn(b.text);
    return text === b.text ? b : { ...b, text };
  });
}

/** 单条规则的断言执行：返回该规则在块列表上的全部违规。 */
function checkRule(rule: NormRule, blocks: readonly NormBlock[]): NormIssue[] {
  const expected = rule.expected;
  const selected = blocksForField(rule.field, blocks);
  switch (expected.kind) {
    case "required": {
      if (selected.some((b) => b.text.trim() !== "")) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "regexMatch": {
      let re: RegExp;
      try {
        re = new RegExp(expected.pattern, expected.flags ?? "");
      } catch (error) {
        throw new Error(`规则 ${rule.id} 的正则无效: ${String(error)}`);
      }
      return selected.filter((b) => !re.test(b.text.trim())).map((b) => makeIssue(rule, b));
    }
    case "containsAny": {
      const joined = selected.map((b) => b.text).join("\n");
      if (expected.values.some((v) => joined.includes(v))) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "containsAll": {
      const joined = selected.map((b) => b.text).join("\n");
      if (expected.values.every((v) => joined.includes(v))) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "keywordGroups": {
      const joined = selected.map((b) => b.text).join("\n");
      const hit = expected.groups.filter((g) => g.some((k) => joined.includes(k))).length;
      if (hit >= expected.minGroups) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "maxLength": {
      return selected.filter((b) => b.text.trim().length > expected.max).map((b) => makeIssue(rule, b));
    }
    case "blockCountMax": {
      return selected.slice(expected.max).map((b) => makeIssue(rule, b));
    }
    case "fullWidthPunctuation": {
      return selected
        .map((b) => ({ block: b, range: findPunctuationRange(b.text) }))
        .filter((x): x is { block: NormBlock; range: readonly [number, number] } => x.range !== undefined)
        .map((x) => makeIssue(rule, x.block, x.range));
    }
    case "noExtraWhitespace": {
      return selected
        .map((b) => ({ block: b, range: findWhitespaceRange(b.text) }))
        .filter((x): x is { block: NormBlock; range: readonly [number, number] } => x.range !== undefined)
        .map((x) => makeIssue(rule, x.block, x.range));
    }
    case "noMarkdownResidue": {
      return selected
        .map((b) => ({ block: b, range: findMarkdownRange(b.text) }))
        .filter((x): x is { block: NormBlock; range: readonly [number, number] } => x.range !== undefined)
        .map((x) => makeIssue(rule, x.block, x.range));
    }
    case "chineseNumbering": {
      const issues: NormIssue[] = [];
      for (const b of selected) {
        if (b.kind !== "heading" || b.level === undefined) continue; // 无层级不参与序号判定
        const violation = checkHeadingNumbering(b.text, b.level);
        if (violation) issues.push(makeIssue(rule, b, violation.range));
      }
      return issues;
    }
    case "salutationFormat": {
      const issues: NormIssue[] = [];
      for (const b of selected) {
        if (b.text.trim() === "") continue; // 空称谓块属内容完整性问题，不判格式（fix 端亦不补冒号，保持可修复语义一致）
        const range = findWhitespaceRange(b.text) ?? (b.text.trim().endsWith("：") ? undefined : ([0, b.text.length] as const));
        if (range) issues.push(makeIssue(rule, b, range));
      }
      return issues;
    }
    case "dateCn": {
      return selected
        .filter((b) => !/^\d{4}年\d{1,2}月\d{1,2}日$/.test(b.text.trim()))
        .map((b) => makeIssue(rule, b));
    }
    case "noEmptyParagraphs": {
      return selected.filter((b) => b.text.trim() === "").map((b) => makeIssue(rule, b, [0, 0]));
    }
  }
}

// ---------------------------------------------------------------------------
// 报告与修复
// ---------------------------------------------------------------------------

export interface NormalizeOptions {
  readonly docType: string;
}

/**
 * 执行规范化检查（纯函数）：按 docType 过滤规则，逐条断言，汇总报告。
 * 未知文种时报告带 docTypeCovered=false 与明确提示，不以空报告冒充通过。
 */
export function runNormalization(blocks: readonly NormBlock[], options: NormalizeOptions): NormReport {
  const ruleSet = getRulesForDocType(options.docType);
  const issues: NormIssue[] = [];
  for (const rule of ruleSet.rules) issues.push(...checkRule(rule, blocks));
  const summary = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of issues) {
    if (issue.severity === "error") summary.errors++;
    else if (issue.severity === "warn") summary.warnings++;
    else summary.infos++;
  }
  return {
    docType: options.docType,
    docTypeCovered: ruleSet.docTypeCovered,
    ...(ruleSet.docTypeNotice !== undefined ? { docTypeNotice: ruleSet.docTypeNotice } : {}),
    issues,
    summary,
  };
}

/** 修复管线顺序：文本清理在前，结构删除（空段落）最后，确保前序修复清空的块被收走。 */
const FIX_PIPELINE: readonly NormFixKind[] = [
  "stripMarkdown",
  "collapseWhitespace",
  "normalizePunctuation",
  "renumberHeadings",
  "normalizeSalutation",
  "normalizeDate",
  "removeEmptyParagraphs",
];

const FIX_IMPLEMENTATIONS: Readonly<Record<NormFixKind, (blocks: readonly NormBlock[]) => NormBlock[]>> =
  Object.freeze({
    stripMarkdown: (blocks) => mapBlockText(blocks, fixMarkdownText),
    collapseWhitespace: (blocks) => mapBlockText(blocks, fixWhitespaceText),
    normalizePunctuation: (blocks) => mapBlockText(blocks, fixPunctuationText),
    renumberHeadings: (blocks) =>
      blocks.map((b) => {
        if (b.kind !== "heading" || b.level === undefined) return b;
        const violation = checkHeadingNumbering(b.text, b.level);
        if (!violation) return b;
        const text = `${violation.expectedPrefix}${violation.tail}`;
        return { ...b, text };
      }),
    normalizeSalutation: (blocks) => mapBlockText(blocks, fixSalutationText, ["salutation"]),
    normalizeDate: (blocks) => mapBlockText(blocks, fixDateText, ["date"]),
    removeEmptyParagraphs: (blocks) => blocks.filter((b) => !(b.kind === "paragraph" && b.text.trim() === "")),
  });

export interface FixResult {
  /** 修复后的新块列表（不改动输入）。 */
  readonly blocks: readonly NormBlock[];
  /** 实际应用的规则 ID（按管线顺序；规则带类型化 fix 且被选中才会出现）。 */
  readonly applied: readonly string[];
}

/**
 * 应用类型化修复（纯函数，幂等）：从报告中取违规涉及的规则（可用 ruleIds 收窄），
 * 只执行规则声明的类型化 fix；每个 fix 动作都是幂等规范化，对已合规内容是空操作，不改写语义。
 * 无 fix 的规则（fixable: false）只会被跳过，绝不进入应用列表。
 */
export function applyFixes(
  blocks: readonly NormBlock[],
  report: NormReport,
  ruleIds?: readonly string[],
): FixResult {
  const limit = ruleIds === undefined ? undefined : new Set(ruleIds);
  const byKind = new Map<NormFixKind, string[]>();
  for (const issue of report.issues) {
    if (limit !== undefined && !limit.has(issue.rule)) continue;
    const rule = ALL_RULES_BY_ID.get(issue.rule);
    if (rule?.fix === undefined) continue;
    const ids = byKind.get(rule.fix.kind) ?? [];
    if (!ids.includes(rule.id)) ids.push(rule.id);
    byKind.set(rule.fix.kind, ids);
  }
  let out = blocks;
  for (const kind of FIX_PIPELINE) {
    if (!byKind.has(kind)) continue;
    out = FIX_IMPLEMENTATIONS[kind](out);
  }
  const applied: string[] = [];
  for (const kind of FIX_PIPELINE) {
    for (const id of byKind.get(kind) ?? []) applied.push(id);
  }
  return { blocks: out, applied };
}
