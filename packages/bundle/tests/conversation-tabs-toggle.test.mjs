import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from 'playwright';
import {
  CONVERSATION_TABS_TOGGLE_STYLE,
  ConversationTabsToggleButton,
  getConversationTabsVisible,
  installConversationTabsToggle,
  setConversationTabsVisible,
  toggleConversationTabs,
} from '../dist/client/harness/conversation-tabs-toggle.js';

test('installConversationTabsToggle registers in conversation.session.header.utilities and toggles state cleanly', () => {
  setConversationTabsVisible(false);
  const registrations = [];
  const cleanups = [];
  const ctx = {
    effect(fn) {
      const stop = fn();
      if (typeof stop === 'function') cleanups.push(stop);
    },
    slots: {
      entriesOfSlot: name => (name === 'conversation.view' ? [{ id: 'chat' }, { id: 'trajectory' }, { id: 'context' }] : []),
      inject(_name, cb) {
        const stop = cb();
        if (typeof stop === 'function') cleanups.push(stop);
      },
      register(options, component) {
        const entry = { options, component, disposed: false };
        registrations.push(entry);
        return () => { entry.disposed = true; };
      },
    },
  };

  try {
    installConversationTabsToggle(ctx);
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].options.name, 'conversation.session.header.utilities');
    assert.equal(registrations[0].options.id, 'workdsh-conversation-tabs-toggle');
    assert.equal(registrations[0].options.order, 15);
    assert.equal(getConversationTabsVisible(), false);

    const injected = registrations[0].options.inject();
    const useTabsVisible = sel => sel(injected.hooks.tabsVisible.getSnapshot());
    const hiddenHtml = renderToStaticMarkup(React.createElement(ConversationTabsToggleButton, {
      useTabsVisible,
      hasExtraViews: injected.hasExtraViews,
      onToggle: injected.onToggle,
    }));
    assert.match(hiddenHtml, /data-praxis-tabs-toggle="hidden"/);
    assert.match(hiddenHtml, /aria-pressed="false"/);

    toggleConversationTabs();
    assert.equal(getConversationTabsVisible(), true);
    const visibleHtml = renderToStaticMarkup(React.createElement(ConversationTabsToggleButton, {
      useTabsVisible,
      hasExtraViews: injected.hasExtraViews,
      onToggle: injected.onToggle,
    }));
    assert.match(visibleHtml, /data-praxis-tabs-toggle="visible"/);
    assert.match(visibleHtml, /aria-pressed="true"/);

    // When only 1 view exists, button renders nothing.
    const emptyHtml = renderToStaticMarkup(React.createElement(ConversationTabsToggleButton, {
      useTabsVisible,
      hasExtraViews: () => false,
      onToggle: injected.onToggle,
    }));
    assert.equal(emptyHtml, '');
  } finally {
    setConversationTabsVisible(false);
    cleanups.reverse().forEach(stop => stop());
  }
});

test('CONVERSATION_TABS_TOGGLE_STYLE hides tabs bar and collapses header height by default, then reveals on toggle', async () => {
  const html = `<!doctype html><html><head><style>
    header.wSkVaW_header { min-height: 76px; padding: 10px 28px 0 20px; }
    .wSkVaW_tabs { display: flex; }
    ${CONVERSATION_TABS_TOGGLE_STYLE}
  </style></head><body>
    <header id="hdr" class="wSkVaW_header">
      <div class="wSkVaW_titleRow"><span>会话标题</span></div>
      <div id="tabs-row" class="wSkVaW_tabs">
        <div data-conversation-tabs="" role="tablist">
          <button id="tab-chat" role="tab" aria-selected="true">对话</button>
          <button id="tab-traj" role="tab" aria-selected="false">轨迹</button>
          <button id="tab-ctx" role="tab" aria-selected="false">上下文</button>
          <button id="tab-fleet" role="tab" aria-selected="false">编队</button>
          <button id="tab-mem" role="tab" aria-selected="false">记忆系统</button>
        </div>
      </div>
    </header>
  </body></html>`;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html);

    // Default: tabs row hidden and header collapsed to single-row padding.
    assert.equal(await page.locator('#tabs-row').evaluate(el => getComputedStyle(el).display), 'none');
    assert.equal(await page.locator('#hdr').evaluate(el => getComputedStyle(el).minHeight), '0px');
    assert.equal(await page.locator('#hdr').evaluate(el => getComputedStyle(el).paddingBottom), '10px');

    // Toggled ON: tabs row visible and header restores normal layout.
    await page.evaluate(() => document.documentElement.setAttribute('data-praxis-conversation-tabs', 'visible'));
    assert.equal(await page.locator('#tabs-row').evaluate(el => getComputedStyle(el).display), 'flex');
    assert.equal(await page.locator('#hdr').evaluate(el => getComputedStyle(el).minHeight), '76px');

    // Toggled OFF: hidden again.
    await page.evaluate(() => document.documentElement.removeAttribute('data-praxis-conversation-tabs'));
    assert.equal(await page.locator('#tabs-row').evaluate(el => getComputedStyle(el).display), 'none');
  } finally {
    await browser.close();
  }
});
