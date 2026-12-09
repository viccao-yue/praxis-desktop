/**
 * OW-05 规范化报告领域对象（issue-005，方案 §7 `NormReport`）。
 * `summary` 永远由 issues 现算派生（单一真源），不信任调用方计数；
 * 报告与草稿修订绑定（draftId + draftRevision），旧报告不得被当作新修订的现状。
 * severity 是 P0/P1/P2 的契约映射（error/warn/info），映射本身归 src/rules/engine.ts。
 */
import type { NormIssue, NormReport } from "workdsh-contracts/official-writing";
import { OfficialWritingError } from "./errors.js";

/** 单条问题的可构造形态（与契约 `NormIssue` 同形）。 */
export interface NormIssueInput {
  readonly rule: string;
  readonly severity: NormIssue["severity"];
  readonly message: string;
  readonly location?: NormIssue["location"];
  readonly fixable: boolean;
}

const SEVERITIES: readonly NormIssue["severity"][] = ["info", "warn", "error"];

function requireIssueLocation(location: NormIssueInput["location"], index: number): NormIssue["location"] {
  if (location === undefined) return undefined;
  if (!location || typeof location !== "object" || Array.isArray(location)) {
    throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题的 location 必须是对象。`);
  }
  if (
    location.blockId !== undefined &&
    (typeof location.blockId !== "string" || location.blockId.trim() === "")
  ) {
    throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题的 blockId 不能为空。`);
  }
  if (location.paragraph !== undefined && (!Number.isInteger(location.paragraph) || location.paragraph < 0)) {
    throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题的 paragraph 必须为非负整数。`);
  }
  if (location.range !== undefined) {
    const range = location.range;
    if (
      !Array.isArray(range) ||
      range.length !== 2 ||
      !range.every((edge) => typeof edge === "number" && Number.isFinite(edge))
    ) {
      throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题的 range 必须为二元数值区间。`);
    }
  }
  return location;
}

export interface CreateNormReportInput {
  readonly draftId: string;
  readonly draftRevision: number;
  readonly issues: readonly NormIssueInput[];
}

/**
 * 构造规范化报告：校验问题结构并现算 `summary`；零问题（干净报告）合法。
 * 非法输入以 `ow/norm-report-invalid` 明确拒绝。
 */
export function createNormReport(input: CreateNormReportInput): NormReport {
  const draftId = typeof input.draftId === "string" ? input.draftId.trim() : "";
  if (draftId === "") {
    throw new OfficialWritingError("ow/norm-report-invalid", "报告必须绑定草稿（draftId 不能为空）。");
  }
  if (!Number.isInteger(input.draftRevision) || input.draftRevision < 1) {
    throw new OfficialWritingError("ow/norm-report-invalid", `报告的草稿修订号必须为正整数，收到 ${input.draftRevision}。`);
  }
  if (!Array.isArray(input.issues)) {
    throw new OfficialWritingError("ow/norm-report-invalid", "报告的 issues 必须是数组。");
  }
  const issues: NormIssue[] = input.issues.map((issue, index) => {
    if (!issue || typeof issue !== "object") {
      throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题必须是对象。`);
    }
    const rule = typeof issue.rule === "string" ? issue.rule.trim() : "";
    if (rule === "") {
      throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题的规则 ID 不能为空。`);
    }
    if (!SEVERITIES.includes(issue.severity)) {
      throw new OfficialWritingError(
        "ow/norm-report-invalid",
        `第 ${index + 1} 条问题的 severity 必须是 info/warn/error，收到 ${String(issue.severity)}。`,
      );
    }
    const message = typeof issue.message === "string" ? issue.message.trim() : "";
    if (message === "") {
      throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题的 message 不能为空。`);
    }
    if (typeof issue.fixable !== "boolean") {
      throw new OfficialWritingError("ow/norm-report-invalid", `第 ${index + 1} 条问题的 fixable 必须为布尔值。`);
    }
    return {
      rule,
      severity: issue.severity,
      message,
      location: requireIssueLocation(issue.location, index),
      fixable: issue.fixable,
    };
  });
  // summary 永远由 issues 现算派生：调用方提供的计数一律忽略（单一真源）。
  const summary = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of issues) {
    if (issue.severity === "error") summary.errors += 1;
    else if (issue.severity === "warn") summary.warnings += 1;
    else summary.infos += 1;
  }
  return { draftId, draftRevision: input.draftRevision, issues, summary };
}
