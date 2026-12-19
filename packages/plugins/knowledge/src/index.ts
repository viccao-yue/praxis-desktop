import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-tools';
import { KnowledgeManager, type KnowledgeManagerOptions } from './services/knowledge-manager.js';
import { registerKbTools } from './tools/kb-tools.js';
import { registerKnowledgeConnection } from './remote/index.js';
import { registerKnowledgeContextInjection } from './runtime/context-injection.js';
import { installRetrievalSettings, type Config } from './settings/index.js';

export * from './domain/values.js';
export * from './governance/adapter.js';
// 服务端打成单文件：测试与工具一律从本入口导入，否则 `KbError` 等 instanceof 会跨类图失效。
export * from './services/chunker.js';
export * from './services/chunking.js';
export * from './services/validator.js';
export * from './services/rule.js';
export * from './services/engines/bm25.js';
export { planRetry } from './services/retry.js';
export * from './storage/domain.js';
export * from './storage/shared-store.js';
export * from './services/knowledge-manager.js';
export * from './tools/kb-tools.js';
export * from './tools/citation-registry.js';
export * from './remote/index.js';
export * from './runtime/context-injection.js';
export * from './settings/index.js';

export const name = 'workdsh-plugin-knowledge';

/**
 * 顶层只等官方底座服务。治理三服务与资料库都是可选依赖，由 `KnowledgeManager`
 * 探测；列进 inject 会让缺席它们的组合整条 fiber 挂起。
 */
export const inject = [
  'tools',
  'connection',
  'credentials',
  'systemPrompt',
] as const;

export async function apply(ctx: Context, config: Config): Promise<void> {
  // Web 门层通过 WORKDSH_KNOWLEDGE_STORAGE_ROOT 指到 `<instance>/shared/knowledge`（不经 door.patch.yml 覆写 config）；Desktop 留空即 `DSH_HOME/knowledge`。
  const configuredRoot = config.storageRoot?.trim() || process.env.WORKDSH_KNOWLEDGE_STORAGE_ROOT?.trim();
  await ctx.plugin(KnowledgeManager, { storageRoot: configuredRoot } as KnowledgeManagerOptions);
  // 检索设置：每次检索/索引现读 volatile 配置，保存设置无需重启。
  await ctx.plugin({
    name: 'workdsh-knowledge-retrieval',
    inject: ['credentials', 'workdshKnowledge'],
    apply(retrieval: Context) {
      installRetrievalSettings(retrieval, retrieval.workdshKnowledge as KnowledgeManager, config);
    },
  });
  // 治理桥：治理服务晚于本插件初始化时补位 governed。不等待——单人组合里它永远挂起。
  void ctx.plugin({
    name: 'workdsh-knowledge-governance-bridge',
    inject: ['workdshIdentity', 'workdshAccess', 'workdshAudit', 'workdshKnowledge'],
    apply(bridge: Context) {
      (bridge.workdshKnowledge as KnowledgeManager).attachGovernance(
        bridge.workdshIdentity,
        bridge.workdshAccess,
        bridge.workdshAudit,
      );
    },
  });
  // 资料库桥：资料库是可选依赖，晚于本插件初始化时在这里接上。不等待——没有资料库时它永远挂起。
  void ctx.plugin({
    name: 'workdsh-knowledge-library-bridge',
    inject: ['workdshLibrary', 'workdshKnowledge'],
    apply(bridge: Context) {
      (bridge.workdshKnowledge as KnowledgeManager).attachLibrary(bridge.workdshLibrary);
    },
  });
  // `kb_*` 模型工具；actor 由 access 插件的 ToolAccessBridge 在 tools/pre-execute 绑定。
  await ctx.plugin({
    name: 'workdsh-knowledge-tools',
    inject: ['tools', 'workdshKnowledge'],
    apply(tools: Context) {
      registerKbTools(tools);
    },
  });
  // 页面桥 `/api/workdsh-knowledge`（与 `src/client/management.ts` 配对）。
  await ctx.plugin({
    name: 'workdsh-knowledge-remote',
    inject: ['connection', 'workdshKnowledge', 'credentials'],
    apply(remote: Context) {
      registerKnowledgeConnection(remote);
    },
  });
  // 把会话勾选的知识库投影进系统提示词；正文从不内联，检索仍走 `kb_search`/`kb_ask`。
  await ctx.plugin({
    name: 'workdsh-knowledge-context',
    inject: ['systemPrompt', 'workdshKnowledge'],
    apply(context: Context) {
      registerKnowledgeContextInjection(context);
    },
  });
}
