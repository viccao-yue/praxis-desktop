/**
 * Governance adapter（治理栈可选化 / 单人模式降级，design:
 * docs/design/governance-optional-single-user.md §5）。
 *
 * 模式在插件装配期一次性探测（`ctx.reflect.get(name, false)`，G-PROBE 六用例
 * 实证：兄弟插件服务可见、缺失返回 undefined、装配期快照稳定——后装底座不切
 * 模式，仅可经实时 reflect 感知并提示重启）。业务代码统一只调用 adapter，不再
 * 直接触碰 `ctx.workdsh*`（cordis 规则：未声明 inject 的属性读取会抛
 * "cannot get property without inject"，因此 governed 路径也在探测时一次性
 * 捕获服务引用，而非逐点属性读取）。
 *
 * 这不新建第二套身份体系：governed 路径仍全部走官方三服务，single-user 是
 * 显式降级分支（固定 actor `local-owner`/`local` + allow-all + 审计空实现，
 * 关键操作走本地日志），非匿名兜底。用户 2026-10-29 指令对"禁止本地 owner
 * 回退"硬约束的有条件豁免仅限治理栈完全缺失时生效（母方案 §3）。
 */
import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type {
  AccessAction,
  AccessGrant,
  AccessService,
  ActorContext,
  AuditEvent,
  AuditOutcome,
  AuthorizationDecision,
  IdentityService,
  Membership,
  ResourceOwner,
  ResourceRef,
} from 'workdsh-contracts';

export type GovernanceMode = 'governed' | 'single-user';

/** 探测的三个治理服务名（母方案 §4.2 选定机制）。 */
export const GOVERNANCE_SERVICE_NAMES = ['workdshIdentity', 'workdshAccess', 'workdshAudit'] as const;

/** 单人模式固定 actor 语义（母方案 §5 表）。 */
export const SINGLE_USER_PRINCIPAL_ID = 'local-owner';
export const SINGLE_USER_ORGANIZATION_ID = 'local';

type AccessDecision = AuthorizationDecision;

/**
 * 授权面板 / grant 流所需的**可选**能力面。
 *
 * 本仓库的 `workdsh-contracts` 只声明 `AccessService.authorize`：资源级 grant
 * （`read ⊂ edit ⊂ manage` 的对象级授权）按 ROADMAP 排在 M3，业态也尚未进入本
 * 组合——这里没有任何 `workdshAccess` 服务被挂载。为了不把已交付的面板、端点与
 * 审计文案整段删掉（它们全部以「能力缺失即返回结构化诊断」为前提编写），这里用
 * 结构扩展声明那四个方法为**可选**：运行时缺什么就报什么，绝不假装在场。
 */
export type GrantAccessMethods = AccessService & Partial<{
  listGrants(
    actor: ActorContext,
    owner: ResourceOwner,
    request: { readonly resource: ResourceRef; readonly signal?: AbortSignal },
  ): Promise<readonly AccessGrant[]>;
  putGrant(
    actor: ActorContext,
    owner: ResourceOwner,
    grant: AccessGrant,
    options?: { readonly expectedRevision?: string; readonly signal?: AbortSignal },
  ): Promise<AccessGrant>;
  revokeGrant(
    actor: ActorContext,
    owner: ResourceOwner,
    grantId: string,
    options?: { readonly expectedRevision?: string; readonly signal?: AbortSignal },
  ): Promise<boolean>;
  visibleResources(
    actor: ActorContext,
    query: { readonly resourceKind: string; readonly action: AccessAction },
    signal?: AbortSignal,
  ): Promise<{ readonly items: readonly { readonly resource: ResourceRef }[] }>;
}>;

/**
 * 身份提供方的成员目录能力（授权面板选人）。同样是可选能力：本仓库的
 * `workdsh-provider-identity-local` 只有单人 profile，没有成员目录。
 */
export interface AccountDirectory {
  listMembers(actor: ActorContext): Promise<readonly Membership[]>;
}

/** 授权面板 / grant 流所需的可选能力面（single-user 恒为 undefined）。 */
export interface GrantCapabilities {
  readonly access: GrantAccessMethods;
  readonly directory?: AccountDirectory;
}

export interface GovernanceAdapter {
  readonly mode: GovernanceMode;
  /** 工具 / MCP actor：governed 走 identity.resolve，single-user 固定 actor。 */
  resolveActor(evidence?: { sessionId?: string }, signal?: AbortSignal): Promise<ActorContext>;
  /** 页面 Remote actor：governed 走 identity.profile()，single-user 固定 actor。 */
  pageActor(): ActorContext;
  /** 会话归属（context-injection）；single-user 返回固定锚点归属（直通语义）。 */
  sessionOwner(sessionId: string): { ownerPrincipalId: string; organizationId: string } | undefined;
  /** per-action 授权；single-user 全 allow。 */
  authorize(actor: ActorContext, action: AccessAction, resource: ResourceRef, owner: ResourceOwner): Promise<AccessDecision>;
  /** 审计落库；single-user 跳过写入，关键操作走本地日志（不含正文）。 */
  auditAppend(event: AuditEvent): Promise<void>;
  /** 组织角色（§ADR-0035 §5 门）；single-user 恒为 active owner。 */
  membership(organizationId: string, principalId: string): Membership | undefined;
  /** grant 能力面；single-user 返回 undefined（面板/落 grant 跳过）。 */
  grants(): GrantCapabilities | undefined;
  /** 对外 MCP 服务主体鉴权（governed 专用）；single-user 由端点固定 Token 分支接管。 */
  mcpAuthenticate(token: string): Promise<{ actor: ActorContext; tokenRef: { alias?: string; key: string } } | undefined>;
  /** MCP 鉴权审计（governed 落 audit；single-user 本地日志）。 */
  auditMcpAuth(principalId: string, organizationId: string, requestId: string, outcome: Extract<AuditOutcome, 'succeeded' | 'denied'>, references?: Record<string, string>): Promise<void>;
}

export interface GovernanceDetection {
  readonly adapter: GovernanceAdapter;
  readonly missing: string[];
}

/**
 * 装配期一次性探测（母方案 §4.2/§4.3）：三服务全部在场判 governed，否则
 * single-user 并返回缺失项清单（调用方负责输出 warning 指明缺失项）。
 */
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

/** governed 模式：包装三服务，行为 = 原有代码原样搬迁。 */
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
      // Deterministic page-session id, org+principal scoped (remote/index.ts
      // actor() 契约原样搬迁)：qa 的 get-or-create 依赖 org+principal 唯一性。
      sessionId: `page:${profile.organization.id}:${profile.principalId}`,
    };
  }

  sessionOwner(sessionId: string): { ownerPrincipalId: string; organizationId: string } | undefined {
    const runtime = this.access as AccessService & { sessionOwner?(sessionId: string): { ownerPrincipalId: string; organizationId: string } | undefined };
    return typeof runtime.sessionOwner === 'function' ? runtime.sessionOwner(sessionId) : undefined;
  }

  /**
   * 共享知识库的授权策略（M2 定案，见 `docs/adr/batch2/B2-001`）：
   * **同一实例内的成员对全部知识库一律放行，跨组织一律拒绝**。
   *
   * 为什么不再逐动作问 `workdshAccess.authorize`：本产品是「一个实例 = 一个组织，
   * 全员共库」，知识库不是按人的私有资源。逐动作 grant 判定会把它变回「A 建的库
   * B 看不见」，正是这一期要消除的行为。资源级 grant（read ⊂ edit ⊂ manage）排在
   * M3，接口位保留。
   *
   * 组织边界仍然强制：`organizationId` 不同即 deny，不接受任何跨组织读。
   */
  async authorize(actor: ActorContext, action: AccessAction, resource: ResourceRef, owner: ResourceOwner): Promise<AccessDecision> {
    const sameOrganization = actor.organizationId === owner.organizationId;
    return {
      effect: sameOrganization ? 'allow' : 'deny',
      code: sameOrganization ? 'knowledge/shared-instance' : 'knowledge/cross-organization',
      // 不带 grant 列表：判定不看任何 grant 记录，如实报告为空。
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

  /**
   * 授权面板在当前产品形态下没有可管理的东西：全员本就平等读写，没有 grant 可发。
   * 返回 `undefined` 让面板显示「共享实例，无需授权」的诊断，而不是假装能管理。
   */
  grants(): undefined {
    return undefined;
  }

  async mcpAuthenticate(token: string): Promise<{ actor: ActorContext; tokenRef: { alias?: string; key: string } } | undefined> {
    const provider = this.identity as unknown as { authenticate?(token: string): Promise<{ actor: ActorContext; tokenRef: { alias?: string; key: string } } | undefined> };
    if (typeof provider.authenticate !== 'function') {
      // 原 mcp/index.ts 同款 fail-loud：缺服务主体鉴权能力时注册期报错，不静默降级。
      throw new Error('knowledge/mcp-identity-unsupported: 当前 workdshIdentity 提供方不支持服务主体鉴权（需要 ADR-0034 的 identity-service provider）');
    }
    return provider.authenticate(token);
  }

  async auditMcpAuth(principalId: string, organizationId: string, requestId: string, outcome: Extract<AuditOutcome, 'succeeded' | 'denied'>, references?: Record<string, string>): Promise<void> {
    await this.audit.append({
      id: randomUUID(),
      occurredAt: new Date().toISOString(),
      requestId,
      principalId,
      organizationId,
      action: 'knowledge.mcp.auth',
      outcome,
      code: outcome === 'succeeded' ? 'KNOWLEDGE_MCP_AUTH' : 'KNOWLEDGE_MCP_AUTH_DENIED',
      ...(references === undefined ? {} : { references }),
    });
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
    // 与 governed 页面 actor 同形：确定性 page 会话 id（org+principal 作用域），
    // ask 的 qa 状态②依赖该派生（见 remote/index.ts actor() 注释）。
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
    // 单主体即 owner：全部 allow，不查 grant（母方案 §5 表）。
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

  grants(): undefined {
    return undefined;
  }

  async mcpAuthenticate(): Promise<undefined> {
    return undefined; // single-user 的 MCP 鉴权由端点固定 Token 分支接管（母方案 §6）。
  }

  async auditMcpAuth(principalId: string, _organizationId: string, _requestId: string, outcome: Extract<AuditOutcome, 'succeeded' | 'denied'>): Promise<void> {
    this.log(`knowledge/mcp auth(single-user): ${outcome} principal=${principalId}`);
  }
}
