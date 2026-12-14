#!/usr/bin/env node
/**
 * Move dsh-comfyui from every session's header bar (`conversation.session.header.actions`)
 * into the global sidebar (`sidebar.panellist` + `main` panel). Paired with
 * patch-unpin-remotion.mjs so it lives under 更多 by default.
 *
 * Usage:
 *   node scripts/praxis/patch-comfyui-sidebar.mjs <profile-root>
 *   node scripts/praxis/patch-comfyui-sidebar.mjs --self-test
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MARKER = '/* praxis-comfyui-sidebar */'
export const COMFYUI_PANEL_ID = 'dsh-comfyui.workbench'

const ICON_FROM = [
  'function ComfyUIIcon() {',
  '\t\t\treturn (0, react.createElement)("svg", {',
  '\t\t\t\tviewBox: "0 0 24 24",',
  '\t\t\t\twidth: "1em",',
  '\t\t\t\theight: "1em",',
].join('\n')

const ICON_TO = [
  'function ComfyUIIcon({ size } = {}) {',
  '\t\t\treturn (0, react.createElement)("svg", {',
  '\t\t\t\tviewBox: "0 0 24 24",',
  '\t\t\t\twidth: size ?? "1em",',
  '\t\t\t\theight: size ?? "1em",',
].join('\n')

const PROBE_CLOSE_FROM_1 = [
  '\t\t\t\t\t} else {',
  '\t\t\t\t\t\thadFailure = true;',
  '\t\t\t\t\t\tsetState({',
  '\t\t\t\t\t\t\tstatus: "fail",',
  '\t\t\t\t\t\t\tmessage: payload.error ?? "unknown error"',
  '\t\t\t\t\t\t});',
  '\t\t\t\t\t\tpanelStore.close();',
  '\t\t\t\t\t}',
].join('\n')

const PROBE_CLOSE_TO_1 = [
  '\t\t\t\t\t} else {',
  '\t\t\t\t\t\thadFailure = true;',
  '\t\t\t\t\t\tsetState({',
  '\t\t\t\t\t\t\tstatus: "fail",',
  '\t\t\t\t\t\t\tmessage: payload.error ?? "unknown error"',
  '\t\t\t\t\t\t});',
  '\t\t\t\t\t}',
].join('\n')

const PROBE_CLOSE_FROM_2 = [
  '\t\t\t\t} catch (error) {',
  '\t\t\t\t\thadFailure = true;',
  '\t\t\t\t\tsetState({',
  '\t\t\t\t\t\tstatus: "fail",',
  '\t\t\t\t\t\tmessage: error instanceof Error ? error.message : String(error)',
  '\t\t\t\t\t});',
  '\t\t\t\t\tpanelStore.close();',
  '\t\t\t\t} finally {',
].join('\n')

const PROBE_CLOSE_TO_2 = [
  '\t\t\t\t} catch (error) {',
  '\t\t\t\t\thadFailure = true;',
  '\t\t\t\t\tsetState({',
  '\t\t\t\t\t\tstatus: "fail",',
  '\t\t\t\t\t\tmessage: error instanceof Error ? error.message : String(error)',
  '\t\t\t\t\t});',
  '\t\t\t\t} finally {',
].join('\n')

const PANEL_FROM = [
  'function ComfyUIPanel({ t }) {',
  '\t\t\tconst open = usePanelOpen();',
  '\t\t\tconst tab = usePanelTab();',
  '\t\t\tconst [geom, setGeom] = (0, react.useState)(() => healGeom(loadGeom(), window.innerWidth, window.innerHeight));',
  '\t\t\tconst [dragging, setDragging] = (0, react.useState)(null);',
  '\t\t\tconst [lightbox, setLightbox] = (0, react.useState)(null);',
  '\t\t\tconst panelRef = (0, react.useRef)(null);',
  '\t\t\tconst dragRef = (0, react.useRef)(null);',
  '\t\t\tconst openPreview = (images, kinds, index) => setLightbox({',
  '\t\t\t\timages,',
  '\t\t\t\tkinds,',
  '\t\t\t\tindex',
  '\t\t\t});',
  '\t\t\t(0, react.useEffect)(() => {',
  '\t\t\t\tif (open) {',
  '\t\t\t\t\tsetGeom((prev) => healGeom(prev, window.innerWidth, window.innerHeight));',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tsaveGeom(geom);',
  '\t\t\t}, [open]);',
  '\t\t\t(0, react.useEffect)(() => {',
  '\t\t\t\tif (!open) return;',
  '\t\t\t\tconst onResize = () => setGeom((prev) => healGeom(prev, window.innerWidth, window.innerHeight));',
  '\t\t\t\twindow.addEventListener("resize", onResize);',
  '\t\t\t\treturn () => window.removeEventListener("resize", onResize);',
  '\t\t\t}, [open]);',
  '\t\t\tconst startDrag = (event, mode) => {',
  '\t\t\t\tif (event.button !== 0) return;',
  '\t\t\t\tif (mode === "move") {',
  '\t\t\t\t\tconst target = event.target;',
  '\t\t\t\t\tif (target !== null && target.closest("button, input, textarea, select, a, label")) return;',
  '\t\t\t\t}',
  '\t\t\t\tconst rect = panelRef.current?.getBoundingClientRect();',
  '\t\t\t\tif (rect === void 0) return;',
  '\t\t\t\tdragRef.current = {',
  '\t\t\t\t\tstartX: event.clientX,',
  '\t\t\t\t\tstartY: event.clientY,',
  '\t\t\t\t\torigX: rect.left,',
  '\t\t\t\t\torigY: rect.top,',
  '\t\t\t\t\twidth: rect.width,',
  '\t\t\t\t\theight: rect.height',
  '\t\t\t\t};',
  '\t\t\t\tsetDragging(mode);',
  '\t\t\t\tconst el = event.currentTarget;',
  '\t\t\t\tif (el !== null && typeof el.setPointerCapture === "function") el.setPointerCapture(event.pointerId);',
  '\t\t\t};',
  '\t\t\tconst moveDrag = (event) => {',
  '\t\t\t\tconst d = dragRef.current;',
  '\t\t\t\tif (d === null) return;',
  '\t\t\t\tif (dragging === "move") {',
  '\t\t\t\t\tconst pos = clampPos(Math.round(d.origX + event.clientX - d.startX), Math.round(d.origY + event.clientY - d.startY), d.width, window.innerWidth, window.innerHeight);',
  '\t\t\t\t\tsetGeom((prev) => ({',
  '\t\t\t\t\t\t...prev,',
  '\t\t\t\t\t\tx: pos.x,',
  '\t\t\t\t\t\ty: pos.y',
  '\t\t\t\t\t}));',
  '\t\t\t\t} else if (dragging === "resize") {',
  '\t\t\t\t\tconst width = Math.max(300, Math.min(720, d.width + event.clientX - d.startX));',
  '\t\t\t\t\tconst height = Math.max(200, Math.min(Math.max(300, window.innerHeight - 40), d.height + event.clientY - d.startY));',
  '\t\t\t\t\tsetGeom((prev) => ({',
  '\t\t\t\t\t\t...prev,',
  '\t\t\t\t\t\twidth,',
  '\t\t\t\t\t\theight',
  '\t\t\t\t\t}));',
  '\t\t\t\t}',
  '\t\t\t};',
  '\t\t\tconst endDrag = () => {',
  '\t\t\t\tif (dragRef.current === null) return;',
  '\t\t\t\tdragRef.current = null;',
  '\t\t\t\tsetDragging(null);',
  '\t\t\t\tsetGeom((prev) => {',
  '\t\t\t\t\tsaveGeom(prev);',
  '\t\t\t\t\treturn prev;',
  '\t\t\t\t});',
  '\t\t\t};',
  '\t\t\tif (!open) return null;',
  '\t\t\tconst panelStyle = {};',
  '\t\t\tif (geom.x !== void 0 && geom.y !== void 0) {',
  '\t\t\t\tpanelStyle.left = `${geom.x}px`;',
  '\t\t\t\tpanelStyle.top = `${geom.y}px`;',
  '\t\t\t\tpanelStyle.right = "auto";',
  '\t\t\t\tpanelStyle.bottom = "auto";',
  '\t\t\t}',
  '\t\t\tif (geom.width !== void 0) panelStyle.width = `${geom.width}px`;',
  '\t\t\tif (geom.height !== void 0) panelStyle.height = `${geom.height}px`;',
  '\t\t\treturn (0, react.createElement)("div", {',
  '\t\t\t\tref: panelRef,',
  '\t\t\t\tclassName: `dsc-panel${dragging !== null ? " dsc-panel--dragging" : ""}`,',
  '\t\t\t\tstyle: panelStyle',
  '\t\t\t}, (0, react.createElement)("div", {',
  '\t\t\t\tclassName: "dsc-panel-head",',
  '\t\t\t\tonPointerDown: (event) => startDrag(event, "move"),',
  '\t\t\t\tonPointerMove: (event) => moveDrag(event),',
  '\t\t\t\tonPointerUp: () => endDrag(),',
  '\t\t\t\tonPointerCancel: () => endDrag()',
  '\t\t\t}, (0, react.createElement)("span", { className: "dsc-panel-title" }, (0, react.createElement)("span", { className: "dsc-trigger-glyph" }, (0, react.createElement)(ComfyUIIcon)), (0, react.createElement)("span", null, t("panelTitle"))), (0, react.createElement)("span", { className: "dsc-panel-head-actions" }, (0, react.createElement)("button", {',
  '\t\t\t\tclassName: "dsc-panel-reset",',
  '\t\t\t\ttype: "button",',
  '\t\t\t\ttitle: t("panelReset"),',
  '\t\t\t\t"aria-label": t("panelReset"),',
  '\t\t\t\tonClick: () => {',
  '\t\t\t\t\tsetGeom({});',
  '\t\t\t\t\ttry {',
  '\t\t\t\t\t\tlocalStorage.removeItem(GEOM_KEY);',
  '\t\t\t\t\t} catch {}',
  '\t\t\t\t}',
  '\t\t\t}, "↺"), (0, react.createElement)("button", {',
  '\t\t\t\tclassName: "dsc-panel-close",',
  '\t\t\t\t"aria-label": t("close"),',
  '\t\t\t\tonClick: () => panelStore.close()',
  '\t\t\t}, "✕"))), (0, react.createElement)("div", { className: "dsc-tabs" }, (0, react.createElement)(TabButton, {',
  '\t\t\t\tt,',
  '\t\t\t\tactive: tab === "workflows",',
  '\t\t\t\tlabel: t("tabWorkflows"),',
  '\t\t\t\tonClick: () => panelStore.setTab("workflows")',
  '\t\t\t}), (0, react.createElement)(TabButton, {',
  '\t\t\t\tt,',
  '\t\t\t\tactive: tab === "assets",',
  '\t\t\t\tlabel: t("tabAssets"),',
  '\t\t\t\tonClick: () => panelStore.setTab("assets")',
  '\t\t\t}), (0, react.createElement)(TabButton, {',
  '\t\t\t\tt,',
  '\t\t\t\tactive: tab === "queue",',
  '\t\t\t\tlabel: t("tabQueue"),',
  '\t\t\t\tonClick: () => panelStore.setTab("queue")',
  '\t\t\t})), (0, react.createElement)("div", { className: "dsc-panel-body" }, (0, react.createElement)(TabBoundary, {',
  '\t\t\t\tkey: tab,',
  '\t\t\t\tt',
  '\t\t\t}, tab === "workflows" ? (0, react.createElement)(WorkflowsTab, { t }) : tab === "assets" ? (0, react.createElement)(AssetsTab, {',
  '\t\t\t\tt,',
  '\t\t\t\tonPreview: openPreview',
  '\t\t\t}) : (0, react.createElement)(QueueTab, {',
  '\t\t\t\tt,',
  '\t\t\t\tonPreview: openPreview',
  '\t\t\t}))), lightbox !== null ? (0, react.createElement)(Lightbox, {',
  '\t\t\t\tt,',
  '\t\t\t\timages: lightbox.images,',
  '\t\t\t\tkinds: lightbox.kinds,',
  '\t\t\t\tindex: lightbox.index,',
  '\t\t\t\tonClose: () => setLightbox(null),',
  '\t\t\t\tonIndex: (index) => setLightbox({',
  '\t\t\t\t\timages: lightbox.images,',
  '\t\t\t\t\tkinds: lightbox.kinds,',
  '\t\t\t\t\tindex',
  '\t\t\t\t})',
  '\t\t\t}) : null, (0, react.createElement)("div", {',
  '\t\t\t\tclassName: "dsc-panel-resize",',
  '\t\t\t\tonPointerDown: (event) => startDrag(event, "resize"),',
  '\t\t\t\tonPointerMove: (event) => moveDrag(event),',
  '\t\t\t\tonPointerUp: () => endDrag(),',
  '\t\t\t\tonPointerCancel: () => endDrag()',
  '\t\t\t}));',
  '\t\t}',
].join('\n')

const PANEL_TO = [
  'function ComfyUIPanel({ t }) {',
  '\t\t\tconst tab = usePanelTab();',
  '\t\t\tconst [lightbox, setLightbox] = (0, react.useState)(null);',
  '\t\t\tconst openPreview = (images, kinds, index) => setLightbox({',
  '\t\t\t\timages,',
  '\t\t\t\tkinds,',
  '\t\t\t\tindex',
  '\t\t\t});',
  '\t\t\t(0, react.useEffect)(() => {',
  '\t\t\t\tprobeConnection();',
  '\t\t\t}, []);',
  '\t\t\treturn (0, react.createElement)("div", {',
  '\t\t\t\tclassName: "dsc-panel dsc-panel--main"',
  '\t\t\t}, (0, react.createElement)("div", {',
  '\t\t\t\tclassName: "dsc-panel-head"',
  '\t\t\t}, (0, react.createElement)("span", { className: "dsc-panel-title" }, (0, react.createElement)("span", { className: "dsc-trigger-glyph" }, (0, react.createElement)(ComfyUIIcon)), (0, react.createElement)("span", null, t("settingsTitle")))), (0, react.createElement)(ConnectionToast, { t }), (0, react.createElement)("div", { className: "dsc-tabs" }, (0, react.createElement)(TabButton, {',
  '\t\t\t\tt,',
  '\t\t\t\tactive: tab === "workflows",',
  '\t\t\t\tlabel: t("tabWorkflows"),',
  '\t\t\t\tonClick: () => panelStore.setTab("workflows")',
  '\t\t\t}), (0, react.createElement)(TabButton, {',
  '\t\t\t\tt,',
  '\t\t\t\tactive: tab === "assets",',
  '\t\t\t\tlabel: t("tabAssets"),',
  '\t\t\t\tonClick: () => panelStore.setTab("assets")',
  '\t\t\t}), (0, react.createElement)(TabButton, {',
  '\t\t\t\tt,',
  '\t\t\t\tactive: tab === "queue",',
  '\t\t\t\tlabel: t("tabQueue"),',
  '\t\t\t\tonClick: () => panelStore.setTab("queue")',
  '\t\t\t})), (0, react.createElement)("div", { className: "dsc-panel-body" }, (0, react.createElement)(TabBoundary, {',
  '\t\t\t\tkey: tab,',
  '\t\t\t\tt',
  '\t\t\t}, tab === "workflows" ? (0, react.createElement)(WorkflowsTab, { t }) : tab === "assets" ? (0, react.createElement)(AssetsTab, {',
  '\t\t\t\tt,',
  '\t\t\t\tonPreview: openPreview',
  '\t\t\t}) : (0, react.createElement)(QueueTab, {',
  '\t\t\t\tt,',
  '\t\t\t\tonPreview: openPreview',
  '\t\t\t}))), lightbox !== null ? (0, react.createElement)(Lightbox, {',
  '\t\t\t\tt,',
  '\t\t\t\timages: lightbox.images,',
  '\t\t\t\tkinds: lightbox.kinds,',
  '\t\t\t\tindex: lightbox.index,',
  '\t\t\t\tonClose: () => setLightbox(null),',
  '\t\t\t\tonIndex: (index) => setLightbox({',
  '\t\t\t\t\timages: lightbox.images,',
  '\t\t\t\t\tkinds: lightbox.kinds,',
  '\t\t\t\t\tindex',
  '\t\t\t\t})',
  '\t\t\t}) : null);',
  '\t\t}',
].join('\n')

const CSS_END_FROM = '.dsc-btn--primary:disabled { opacity: 0.5; cursor: default; }\n`;'
const CSS_OVERRIDE = `
${MARKER}
.dsc-panel.dsc-panel--main {
  position: static;
  top: auto; right: auto; bottom: auto;
  width: 100%; height: 100%; max-width: none; min-width: 0;
  z-index: auto;
  flex: 1 1 auto; min-height: 0;
  background: transparent;
  border: 0; border-radius: 0; box-shadow: none;
  padding: 20px 24px 24px; box-sizing: border-box;
  user-select: text;
}
.dsc-panel--main .dsc-panel-head {
  cursor: default;
  padding: 0 0 12px;
  border-bottom: 0;
}
.dsc-panel--main .dsc-panel-title {
  font-size: 22px; line-height: 30px; font-weight: 600; gap: 10px;
}
.dsc-panel--main .dsc-tabs {
  flex: none; gap: 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 4px;
}
.dsc-panel--main .dsc-tab {
  flex: 0 0 auto; padding: 8px 14px; font-size: 14px; font-weight: 500;
}
.dsc-panel--main .dsc-panel-body {
  padding: 14px 2px 8px;
}
.dsc-panel--main .dsc-conn-toast {
  position: static; top: auto; left: auto; transform: none;
  max-width: none; margin: 0 0 12px;
  animation: none; box-shadow: none;
}
.dsc-panel--main .dsc-conn-toast--probing { display: none; }
`
const CSS_END_TO = `.dsc-btn--primary:disabled { opacity: 0.5; cursor: default; }\n${CSS_OVERRIDE}\`;`

const APPLY_FROM = [
  '\t\t\tctx.slots.inject("shell.overlay", () => ctx.slots.register({',
  '\t\t\t\tname: "shell.overlay",',
  '\t\t\t\tid: "comfyui.panel",',
  '\t\t\t\torder: 20,',
  '\t\t\t\tlabel: () => t("panelTitle")',
  '\t\t\t}, (props) => (0, react.createElement)(ComfyUIPanel, {',
  '\t\t\t\tt,',
  '\t\t\t\t...props ?? {}',
  '\t\t\t})));',
  '\t\t\tctx.slots.inject("conversation.session.header.actions", () => ctx.slots.register({',
  '\t\t\t\tname: "conversation.session.header.actions",',
  '\t\t\t\tid: "comfyui",',
  '\t\t\t\torder: 100,',
  '\t\t\t\tlabel: () => t("panelTitle")',
  '\t\t\t}, (props) => (0, react.createElement)(ComfyUITrigger, {',
  '\t\t\t\tt,',
  '\t\t\t\t...props ?? {}',
  '\t\t\t})));',
].join('\n')

const APPLY_TO = [
  `\t\t\t${MARKER}`,
  '\t\t\tctx.slots.inject("main", () => ctx.slots.register({',
  '\t\t\t\tname: "main",',
  `\t\t\t\tkey: "${COMFYUI_PANEL_ID}"`,
  '\t\t\t}, (props) => (0, react.createElement)(ComfyUIPanel, {',
  '\t\t\t\tt,',
  '\t\t\t\t...props ?? {}',
  '\t\t\t})));',
  '\t\t\tctx.slots.inject("sidebar.panellist", () => ctx.slots.register({',
  '\t\t\t\tname: "sidebar.panellist",',
  `\t\t\t\tid: "${COMFYUI_PANEL_ID}",`,
  '\t\t\t\torder: 75,',
  '\t\t\t\tlabel: () => t("settingsTitle")',
  '\t\t\t}, ({ size }) => (0, react.createElement)(ComfyUIIcon, { size })));',
].join('\n')

export function patchComfyuiSidebarSource(source) {
  if (source.includes(MARKER)
    && source.includes(`key: "${COMFYUI_PANEL_ID}"`)
    && source.includes(`id: "${COMFYUI_PANEL_ID}"`)
    && !source.includes('"conversation.session.header.actions"')) {
    return { source, changed: false, already: true }
  }
  let next = source
  let changed = false

  if (next.includes(ICON_FROM)) {
    next = next.replace(ICON_FROM, ICON_TO)
    changed = true
  } else if (!next.includes('function ComfyUIIcon({ size } = {})')) {
    throw new Error('dsh-comfyui ComfyUIIcon signature missing; refuse partial sidebar patch')
  }

  if (next.includes(PROBE_CLOSE_FROM_1)) {
    next = next.replace(PROBE_CLOSE_FROM_1, PROBE_CLOSE_TO_1)
    changed = true
  }
  if (next.includes(PROBE_CLOSE_FROM_2)) {
    next = next.replace(PROBE_CLOSE_FROM_2, PROBE_CLOSE_TO_2)
    changed = true
  }

  if (next.includes(PANEL_FROM)) {
    next = next.replace(PANEL_FROM, PANEL_TO)
    changed = true
  } else if (!next.includes('className: "dsc-panel dsc-panel--main"')) {
    throw new Error('dsh-comfyui ComfyUIPanel implementation missing; refuse partial sidebar patch')
  }

  if (next.includes(CSS_END_FROM)) {
    next = next.replace(CSS_END_FROM, CSS_END_TO)
    changed = true
  } else if (!next.includes('.dsc-panel.dsc-panel--main')) {
    throw new Error('dsh-comfyui stylesheet end missing; refuse partial sidebar patch')
  }

  if (next.includes(APPLY_FROM)) {
    next = next.replace(APPLY_FROM, APPLY_TO)
    changed = true
  } else if (!next.includes(`key: "${COMFYUI_PANEL_ID}"`)) {
    throw new Error('dsh-comfyui apply() header/overlay registrations missing; refuse to leave header button')
  }

  if (!next.includes(MARKER)
    || !next.includes(`key: "${COMFYUI_PANEL_ID}"`)
    || !next.includes(`id: "${COMFYUI_PANEL_ID}"`)
    || next.includes('"conversation.session.header.actions"')
    || next.includes('"shell.overlay"')
    || !next.includes('settings.section')) {
    throw new Error('comfyui-sidebar patch verification failed')
  }

  return { source: next, changed, already: !changed }
}

export function patchComfyuiSidebarAt(profile) {
  const path = join(profile, 'node_modules', 'dsh-comfyui', 'client', 'client.js')
  if (!existsSync(path)) return { path, skipped: true, changed: false, already: false }
  const patched = patchComfyuiSidebarSource(readFileSync(path, 'utf8'))
  if (patched.changed) writeFileSync(path, patched.source)
  return { path, skipped: false, ...patched }
}

const invoked = process.argv[1]?.endsWith('patch-comfyui-sidebar.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const sample = [
    ICON_FROM,
    PROBE_CLOSE_FROM_1,
    PROBE_CLOSE_FROM_2,
    PANEL_FROM,
    CSS_END_FROM,
    'ctx.slots.inject("settings.section", () => null);',
    APPLY_FROM,
  ].join('\n')
  const once = patchComfyuiSidebarSource(sample)
  if (!once.changed
    || once.source.includes('"conversation.session.header.actions"')
    || once.source.includes('"shell.overlay"')
    || !once.source.includes(`key: "${COMFYUI_PANEL_ID}"`)
    || !once.source.includes(`id: "${COMFYUI_PANEL_ID}"`)
    || !once.source.includes('dsc-panel--main')
    || !once.source.includes('settings.section')) {
    throw new Error('self-test did not migrate ComfyUI to sidebar main panel')
  }
  const twice = patchComfyuiSidebarSource(once.source)
  if (!twice.already || twice.source !== once.source) throw new Error('self-test was not idempotent')
  let missing = false
  try { patchComfyuiSidebarSource('no comfyui here') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted an unknown dsh-comfyui bundle')
  console.log('comfyui-sidebar patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  const result = patchComfyuiSidebarAt(process.argv[2])
  console.log(result.skipped ? 'skipped' : result.already ? 'already' : 'patched', result.path)
}
