/**
 * Apply organization plugin distribution to a member Profile before DSH starts.
 *
 * Design invariants:
 * - Composition single source of truth: toggleable, protected, and retired bundles
 *   are derived exclusively from `profiles/shared/composition.json` (materialized
 *   inside the bundled installation root), never from a second hardcoded catalog.
 * - Retired bundles are hard-blocked (whether delivered as `bundled` or `uploaded`)
 *   and pruned from the member profile automatically on apply.
 * - No redundant downloads or installs: uploaded archives are deduplicated by
 *   `packageName + sha256`, verified against the archive's own `package/package.json`
 *   before installation, and stale `.tgz` files are garbage-collected afterward.
 * - Atomic state: all downloads, hash checks, and installations succeed before
 *   the member `package.json` and state file are atomically replaced.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

export type OrganizationPluginSource = 'bundled' | 'uploaded'

export interface OrganizationPlugin {
  id: string
  displayName?: string
  description?: string
  source: OrganizationPluginSource
  packageName: string
  version?: string
  sha256?: string
}

export interface InstalledUploadedPlugin {
  id: string
  packageName: string
  sha256: string
}

export interface OrganizationPluginState {
  fingerprint: string
  uploaded: InstalledUploadedPlugin[]
}

export interface CompositionPolicy {
  officialBundles: readonly string[]
  productBundles: readonly string[]
  optionalBundles: readonly string[]
  defaultDisabledBundles?: readonly string[]
  retiredBundles: readonly string[]
  desktopOnlyBundles?: readonly string[]
}

export interface OrganizationPluginApplyResult {
  changed: boolean
  fingerprint: string
  uploaded: InstalledUploadedPlugin[]
  skippedRetired: string[]
  downloadedCount: number
  installedCount: number
}

const ENTERPRISE_RUNTIME_PROTECTED = [
  'workdsh-enterprise-connection',
  'workdsh-provider-identity-enterprise',
  'workdsh-plugin-enterprise-collaboration',
  'workdsh-provider-identity-local',
] as const

const PLUGIN_ID = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const SHA256 = /^[a-f0-9]{64}$/iu
const STATE_FILE = 'enterprise-org-plugins.json'
const ARCHIVES_DIR = 'org-plugin-archives'
const MAX_TAR_SCAN_BYTES = 16 * 1024 * 1024

type ProfileManifest = {
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
}

function parseCompositionJson(raw: unknown): CompositionPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('composition.json is not an object')
  }
  const doc = raw as Record<string, unknown>
  return {
    officialBundles: stringList(doc.officialBundles),
    productBundles: stringList(doc.productBundles),
    optionalBundles: stringList(doc.optionalBundles),
    defaultDisabledBundles: stringList(doc.defaultDisabledBundles),
    retiredBundles: stringList(doc.retiredBundles),
    desktopOnlyBundles: stringList(doc.desktopOnlyBundles),
  }
}

/**
 * Load composition policy from the bundled installation root (`composition.json`),
 * falling back to the repository `profiles/shared/composition.json` during dev/tests.
 */
export function loadCompositionPolicy(bundledProfile?: string): CompositionPolicy {
  const candidates: string[] = []
  if (bundledProfile) candidates.push(join(bundledProfile, 'composition.json'))
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    candidates.push(resolve(here, '../../../profiles/shared/composition.json'))
  } catch { /* bundled carrier with no repo layout */ }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    return parseCompositionJson(JSON.parse(readFileSync(candidate, 'utf8')))
  }
  return {
    officialBundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
    productBundles: [],
    optionalBundles: [],
    defaultDisabledBundles: [],
    retiredBundles: [],
    desktopOnlyBundles: [],
  }
}

function resolvePolicySets(composition: CompositionPolicy, bundledProfile?: string): {
  toggleable: Set<string>
  protectedBundles: Set<string>
  retired: Set<string>
} {
  const retired = new Set(composition.retiredBundles)
  const optional = new Set(composition.optionalBundles.filter(name => !retired.has(name)))
  const coreProduct = composition.productBundles.filter(name => !optional.has(name) && !retired.has(name))
  const protectedBundles = new Set<string>([
    ...composition.officialBundles,
    ...coreProduct,
    ...(composition.desktopOnlyBundles ?? []),
    ...ENTERPRISE_RUNTIME_PROTECTED,
  ])

  let shippedBundles: Set<string> | undefined
  if (bundledProfile) {
    const manifestPath = join(bundledProfile, 'package.json')
    if (existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProfileManifest
        shippedBundles = new Set<string>([
          ...(manifest.dsh?.profile?.bundles ?? []),
          ...Object.keys(manifest.dependencies ?? {}),
          ...Object.keys(manifest.optionalDependencies ?? {}),
        ])
      } catch { /* ignore unreadable bundled manifest */ }
    }
  }

  const toggleable = new Set<string>()
  for (const name of optional) {
    if (protectedBundles.has(name) || retired.has(name)) continue
    if (shippedBundles && !shippedBundles.has(name)) continue
    toggleable.add(name)
  }

  return { toggleable, protectedBundles, retired }
}

export function isOrganizationPluginId(value: string): boolean {
  return PLUGIN_ID.test(value)
}

export function pluginArchiveApiPath(id: string): string {
  if (!isOrganizationPluginId(id)) throw new Error('organization plugin id invalid')
  return `/api/member/tooling/plugins/${encodeURIComponent(id)}/archive`
}

function parsePlugin(value: unknown): OrganizationPlugin {
  if (!value || typeof value !== 'object') throw new Error('organization tooling plugins invalid')
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !isOrganizationPluginId(row.id)) throw new Error('organization tooling plugins invalid')
  if (row.source !== 'bundled' && row.source !== 'uploaded') throw new Error('organization tooling plugins invalid')
  const packageName = typeof row.packageName === 'string' && row.packageName ? row.packageName : row.id
  if (!isOrganizationPluginId(packageName)) throw new Error('organization tooling plugins invalid')
  if (row.source === 'uploaded' && (typeof row.sha256 !== 'string' || !SHA256.test(row.sha256))) {
    throw new Error('organization tooling plugins invalid')
  }
  return {
    id: row.id,
    source: row.source,
    packageName,
    ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}),
    ...(typeof row.description === 'string' ? { description: row.description } : {}),
    ...(typeof row.version === 'string' ? { version: row.version } : {}),
    ...(typeof row.sha256 === 'string' ? { sha256: row.sha256.toLowerCase() } : {}),
  }
}

/** Undefined means the backend has not enabled plugin distribution. */
export function parseOrganizationPlugins(value: unknown): OrganizationPlugin[] | undefined {
  if (!value || typeof value !== 'object') throw new Error('organization tooling response invalid')
  const row = value as Record<string, unknown>
  if (!('plugins' in row) || row.plugins === undefined || row.plugins === null) return undefined
  if (!Array.isArray(row.plugins)) throw new Error('organization tooling plugins invalid')
  return row.plugins.map(parsePlugin)
}

export function organizationPluginFingerprint(plugins: readonly OrganizationPlugin[]): string {
  const rows = [...plugins]
    .map(plugin => ({
      id: plugin.id,
      source: plugin.source,
      packageName: plugin.packageName,
      version: plugin.version ?? '',
      sha256: plugin.sha256 ?? '',
    }))
    .sort((left, right) => left.id.localeCompare(right.id) || left.packageName.localeCompare(right.packageName))
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex')
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Inspect `package/package.json` inside a gzipped npm tarball and return its `name` field.
 * Throws if the archive is not a valid gzipped tar containing a valid package manifest.
 */
export function readTarballPackageName(archiveBytes: Uint8Array): string {
  let tar: Buffer
  try {
    tar = gunzipSync(archiveBytes, { maxOutputLength: MAX_TAR_SCAN_BYTES })
  } catch {
    throw new Error('插件包格式无效：无法解压 tgz 归档')
  }
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/u, '')
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/u, '')
    const fullName = (rawPrefix ? `${rawPrefix}/${rawName}` : rawName).replace(/^\.\//u, '')
    const sizeOctal = header.subarray(124, 136).toString('utf8').replace(/\0.*$/u, '').trim()
    const size = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0
    if (!Number.isFinite(size) || size < 0) throw new Error('插件包格式无效：tar 头部损坏')
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) throw new Error('插件包格式无效：tar 内容截断')
    if (fullName === 'package/package.json' || fullName === 'package.json') {
      try {
        const parsed = JSON.parse(tar.subarray(dataStart, dataEnd).toString('utf8')) as { name?: unknown }
        if (typeof parsed.name === 'string' && isOrganizationPluginId(parsed.name)) {
          return parsed.name
        }
      } catch { /* fall through to error below */ }
      throw new Error('插件包缺少合法的 package.json name 字段')
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  throw new Error('插件包缺少 package/package.json')
}

export function organizationPluginStateFile(home: string): string {
  return join(home, STATE_FILE)
}

export function readOrganizationPluginState(home: string): OrganizationPluginState | undefined {
  try {
    const raw = JSON.parse(readFileSync(organizationPluginStateFile(home), 'utf8')) as Record<string, unknown>
    if (typeof raw.fingerprint !== 'string' || !Array.isArray(raw.uploaded)) return undefined
    const uploaded: InstalledUploadedPlugin[] = []
    for (const item of raw.uploaded) {
      if (typeof item === 'string' && isOrganizationPluginId(item)) {
        // Legacy v1 state format (package names only)
        uploaded.push({ id: item, packageName: item, sha256: '' })
      } else if (
        item
        && typeof item === 'object'
        && typeof (item as Record<string, unknown>).packageName === 'string'
        && typeof (item as Record<string, unknown>).sha256 === 'string'
      ) {
        const entry = item as Record<string, unknown>
        uploaded.push({
          id: typeof entry.id === 'string' ? entry.id : String(entry.packageName),
          packageName: String(entry.packageName),
          sha256: String(entry.sha256).toLowerCase(),
        })
      }
    }
    return { fingerprint: raw.fingerprint, uploaded }
  } catch { /* first apply or unreadable state */ }
  return undefined
}

function writeAtomic(file: string, content: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(temp, content, { mode: 0o600 })
  renameSync(temp, file)
}

function readProfile(profile: string): ProfileManifest {
  return JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as ProfileManifest
}

function writeProfile(profile: string, manifest: ProfileManifest): void {
  writeAtomic(join(profile, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
}

function profileBundles(manifest: ProfileManifest): string[] {
  manifest.dsh ??= {}
  manifest.dsh.profile ??= {}
  manifest.dsh.profile.bundles ??= []
  return manifest.dsh.profile.bundles
}

/** Remove any retired bundles from an existing member Profile manifest. */
export function pruneRetiredBundles(profile: string, composition?: CompositionPolicy, bundledProfile?: string): boolean {
  const policy = composition ?? loadCompositionPolicy(bundledProfile)
  const retired = new Set(policy.retiredBundles)
  if (retired.size === 0) return false
  const manifest = readProfile(profile)
  const bundles = profileBundles(manifest)
  const next = bundles.filter(name => !retired.has(name))
  if (next.length === bundles.length) return false
  manifest.dsh!.profile!.bundles = next
  writeProfile(profile, manifest)
  return true
}

function computeNextBundles(
  currentBundles: readonly string[],
  plugins: readonly OrganizationPlugin[],
  previousUploadedNames: ReadonlySet<string>,
  nextUploadedNames: ReadonlySet<string>,
  sets: { toggleable: ReadonlySet<string>, protectedBundles: ReadonlySet<string>, retired: ReadonlySet<string> },
): string[] {
  const wantedBundled = new Set(
    plugins
      .filter(plugin => plugin.source === 'bundled' && !sets.retired.has(plugin.packageName) && !sets.retired.has(plugin.id))
      .map(plugin => plugin.packageName),
  )

  const next: string[] = []
  for (const name of currentBundles) {
    if (sets.retired.has(name)) continue
    if (sets.protectedBundles.has(name)) {
      if (!next.includes(name)) next.push(name)
      continue
    }
    if (sets.toggleable.has(name)) {
      if (wantedBundled.has(name) && !next.includes(name)) next.push(name)
      continue
    }
    if (previousUploadedNames.has(name) && !nextUploadedNames.has(name)) {
      continue
    }
    if (!next.includes(name)) next.push(name)
  }

  for (const name of wantedBundled) {
    if (!sets.toggleable.has(name) || sets.protectedBundles.has(name) || sets.retired.has(name)) continue
    if (!next.includes(name)) next.push(name)
  }

  for (const name of nextUploadedNames) {
    if (sets.protectedBundles.has(name) || sets.retired.has(name)) continue
    if (!next.includes(name)) next.push(name)
  }

  return next
}

function bundlesEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index])
}

function hasCachedValidArchive(archivePath: string, expectedSha256: string): Uint8Array | undefined {
  if (!existsSync(archivePath)) return undefined
  try {
    const bytes = readFileSync(archivePath)
    if (sha256Hex(bytes) === expectedSha256) return bytes
  } catch { /* re-download */ }
  return undefined
}

function isUploadedPackageInstalled(profile: string, packageName: string): boolean {
  return existsSync(join(profile, 'node_modules', packageName, 'package.json'))
}

function cleanupUnusedArchives(archivesDir: string, keepSha256s: ReadonlySet<string>): void {
  if (!existsSync(archivesDir)) return
  for (const entry of readdirSync(archivesDir)) {
    if (!entry.endsWith('.tgz')) continue
    const digest = entry.slice(0, -4).toLowerCase()
    if (!keepSha256s.has(digest)) {
      rmSync(join(archivesDir, entry), { force: true })
    }
  }
}

export async function applyOrganizationPlugins(options: {
  home: string
  profile: string
  plugins: readonly OrganizationPlugin[]
  bundledProfile?: string
  composition?: CompositionPolicy
  downloadArchive: (id: string) => Promise<Uint8Array>
  installArchive: (archivePath: string, packageName: string) => Promise<void>
}): Promise<OrganizationPluginApplyResult> {
  const policy = options.composition ?? loadCompositionPolicy(options.bundledProfile)
  const sets = resolvePolicySets(policy, options.bundledProfile)

  const skippedRetired: string[] = []
  const admitted: OrganizationPlugin[] = []
  for (const plugin of options.plugins) {
    if (sets.retired.has(plugin.id) || sets.retired.has(plugin.packageName)) {
      skippedRetired.push(plugin.packageName)
      continue
    }
    admitted.push(plugin)
  }

  const uploaded = admitted.filter(plugin => plugin.source === 'uploaded')
  for (const plugin of uploaded) {
    if (sets.protectedBundles.has(plugin.packageName)) {
      throw new Error(`拒绝覆盖核心受保护插件：${plugin.packageName}`)
    }
    if (!plugin.sha256 || !SHA256.test(plugin.sha256)) {
      throw new Error(`插件包缺少校验值：${plugin.id}`)
    }
  }

  const previous = readOrganizationPluginState(options.home)
  const previousUploadedMap = new Map((previous?.uploaded ?? []).map(item => [item.packageName, item]))
  const previousUploadedNames = new Set((previous?.uploaded ?? []).map(item => item.packageName))
  const nextUploadedNames = new Set(uploaded.map(plugin => plugin.packageName))

  const manifest = readProfile(options.profile)
  const currentBundles = profileBundles(manifest)
  const fingerprint = organizationPluginFingerprint(admitted)
  const archivesDir = join(options.profile, ARCHIVES_DIR)

  // Stage and verify all needed uploaded plugins BEFORE mutating profile/package.json.
  const installedList: InstalledUploadedPlugin[] = []
  const toInstall: Array<{ plugin: OrganizationPlugin, archivePath: string }> = []
  let downloadedCount = 0

  if (uploaded.length > 0) {
    mkdirSync(archivesDir, { recursive: true, mode: 0o700 })
  }

  for (const plugin of uploaded) {
    const expected = plugin.sha256!.toLowerCase()
    const archivePath = join(archivesDir, `${expected}.tgz`)
    const prevRecord = previousUploadedMap.get(plugin.packageName)
    const alreadyInstalled = prevRecord?.sha256 === expected
      && hasCachedValidArchive(archivePath, expected) !== undefined
      && isUploadedPackageInstalled(options.profile, plugin.packageName)

    if (!alreadyInstalled) {
      let bytes = hasCachedValidArchive(archivePath, expected)
      if (!bytes) {
        bytes = await options.downloadArchive(plugin.id)
        downloadedCount++
        const actual = sha256Hex(bytes)
        if (actual !== expected) {
          throw new Error(`插件包校验失败：${plugin.id}`)
        }
        writeAtomic(archivePath, bytes)
      }
      const archivePackageName = readTarballPackageName(bytes)
      if (archivePackageName !== plugin.packageName) {
        rmSync(archivePath, { force: true })
        throw new Error(`插件包包名不匹配：声明 ${plugin.packageName}，归档实际为 ${archivePackageName}`)
      }
      if (sets.protectedBundles.has(archivePackageName) || sets.retired.has(archivePackageName)) {
        rmSync(archivePath, { force: true })
        throw new Error(`拒绝安装受保护或已退役插件：${archivePackageName}`)
      }
      toInstall.push({ plugin, archivePath })
    }

    installedList.push({ id: plugin.id, packageName: plugin.packageName, sha256: expected })
  }

  let installedCount = 0
  for (const item of toInstall) {
    await options.installArchive(item.archivePath, item.plugin.packageName)
    installedCount++
  }

  // Re-read manifest after any `dsh plugin add` mutations so its dependency entries are preserved,
  // then apply our exact target bundle list atomically.
  const latestManifest = installedCount > 0 ? readProfile(options.profile) : manifest
  const latestBundles = profileBundles(latestManifest)
  const finalBundles = computeNextBundles(latestBundles, admitted, previousUploadedNames, nextUploadedNames, sets)
  const bundlesChanged = !bundlesEqual(latestBundles, finalBundles)
  if (bundlesChanged) {
    latestManifest.dsh!.profile!.bundles = finalBundles
    writeProfile(options.profile, latestManifest)
  }

  const keepSha256s = new Set(installedList.map(item => item.sha256))
  cleanupUnusedArchives(archivesDir, keepSha256s)

  const stateChanged = previous?.fingerprint !== fingerprint
    || installedCount > 0
    || JSON.stringify(previous?.uploaded ?? []) !== JSON.stringify(installedList)
  if (stateChanged) {
    writeAtomic(
      organizationPluginStateFile(options.home),
      JSON.stringify({ fingerprint, uploaded: installedList } satisfies OrganizationPluginState, null, 2) + '\n',
    )
  }

  return {
    changed: bundlesChanged || installedCount > 0 || !bundlesEqual(currentBundles, finalBundles),
    fingerprint,
    uploaded: installedList,
    skippedRetired,
    downloadedCount,
    installedCount,
  }
}
