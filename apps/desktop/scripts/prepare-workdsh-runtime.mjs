#!/usr/bin/env node
/** Prepare a portable official runtime from verified, explicitly selected archives. */
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { materializeMissingRootPackages } from './materialize-profile-modules.mjs'
// The shared instance layout is imported by path, not as a dependency: this is a
// build script of the Electron carrier, and the carrier's manifest must stay free
// of runtime workspace packages.
import { materializeProfile, writeProfileManifest } from '../../../packages/instance/src/index.mjs'
import { DSH_VERSION, OFFICIAL_PNPM_VERSION } from './runtime-version.mjs'
import { CATALOG_PACKAGE_INSTALL_SPECS, CATALOG_PACKAGES, catalogDependencies, catalogDependencySpec, ENTERPRISE_PACKAGES, PERSONAL_DEFAULT_EXTRA_BUNDLES, PRODUCT_PACKAGES, RELEASE_PACKAGES } from './workdsh-package-boundary.mjs'
import { composeProfilePatches, verifyContextComposition, verifyDefaultComposition, verifyDefaultProfile, verifyInstalledDshVersions, verifyKaiwuPolicyComposition, verifyOfficialWebPackages, verifyPackageDshReferences, verifyProfileRelease, verifyReleaseArchives } from './verify-profile-release.mjs'
import { runtimeArchitecture, runtimeArchitectureYaml } from './runtime-architecture.mjs'
import { patchAccountMenuAt } from '../../../scripts/praxis/patch-account-menu.mjs'
import { patchSignInWaitingAt } from '../../../scripts/praxis/patch-signin-waiting.mjs'
import { patchWelcomeNoticeAt } from '../../../scripts/praxis/patch-welcome-notice.mjs'
import { patchSkillhubPlazaAt } from '../../../scripts/praxis/patch-skillhub-plaza.mjs'
import { patchSidebarIconsAt } from '../../../scripts/praxis/patch-sidebar-icons.mjs'
import { patchPluginDisplayNamesAt } from '../../../scripts/praxis/patch-plugin-display-names.mjs'
import { patchSidebarTogglesAt } from '../../../scripts/praxis/patch-sidebar-toggles.mjs'
import { patchBetterSidebarSettingsIconAt } from '../../../scripts/praxis/patch-better-sidebar-settings-icon.mjs'
import { patchHidePluginsSidebarAt } from '../../../scripts/praxis/patch-hide-plugins-sidebar.mjs'
import { patchHideImSidebarAt } from '../../../scripts/praxis/patch-hide-im-sidebar.mjs'
import { patchComfyuiSidebarAt } from '../../../scripts/praxis/patch-comfyui-sidebar.mjs'
import { patchUnpinRemotionAt } from '../../../scripts/praxis/patch-unpin-remotion.mjs'
import { patchAppearanceDarkDialogAt } from '../../../scripts/praxis/patch-appearance-dark-dialog.mjs'
import { patchRemotionNativeAt } from '../../../scripts/praxis/patch-remotion-native.mjs'
import { patchRemotionJobAt } from '../../../scripts/praxis/patch-remotion-job.mjs'
import { patchRemotionJobBarAt } from '../../../scripts/praxis/patch-remotion-job-bar.mjs'
import { patchEmailNativeAt } from '../../../scripts/praxis/patch-email-native.mjs'
import { patchDshMailZhAt } from '../../../scripts/praxis/patch-dsh-mail-zh.mjs'
import { patchSettingsNavIconsAt } from '../../../scripts/praxis/patch-settings-nav-icons.mjs'
import { patchWorkspaceSessionResizeAt } from '../../../scripts/praxis/patch-workspace-session-resize.mjs'
import { patchDisableToolOfficeAt } from '../../../scripts/praxis/patch-disable-tool-office.mjs'
const architecture = runtimeArchitecture()
const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const contextDefaultsFile = 'praxis-default-context.patch.yml'
// The product defaults are shared with the Web shell, which projects the same rows
// into every member profile; `profiles/` is where composition lives for both.
const sharedDefaults = resolve(desktopRoot, '..', '..', 'profiles', 'shared', 'praxis-defaults')
const contextDefaults = readFileSync(join(sharedDefaults, contextDefaultsFile), 'utf8')
// Memory System defaults travel with the same contract files: the packaged profile
// ships them, and the Home seeds them once. Web seeds the identical rows.
const mnemonDefaultsFile = 'praxis-default-mnemon.patch.yml'
const mnemonDefaults = readFileSync(join(sharedDefaults, mnemonDefaultsFile), 'utf8')
const chatDefaultsFile = 'praxis-default-chat.patch.yml'
const chatDefaults = readFileSync(join(sharedDefaults, chatDefaultsFile), 'utf8')
const output = join(desktopRoot, 'build/workdsh-runtime')
const profile = join(output, 'profiles/kaiwu')
const legacyProfile = join(output, 'profiles/workdsh')
if (existsSync(legacyProfile) && !existsSync(profile)) renameSync(legacyProfile, profile)
const cache = join(output, 'package-cache')
// No default release directory: a default one goes stale silently. Development
// syncs through `pnpm runtime`, release candidates through `pnpm release:pack`.
if (!process.env.WORKDSH_RELEASE_DIRECTORY) throw new Error('Select the release with WORKDSH_RELEASE_DIRECTORY, or run `pnpm runtime` (development) / `pnpm release:pack` (release)')
const release = resolve(process.env.WORKDSH_RELEASE_DIRECTORY)
const manifestFile = join(release, 'release-manifest.json')
if (!existsSync(manifestFile)) throw new Error('No release-manifest.json in ' + release)
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
verifyProfileRelease(manifest, DSH_VERSION, RELEASE_PACKAGES)
verifyReleaseArchives(manifest, release)
const enterpriseManifestFile = join(release, 'enterprise-plugins', 'enterprise-plugin-manifest.json')
if (!existsSync(enterpriseManifestFile)) throw new Error('Desktop release is missing enterprise-plugins/enterprise-plugin-manifest.json')
const enterpriseRelease = JSON.parse(readFileSync(enterpriseManifestFile, 'utf8'))
// layout v12: hoisted Profile node_modules. Windows NSIS often materializes pnpm
// junctions as plain folders, so nested .pnpm siblings like js-yaml/cosmokit/
// resolve.exports/commander disappear unless packages are reachable from the Profile root.
const marker = JSON.stringify({ harness: DSH_VERSION, pnpm: OFFICIAL_PNPM_VERSION, layout: 'workbench-platform-external-enterprise-v17', architecture, release: manifest, catalog: CATALOG_PACKAGES, catalogInstallSpecs: CATALOG_PACKAGE_INSTALL_SPECS, contextDefaults, enterprise: enterpriseRelease.sha256 })
const PROFILE_ROOT_JS_YAML = '4.3.2'
const PROFILE_ROOT_COSMOKIT = '1.8.6'
// dsh-app-boot imports resolve.exports; first-run `plugin install` fails on Windows
// with ERR_MODULE_NOT_FOUND when it only lives under nested .pnpm.
const PROFILE_ROOT_RESOLVE_EXPORTS = '2.0.4'
// @deepseek-ai/dsh/lib/bin.js imports commander; same Windows first-run failure mode.
const PROFILE_ROOT_COMMANDER = '15.0.0'
// profile-boot imports dsh-cmdline; after NSIS copies break pnpm siblings it must
// resolve from the Profile root the same way as the packages above.
const PROFILE_ROOT_DSH_CMDLINE = DSH_VERSION
const WINDOWS_SAFE_ROOT_PACKAGES = [
  ['js-yaml', PROFILE_ROOT_JS_YAML],
  ['@deepseek-ai/cosmokit', PROFILE_ROOT_COSMOKIT],
  ['resolve.exports', PROFILE_ROOT_RESOLVE_EXPORTS],
  ['commander', PROFILE_ROOT_COMMANDER],
  ['@deepseek-ai/dsh-cmdline', PROFILE_ROOT_DSH_CMDLINE],
  ['@deepseek-ai/cordis', null],
  ['@deepseek-ai/cordis-plugin-include', null],
]
const markerPath = join(profile, '.workdsh-desktop-release.json')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout: 1_200_000, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`)
}
function rootPackageManifest(name) {
  const parts = name.startsWith('@') ? name.split('/') : [name]
  return join(profile, 'node_modules', ...parts, 'package.json')
}
function verifyWindowsSafeRootPackages() {
  for (const [name, version] of WINDOWS_SAFE_ROOT_PACKAGES) {
    const manifestPath = rootPackageManifest(name)
    if (!existsSync(manifestPath)) {
      throw new Error(`Profile root is missing ${name}; Windows installers fail with ERR_MODULE_NOT_FOUND when only nested .pnpm links exist`)
    }
    if (version && readJson(manifestPath).version !== version) {
      throw new Error(`Profile root ${name} must be ${version}`)
    }
  }
}
/** Bundled clients may keep Chinese UI as `\uXXXX` escapes; compare after decode. */
function decodeJsUnicode(source) {
  return source.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/** Settings → 企业账号 comes from the packed connection client, not the empty Host apply(). */
function verifyEnterpriseConnectionSettingsClient(connectionRoot) {
  const client = join(connectionRoot, 'client.browser.js')
  if (!existsSync(client)) throw new Error('企业连接缺少 Settings Client：client.browser.js')
  const source = readFileSync(client, 'utf8')
  const text = decodeJsUnicode(source)
  if (!source.includes('id: "workdsh-enterprise-connection"')) {
    throw new Error('企业连接 Client 的 ModuleLoader id 必须是 workdsh-enterprise-connection')
  }
  if (!source.includes('settings.section') || !text.includes('企业账号') || !text.includes('连接企业')) {
    throw new Error('企业连接 Client 未包含设置 → 企业账号 → 连接企业入口')
  }
}
function verifyInstalled() {
  const base = readJson(join(profile, 'package.json'))
  verifyDefaultProfile(base)
  if (base.dependencies?.['js-yaml'] !== PROFILE_ROOT_JS_YAML) {
    throw new Error(`Profile must declare js-yaml@${PROFILE_ROOT_JS_YAML} at the installation root for Windows-safe package resolution`)
  }
  if (base.dependencies?.['@deepseek-ai/cosmokit'] !== PROFILE_ROOT_COSMOKIT) {
    throw new Error(`Profile must declare @deepseek-ai/cosmokit@${PROFILE_ROOT_COSMOKIT} at the installation root for Windows-safe package resolution`)
  }
  if (base.dependencies?.['resolve.exports'] !== PROFILE_ROOT_RESOLVE_EXPORTS) {
    throw new Error(`Profile must declare resolve.exports@${PROFILE_ROOT_RESOLVE_EXPORTS} at the installation root for Windows-safe package resolution`)
  }
  if (base.dependencies?.commander !== PROFILE_ROOT_COMMANDER) {
    throw new Error(`Profile must declare commander@${PROFILE_ROOT_COMMANDER} at the installation root for Windows-safe package resolution`)
  }
  if (base.dependencies?.['@deepseek-ai/dsh-cmdline'] !== PROFILE_ROOT_DSH_CMDLINE) {
    throw new Error(`Profile must declare @deepseek-ai/dsh-cmdline@${PROFILE_ROOT_DSH_CMDLINE} at the installation root for Windows-safe package resolution`)
  }
  verifyWindowsSafeRootPackages()
  for (const [name, version] of Object.entries(CATALOG_PACKAGES)) {
    const installed = readJson(join(profile, 'node_modules', name, 'package.json'))
    const spec = catalogDependencySpec(name)
    if (installed.version !== version || base.dependencies?.[name] !== spec || !base.dsh?.profile?.bundles?.includes(name)) {
      throw new Error('Pinned community catalog integration is missing: ' + name)
    }
  }
  for (const item of manifest.packages) {
    const pkg = readJson(join(profile, 'node_modules', item.name, 'package.json'))
    if (pkg.version !== item.version) throw new Error('Installed owned package version mismatch: ' + item.name)
    verifyPackageDshReferences(pkg, DSH_VERSION)
    if (ENTERPRISE_PACKAGES.includes(item.name) && (!pkg.exports?.['./desktop'] || pkg.peerDependencies?.['@deepseek-ai/dsh'] !== DSH_VERSION)) {
      throw new Error('Shipped enterprise package is missing the compatible Desktop entry: ' + item.name)
    }
  }
  verifyEnterpriseConnectionSettingsClient(join(profile, 'node_modules', 'workdsh-enterprise-connection'))
  // Official resolution traverses dependencies + peers, while its product
  // manager lists only dependencies. Derive a read-only installation anchor
  // from this one Profile project, without adding another package installation.
  const peers = { ...base.peerDependencies }
  for (const name of Object.keys(base.optionalDependencies ?? {})) peers[name] = readJson(join(profile, 'node_modules', name, 'package.json')).version
  const anchor = { ...base, name: 'workdsh-desktop-installation', peerDependencies: peers }
  delete anchor.optionalDependencies
  writeFileSync(join(profile, 'profile-installation.json'), JSON.stringify(anchor, null, 2) + '\n')
  verifyInstalledDshVersions(profile, DSH_VERSION)
  const require = createRequire(join(profile, 'package.json'))
  function resolveFrom(consumer, dependency) {
    return realpathSync(createRequire(require.resolve(consumer + '/package.json')).resolve(dependency + '/package.json'))
  }
  for (const [first, second, dependency] of [
    ['@deepseek-ai/dsh', '@deepseek-ai/dsh-config-editor', '@deepseek-ai/dsh-app-boot'],
    ['@deepseek-ai/dsh-agent-loop', '@deepseek-ai/dsh-agent-preset-registry', '@deepseek-ai/dsh-scope'],
  ]) if (resolveFrom(first, dependency) !== resolveFrom(second, dependency)) throw new Error('Split official module instance: ' + dependency)
  const lock = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')
  if (/file:(?:\/|[a-z]:)/iu.test(lock)) throw new Error('Runtime lock contains a build-machine path')
  const cli = join(profile, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  const defaultsPath = join(profile, contextDefaultsFile)
  if (readFileSync(defaultsPath, 'utf8') !== contextDefaults) throw new Error('Packaged context defaults differ from source')
  const mnemonDefaultsPath = join(profile, mnemonDefaultsFile)
  if (readFileSync(mnemonDefaultsPath, 'utf8') !== mnemonDefaults) throw new Error('Packaged mnemon defaults differ from source')
  // Praxis: permanently disable official dsh-tool-office inside agent presets
  // and remove unused LibreOfficeKit native/wasm payloads (conflicts with kaiwu).
  patchDisableToolOfficeAt(profile)
  pruneLibreOfficeKit(profile)
  const config = spawnSync(process.execPath, [cli, '--profile', 'kaiwu', '--patch', defaultsPath, '--dump-config'], { env: { ...process.env, DSH_HOME: output }, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 })
  if (config.error || config.status !== 0) throw new Error('Official runtime composition failed: ' + (config.error ?? config.stderr))
  verifyOfficialWebPackages(manifest, profile, config.stdout)
  verifyDefaultComposition(config.stdout)
  verifyContextComposition(config.stdout, contextDefaults)
  verifyKaiwuPolicyComposition(config.stdout)
  const residualLibre = readdirSync(join(profile, 'node_modules', '@deepseek-ai')).filter(name => name === 'libreoffice-kit' || name.startsWith('libreoffice-kit-'))
  if (residualLibre.length > 0) {
    throw new Error('Unused LibreOfficeKit payload still present in runtime: ' + residualLibre.join(', '))
  }
  for (const id of ['skillhub', 'dsh-market', 'playwright-browser', 'dsh-asr-voice', 'web-search-free', 'mnemon']) {
    if (!config.stdout.includes('id: ' + id)) throw new Error('Missing community catalog integration: ' + id)
  }
  if (config.stdout.includes('id: living-memory')) throw new Error('dsh-living-memory must not remain in the default composition')
  // Praxis: hide contact/signin; unsigned click opens settings.
  patchAccountMenuAt(profile)
  // Praxis: hide the waiting-for-browser login modal; browser flow continues.
  patchSignInWaitingAt(profile)
  // Praxis: hide DeepSeek 「预览版说明」 first-run modal.
  patchWelcomeNoticeAt(profile)
  // Praxis: 插件广场 only lists plugins; skills stay on 技能 · 连接器.
  patchSkillhubPlazaAt(profile)
  // Praxis: official 插件 / 自动化任务 glyphs match the owned sidebar set.
  patchSidebarIconsAt(profile)
  patchPluginDisplayNamesAt(profile)
  patchSidebarTogglesAt(profile)
  // Praxis: 侧边卡片 settings-nav must not keep the fallback gear beside its glyph.
  patchBetterSidebarSettingsIconAt(profile)
  // Praxis: 插件 stays reachable from 更多 → 浏览更多插件; hide the duplicate pin.
  patchHidePluginsSidebarAt(profile)
  // Praxis: IM机器人 stays under 设置; remove the duplicate sidebar entry and toggle.
  patchHideImSidebarAt(profile)
  // Praxis: ComfyUI moves from every session header to sidebar.panellist + main, under 更多.
  patchComfyuiSidebarAt(profile)
  // Praxis: Remotion & ComfyUI live under 更多, not the primary sidebar pin list.
  patchUnpinRemotionAt(profile)
  // Praxis: settings dialog must follow 深色模式. The appearance plugin's light
  // #root rule otherwise keeps the dialog white while its text goes light.
  patchAppearanceDarkDialogAt(profile)
  // Praxis: Remotion uses the same title, button and tab treatment as the other pages.
  patchRemotionNativeAt(profile)
  // Praxis: remotion job queries use the task id, not the project id.
  patchRemotionJobAt(profile)
  // Praxis: the Remotion run log stays on the job status row, not above the project list.
  patchRemotionJobBarAt(profile)
  // Praxis: optional dsh-email uses the same title, button and tab treatment (no-op if absent).
  patchEmailNativeAt(profile)
  // Praxis: optional @lucagiftzek/dsh-mail Chinese overlay + button contrast (no-op if absent).
  patchDshMailZhAt(profile)
  // Praxis: IM机器人 / 视觉模型 / ComfyUI / 邮件 each get their own settings-nav glyph.
  patchSettingsNavIconsAt(profile)
  // Praxis: sidebar split above the workspace/projects region; lock both heights on release.
  patchWorkspaceSessionResizeAt(profile)
  for (const id of ['workdsh-installation-probe', 'workdsh-identity-local', 'workdsh-access', 'workdsh-audit', 'workdsh-workbenches']) {
    if (!config.stdout.includes('id: ' + id)) throw new Error('Missing required infrastructure: ' + id)
  }
  for (const name of ['workdsh-plugin-activity', 'workdsh-plugin-quality-analysis']) {
    if (existsSync(join(profile, 'node_modules', name)) || config.stdout.includes('name: ' + name)) throw new Error('External feature was bundled by default: ' + name)
  }
  run(process.execPath, [join(desktopRoot, 'scripts/verify-product-plugin-inventory.mjs'), output])
}
/** Remove unused official @deepseek-ai/libreoffice-kit* payloads from the installation root. */
function pruneLibreOfficeKit(profileDir) {
  const scopeDir = join(profileDir, 'node_modules', '@deepseek-ai')
  if (existsSync(scopeDir)) {
    for (const entry of readdirSync(scopeDir)) {
      if (entry === 'libreoffice-kit' || entry.startsWith('libreoffice-kit-')) {
        rmSync(join(scopeDir, entry), { recursive: true, force: true })
      }
    }
  }
  const pnpmDir = join(profileDir, 'node_modules', '.pnpm')
  if (existsSync(pnpmDir)) {
    for (const entry of readdirSync(pnpmDir)) {
      if (entry.startsWith('@deepseek-ai+libreoffice-kit')) {
        rmSync(join(pnpmDir, entry), { recursive: true, force: true })
      }
    }
  }
}
/** Profile patch chain + contract files, recomposed from the installed release packages. */
function materializeComposition() {
  const patches = RELEASE_PACKAGES.filter(name => !PRODUCT_PACKAGES.includes(name) && !ENTERPRISE_PACKAGES.includes(name))
    .map(name => join(profile, 'node_modules', name, 'cordis.patch.yml')).filter(existsSync)
    .map(path => readFileSync(path, 'utf8').trim())
  // Praxis: Git / Diff start off, only 标准模式 stays enabled, and permissions default to 完全权限.
  patches.push(readFileSync(join(sharedDefaults, 'praxis-default-sidebar.patch.yml'), 'utf8').trim())
  patches.push(readFileSync(join(sharedDefaults, 'praxis-default-preset.patch.yml'), 'utf8').trim())
  patches.push(readFileSync(join(sharedDefaults, 'praxis-default-permission.patch.yml'), 'utf8').trim())
  // The profile contract files come from the shared instance layout, the same
  // one the Web shell materializes per member; Desktop only differs in how many
  // instances it runs, not in how one is written.
  materializeProfile(profile, {
    patch: composeProfilePatches(patches),
    extraFiles: {
      [contextDefaultsFile]: contextDefaults,
      [mnemonDefaultsFile]: mnemonDefaults,
      [chatDefaultsFile]: chatDefaults,
    },
    overwrite: true,
  })
}
/** Log how long one preparation phase took, so slow steps are visible instead of guessed. */
function timed(label, step) {
  const started = Date.now()
  const result = step()
  console.log(`[prepare] ${label}: ${((Date.now() - started) / 1000).toFixed(1)}s`)
  return result
}
const pnpmInProfile = (...args) => run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['--dir', profile, ...args], { shell: process.platform === 'win32' })
/**
 * Everything in the marker except our own archives' bytes. When only those changed
 * (the everyday "edited a kaiwu plugin" case), the official runtime, catalog and
 * overrides are already right and only the owned packages need replacing.
 */
function markerBase(serialized) {
  const { release, ...rest } = JSON.parse(serialized)
  const { sourceCommit: _commit, sourceDirty: _dirty, packages, ...releaseRest } = release
  return JSON.stringify({ ...rest, release: { ...releaseRest, packages: packages.map(item => item.name) } })
}
const CACHE_SPEC = 'file:../../package-cache/'
// Windows' own bsdtar: Git's GNU tar reads "D:\\..." as a remote host.
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
/**
 * In-place update of the owned packages, without pnpm: when an archive's dependency
 * declarations are unchanged, pnpm's result for it is exactly "these files at
 * node_modules/<name>", so the archive is unpacked there and the lockfile entry is
 * repointed (filename + integrity). The same composition and verification as a full
 * build then run. Anything unexpected throws, and the caller falls back to a full build.
 */
function updateOwnedPackagesInPlace() {
  const packagePath = join(profile, 'package.json')
  const lockPath = join(profile, 'pnpm-lock.yaml')
  const installed = readJson(packagePath)
  let lock = readFileSync(lockPath, 'utf8')
  const scratch = join(output, '.incoming-' + randomBytes(4).toString('hex'))
  const replaced = []
  try {
    for (const item of manifest.packages) {
      const group = installed.dependencies?.[item.name] !== undefined ? 'dependencies' : 'optionalDependencies'
      const previous = installed[group]?.[item.name]
      if (typeof previous !== 'string' || !previous.startsWith(CACHE_SPEC)) throw new Error('Owned package is not installed from the cache: ' + item.name)
      const previousFile = previous.slice(CACHE_SPEC.length)
      if (previousFile === item.filename) continue
      const archive = join(release, item.filename)
      const unpacked = join(scratch, item.name.replace('/', '__'))
      mkdirSync(unpacked, { recursive: true })
      run(TAR, ['-xzf', archive, '-C', unpacked])
      const incoming = readJson(join(unpacked, 'package', 'package.json'))
      const target = join(profile, 'node_modules', item.name)
      const current = readJson(join(target, 'package.json'))
      for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'bundleDependencies']) {
        if (!isDeepStrictEqual(incoming[field], current[field])) throw new Error(`${item.name} changed its ${field}; a full install is required`)
      }
      const integrity = 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64')
      const before = lock
      lock = lock.replace(/integrity: sha512-[A-Za-z0-9+/=]+, tarball: file:\.\.\/\.\.\/package-cache\/([^}\s]+)\}/g, (whole, file) =>
        file === previousFile ? `integrity: ${integrity}, tarball: ${CACHE_SPEC}${item.filename}}` : whole)
      if (lock === before) throw new Error('Lockfile has no resolution for ' + previousFile)
      lock = lock.split(previousFile).join(item.filename)
      replaced.push({ item, group, previousFile, unpacked: join(unpacked, 'package'), target })
    }
    for (const { item, group, previousFile, unpacked, target } of replaced) {
      cpSync(join(release, item.filename), join(cache, item.filename))
      const outgoing = target + '.outgoing-' + randomBytes(4).toString('hex')
      renameSync(target, outgoing)
      renameSync(unpacked, target)
      rmSync(outgoing, { recursive: true, force: true })
      rmSync(join(cache, previousFile), { force: true })
      installed[group][item.name] = CACHE_SPEC + item.filename
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  writeFileSync(packagePath, JSON.stringify(installed, null, 2) + '\n')
  writeFileSync(lockPath, lock)
  timed('composition', materializeComposition)
  timed('verify', verifyInstalled)
  materializeMissingRootPackages(join(profile, 'node_modules'))
  writeFileSync(markerPath, marker + '\n')
  console.log(`[prepare] replaced ${replaced.length} owned package(s) in place: ${replaced.map(entry => entry.item.name).join(', ') || 'none'}`)
}
let prepared = false
let storedMarker
try {
  storedMarker = readFileSync(markerPath, 'utf8').trim()
  // Markers written before the enterprise archive was part of them: accept the
  // installed archive when its bytes are the release's.
  const stored = JSON.parse(storedMarker)
  if (stored.enterprise === undefined) {
    const installedArchive = join(cache, enterpriseRelease.filename)
    if (existsSync(installedArchive) && createHash('sha256').update(readFileSync(installedArchive)).digest('hex') === enterpriseRelease.sha256) {
      storedMarker = JSON.stringify({ ...stored, enterprise: enterpriseRelease.sha256 })
    }
  }
  prepared = storedMarker === marker
  if (prepared) {
    timed('composition', materializeComposition)
    timed('verify', verifyInstalled)
  }
} catch { prepared = false }
if (!prepared && storedMarker !== undefined && process.env.WORKDSH_PREPARE_FULL !== '1') {
  let sameBase = false
  try { sameBase = markerBase(storedMarker) === markerBase(marker) } catch { sameBase = false }
  if (sameBase) {
    try {
      timed('incremental update', updateOwnedPackagesInPlace)
      prepared = true
    } catch (error) {
      console.error(`[prepare] in-place update failed, falling back to a full rebuild: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
if (!prepared) {
  // Build resources are replaceable; user Profiles are never touched here.
  const backup = output + '.before-ed01-' + Date.now()
  if (existsSync(output)) timed('move previous runtime aside', () => renameSync(output, backup))
  try {
    mkdirSync(profile, { recursive: true }); mkdirSync(cache, { recursive: true })
    cpSync(manifestFile, join(cache, 'release-manifest.json'))
    const dependencies = { '@deepseek-ai/dsh': DSH_VERSION, '@deepseek-ai/dsh-base': DSH_VERSION,
      '@deepseek-ai/dsh-web-app': DSH_VERSION, '@deepseek-ai/dsh-deepseek-account': DSH_VERSION,
      '@deepseek-ai/dsh-app-boot': DSH_VERSION, '@deepseek-ai/dsh-config-editor': DSH_VERSION,
      '@deepseek-ai/dsh-plugin-manager': DSH_VERSION, '@deepseek-ai/dsh-agent-loop': DSH_VERSION,
      '@deepseek-ai/dsh-agent-preset-registry': DSH_VERSION, '@deepseek-ai/dsh-scope': DSH_VERSION,
      '@deepseek-ai/dsh-tool-workspace-dependencies': DSH_VERSION, '@deepseek-ai/dsh-skill-office': DSH_VERSION,
      '@deepseek-ai/cordis-plugin-group': '1.0.4', '@deepseek-ai/dsh-experimental-auto-review': DSH_VERSION,
      // Windows-safe roots: NSIS may flatten pnpm junctions so nested importers
      // can no longer see siblings under .pnpm/node_modules.
      'js-yaml': PROFILE_ROOT_JS_YAML,
      '@deepseek-ai/cosmokit': PROFILE_ROOT_COSMOKIT,
      'resolve.exports': PROFILE_ROOT_RESOLVE_EXPORTS,
      commander: PROFILE_ROOT_COMMANDER,
      '@deepseek-ai/dsh-cmdline': PROFILE_ROOT_DSH_CMDLINE,
      ...manifest.requiredPeers, ...catalogDependencies() }
    const optionalDependencies = {}
    for (const item of manifest.packages) {
      cpSync(join(release, item.filename), join(cache, item.filename))
      const target = PRODUCT_PACKAGES.includes(item.name) ? dependencies : optionalDependencies
      target[item.name] = 'file:../../package-cache/' + item.filename
    }
    const enterprisePlugins = join(release, 'enterprise-plugins')
    const enterpriseManifest = enterpriseManifestFile
    const pkg = { name: 'workdsh-desktop-profile', private: true, type: 'module', packageManager: `pnpm@${OFFICIAL_PNPM_VERSION}`, dependencies, optionalDependencies,
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...PRODUCT_PACKAGES, ...Object.keys(CATALOG_PACKAGES), ...PERSONAL_DEFAULT_EXTRA_BUNDLES, 'workdsh-enterprise-connection'] } } }
    writeProfileManifest(profile, { name: pkg.name, bundles: pkg.dsh.profile.bundles, manifest: pkg })
    // pnpm 11 reads `nodeLinker` from pnpm-workspace.yaml (not .npmrc). Using true
    // hoisted layout avoids shipping a duplicate ~1.1 GiB / ~66k-file `.pnpm` store
    // beside the materialized root packages that Windows NSIS requires.
    const overrideTable = Object.entries(manifest.runtimeOverrides ?? {})
    if (overrideTable.length === 0) throw new Error('kaiwu release carries no product-owned runtime overrides; repack the Profile with scripts/pack-workdsh-profile.mjs')
    const overrides = overrideTable.map(([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}`).join('\n')
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'nodeLinker: hoisted\nautoInstallPeers: true\nstrictPeerDependencies: false\n' + runtimeArchitectureYaml(architecture) + 'overrides:\n' + overrides + '\n')
    timed('pnpm install (full)', () => pnpmInProfile('install', '--prod', '--ignore-scripts'))
    // Promote mandatory official peers into this installation's single root
    // graph, so CLI, Config Editor and Agent providers share module instances.
    for (let pass = 0; pass < 9; pass++) {
      const missing = new Map()
      const scopeDir = join(profile, 'node_modules/@deepseek-ai')
      if (!existsSync(scopeDir)) throw new Error('Profile install is missing node_modules/@deepseek-ai after pnpm install')
      for (const entry of readdirSync(scopeDir)) {
        const pkgPath = join(scopeDir, entry, 'package.json')
        // Hoisted installs can leave transient non-package entries; only inspect real manifests.
        if (!existsSync(pkgPath)) continue
        const pkg = readJson(pkgPath)
        for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
          if (!name.startsWith('@deepseek-ai/') || pkg.peerDependenciesMeta?.[name]?.optional) continue
          const version = manifest.runtimeOverrides?.[name] ?? (name.startsWith('@deepseek-ai/dsh') ? DSH_VERSION : range)
          const installed = join(profile, 'node_modules', name, 'package.json')
          if (!existsSync(installed) || (/^\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(version) && readJson(installed).version !== version)) missing.set(name, name + '@' + version)
        }
      }
      if (!missing.size) break
      if (pass === 8) throw new Error('Official runtime peer closure did not converge')
      timed(`pnpm add peers (pass ${pass + 1})`, () => pnpmInProfile('add', '--save-exact', '--ignore-scripts', ...missing.values()))
    }
    // Praxis: 企业连接 is a default personal bundle. Its client opens 连接企业.
    // Identity and collaboration stay inactive until that login.
    const meta = readJson(enterpriseManifest)
    if (meta.name !== 'workdsh-enterprise-connection' || typeof meta.filename !== 'string') {
      throw new Error('Invalid enterprise connection delivery manifest')
    }
    const archive = join(enterprisePlugins, meta.filename)
    if (!existsSync(archive)) throw new Error('Enterprise connection archive missing: ' + archive)
    mkdirSync(join(output, 'enterprise-plugins'), { recursive: true })
    cpSync(archive, join(output, 'enterprise-plugins', meta.filename))
    cpSync(enterpriseManifest, join(output, 'enterprise-plugins', 'enterprise-plugin-manifest.json'))
    cpSync(archive, join(cache, meta.filename))
    timed('pnpm add enterprise connection', () => pnpmInProfile('add', '--save-exact', '--save-optional', '--ignore-scripts', 'workdsh-enterprise-connection@file:../../package-cache/' + meta.filename))
    const installedProfile = readJson(join(profile, 'package.json'))
    installedProfile.dsh ??= {}
    installedProfile.dsh.profile ??= {}
    installedProfile.dsh.profile.bundles ??= []
    if (!installedProfile.dsh.profile.bundles.includes('workdsh-enterprise-connection')) {
      installedProfile.dsh.profile.bundles.push('workdsh-enterprise-connection')
      writeFileSync(join(profile, 'package.json'), JSON.stringify(installedProfile, null, 2) + '\n')
    }
    materializeComposition()
    timed('verify', verifyInstalled)
    // Root junctions survive NSIS. Packages that exist only as .pnpm siblings do not.
    timed('materialize root packages', () => materializeMissingRootPackages(join(profile, 'node_modules')))
    writeFileSync(markerPath, marker + '\n')
  } catch (error) {
    // Keep the original failure. A rollback that cannot finish must report where
    // the previous runtime is instead of replacing the cause with its own error.
    try {
      rmSync(output, { recursive: true, force: true })
      if (existsSync(backup)) renameSync(backup, output)
    } catch (rollback) {
      console.error(`kaiwu runtime rollback failed (${String(rollback)}); the previous runtime is still at ${backup}`)
    }
    throw error
  }
  // Deleting a whole runtime takes minutes on Windows; nothing waits for it.
  const remover = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/c', 'rmdir', '/s', '/q', backup], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn('rm', ['-rf', backup], { detached: true, stdio: 'ignore' })
  remover.unref()
}
// dsh-mineru drag-drop reads sessions.list.current; ship the mainView-compatible lookup.
{
  const old = 'var currentSession = function () { return ctx.sessions.list.getSnapshot().current; };'
  const next = `var currentSession = function () {
  var state = ctx.sessions.list.getSnapshot();
  if (state.current) return state.current;
  var rows = state.byId ? Object.values(state.byId) : [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (((row.retainedBy && row.retainedBy.mainView) || 0) > 0) return row.id;
  }
  return undefined;
};`
  const client = join(profile, 'node_modules', 'dsh-mineru', 'lib', 'client.js')
  if (existsSync(client)) {
    const text = readFileSync(client, 'utf8')
    if (text.includes(old)) {
      const patched = text.replaceAll(old, next)
      if (!patched.includes('retainedBy.mainView') || patched.includes(old)) throw new Error('MinerU drop session patch failed')
      writeFileSync(client, patched)
    }
  }
}
cpSync(join(profile, 'package.json'), join(output, 'profile-package.json'))
console.log(`Prepared official DSH ${DSH_VERSION} with ${PRODUCT_PACKAGES.length} default features, personal extras (${PERSONAL_DEFAULT_EXTRA_BUNDLES.join(', ')}) and bundled enterprise connection at ${output}`)
