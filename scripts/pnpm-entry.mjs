/**
 * The pnpm entry point the release scripts drive.
 *
 * Never corepack: it leaves COREPACK_ROOT in the child environment, and a lifecycle
 * script that calls pnpm again re-enters corepack and trips the packageManager
 * version gate.
 *
 * A clean checkout has no `node_modules`, so the workspace pnpm only becomes
 * resolvable once the release bootstrap has installed it. Until then drive the pnpm
 * the machine already provides (CI provisions the version `packageManager` pins).
 * Callers resolve per invocation so every later step runs the workspace-locked entry.
 *
 * `resolveModule` is a test seam: it injects the module resolver so a unit test can
 * assert the fallback without depending on whether the host machine happens to have
 * an installed pnpm above the given root.
 */

import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export function pnpmEntryPoint({
  root,
  platform,
  env = process.env,
  resolveModule = name => createRequire(join(root, 'package.json')).resolve(name),
}) {
  const override = env.WORKDSH_PNPM_CLI
  if (override !== undefined && override !== '') return { command: process.execPath, args: [resolve(override)], shell: false }
  try {
    const manifest = resolveModule('pnpm')
    return {
      command: process.execPath,
      args: [join(dirname(manifest), JSON.parse(readFileSync(manifest, 'utf8')).bin.pnpm)],
      shell: false,
    }
  } catch {
    // No workspace install yet. `pnpm` is a batch/sh wrapper here, so Windows needs a shell.
    return { command: platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args: [], shell: platform === 'win32' }
  }
}
