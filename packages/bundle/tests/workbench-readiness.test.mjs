import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  computeWorkbenchReadiness,
  ConnectionStatusBanner,
  ConversationLoadingFrame,
  installWorkbenchReadiness,
  SidebarSessionsLoading,
} from '../dist/client/harness/workbench-readiness.js';
import {
  clearHostRestartingNotice,
  evaluateDoorProbe,
  hostRestartNoticeSource,
  parseHostRestartMessage,
  setHostRestartingNotice,
} from '../dist/client/harness/door-recovery.js';

function createObservable(initial) {
  let value = initial;
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe: fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set: next => {
      value = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

test('computeWorkbenchReadiness decouples sidebar/main, avoids false-positive timeouts, and handles real errors', () => {
  // 1. Initial connection (connectionState === undefined) -> connecting
  const s1 = computeWorkbenchReadiness({
    connectionState: undefined,
    sessionsPhase: 'pending',
    workspacesPhase: 'pending',
    workspacesStreamState: 'loading',
    hasAnySession: false,
    hasMainSession: false,
    activePanelId: null,
    bootSettled: false,
    elapsedWaitSec: 0,
    stalled: false,
    hostRestarting: false,
  });
  assert.equal(s1.phase, 'connecting');
  assert.equal(s1.showSidebarLoading, true);
  assert.equal(s1.showConversationLoading, true);
  assert.equal(s1.showOverlayBanner, false);
  assert.equal(s1.showFallbackActions, false);

  // 2. Connected, waiting for sessions/workspaces -> loading-data
  const s2 = computeWorkbenchReadiness({
    connectionState: 'connected',
    sessionsPhase: 'pending',
    workspacesPhase: 'ready',
    workspacesStreamState: 'idle',
    hasAnySession: false,
    hasMainSession: false,
    activePanelId: null,
    bootSettled: false,
    elapsedWaitSec: 2,
    stalled: false,
    hostRestarting: false,
  });
  assert.equal(s2.phase, 'loading-data');
  assert.equal(s2.showSidebarLoading, true);
  assert.equal(s2.showConversationLoading, true);

  // 3a. Lists ready on brand-new account (0 sessions) -> sidebar stays skeleton to avoid "暂无会话" flash
  const s3New = computeWorkbenchReadiness({
    connectionState: 'connected',
    sessionsPhase: 'ready',
    workspacesPhase: 'ready',
    workspacesStreamState: 'idle',
    hasAnySession: false,
    hasMainSession: false,
    activePanelId: null,
    bootSettled: false,
    elapsedWaitSec: 3,
    stalled: false,
    hostRestarting: false,
  });
  assert.equal(s3New.phase, 'restoring-session');
  assert.equal(s3New.showSidebarLoading, true);
  assert.equal(s3New.showConversationLoading, true);

  // 3b. Lists ready on existing account (e.g. 172 history sessions) while cold session/create runs at 18s:
  //     sidebar is ALREADY released immediately, main stays calm loading (NOT error!) with elapsed seconds.
  const s3Slow = computeWorkbenchReadiness({
    connectionState: 'connected',
    sessionsPhase: 'ready',
    workspacesPhase: 'ready',
    workspacesStreamState: 'idle',
    hasAnySession: true,
    hasMainSession: false,
    activePanelId: null,
    bootSettled: false,
    elapsedWaitSec: 18,
    stalled: false,
    hostRestarting: false,
  });
  assert.equal(s3Slow.phase, 'restoring-session');
  assert.equal(s3Slow.showSidebarLoading, false, 'existing history sessions release sidebar immediately');
  assert.equal(s3Slow.showConversationLoading, true);
  assert.equal(s3Slow.showFallbackActions, false, '18s cold session/create must NOT show timeout error or retry buttons');
  assert.match(s3Slow.detail, /已等待 18 秒/);
  assert.match(s3Slow.detail, /无需刷新/);
  assert.match(s3Slow.detail, /左侧打开历史会话/);

  // 3c. Only after extreme 90s stall does fallback action row appear, still in honest loading state (no fake error)
  const s3Stalled = computeWorkbenchReadiness({
    connectionState: 'connected',
    sessionsPhase: 'ready',
    workspacesPhase: 'ready',
    workspacesStreamState: 'idle',
    hasAnySession: true,
    hasMainSession: false,
    activePanelId: null,
    bootSettled: false,
    elapsedWaitSec: 90,
    stalled: true,
    hostRestarting: false,
  });
  assert.equal(s3Stalled.phase, 'restoring-session');
  assert.equal(s3Stalled.showSidebarLoading, false);
  assert.equal(s3Stalled.showConversationLoading, true);
  assert.equal(s3Stalled.showFallbackActions, true);

  // 4. Boot settled -> ready
  const s4 = computeWorkbenchReadiness({
    connectionState: 'connected',
    sessionsPhase: 'ready',
    workspacesPhase: 'ready',
    workspacesStreamState: 'idle',
    hasAnySession: true,
    hasMainSession: true,
    activePanelId: null,
    bootSettled: true,
    elapsedWaitSec: 0,
    stalled: false,
    hostRestarting: false,
  });
  assert.equal(s4.phase, 'ready');
  assert.equal(s4.showSidebarLoading, false);
  assert.equal(s4.showConversationLoading, false);
  assert.equal(s4.showOverlayBanner, false);

  // 5. Running-phase host restart (models updated) -> top overlay banner only, keeps sidebar/main intact
  const s5 = computeWorkbenchReadiness({
    connectionState: 'connecting',
    sessionsPhase: 'ready',
    workspacesPhase: 'ready',
    workspacesStreamState: 'idle',
    hasAnySession: true,
    hasMainSession: true,
    activePanelId: 'workdsh-org-admin',
    bootSettled: true,
    elapsedWaitSec: 0,
    stalled: false,
    hostRestarting: true,
    restartReason: 'models',
  });
  assert.equal(s5.phase, 'restarting');
  assert.equal(s5.showSidebarLoading, false);
  assert.equal(s5.showConversationLoading, false);
  assert.equal(s5.showOverlayBanner, true);
  assert.match(s5.detail, /模型配置已更新/);

  // 6. Running-phase unexpected disconnect -> reconnecting banner
  const s6 = computeWorkbenchReadiness({
    connectionState: 'disconnected',
    sessionsPhase: 'ready',
    workspacesPhase: 'ready',
    workspacesStreamState: 'idle',
    hasAnySession: true,
    hasMainSession: true,
    activePanelId: null,
    bootSettled: true,
    elapsedWaitSec: 0,
    stalled: false,
    hostRestarting: false,
  });
  assert.equal(s6.phase, 'reconnecting');
  assert.equal(s6.showOverlayBanner, true);

  // 7. Genuine workspace stream error -> hard error state
  const s7 = computeWorkbenchReadiness({
    connectionState: 'connected',
    sessionsPhase: 'pending',
    workspacesPhase: 'pending',
    workspacesStreamState: 'error',
    hasAnySession: false,
    hasMainSession: false,
    activePanelId: null,
    bootSettled: false,
    elapsedWaitSec: 5,
    stalled: false,
    hostRestarting: false,
  });
  assert.equal(s7.phase, 'error');
  assert.equal(s7.showConversationLoading, true);
  assert.equal(s7.showFallbackActions, true);
});

test('installWorkbenchReadiness shadows sidebar.workspaces at priority -10 until ready, then disposes cleanly', () => {
  clearHostRestartingNotice();
  const sessionsList = createObservable({ ids: [], byId: {}, phase: 'pending' });
  const workspacesList = createObservable({ items: [], phase: 'pending', state: 'loading', error: null });
  const connState = createObservable(undefined);
  const panelInfo = createObservable({ activePanelId: null });

  const registrations = new Map(); // slotName -> array of { options, component, disposed }
  const cleanups = [];
  const injectCallbacks = [];

  const ctx = {
    sessions: { list: sessionsList },
    layout: { panelInfo },
    effect(fn) {
      const stop = fn();
      if (typeof stop === 'function') cleanups.push(stop);
    },
    inject(deps, cb) {
      injectCallbacks.push({ deps, cb });
    },
    slots: {
      inject(name, cb) {
        const stop = cb();
        if (typeof stop === 'function') cleanups.push(stop);
      },
      register(options, component) {
        const entry = { options, component, disposed: false };
        const list = registrations.get(options.name) ?? [];
        list.push(entry);
        registrations.set(options.name, list);
        return () => {
          entry.disposed = true;
        };
      },
    },
  };

  installWorkbenchReadiness(ctx);
  // Provide optional services (connection, workspaces, uiWorkspace)
  let startSessionCalls = 0;
  for (const { deps, cb } of injectCallbacks) {
    const scope = {
      get: key => {
        if (key === 'connection') return { state: connState, reconnect: () => {} };
        if (key === 'workspaces') return { list: workspacesList };
        if (key === 'uiWorkspace') return { startSession: () => { startSessionCalls += 1; } };
        return undefined;
      },
      effect(fn) {
        const stop = fn();
        if (typeof stop === 'function') cleanups.push(stop);
      },
    };
    cb(scope);
  }

  try {
    // 1. Immediately on mount: sidebar.workspaces is shadowed at priority -10 with ZERO children declared
    const sbEntries = registrations.get('sidebar.workspaces') ?? [];
    assert.equal(sbEntries.length, 1);
    assert.equal(sbEntries[0].options.priority, -10);
    assert.equal(sbEntries[0].options.children, undefined);
    assert.equal(sbEntries[0].disposed, false);

    // Render SidebarSessionsLoading in wide & rail modes
    const readinessSource = sbEntries[0].options.inject().hooks.readiness;
    const useReadiness = sel => sel(readinessSource.getSnapshot());
    const wideHtml = renderToStaticMarkup(React.createElement(SidebarSessionsLoading, { wide: true, useReadiness }));
    assert.match(wideHtml, /data-praxis-sidebar-loading="connecting"/);
    assert.match(wideHtml, /正在连接工作台服务/);
    const railHtml = renderToStaticMarkup(React.createElement(SidebarSessionsLoading, { wide: false, useReadiness }));
    assert.match(railHtml, /wd-sb-load-rail/);

    // 2. Hero HOC short-circuits official children ("选择一个工作区开始" never renders)
    const hocEntries = registrations.get('conversation.hero.frame') ?? [];
    assert.equal(hocEntries.length, 1);
    assert.equal(hocEntries[0].options.id, 'workdsh-readiness-gate');
    const hocInjected = hocEntries[0].options.inject();
    const gatedHtml = renderToStaticMarkup(React.createElement(
      ConversationLoadingFrame,
      { hero: true, useReadiness, retrySession: hocInjected.retrySession, reloadPage: hocInjected.reloadPage },
      React.createElement('div', null, '选择一个工作区开始'),
    ));
    assert.match(gatedHtml, /data-praxis-workbench-loading="connecting"/);
    assert.doesNotMatch(gatedHtml, /选择一个工作区开始/);

    // 3. Connected + lists ready + history session exists (not yet mainView) ->
    //    sidebar shadow disposes immediately so history sessions show up right away,
    //    while main conversation hero stays gated until mainView session is linked!
    connState.set('connected');
    workspacesList.set({ items: [{ workspaceId: 'ws-1', sessionIds: ['s-hist'] }], phase: 'ready', state: 'idle', error: null });
    sessionsList.set({
      ids: ['s-hist'],
      byId: { 's-hist': { id: 's-hist', blank: false, retainedBy: {} } },
      phase: 'ready',
    });
    assert.equal(sbEntries[0].disposed, true, 'sidebar releases immediately once history sessions are ready');
    const stillGatedHero = renderToStaticMarkup(React.createElement(
      ConversationLoadingFrame,
      { hero: true, useReadiness, retrySession: hocInjected.retrySession, reloadPage: hocInjected.reloadPage },
      React.createElement('div', null, '选择一个工作区开始'),
    ));
    assert.match(stillGatedHero, /data-praxis-workbench-loading="restoring-session"/);
    assert.doesNotMatch(stillGatedHero, /选择一个工作区开始/);

    // 4. Workspace links the blank main session -> boot settles and hero renders children
    sessionsList.set({
      ids: ['s-hist', 's-blank'],
      byId: {
        's-hist': { id: 's-hist', blank: false, retainedBy: {} },
        's-blank': { id: 's-blank', blank: true, retainedBy: { mainView: 1 } },
      },
      phase: 'ready',
    });
    workspacesList.set({ items: [{ workspaceId: 'ws-1', sessionIds: ['s-hist', 's-blank'] }], phase: 'ready', state: 'idle', error: null });
    assert.equal(sbEntries[0].disposed, true, 'sidebar loading shadow remains disposed on ready');
    const readyHtml = renderToStaticMarkup(React.createElement(
      ConversationLoadingFrame,
      { hero: true, useReadiness, retrySession: hocInjected.retrySession, reloadPage: hocInjected.reloadPage },
      React.createElement('div', { id: 'real-composer' }, '描述你想要构建的内容'),
    ));
    assert.match(readyHtml, /描述你想要构建的内容/);

    // 5. After boot settles, if hero renders with no main session (e.g. last session archived), still blocks "选择一个工作区开始"
    sessionsList.set({ ids: [], byId: {}, phase: 'ready' });
    const postBootEmptyHero = renderToStaticMarkup(React.createElement(
      ConversationLoadingFrame,
      { hero: true, useReadiness, retrySession: hocInjected.retrySession, reloadPage: hocInjected.reloadPage },
      React.createElement('div', null, '选择一个工作区开始'),
    ));
    assert.match(postBootEmptyHero, /正在准备新会话/);
    assert.doesNotMatch(postBootEmptyHero, /选择一个工作区开始/);

    // 6. Restarting notice from /admin activates shell.overlay banner without re-mounting sidebar loading
    setHostRestartingNotice({ reason: 'models', action: '移除提供商', hostsReplaced: 1 });
    assert.equal(hostRestartNoticeSource.getSnapshot().active, true);
    const bannerHtml = renderToStaticMarkup(React.createElement(ConnectionStatusBanner, { useReadiness, reconnect: () => {} }));
    assert.match(bannerHtml, /data-praxis-connection-banner="restarting"/);
    assert.match(bannerHtml, /模型配置已更新/);
    assert.equal(registrations.get('sidebar.workspaces').length, 1, 'does not clear sidebar after boot settled');

    clearHostRestartingNotice();
    const emptyBanner = renderToStaticMarkup(React.createElement(ConnectionStatusBanner, { useReadiness, reconnect: () => {} }));
    assert.equal(emptyBanner, '');
    assert.equal(startSessionCalls, 0);
  } finally {
    clearHostRestartingNotice();
    cleanups.reverse().forEach(stop => stop());
  }
});

test('parseHostRestartMessage enforces same-origin and evaluateDoorProbe respects hostState restarting/ready', () => {
  assert.equal(parseHostRestartMessage({ type: 'other' }, 'http://10.10.1.61', 'http://10.10.1.61'), undefined);
  assert.equal(
    parseHostRestartMessage({ type: 'workdsh:host-restarting', reason: 'models' }, 'http://evil.test', 'http://10.10.1.61'),
    undefined,
  );
  assert.deepEqual(
    parseHostRestartMessage(
      { type: 'workdsh:host-restarting', reason: 'models', action: '移除提供商', hostsReplaced: 2 },
      'http://10.10.1.61',
      'http://10.10.1.61',
    ),
    { reason: 'models', action: '移除提供商', hostsReplaced: 2 },
  );

  // While hostState is restarting or starting, probe waits instead of spamming reconnect.
  assert.deepEqual(
    evaluateDoorProbe(
      { kind: 'response', status: 200, body: { bootId: 'b1', hostState: { phase: 'restarting' } } },
      { initialBootId: 'b1', memberId: 'owner', connectionState: 'connecting', sawOutage: false, restarting: true, loginUrl: '/login', lastReconnectAt: 0, now: 5000 },
    ),
    { action: 'wait' },
  );
  assert.deepEqual(
    evaluateDoorProbe(
      { kind: 'response', status: 200, body: { bootId: 'b1', hostState: { phase: 'starting' } } },
      { initialBootId: 'b1', memberId: 'owner', connectionState: 'connecting', sawOutage: false, restarting: true, loginUrl: '/login', lastReconnectAt: 0, now: 5000 },
    ),
    { action: 'wait' },
  );
  // Once hostState transitions to ready during restart, reconnect fires quickly using the shorter cooldown.
  assert.deepEqual(
    evaluateDoorProbe(
      { kind: 'response', status: 200, body: { bootId: 'b1', hostState: { phase: 'ready', port: 39401 } } },
      { initialBootId: 'b1', memberId: 'owner', connectionState: 'connecting', sawOutage: false, restarting: true, loginUrl: '/login', lastReconnectAt: 1000, now: 4000 },
    ),
    { action: 'reconnect' },
  );
});
