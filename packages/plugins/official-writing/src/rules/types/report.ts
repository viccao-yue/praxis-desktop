/**
 * OW-03 报告（report）专属规则（issue-003）。
 * 移植自 `gongwen-skill@2.15.0` rules/official/report.yaml（MIT, (c) 2026 Jose AI）：
 * 3 条 check_rules 全量移植（上游 fix_rules 为空），ID/严重级/提示文案保持一致。
 */

import type { NormRule } from "../types.js";

/** 报告专属规则。 */
export const REPORT_RULES: readonly NormRule[] = [
  // 来源：report.yaml CHK-RPT001（P2, ending.check, expected: 包含规范结语）
  {
    id: "CHK-RPT001",
    severity: "P2",
    field: "ending",
    expected: { kind: "containsAny", values: ["特此报告"] },
    message: "报告应以「特此报告」等规范结语结尾",
  },

  // 来源：report.yaml CHK-RPT002（P1, content.report_items, expected: 报告内容完整）
  // 要素完整性为声明式启发检查（关键词组），语义充分性最终由模型与人工把关。
  {
    id: "CHK-RPT002",
    severity: "P1",
    field: "body",
    expected: {
      kind: "keywordGroups",
      minGroups: 3,
      groups: [
        ["情况", "完成", "开展", "进展", "总结", "推进"], // 工作情况
        ["问题", "不足", "欠缺", "薄弱", "存在"], // 存在问题
        ["下一步", "下步", "打算", "计划", "拟", "将"], // 下步打算
      ],
    },
    message: "报告应包含工作情况、存在问题、下步打算",
  },

  // 来源：report.yaml CHK-RPT003（P2, title.pattern, expected: 包含「报告」字样）
  {
    id: "CHK-RPT003",
    severity: "P2",
    field: "title",
    expected: { kind: "containsAll", values: ["报告"] },
    message: "报告标题应包含「关于……的报告」格式",
  },
];
