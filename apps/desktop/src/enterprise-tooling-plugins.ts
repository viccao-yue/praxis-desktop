/** Apply organization plugin distribution to a member Profile before DSH starts. */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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

export interface OrganizationPluginState {
  fingerprint: string
  uploaded: string[]
}

/** Optional product and community bundles the organization catalog may toggle. */
export const ORGANIZATION_TOGGLEABLE_BUNDLED_PLUGINS = Object.freeze([
  'workdsh-plugin-experts',
  'workdsh-plugin-library',
  'workdsh-plugin-knowledge',
  'workdsh-plugin-official-writing',
  'workdsh-plugin-projects',
  'workdsh-plugin-workbenches',
  '@cocofhu/skillhub',
  'dshmarket',
  'dsh-ui-appearance',
  'dsh-better-sidebar',
  '@xmanrui/dsh-im',
  'dsh-mnemon',
  'dsh-vision-plugin',
  'dsh-mineru',
  'dsh-remotion',
  'dsh-comfyui',
  'dsh-playwright-browser',
  '@bittersmilezzz/dsh-asr-voice',
  'dsh-free-search',
  'dsh-context',
  'dsh-connect-workbuddy',
  'dsh-session-cleaner',
] as const)

const TOGGLEABLE = new Set<string>(ORGANIZATION_TOGGLEABLE_BUNDLED_PLUGINS)
const PROTECTED_BUNDLES = new Set([
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-experimental-auto-review',
  'workdsh-plugin-connectors',
  'workdsh-plugin-skills',
  'workdsh-enterprise-connection',
  'workdsh-provider-identity-enterprise',
  'workdsh-plugin-enterprise-collaboration',
  'workdsh-provider-identity-local',
])
const PLUGIN_ID = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const SHA256 = /^[a-f0-9]{64}$/iu
const STATE_FILE = 'enterprise-org-plugins.json'

type ProfileManifest = {
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
}

export function isOrganizationPluginId(value: string): boolean {
  return PLUGIN_ID.test(value)
}

export function pluginArchiveApiPath(id: string): string {
  if (!isOrganizationPluginId(id)) throw new Error('organization plugin id invalid')
  return `/api/member/tooling/plugins/${encodeURIComponent(id)}/archive`
}

export function parseOrganizationPluginArchivePath(pathname: string): string | undefined {
  const match = /^\/api\/member\/tooling\/plugins\/([^/]+)\/archive$/u.exec(pathname)
  if (!match?.[1]) return undefined
  let id: string
  try { id = decodeURIComponent(match[1]) } catch { return undefined }
  return isOrganizationPluginId(id) ? id : undefined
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

/** Undefined means the backend has not started plugin distribution. */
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
    .sort((left, right) => left.id.localeCompare(right.id))
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex')
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function organizationPluginStateFile(home: string): string {
  return join(home, STATE_FILE)
}

export function readOrganizationPluginState(home: string): OrganizationPluginState | undefined {
  try {
    const value = JSON.parse(readFileSync(organizationPluginStateFile(home), 'utf8')) as OrganizationPluginState
    if (typeof value.fingerprint === 'string' && Array.isArray(value.uploaded) && value.uploaded.every(name => typeof name === 'string')) {
      return value
    }
  } catch { /* first apply or unreadable state */ }
  return undefined
}

function writeOrganizationPluginState(home: string, state: OrganizationPluginState): void {
  writeFileSync(organizationPluginStateFile(home), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
}

function readProfile(profile: string): ProfileManifest {
  return JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as ProfileManifest
}

function writeProfile(profile: string, manifest: ProfileManifest): void {
  writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
}

function profileBundles(manifest: ProfileManifest): string[] {
  manifest.dsh ??= {}
  manifest.dsh.profile ??= {}
  manifest.dsh.profile.bundles ??= []
  return manifest.dsh.profile.bundles
}

export function applyBundledOrganizationPlugins(profile: string, plugins: readonly OrganizationPlugin[]): boolean {
  const manifest = readProfile(profile)
  const bundles = profileBundles(manifest)
  const wanted = new Set(plugins.filter(plugin => plugin.source === 'bundled').map(plugin => plugin.packageName))
  const next = bundles.filter(name => PROTECTED_BUNDLES.has(name) || !TOGGLEABLE.has(name) || wanted.has(name))
  for (const name of wanted) {
    if (!TOGGLEABLE.has(name) || PROTECTED_BUNDLES.has(name)) continue
    if (!next.includes(name)) next.push(name)
  }
  const changed = next.length !== bundles.length || next.some((name, index) => name !== bundles[index])
  if (changed) {
    manifest.dsh!.profile!.bundles = next
    writeProfile(profile, manifest)
  }
  return changed
}

function setBundleEnabled(profile: string, packageName: string, enabled: boolean): void {
  if (PROTECTED_BUNDLES.has(packageName)) return
  const manifest = readProfile(profile)
  const bundles = profileBundles(manifest)
  const present = bundles.includes(packageName)
  if (enabled && !present) bundles.push(packageName)
  if (!enabled && present) manifest.dsh!.profile!.bundles = bundles.filter(name => name !== packageName)
  writeProfile(profile, manifest)
}

export async function applyOrganizationPlugins(options: {
  home: string
  profile: string
  plugins: readonly OrganizationPlugin[]
  downloadArchive: (id: string) => Promise<Uint8Array>
  installArchive: (archivePath: string, packageName: string) => Promise<void>
}): Promise<{ fingerprint: string, uploaded: string[] }> {
  applyBundledOrganizationPlugins(options.profile, options.plugins)
  const previous = readOrganizationPluginState(options.home)
  const uploaded = options.plugins.filter(plugin => plugin.source === 'uploaded')
  const archives = join(options.profile, 'org-plugin-archives')
  mkdirSync(archives, { recursive: true, mode: 0o700 })
  const installed: string[] = []
  for (const plugin of uploaded) {
    const expected = plugin.sha256
    if (!expected) throw new Error(`插件包缺少校验值：${plugin.id}`)
    const bytes = await options.downloadArchive(plugin.id)
    const actual = sha256Hex(bytes)
    if (actual !== expected) throw new Error(`插件包校验失败：${plugin.id}`)
    const archivePath = join(archives, `${actual}.tgz`)
    writeFileSync(archivePath, bytes, { mode: 0o600 })
    await options.installArchive(archivePath, plugin.packageName)
    setBundleEnabled(options.profile, plugin.packageName, true)
    installed.push(plugin.packageName)
  }
  const wanted = new Set(installed)
  for (const name of previous?.uploaded ?? []) {
    if (wanted.has(name)) continue
    setBundleEnabled(options.profile, name, false)
  }
  const fingerprint = organizationPluginFingerprint(options.plugins)
  writeOrganizationPluginState(options.home, { fingerprint, uploaded: installed })
  return { fingerprint, uploaded: installed }
}
