/**
 * OW-02 版式引擎公开入口（issue-002）：组合参数解析 → 校验 → office 契约映射。
 * `checkLayout` 语义可独立调用（方案 §7 `LayoutCheck` 的纯函数形态）：
 * 服务层与工具层都可直接使用，后续 WritingService.checkLayout 即包装本函数。
 */
import type { OfficeDocumentLayout } from "workdsh-contracts/office";
import { resolveGb9704Params, type Gb9704Overrides } from "./gb9704.js";
import { validateGb9704, type LayoutViolation } from "./validate.js";
import { toOfficeLayout } from "./toOfficeLayout.js";

export * from "./units.js";
export * from "./gb9704.js";
export * from "./validate.js";
export * from "./toOfficeLayout.js";

/** 版式校验结论（方案 §7）：ok 为 false 时 violations 非空且每条含规则名与可读原因。 */
export interface LayoutCheck {
  readonly ok: boolean;
  /** 解析并覆盖后的参数，映射为 office 契约的 `OfficeDocumentLayout`。 */
  readonly params: OfficeDocumentLayout;
  readonly violations: readonly LayoutViolation[];
}

/**
 * 以国标默认参数套用机关覆盖项并校验。
 * 纯函数：不抛异常 —— 非法/不自洽参数一律以 `ok: false` + `violations` 表达，绝不返回模糊成功。
 */
export function checkLayout(overrides?: Gb9704Overrides): LayoutCheck {
  const params = resolveGb9704Params(overrides);
  const violations = validateGb9704(params);
  return { ok: violations.length === 0, params: toOfficeLayout(params), violations };
}
