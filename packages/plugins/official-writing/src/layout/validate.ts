/**
 * OW-02 版式校验（issue-002）：纯函数，返回违规清单，不抛异常、不返回模糊成功。
 * 三条规则（issue-002 Acceptance Criteria）：
 *  1. 版心反算：`宽 − 左 − 右`、`高 − 上 − 下` 与声明的版心一致（容差 ±1mm，对应国标天头/订口 ±1mm）；
 *  2. 行数 × 行距覆盖版心高度（容差 ±2mm）；
 *  3. 纸张非 A4 时拒绝。
 * NaN/Infinity 等非法数值一律判为违规（比较运算遇 NaN 恒为 false，不能依赖容差表达式兜底）。
 */
import { ptToMm } from "./units.js";
import { DEFAULT_GB9704_PARAMS, type Gb9704Params } from "./gb9704.js";

/** 单条校验违规：规则名 + 可读原因。 */
export interface LayoutViolation {
  readonly rule: string;
  readonly message: string;
}

/** 版心反算容差 ±1mm（国标 §5.2.1 天头/订口本身允许 ±1mm）。 */
export const TEXT_AREA_TOLERANCE_MM = 1;
/** 行数 × 行距覆盖版心高度的容差 ±2mm（issue-002）。 */
export const LINE_COVERAGE_TOLERANCE_MM = 2;
/** 纸张与 A4 等值比较的浮点容差（mm）。 */
const PAPER_EPS_MM = 1e-6;

const finite = (...nums: number[]) => nums.every((n) => Number.isFinite(n));
const fmt = (mm: number) => (Number.isFinite(mm) ? String(Math.round(mm * 10) / 10) : String(mm));

/** 校验 GB/T 9704 参数自洽性，返回全部违规；空数组表示通过。 */
export function validateGb9704(params: Gb9704Params): LayoutViolation[] {
  const violations: LayoutViolation[] = [];

  // 规则 3：纸张必须为 A4（GB/T 9704-2012 §5.1）。
  const { widthMm, heightMm } = params.paper;
  if (
    !finite(widthMm, heightMm) ||
    Math.abs(widthMm - DEFAULT_GB9704_PARAMS.paper.widthMm) > PAPER_EPS_MM ||
    Math.abs(heightMm - DEFAULT_GB9704_PARAMS.paper.heightMm) > PAPER_EPS_MM
  ) {
    violations.push({
      rule: "paper-a4",
      message: `纸张必须为 A4（210mm × 297mm，GB/T 9704-2012 §5.1），声明为 ${fmt(widthMm)}mm × ${fmt(heightMm)}mm`,
    });
  }

  // 规则 1：版心反算 —— 宽 − 左 − 右、高 − 上 − 下 与声明版心一致（容差 ±1mm）。
  const derivedWidthMm = params.paper.widthMm - params.marginMm.left - params.marginMm.right;
  if (!finite(derivedWidthMm, params.textAreaMm.widthMm) || Math.abs(derivedWidthMm - params.textAreaMm.widthMm) > TEXT_AREA_TOLERANCE_MM) {
    violations.push({
      rule: "text-area-width",
      message: `版心宽反算不符：纸宽 ${fmt(params.paper.widthMm)}mm − 左 ${fmt(params.marginMm.left)}mm − 右 ${fmt(
        params.marginMm.right,
      )}mm = ${fmt(derivedWidthMm)}mm，与声明版心宽 ${fmt(params.textAreaMm.widthMm)}mm 相差 ${fmt(
        Math.abs(derivedWidthMm - params.textAreaMm.widthMm),
      )}mm（容差 ±${TEXT_AREA_TOLERANCE_MM}mm）`,
    });
  }
  const derivedHeightMm = params.paper.heightMm - params.marginMm.top - params.marginMm.bottom;
  if (!finite(derivedHeightMm, params.textAreaMm.heightMm) || Math.abs(derivedHeightMm - params.textAreaMm.heightMm) > TEXT_AREA_TOLERANCE_MM) {
    violations.push({
      rule: "text-area-height",
      message: `版心高反算不符：纸高 ${fmt(params.paper.heightMm)}mm − 上 ${fmt(params.marginMm.top)}mm − 下 ${fmt(
        params.marginMm.bottom,
      )}mm = ${fmt(derivedHeightMm)}mm，与声明版心高 ${fmt(params.textAreaMm.heightMm)}mm 相差 ${fmt(
        Math.abs(derivedHeightMm - params.textAreaMm.heightMm),
      )}mm（容差 ±${TEXT_AREA_TOLERANCE_MM}mm）`,
    });
  }

  // 规则 2：行数 × 行距 必须覆盖版心高度（容差 ±2mm）。
  // 33pt 类取值会使 22 行溢出 225mm 版心（方案 §4.2 实现要点），据此拒绝。
  const coveredHeightMm = ptToMm(params.linesPerPage * params.lineSpacingPt);
  if (!finite(coveredHeightMm, params.textAreaMm.heightMm) || Math.abs(coveredHeightMm - params.textAreaMm.heightMm) > LINE_COVERAGE_TOLERANCE_MM) {
    violations.push({
      rule: "line-count-coverage",
      message: `行数 × 行距未覆盖版心高：${fmt(params.linesPerPage)} 行 × ${fmt(params.lineSpacingPt)}pt = ${fmt(
        coveredHeightMm,
      )}mm，与版心高 ${fmt(params.textAreaMm.heightMm)}mm 相差 ${fmt(
        Math.abs(coveredHeightMm - params.textAreaMm.heightMm),
      )}mm（容差 ±${LINE_COVERAGE_TOLERANCE_MM}mm）`,
    });
  }

  return violations;
}
