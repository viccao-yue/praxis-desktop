import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { patchWorkspaceSessionResizeSource } from '../../../scripts/praxis/patch-workspace-session-resize.mjs';

const { chromium } = createRequire(new URL('../../../package.json', import.meta.url))('@playwright/test');

const wheelModuleSource = readFileSync(
  fileURLToPath(new URL('../dist/client/harness/sidebar-nav-wheel.js', import.meta.url)),
  'utf8',
);

const ROOT_RULE = '.bhn1Oq_root:not(.bhn1Oq_rail){flex:none;max-height:100cqh}';
const EXPORTS = 'exports.apply=apply;exports.inject=inject;return module.exports}});';

function extractResizePatchParts() {
  const sample = `const css$2=\`${ROOT_RULE}.bhn1Oq_root:not(.bhn1Oq_rail):has(.bhn1Oq_searchExpanded){height:100cqh}\`;("data-sidebar-workspace-header":\`\`,children:[]);("data-sidebar-list-area":\`\`,children:[]);${EXPORTS}`;
  const patched = patchWorkspaceSessionResizeSource(sample).source;
  const cssStart = patched.indexOf('/* praxis-workspace-session-resize:');
  const cssEnd = patched.indexOf('.bhn1Oq_root:not(.bhn1Oq_rail):has(', cssStart);
  const bootStart = patched.indexOf('/* praxis-workspace-session-resize-boot:');
  const bootEnd = patched.indexOf(EXPORTS, bootStart);
  assert.ok(cssStart >= 0 && cssEnd > cssStart, 'extracted patched CSS');
  assert.ok(bootStart >= 0 && bootEnd > bootStart, 'extracted patched boot script');
  return {
    css: patched.slice(cssStart, cssEnd),
    boot: patched.slice(bootStart, bootEnd),
  };
}

function buildSidebarHarnessHtml({ navCount = 8, sessionCount = 40, seedLocalStorage = '' } = {}) {
  const { css: resizeCss, boot: resizeBoot } = extractResizePatchParts();
  const navItems = Array.from({ length: navCount }, (_, i) =>
    `<div class="hHd-Xa_panelEntry"><button type="button" class="hHd-Xa_panelRow" data-nav-item="${i}">导航项 ${i + 1}</button></div>`,
  ).join('\n');
  const sessionItems = Array.from({ length: sessionCount }, (_, i) =>
    `<div class="session-row" data-session="${i}">会话 ${i + 1}</div>`,
  ).join('\n');

  // Strip ESM `export` keywords so the compiled module runs directly inside the test page.
  const wheelScript = wheelModuleSource.replace(/\bexport\s+/g, '');

  return `<!doctype html><html><head><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; font-family: sans-serif; }
    .sidebar { width: 280px; height: 700px; display: flex; flex-direction: column; padding: 6px 8px; --dsh-sidebar-inline-padding: 8px; --dsh-scrollbar-width: 6px; }
    .scrollRegion { display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative; container-type: size; }
    .hHd-Xa_scrollArea {
      display: grid;
      grid-template-columns: 4px minmax(0, 1fr) calc(var(--dsh-sidebar-inline-padding) - 2px);
      grid-template-rows: 8px max-content 2px max-content;
      align-content: start;
      flex: 1;
      min-height: 0;
      overflow: hidden auto;
      container-type: scroll-state;
    }
    .hHd-Xa_scrollArea::before, .hHd-Xa_scrollArea::after { content: ""; pointer-events: none; grid-column: 2; }
    .hHd-Xa_scrollArea::before { grid-row: 1; }
    .hHd-Xa_scrollArea::after { grid-row: 3; }
    .hHd-Xa_panelList { grid-area: 2 / 2; display: flex; flex-direction: column; flex: none; gap: 2px; margin-bottom: 8px; }
    .hHd-Xa_panelEntry { display: flex; }
    .hHd-Xa_panelRow { width: 100%; height: 32px; border: 0; background: #222; color: #eee; text-align: left; padding: 0 10px; }
    .hHd-Xa_regionArea { grid-area: 4 / 2; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .bhn1Oq_root { display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative; }
    .bhn1Oq_sectionHeader { height: 36px; margin-top: 8px; margin-bottom: 6px; flex: none; display: flex; align-items: center; background: #181818; color: #999; padding: 0 8px; }
    .bhn1Oq_listArea { display: block; flex: 1; min-height: 0; overflow: hidden auto; }
    @container scroll-state(scrollable:bottom) {
      .bhn1Oq_root:not(.bhn1Oq_rail) .bhn1Oq_listArea { overflow-y: hidden; }
    }
    .bhn1Oq_treeBody { display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .session-row { height: 36px; flex: none; display: flex; align-items: center; padding: 0 10px; border-bottom: 1px solid #333; color: #ddd; }
    [data-sidebar-scrollport] > nav { overscroll-behavior: contain; }
    ${resizeCss}
  </style></head><body>
    <div class="sidebar">
      <div class="scrollRegion">
        <div class="hHd-Xa_scrollArea" data-sidebar-scrollport="">
          <nav class="hHd-Xa_panelList" aria-label="全局面板">${navItems}</nav>
          <div class="hHd-Xa_regionArea">
            <div class="bhn1Oq_root">
              <div class="bhn1Oq_sectionHeader" data-sidebar-workspace-header="">搜索会话名称</div>
              <div class="bhn1Oq_listArea" data-sidebar-list-area="">
                <div class="bhn1Oq_treeBody">${sessionItems}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <script>
      ${seedLocalStorage}
      // Official dsh-client-ui-sidebar createScrollHandoff() implementation.
      (function installOfficialScrollHandoff() {
        const viewport = document.querySelector('[data-sidebar-scrollport]');
        const scroller = document.querySelector('[data-sidebar-list-area]');
        const GESTURE_GAP_MS = 100;
        let lastSplit = Number.NEGATIVE_INFINITY;
        function verticalWheelPixels(event, page) {
          if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return undefined;
          if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * 16;
          if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaY * page;
          return event.deltaY;
        }
        function scrollClamped(el, delta) {
          const before = el.scrollTop;
          el.scrollTop = before + delta;
          return el.scrollTop - before;
        }
        function atEnd(el) {
          return el.scrollHeight - el.clientHeight - el.scrollTop < 1;
        }
        viewport.addEventListener('wheel', (event) => {
          if (!scroller || event.defaultPrevented) return;
          const delta = verticalWheelPixels(event, viewport.clientHeight);
          if (delta === undefined || delta === 0) return;
          if (!(event.cancelable && event.timeStamp - lastSplit < GESTURE_GAP_MS)) {
            const native = atEnd(viewport) && scroller.contains(event.target);
            if (native && (delta > 0 || scroller.scrollTop + delta >= 0)) return;
            if (!event.cancelable) {
              if (native) scrollClamped(viewport, delta + scroller.scrollTop);
              return;
            }
          }
          event.preventDefault();
          lastSplit = event.timeStamp;
          if (delta > 0) {
            const rest = delta - scrollClamped(viewport, delta);
            if (rest > 0) scrollClamped(scroller, rest);
            return;
          }
          const rest = delta - scrollClamped(scroller, delta);
          if (rest < 0) scrollClamped(viewport, rest);
        }, { passive: false });
      })();
      ${wheelScript}
      window.__disposeWheelIsolation = installSidebarNavWheelIsolation();
      ${resizeBoot}
    </script>
  </body></html>`;
}

test('sidebar resize handle caps downward drag at natural nav height and eliminates blank space', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
    await page.setContent(buildSidebarHarnessHtml({ navCount: 8, sessionCount: 40 }));

    const handle = page.locator('[data-praxis-workspace-resize-handle]');
    const nav = page.locator('[data-sidebar-scrollport] > nav');
    const scrollport = page.locator('[data-sidebar-scrollport]');
    const lastNavItem = page.locator('[data-nav-item="7"]');

    const measure = () => page.evaluate(() => {
      const sp = document.querySelector('[data-sidebar-scrollport]');
      const n = sp.querySelector(':scope > nav');
      const h = document.querySelector('[data-praxis-workspace-resize-handle]');
      const last = n.lastElementChild;
      const list = document.querySelector('[data-sidebar-list-area]');
      return {
        hasSplit: sp.hasAttribute('data-praxis-workspace-split'),
        upperVar: sp.style.getPropertyValue('--praxis-upper-height'),
        navHeight: Math.round(n.getBoundingClientRect().height),
        navScrollHeight: n.scrollHeight,
        navClientHeight: n.clientHeight,
        lastBottom: Math.round(last.getBoundingClientRect().bottom),
        handleTop: Math.round(h.getBoundingClientRect().top),
        gapBelowLast: Math.round(h.getBoundingClientRect().top - last.getBoundingClientRect().bottom),
        listHeight: Math.round(list.getBoundingClientRect().height),
      };
    });

    // Baseline: 8 items * 32 + 7 * 2 = 270px content; + 8px margin + 2px mid gap; handle top = -6 -> 4px gap below last item.
    const initial = await measure();
    assert.equal(initial.hasSplit, false);
    assert.equal(initial.navHeight, 270);
    assert.equal(initial.gapBelowLast, 4);

    // 1. Attempt to drag handle DOWN 150px from default non-split layout -> must NOT move or create blank space.
    const hBox = await handle.boundingBox();
    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2 + 150, { steps: 8 });
    await page.mouse.up();

    const afterDownFromDefault = await measure();
    assert.equal(afterDownFromDefault.hasSplit, false, 'dragging down from full exposure does not activate split');
    assert.equal(afterDownFromDefault.gapBelowLast, 4, 'no blank space created below last nav item');

    // 2. Drag handle UP 130px -> compresses nav cleanly and expands session list.
    const hBox2 = await handle.boundingBox();
    await page.mouse.move(hBox2.x + hBox2.width / 2, hBox2.y + hBox2.height / 2);
    await page.mouse.down();
    await page.mouse.move(hBox2.x + hBox2.width / 2, hBox2.y + hBox2.height / 2 - 130, { steps: 8 });
    await page.mouse.up();

    const compressed = await measure();
    assert.equal(compressed.hasSplit, true);
    assert.ok(compressed.navHeight < 170 && compressed.navHeight > 120, `nav compressed to ${compressed.navHeight}px`);
    assert.ok(compressed.navScrollHeight > compressed.navClientHeight + 1, 'compressed nav is scrollable');

    // 3. Drag handle back DOWN 300px (far past full content) -> clamps exactly at natural height (278px), no blank space!
    const hBox3 = await handle.boundingBox();
    await page.mouse.move(hBox3.x + hBox3.width / 2, hBox3.y + hBox3.height / 2);
    await page.mouse.down();
    await page.mouse.move(hBox3.x + hBox3.width / 2, hBox3.y + hBox3.height / 2 + 300, { steps: 10 });
    await page.mouse.up();

    const restoredFull = await measure();
    assert.equal(restoredFull.hasSplit, true);
    assert.equal(restoredFull.navHeight, 278, 'clamped to 270px content + 8px padding');
    assert.ok(restoredFull.navScrollHeight <= restoredFull.navClientHeight + 1, 'fully exposed nav has no scrollbar');
    assert.equal(restoredFull.gapBelowLast, 4, 'zero extra blank space below last nav item');
    assert.equal(await lastNavItem.isVisible(), true);

    // 4. Unpinning (removing) 2 nav items dynamically shrinks the upper height to eliminate newly exposed blank space.
    await page.evaluate(() => {
      const n = document.querySelector('[data-sidebar-scrollport] > nav');
      n.lastElementChild?.remove();
      n.lastElementChild?.remove();
    });
    await page.waitForTimeout(60);

    const afterUnpin = await measure();
    assert.equal(afterUnpin.navHeight, 210, 'shrunk from 278px to 6*32 + 5*2 + 8 = 210px');
    assert.equal(afterUnpin.gapBelowLast, 4, 'no blank space left after removing nav items');

    // 5. Keyboard ArrowDown cannot exceed natural height; Home resets to non-split.
    await handle.focus();
    await page.keyboard.press('Shift+ArrowDown');
    const afterArrowDown = await measure();
    assert.equal(afterArrowDown.navHeight, 210, 'ArrowDown does not expand past natural nav height');

    await page.keyboard.press('Home');
    const afterHome = await measure();
    assert.equal(afterHome.hasSplit, false);
    assert.equal(afterHome.navHeight, 202, 'non-split nav height matches 6 items');

    // 6. Verify nav and scrollport locators stay intact.
    assert.equal(await nav.count(), 1);
    assert.equal(await scrollport.count(), 1);
  } finally {
    await browser.close();
  }
});

test('stale oversized v11 localStorage split migrates and clamps immediately without blank space', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
    // Navigate to an origin so localStorage is available.
    await page.route('http://praxis-sidebar.test/', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: buildSidebarHarnessHtml({
          navCount: 8,
          sessionCount: 40,
          seedLocalStorage: `localStorage.setItem('praxis.sidebar.workspaceSplit.v11', JSON.stringify({ upper: 460, workspace: 220 }));`,
        }),
      });
    });
    await page.goto('http://praxis-sidebar.test/');
    await page.waitForTimeout(60);

    const state = await page.evaluate(() => {
      const sp = document.querySelector('[data-sidebar-scrollport]');
      const n = sp.querySelector(':scope > nav');
      const h = document.querySelector('[data-praxis-workspace-resize-handle]');
      const last = n.lastElementChild;
      return {
        hasSplit: sp.hasAttribute('data-praxis-workspace-split'),
        navHeight: Math.round(n.getBoundingClientRect().height),
        gapBelowLast: Math.round(h.getBoundingClientRect().top - last.getBoundingClientRect().bottom),
        v11: localStorage.getItem('praxis.sidebar.workspaceSplit.v11'),
        v12: localStorage.getItem('praxis.sidebar.workspaceSplit.v12'),
      };
    });

    assert.equal(state.hasSplit, true);
    assert.equal(state.navHeight, 278, 'stale 460px split clamped immediately to 278px');
    assert.equal(state.gapBelowLast, 4, 'no blank space after migrating stale v11 split');
    assert.equal(state.v11, null, 'legacy v11 key removed after migration');
    assert.equal(JSON.parse(state.v12).upper, 278, 'migrated v12 key stores clamped height');
  } finally {
    await browser.close();
  }
});

test('wheel scrolling over upper nav never scrolls the session list in either split or non-split mode', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
    await page.setContent(buildSidebarHarnessHtml({ navCount: 8, sessionCount: 40 }));

    const scrolls = () => page.evaluate(() => {
      const sp = document.querySelector('[data-sidebar-scrollport]');
      const nav = sp.querySelector(':scope > nav');
      const list = document.querySelector('[data-sidebar-list-area]');
      return {
        scrollport: Math.round(sp.scrollTop),
        nav: Math.round(nav.scrollTop),
        list: Math.round(list.scrollTop),
        navScrollable: nav.scrollHeight > nav.clientHeight + 1,
        hasSplit: sp.hasAttribute('data-praxis-workspace-split'),
      };
    });

    const navItem = page.locator('[data-nav-item="4"]');
    const handle = page.locator('[data-praxis-workspace-resize-handle]');
    const listArea = page.locator('[data-sidebar-list-area]');

    // Case 1: Default non-split mode, all nav items exposed -> wheeling down/up on nav must NOT scroll scrollport or session list.
    const nBox = await navItem.boundingBox();
    await page.mouse.move(nBox.x + nBox.width / 2, nBox.y + nBox.height / 2);
    await page.mouse.wheel(0, 320);
    await page.mouse.wheel(0, 320);
    await page.waitForTimeout(40);
    assert.deepEqual(await scrolls(), { scrollport: 0, nav: 0, list: 0, navScrollable: false, hasSplit: false });

    // Case 1b: Non-split mode, wheeling on the session list itself still scrolls normally.
    const lBox = await listArea.boundingBox();
    await page.mouse.move(lBox.x + lBox.width / 2, lBox.y + 80);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(40);
    const afterListWheel = await scrolls();
    assert.ok(afterListWheel.scrollport > 0, 'scrolling session list still works in non-split mode');
    assert.equal(afterListWheel.list, 0, 'scrollport scrolled first before listArea');

    // Case 1c: Non-split mode with scrollport partially scrolled -> wheeling UP on visible nav reveals nav without touching listArea.
    const visibleNav = await page.locator('[data-nav-item="7"]').boundingBox();
    await page.mouse.move(visibleNav.x + visibleNav.width / 2, visibleNav.y + visibleNav.height / 2);
    await page.mouse.wheel(0, -150);
    await page.waitForTimeout(40);
    const afterReveal = await scrolls();
    assert.equal(afterReveal.scrollport, 0, 'wheeling up over partially clipped nav brings nav back into view');
    assert.equal(afterReveal.list, 0, 'session list remained untouched');

    // Case 2: Split mode with compressed/scrollable nav -> wheeling over nav scrolls ONLY nav, even past its bottom!
    const hBox = await handle.boundingBox();
    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2 - 140, { steps: 8 });
    await page.mouse.up();

    const nBoxCompressed = await page.locator('[data-nav-item="1"]').boundingBox();
    await page.mouse.move(nBoxCompressed.x + nBoxCompressed.width / 2, nBoxCompressed.y + nBoxCompressed.height / 2);
    await page.mouse.wheel(0, 500);
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(40);
    const afterNavBottom = await scrolls();
    assert.equal(afterNavBottom.hasSplit, true);
    assert.equal(afterNavBottom.navScrollable, true);
    assert.ok(afterNavBottom.nav > 100, `nav scrolled to bottom (${afterNavBottom.nav}px)`);
    assert.equal(afterNavBottom.list, 0, 'wheeling past bottom of compressed nav never scrolls session list');
    assert.equal(afterNavBottom.scrollport, 0);

    // Case 3: Split mode dragged back down to full exposure (nav NOT scrollable) ->
    // wheeling down/up over nav or over the handle must NEVER scroll the session list!
    const hBox2 = await handle.boundingBox();
    await page.mouse.move(hBox2.x + hBox2.width / 2, hBox2.y + hBox2.height / 2);
    await page.mouse.down();
    await page.mouse.move(hBox2.x + hBox2.width / 2, hBox2.y + hBox2.height / 2 + 250, { steps: 8 });
    await page.mouse.up();

    // First scroll session list down slightly so we can test both wheel-down AND wheel-up over nav!
    const lBoxSplit = await listArea.boundingBox();
    await page.mouse.move(lBoxSplit.x + lBoxSplit.width / 2, lBoxSplit.y + 80);
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(40);
    const baselineSplit = await scrolls();
    assert.equal(baselineSplit.hasSplit, true);
    assert.equal(baselineSplit.navScrollable, false, 'nav is fully exposed and not scrollable');
    assert.ok(baselineSplit.list >= 180, `session list scrolled to ${baselineSplit.list}px`);

    // Now hover over fully-exposed nav and wheel BOTH down and up -> session list must stay locked at baselineSplit.list!
    const nBoxFull = await page.locator('[data-nav-item="4"]').boundingBox();
    await page.mouse.move(nBoxFull.x + nBoxFull.width / 2, nBoxFull.y + nBoxFull.height / 2);
    await page.mouse.wheel(0, 300);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(40);
    assert.equal((await scrolls()).list, baselineSplit.list, 'wheeling over fully-exposed nav in split mode never scrolls session list');

    // Also hover right on the resize handle and wheel down/up -> session list stays locked.
    const hBoxFull = await handle.boundingBox();
    await page.mouse.move(hBoxFull.x + hBoxFull.width / 2, hBoxFull.y + hBoxFull.height / 2);
    await page.mouse.wheel(0, 200);
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(40);
    assert.equal((await scrolls()).list, baselineSplit.list, 'wheeling on resize handle never scrolls session list');
  } finally {
    await browser.close();
  }
});
