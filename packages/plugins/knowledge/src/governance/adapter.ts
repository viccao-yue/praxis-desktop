/**
 * 治理适配层：业务代码只调本 adapter，不直接碰 `ctx.workdsh*`。
 *
 * - governed：身份 / 审计走官方三服务；授权按「同组织全员共库」放行。
 * - single-user：治理栈缺席时的显式降级——固定 actor `local-owner`/`local`、
 *   全部放行、审计只写本地日志。
 */
import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type {
  AccessAction,
  AccessService,
  ActorContext,
  AuditEvent,
  AuthorizationDecision,
  IdentityService,
  Membership,
  ResourceOwner,
  ResourceRef,
} from 'workdsh-contracts';

export type GovernanceMode = 'governed' | 'single-user';

/** 探测的三个治理服务名。 */
export const GOVERNANCE_SERVICE_NAMES = ['workdshIdentity', 'workdshAccess', 'workdshAudit'] as const;

/** 单人模式固定 actor。 */
export const SINGLE_USER_PRINCIPAL_ID = 'local-owner';
export const SINGLE_USER_ORGANIZATION_ID = 'local';

type AccessDecision = AuthorizationDecision;

export interface GovernanceAdapter {
  readonly mode: GovernanceMode;
  /** 工具 actor：governed 走 identity.resolve，single-user 固定 actor。 */
  resolveActor(evidence?: { sessionId?: string }, signal?: AbortSignal): Promise<ActorContext>;
  /** 页面 Remote actor：governed 走 identity.profile()，single-user 固定 actor。 */
  pageActor(): ActorContext;
  /** 会话归属（context-injection）；single-user 返回固定锚点归属（直通语义）。 */
  sessionOwner(sessionId: string): { ownerPrincipalId: string; organizationId: string } | undefined;
  /** per-action 授权；single-user 全 allow。 */
  authorize(actor: ActorContext, action: AccessAction, resource: ResourceRef, owner: ResourceOwner): Promise<AccessDecision>;
  /** 审计落库；single-user 跳过写入，关键操作走本地日志（不含正文）。 */
  auditAppend(event: AuditEvent): Promise<void>;
  /** 组织角色；single-user 恒为 active owner。 */
  membership(organizationId: string, principalId: string): Membership | undefined;
}

export interface GovernanceDetection {
  readonly adapter: GovernanceAdapter;
  readonly missing: string[];
}

/** 三服务全部在场判 governed，否则返回缺失项（调用方降级 single-user）。 */
export function detectGovernance(ctx: Context): GovernanceDetection {
  const identity = ctx.reflect.get('workdshIdentity', false) as IdentityService | undefined;
  const access = ctx.reflect.get('workdshAccess', false) as AccessService | undefined;
  const audit = ctx.reflect.get('workdshAudit', false) as AuditServiceLike | undefined;
  const missing = [
    ...(identity ? [] : ['workdshIdentity']),
    ...(access ? [] : ['workdshAccess']),
    ...(audit ? [] : ['workdshAudit']),
  ];
  if (missing.length === 0) {
    return { adapter: new GovernedAdapter(identity!, access!, audit!), missing };
  }
  return { adapter: undefined as unknown as GovernanceAdapter, missing };
}

interface AuditServiceLike {
  append(event: AuditEvent): Promise<void>;
}

/** governed 模式：包装官方三服务。 */
export class GovernedAdapter implements GovernanceAdapter {
  readonly mode = 'governed' as const;
  constructor(
    private readonly identity: IdentityService,
    private readonly access: AccessService,
    private readonly audit: AuditServiceLike,
  ) {}

  async resolveActor(evidence?: { sessionId?: string }, signal?: AbortSignal): Promise<ActorContext> {
    return this.identity.resolve(evidence, signal);
  }

  pageActor(): ActorContext {
    const profile = this.identity.profile();
    return {
      principalId: profile.principalId,
      organizationId: profile.organization.id,
      requestId: `kb-ui-${randomUUID()}`,
      resolvedBy: profile.resolvedBy,
      // 确定性页面会话 id：qa 的 get-or-create 依赖 org+principal 唯一性。
      sessionId: `page:${profile.organization.id}:${profile.principalId}`,
    };
  }

  sessionOwner(sessionId: string): { ownerPrincipalId: string; organizationId: string } | undefined {
    const runtime = this.access as AccessService & { sessionOwner?(sessionId: string): { ownerPrincipalId: string; organizationId: string } | undefined };
    return typeof runtime.sessionOwner === 'function' ? runtime.sessionOwner(sessionId) : undefined;
  }

  /** 同组织一律放行、跨组织一律拒绝；资源级 grant 留到 M3。 */
  async authorize(actor: ActorContext, action: AccessAction, resource: ResourceRef, owner: ResourceOwner): Promise<AccessDecision> {
    const sameOrganization = actor.organizationId === owner.organizationId;
    return {
      effect: sameOrganization ? 'allow' : 'deny',
      code: sameOrganization ? 'knowledge/shared-instance' : 'knowledge/cross-organization',
      authorizationRevision: String(resource.revision ?? 'shared-instance'),
      grantIds: [],
    } as AccessDecision;
  }

  async auditAppend(event: AuditEvent): Promise<void> {
    await this.audit.append(event);
  }

  membership(organizationId: string, principalId: string): Membership | undefined {
    return this.identity.membership(organizationId, principalId);
  }

}

/** 单人模式 adapter：固定锚点 actor + allow-all + 审计空实现（本地日志）。 */
export class SingleUserAdapter implements GovernanceAdapter {
  readonly mode = 'single-user' as const;
  constructor(
    private readonly anchor: { organizationId: string; principalId: string },
    private readonly log: (message: string) => void,
  ) {}

  private actor(sessionId?: string): ActorContext {
    return {
      principalId: this.anchor.principalId,
      organizationId: this.anchor.organizationId,
      requestId: `kb-su-${randomUUID()}`,
      resolvedBy: 'single-user-fallback',
      ...(sessionId === undefined ? {} : { sessionId }),
    };
  }

  async resolveActor(evidence?: { sessionId?: string }): Promise<ActorContext> {
    return this.actor(evidence?.sessionId);
  }

  pageActor(): ActorContext {
    return {
      ...this.actor(),
      requestId: `kb-ui-${randomUUID()}`,
      sessionId: `page:${this.anchor.organizationId}:${this.anchor.principalId}`,
    };
  }

  sessionOwner(sessionId: string): { ownerPrincipalId: string; organizationId: string } {
    return { ownerPrincipalId: this.anchor.principalId, organizationId: this.anchor.organizationId };
  }

  async authorize(): Promise<AccessDecision> {
    return { effect: 'allow', code: 'single-user/owner' } as AccessDecision;
  }

  async auditAppend(event: AuditEvent): Promise<void> {
    // 跳过落库；关键操作本地日志（操作类型 + 对象 id，不含正文）。
    this.log(`knowledge audit(single-user): ${event.action} ${event.outcome} ${event.code} target=${event.target?.id ?? '-'}`);
  }

  membership(): Membership | undefined {
    // 单人即组织 owner：组织库创建门与 owner 读旁路按 owner 放行。
    return {
      organizationId: this.anchor.organizationId,
      principalId: this.anchor.principalId,
      principalKind: 'human',
      role: 'owner',
      state: 'active',
      revision: 'single-user',
    } as Membership;
  }
}
