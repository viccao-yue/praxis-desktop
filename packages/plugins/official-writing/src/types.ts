import type {
  DocBlock,
  DocBlockKind,
  DocCheckIssue,
  DocCheckReport,
  DocTableData,
  OfficialDoc,
  OfficialDocType,
} from 'workdsh-contracts/official-writing';

export type {
  DocBlock,
  DocBlockKind,
  DocCheckIssue,
  DocCheckReport,
  DocTableData,
  OfficialDoc,
  OfficialDocType,
};

/** 字体规格：中文字体、西文字体、字号（pt）、是否加粗。 */
export interface FontSpec {
  readonly eastAsia: string;
  readonly latin: string;
  readonly sizePt: number;
  readonly bold?: boolean;
}

/** 电子红头版头规格（仅带电子红头的模板提供，如 gb9704）。 */
export interface ElectronicHeaderSpec {
  readonly orgFont: FontSpec;
  readonly orgColorHex: string;
  readonly dividerColorHex: string;
  readonly securityFont: FontSpec;
  readonly docNumberFont: FontSpec;
  readonly signerFont: FontSpec;
}

/** 模板内置起草配方（输入框弹窗与工作台「去对话起草」共用同一真源）。 */
export interface TemplateDraftRecipe {
  /** 一句话适用场景。 */
  readonly scenario: string;
  /** 推荐文种。 */
  readonly defaultDocType: OfficialDocType;
  /** 必填/核心要素槽位提示。 */
  readonly coreElements: readonly string[];
  /** 模板特有版式选项说明（如电子红头、套红头留白）。 */
  readonly templateOptions: readonly string[];
  /** 结合附件/表格起草的简短指引。 */
  readonly attachmentHint: string;
}

/** 模板内置标准样例（供工作台「模板库」所见即所得预览）。 */
export interface TemplateSampleInput {
  readonly title: string;
  readonly docType: OfficialDocType;
  readonly reserveHeaderSpace: boolean;
  readonly blocks: readonly DocBlockInput[];
}

/** 代码形公文版式模板（前端纸面预览、规范检查与 OOXML `.docx` 导出共用同一真源）。 */
export interface DocTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** 该模板允许使用的块类型集合（不同模板具有结构特异性）。 */
  readonly allowedBlocks: readonly DocBlockKind[];
  /** 电子红头版头规格；缺省表示该模板无电子红头（如使用实体红头纸留白）。 */
  readonly electronicHeader?: ElectronicHeaderSpec;
  /** 纸张几何（mm），默认 A4 210×297。 */
  readonly paper: { readonly widthMm: number; readonly heightMm: number };
  /** 页边距（mm）。 */
  readonly marginMm: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  /** 全文固定行距（pt）。 */
  readonly lineSpacingPt: number;
  /** 正文首行缩进字符数。 */
  readonly firstLineIndentChars: number;
  /** 预留套红头纸的标题前空行数（0 表示不支持套红头留白；>0 表示支持并默认开启）。 */
  readonly titleBlankLinesBefore: number;
  /** 各类元素的字体规格。 */
  readonly fonts: {
    readonly title: FontSpec;
    readonly heading1: FontSpec;
    readonly heading2: FontSpec;
    readonly heading3: FontSpec;
    readonly heading4: FontSpec;
    readonly body: FontSpec;
    readonly appendixLabel: FontSpec;
    readonly appendixTitle: FontSpec;
    readonly tableHeader: FontSpec;
    readonly tableCell: FontSpec;
  };
  /** 落款右空字符数。 */
  readonly signatureRightIndentChars: number;
  /** 联系人对齐方式（省动防规范为居中）。 */
  readonly contactAlignment: 'center' | 'left';
  /** 附件说明左缩进字符数与上方空行数。 */
  readonly attachmentNote: {
    readonly blankLinesBefore: number;
    readonly indentChars: number;
  };
  /** 抄送：首行无缩进，续行悬挂缩进字符数（对齐“抄送：”冒号后为 3 字）。 */
  readonly ccHangingChars: number;
  /** 页码规格。 */
  readonly pageNumber: {
    readonly fontEastAsia: string;
    readonly sizePt: number;
    readonly alignment: 'outside' | 'center';
    readonly decorator?: '一字线';
    readonly distanceFromBodyMm: number;
    /** 首页不显示页码（多页文件从第 2 页起显示页码 2，对应 OOXML `w:titlePg` + 空白首页页脚）。 */
    readonly omitFirstPage?: boolean;
  };
  /** 内置标准样例，用于工作台「模板库」预览。 */
  readonly sample: TemplateSampleInput;
  /** 内置起草配方，用于生成单一真源提示词。 */
  readonly draftRecipe: TemplateDraftRecipe;
}

/** 创建或编辑时的块输入（id 由运行时自动分配）。 */
export interface DocBlockInput {
  readonly kind: DocBlockKind;
  readonly text: string;
  readonly level?: 1 | 2 | 3 | 4;
  readonly table?: DocTableData;
}

/** 片段级编辑操作（面向模型 `doc_edit` 工具）。 */
export type DocEditOp =
  | { readonly op: 'replace'; readonly blockId: string; readonly block: DocBlockInput }
  | { readonly op: 'insert_after'; readonly afterBlockId: string | null; readonly blocks: readonly DocBlockInput[] }
  | { readonly op: 'delete'; readonly blockId: string };

/** 常见公文文种中文标签。 */
export const DOC_TYPE_LABELS: Readonly<Record<string, string>> = {
  notice: '通知',
  report: '报告',
  request: '请示',
  reply: '批复',
  minutes: '纪要',
  briefing: '简报',
  summary: '总结',
  letter: '函',
  response: '回复',
};

export function docTypeLabel(docType: string): string {
  return DOC_TYPE_LABELS[docType] ?? docType;
}

/** 全部合法的块类型集合。 */
export const VALID_BLOCK_KINDS: readonly DocBlockKind[] = [
  'security_level',
  'header_org',
  'doc_number',
  'signer',
  'salutation',
  'heading',
  'paragraph',
  'attachment_note',
  'signature',
  'date',
  'contact',
  'cc',
  'appendix_label',
  'appendix_title',
  'table',
];

/** 块类型中文标签（供工作台与模板库展示）。 */
export const BLOCK_KIND_LABELS: Readonly<Record<DocBlockKind, string>> = {
  security_level: '密级与紧急程度',
  header_org: '红头发文机关标志',
  doc_number: '发文字号',
  signer: '签发人',
  salutation: '主送机关',
  heading: '结构标题',
  paragraph: '正文段落',
  attachment_note: '附件说明',
  signature: '落款署名',
  date: '成文日期',
  contact: '联系人',
  cc: '抄送',
  appendix_label: '文后附件标头',
  appendix_title: '文后附件标题',
  table: '表格',
};

/** 模板摘要（供列表/工具展示）。 */
export interface DocTemplateSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly supportsElectronicHeader: boolean;
  readonly defaultReserveHeaderSpace: boolean;
  readonly redHeaderLabel: string;
  readonly allowedBlocks: readonly DocBlockKind[];
  readonly draftRecipe: TemplateDraftRecipe;
}
