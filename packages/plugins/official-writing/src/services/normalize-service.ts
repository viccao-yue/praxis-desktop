/**
 * OW-07 语言规范化投影与导出闸门（issue-007，方案 §4.4/§7）。
 *
 * 职责边界：本模块只做**纯投影与纯判定**（无 IO、无修订写入、无鉴权）——
 * 修订纪律、所有权与乐观并发由 `WritingStore` 拥有；normalize/applyFixes 的
 * 服务编排（读修订 → 引擎执行 → 落新修订）由 `OfficialWritingService` 拥有。
 * 规则执行唯一经 `src/rules/engine.ts`（不新建第二套引擎、不读取第三方 YAML、
 * 不启动任何外部进程）。
 */
import type { Draft, NormReport } from "workdsh-contracts/official-writing";
import { getRulesForDocType } from "../rules/engine.js";
import type { NormIssue } from "../rules/types.js";
import type { NormIssueInput } from "../domain/index.js";
import type { LayoutCheck } from "../layout/index.js";
import type { LayoutViolation } from "../layout/validate.js";

/**
 * 引擎报告 issues → 持久报告输入（`NormIssueInput`）。
 * 缺块类问题的 `location.blockId` 为空串，存储层要求 blockId 非空，归一为省略
 * location（与 OW-06 复检同一口径，唯一实现收拢到此）。
 */
export function toIssueInputs(issues: readonly NormIssue[]): NormIssueInput[] {
  return issues.map((issue) => ({
    rule: issue.rule,
    severity: issue.severity,
    message: issue.message,
    location:
      issue.location.blockId === ""
        ? undefined
        : {
            blockId: issue.location.blockId,
            ...(issue.location.paragraph === undefined ? {} : { paragraph: issue.location.paragraph }),
            ...(issue.location.range === undefined ? {} : { range: [issue.location.range[0], issue.location.range[1]] }),
          },
    fixable: issue.fixable,
  }));
}

/**
 * 文种规则覆盖提示：未覆盖文种返回引擎的明确提示（含「该类文种专属规则未覆盖」），
 * 已覆盖文种返回 undefined。报告持久化形态（契约 NormReport）不含该字段，
 * 由服务返回值与页面/工具呈现层透出，不以空报告冒充通过（issue-007 AC）。
 */
export function docTypeNoticeOf(docType: string): string | undefined {
  return getRulesForDocType(docType).docTypeNotice;
}

// ---------------------------------------------------------------------------
// 导出闸门（issue-007 AC：P0 违规阻断导出，返回结构化拒绝原因，不静默放过）
// ---------------------------------------------------------------------------

/**
 * 导出阻断原因码：报告缺失 / 报告过期 / 存在 error（P0）级问题 / 版式校验不通过。
 * `layout-invalid` 由 OW-09 引入（版式闸门，方案 §6/§11）。
 */
export type NormExportBlockReason =
  | "norm-report-missing"
  | "norm-report-stale"
  | "norm-errors"
  | "layout-invalid";

/**
 * 导出被阻断的结构化拒绝（issue-007 + issue-009 AC4）：`code` 为 `ow/export-blocked`，
 * `reason` 给出可判定的原因码，`report` 携带当前报告，`layout` 携带版式校验结果。
 * 结构化原因同时暴露 `issues`（规范化问题）与 `violations`（版式违规）两个键，
 * 供工具与页面直接呈现，无需解析文案。
 *
 * OW-09 导出链路在导出前必须调用 {@link assertExportReady}（或服务层
 * `assertExportable`），不得以「格式已生成」冒充合规（方案 §6）。
 */
export class NormExportBlockedError extends Error {
  readonly code = "ow/export-blocked";

  constructor(
    message: string,
    readonly reason: NormExportBlockReason,
    readonly report?: NormReport,
    readonly layout?: LayoutCheck,
  ) {
    super(message);
    this.name = "NormExportBlockedError";
  }

  /** 规范化问题清单（AC4：结构化原因必须含 `issues`）。 */
  get issues(): NormReport["issues"] {
    return this.report?.issues ?? [];
  }

  /** 版式违规清单（AC4：结构化原因必须含 `violations`）。 */
  get violations(): readonly LayoutViolation[] {
    return this.layout?.violations ?? [];
  }

  /** 可直接序列化给工具 `output` / 页面 props 的结构化原因。 */
  get details(): {
    readonly reason: NormExportBlockReason;
    readonly issues: NormReport["issues"];
    readonly violations: readonly LayoutViolation[];
  } {
    return { reason: this.reason, issues: this.issues, violations: this.violations };
  }
}

/**
 * 导出闸门（纯函数）：以草稿**头修订**绑定的报告判定可否导出。
 * - 未绑定报告：不能证明已通过检查，阻断（不静默放过）；
 * - 报告绑定修订 ≠ 当前修订：旧修订报告不作为现状，阻断（issue-007 AC）；
 * - `summary.errors > 0`（P0 未清零）：阻断并携带报告。
 * warn/info 不阻断导出（P1 警告不阻断，issue-007 AC）。
 */
export function assertExportAllowed(draft: Draft): void {
  if (draft.normReport === undefined) {
    throw new NormExportBlockedError(
      `草稿 ${draft.id} 未绑定规范化报告，不能证明已通过检查，拒绝导出。`,
      "norm-report-missing",
    );
  }
  if (draft.normReport.draftRevision !== draft.revision) {
    throw new NormExportBlockedError(
      `草稿 ${draft.id} 的规范化报告绑定于修订 r${draft.normReport.draftRevision}，当前修订 r${draft.revision}；旧修订报告不作为现状，拒绝导出。`,
      "norm-report-stale",
      draft.normReport,
    );
  }
  if (draft.normReport.summary.errors > 0) {
    throw new NormExportBlockedError(
      `草稿 ${draft.id} 存在 ${draft.normReport.summary.errors} 个 error（P0）级规范化问题，导出被阻断；请先修复后重试。`,
      "norm-errors",
      draft.normReport,
    );
  }
}

/**
 * 合并导出闸门（issue-009 AC4/AC6）：先判规范化（报告缺失/过期/P0），再判版式。
 * 两道闸门都通过才允许进入 office 导出链；任一不通过都抛出携带 `issues` 与
 * `violations` 的结构化拒绝（不产物、不降级）。
 */
export function assertExportReady(draft: Draft, layout: LayoutCheck): void {
  assertExportAllowed(draft);
  if (!layout.ok) {
    throw new NormExportBlockedError(
      `草稿 ${draft.id} 的公文版式校验未通过（${layout.violations.length} 项违规）：${layout.violations
        .map((violation) => violation.rule)
        .join("、")}；导出被阻断。`,
      "layout-invalid",
      draft.normReport,
      layout,
    );
  }
}
