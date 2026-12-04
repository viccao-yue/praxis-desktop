#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DSH_VERSION } from '../apps/desktop/scripts/runtime-version.mjs'
import { RELEASE_PACKAGES } from '../apps/desktop/scripts/workdsh-package-boundary.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packagesRoot = join(root, 'packages')
const args = process.argv.slice(2)
const sourceArg = args.find(arg => arg.startsWith('--source='))
if (args.length !== 1 || !sourceArg || !['local', 'published'].includes(sourceArg.slice('--source='.length))) {
  throw new Error('Usage: node scripts/package-desktop-release.mjs --source=local|published')
}
const source = sourceArg.slice('--source='.length)
const platform = process.platform
if (platform !== 'darwin' && platform !== 'win32') {
  throw new Error(`Desktop installer packaging requires macOS or Windows; found ${platform}`)
}

/**
 * The pnpm entry point this script drives.
 *
 * Never corepack: it leaves COREPACK_ROOT in the child environment, and a lifecycle
 * script that calls pnpm again re-enters corepack and trips the packageManager
 * version gate. `WORKDSH_PNPM_CLI` is a test seam — the release-bootstrap test needs
 * to prove "install first, then load the validators" without running an install.
 *
 * A clean checkout has no `node_modules`, so the workspace pnpm only becomes
 * resolvable once this script has installed it. Until then drive the pnpm the
 * machine already provides (CI provisions the version `packageManager` pins), and
 * resolve again per call so every later step runs the workspace-locked entry point.
 */
function pnpmEntryPoint() {
  const override = process.env.WORKDSH_PNPM_CLI
  if (override !== undefined && override !== '') return { command: process.execPath, args: [resolve(override)] }
  try {
    const manifest = createRequire(join(root, 'package.json')).resolve('pnpm')
    return { command: process.execPath, args: [join(dirname(manifest), JSON.parse(readFileSync(manifest, 'utf8')).bin.pnpm)] }
  } catch {
    // No workspace install yet. `pnpm` is a batch/sh wrapper here, so it needs a shell.
    return { command: platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args: [], shell: platform === 'win32' }
  }
}

function run(label, command, commandArgs, { cwd = root, env = process.env, shell = false } = {}) {
  console.log(`\n==> ${label}`)
  const result = spawnSync(command, commandArgs, { cwd, env, shell, stdio: 'inherit' })
  if (result.error) throw new Error(`${label} could not start ${command}: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status}`)
}

const runPnpm = (label, pnpmArgs, options) => {
  const pnpm = pnpmEntryPoint()
  return run(label, pnpm.command, [...pnpm.args, ...pnpmArgs], { ...options, shell: pnpm.shell ?? false })
}

// One workspace, one lockfile: the same install serves the shared packages and
// the Desktop carrier.
runPnpm('Install workspace dependencies', ['install', '--frozen-lockfile'])
// Profile validators depend on packages installed by this bootstrap step.
const { verifyProfileRelease, verifyReleaseArchives } = await import('../apps/desktop/scripts/verify-profile-release.mjs')
runPnpm('Check Desktop packaging', ['--filter', 'dsh-plugin-desktop', platform === 'win32' ? 'check:win-package' : 'check:mac-package'])

const version = JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')).version
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const releaseDirectory = join(root, 'apps/desktop', 'build', `workdsh-profile-release-${source}-${commit.slice(0, 12)}-${Date.now()}`)

if (source === 'local') {
  runPnpm('Build the shared kaiwu packages', ['-r', '--filter', './packages/**', 'run', 'build'])
  run('Pack this commit\'s Desktop feature composition', process.execPath, [join(root, 'apps/desktop', 'scripts', 'pack-workdsh-profile.mjs'), packagesRoot, releaseDirectory])
  run('Pack enterprise connection delivery archive', process.execPath, [join(packagesRoot, 'tooling', 'scripts', 'pack-enterprise-connection.mjs'), join(releaseDirectory, 'enterprise-plugins')])
  const desktopManifestPath = join(releaseDirectory, 'release-manifest.json')
  const desktopManifest = JSON.parse(readFileSync(desktopManifestPath, 'utf8'))
  if (desktopManifest.sourceCommit !== commit || desktopManifest.sourceDirty) {
    const changed = execFileSync('git', ['diff', '--name-only', '--ignore-submodules=dirty', 'HEAD', '--', 'packages', 'profiles', 'upstream.json'], { cwd: root, encoding: 'utf8' }).trim()
    throw new Error(`The Desktop Profile archives are not a clean package of this commit: commit=${desktopManifest.sourceCommit}/${commit}, sourceDirty=${desktopManifest.sourceDirty}, changed=${changed || '(none)'}`)
  }
} else {
  const base = `https://github.com/techflag/workdsh/releases/download/v${version}`
  const download = async (name, destination) => {
    const response = await fetch(`${base}/${name}`, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`Published Desktop Profile asset is unavailable: ${name} (${response.status})`)
    writeFileSync(destination, Buffer.from(await response.arrayBuffer()))
  }
  mkdirSync(releaseDirectory, { recursive: true })
  const manifestPath = join(releaseDirectory, 'release-manifest.json')
  await download('desktop-release-manifest.json', manifestPath)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  verifyProfileRelease(manifest, DSH_VERSION, RELEASE_PACKAGES)
  if (manifest.kind !== 'workdsh-desktop-source-candidate' || manifest.version !== version || manifest.sourceDirty || !/^[a-f0-9]{40}$/u.test(manifest.sourceCommit ?? '')) {
    throw new Error('Published Desktop Profile has invalid release provenance')
  }
  for (const item of manifest.packages) {
    if (!/^[a-z0-9][a-z0-9.-]*\.tgz$/u.test(item.filename) || !/^[a-f0-9]{64}$/u.test(item.sha256 ?? '')) {
      throw new Error('Published Desktop Profile has invalid archive metadata')
    }
    await download(item.filename, join(releaseDirectory, item.filename))
  }
  verifyReleaseArchives(manifest, releaseDirectory)
}

const runtimeEnv = { ...process.env, WORKDSH_RELEASE_DIRECTORY: releaseDirectory }
runPnpm('Prepare the single kaiwu DSH Profile', ['--filter', 'dsh-plugin-desktop', 'prepare:workdsh-runtime'], { env: runtimeEnv })
runPnpm('Prepare bundled Python and Node.js', ['--filter', 'dsh-plugin-desktop', 'prepare:workdsh-primary-runtime'], { env: runtimeEnv })
runPnpm('Prepare official command management adapters', ['--filter', 'dsh-plugin-desktop', 'prepare:workdsh-command'], { env: runtimeEnv })
run('Build the Desktop installer', process.execPath, [join(root, 'apps/desktop', 'scripts', platform === 'win32' ? 'package-win.ts' : 'package-mac.ts')], {
  env: { ...runtimeEnv, DSH_PACKAGE_CHECK_ALREADY_RAN: '1' },
})

console.log(`\nDesktop package completed using ${source === 'local' ? 'this commit\'s kaiwu packages' : 'the published kaiwu Profile'}.`)
