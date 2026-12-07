/**
 * OW-03/OW-07 严重级映射（issue-007：映射固定为本模块单一常量，不散落）。
 * P0/P1/P2 是规则数据的原始分级（沿用上游 gongwen-skill 约定）；
 * error/warn/info 是报告与导出闸门消费的契约分级（方案 §7）。
 * 全仓换算只允许经 `SEVERITY_TO_LEVEL`；类型定义（NormSeverity/NormLevel）归 types.ts。
 */
import type { NormLevel, NormSeverity } from "./types.js";

/**
 * 严重级 → 报告级映射的唯一常量（issue-007 AC：单常量、有单测固定、不散落）。
 * P0 → error（阻断导出）、P1 → warn、P2 → info。
 */
export const SEVERITY_TO_LEVEL: Readonly<Record<NormSeverity, NormLevel>> = Object.freeze({
  P0: "error",
  P1: "warn",
  P2: "info",
});
