/**
 * OW-03 请示（request）专属规则（issue-003）。
 * 移植自 `gongwen-skill@2.15.0` rules/official/request.yaml（MIT, (c) 2026 Jose AI）。
 * CHK-R001/CHK-R003 移植；CHK-R002（一文一事）为语义判断，超出声明式断言能力，未移植（见 NOTICE）。
 */

import type { NormRule } from "../types.js";

/** 请示专属规则。 */
export const REQUEST_RULES: readonly NormRule[] = [
  // 来源：request.yaml CHK-R001（P0, ending.check, expected: 使用「妥否，请批示」等）
  // 上游 message 引用的两个结语原样移植；containsAny 为子串判定，结语带句号（「妥否，请批示。」）不影响命中。
  {
    id: "CHK-R001",
    severity: "P0",
    field: "ending",
    expected: { kind: "containsAny", values: ["妥否，请批示", "以上请示，请予批复"] },
    message: "请示应以「妥否，请批示」「以上请示，请予批复」等结语结尾",
  },

  // 来源：request.yaml CHK-R003（P1, header.recipient, expected: 主送一个上级机关）
  // 文本层投影：主送机关（称谓块）数量 ≤ 1；保留哪个属语义选择，不可自动修复。
  // 上游字段 header.recipient 对应本引擎的 salutation 块。
  {
    id: "CHK-R003",
    severity: "P1",
    field: "salutation",
    expected: { kind: "blockCountMax", max: 1 },
    message: "请示一般只写一个主送机关",
  },

  // CHK-R002（P1, content.single_topic, 一文一事）：未移植——「一事」的判定是语义层面，
  // 声明式断言无法可靠表达；交由模型与人工审查（未移植清单见 NOTICE 与 common.ts）。
];
