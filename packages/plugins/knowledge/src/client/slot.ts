/**
 * Knowledge slot identity and wiring (KB-06; the OCR-05 precedent).
 *
 * The knowledge page is an addressable `main` panel; its `sidebar.panellist`
 * entry and `settings.section` entry must carry the *same* id, otherwise the
 * navigation entry opens nothing. These ids/orders live here — free of React —
 * as a single source of truth, and {@link registerKnowledgeSlots} performs the
 * registrations. The module deliberately imports nothing from React or the
 * official UI packages so the pairing and its `ctx.effect` ownership can be
 * asserted in Node.
 */
export const KB_SLOT_ID = 'workdsh-knowledge';
export const KB_NAV_ORDER = 36;
export const KB_SETTINGS_ORDER = 27;
export const KB_SETTINGS_LABEL = '知识库';

/**
 * 会话内「信息来源」框的 list-entry id（官方 `conversation.chat.turnTail`）。
 *
 * 落点是官方「一轮回答结束之后、操作按钮行之前」的 list Slot；没有知识库
 * 来源时组件返回 null，因此未调用知识库的轮次不会出现任何痕迹。
 */
export const KB_SOURCES_TAIL_ID = 'workdsh-knowledge-sources';

/**
 * 流程图卡片的 list-entry id。
 *
 * 与来源框同一个官方 `conversation.chat.turnTail` 槽位，靠不同 id 并存——顺序由
 * 注册顺序决定：先来源、后流程图。没有 mermaid 代码块时组件返回 null。
 */
export const KB_MERMAID_TAIL_ID = 'workdsh-knowledge-mermaid';

/**
 * 回答底部操作行里的知识库图标（官方 `conversation.chat.assistant-actions`）。
 *
 * 与原生操作按钮同排渲染「复制正文 + 来源」与「导出 Markdown」两个图标，
 * 仅在当前轮次存在知识库来源或孤儿编号提示时渲染，其余轮次返回 null。
 */
export const KB_ASSISTANT_ACTIONS_ID = 'workdsh-knowledge-actions';

/** The three knowledge slot contributions, minus their components/inject callbacks. */
export const KB_SLOTS = {
  main: { name: 'main', key: KB_SLOT_ID },
  navigation: { name: 'sidebar.panellist', id: KB_SLOT_ID, label: KB_SETTINGS_LABEL, order: KB_NAV_ORDER },
  settings: { name: 'settings.section', id: KB_SLOT_ID, order: KB_SETTINGS_ORDER, label: KB_SETTINGS_LABEL },
} as const;

/**
 * The slice of the client context {@link registerKnowledgeSlots} needs.
 * Structural so the module stays free of the official client packages.
 */
export interface KnowledgeSlotHost {
  effect(callback: () => () => void, name?: string): void;
  slots: {
    inject(key: string, callback: () => () => void): () => void;
    register(options: Record<string, unknown>, component: unknown): () => void;
  };
}

/** Components + the `main` panel's injected face, supplied by the client plugin. */
export interface KnowledgeSlotParts {
  panel: unknown;
  navigation: unknown;
  settings: unknown;
  mainInject: () => Record<string, unknown>;
  /** The settings section's inject face (the official config form and the management client). */
  settingsInject?: () => Record<string, unknown>;
  /** 回答末尾的「信息来源」框；缺省则不注册该 list entry。 */
  turnSources?: unknown;
  /** 来源框的 inject 面（M2：需要 management 才能下载原件）。 */
  turnSourcesInject?: () => Record<string, unknown>;
  /** 流程图卡片；缺省则不注册该 list entry。 */
  mermaidTail?: unknown;
  /** 回答底部操作行里的复制/导出图标；缺省则不注册该 list entry。 */
  assistantActions?: unknown;
  /** 回答底部操作行的 inject 面（如官方 Tooltip 组件）。 */
  assistantActionsInject?: () => Record<string, unknown>;
}

/**
 * Register the knowledge `main` panel, its paired `sidebar.panellist` entry,
 * the `settings.section` entry and the answer-tail source box. Each
 * registration is owned by `ctx.effect`, so unloading the plugin fully revokes
 * all of them.
 */
export function registerKnowledgeSlots(ctx: KnowledgeSlotHost, parts: KnowledgeSlotParts): void {
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register(
    { ...KB_SLOTS.main, inject: parts.mainInject },
    parts.panel,
  )));

  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    { ...KB_SLOTS.navigation },
    parts.navigation,
  )));

  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register(
    { ...KB_SLOTS.settings, ...(parts.settingsInject ? { inject: parts.settingsInject } : {}) },
    parts.settings,
  )));

  // 来源显示框：官方 list Slot，渲染在整轮回答之后、操作行之前。
  if (parts.turnSources !== undefined) {
    ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
      {
        name: 'conversation.chat.turnTail',
        id: KB_SOURCES_TAIL_ID,
        ...(parts.turnSourcesInject ? { inject: parts.turnSourcesInject } : {}),
      },
      parts.turnSources,
    )));
  }

  // 流程图卡片：同一个 turnTail 槽位的第二个 entry（没有 mermaid 块时渲染 null）。
  if (parts.mermaidTail !== undefined) {
    ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
      { name: 'conversation.chat.turnTail', id: KB_MERMAID_TAIL_ID },
      parts.mermaidTail,
    )));
  }

  if (parts.assistantActions !== undefined) {
    ctx.effect(() => ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register(
      {
        name: 'conversation.chat.assistant-actions',
        id: KB_ASSISTANT_ACTIONS_ID,
        order: -10,
        ...(parts.assistantActionsInject ? { inject: parts.assistantActionsInject } : {}),
      },
      parts.assistantActions,
    )));
  }
}
