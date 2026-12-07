import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-storage-domain';
import type {} from '@deepseek-ai/dsh-tools';
import { KnowledgeManager, type KnowledgeManagerOptions } from './services/knowledge-manager.js';
import { registerKbTools } from './tools/kb-tools.js';
import { registerKnowledgeConnection } from './remote/index.js';
import { registerKnowledgeMcpEndpoint } from './mcp/index.js';
import { registerKnowledgeContextInjection } from './runtime/context-injection.js';
import { installRetrievalSettings, type Config } from './settings/index.js';

export * from './domain/values.js';
export * from './governance/adapter.js';
// 服务端入口打包为单文件（build-knowledge.mjs esbuild）后，dist/index.js 与
// dist/services/*.js 是两份类图——测试与工具必须统一从本入口导入，否则
// KbError 等 instanceof 判定跨类图失效。
export * from './services/chunker.js';
export * from './services/chunking.js';
export * from './services/validator.js';
export * from './services/rule.js';
export * from './services/engines/bm25.js';
export { planRetry } from './services/retry.js';
export * from './storage/domain.js';
export * from './storage/index.js';
export * from './storage/shared-store.js';
export * from './services/knowledge-manager.js';
export * from './tools/kb-tools.js';
export * from './tools/citation-registry.js';
export * from './remote/index.js';
export * from './mcp/index.js';
export * from './runtime/context-injection.js';
export * from './settings/index.js';

export const name = 'workdsh-plugin-knowledge';

/**
 * Plugin composition contract (plan §5). The nine declared services are the
 * plugin's governance and capability surface; each becomes load-bearing as
 * its delivering task lands:
 *
 *   - `storageDomain`            → two storage domains, opened inside the
 *                                  manager's `[Service.init]` (KB-02).
 *   - `workdshIdentity`          → Host-resolved ActorContext for every page /
 *                                  tool / MCP path (KB-03+). Never a
 *                                  client-supplied identity.
 *   - `workdshAccess`            → per-action `authorize` against the resource
 *                                  owner; `updateRule`/`archiveBase` require
 *                                  `manage` (KB-03+).
 *   - `workdshAudit`             → one audit row per service operation
 *                                  (`knowledge.*` actions, KB-03+).
 *   - `workdshLibrary`           → OPTIONAL（library-optional，alpha.15+）：
 *                                  不列入顶层 inject——缺席会让整个 fiber
 *                                  永远 PENDING（页面/工具/MCP 全不激活）。
 *                                  与治理栈同模式，KnowledgeManager 在装配期
 *                                  经 `ctx.reflect.get('workdshLibrary', false)`
 *                                  一次性探测并缓存 `libraryAvailable`；缺席时
 *                                  standalone 直传，attach/资料库浏览抛
 *                                  `KB_LIBRARY_REQUIRED`。
 *   - `workdshOcr`               → OPTIONAL（2026-11-09 用户指令）：不列入顶层
 *                                  inject。纯图片 PDF 解析产物为空且 OCR 在场
 *                                  时自动 OCR 后分块；探测同 library 双保险
 *                                  （reflect + 惰性 bridge），缺席保持既有
 *                                  KB_PARSE_FAILED 文案。
 *   - `tools`                    → `kb_*` model tools (KB-06 tools scope); the
 *                                  actor is bound centrally by the access
 *                                  plugin's `ToolAccessBridge` on
 *                                  `tools/pre-execute` — this plugin only
 *                                  declares the inject.
 *   - `connection` / `credentials`
 *                                → page Remote (KB-06 remote scope) and the
 *                                  embedding/rerank credential bridge.
 *   - `webServer`                → the external `/knowledge/mcp` endpoint with
 *                                  its own Bearer authentication, no anonymous
 *                                  fallback (KB-07).
 *
 * `settings` is deliberately NOT declared: the KB-06 live retrieval settings
 * travel through the second `apply(ctx, config)` parameter (`Volatile<T>`
 * references re-read on every retrieval/index use), which resolves no service.
 * The `settings` service is the form-projection / persistence side and is
 * consumed on the client by `dsh-client-ui-settings` — declaring it here would
 * only hold this fiber PENDING on profiles that do not mount it, diverging
 * from the OCR plugin, which reads its volatile config the same way.
 */
export const inject = [
  'tools',
  'connection',
  'credentials',
  'webServer',
  'systemPrompt',
] as const;

/**
 * 治理栈可选化（governance-optional-single-user.md）：`workdshIdentity` /
 * `workdshAccess` / `workdshAudit` 不再列入顶层 inject——三服务全部在场时为
 * governed 模式（行为不变），否则插件以 single-user 模式完整激活（固定本地
 * actor + allow-all + 审计本地日志），模式由 KnowledgeManager 在装配期经
 * `ctx.reflect.get(name, false)` 一次性探测并输出启动日志。装了底座时行为与
 * 既往版本完全一致。
 */

/**
 * KB-03 wires the service owner: `apply()` assembles the `KnowledgeManager`
 * plugin — the two storage domains are opened inside its `[Service.init]`
 * (the domain handles are owned by the service, not by the composition
 * function) and closed through its `ctx.effect` handlers — then attaches the
 * KB-06 integration scopes below. KB-07 consumes the same manager for the
 * external MCP endpoint.
 *
 * The second parameter is the KB-06 live settings object: for each declared
 * volatile field of the exported `Config` schema the loader hands a
 * `Volatile<T>` reference, captured only by the retrieval-settings scope and
 * re-read per operation — never snapshotted at boot.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // 共享存储根由插件配置决定（Web 门层指到 `<instance>/shared/knowledge`，
  // Desktop 留空即 `DSH_HOME/knowledge`）。索引状态因此跨进程共享，见
  // `src/storage/shared-store.ts` 顶部的三条语义。
  await ctx.plugin(KnowledgeManager, { storageRoot: config.storageRoot } as KnowledgeManagerOptions);
  // KB-06 retrieval settings scope: attaches the official per-request
  // credential resolver to the manager and installs the LIVE retrieval-config
  // accessor (embedding/rerank endpoints + refs), re-read from the volatile
  // references on every retrieval/index use. A settings save therefore takes
  // effect without a restart — the loader commits values into the running
  // references in place, so no `loader/volatile-update` delivery is needed
  // (that event reaches the owning fiber only, not this child scope).
  await ctx.plugin({
    name: 'workdsh-knowledge-retrieval',
    inject: ['credentials', 'workdshKnowledge'],
    apply(retrieval: Context) {
      installRetrievalSettings(retrieval, retrieval.workdshKnowledge as KnowledgeManager, config);
    },
  });
  // OCR 兜底桥（2026-11-09 用户指令：纯图片 PDF 自动 OCR 后分块）。兄弟插件
  // 服务经官方 inject 跨 scope 解析比 reflect 探测更可靠（OCR 插件治理桥同款
  // 教训），因此这里以非等待 scope 声明 `inject: ['workdshOcr']`：OCR 在场时
  // attach 到 manager（幂等），缺席时该 scope 永远 pending 且不阻塞主 fiber
  // —— manager 自身已在 [Service.init] 用 reflect 探测过一次，双保险。
  void ctx.plugin({
    name: 'workdsh-knowledge-ocr-bridge',
    inject: ['workdshOcr', 'workdshKnowledge'],
    apply(bridge: Context) {
      // console 诊断（2026-11-09）：ctx.logger 不落 journal，OCR 治理桥同款
      // console.log 是唯一可观测通道；用于确认桥是否生效。
      console.log('[workdsh:knowledge-ocr-bridge] apply: workdshOcr resolved via inject');
      (bridge.workdshKnowledge as KnowledgeManager).attachOcr(bridge.workdshOcr);
    },
  });
  // 治理惰性桥（2026-11-23 竞态修复，OCR 桥同款双通道之二）：团队版首启治理
  // 服务（尤其 workdshAccess 的存储域建表）可能晚于 [Service.init] 的 reflect
  // 一次性探测，误判 single-user。此 scope 以非等待 inject 声明三治理服务：
  // 晚到即 apply 补位切 governed（幂等只升不降）；单人版无治理栈时该 scope
  // 永远 pending 且不阻塞主 fiber——与 OCR 桥同一安全模式。
  void ctx.plugin({
    name: 'workdsh-knowledge-governance-bridge',
    inject: ['workdshIdentity', 'workdshAccess', 'workdshAudit', 'workdshKnowledge'],
    apply(bridge: Context) {
      console.log('[workdsh:knowledge-governance-bridge] apply: governance stack resolved via inject');
      (bridge.workdshKnowledge as KnowledgeManager).attachGovernance(
        bridge.workdshIdentity,
        bridge.workdshAccess,
        bridge.workdshAudit,
      );
    },
  });
  // KB-06 model tools. An integration scope waits for the official `tools`
  // registry and the SAME KnowledgeService, then registers the six `kb_*`
  // tools through `ctx.effect(...)`, which owns each disposal. Registering via
  // `defineTool` feeds the official prompt assembly automatically; no
  // `systemPrompt` section is injected here (issue-007 AC1).
  await ctx.plugin({
    name: 'workdsh-knowledge-tools',
    // actor 派生经 manager 的 governance adapter（single-user 固定 actor）。
    inject: ['tools', 'workdshKnowledge'],
    apply(tools: Context) {
      registerKbTools(tools);
    },
  });
  // KB-06 Host Remote surface. An integration scope waits for the SAME
  // KnowledgeService, then registers the page's management bridge
  // (`/api/workdsh-knowledge`) on the official `connection.fetch` exact-path
  // registry — the client half in `src/client/management.ts` pairs with it by
  // namespace. The carrier applies trust fencing and browser authentication
  // before the handler; the actor is the human operator profile. `ctx.effect`
  // owns the route disposer, so unloading takes the namespace offline.
  await ctx.plugin({
    name: 'workdsh-knowledge-remote',
    // `connection` is a required service here: `registerKnowledgeConnection`
    // reads `ctx.connection` directly, and Cordis resolves services
    // ancestor-only, so an undeclared sibling read would fail the fiber at
    // load time. The same rule pulls in `credentials`: the settings-page
    // credential bridge endpoints write and describe the API Keys through the
    // official `ctx.credentials` domain. 授权面板（grants.*）经 manager 的
    // governance adapter 能力探测：governed 模式走官方 grant 契约方法，
    // single-user 模式返回结构化诊断（面板隐藏并显示单人模式徽标）。
    inject: ['connection', 'workdshKnowledge', 'credentials'],
    apply(remote: Context) {
      registerKnowledgeConnection(remote);
    },
  });
  // KB-07 external MCP endpoint. An integration scope waits for the official
  // Host webServer plus the SAME KnowledgeService, then mounts `/knowledge/mcp`
  // (stateful Streamable HTTP, per-session serialization, bounded sessions).
  // Authentication is self-contained: `Authorization: Bearer` resolved by the
  // ADR-0034 identity provider to a service principal — no anonymous fallback,
  // no local-owner fallback; 401/403 with KB_UNAUTHORIZED otherwise. The
  // route, transports and the per-request auth audit are all owned by
  // `ctx.effect`, so unloading the scope takes the endpoint offline.
  await ctx.plugin({
    name: 'workdsh-knowledge-mcp',
    // 鉴权双模式（governance-optional §6）：governed 走 identity-service Bearer
    // Token；single-user 用固定 Token（credentials 通道持久化 + 恒定时间比较 +
    // IP 失败退避）。`credentials` 由官方底座提供，两种模式都在场。
    inject: ['webServer', 'workdshKnowledge', 'credentials'],
    apply(mcp: Context) {
      registerKnowledgeMcpEndpoint(mcp);
    },
  });
  // Composer knowledge-base selection (user slice, D16/P1-12). The selected
  // `kbId` set lives in the knowledge domain (`selections` table); this scope
  // only projects it onto the official `system-prompt/assemble` pipeline so
  // the model knows which libraries the user ticked. The library text itself
  // is never inlined — retrieval stays in `kb_search`/`kb_ask`.
  await ctx.plugin({
    name: 'workdsh-knowledge-context',
    // actor 派生（sessionOwner / resolve）经 manager 的 governance adapter。
    inject: ['systemPrompt', 'workdshKnowledge'],
    apply(context: Context) {
      registerKnowledgeContextInjection(context);
    },
  });
}
