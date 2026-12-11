/**
 * 公文轻 RT 公共契约（M4）：仅类型定义，无运行时依赖。
 */

/** 支持的公文文种（已知子集 + 开放字符串）。 */
export type OfficialDocType =
  | 'notice'
  | 'report'
  | 'request'
  | 'reply'
  | 'minutes'
  | 'briefing'
  | 'summary'
  | 'letter'
  | 'response'
  | (string & {});

/** 单个结构化块类型（模板通过 allowedBlocks 约束自身允许的块集合）。 */
export type DocBlockKind =
  | 'security_level'
  | 'header_org'
  | 'doc_number'
  | 'signer'
  | 'salutation'
  | 'heading'
  | 'paragraph'
  | 'attachment_note'
  | 'signature'
  | 'date'
  | 'contact'
  | 'cc'
  | 'appendix_label'
  | 'appendix_title'
  | 'table';

/** 简单表格块（文后附件表格等）。 */
export interface DocTableData {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** 托管公文的单个内容块（带稳定 blockId，支持片段级编辑）。 */
export interface DocBlock {
  readonly id: string;
  readonly kind: DocBlockKind;
  readonly text: string;
  /** 仅 kind === 'heading' 时有效：1=一、 2=（一） 3=1. 4=（1）。 */
  readonly level?: 1 | 2 | 3 | 4;
  /** 仅 kind === 'table' 时有效。 */
  readonly table?: DocTableData;
}

/** 规范与格式检查单条问题。 */
export interface DocCheckIssue {
  readonly rule: string;
  readonly severity: 'error' | 'warn' | 'info';
  readonly message: string;
  readonly blockId?: string;
  readonly suggestion?: string;
}

/** 规范与格式检查报告。 */
export interface DocCheckReport {
  readonly docVersion: number;
  readonly templateId: string;
  readonly issues: readonly DocCheckIssue[];
  readonly summary: {
    readonly errors: number;
    readonly warnings: number;
    readonly infos: number;
  };
}

/** 托管公文对象（模型面与人类面共享的唯一事实源；创建后 templateId 锁定不可切换）。 */
export interface OfficialDoc {
  readonly id: string;
  readonly templateId: string;
  readonly docType: OfficialDocType;
  /** 公文标题（支持 `\n` 表示多行标题，如主标题 + 副标题）。 */
  readonly title: string;
  /** 是否在标题前预留套红头打印空行（仅支持套红头留白的模板有效）。 */
  readonly reserveHeaderSpace: boolean;
  readonly blocks: readonly DocBlock[];
  readonly version: number;
  readonly checkReport: DocCheckReport;
  readonly createdAt: string;
  readonly updatedAt: string;
}
