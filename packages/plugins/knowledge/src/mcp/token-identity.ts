import type { ActorContext, IdentityService } from 'workdsh-contracts';

/**
 * 外部 MCP 端点的令牌鉴权结构面。
 *
 * 历史上这两个接口由 `praxis_web` 私有的
 * `workdsh-provider-identity-service` 提供；本仓库不发布该 provider（组合里没有
 * `workdshIdentity`，知识库固定以 single-user 本地 actor 运行），因此这里只保留
 * **结构性类型声明**，让 governed 分支的代码仍然类型完整、仍能在未来接回真正的
 * 账号级令牌 provider 时编译通过，而不引入一个不可能被解析的包依赖。
 *
 * 运行时判据只有一个：`ctx.reflect.get('workdshIdentity', false)` 返回的对象上
 * 是否有 `authenticate` 方法；没有就 fail loud，绝不降级到 `resolve`/`profile`。
 */

/** 通过账号级令牌认证出来的调用方：actor + 不含令牌本身的审计引用。 */
export interface AuthenticatedMcpPrincipal {
  readonly actor: ActorContext;
  /** Non-sensitive record address/alias for audit `references` (never the token). */
  readonly tokenRef: { readonly key: string; readonly alias?: string };
}

/** 具备账号级令牌鉴权能力的身份 provider 结构面。 */
export interface TokenIdentityService extends IdentityService {
  /** `undefined` = unrecognized, revoked, or inactive token (maps to 403). */
  authenticate(token: string, signal?: AbortSignal): Promise<AuthenticatedMcpPrincipal | undefined>;
}
