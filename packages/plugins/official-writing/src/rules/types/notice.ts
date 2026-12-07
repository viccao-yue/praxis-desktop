/**
 * OW-03 通知（notice）专属规则（issue-003）。
 * 移植自 `gongwen-skill@2.15.0` rules/official/notice.yaml（MIT, (c) 2026 Jose AI）：
 * 3 条 check_rules 全量移植，ID/严重级/提示文案保持一致；断言以本引擎的类型化期望表达。
 * 上游 FIX-N001（ref CHK-N001 → normalize_headings）为配置错误，不移植（见 NOTICE）。
 */

import type { NormRule } from "../types.js";

/** 通知专属规则。 */
export const NOTICE_RULES: readonly NormRule[] = [
  // 来源：notice.yaml CHK-N001（P2, ending.check, expected: 包含规范结语）
  {
    id: "CHK-N001",
    severity: "P2",
    field: "ending",
    expected: { kind: "containsAny", values: ["特此通知"] },
    message: "通知应以「特此通知」等规范结语结尾",
  },

  // 来源：notice.yaml CHK-N002（P1, title.pattern, expected: 包含「关于」和「通知」）
  {
    id: "CHK-N002",
    severity: "P1",
    field: "title",
    expected: { kind: "containsAll", values: ["关于", "通知"] },
    message: "通知标题应为「关于……的通知」格式",
  },

  // 来源：notice.yaml CHK-N003（P1, content.notice_items, expected: 通知事项明确）
  // 要素完整性为声明式启发检查（关键词组），语义充分性最终由模型与人工把关。
  {
    id: "CHK-N003",
    severity: "P1",
    field: "body",
    expected: {
      kind: "keywordGroups",
      minGroups: 3,
      groups: [
        ["事项", "现将", "决定", "安排", "通知如下"], // 事项
        ["时间", "兹定于", "自", "起", "召开", "举行", "开展", "举办"], // 时间
        ["地点", "在", "地址", "会场", "会议室"], // 地点
        ["要求", "请", "务必", "应当", "按照", "遵照"], // 要求
      ],
    },
    message: "通知应明确告知事项、时间、地点、要求等要素",
  },
];
