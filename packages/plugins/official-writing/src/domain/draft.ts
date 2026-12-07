/**
 * OW-05 草稿领域对象（issue-005，方案 §7 `Draft`）。
 * `number` 是会话内稿号、`revision` 是同草稿修订号，均由服务端分配（正整数）；
 * 正文 trim 后非空；引用经 `validateCitation` 结构校验；报告经 `createNormReport`
 * 现算 summary。纯构造与校验，无 IO。
 */
import { randomUUID } from "node:crypto";
import type { Draft, NormReport } from "workdsh-contracts/official-writing";
import { createNormReport, type NormIssueInput } from "./norm-report.js";
import { validateCitation, type KbCitationInput } from "./citation.js";
import { OfficialWritingError } from "./errors.js";

export interface CreateDraftInput {
  readonly sessionId: string;
  /** 会话内稿号（服务端分配：当前稿号头 +1）。 */
  readonly number: number;
  /** 草稿修订号（服务端分配：新建为 1，追加为当前修订 +1）。 */
  readonly revision: number;
  readonly content: string;
  readonly citations?: readonly KbCitationInput[];
  /** 伴随报告只带问题列表；draftId/draftRevision 由本构造以本草稿覆写（强绑定）。 */
  readonly normReport?: { readonly issues: readonly NormIssueInput[] };
  /** 优化来源稿号（2026-11-16）：优化生成的版本记录其来源稿号，供页面展示来源。 */
  readonly optimizedFrom?: number;
  /** 草稿 ID；缺省生成 `ow-draft-<uuid>`（测试可注入固定值）。 */
  readonly id?: string;
  /** 成文时间戳（ISO）；缺省取当前时间（测试可注入固定值）。 */
  readonly now?: string;
}

/**
 * 引用标记剥离（2026-11-16 需求：文稿正文不显示「【引用1】」等引用字样）：
 * 引用来源只作为 citations 元数据绑定保存，正文一律不含引用标记。
 * 逐行剥离（兼容「【引用N】」「【引用 2】」「【引用】」及残余空行），
 * 保持「一行一块、无空行」的规范正文形态；纯函数。
 */
const CITATION_MARK_RE = /【\s*引用\s*\d*\s*】/g;

export function stripCitationMarks(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line) => line.replace(CITATION_MARK_RE, "").trim())
    .filter((line) => line !== "")
    .join("\n");
}

/** 校验并规范草稿正文：剥离引用标记后按行去空，trim 后非空（无长度上限，产品语义归 OW-06+）。 */
export function validateDraftContent(content: string): string {
  const normalized = stripCitationMarks(typeof content === "string" ? content : "");
  if (normalized === "") {
    throw new OfficialWritingError("ow/draft-invalid", "草稿正文不能为空。");
  }
  return normalized;
}

function requirePositiveInt(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new OfficialWritingError("ow/draft-invalid", `草稿${label}必须为正整数，收到 ${value}。`);
  }
  return value;
}

/** 构造草稿：校验稿号/修订号/正文/引用/报告；报告的 draftId/修订号与此草稿强绑定。 */
export function createDraft(input: CreateDraftInput): Draft {
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sessionId === "") {
    throw new OfficialWritingError("ow/draft-invalid", "草稿必须绑定会话（sessionId 不能为空）。");
  }
  const number = requirePositiveInt(input.number, "稿号");
  const revision = requirePositiveInt(input.revision, "修订号");
  const content = validateDraftContent(input.content);
  const citations = (input.citations ?? []).map((citation) => validateCitation(citation));
  const id = input.id ?? `ow-draft-${randomUUID()}`;
  let normReport: NormReport | undefined;
  if (input.normReport !== undefined) {
    // 报告与草稿修订强绑定：构造时即以本草稿的 id/revision 覆写调用方提供的值，
    // 防止旧报告被挂到新修订（方案 §7「报告与草稿修订绑定」）。
    normReport = createNormReport({ draftId: id, draftRevision: revision, issues: input.normReport.issues });
  }
  return {
    id,
    sessionId,
    number,
    revision,
    content,
    citations,
    normReport,
    ...(input.optimizedFrom === undefined ? {} : { optimizedFrom: requirePositiveInt(input.optimizedFrom, "优化来源稿号") }),
    createdAt: input.now ?? new Date().toISOString(),
  };
}
