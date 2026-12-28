import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from 'playwright';
import {
  getSettingsMoreExpanded,
  installSettingsMoreToggle,
  SETTINGS_MORE_SECTION_ID,
  SETTINGS_MORE_TOGGLE_STYLE,
  setSettingsMoreExpanded,
  SettingsMoreIcon,
} from '../dist/client/harness/settings-more-toggle.js';

test('installSettingsMoreToggle registers settings.section at order 20.5 and matching icon marker', () => {
  setSettingsMoreExpanded(false);
  const registrations = [];
  const cleanups = [];
  const ctx = {
    effect(fn) {
      const stop = fn();
      if (typeof stop === 'function') cleanups.push(stop);
    },
    slots: {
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
    installSettingsMoreToggle(ctx);
    const section = registrations.find(r => r.options.name === 'settings.section');
    const icon = registrations.find(r => r.options.name === 'settings.section.icon');
    assert.ok(section, 'must register settings.section');
    assert.equal(section.options.id, SETTINGS_MORE_SECTION_ID);
    assert.equal(section.options.order, 20.5);
    assert.equal(section.options.label, '更多');
    assert.ok(icon, 'must register settings.section.icon');
    assert.equal(icon.options.id, SETTINGS_MORE_SECTION_ID);
    assert.equal(getSettingsMoreExpanded(), false);

    const iconHtml = renderToStaticMarkup(React.createElement(SettingsMoreIcon, { size: 16 }));
    assert.match(iconHtml, /data-praxis-settings-more-toggle/);
    assert.match(iconHtml, /<circle/);
  } finally {
    setSettingsMoreExpanded(false);
    cleanups.reverse().forEach(stop => stop());
  }
});

test('SETTINGS_MORE_TOGGLE_STYLE hides third-party sections by default and reveals on toggle', async () => {
  const html = `<!doctype html><html><head><style>
    .navList { display: flex; flex-direction: column; }
    .navCell { display: flex; }
    ${SETTINGS_MORE_TOGGLE_STYLE}
  </style></head><body>
    <div class="navList">
      <button id="sec-general" class="navCell" aria-current="true">通用设置</button>
      <button id="sec-plugins" class="navCell">内置插件</button>
      <button id="sec-more" class="navCell"><span data-praxis-settings-more-toggle="">···</span><span>更多</span></button>
      <button id="sec-im" class="navCell">IM机器人</button>
      <button id="sec-vision" class="navCell">视觉模型</button>
      <button id="sec-comfyui" class="navCell">ComfyUI</button>
      <button id="sec-workbuddy" class="navCell">WorkBuddy</button>
      <button id="sec-sidebar" class="navCell">侧边卡片</button>
    </div>
  </body></html>`;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    const displayOf = sel => page.locator(sel).evaluate(el => getComputedStyle(el).display);

    // Default collapsed: core + "··· 更多" visible, all 5 third-party sections hidden.
    assert.notEqual(await displayOf('#sec-general'), 'none');
    assert.notEqual(await displayOf('#sec-plugins'), 'none');
    assert.notEqual(await displayOf('#sec-more'), 'none');
    for (const id of ['#sec-im', '#sec-vision', '#sec-comfyui', '#sec-workbuddy', '#sec-sidebar']) {
      assert.equal(await displayOf(id), 'none', `${id} must be hidden by default`);
    }

    // Expanded: all third-party sections visible.
    await page.evaluate(() => document.documentElement.setAttribute('data-praxis-settings-more', 'expanded'));
    for (const id of ['#sec-im', '#sec-vision', '#sec-comfyui', '#sec-workbuddy', '#sec-sidebar']) {
      assert.notEqual(await displayOf(id), 'none', `${id} must appear when expanded`);
    }

    // Collapsed again: hidden again.
    await page.evaluate(() => document.documentElement.removeAttribute('data-praxis-settings-more'));
    assert.equal(await displayOf('#sec-im'), 'none');
    assert.equal(await displayOf('#sec-sidebar'), 'none');
  } finally {
    await browser.close();
  }
});
