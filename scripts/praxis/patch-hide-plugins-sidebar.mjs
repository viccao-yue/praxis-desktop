#!/usr/bin/env node
/**
 * Hide the official sidebar 「插件」 entry. Opening plugins still works from
 * 更多 → 浏览更多插件 via pluginNavigation; only the duplicate pin is removed.
 *
 * Usage:
 *   node scripts/praxis/patch-hide-plugins-sidebar.mjs <profile-root>
 *   node scripts/praxis/patch-hide-plugins-sidebar.mjs --self-test
 */
import { existsSync, globSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveProfilePackageFile } from './resolve-profile-module.mjs'

const PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-plugin-manager'
const MARKER = '/* praxis-hide-plugins-sidebar */'
const PANELLIST = 'yield ctx.slots.inject(`sidebar.panellist`,()=>ctx.slots.register({name:`sidebar.panellist`,id:PANEL_ID,order:0,label:()=>t(`panel`),locale:NS},PluginsPanelIcon))'
const PANELLIST_PRETTY = 'yield ctx.slots.inject(`sidebar.panellist`, () => ctx.slots.register({ name: `sidebar.panellist`, id: PANEL_ID, order: 0, label: () => t(`panel`), locale: NS }, PluginsPanelIcon))'

export function patchHidePluginsSidebarSource(source) {
  if (source.includes(MARKER)) return { source, changed: false, already: true }
  let next = source
  if (next.includes(PANELLIST)) next = next.replace(PANELLIST, `${MARKER}`)
  else if (next.includes(PANELLIST_PRETTY)) next = next.replace(PANELLIST_PRETTY, `${MARKER}`)
  else throw new Error('plugin-manager sidebar.panellist registration missing; refuse to leave 插件 pinned')
  if (!next.includes(MARKER) || next.includes('sidebar.panellist') || !next.includes('pluginNavigation')) {
    throw new Error('hide-plugins-sidebar patch did not apply')
  }
  return { source: next, changed: true, already: false }
}

function collectTargets(root) {
  const targets = new Set()
  targets.add(resolveProfilePackageFile(root, PACKAGE_NAME, 'lib/client.js'))
  for (const match of globSync(`**/node_modules/${PACKAGE_NAME}/lib/client.js`, {
    cwd: resolve(root),
    absolute: true,
    nodir: true,
  })) {
    if (existsSync(match)) targets.add(realpathSync(match))
  }
  return [...targets]
}

export function patchHidePluginsSidebarAt(profile) {
  const results = []
  for (const path of collectTargets(profile)) {
    const patched = patchHidePluginsSidebarSource(readFileSync(path, 'utf8'))
    if (patched.changed) writeFileSync(path, patched.source)
    results.push({ file: path, ...patched })
  }
  return results
}

const invoked = process.argv[1]?.endsWith('patch-hide-plugins-sidebar.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const sample = `const disposeNavigation=ctx.reflect.provide(\`pluginNavigation\`,{openList:()=>{ctx.layout.selectPanel(PANEL_ID)}});${PANELLIST}})}`
  const once = patchHidePluginsSidebarSource(sample)
  if (!once.changed || !once.source.includes(MARKER) || once.source.includes('sidebar.panellist') || !once.source.includes('pluginNavigation')) {
    throw new Error('self-test did not remove the 插件 sidebar entry')
  }
  const twice = patchHidePluginsSidebarSource(once.source)
  if (!twice.already || twice.source !== once.source) throw new Error('self-test was not idempotent')
  let missing = false
  try { patchHidePluginsSidebarSource('no plugins panel') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted an unknown plugin-manager bundle')
  console.log('hide-plugins-sidebar patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  patchHidePluginsSidebarAt(process.argv[2])
}
