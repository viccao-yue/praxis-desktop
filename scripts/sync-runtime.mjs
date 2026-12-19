#!/usr/bin/env node
/**
 * Bring the installation root (`apps/desktop/build/workdsh-runtime`) in line with
 * the current sources, for development. Every step runs only when its inputs
 * changed, judged by content fingerprints:
 *
 *   sources --build--> dist --pack--> release-dev --prepare--> installation root
 *
 * Whatever was skipped, the last step always checks that every owned package in
 * the installation root is the archive these sources pack to; a mismatch fails,
 * so stale code never starts. Release candidates go through `pnpm release:pack`.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RELEASE_PACKAGES } from '../apps/desktop/scripts/workdsh-package-boundary.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const build = join(root, 'apps/desktop/build')
const statePath = join(build, 'kaiwu-sync.json')
const lockPath = join(build, 'kaiwu-sync.lock')
const release = join(build, 'workdsh-profile-release-dev')
const enterpriseCache = join(build, 'kaiwu-enterprise-dev')
const runtime = join(build, 'workdsh-runtime')
const profile = join(runtime, 'profiles/kaiwu')
const ENTERPRISE = ['workdsh-enterprise-connection', 'workdsh-provider-identity-enterprise', 'workdsh-plugin-enterprise-collaboration']
// Inputs of packing and of preparing the installation, besides the packages themselves.
const PACK_INPUTS = ['apps/desktop/scripts', 'profiles', 'upstream.json']
const PREPARE_INPUTS = ['apps/desktop/scripts', 'profiles', 'scripts/praxis', 'packages/instance', 'upstream.json', 'package.json']
const GLOBAL_INPUTS = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'upstream.json']

const pnpmManifest = createRequire(join(root, 'package.json')).resolve('pnpm')
const pnpmCli = join(dirname(pnpmManifest), JSON.parse(readFileSync(pnpmManifest, 'utf8')).bin.pnpm)
const readJson = (path, fallback) => JSON.parse(fallback !== undefined && !existsSync(path) ? fallback : readFileSync(path, 'utf8'))
const readText = path => existsSync(path) ? readFileSync(path, 'utf8') : undefined
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const seconds = started => ((Date.now() - started) / 1000).toFixed(1) + 's'

function run(label, command, args, options = {}) {
  const started = Date.now()
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    if (options.stdio !== 'inherit') process.stderr.write((result.stdout ?? '') + (result.stderr ?? ''))
    throw new Error(`${label} failed (exit ${result.status})`)
  }
  console.log(`[runtime] ${label}: ${seconds(started)}`)
}
const pnpm = (label, args) => run(label, process.execPath, [pnpmCli, ...args])

/** Delete a directory after this process exits; Windows needs minutes for a runtime tree. */
function removeLater(path) {
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/c', 'rmdir', '/s', '/q', path], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn('rm', ['-rf', path], { detached: true, stdio: 'ignore' })
  child.unref()
}

process.on('uncaughtException', error => {
  console.error('[runtime] ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
})

// ---------- one sync at a time ----------
mkdirSync(build, { recursive: true })
function acquireLock() {
  try {
    writeFileSync(lockPath, String(process.pid), { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const holder = Number(readFileSync(lockPath, 'utf8'))
    let alive = false
    try { process.kill(holder, 0); alive = true } catch {}
    if (alive) throw new Error(`another runtime sync is running (pid ${holder}); wait for it to finish`)
    unlinkSync(lockPath)
    writeFileSync(lockPath, String(process.pid), { flag: 'wx' })
  }
}
acquireLock()
process.on('exit', () => { try { unlinkSync(lockPath) } catch {} })

// ---------- fingerprints ----------
const state = existsSync(statePath) ? readJson(statePath) : {}
const previousFiles = state.files ?? {}
const files = {}
/** Content hash with a size+mtime cache, so an unchanged tree costs only stat calls. */
function fileHash(path) {
  let info
  try { info = statSync(join(root, path)) } catch { return undefined }
  if (!info.isFile()) return undefined
  const key = info.size + ':' + info.mtimeMs
  const cached = previousFiles[path]
  const hash = cached?.[0] === key ? cached[1] : createHash('sha1').update(readFileSync(join(root, path))).digest('hex')
  files[path] = [key, hash]
  return hash
}
function digest(paths, ...extra) {
  const hash = createHash('sha256').update('kaiwu-sync-1\n' + extra.join('\n') + '\n')
  for (const path of [...paths].sort()) {
    const content = fileHash(path)
    if (content) hash.update(path + '\0' + content + '\n')
  }
  return hash.digest('hex')
}
const gitFiles = (...paths) => execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard', '-z', '--', ...paths],
  { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20 }).split('\0').filter(Boolean)
/** Files under a directory that git ignores (build output), as repository paths. */
function outputFiles(dir) {
  const absolute = join(root, dir)
  if (!existsSync(absolute)) return []
  return readdirSync(absolute, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
}

// Workspace packages, from the same globs pnpm uses.
const workspace = new Map()
for (const match of readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8').matchAll(/^\s*-\s*'([^'*]+)\/\*'\s*$/gmu)) {
  for (const entry of readdirSync(join(root, match[1]), { withFileTypes: true })) {
    const dir = match[1] + '/' + entry.name
    if (entry.isDirectory() && existsSync(join(root, dir, 'package.json'))) {
      const manifest = readJson(join(root, dir, 'package.json'))
      workspace.set(manifest.name, { dir, manifest, files: [] })
    }
  }
}
const dependenciesOf = name => {
  const { manifest } = workspace.get(name)
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies })
    .filter(dependency => dependency !== name && workspace.has(dependency)).sort()
}
// Every file belongs to its deepest package; the rest of packages/ (shared build
// tooling) and the root manifests are inputs of every package.
const packageDirs = [...workspace.values()].sort((a, b) => b.dir.length - a.dir.length)
const globalFiles = [...GLOBAL_INPUTS]
for (const path of gitFiles('packages')) {
  const owner = packageDirs.find(({ dir }) => path.startsWith(dir + '/'))
  if (owner) owner.files.push(path)
  else globalFiles.push(path)
}

function fingerprints() {
  const global = digest(globalFiles)
  const memo = new Map()
  const of = name => {
    if (memo.has(name)) return memo.get(name) ?? name
    memo.set(name, undefined)
    const value = digest(workspace.get(name).files, global, ...dependenciesOf(name).map(dependency => dependency + '=' + of(dependency)))
    memo.set(name, value)
    return value
  }
  return of
}
const closure = []
const visit = name => {
  if (closure.includes(name)) return
  for (const dependency of dependenciesOf(name)) visit(dependency)
  closure.push(name)
}
for (const name of [...RELEASE_PACKAGES, ...ENTERPRISE]) visit(name)
const distDigest = name => digest(outputFiles(workspace.get(name).dir + '/dist'))

const saved = { ...state }
const save = patch => writeFileSync(statePath, JSON.stringify(Object.assign(saved, { files }, patch)))

// ---------- 1. build what changed, dependencies first ----------
const built = { ...state.built }
let fingerprint = fingerprints()
const rebuilt = []
for (const name of closure) {
  if (ENTERPRISE.includes(name) || !workspace.get(name).manifest.scripts?.build) continue
  const record = built[name]
  if (record?.fingerprint === fingerprint(name) && record.dist === distDigest(name)) continue
  delete built[name]
  pnpm('build ' + name, ['--filter', name, 'build'])
  rebuilt.push(name)
}
// Builds may regenerate tracked sources (skills); record what is on disk now.
fingerprint = fingerprints()
for (const name of closure) {
  if (!ENTERPRISE.includes(name) && workspace.get(name).manifest.scripts?.build) built[name] = { fingerprint: fingerprint(name), dist: distDigest(name) }
}
save({ built })

// ---------- 2. pack when an archive's inputs changed ----------
const packKey = digest(gitFiles(...PACK_INPUTS), ...RELEASE_PACKAGES.map(name => name + '=' + fingerprint(name)))
const enterpriseKey = digest([], ...ENTERPRISE.map(name => name + '=' + fingerprint(name)))
const enterpriseManifestPath = join(enterpriseCache, 'enterprise-plugin-manifest.json')
let enterpriseChanged = false
if (state.enterpriseKey !== enterpriseKey || !existsSync(enterpriseManifestPath)) {
  const next = enterpriseCache + '.next'
  rmSync(next, { recursive: true, force: true })
  run('pack enterprise connection', process.execPath, [join(root, 'packages/tooling/scripts/pack-enterprise-connection.mjs'), next])
  rmSync(enterpriseCache, { recursive: true, force: true })
  renameSync(next, enterpriseCache)
  enterpriseChanged = true
  save({ enterpriseKey })
}
const releaseManifestPath = join(release, 'release-manifest.json')
const enterprise = readJson(enterpriseManifestPath)
if (state.packKey !== packKey || enterpriseChanged || !existsSync(releaseManifestPath)
  || readText(join(release, 'enterprise-plugins/enterprise-plugin-manifest.json')) !== readText(enterpriseManifestPath)) {
  const next = release + '.next'
  rmSync(next, { recursive: true, force: true })
  run('pack owned packages', process.execPath, [join(root, 'apps/desktop/scripts/pack-workdsh-profile.mjs'), join(root, 'packages'), next])
  cpSync(enterpriseCache, join(next, 'enterprise-plugins'), { recursive: true })
  rmSync(release, { recursive: true, force: true })
  renameSync(next, release)
  save({ packKey })
}
const manifest = readJson(releaseManifestPath)

// ---------- 3. prepare the installation when the release or its recipe changed ----------
const cacheFile = name => join(runtime, 'package-cache', name)
/** Why the installation root is not what these sources pack to; empty when it is. */
function staleness() {
  if (!existsSync(join(profile, 'package.json')) || !existsSync(join(profile, 'profile-installation.json'))) return ['no installation yet']
  const installed = readJson(join(profile, 'package.json'))
  const spec = name => installed.dependencies?.[name] ?? installed.optionalDependencies?.[name]
  const problems = []
  for (const item of manifest.packages) {
    const expected = 'file:../../package-cache/' + item.filename
    if (spec(item.name) !== expected) problems.push(`${item.name}: installed ${spec(item.name) ?? 'nothing'}, sources pack ${item.filename}`)
    else if (!existsSync(cacheFile(item.filename)) || sha256(cacheFile(item.filename)) !== item.sha256) problems.push(`${item.name}: cached archive differs from ${item.filename}`)
    else if (readJson(join(profile, 'node_modules', item.name, 'package.json'), '{}').version !== item.version) problems.push(`${item.name}: installed version differs from ${item.version}`)
  }
  if (!spec(enterprise.name)?.endsWith('/' + enterprise.filename)) problems.push(`${enterprise.name}: installed ${spec(enterprise.name) ?? 'nothing'}`)
  else if (!existsSync(cacheFile(enterprise.filename)) || sha256(cacheFile(enterprise.filename)) !== enterprise.sha256) problems.push(`${enterprise.name}: cached archive differs from the sources`)
  return problems
}

/** Processes that load code from the installation root: Desktop, its Host, Web member Hosts. */
function runtimeUsers() {
  const listing = process.platform === 'win32'
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(
      "$ProgressPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name='node.exe' OR Name='electron.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }", 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    : execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
  const repository = root.toLowerCase().replaceAll('\\', '/')
  return listing.split(/\r?\n/u).map(line => line.trim()).filter(line => {
    const text = line.toLowerCase().replaceAll('\\', '/')
    return text.includes(repository) && Number(line.split(' ')[0]) !== process.pid
      && (text.includes('praxis-host/host.mjs') || text.includes('/workdsh-runtime/') || /electron(\.exe)?["']?\s+\S*apps\/desktop/u.test(text))
  })
}

const prepareKey = digest(gitFiles(...PREPARE_INPUTS), sha256(releaseManifestPath), enterprise.sha256, process.env.WORKDSH_PREPARE_FULL ?? '')
let stale = staleness()
if (state.prepareKey !== prepareKey || stale.length > 0) {
  const users = runtimeUsers()
  if (users.length > 0) {
    throw new Error('the installation root must be updated, but it is in use. Close Desktop and stop the Web front door, then start again:\n  '
      + users.map(line => line.slice(0, 200)).join('\n  '))
  }
  run('prepare installation', process.execPath, [join(root, 'apps/desktop/scripts/prepare-workdsh-runtime.mjs')],
    { stdio: 'inherit', env: { ...process.env, WORKDSH_RELEASE_DIRECTORY: release } })
  stale = staleness()
}
for (const entry of readdirSync(build)) if (entry.startsWith('workdsh-runtime.before-')) removeLater(join(build, entry))

// ---------- 4. the installation root must be exactly these sources ----------
if (stale.length > 0) throw new Error('the installation root does not match the sources (WORKDSH_PREPARE_FULL=1 pnpm runtime rebuilds it from scratch):\n  ' + stale.join('\n  '))
save({ built, packKey, enterpriseKey, prepareKey })
console.log(`[runtime] installation matches the sources (${manifest.packages.length} owned packages${rebuilt.length ? ', rebuilt ' + rebuilt.join(', ') : ''})`)
