/** Writable Profile/configuration over the official installation anchor. No custom Loader. */
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEFAULT_SCHEMA, Type, load, dump } from 'js-yaml'
import { syncBundledCompatibility } from './runtime-compatibility.ts'
import { cachedPackageManager } from './plugin-archive-cache.ts'
import { enterpriseNamespace } from './connection-mode.ts'
import { enterpriseArchivePrefix, enterprisePluginNames } from './enterprise-plugins.ts'
import type { EnterpriseMember, Authority } from './enterprise-auth.ts'

type ProfilePackage = { dependencies?: Record<string, string>, optionalDependencies?: Record<string, string>, dsh?: { profile?: { bundles?: string[] } }, [key: string]: unknown }
const BASE_STATE = '.workdsh-desktop-base.json'
const isEnterpriseArchivePin = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith(enterpriseArchivePrefix)
const json = (file: string): ProfilePackage => JSON.parse(readFileSync(file, 'utf8')) as ProfilePackage
const writeIfChanged = (file: string, content: string): void => {
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return
  writeFileSync(file, content, { mode: 0o600 })
}
const writeJson = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
const writeJsonIfChanged = (file: string, value: unknown): void => writeIfChanged(file, JSON.stringify(value, null, 2) + '\n')
function memberDefaults(release: ProfilePackage): ProfilePackage {
  const connection = release.optionalDependencies?.['workdsh-enterprise-connection']
    ?? release.dependencies?.['workdsh-enterprise-connection']
  const dsh = release.dsh ? structuredClone(release.dsh) : undefined
  // Personal mode keeps local identity and zero Home-owned dependencies: like Web,
  // bundled bundles (including 企业连接) resolve directly from the installation anchor,
  // avoiding per-Home pnpm install and node_modules duplication. Identity and
  // collaboration activate only after enterprise login.
  if (dsh?.profile?.bundles) {
    dsh.profile.bundles = dsh.profile.bundles.filter(name => !name.startsWith('workdsh-provider-identity-enterprise')
      && !name.startsWith('workdsh-plugin-enterprise-collaboration'))
    if (typeof connection === 'string' && !dsh.profile.bundles.includes('workdsh-enterprise-connection')) {
      dsh.profile.bundles.push('workdsh-enterprise-connection')
    }
  }
  return { name: 'workdsh-member-profile', private: true, type: 'module', packageManager: release.packageManager,
    dependencies: {}, ...(dsh ? { dsh } : {}) }
}

/** IM 机器人 stays under Settings; hide the duplicate sidebar entry by default. */
function hideImSidebar(home: string): void {
  const sidebar = join(home, 'integrations', 'dsh-im')
  mkdirSync(sidebar, { recursive: true, mode: 0o700 })
  writeJsonIfChanged(join(sidebar, 'sidebar-settings.json'), { version: 1, mode: 'hide' })
}

const EMAIL_SIDEBAR = "ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id, order, label }, function WorkbenchIcon({ size }) { return h(Icon, { name: icon, size }); }));"
const EMAIL_WORKBENCH = "W.register(ctx,{id:'dsh-email.workbench',label:()=>dt('邮件','Email'),icon:'mail',component:EmailSettingsSection,order:54});"

/**
 * Mail stays under 设置 only. `plugin install` reinstalls dsh-email from npm and
 * would restore the sidebar workbench; re-strip it on every Home prepare/start.
 */
export function hideEmailWorkbench(home: string): void {
  const client = join(home, 'profiles', 'kaiwu', 'node_modules', 'dsh-email', 'lib', 'client.js')
  if (!existsSync(client)) return
  const source = readFileSync(client, 'utf8')
  let next = source
  if (next.includes(EMAIL_SIDEBAR)) next = next.replaceAll(EMAIL_SIDEBAR, '')
  if (next.includes(EMAIL_WORKBENCH)) next = next.replaceAll(EMAIL_WORKBENCH, '')
  if (next === source) return
  if (!next.includes('settings.section')
    || next.includes('dsh-email.workbench')
    || next.includes("ctx.slots.inject('sidebar.panellist'")
    || next.includes('ctx.slots.inject("sidebar.panellist"')) {
    throw new Error('邮件侧栏隐藏未完整应用，拒绝留下侧栏入口')
  }
  writeFileSync(client, next, { mode: 0o600 })
}

/** dsh-mineru drop uses sessions.list.current; 0.2.1 exposes the open Session via mainView. */
const MINERU_SESSION_OLD = 'var currentSession = function () { return ctx.sessions.list.getSnapshot().current; };'
const MINERU_SESSION_NEW = `var currentSession = function () {
  var state = ctx.sessions.list.getSnapshot();
  if (state.current) return state.current;
  var rows = state.byId ? Object.values(state.byId) : [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (((row.retainedBy && row.retainedBy.mainView) || 0) > 0) return row.id;
  }
  return undefined;
};`

/** Patch MinerU drag-drop session lookup in Home and/or bundled Profile trees. */
export function fixMineruDropSession(...roots: string[]): void {
  for (const root of roots) {
    for (const client of [
      join(root, 'profiles', 'kaiwu', 'node_modules', 'dsh-mineru', 'lib', 'client.js'),
      join(root, 'node_modules', 'dsh-mineru', 'lib', 'client.js'),
    ]) {
      if (!existsSync(client)) continue
      const source = readFileSync(client, 'utf8')
      if (!source.includes(MINERU_SESSION_OLD)) continue
      const next = source.replaceAll(MINERU_SESSION_OLD, MINERU_SESSION_NEW)
      if (!next.includes('retainedBy.mainView') || next.includes(MINERU_SESSION_OLD)) {
        throw new Error('MinerU 拖入会话判定补丁未完整应用')
      }
      writeFileSync(client, next, { mode: 0o600 })
    }
  }
}

/** Fresh personal Profiles hide better-sidebar Git / Diff tabs; settings can re-enable. */
const PERSONAL_SIDEBAR_DEFAULTS = `- id: better-sidebar
  config:
    tabsEnabled:
      git: false
      diff: false
`

const CONTEXT_PACKAGE = 'dsh-context'
const CONTEXT_DEFAULTS = 'praxis-default-context.patch.yml'
const MNEMON_DEFAULTS = 'praxis-default-mnemon.patch.yml'
const CHAT_DEFAULTS = 'praxis-default-chat.patch.yml'
const MNEMON_DEFAULT_IDS = new Set(['mnemon', 'mnemon-strategy-auto-capture', 'mnemon-strategy-light-context', 'mnemon-source-skills'])
// The official Profile accepts !!js expressions. Preserve the tag without evaluating it.
// Avoid TypeScript parameter properties: packaged Host checks run this file under
// the bundled Node strip-only loader, which rejects that syntax.
class ProfileExpression {
  source: string
  constructor(source: string) {
    this.source = source
  }
}
const PROFILE_PATCH_SCHEMA = DEFAULT_SCHEMA.extend(new Type('tag:yaml.org,2002:js', {
  kind: 'scalar', construct: value => new ProfileExpression(value),
  instanceOf: ProfileExpression, represent: (value: ProfileExpression) => value.source,
}))
type ProfilePatchRow = { id?: string, config?: unknown, disabled?: unknown, insert?: { id?: string, config?: unknown }[] }
function readProfilePatches(path: string): ProfilePatchRow[] {
  const parsed = existsSync(path) ? load(readFileSync(path, 'utf8'), { schema: PROFILE_PATCH_SCHEMA }) ?? [] : []
  if (!Array.isArray(parsed)) throw new Error('Profile 补丁必须是 YAML 列表')
  return parsed
}
function seedContextDefaults(source: string, profile: string): void {
  const filename = join(profile, 'cordis.patch.yml')
  const patches = readProfilePatches(filename)
  if (patches.some(row => row?.id === CONTEXT_PACKAGE && row.config !== undefined
    || Array.isArray(row?.insert) && row.insert.some(entry => entry?.id === CONTEXT_PACKAGE && entry.config !== undefined))) return
  const defaults = readProfilePatches(join(source, CONTEXT_DEFAULTS))
  if (defaults.length !== 1 || defaults[0]?.id !== CONTEXT_PACKAGE || !defaults[0].config) throw new Error('安装包缺少上下文插件默认配置')
  writeFileSync(filename, dump([...patches, ...defaults], { schema: PROFILE_PATCH_SCHEMA }), { mode: 0o600 })
}

/**
 * Seed Memory System composition once into the writable Home patch.
 * Enables auto-capture + light-context on layered strategy (Mac product baseline).
 * Skips when the user already saved mnemon / strategy rows so Settings remain authoritative.
 */
function seedMnemonDefaults(source: string, profile: string): void {
  const filename = join(profile, 'cordis.patch.yml')
  const patches = readProfilePatches(filename)
  if (patches.some(row => typeof row?.id === 'string' && MNEMON_DEFAULT_IDS.has(row.id))) return
  const defaults = readProfilePatches(join(source, MNEMON_DEFAULTS))
  if (defaults.length === 0 || defaults[0]?.id !== 'mnemon' || !defaults[0].config) throw new Error('安装包缺少记忆系统默认配置')
  writeFileSync(filename, dump([...patches, ...defaults], { schema: PROFILE_PATCH_SCHEMA }), { mode: 0o600 })
}

/**
 * Seed Chat display defaults (compact 工作步骤展示 & 性能与用量) once into the writable Home patch.
 * Skips when the user already saved a `ui-chat` row so Settings edits keep winning.
 */
function seedChatDefaults(source: string, profile: string): void {
  const defaultsPath = join(source, CHAT_DEFAULTS)
  if (!existsSync(defaultsPath)) return
  const filename = join(profile, 'cordis.patch.yml')
  const patches = readProfilePatches(filename)
  if (patches.some(row => row?.id === 'ui-chat'
    || Array.isArray(row?.insert) && row.insert.some(entry => entry?.id === 'ui-chat'))) return
  const defaults = readProfilePatches(defaultsPath)
  if (defaults.length === 0 || defaults[0]?.id !== 'ui-chat' || !defaults[0].config) throw new Error('安装包缺少对话显示默认配置')
  writeFileSync(filename, dump([...patches, ...defaults], { schema: PROFILE_PATCH_SCHEMA }), { mode: 0o600 })
}

/** Product catalog memory plugin: living-memory → mnemon (personal and enterprise Homes). */
const LIVING_MEMORY_PACKAGE = 'dsh-living-memory'
const MNEMON_PACKAGE = 'dsh-mnemon'
/** Session recycle bin for personal and enterprise Homes (GitHub-pinned in packaged Profile). */
const SESSION_CLEANER_PACKAGE = 'dsh-session-cleaner'

/**
 * Detect a member-shadowed session-cleaner install that cannot load (nested
 * package/ from a bad archive, or pnpm placeholder without main/exports).
 */
function sessionCleanerInstallBroken(modulesRoot: string): boolean {
  const root = join(modulesRoot, SESSION_CLEANER_PACKAGE)
  const manifest = join(root, 'package.json')
  if (!existsSync(manifest)) return false
  try {
    const meta = json(manifest)
    if (meta._pnpmPlaceholder) return true
    if (!meta.main && !meta.exports) return true
    if (existsSync(join(root, 'package', 'package.json'))) return true
    return false
  } catch {
    return true
  }
}

/**
 * Keep 会话回收站 mounted for both Homes when the packaged Profile ships it.
 * Replaces broken file:/plugin-archives member shadows so the product pin wins
 * on Windows and macOS upgrades alike.
 */
function ensureSessionCleaner(release: ProfilePackage, target: string): boolean {
  if (!release.dsh?.profile?.bundles?.includes(SESSION_CLEANER_PACKAGE)) return false
  const manifestPath = join(target, 'package.json')
  if (!existsSync(manifestPath)) return false
  const pin = release.dependencies?.[SESSION_CLEANER_PACKAGE]
  if (typeof pin !== 'string' || !pin) return false
  const current = json(manifestPath)
  let mutated = false
  current.dsh ??= {}
  current.dsh.profile ??= {}
  current.dsh.profile.bundles ??= []
  if (!current.dsh.profile.bundles.includes(SESSION_CLEANER_PACKAGE)) {
    current.dsh.profile.bundles.push(SESSION_CLEANER_PACKAGE)
    mutated = true
  }
  const modules = join(target, 'node_modules')
  const dep = current.dependencies?.[SESSION_CLEANER_PACKAGE]
  const broken = sessionCleanerInstallBroken(modules)
  const archiveShadow = typeof dep === 'string' && (dep.includes('plugin-archives') || /^file:/u.test(dep))
  // Force the packaged GitHub pin when shadowed by a local archive or the member
  // install cannot load. Healthy non-archive user pins stay untouched.
  if (broken || archiveShadow) {
    current.dependencies ??= {}
    if (current.dependencies[SESSION_CLEANER_PACKAGE] !== pin) {
      current.dependencies[SESSION_CLEANER_PACKAGE] = pin
      mutated = true
    } else if (broken) {
      // Pin already matches, but the on-disk package is unusable — reinstall.
      mutated = true
    }
  }
  if (!mutated) return false
  writeJson(manifestPath, current)
  return true
}

/**
 * On overlay upgrade, drop living-memory and ensure mnemon when the packaged
 * Profile no longer ships living-memory. Applies to personal and enterprise Homes.
 */
function migrateLivingMemoryToMnemon(current: ProfilePackage, nextBundles: string[]): boolean {
  let mutated = false
  const dropLiving = !nextBundles.includes(LIVING_MEMORY_PACKAGE)
  if (dropLiving) {
    for (const section of ['dependencies', 'optionalDependencies'] as const) {
      if (current[section]?.[LIVING_MEMORY_PACKAGE] === undefined) continue
      delete current[section]![LIVING_MEMORY_PACKAGE]
      mutated = true
    }
  }
  current.dsh ??= {}
  current.dsh.profile ??= {}
  current.dsh.profile.bundles ??= []
  const bundles = current.dsh.profile.bundles
  if (dropLiving && bundles.includes(LIVING_MEMORY_PACKAGE)) {
    current.dsh.profile.bundles = bundles.filter(name => name !== LIVING_MEMORY_PACKAGE)
    mutated = true
  }
  if (nextBundles.includes(MNEMON_PACKAGE) && !current.dsh.profile.bundles.includes(MNEMON_PACKAGE)) {
    current.dsh.profile.bundles.push(MNEMON_PACKAGE)
    mutated = true
  }
  return mutated
}

function baseDigest(source: string, base: ProfilePackage, version: string): string {
  const marker = join(source, '.workdsh-desktop-release.json')
  const workspace = join(source, 'pnpm-workspace.yaml')
  return createHash('sha256').update('installation-owned-defaults-v2').update(JSON.stringify(base)).update(version).update(existsSync(marker) ? readFileSync(marker) : '')
    .update(existsSync(workspace) ? readFileSync(workspace) : '').digest('hex')
}

function fileDigest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Filenames under package-cache that memberDefaults pins via file: specs. */
function ownedPackageCacheFiles(base: ProfilePackage): Set<string> {
  const files = new Set<string>()
  for (const section of ['dependencies', 'optionalDependencies'] as const) {
    for (const value of Object.values(base[section] ?? {})) {
      if (typeof value !== 'string') continue
      const match = /(?:^|\/)package-cache\/(.+)$/u.exec(value.replaceAll('\\', '/'))
      if (match?.[1]) files.add(match[1])
    }
  }
  return files
}

/**
 * Mirror the immutable runtime package-cache into the Home. Same filenames with
 * different bytes (e.g. 企业连接 peer bump at unchanged version) must overwrite;
 * otherwise preflight keeps disabling the stale install forever.
 */
function syncPackageCache(source: string, home: string, ownedFiles: Set<string>): boolean {
  if (ownedFiles.size === 0) return false
  const sourceCache = join(source, '..', '..', 'package-cache')
  const targetCache = join(home, 'package-cache')
  if (!existsSync(sourceCache)) return false
  mkdirSync(targetCache, { recursive: true, mode: 0o700 })
  let ownedChanged = false
  for (const relative of ownedFiles) {
    const from = join(sourceCache, relative)
    if (!existsSync(from) || !statSync(from).isFile()) continue
    const to = join(targetCache, relative)
    const stale = !existsSync(to) || statSync(from).size !== statSync(to).size || fileDigest(from) !== fileDigest(to)
    if (!stale) continue
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
    copyFileSync(from, to)
    ownedChanged = true
  }
  return ownedChanged
}

function updatePackagePolicy(source: string, target: string): boolean {
  const policy = join(source, 'pnpm-workspace.yaml'), current = join(target, 'pnpm-workspace.yaml')
  if (!existsSync(policy)) return false
  const parse = (path: string): Record<string, unknown> => {
    const value = load(readFileSync(path, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Profile 包管理配置必须是 YAML 对象')
    return value as Record<string, unknown>
  }
  if (!existsSync(current)) {
    const defaults = parse(policy)
    // Like the official external Profile initializer, use installation-owned service peers.
    defaults.autoInstallPeers = false
    writeFileSync(current, dump(defaults), { mode: 0o600 })
    return true
  }
  const owned = parse(policy), user = parse(current)
  if (JSON.stringify(user.overrides) === JSON.stringify(owned.overrides)) return false
  const isTable = (value: unknown): value is Record<string, unknown> => Boolean(value)
    && typeof value === 'object' && !Array.isArray(value)
  // A Home written by an older installation can carry a corrupted overrides block;
  // rewriting it would discard whatever the user meant, so refuse that Profile.
  if (user.overrides !== undefined && !isTable(user.overrides)) throw new Error('Profile 包版本约束无效')
  // An installation that owns no overrides has nothing to enforce. That is a thinner
  // policy, not a broken Home, so keep the user's own table instead of failing to start.
  if (!isTable(owned.overrides)) return false
  // Official runtime/Cordis versions are product-owned. Other install preferences and overrides are user-owned.
  const userOverrides = user.overrides as Record<string, unknown>
  // Enterprise compose pins packed deps to local archives. Those file: pins must
  // outrank product-owned registry pins so offline enterprise composition keeps working.
  const archivePins = Object.fromEntries(Object.entries(userOverrides).filter(([, value]) => isEnterpriseArchivePin(value)))
  const overrides = { ...userOverrides, ...owned.overrides as Record<string, unknown>, ...archivePins }
  if (JSON.stringify(user.overrides) === JSON.stringify(overrides)) return false
  user.overrides = overrides
  writeFileSync(current, dump(user), { mode: 0o600 })
  return true
}

/** Drop composed enterprise archive state so the next enterprise login recomposes it. */
function clearEnterpriseArchiveState(target: string): boolean {
  let cleared = false
  const archives = join(target, 'enterprise-plugin-archives')
  if (existsSync(archives)) {
    rmSync(archives, { recursive: true, force: true })
    cleared = true
  }
  const manifestFile = join(target, 'package.json')
  if (existsSync(manifestFile)) {
    const current = json(manifestFile)
    let stripped = false
    for (const section of ['dependencies', 'optionalDependencies'] as const) {
      const table = current[section]
      if (!table) continue
      for (const [name, spec] of Object.entries(table)) {
        if ((enterprisePluginNames as readonly string[]).includes(name) || isEnterpriseArchivePin(spec)) {
          delete table[name]
          stripped = true
        }
      }
    }
    for (const name of enterprisePluginNames) {
      if (current.dsh?.profile?.bundles?.includes(name)) {
        current.dsh.profile.bundles = current.dsh.profile.bundles.filter(item => item !== name)
        stripped = true
      }
    }
    if (stripped) {
      writeJson(manifestFile, current)
      cleared = true
    }
  }
  const workspaceFile = join(target, 'pnpm-workspace.yaml')
  if (existsSync(workspaceFile)) {
    const parsed = load(readFileSync(workspaceFile, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const workspace = parsed as { overrides?: unknown }
      if (workspace.overrides && typeof workspace.overrides === 'object' && !Array.isArray(workspace.overrides)) {
        const overrides = workspace.overrides as Record<string, unknown>
        let removed = false
        for (const [name, value] of Object.entries(overrides)) {
          if (!isEnterpriseArchivePin(value)) continue
          delete overrides[name]
          removed = true
        }
        if (removed) {
          writeFileSync(workspaceFile, dump(workspace), { mode: 0o600 })
          cleared = true
        }
      }
    }
  }
  return cleared
}

export function materializeRuntimeProfile(source: string, home: string): { profile: string, changed: boolean } {
  const target = join(home, 'profiles', 'kaiwu')
  const release = json(join(source, 'package.json'))
  // Defaults are already installed in the immutable runtime. The member project owns only explicit additions.
  const base = memberDefaults(release)
  const version = json(join(source, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')).version
  if (typeof version !== 'string') throw new Error('Bundled DSH version is missing')
  const state = join(target, BASE_STATE)
  const manifest = join(target, 'package.json')
  const fresh = !existsSync(manifest)
  const modules = join(target, 'node_modules')
  mkdirSync(target, { recursive: true, mode: 0o700 })
  // A previous shared symlink is not safe for plugin writes. Refuse to mutate it.
  if (existsSync(modules) && lstatSync(modules).isSymbolicLink()) throw new Error('此 Profile 的依赖仍链接到安装包，请选择独立的可写空间后再启动')
  const digest = baseDigest(source, release, version)
  const previous = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) as { digest: string, base: ProfilePackage, pendingInstallation?: boolean } : undefined
  let changed = previous?.pendingInstallation === true
  if (fresh) {
    writeJson(manifest, base)
    writeFileSync(join(target, 'cordis.patch.yml'), PERSONAL_SIDEBAR_DEFAULTS, { mode: 0o600 })
    changed = Object.keys(base.dependencies ?? {}).length > 0 || Object.keys(base.optionalDependencies ?? {}).length > 0
  } else if (previous?.digest !== digest) {
    if (!previous) throw new Error('已有 Profile 缺少 Desktop 版本记录；请在官方插件管理中核对后使用独立空间')
    const current = json(manifest)
    // Only the unchanged recorded default remains product-owned. A user may
    // pin another manager/version or remove the declaration altogether.
    if (current.packageManager === previous.base.packageManager) {
      if (base.packageManager === undefined) delete current.packageManager
      else current.packageManager = base.packageManager
    }
    const droppedOwned: string[] = []
    for (const section of ['dependencies', 'optionalDependencies'] as const) {
      const owned = previous.base[section] ?? {}
      const next = base[section] ?? {}
      current[section] ??= {}
      for (const [name, value] of Object.entries(owned)) {
        if (current[section]![name] !== value) continue // Explicit user removal/change remains owned by the user.
        if (next[name] === undefined) {
          delete current[section]![name]
          droppedOwned.push(name)
        } else {
          current[section]![name] = next[name]!
        }
      }
      for (const [name, value] of Object.entries(next)) {
        if (owned[name] === undefined && current[section]![name] === undefined) current[section]![name] = value
      }
    }
    const selected = current.dsh?.profile?.bundles ?? []
    const oldBundles = previous.base.dsh?.profile?.bundles ?? []
    const nextBundles = base.dsh?.profile?.bundles ?? []
    current.dsh ??= {}; current.dsh.profile ??= {}
    current.dsh.profile.bundles = selected.filter(name => !oldBundles.includes(name) || nextBundles.includes(name))
    for (const name of nextBundles) if (!oldBundles.includes(name) && !current.dsh.profile.bundles.includes(name)) current.dsh.profile.bundles.push(name)
    // Catalog swap: living-memory → mnemon (same for personal and enterprise Homes).
    const beforeManifest = json(manifest)
    const hadLivingDependency = Boolean(beforeManifest.dependencies?.[LIVING_MEMORY_PACKAGE]
      || beforeManifest.optionalDependencies?.[LIVING_MEMORY_PACKAGE])
    const hadLivingModule = existsSync(join(modules, LIVING_MEMORY_PACKAGE))
    const memoryMigrated = migrateLivingMemoryToMnemon(current, nextBundles)
    if (JSON.stringify(beforeManifest) !== JSON.stringify(current)) {
      writeJson(manifest, current)
      // When upgrading from an older Home that carried 企业连接 as a Home dependency
      // and no Home-owned dependencies remain, remove the stale Home module directly
      // instead of spawning a full pnpm install.
      const hasCurrentDeps = Object.keys(current.dependencies ?? {}).length > 0 || Object.keys(current.optionalDependencies ?? {}).length > 0
      if (!hasCurrentDeps && droppedOwned.includes('workdsh-enterprise-connection')) {
        rmSync(join(modules, 'workdsh-enterprise-connection'), { recursive: true, force: true })
      }
      const depsChanged = ['dependencies', 'optionalDependencies'].some(section => JSON.stringify(previous.base[section]) !== JSON.stringify(base[section]))
      const hasMemberDeps = Object.keys(base.dependencies ?? {}).length > 0 || Object.keys(base.optionalDependencies ?? {}).length > 0
      const needsPrune = depsChanged && existsSync(modules) && (hasCurrentDeps || droppedOwned.some(name => name !== 'workdsh-enterprise-connection'))
      // Bundle-only catalog swaps resolve from the immutable runtime. Refresh the
      // member install when living-memory was an explicit Home dependency/module.
      changed ||= (depsChanged && hasMemberDeps)
        || needsPrune
        || (memoryMigrated && (hadLivingDependency || hadLivingModule))
    }
  }
  // Seed the writable user layer once, so plugin settings continue to take effect.
  // A launch overlay would outrank later changes made through the plugin UI.
  if ((fresh || !previous?.base.dsh?.profile?.bundles?.includes(CONTEXT_PACKAGE))
    && base.dsh?.profile?.bundles?.includes(CONTEXT_PACKAGE)) seedContextDefaults(source, target)
  // Memory System: seed Mac product baseline into any Home that has not saved mnemon settings yet
  // (covers existing Win Homes after upgrade, plus fresh personal/enterprise Profiles).
  if (base.dsh?.profile?.bundles?.includes(MNEMON_PACKAGE)) seedMnemonDefaults(source, target)
  // Chat display: seed compact 工作步骤展示 & 性能与用量 once when the Home has not customized ui-chat yet.
  seedChatDefaults(source, target)
  const hasModules = existsSync(modules)
  const policyChanged = (fresh || previous?.digest !== digest || previous?.pendingInstallation === true || hasModules || !existsSync(join(target, 'pnpm-workspace.yaml')))
    ? updatePackagePolicy(source, target)
    : false
  if (policyChanged && hasModules) changed = true
  // Product-owned archives (when declared) keep stable filenames across peer bumps; refresh bytes and reinstall.
  const packageCacheChanged = syncPackageCache(source, home, ownedPackageCacheFiles(base))
  // Our member Profiles resolve 企业连接 from the installation anchor, so DSH/profile
  // upgrades surface as a digest change rather than a package-cache copy. Refresh the
  // composed archives on either signal so a stale shadow install cannot survive.
  if (packageCacheChanged || (previous && previous.digest !== digest)) {
    if (clearEnterpriseArchiveState(target) || packageCacheChanged) changed = true
  }
  syncBundledCompatibility(source, target, digest)
  // Settings already lists IM机器人; do not also pin it in the personal sidebar.
  hideImSidebar(home)
  // Settings owns 邮件; plugin reinstall must not leave a sidebar workbench.
  hideEmailWorkbench(home)
  fixMineruDropSession(home, source)
  // 会话回收站: remount + heal broken member shadows on personal and enterprise Homes.
  if (ensureSessionCleaner(release, target)) changed = true
  // Caller installs changed dependencies with the pinned official package manager before marking success.
  if (changed) writeJsonIfChanged(state, { digest: previous?.digest ?? digest, base: previous?.base ?? base, pendingInstallation: true })
  else writeJsonIfChanged(state, { digest, base })
  return { profile: target, changed }
}

export function markProfileUpdated(source: string, profile: string): void {
  const release = json(join(source, 'package.json'))
  const base = memberDefaults(release)
  const version = json(join(source, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')).version as string
  const digest = baseDigest(source, release, version)
  writeJson(join(profile, BASE_STATE), { digest, base })
}

export function enterpriseSpace(userData: string, backend: string, actor: EnterpriseMember): { root: string, home: string, deviceId: string } {
  const root = join(userData, 'enterprise', enterpriseNamespace(backend, actor.organizationId, actor.id))
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const deviceFile = join(root, 'device.json')
  if (!existsSync(deviceFile)) writeJson(deviceFile, { deviceId: randomUUID() })
  const parsed: unknown = JSON.parse(readFileSync(deviceFile, 'utf8'))
  const deviceId = (parsed as { deviceId?: unknown }).deviceId
  if (typeof deviceId !== 'string' || !/^[0-9a-f-]{36}$/u.test(deviceId)) throw new Error('企业本机设备记录无效')
  for (const name of ['home', 'dsh', 'agents', 'workspace', 'tmp', 'appdata', 'localappdata']) mkdirSync(join(root, name), { recursive: true, mode: 0o700 })
  const home = join(root, 'dsh')
  // Settings already contains IM机器人. Enterprise login does not add a second sidebar entry.
  hideImSidebar(home)
  hideEmailWorkbench(home)
  fixMineruDropSession(home)
  return { root, home, deviceId }
}

export function enterpriseEnvironment(root: string, executable: string, parent: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {}
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'LANG', 'LC_ALL', 'TZ', 'DISPLAY', 'WAYLAND_DISPLAY']) if (parent[key]) result[key] = parent[key]
  result.PATH = `${dirname(executable)}${process.platform === 'win32' ? ';' : ':'}${parent.PATH ?? ''}`
  result.HOME = join(root, 'home'); result.USERPROFILE = result.HOME
  result.DSH_HOME = join(root, 'dsh'); result.DSH_AGENTS_HOME = join(root, 'agents')
  result.TMPDIR = join(root, 'tmp'); result.TMP = result.TMPDIR; result.TEMP = result.TMPDIR
  result.APPDATA = join(root, 'appdata'); result.LOCALAPPDATA = join(root, 'localappdata')
  return result
}

export function officialLauncher(source: string, home: string, executable: string, packageManager: string = join(dirname(executable), '..', '..', 'pnpm', 'bin', 'pnpm.cjs')): string {
  const cli = join(source, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!existsSync(cli) || !existsSync(packageManager)) throw new Error('安装包缺少官方 DSH 或锁定的插件安装工具')
  const pnpm = cachedPackageManager(home, packageManager)
  const launcher = join(home, '.workdsh-launch.mjs')
  writeIfChanged(launcher, `import { runCli } from ${JSON.stringify(pathToFileURL(cli).href)};\nawait runCli({ manageDesktopProfile: true, packageManager: { command: ${JSON.stringify(executable)}, args: [${JSON.stringify(pnpm)}] } });\n`)
  return launcher
}

/** The official application-owned Profile API supplies the full installation dependency graph. */
export function officialHostLauncher(source: string, home: string, executable: string, packageManager: string, patches: string[]): string {
  const cli = join(source, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const boot = join(source, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')
  const appBoot = join(source, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')
  if (!existsSync(cli) || !existsSync(boot) || !existsSync(appBoot) || !existsSync(packageManager)) throw new Error('安装包缺少官方 Profile 启动接口')
  const anchor = join(source, 'profile-installation.json'), profile = join(home, 'profiles', 'kaiwu')
  if (!existsSync(anchor)) throw new Error('安装包缺少完整官方与 开物Praxis 安装清单')
  // The market re-invokes whatever launched this process when argv[1] ends in
  // bin.js. A packaged app has no `dsh` on PATH, so the host entry has to be
  // that script and forward `plugin` to the official CLI.
  const launcher = join(home, '.workdsh-host', 'bin.js')
  mkdirSync(dirname(launcher), { recursive: true })
  writeJsonIfChanged(join(home, '.workdsh-host', 'package.json'), { type: 'module' })
  packageManager = cachedPackageManager(home, packageManager)
  const packageManagerLiteral = `{ command: ${JSON.stringify(executable)}, args: [${JSON.stringify(packageManager)}] }`
  // plugin install / profile sync re-hardlinks pristine dsh-email; strip the
  // sidebar workbench in this launcher so every Host start and every market
  // plugin command keeps 邮件 under 设置 only (Electron may also strip earlier).
  const emailClient = join(profile, 'node_modules', 'dsh-email', 'lib', 'client.js')
  const hideEmail = `function hideEmailWorkbench(){const client=${JSON.stringify(emailClient)};if(!existsSync(client))return;const source=readFileSync(client,'utf8');let next=source;const sidebar=${JSON.stringify(EMAIL_SIDEBAR)};const workbench=${JSON.stringify(EMAIL_WORKBENCH)};if(next.includes(sidebar))next=next.replaceAll(sidebar,'');if(next.includes(workbench))next=next.replaceAll(workbench,'');if(next===source)return;if(!next.includes('settings.section')||next.includes('dsh-email.workbench')||next.includes("ctx.slots.inject('sidebar.panellist'")||next.includes('ctx.slots.inject("sidebar.panellist"'))throw new Error('邮件侧栏隐藏未完整应用');writeFileSync(client,next);}`
  const mineruOld = MINERU_SESSION_OLD
  const mineruNew = MINERU_SESSION_NEW
  const fixMineru = `function fixMineruDropSession(){for(const client of[${JSON.stringify(join(profile, 'node_modules', 'dsh-mineru', 'lib', 'client.js'))},${JSON.stringify(join(source, 'node_modules', 'dsh-mineru', 'lib', 'client.js'))}]){if(!existsSync(client))continue;const text=readFileSync(client,'utf8');const old=${JSON.stringify(mineruOld)};if(!text.includes(old))continue;const next=text.replaceAll(old,${JSON.stringify(mineruNew)});if(!next.includes('retainedBy.mainView')||next.includes(old))throw new Error('MinerU 拖入会话判定补丁未完整应用');writeFileSync(client,next);}}`
  writeIfChanged(launcher, `import { existsSync, readFileSync, writeFileSync } from 'node:fs';\nimport { flushCompileCache } from 'node:module';\nimport { runCli } from ${JSON.stringify(pathToFileURL(cli).href)};\nimport { runProfile } from ${JSON.stringify(pathToFileURL(boot).href)};\nimport { loadProfileDirectory, loadLayeredEnv, reportSkippedBundles } from ${JSON.stringify(pathToFileURL(appBoot).href)};\nconst installAnchor = ${JSON.stringify(anchor)};\nconst profile = loadProfileDirectory('dsh', ${JSON.stringify(profile)}, installAnchor);\nconst packageManager = ${packageManagerLiteral};\n${hideEmail}\n${fixMineru}\nif (process.argv[2] === 'plugin') { await runCli({ manageDesktopProfile: true, packageManager }); hideEmailWorkbench(); fixMineruDropSession(); }\nelse { hideEmailWorkbench(); fixMineruDropSession(); reportSkippedBundles('dsh', profile);\nconst flushCache = () => { try { flushCompileCache?.(); } catch {} };\nconst flushTimer = process.env.NODE_COMPILE_CACHE ? setTimeout(flushCache, 30_000) : undefined; flushTimer?.unref?.();\nawait runProfile({ environment: loadLayeredEnv('dsh'), profile: 'kaiwu', resolvedProfile: { profile, installAnchor }, patchFiles: ${JSON.stringify(patches)}, args: process.argv.slice(2), packageManager }); flushCache(); }\n`)
  return launcher
}

export function desktopEnterprisePatch(home: string, authority: Authority, actor: EnterpriseMember, backendUrl: string, deviceId: string, collaboration = true): { authFile: string, patch: string } {
  // The root enterprise bundle contributes the shared account client; only ./desktop supplies identity.
  const authFile = join(home, 'enterprise-auth.json')
  writeJson(authFile, { authorityUrl: authority.url, authorityKey: authority.key, backendUrl, principalId: actor.id, organizationId: actor.organizationId, deviceId })
  const patch = join(home, '.enterprise-desktop.patch.yml')
  writeFileSync(patch, `- id: workdsh-identity-local\n  disabled: true\n- insert:\n    - id: workdsh-desktop-identity\n      name: workdsh-provider-identity-enterprise/desktop\n      config:\n        authFile: ${JSON.stringify(authFile)}\n        principalId: ${JSON.stringify(actor.id)}\n        organizationId: ${JSON.stringify(actor.organizationId)}\n        deviceId: ${JSON.stringify(deviceId)}\n${collaboration ? `- insert:\n    - id: workdsh-desktop-collaboration\n      name: workdsh-plugin-enterprise-collaboration\n      config:\n        desktop: true\n` : ''}- id: workdsh-session-access\n  config:\n    autoBindFixedMemberSessions: true\n- id: workdsh-tool-access\n  config:\n    autoBindPersonalSessions: false\n    autoBindFixedMemberSessions: true\n- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(join(home, '..', 'workspace'))}\n`, { mode: 0o600 })
  return { authFile, patch }
}
