import type {} from '@deepseek-ai/dsh-storage-domain';
import type { Context } from '@deepseek-ai/cordis';
import { knowledgeBasesDomainSpec, knowledgeDocsDomainSpec } from './domain.js';

/**
 * Storage facility access for the knowledge plugin.
 *
 * NOT the production path anymore (KB-03 P0): the `KnowledgeManager` service
 * opens both domains inside its `[Service.init]` and hands each close to its
 * own `ctx.effect(...)`. This helper stays for TESTS and independent boot
 * validation only — it opens the two domains declared in `./domain.js` with
 * the same effect ids, so unloading the fiber closes both domains in the
 * exact reverse wiring order and uninstalled profiles keep the user data on
 * disk (plan §6: "两 domain 的 close() 由插件 ctx.effect 拥有；卸载默认保留
 * 用户数据"). Calling it while the manager already opened the domains fails
 * loud with the facility's `already-open` DomainError.
 *
 * Governance seam (plan "多用户管理"): the records carry `owner` /
 * `organizationId` / `principalId`. The KV facility itself has no access
 * control, so EVERY reader must be a service-layer path that (a) received a
 * Host-resolved `ActorContext` — for model tools via the access plugin's
 * `ToolAccessBridge` binding on `tools/pre-execute`, never a client-supplied
 * identity — (b) filters by owner before returning anything, and (c) runs the
 * per-action check through `ctx.workdshAccess.authorize` and appends the
 * outcome through `ctx.workdshAudit` (actions and access mapping in
 * `../domain/values.ts`). Cross-organization references are rejected by
 * the service before any record leaves it.
 */
export async function openKnowledgeDomains(ctx: Context) {
  const bases = await ctx.storageDomain.open(knowledgeBasesDomainSpec);
  ctx.effect(
    () => () => { void bases.close(); },
    'workdshKnowledge.basesDomainClose',
  );
  const docs = await ctx.storageDomain.open(knowledgeDocsDomainSpec);
  ctx.effect(
    () => () => { void docs.close(); },
    'workdshKnowledge.docsDomainClose',
  );
  return { bases, docs } as const;
}
