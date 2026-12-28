import { PRAXIS_FAVICON_DATA_URL } from '../assets/praxis-favicon.js';
import { EmptySlot, ShellAppearance, hiddenSettingsSectionMarker } from '../components/ShellAppearance.js';
import { installFreshSessionNavigation } from './fresh-session.js';
import { communityMarketView, type MarketHost } from '../components/CommunityMarket.js';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import * as workbench from 'workdsh-plugin-workbench';
import { BrandMark, BrandName, DiagnosticsMark, HeroBrandMark } from '../components/Brand.js';
import { DiagnosticsPanel, type Inventory } from '../components/DiagnosticsPanel.js';
import { NavigationLocation } from '../components/NavigationLocation.js';
import { AgentBrowserPage, agentBrowserKind, readAgentBrowserFrame } from '../components/AgentBrowserPage.js';
import { installIdentityCard, installOrgAdmin } from './org-admin.js';
import { installDoorRecovery } from './door-recovery.js';
import { installSingleWorkspace } from './single-workspace.js';
import { installWorkbenchReadiness } from './workbench-readiness.js';
import { installConversationTabsToggle } from './conversation-tabs-toggle.js';
import { installSettingsMoreToggle } from './settings-more-toggle.js';
import { installDiagramFence } from '../components/DiagramFence.js';

declare module '@deepseek-ai/cordis' {
  interface Context { market: MarketHost; }
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap { 'workdsh-agent-browser': Record<string, never>; }
}


const PRODUCT_TITLE = '开物Praxis';
const OFFICIAL_PRODUCT_TITLE = 'DeepSeek Harness';

/** Rewrite official product title / favicon to 开物Praxis after each official write. */
function installBrowserChrome(): () => void {
  const head = document.head;
  const previousTitle = document.title;
  const previousIcons = [...head.querySelectorAll('link[rel~="icon"]')].map(node => {
    const clone = node.cloneNode(true) as HTMLLinkElement;
    node.remove();
    return clone;
  });
  const link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/png';
  link.href = PRAXIS_FAVICON_DATA_URL;
  head.append(link);

  let writing = false;
  const rewriteTitle = () => {
    if (writing) return;
    const current = document.title;
    if (!current.includes(OFFICIAL_PRODUCT_TITLE) && !current.includes('WorkDSH')) return;
    writing = true;
    document.title = current
      .replaceAll(OFFICIAL_PRODUCT_TITLE, PRODUCT_TITLE)
      .replaceAll('WorkDSH', PRODUCT_TITLE);
    writing = false;
  };
  rewriteTitle();
  const titleNode = document.querySelector('title');
  const observer = new MutationObserver(rewriteTitle);
  if (titleNode) observer.observe(titleNode, { childList: true, characterData: true, subtree: true });

  return () => {
    observer.disconnect();
    link.remove();
    for (const node of previousIcons) head.append(node);
    document.title = previousTitle;
  };
}

export const name = 'workdsh-client';
export const inject = ['slots', 'layout', 'remote', 'remote.pluginInventory', 'sessions', 'sidebarRight', 'sidebarRightTabs'];

const productViews: Readonly<Record<string, string>> = {
  experts: 'workdsh-experts', skills: 'workdsh-skills', assistant: 'workdsh-assistant', projects: 'workdsh-projects', 'project-detail': 'workdsh-project-detail',
  assets: 'workdsh-assets', automation: 'workdsh-automation', more: 'workdsh-more',
};

export function apply(ctx: Context): void {
  ctx.effect(installBrowserChrome);
  installFreshSessionNavigation(ctx);
  ctx.inject(['market'], scope => {
    if (scope.market.version !== 1) return;
    scope.market.setSettingsVisible(false);
    scope.effect(() => () => scope.market.setSettingsVisible(true), 'workdsh.community-market.settings-visibility');
    scope.slots.inject('plugins.item', () => scope.slots.register({
      name: 'plugins.item', id: 'workdsh-community-market', order: -100,
      label: '发现社区插件',
    }, communityMarketView(scope.market)));
  });
  let legacyBrowserEnabled = false;
  ctx.effect(() => {
    let disposed = false;
    let unregister: (() => void) | undefined;
    const registerLegacy = () => {
      if (disposed || unregister) return;
      legacyBrowserEnabled = true;
      unregister = ctx.sidebarRightTabs.register({
        id: agentBrowserKind, kind: agentBrowserKind, title: () => '智能体浏览器',
        guide: [{ id: 'agent-browser', order: 25, title: () => '智能体浏览器', description: () => '查看并操作当前会话的网页' }],
      });
    };
    // The optional provider owns a different Session page. Read the official
    // inventory rather than making a request to a route that may not exist.
    void ctx.remote.pluginInventory.list().then(response => {
      if (disposed || !response.ok) return;
      const provider = response.value.entries.find(row => row.moduleName === 'workdsh-provider-browser-session');
      if (!provider?.enabled) registerLegacy();
    }).catch(() => { /* Unknown inventory is not evidence that a provider is absent. */ });
    return () => { disposed = true; unregister?.(); };
  }, 'workdsh.agent-browser.tab');
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: agentBrowserKind }, AgentBrowserPage));
  ctx.effect(() => {
    const sessions = ctx.sessions as unknown as ISessions;
    const observed = new Map<string, number>();
    let pending = false;
    let disposed = false;
    const selectedSession = () => Object.values(sessions.list.getSnapshot().byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id;
    let selection = selectedSession(), selectionRevision = 0;
    const changed = () => { const next = selectedSession(); if (next !== selection) { selection = next; selectionRevision++; } };
    const unsubscribe = sessions.list.subscribe(changed);
    const poll = async () => {
      if (pending || disposed || !legacyBrowserEnabled) return;
      changed(); const current = selection, requestedSelection = selectionRevision;
      if (!current) return;
      const hadOwnTab = ctx.sidebarRight.openTabs.getSnapshot().some(tab => tab.sessionId === current && tab.kind === agentBrowserKind);
      pending = true;
      try {
        const { frame, activity } = await readAgentBrowserFrame(String(current));
        if (disposed || !legacyBrowserEnabled || !activity) return;
        changed(); if (selection !== current || selectionRevision !== requestedSelection) return;
        const ownTabs = ctx.sidebarRight.openTabs.getSnapshot().filter(tab => tab.sessionId === current && tab.kind === agentBrowserKind);
        if (!activity.active) {
          if (observed.get(String(current)) === activity.revision) return;
          observed.set(String(current), activity.revision);
          for (const tab of ownTabs) ctx.sidebarRight.closeIn(current, tab.tabId);
          return;
        }
        if (!frame || frame.sessionId !== current || frame.revision !== activity.revision) return;
        if (ownTabs.length) { observed.set(String(current), activity.revision); return; }
        if (hadOwnTab) { observed.set(String(current), activity.revision); return; }
        if (observed.get(String(current)) === activity.revision) return;
        ctx.sidebarRight.openTabIn(current, agentBrowserKind, { params: {} });
        if (ctx.sidebarRight.openTabs.getSnapshot().some(tab => tab.sessionId === current && tab.kind === agentBrowserKind))
          observed.set(String(current), activity.revision);
      } catch { /* The browser provider is optional; retry on the next poll. */ }
      finally { pending = false; }
    };
    const timer = window.setInterval(() => { void poll(); }, 900);
    return () => { disposed = true; unsubscribe(); window.clearInterval(timer); };
  }, 'workdsh.agent-browser.auto-open');
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'workdsh-shell-appearance' }, ShellAppearance));
  // Hide permission selectors while keeping the underlying permission/sandbox subsystem mounted (defaulting to full access).
  ctx.slots.inject('conversation.input.permission' as any, () => ctx.slots.register({ name: 'conversation.input.permission', priority: -100 } as any, EmptySlot));
  ctx.slots.inject('settings.general.item' as any, () => ctx.slots.register({ name: 'settings.general.item', id: 'permission', order: -20, priority: -100 } as any, EmptySlot));
  // Standard mode only: hide native mode header badge (summoned experts override at -10), Settings → 模式 nav item, and disabled "创建插件" creator shortcut.
  ctx.slots.inject('conversation.session.header.actions' as any, () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'agent-preset', order: -10, priority: -5 } as any, EmptySlot));
  ctx.slots.inject('settings.section.icon' as any, () => ctx.slots.register({ name: 'settings.section.icon', id: 'agent-presets', priority: -100 } as any, hiddenSettingsSectionMarker('agent-presets')));
  ctx.slots.inject('plugins.add.actions' as any, () => ctx.slots.register({ name: 'plugins.add.actions', id: 'create-plugin', priority: -100 } as any, EmptySlot));
  const diagnostics = new URL(window.location.href).searchParams.get('diagnostics') === '1';
  const viewToPanel = diagnostics ? { ...productViews, diagnostics: 'workdsh-probe' } : productViews;
  const panelToView = Object.fromEntries(Object.entries(viewToPanel).map(([view, panel]) => [panel, view]));
  const selectView = (view: string | null) => {
    const target = view === 'projects' && new URL(window.location.href).searchParams.has('project') ? 'project-detail' : view;
    const requested = target ? viewToPanel[target] : undefined;
    const selected = requested && ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === requested)
      ? requested as Parameters<typeof ctx.layout.selectPanel>[0] : null;
    ctx.layout.selectPanel(selected);
    return selected;
  };

  // Appearance follows the official ThemeRuntime and the user's Settings and
  // system preference; the workbench must not pin a theme or veto theme/change.
  ctx.plugin(workbench);
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({ name: 'sidebar.brand.name', priority: -10 }, BrandName));
  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark', priority: -10 }, BrandMark));
  // Official EmptyHero only exposes the mark seat; hide residual headline in ShellAppearance.
  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: -10 }, HeroBrandMark));
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'workdsh-location', inject: () => ({ panelToView, selectView }),
  }, NavigationLocation));

  ctx.slots.inject('main', () => {
    const dispose = diagnostics ? ctx.slots.register({
      name: 'main', key: 'workdsh-probe', inject: () => ({
        inspect: async (): Promise<Inventory> => {
          const response = await ctx.remote.pluginInventory.list();
          if (!response.ok) throw new Error(response.error.code);
          return { total: response.value.entries.length, modules: response.value.entries
            .filter(row => row.moduleName.startsWith('workdsh-'))
            .map(row => ({ module: row.moduleName, phase: row.fiberPhase })) };
        },
        returnToConversation: () => ctx.layout.selectPanel(null),
      }),
    }, DiagnosticsPanel) : () => {};
    return dispose;
  });
  if (diagnostics) ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'workdsh-probe', label: '开物Praxis 接入验证', order: 90,
  }, DiagnosticsMark));
  // The organization console as a native sidebar destination (administrators only).
  installOrgAdmin(ctx);
  // The member card in the sidebar footer, above 设置.
  installIdentityCard(ctx);
  // Web only: one workspace per member, so the workspace grouping is not shown.
  installSingleWorkspace();
  // Both shells: native Slot loading gate for sidebar & main hero, plus restart/reconnect banner.
  installWorkbenchReadiness(ctx);
  // Both shells: hide conversation secondary view tabs (轨迹/上下文/编队/记忆系统) by default with header toggle.
  installConversationTabsToggle(ctx);
  // Both shells: collapse third-party Settings nav sections behind a "··· 更多" toggle by default.
  installSettingsMoreToggle(ctx);
  // Web only: detect front-door restart/session expiry during disconnect and redirect or reconnect cleanly.
  installDoorRecovery(ctx);
  // Inline Mermaid diagram rendering for ```mermaid-ref and ```mermaid fences.
  installDiagramFence(ctx);
  // Keep wheel scrolling inside the top sidebar nav list when it has its own scrollbar,
  // preventing the outer sidebar scroll-handoff handler from hijacking and scrolling the main sidebar area.
  ctx.effect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return () => {};
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      const target = event.target instanceof Element ? event.target : null;
      const nav = target?.closest('[data-sidebar-scrollport] > nav') as HTMLElement | null;
      if (!nav || nav.scrollHeight <= nav.clientHeight + 1) return;
      event.stopPropagation();
    };
    document.addEventListener('wheel', onWheel, { capture: true, passive: true });
    return () => document.removeEventListener?.('wheel', onWheel, { capture: true });
  }, 'workdsh.sidebar-nav.wheel-isolation');
}
