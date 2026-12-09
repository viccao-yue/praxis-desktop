/**
 * OW-05 提纲领域对象（issue-005，方案 §7 `Outline`）。
 * 纯构造与校验，无 IO；存储层（src/storage/）与服务层共用，保证校验规则只有一份。
 * `revision` 与草稿同语义：单调递增、只追加不改写；OW-05 的每次 propose 存为新
 * 对象（新 id、revision 1），修订能力随 OW-06 接线。
 */
import { randomUUID } from "node:crypto";
import type { Outline, OutlineSection } from "workdsh-contracts/official-writing";
import { OfficialWritingError } from "./errors.js";

/** 提纲一节的可构造形态（与契约 `OutlineSection` 同形）。 */
export interface OutlineSectionInput {
  readonly title: string;
  readonly points: readonly string[];
}

/** 校验提纲节：至少一节；节标题 trim 后非空；要点必须是非空字符串数组。 */
export function validateOutlineSections(input: readonly OutlineSectionInput[]): readonly OutlineSection[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new OfficialWritingError("ow/outline-invalid", "提纲至少需要一节。");
  }
  return input.map((section, index) => {
    if (!section || typeof section !== "object" || Array.isArray(section)) {
      throw new OfficialWritingError("ow/outline-invalid", `第 ${index + 1} 节必须是对象。`);
    }
    const title = typeof section.title === "string" ? section.title.trim() : "";
    if (title === "") {
      throw new OfficialWritingError("ow/outline-invalid", `第 ${index + 1} 节标题不能为空。`);
    }
    if (!Array.isArray(section.points)) {
      throw new OfficialWritingError("ow/outline-invalid", `第 ${index + 1} 节要点必须是字符串数组。`);
    }
    const rawPoints: readonly unknown[] = section.points;
    const points = rawPoints.map((point, pointIndex) => {
      if (typeof point !== "string" || point.trim() === "") {
        throw new OfficialWritingError("ow/outline-invalid", `第 ${index + 1} 节第 ${pointIndex + 1} 个要点不能为空。`);
      }
      return point.trim();
    });
    return { title, points };
  });
}

export interface CreateOutlineInput {
  /** 所属会话 ID（外键式约束：存储层校验会话存在且同组织）。 */
  readonly sessionId: string;
  readonly sections: readonly OutlineSectionInput[];
  /** 提纲 ID；缺省生成 `ow-outline-<uuid>`（测试可注入固定值）。 */
  readonly id?: string;
  /** 修订号；缺省 1（OW-05 每次 propose 为新对象）。 */
  readonly revision?: number;
  /** 成文时间戳（ISO）；缺省取当前时间（测试可注入固定值）。 */
  readonly now?: string;
}

/** 构造提纲：校验节结构与修订号；非法输入以 `ow/outline-invalid` 明确拒绝。 */
export function createOutline(input: CreateOutlineInput): Outline {
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sessionId === "") {
    throw new OfficialWritingError("ow/outline-invalid", "提纲必须绑定会话（sessionId 不能为空）。");
  }
  const revision = input.revision ?? 1;
  if (!Number.isInteger(revision) || revision < 1) {
    throw new OfficialWritingError("ow/outline-invalid", `提纲修订号必须为正整数，收到 ${revision}。`);
  }
  return {
    id: input.id ?? `ow-outline-${randomUUID()}`,
    sessionId,
    revision,
    sections: validateOutlineSections(input.sections),
  };
}
