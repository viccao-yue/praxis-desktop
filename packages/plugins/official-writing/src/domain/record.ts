/**
 * OW-04/05 公文记录领域对象（2026-10-27 第四轮需求④）：公文改写/公文检查页面
 * 通道的结果落库记录，供「公文记录」工作区回看。纯构造与校验，无 IO。
 * 与草稿修订不同：记录一次性写入、无修订链；owner 由存储层从 actor 派生后并入。
 */
import { randomUUID } from "node:crypto";
import { OfficialWritingError } from "./errors.js";

export type WritingRecordKind = "rewrite" | "check";

/** 检查结果条目（规则引擎问题投影；与 CheckResult.issues 同形）。 */
export interface WritingCheckIssue {
  readonly rule: string;
  readonly severity: "info" | "warn" | "error";
  readonly message: string;
  readonly fixable: boolean;
}

/** 检查结果载荷（规范问题 + 计数 + 模型审读）。 */
export interface WritingCheckResultPayload {
  readonly issues: readonly WritingCheckIssue[];
  readonly summary: { readonly errors: number; readonly warnings: number; readonly infos: number };
  readonly docTypeNotice?: string;
  readonly review: string;
}

export interface CreateWritingRecordInput {
  readonly kind: WritingRecordKind;
  /** 记录标题（服务端从正文/方向派生，非调用方可伪造标识）。 */
  readonly subject: string;
  /** 检查记录的文种（effectiveDocType，含 general）；改写记录不携带。 */
  readonly docType?: string;
  /** 改写记录的优化方向（截断存储）。 */
  readonly direction?: string;
  readonly rewriteResult?: { readonly content: string };
  readonly checkResult?: WritingCheckResultPayload;
  readonly warnings?: readonly string[];
  /**
   * 原始输入正文（2026-10-27 第八轮需求②，可选）：改写/检查时的粘贴或 docx 提取
   * 全文，供历史记录回看时同时展示输入与结果；docx 上传记录存转换后文本。
   */
  readonly sourceContent?: string;
  /** 记录 ID；缺省生成 `ow-rec-<uuid>`（测试可注入固定值）。 */
  readonly id?: string;
  /** 落库时间戳（ISO）；缺省取当前时间（测试可注入固定值）。 */
  readonly now?: string;
}

/** 公文记录摘要（列表投影；结果载荷经 records.get 全量拉取）。 */
export interface WritingRecordSummary {
  readonly id: string;
  readonly kind: WritingRecordKind;
  readonly subject: string;
  readonly docType?: string;
  readonly direction?: string;
  readonly createdAt: string;
}

/** 公文记录全量（含结果载荷；owner 由存储层并入）。 */
export interface WritingRecord extends WritingRecordSummary {
  readonly rewriteResult?: { readonly content: string };
  readonly checkResult?: WritingCheckResultPayload;
  readonly warnings: readonly string[];
  /** 原始输入正文（2026-10-27 第八轮需求②；历史记录回看输入+结果）。 */
  readonly sourceContent?: string;
}

/** 构造公文记录：kind 与结果载荷强对应（rewrite↔rewriteResult、check↔checkResult），不落半成品。 */
export function createWritingRecord(input: CreateWritingRecordInput): WritingRecord {
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  if (subject === "") {
    throw new OfficialWritingError("ow/record-invalid", "公文记录标题不能为空。");
  }
  const warnings = (input.warnings ?? []).map((warning) => String(warning));
  if (input.kind === "rewrite") {
    const content = input.rewriteResult?.content ?? "";
    if (typeof content !== "string" || content.trim() === "") {
      throw new OfficialWritingError("ow/record-invalid", "改写记录必须携带非空改写结果。");
    }
    if (input.checkResult !== undefined) {
      throw new OfficialWritingError("ow/record-invalid", "改写记录不得携带检查结果。");
    }
    return {
      id: input.id ?? `ow-rec-${randomUUID()}`,
      kind: "rewrite",
      subject: subject.slice(0, 200),
      ...(input.direction === undefined ? {} : { direction: input.direction }),
      ...(input.sourceContent === undefined || input.sourceContent.trim() === ""
        ? {}
        : { sourceContent: input.sourceContent }),
      rewriteResult: { content },
      warnings,
      createdAt: input.now ?? new Date().toISOString(),
    };
  }
  if (input.kind !== "check") {
    throw new OfficialWritingError("ow/record-invalid", `未知公文记录类型：${String(input.kind)}。`);
  }
  const check = input.checkResult;
  if (check === undefined || typeof check.review !== "string" || check.review.trim() === "") {
    throw new OfficialWritingError("ow/record-invalid", "检查记录必须携带非空模型审读结果。");
  }
  if (!Array.isArray(check.issues) || !check.summary || typeof check.summary.errors !== "number") {
    throw new OfficialWritingError("ow/record-invalid", "检查记录必须携带完整的规范检查结果（issues + summary）。");
  }
  return {
    id: input.id ?? `ow-rec-${randomUUID()}`,
    kind: "check",
    subject: subject.slice(0, 200),
    ...(input.docType === undefined ? {} : { docType: input.docType }),
    ...(input.sourceContent === undefined || input.sourceContent.trim() === ""
      ? {}
      : { sourceContent: input.sourceContent }),
    checkResult: {
      issues: check.issues.map((issue) => ({ ...issue })),
      summary: { ...check.summary },
      ...(check.docTypeNotice === undefined ? {} : { docTypeNotice: check.docTypeNotice }),
      review: check.review,
    },
    warnings,
    createdAt: input.now ?? new Date().toISOString(),
  };
}
