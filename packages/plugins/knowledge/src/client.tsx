import type { Context } from '@deepseek-ai/cordis';
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-connection/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-chat/client';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client';
import { createKnowledgeClient } from './client/management.js';
import { KnowledgePanel } from './client/KnowledgePanel.js';
import { KnowledgeNavigationIcon } from './client/KnowledgeNavigationIcon.js';
import { KnowledgeSettingsSection } from './client/components/KnowledgeSettingsSection.js';
import type { KbSettingsFormValues } from './client/components/form-state.js';
import { withKbBase } from './client/url.js';
import { registerKnowledgeSlots, KB_SLOTS } from './client/slot.js';
import { registerKnowledgeComposer } from './client/composer.js';
import { KnowledgeAssistantActions, KnowledgeTurnSources } from './client/KnowledgeTurnSources.js';

/**
 * Knowledge Web Client. Registers the addressable `main` panel
 * `workdsh-knowledge` paired with its `sidebar.panellist` entry (same id) and
 * the `settings.section` entry. Every slot injection and the page data
 * lifetime are owned by `ctx.effect`, so unloading the plugin revokes all
 * three registrations and aborts in-flight requests — no orphan registration
 * or second state source.
 *
 * The settings section edits the Host plugin entry's live config through the
 * official `ctx.configForms` form (`workdsh-knowledge` namespace — the entry
 * id), handed to the section via the slot inject face; the section never
 * builds a second read/write path.
 */
export const name = 'workdsh-knowledge-client';
export const inject = ['slots', 'layout', 'configForms', 'connection', 'sessions', 'workspaces', 'conversation', 'inputTriggers'];

export function apply(ctx: Context): void {
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort(), 'workdsh.knowledge.client');
  const management = createKnowledgeClient(ctx, lifetime.signal);
  const form = ctx.configForms.get<KbSettingsFormValues>('workdsh-knowledge');

  // Base focus is addressable: write `?kb=<id>` then select the panel. The
  // panel may not be mounted yet on a cold load, so retry briefly instead of
  // failing (the OCR task-focus precedent). A newer focus cancels the previous
  // retry chain (epoch token) and every chain dies with the plugin lifetime —
  // no orphan timers outliving the panel.
  let focusEpoch = 0;
  const focusBase = (kbId: string): void => {
    const url = withKbBase(window.location.href, kbId);
    window.history.replaceState(window.history.state, '', url);
    const epoch = ++focusEpoch;
    const attempt = (remaining: number): void => {
      if (epoch !== focusEpoch || lifetime.signal.aborted) return;
      try { ctx.layout.selectPanel(KB_SLOTS.main.key as Parameters<typeof ctx.layout.selectPanel>[0]); }
      catch { if (remaining > 0) window.setTimeout(() => attempt(remaining - 1), 200); }
    };
    attempt(25);
  };

  registerKnowledgeSlots(ctx, {
    panel: KnowledgePanel,
    navigation: KnowledgeNavigationIcon,
    settings: KnowledgeSettingsSection,
    turnSources: KnowledgeTurnSources,
    mainInject: () => ({ management, focusBase, toggleNavigation: () => ctx.layout.toggleSidebar() }),
    settingsInject: () => ({ form, management }),
    // 来源框直连原件 + 读取 B5-003 落定编译映射（与正文 [1]..[m] 100% 同源）。
    turnSourcesInject: () => ({
      downloadDocument: management.downloadDocument,
      loadCompiledTurns: async (sessionId: string) => (await management.listTurnCitations(sessionId)).turns,
    }),
    // 底部原生操作行图标：只在当前轮次有知识库来源或无效句柄提示时渲染。
    assistantActions: KnowledgeAssistantActions,
    assistantActionsInject: () => ({
      Tooltip,
      loadCompiledTurns: async (sessionId: string) => (await management.listTurnCitations(sessionId)).turns,
    }),
  });

  registerKnowledgeComposer(ctx, { management, focusBase });
}
