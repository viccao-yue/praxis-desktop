#!/usr/bin/env node
/**
 * Keep Remotion, ComfyUI, SkillHub 插件广场, and OCR 识别 available, but park
 * them under the official sidebar 更多 menu instead of the primary pin list.
 *
 * Usage:
 *   node scripts/praxis/patch-unpin-remotion.mjs <profile-root>
 *   node scripts/praxis/patch-unpin-remotion.mjs --self-test
 */
import { existsSync, globSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveProfilePackageFile } from './resolve-profile-module.mjs'

const PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-sidebar'
const MARKER = '/* praxis-unpin-remotion */'
const FROM = 'const FIXED_PANEL_ID=`plugins`;const NO_PANELS=[];function createPanelPins(){const store=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)({unpinned:NO_PANELS});'
const PREV_TO_1 = `const FIXED_PANEL_ID=\`plugins\`;const NO_PANELS=[];${MARKER}const DEFAULT_UNPINNED=[\`dsh-remotion.workbench\`];function createPanelPins(){const store=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)({unpinned:DEFAULT_UNPINNED});`
const PREV_TO_2 = `const FIXED_PANEL_ID=\`plugins\`;const NO_PANELS=[];${MARKER}const DEFAULT_UNPINNED=[\`dsh-remotion.workbench\`,\`dsh-comfyui.workbench\`];function createPanelPins(){const store=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)({unpinned:DEFAULT_UNPINNED});`
const PREV_TO_3 = `const FIXED_PANEL_ID=\`plugins\`;const NO_PANELS=[];${MARKER}const DEFAULT_UNPINNED=[\`dsh-remotion.workbench\`,\`dsh-comfyui.workbench\`,\`skillhub-plaza\`];function createPanelPins(){const store=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)({unpinned:DEFAULT_UNPINNED});`
const TO = `const FIXED_PANEL_ID=\`plugins\`;const NO_PANELS=[];${MARKER}const DEFAULT_UNPINNED=[\`dsh-remotion.workbench\`,\`dsh-comfyui.workbench\`,\`skillhub-plaza\`,\`workdsh-ocr-center\`];function createPanelPins(){const store=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)({unpinned:DEFAULT_UNPINNED});`

const FROM_PRETTY = 'const FIXED_PANEL_ID = `plugins`;\nconst NO_PANELS = [];\nfunction createPanelPins() {\n\tconst store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({ unpinned: NO_PANELS });'
const PREV_TO_1_PRETTY = `const FIXED_PANEL_ID = \`plugins\`;\nconst NO_PANELS = [];\n${MARKER}\nconst DEFAULT_UNPINNED = [\`dsh-remotion.workbench\`];\nfunction createPanelPins() {\n\tconst store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({ unpinned: DEFAULT_UNPINNED });`
const PREV_TO_2_PRETTY = `const FIXED_PANEL_ID = \`plugins\`;\nconst NO_PANELS = [];\n${MARKER}\nconst DEFAULT_UNPINNED = [\`dsh-remotion.workbench\`, \`dsh-comfyui.workbench\`];\nfunction createPanelPins() {\n\tconst store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({ unpinned: DEFAULT_UNPINNED });`
const PREV_TO_3_PRETTY = `const FIXED_PANEL_ID = \`plugins\`;\nconst NO_PANELS = [];\n${MARKER}\nconst DEFAULT_UNPINNED = [\`dsh-remotion.workbench\`, \`dsh-comfyui.workbench\`, \`skillhub-plaza\`];\nfunction createPanelPins() {\n\tconst store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({ unpinned: DEFAULT_UNPINNED });`
const TO_PRETTY = `const FIXED_PANEL_ID = \`plugins\`;\nconst NO_PANELS = [];\n${MARKER}\nconst DEFAULT_UNPINNED = [\`dsh-remotion.workbench\`, \`dsh-comfyui.workbench\`, \`skillhub-plaza\`, \`workdsh-ocr-center\`];\nfunction createPanelPins() {\n\tconst store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({ unpinned: DEFAULT_UNPINNED });`

export function patchUnpinRemotionSource(source) {
  if (source.includes(MARKER)
    && source.includes('dsh-remotion.workbench')
    && source.includes('dsh-comfyui.workbench')
    && source.includes('skillhub-plaza')
    && source.includes('workdsh-ocr-center')) {
    return { source, changed: false, already: true }
  }
  let next = source
  if (next.includes(PREV_TO_3)) next = next.replace(PREV_TO_3, TO)
  else if (next.includes(PREV_TO_3_PRETTY)) next = next.replace(PREV_TO_3_PRETTY, TO_PRETTY)
  else if (next.includes(PREV_TO_2)) next = next.replace(PREV_TO_2, TO)
  else if (next.includes(PREV_TO_2_PRETTY)) next = next.replace(PREV_TO_2_PRETTY, TO_PRETTY)
  else if (next.includes(PREV_TO_1)) next = next.replace(PREV_TO_1, TO)
  else if (next.includes(PREV_TO_1_PRETTY)) next = next.replace(PREV_TO_1_PRETTY, TO_PRETTY)
  else if (next.includes(FROM)) next = next.replace(FROM, TO)
  else if (next.includes(FROM_PRETTY)) next = next.replace(FROM_PRETTY, TO_PRETTY)
  else throw new Error('sidebar pin defaults missing; refuse to leave Remotion/ComfyUI/SkillHub/OCR in the primary list')
  if (!next.includes(MARKER)
    || !next.includes('dsh-remotion.workbench')
    || !next.includes('dsh-comfyui.workbench')
    || !next.includes('skillhub-plaza')
    || !next.includes('workdsh-ocr-center')
    || next.includes('{unpinned:NO_PANELS}')
    || next.includes('{ unpinned: NO_PANELS }')) {
    throw new Error('unpin-remotion patch did not apply')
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

export function patchUnpinRemotionAt(profile) {
  const results = []
  for (const path of collectTargets(profile)) {
    const patched = patchUnpinRemotionSource(readFileSync(path, 'utf8'))
    if (patched.changed) writeFileSync(path, patched.source)
    results.push({ file: path, ...patched })
  }
  return results
}

const invoked = process.argv[1]?.endsWith('patch-unpin-remotion.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const once = patchUnpinRemotionSource(FROM + 'return store}')
  if (!once.changed || !once.source.includes(MARKER) || !once.source.includes('dsh-remotion.workbench') || !once.source.includes('dsh-comfyui.workbench') || !once.source.includes('skillhub-plaza') || !once.source.includes('workdsh-ocr-center') || once.source.includes('{unpinned:NO_PANELS}')) {
    throw new Error('self-test did not move Remotion, ComfyUI, SkillHub & OCR under 更多')
  }
  const twice = patchUnpinRemotionSource(once.source)
  if (!twice.already || twice.source !== once.source) throw new Error('self-test was not idempotent')
  for (const [label, sample] of [['1-item', PREV_TO_1], ['2-item', PREV_TO_2], ['3-item', PREV_TO_3]]) {
    const upgraded = patchUnpinRemotionSource(sample + 'return store}')
    if (!upgraded.changed || !upgraded.source.includes('workdsh-ocr-center')) {
      throw new Error(`self-test did not upgrade ${label} unpinned list`)
    }
  }
  let missing = false
  try { patchUnpinRemotionSource('no pin store') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted an unknown sidebar bundle')
  console.log('unpin-remotion patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  patchUnpinRemotionAt(process.argv[2])
}
