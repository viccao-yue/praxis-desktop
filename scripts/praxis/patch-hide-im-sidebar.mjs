#!/usr/bin/env node
/**
 * IM机器人 lives under 设置 → IM机器人. Remove @xmanrui/dsh-im's duplicate
 * sidebar.panellist registration, 30s sidebar visibility polling, and the
 * Settings "侧边栏入口" selector while keeping settings.section and plugin page.
 *
 * Usage:
 *   node scripts/praxis/patch-hide-im-sidebar.mjs <profile-root>
 *   node scripts/praxis/patch-hide-im-sidebar.mjs --self-test
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MARKER = '/* praxis-hide-im-sidebar */'

const SETTINGS_FROM = '}, h2(SidebarSettings, { rpcCall }), h2(GroupHistorySettings, { rpcCall })) : h2(AttachmentSettingsPanel, { rpcCall })'
const SETTINGS_TO = `}, /* praxis-hide-im-sidebar-settings */ h2(GroupHistorySettings, { rpcCall })) : h2(AttachmentSettingsPanel, { rpcCall })`

const PANELLIST_FROM = [
  '    let stopSidebar = null;',
  '    const update = () => {',
  '      if (visible === (stopSidebar !== null)) return;',
  '      if (!visible) {',
  '        const stop = stopSidebar;',
  '        stopSidebar = null;',
  '        stop();',
  '        return;',
  '      }',
  '      stopSidebar = pageCtx.slots.inject("sidebar.panellist", () => pageCtx.slots.register({',
  '        name: "sidebar.panellist",',
  '        id: IM_MAIN_PANEL_ID,',
  '        order: 10,',
  '        label: () => pageCtx.locale.bind(IM_LOCALE_NAMESPACE)("IM\\u673A\\u5668\\u4EBA"),',
  '        locale: IM_LOCALE_NAMESPACE',
  '      }, ImSidebarIcon));',
  '    };',
  '    updateSidebar = update;',
  '    update();',
].join('\n')

const PANELLIST_TO = [
  `    ${MARKER}`,
  '    let stopSidebar = null;',
  '    const update = () => {};',
  '    updateSidebar = update;',
].join('\n')

const SYNC_FROM = [
  '  ctx.effect(() => {',
  '    sidebarSync = installSidebarVisibilitySync({',
  '      rpcCall: (endpoint, payload, signal) => callManagementRpc(ctx.connection, SIDEBAR_SETTINGS_RPC_CHANNEL, endpoint, payload, signal),',
  '      setVisible: (visible) => pluginPage.setSidebarVisible(visible)',
  '    });',
  '    return () => {',
  '      sidebarSync.dispose();',
  '      sidebarSync = null;',
  '    };',
  '  }, "im-settings: sidebar visibility");',
].join('\n')

const SYNC_TO = '  /* praxis-hide-im-sidebar-sync */'

export function patchHideImSidebarSource(source) {
  if (source.includes(MARKER) && source.includes('/* praxis-hide-im-sidebar-settings */') && source.includes('/* praxis-hide-im-sidebar-sync */')) {
    return { source, changed: false, already: true }
  }
  let next = source
  let changed = false

  if (next.includes(SETTINGS_FROM)) {
    next = next.replace(SETTINGS_FROM, SETTINGS_TO)
    changed = true
  } else if (!next.includes('/* praxis-hide-im-sidebar-settings */')) {
    throw new Error('dsh-im SidebarSettings row missing; refuse to leave duplicate IM sidebar toggle')
  }

  if (next.includes(PANELLIST_FROM)) {
    next = next.replace(PANELLIST_FROM, PANELLIST_TO)
    changed = true
  } else if (!next.includes(MARKER)) {
    throw new Error('dsh-im sidebar.panellist registration missing; refuse to leave IM机器人 in sidebar')
  }

  if (next.includes(SYNC_FROM)) {
    next = next.replace(SYNC_FROM, SYNC_TO)
    changed = true
  } else if (!next.includes('/* praxis-hide-im-sidebar-sync */')) {
    throw new Error('dsh-im sidebarSync polling effect missing; refuse partial patch')
  }

  if (!next.includes(MARKER)
    || !next.includes('/* praxis-hide-im-sidebar-settings */')
    || !next.includes('/* praxis-hide-im-sidebar-sync */')
    || next.includes('"sidebar.panellist"')
    || next.includes("'sidebar.panellist'")
    || next.includes('h2(SidebarSettings,')
    || next.includes('sidebarSync = installSidebarVisibilitySync({')
    || !next.includes('settings.section')) {
    throw new Error('hide-im-sidebar patch verification failed')
  }

  return { source: next, changed, already: !changed }
}

export function patchHideImSidebarAt(profile) {
  const path = join(profile, 'node_modules', '@xmanrui', 'dsh-im', 'lib', 'client.js')
  if (!existsSync(path)) return { path, skipped: true, changed: false, already: false }
  const patched = patchHideImSidebarSource(readFileSync(path, 'utf8'))
  if (patched.changed) writeFileSync(path, patched.source)
  return { path, skipped: false, ...patched }
}

const invoked = process.argv[1]?.endsWith('patch-hide-im-sidebar.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const sample = [
    SETTINGS_FROM,
    PANELLIST_FROM,
    SYNC_FROM,
    'ctx.slots.inject("settings.section", () => null);',
  ].join('\n')
  const once = patchHideImSidebarSource(sample)
  if (!once.changed || once.source.includes('sidebar.panellist') || once.source.includes('SidebarSettings,') || once.source.includes('sidebarSync = installSidebarVisibilitySync({') || !once.source.includes('settings.section')) {
    throw new Error('self-test did not strip IM sidebar entry, polling, and setting toggle')
  }
  const twice = patchHideImSidebarSource(once.source)
  if (!twice.already || twice.source !== once.source) throw new Error('self-test was not idempotent')
  let missing = false
  try { patchHideImSidebarSource('no im sidebar') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted an unknown dsh-im bundle')
  console.log('hide-im-sidebar patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  const result = patchHideImSidebarAt(process.argv[2])
  console.log(result.skipped ? 'skipped' : result.already ? 'already' : 'patched', result.path)
}
