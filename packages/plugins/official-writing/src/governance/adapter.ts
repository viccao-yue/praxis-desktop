/**
 * Governance adapter（治理栈可选化 / 单人模式降级，方案：
 * docs/design/governance-optional-official-writing.md §3、母方案 §4/§5）。
 *
 * 公文插件仅硬依赖 identity（无 access / audit），因此模式判定规则为：
 * `workdshIdentity` 在场 → governed；缺失 → single-user（母方案 §4.3 的
 * "三服务全查"规则针对使用全部三服务的插件，公文无授权/审计面，不适用）。
 *
 * 模式在装配期一次性探测（`ctx.reflect.get(name, false)`，G-PROBE 六用例
 * 实证：兄弟插件服务可见、缺失返回 undefined、装配期快照稳定——后装底座
 * 不切模式，仅提示重启）。业务代码统一只调用 adapter，不再直接触碰
 * `ctx.workdsh*`（cordis 规则：未声明 inject 的属性读取会抛错，因此 governed
 * 路径也在探测时一次性捕获服务引用，而非逐点属性读取）。
 *
 * 这不新建第二套身份体系：governed 路径仍全部走官方 identity 服务，single-user
 * 是显式降级分支（固定 actor `local-owner`/`local`，非匿名兜底）。用户
 * 2026-10-29 指令对"禁止本地 owner 回退"硬约束的有条件豁免仅限治理栈完全
 * 缺失时生效（母方案 §3）。adapter 载体沿用 knowledge 已定案的插件本地同构
 * 类型模式（不入 contracts）。
 */
import { randomUUID } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import type { ActorContext, IdentityService } from "workdsh-contracts";

export type GovernanceMode = "governed" | "single-user";

/** 单人模式固定 actor 语义（母方案 §5 表）。 */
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
