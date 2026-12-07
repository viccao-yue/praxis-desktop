/**
 * OW-03 语言规范化规则引擎类型定义（issue-003，方案 §4.4、§7）。
 * 规则为纯声明式数据：`id` 沿用上游 `gongwen-skill` 的 CHK- 前缀约定（CHK-C0xx / CHK-TBX001 等），
 * 便于逐条对照移植来源；断言与修复均为类型化判别联合，执行语义由 engine.ts 唯一实现。
 * 本模块只定义数据形状与严重级映射，不含任何断言逻辑。
 */

/** 规则严重级（沿用上游 P0/P1/P2 分级）。 */
export type NormSeverity = "P0" | "P1" | "P2";

/** 报告级（方案 §7：P0 → error 阻断导出、P1 → warn、P2 → info）。 */
export type NormLevel = "error" | "warn" | "info";

/**
 * 严重级 → 报告级映射（P0 → error / P1 → warn / P2 → info）的唯一常量
 * 定义在 `src/rules/severity.ts`（issue-007：单常量、不散落），本模块只持类型。
 */

/**
 * 规则作用字段（方案 §4.4：title / body / heading / signature / date / attachment ...）。
 * 与 NormBlockKind 的对应：title↔title、body↔paragraph、heading↔heading、salutation↔salutation、
 * signature↔signature、date↔date、attachment↔attachment；
 * `ending` 为派生位置（最后一个正文段落块），`all` 为全部块文本。
 */
export type NormField =
  | "title"
  | "body"
  | "heading"
  | "salutation"
  | "signature"
  | "date"
  | "attachment"
  | "ending"
  | "all";

/** 声明式断言（判别联合）。每种的执行语义见 engine.ts 的 checkRule。 */
export type NormExpectation =
  /** 字段对应块必须存在且非空（如标题必备）。 */
  | { readonly kind: "required" }
  /** 块文本（trim 后）必须匹配正则（pattern 为正则源字符串）。 */
  | { readonly kind: "regexMatch"; readonly pattern: string; readonly flags?: string }
  /** 选中块文本至少包含 values 之一（如结语短语任选其一）。 */
  | { readonly kind: "containsAny"; readonly values: readonly string[] }
  /** 选中块文本必须包含全部 values（如标题需同时含「关于」和「通知」）。 */
  | { readonly kind: "containsAll"; readonly values: readonly string[] }
  /** 正文聚合文本命中的关键词组数 ≥ minGroups（每组内任一关键词命中即计），用于要素完整性启发检查。 */
  | {
      readonly kind: "keywordGroups";
      readonly groups: readonly (readonly string[])[];
      readonly minGroups: number;
    }
  /** 块文本长度（trim 后）不得超过 max。 */
  | { readonly kind: "maxLength"; readonly max: number }
  /** 同类块数量不得超过 max（如请示主送机关仅一个）。 */
  | { readonly kind: "blockCountMax"; readonly max: number }
  /** 中文语境不得使用邻接汉字的半角标点（，。；：？！（）应为全角）。 */
  | { readonly kind: "fullWidthPunctuation" }
  /** 标题序号须遵循中文序号体系（一、／（一）／1.／（1））。 */
  | { readonly kind: "chineseNumbering" }
  /** 称谓/主送机关块须顶格（无前导空白）并以全角冒号结尾。 */
  | { readonly kind: "salutationFormat" }
  /** 成文日期须为「YYYY年M月D日」阿拉伯数字格式（GB/T 9704-2012 §7.3.6）。 */
  | { readonly kind: "dateCn" }
  /** 块文本不得含制表符、连续空格、全角空格或首尾空白。 */
  | { readonly kind: "noExtraWhitespace" }
  /** 正文段落块不得为空（空串或纯空白）。 */
  | { readonly kind: "noEmptyParagraphs" }
  /** 块文本不得残留 Markdown 标记（行首 #、行首 - 列表符、** 加粗）。 */
  | { readonly kind: "noMarkdownResidue" };

/** 类型化修复动作（issue-003：applyFixes 只应用类型化 fix，不改写语义）。每种动作的纯实现见 engine.ts。 */
export type NormFixKind =
  | "stripMarkdown"
  | "collapseWhitespace"
  | "normalizePunctuation"
  | "renumberHeadings"
  | "normalizeSalutation"
  | "normalizeDate"
  | "removeEmptyParagraphs";

export interface NormFix {
  readonly kind: NormFixKind;
}

/** 规范化规则：纯声明式数据（来源 _common.yaml / 文种 YAML 的移植或补配）。 */
export interface NormRule {
  /** 规则 ID：移植规则沿用上游 ID（CHK-N001 等），自补规则用 CHK-OW0xx 并在注释标注来源。 */
  readonly id: string;
  readonly severity: NormSeverity;
  /** 作用字段（决定检查哪些块）。 */
  readonly field: NormField;
  /** 声明式断言。 */
  readonly expected: NormExpectation;
  /** 违规提示文案（移植上游文案或按国标补写）。 */
  readonly message: string;
  /** 可自动修复时给出类型化动作；缺省 = 不可自动修复（issue.fixable 为 false）。 */
  readonly fix?: NormFix;
}

/** 结构化块种类（issue-003：标题/段落/层级/称谓/日期/附件；signature 为落款署名）。 */
export type NormBlockKind = "title" | "heading" | "paragraph" | "salutation" | "date" | "signature" | "attachment";

/**
 * 规范化引擎的输入块（草稿结构化文本投影；版式属性不在此层，由 OW-02 版式引擎与 office 契约拥有）。
 * 后续 OW-05 领域模型的 Draft 块以本形状投影。
 */
export interface NormBlock {
  /** 块 ID（报告 location.blockId 由此而来）。 */
  readonly id: string;
  readonly kind: NormBlockKind;
  /** 块纯文本。 */
  readonly text: string;
  /** heading 层级 1-4（chineseNumbering 断言必需；缺省不参与序号检查）。 */
  readonly level?: number;
  /** 段落序号（报告 location.paragraph 透传，可选）。 */
  readonly paragraph?: number;
}

/** 违规定位（issue-003 形状：blockId 必填；无对应块时为空串，如「缺少标题块」）。 */
export interface NormLocation {
  readonly blockId: string;
  readonly paragraph?: number;
  /** 块内命中区间 [start, end)（Unicode 码元偏移）。 */
  readonly range?: readonly [number, number];
}

/** 单条违规（方案 §7 issues 形态 + issue-003 定位形状）。 */
export interface NormIssue {
  /** 规则 ID（CHK-C0xx / CHK-TBX001 风格）。 */
  readonly rule: string;
  /** 报告级（由 SEVERITY_TO_LEVEL 映射，非原始 P0/P1/P2）。 */
  readonly severity: NormLevel;
  readonly message: string;
  readonly location: NormLocation;
  /** 该违规是否可自动修复（规则带类型化 fix 即为 true）。 */
  readonly fixable: boolean;
}

/** 规范化报告（引擎层形态；契约层 NormReport 由服务层补充 draftId/draftRevision）。 */
export interface NormReport {
  readonly docType: string;
  /** 文种是否有专属规则覆盖；false 时 docTypeNotice 必非空。 */
  readonly docTypeCovered: boolean;
  /** 未覆盖文种的明确提示（含「该类文种专属规则未覆盖」），避免空报告冒充通过。 */
  readonly docTypeNotice?: string;
  readonly issues: readonly NormIssue[];
  readonly summary: { readonly errors: number; readonly warnings: number; readonly infos: number };
}
