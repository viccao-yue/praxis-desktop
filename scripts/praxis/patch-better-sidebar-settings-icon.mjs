#!/usr/bin/env node
/**
 * dsh-better-sidebar paints a custom「侧边卡片」settings-nav glyph via
 * ::before, and tries to hide the shell's fallback gear. On current DSH the
 * gear lives under span.navIcon, so `> svg:first-child` misses it and the row
 * shows two icons. Hide every svg under the marked row instead. Personal and
 * enterprise share this settings shell.
 *
 * Usage:
 *   node scripts/praxis/patch-better-sidebar-settings-icon.mjs <profile-root>
 *   node scripts/praxis/patch-better-sidebar-settings-icon.mjs --self-test
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MARKER = '/* praxis-better-sidebar-settings-icon */'
const FROM = '[data-dsh-better-sidebar-settings-nav] > svg:first-child {'
const TO = `[data-dsh-better-sidebar-settings-nav] svg {${MARKER}`

export function patchBetterSidebarSettingsIconSource(source) {
  if (source.includes(MARKER)) return { source, changed: false, already: true }
  if (!source.includes(FROM)) {
    throw new Error('better-sidebar settings-nav gear hide rule missing; refuse to leave the double icon')
  }
  const next = source.replaceAll(FROM, TO)
  if (!next.includes(MARKER) || next.includes(FROM)) {
    throw new Error('better-sidebar settings-nav icon patch did not apply')
  }
  return { source: next, changed: true, already: false }
}

export function patchBetterSidebarSettingsIconAt(profile) {
  const root = join(profile, 'node_modules', 'dsh-better-sidebar')
  if (!existsSync(root)) return []
  const files = [
    join(root, 'src', 'client', 'layout.css'),
    join(root, 'lib', 'client.js'),
    join(root, 'lib', 'client-registry.js'),
  ]
  const results = []
  for (const path of files) {
    if (!existsSync(path)) continue
    const patched = patchBetterSidebarSettingsIconSource(readFileSync(path, 'utf8'))
    if (patched.changed) writeFileSync(path, patched.source)
    results.push({ file: path, ...patched })
  }
  if (!results.length) throw new Error('dsh-better-sidebar is present but no settings-nav CSS targets were found')
  return results
}

const invoked = process.argv[1]?.endsWith('patch-better-sidebar-settings-icon.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const sample = `${FROM}\n  display: none;\n}\n`
  const once = patchBetterSidebarSettingsIconSource(sample)
  if (!once.changed || once.source.includes(FROM) || !once.source.includes(MARKER) || !once.source.includes('[data-dsh-better-sidebar-settings-nav] svg {')) {
    throw new Error('self-test did not hide the nested settings gear')
  }
  const twice = patchBetterSidebarSettingsIconSource(once.source)
  if (!twice.already || twice.source !== once.source) throw new Error('self-test was not idempotent')
  let missing = false
  try { patchBetterSidebarSettingsIconSource('no better-sidebar icon css') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted an unknown better-sidebar bundle')
  console.log('better-sidebar-settings-icon patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  patchBetterSidebarSettingsIconAt(process.argv[2])
}
