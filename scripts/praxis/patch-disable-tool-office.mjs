#!/usr/bin/env node
/**
 * Permanently disable official `@deepseek-ai/dsh-tool-office` inside shipped
 * DSH agent presets (`standard.patch.yml` and `ptc.patch.yml`).
 *
 * Official `dsh-tool-office` (`office_render` / `office_convert` / `office_recalculate`)
 * and its LibreOfficeKit backend conflict with kaiwu's own asset & official-writing
 * pipelines. Host rows `office-kit` and `skill-office` are disabled declaratively in
 * `packages/plugins/assets/cordis.patch.yml`; this fail-closed patch disables the
 * preset-internal `tool-office` rows so no session (including legacy sessions) can
 * mount or invoke them.
 *
 * Usage:
 *   node scripts/praxis/patch-disable-tool-office.mjs <profile-root>
 *   node scripts/praxis/patch-disable-tool-office.mjs --self-test
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MARKER = '# praxis-disable-tool-office'
const PRESET_FILES = ['standard.patch.yml', 'ptc.patch.yml']

const ROW_FROM = [
  "          - id: tool-office",
  "            name: '@deepseek-ai/dsh-tool-office'",
].join('\n')

const ROW_TO = [
  `          ${MARKER}`,
  "          - id: tool-office",
  "            name: '@deepseek-ai/dsh-tool-office'",
  "            disabled: true",
].join('\n')

export function patchDisableToolOfficeSource(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const normalized = eol === '\r\n' ? source.replaceAll('\r\n', '\n') : source

  if (normalized.includes(MARKER)) {
    if (!normalized.includes(ROW_TO)) {
      throw new Error('dsh-web-app preset has praxis-disable-tool-office marker without expected disabled row')
    }
    return { source, changed: false, already: true }
  }

  const firstIdx = normalized.indexOf(ROW_FROM)
  if (firstIdx === -1) {
    throw new Error('dsh-web-app preset tool-office row missing or changed; refuse to leave dsh-tool-office active')
  }
  if (normalized.indexOf(ROW_FROM, firstIdx + ROW_FROM.length) !== -1) {
    throw new Error('dsh-web-app preset contains multiple tool-office rows; refuse ambiguous patch')
  }

  const nextNormalized = normalized.replace(ROW_FROM, ROW_TO)
  if (!nextNormalized.includes(ROW_TO)) {
    throw new Error('disable-tool-office patch verification failed')
  }
  const next = eol === '\r\n' ? nextNormalized.replaceAll('\n', '\r\n') : nextNormalized
  return { source: next, changed: true, already: false }
}

export function patchDisableToolOfficeAt(profile) {
  const presetsDir = join(profile, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets')
  if (!existsSync(presetsDir)) {
    throw new Error(`Missing @deepseek-ai/dsh-web-app presets directory: ${presetsDir}`)
  }
  const results = []
  for (const file of PRESET_FILES) {
    const path = join(presetsDir, file)
    if (!existsSync(path)) {
      throw new Error(`Missing @deepseek-ai/dsh-web-app preset file: ${path}`)
    }
    const patched = patchDisableToolOfficeSource(readFileSync(path, 'utf8'))
    if (patched.changed) writeFileSync(path, patched.source)
    results.push({ path, ...patched })
  }
  return results
}

const invoked = process.argv[1]?.endsWith('patch-disable-tool-office.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const sample = [
    '          - id: present',
    "            name: '@deepseek-ai/dsh-tool-present'",
    ROW_FROM,
    '          - id: tool-plugin-manager',
    "            name: '@deepseek-ai/dsh-plugin-manager/tools'",
  ].join('\n')
  const once = patchDisableToolOfficeSource(sample)
  if (!once.changed || !once.source.includes(ROW_TO)) {
    throw new Error('self-test did not disable tool-office row')
  }
  const twice = patchDisableToolOfficeSource(once.source)
  if (!twice.already || twice.changed || twice.source !== once.source) {
    throw new Error('self-test was not idempotent')
  }
  const crlfSample = sample.replaceAll('\n', '\r\n')
  const crlfOnce = patchDisableToolOfficeSource(crlfSample)
  if (!crlfOnce.changed || !crlfOnce.source.includes('disabled: true\r\n')) {
    throw new Error('self-test did not preserve CRLF')
  }
  let missing = false
  try { patchDisableToolOfficeSource('no tool office row') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted unknown preset source')
  console.log('disable-tool-office patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  const results = patchDisableToolOfficeAt(process.argv[2])
  for (const r of results) {
    console.log(r.already ? 'already' : 'patched', r.path)
  }
}
