/**
 * OW-04 写作会话业务服务（issue-004，方案 §7 `createSession` 的纯函数形态）。
 * 工具入口（OW-10 起）与页面入口（Client Slot 组件）调用**同一**业务服务；
 * 本模块是文种/主题设置的唯一校验与构造点，不持有第二套执行状态。
 * 存储域持久化与 ActorContext 鉴权接线属 OW-05（届时在服务外层包装，不复制本模块规则）。
 */
import { randomUUID } from "node:crypto";
import { assertResourceOwner, GovernanceContractError, type ResourceOwner } from "workdsh-contracts";
import type { WritingSession } from "workdsh-contracts/official-writing";
import { resolveDocType, validateSubject } from "../domain/index.js";
import type { Gb9704Overrides } from "../layout/gb9704.js";
import { checkLayout, type LayoutCheck } from "../layout/index.js";

/** 会话领域错误：工具与页面统一按 `code` 分支处理，不解析文案。 */
export type WritingSessionErrorCode =
  | "ow/doc-type-unknown"
  | "ow/subject-empty"
  | "ow/subject-too-long"
  | "ow/owner-invalid";

export class WritingSessionError extends Error {
  constructor(readonly code: WritingSessionErrorCode, message: string) {
    super(message);
    this.name = "WritingSessionError";
  }
}

export interface CreateWritingSessionInput {
  /** 文种：登记键（notice/report/…）或中文别名（通知/报告/…）。 */
  readonly docType: string;
  /** 主题（事由）；trim 后非空且 ≤ 120 码点。 */
  readonly subject: string;
  /** 所有权（组织 + 主体 + scope）；经官方治理契约 `assertResourceOwner` 校验。 */
  readonly owner: ResourceOwner;
  /** 会话 ID；缺省生成 `ow-session-<uuid>`（测试可注入固定值）。 */
  readonly id?: string;
  /** 成文时间戳（ISO）；缺省取当前时间（测试可注入固定值）。 */
  readonly now?: string;
}

/**
 * 创建写作会话：解析并登记文种、校验主题、校验所有权，构造 `WritingSession`。
 * 未登记文种 → `ow/doc-type-unknown`；空主题 → `ow/subject-empty`；
 * 超长主题 → `ow/subject-too-long`；所有权不合法 → `ow/owner-invalid`。
 */
export function createWritingSession(input: CreateWritingSessionInput): WritingSession {
  const resolved = resolveDocType(input.docType);
  if (resolved.status === "unmapped") {
    throw new WritingSessionError("ow/doc-type-unknown", resolved.message);
  }
  const subject = validateSubject(input.subject);
  if (!subject.ok) throw new WritingSessionError(subject.code, subject.message);
  try {
    assertResourceOwner(input.owner);
  } catch (error) {
    const message = error instanceof GovernanceContractError ? `${error.code}: ${error.message}` : String(error);
    throw new WritingSessionError("ow/owner-invalid", `所有权记录不合法（${message}）。`);
  }
  const now = input.now ?? new Date().toISOString();
  return {
    id: input.id ?? `ow-session-${randomUUID()}`,
    docType: resolved.spec.key,
    subject: subject.subject,
    // 浅拷贝所有权：契约 readonly 仅编译期，防调用方后续原地修改污染已构造会话。
    owner: { ...input.owner },
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * 会话版式参数确认（issue-004「版式参数来源确认」）：薄包装 `src/layout/` 的
 * `checkLayout`——全插件字体、字号与页边距只来自 `src/layout/gb9704.ts`（可含
 * 机关覆盖项），本服务与其他模块不得重复定义任何版式常量。
 */
export function sessionLayoutCheck(overrides?: Gb9704Overrides): LayoutCheck {
  return checkLayout(overrides);
}
