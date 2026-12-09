/**
 * 治理适配层：业务代码只调本 adapter，不直接碰 `ctx.workdsh*`。
 *
 * 公文只依赖 identity（无授权/审计面）：`workdshIdentity` 在场 → governed；缺席 →
 * single-user（固定 actor `local-owner`/`local`）。身份服务晚到时由 index.ts 的治理桥补位。
 */
import { randomUUID } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import type { ActorContext, IdentityService } from "workdsh-contracts";

export type GovernanceMode = "governed" | "single-user";

/** 单人模式固定 actor 语义。 */
export const SINGLE_USER_PRINCIPAL_ID = "local-owner";
export const SINGLE_USER_ORGANIZATION_ID = "local";

export interface OwGovernanceAdapter {
  readonly mode: GovernanceMode;
  /** 工具 actor：governed 走 identity.resolve（含 ow/session-required 语义），single-user 固定 actor。 */
  resolveActor(evidence?: { sessionId?: string }, signal?: AbortSignal): Promise<ActorContext>;
  /** 页面桥 actor：governed 走 identity.profile()，single-user 固定 actor（requestId 保持 ow-ui-* 前缀）。 */
  pageActor(): ActorContext;
}

export interface GovernanceDetection {
  readonly adapter: OwGovernanceAdapter | undefined;
  readonly missing: string[];
}

/**
 * 装配期一次性探测（母方案 §4.2 选定机制）：identity 在场判 governed，否则
 * single-user 并返回缺失项清单（调用方负责输出 warning 指明缺失项）。
 */
export function detectGovernance(ctx: Context): GovernanceDetection {
  const identity = ctx.reflect.get("workdshIdentity", false) as IdentityService | undefined;
  if (identity !== undefined) {
    return { adapter: new GovernedOwAdapter(identity), missing: [] };
  }
  return { adapter: undefined, missing: ["workdshIdentity"] };
}

/** governed 模式：包装 identity 服务，行为 = 原有代码原样搬迁。 */
export class GovernedOwAdapter implements OwGovernanceAdapter {
  readonly mode = "governed" as const;

  constructor(private readonly identity: IdentityService) {}

  async resolveActor(evidence?: { sessionId?: string }, signal?: AbortSignal): Promise<ActorContext> {
    return this.identity.resolve(evidence, signal);
  }

  pageActor(): ActorContext {
    const profile = this.identity.profile();
    // index.ts registerOfficialWritingConnection 的组装路径原样搬迁。
    return {
      principalId: profile.principalId,
      organizationId: profile.organization.id,
      requestId: `ow-ui-${randomUUID()}`,
      resolvedBy: profile.resolvedBy,
    };
  }
}

/**
 * 单人模式 adapter：固定锚点 actor（锚点由服务层从存量会话记录推导，
 * 母方案 §5 存量 owner 兼容）。无授权/审计面（本插件本就未依赖），无
 * `ow/identity-missing` 抛错路径。
 *
 * 宽限期升级（2026-11-23 改为 inject 桥，office reflect 轮询先例已退役）：
 * 团队版治理服务实测晚于本插件装配（office init 时 workdshAccess 仍未提供，公文
 * 同窗口探测 identity 同样迟到）——single-user 秒级启动，index.ts 的非阻塞子插件
 * `workdsh-official-writing-governance-bridge` 经官方 inject 解析 identity 后调
 * `upgradeTo` 原位升级 governed（只升不降，不打断已开始的运行）。升级后既有锚点
 * 属主的历史记录按归属隔离（member 只见自己的记录），不再共用一个 actor。
 */
export class SingleUserOwAdapter implements OwGovernanceAdapter {
  /** inject 桥解析到 identity 后原位切换 governed（attachGovernance 调用）；只升不降。 */
  private upgraded?: GovernedOwAdapter;

  constructor(
    private readonly anchor: { organizationId: string; principalId: string },
    private readonly log: (message: string) => void,
  ) {}

  get mode(): GovernanceMode {
    return this.upgraded ? "governed" : "single-user";
  }

  /** 只升不降：宽限期轮询到 identity 后调用。 */
  upgradeTo(governed: GovernedOwAdapter) {
    this.upgraded ??= governed;
  }

  private actor(sessionId?: string): ActorContext {
    return {
      principalId: this.anchor.principalId,
      organizationId: this.anchor.organizationId,
      requestId: `ow-su-${randomUUID()}`,
      resolvedBy: "single-user-fallback",
      ...(sessionId === undefined ? {} : { sessionId }),
    };
  }

  async resolveActor(evidence?: { sessionId?: string }): Promise<ActorContext> {
    if (this.upgraded) return this.upgraded.resolveActor(evidence);
    // 会话归属母方案约定直通：sessionId 仍由 exec.agent 派生（ow-tools 传入）。
    return this.actor(evidence?.sessionId);
  }

  pageActor(): ActorContext {
    return this.upgraded
      ? this.upgraded.pageActor()
      : { ...this.actor(), requestId: `ow-ui-${randomUUID()}` };
  }

  /** 锚点声明（启动日志用，不含正文）。 */
  describeAnchor(): string {
    this.log(`single-user anchor: org=${this.anchor.organizationId} principal=${this.anchor.principalId}`);
    return `${this.anchor.organizationId}/${this.anchor.principalId}`;
  }
}
