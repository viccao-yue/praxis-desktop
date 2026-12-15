import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShellAppearance } from '../dist/client/components/ShellAppearance.js';

const { chromium } = createRequire(new URL('../../../package.json', import.meta.url))('@playwright/test');

const styleMarkup = renderToStaticMarkup(React.createElement(ShellAppearance));

const turnDom = ({ id, hasSources, hasKbActions, copyLabel = '复制' }) => `
  <div data-turn-tail="${id}" id="${id}">
    ${hasSources ? '<section data-source="kb-turn-tail">信息来源</section>' : ''}
    <div data-clock="end">
      <button type="button" class="native-copy" aria-label="${copyLabel}">原生复制</button>
      <div data-slot="conversation.chat.assistant-actions" style="display:contents">
        ${hasKbActions ? `
          <button type="button" data-action="copy-answer-with-sources" aria-label="复制正文 + 来源">复制含来源</button>
          <button type="button" data-action="export-answer-markdown" aria-label="导出 Markdown（含来源）">导出</button>
        ` : ''}
      </div>
      <button type="button" class="native-branch" aria-label="在新对话中分支">分支</button>
    </div>
  </div>
`;

test('ShellAppearance hides native copy ONLY when both KB sources and KB copy replacement render', async () => {
  const html = `
    ${styleMarkup}
    ${turnDom({ id: 't-normal', hasSources: false, hasKbActions: false, copyLabel: '复制' })}
    ${turnDom({ id: 't-kb-zh', hasSources: true, hasKbActions: true, copyLabel: '复制' })}
    ${turnDom({ id: 't-kb-zh-copied', hasSources: true, hasKbActions: true, copyLabel: '复制成功' })}
    ${turnDom({ id: 't-kb-en', hasSources: true, hasKbActions: true, copyLabel: 'Copy' })}
    ${turnDom({ id: 't-fail-open', hasSources: true, hasKbActions: false, copyLabel: '复制' })}
  `;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html);

    const displayOf = (turnId, selector) => page.locator(`#${turnId} ${selector}`).evaluate(
      (el) => getComputedStyle(el).display,
    );

    // 1. 普通对话：保留原生复制，不渲染 KB 按钮。
    assert.notEqual(await displayOf('t-normal', '.native-copy'), 'none');
    assert.equal(await page.locator('#t-normal [data-action="copy-answer-with-sources"]').count(), 0);

    // 2. 有来源且 KB 复制已渲染（中文/中文已复制/英文）：隐藏原生复制，显示 KB 复制与导出，保留分支。
    for (const id of ['t-kb-zh', 't-kb-zh-copied', 't-kb-en']) {
      assert.equal(await displayOf(id, '.native-copy'), 'none', `${id} hides native copy`);
      assert.notEqual(await displayOf(id, '[data-action="copy-answer-with-sources"]'), 'none', `${id} shows KB copy`);
      assert.notEqual(await displayOf(id, '[data-action="export-answer-markdown"]'), 'none', `${id} shows KB export`);
      assert.notEqual(await displayOf(id, '.native-branch'), 'none', `${id} keeps native branch`);
    }

    // 3. 故障开放：若仅有来源框而无 KB 复制按钮（如无 messageId 的中断消息），绝不隐藏原生复制。
    assert.notEqual(await displayOf('t-fail-open', '.native-copy'), 'none');
  } finally {
    await browser.close();
  }
});
