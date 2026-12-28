import { PRAXIS_FAVICON_DATA_URL } from '../assets/praxis-favicon.js';
import { EmptySlot, ShellAppearance, hiddenSettingsSectionMarker } from '../components/ShellAppearance.js';
import { installFreshSessionNavigation } from './fresh-session.js';
import { communityMarketView, type MarketHost } from '../components/CommunityMarket.js';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import * as workbench from 'workdsh-plugin-workbench';
import { BrandMark, BrandName, DiagnosticsMark, HeroBrandMark } from '../components/Brand.js';
import { DiagnosticsPanel, type Inventory } from '../components/DiagnosticsPanel.js';
import { NavigationLocation } from '../components/NavigationLocation.js';
import { installIdentityCard, installOrgAdmin } from './org-admin.js';
import { installDoorRecovery } from './door-recovery.js';
import { installSingleWorkspace } from './single-workspace.js';
import { installWorkbenchReadiness } from './workbench-readiness.js';
import { installConversationTabsToggle } from './conversation-tabs-toggle.js';
import { installSettingsMoreToggle } from './settings-more-toggle.js';
import { installSidebarNavWheelIsolation } from './sidebar-nav-wheel.js';
import { installDiagramFence } from '../components/DiagramFence.js';

declare module '@deepseek-ai/cordis' {
  interface Context { market: MarketHost; }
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
export const inject = ['slots', 'layout', 'remote', 'remote.pluginInventory', 'sessions'];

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
  // Isolate wheel scrolling over the upper sidebar nav area in both split and
  // non-split layouts so wheeling when nav is fully exposed never scrolls the
  // session list below.
  ctx.effect(installSidebarNavWheelIsolation, 'workdsh.sidebar-nav.wheel-isolation');
}
