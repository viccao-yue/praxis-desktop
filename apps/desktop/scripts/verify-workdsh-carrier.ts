/** Verify that the Electron carrier contains no second Harness runtime. */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractFile, listPackage } from '@electron/asar'
import { DSH_VERSION, OFFICIAL_PNPM_VERSION } from './runtime-version.mjs'
import { ENTERPRISE_PACKAGES, PRODUCT_PACKAGES, RELEASE_PACKAGES } from './workdsh-package-boundary.mjs'
import { verifyBuiltPackageExports, verifyDefaultComposition, verifyDefaultProfile, verifyInstalledDshVersions, verifyOfficialWebPackages, verifyProfileRelease, verifyReleaseArchives } from './verify-profile-release.mjs'
import { parseDeploymentConfig } from '../src/deployment-config.ts'
import { verifyNativeWorkbenchFrame } from '../../../scripts/native-workbench-frame-patch.mjs'
import {verifyOfficialRuntimeProvenance} from './official-runtime-provenance.mjs'

interface PackContext {
  appOutDir: string
  electronPlatformName: string
  arch: number
  packager: { appInfo: { productFilename: string } }
}

export function normalizeAsarEntry(entry: string): string {
  return entry.replaceAll('\\', '/').replace(/^\//u, '')
}

/** Cross-arch macOS smoke (x64 Node on arm64 CI) needs Rosetta and longer timeouts. */
export function packagedNodeInvocation(
  node: string,
  args: readonly string[],
  options: {
    readonly expectedArch: string
    readonly hostArch?: string
    readonly platform?: NodeJS.Platform
    readonly timeout: number
    readonly archHelperExists?: boolean
  },
): { command: string; argv: string[]; timeout: number } {
  const hostArch = options.hostArch ?? process.arch
  const platform = options.platform ?? process.platform
  const crossArch = platform === 'darwin' && options.expectedArch !== hostArch
  // Rosetta first-launch of an x64 Node can exceed native timeouts on arm64 runners.
  const timeout = crossArch ? Math.max(options.timeout * 3, 180_000) : options.timeout
  const useArch = crossArch
    && options.expectedArch === 'x64'
    && hostArch === 'arm64'
    && (options.archHelperExists ?? existsSync('/usr/bin/arch'))
  return useArch
    ? { command: '/usr/bin/arch', argv: ['-x86_64', node, ...args], timeout }
    : { command: node, argv: [...args], timeout }
}

/** Run the packaged Node with cross-arch macOS handling. */
export function runPackagedNode(
  node: string,
  args: readonly string[],
  options: {
    readonly expectedArch: string
    readonly hostArch?: string
    readonly platform?: NodeJS.Platform
    readonly timeout: number
    readonly encoding?: BufferEncoding
    readonly maxBuffer?: number
  },
): ReturnType<typeof spawnSync> {
  const invocation = packagedNodeInvocation(node, args, options)
  return spawnSync(invocation.command, invocation.argv, {
    encoding: options.encoding ?? 'utf8',
    timeout: invocation.timeout,
    ...(options.maxBuffer === undefined ? {} : { maxBuffer: options.maxBuffer }),
  })
}

/** Read final copied package entries, including public SDK declarations. A
 * valid source archive cannot prove that extraResources retained its exports. */
export function verifyPackagedOwnedExports(profile: string, names: readonly string[] = RELEASE_PACKAGES): void {
  for (const name of names) {
    const directory = join(profile, 'node_modules', name)
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name?: string; exports?: unknown }
    if (manifest.name !== name) throw new Error('Packaged export inventory names another package: ' + name)
    verifyBuiltPackageExports(manifest, directory)
  }
}

export async function afterPack(context: PackContext): Promise<void> {
  if (context.electronPlatformName === 'darwin') {
    const plist = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Info.plist')
    const nativeRole = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :LSUIElement', plist], { encoding: 'utf8' })
    if (nativeRole.status !== 0 || nativeRole.stdout.trim() !== 'true') throw new Error('macOS carrier must start as a native UIElement before browser worker JavaScript runs')
  }
  const resources = context.electronPlatformName === 'darwin'
    ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : join(context.appOutDir, 'resources')
  const archive = join(resources, 'app.asar')
  const packagedDeployment = readFileSync(join(resources, 'workdsh-config.json'))
  const generatedDeployment = readFileSync(fileURLToPath(new URL('../build/deployment/workdsh-config.json', import.meta.url)))
  parseDeploymentConfig(JSON.parse(packagedDeployment.toString('utf8')) as unknown)
  if (!packagedDeployment.equals(generatedDeployment)) throw new Error('Packaged deployment configuration differs from this build')
  if (!existsSync(archive)) throw new Error(`Missing Electron carrier: ${archive}`)
  const entries = listPackage(archive, { isPack: false }).map(normalizeAsarEntry)
  if (!entries.includes('lib/workdsh-main.js')) throw new Error('Electron carrier has no kaiwu entry point')
  if (!entries.includes('lib/connection-preload.cjs')) throw new Error('Electron carrier has no isolated connection preload')
  if (entries.some(entry => entry.startsWith('node_modules/'))) {
    throw new Error('Electron carrier contains duplicate node_modules; Harness must come only from the bundled Profile')
  }
  const manifest = JSON.parse(extractFile(archive, 'package.json').toString('utf8')) as {
    main?: string
    dependencies?: Record<string, string>
  }
  if (manifest.main !== 'lib/workdsh-main.js' || Object.keys(manifest.dependencies ?? {}).length > 0) {
    throw new Error('Electron carrier must declare only the kaiwu entry point, without runtime dependencies')
  }

  const runtime = join(resources, 'workdsh-runtime')
  if (existsSync(join(runtime, 'node'))) {
    throw new Error('Desktop contains a duplicate Node runtime outside the official primary runtime')
  }
  const primary = JSON.parse(readFileSync(join(runtime, 'primary-runtime', 'runtime.json'), 'utf8')) as {
    desktopVersion?: string
    pnpm?: string
    arch?: string
  }
  const expectedArch=context.arch===1?'x64':context.arch===3?'arm64':undefined
  if(!expectedArch||!['darwin','win32'].includes(context.electronPlatformName))throw Error('Unsupported packaged binary resource target')
  const binaryTarget=`${context.electronPlatformName==='darwin'?'mac':'win'}-${expectedArch}`
  verifyOfficialRuntimeProvenance(join(runtime,'primary-runtime'),binaryTarget)
  const profile = join(runtime, 'profiles', 'kaiwu')
  // Inspect copied Resources bytes: a preparation log or receipt cannot prove
  // that the official Conversation frame actually reached this installer.
  await verifyNativeWorkbenchFrame(profile)
  const cache = join(runtime, 'package-cache')
  const release = JSON.parse(readFileSync(join(cache, 'release-manifest.json'), 'utf8')) as {
    packages: Array<{ name: string; version: string; filename: string; sha256: string }>
  }
  verifyProfileRelease(release, DSH_VERSION, RELEASE_PACKAGES)
  verifyPackagedOwnedExports(profile, release.packages.map(item => item.name))
  verifyReleaseArchives(release, cache)
  verifyOfficialWebPackages(release, profile)
  const profileManifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    dsh?: { profile?: { bundles?: string[] } }
  }
  verifyDefaultProfile(profileManifest)
  const installation = JSON.parse(readFileSync(join(profile, 'profile-installation.json'), 'utf8')) as { dependencies?: Record<string, string>; peerDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
  if (JSON.stringify(installation.dependencies) !== JSON.stringify(profileManifest.dependencies) || installation.optionalDependencies !== undefined) {
    throw new Error('Installation anchor is not derived from the one default Profile manifest')
  }
  for (const name of Object.keys(profileManifest.optionalDependencies ?? {})) {
    const version = JSON.parse(readFileSync(join(profile, 'node_modules', name, 'package.json'), 'utf8')).version as string
    if (installation.peerDependencies?.[name] !== version) throw new Error('Installation infrastructure/enterprise peer differs from installed archive: ' + name)
  }
  const productPackages = new Set(PRODUCT_PACKAGES)
  const selected = profileManifest.dsh?.profile?.bundles ?? []
  if (!selected.includes('workdsh-enterprise-connection')) {
    throw new Error('Desktop personal profile must enable workdsh-enterprise-connection')
  }
  {
    const client = join(profile, 'node_modules', 'workdsh-enterprise-connection', 'client.browser.js')
    if (!existsSync(client)) throw new Error('Packaged 企业连接 is missing Settings Client: client.browser.js')
    const source = readFileSync(client, 'utf8')
    const text = source.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    if (!source.includes('id: "workdsh-enterprise-connection"')
      || !source.includes('settings.section')
      || !text.includes('企业账号')
      || !text.includes('连接企业')) {
      throw new Error('Packaged 企业连接 Client does not expose 设置 → 企业账号 → 连接企业')
    }
  }
  const selectedWorkdsh = selected.filter(name => name.startsWith('workdsh-') && name !== 'workdsh-enterprise-connection')
  const directWorkdsh = Object.keys(profileManifest.dependencies ?? {}).filter(name => name.startsWith('workdsh-'))
  if (selectedWorkdsh.length !== productPackages.size || selectedWorkdsh.some(name => !productPackages.has(name))) {
    throw new Error(`Desktop must select exactly ${productPackages.size} kaiwu product bundles, found ${selectedWorkdsh.join(', ')}`)
  }
  if (directWorkdsh.length !== productPackages.size || directWorkdsh.some(name => !productPackages.has(name))) {
    throw new Error(`Desktop must directly install exactly ${productPackages.size} kaiwu product bundles, found ${directWorkdsh.join(', ')}`)
  }
  const lockfile = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')
  for (const item of release.packages) {
    if (!existsSync(join(cache, item.filename))) throw new Error(`Bundled plugin archive is missing: ${item.filename}`)
    const installed = JSON.parse(readFileSync(join(profile, 'node_modules', item.name, 'package.json'), 'utf8')) as { version?: string; exports?: Record<string, unknown>; peerDependencies?: Record<string, string> }
    if (installed.version !== item.version) throw new Error(`Bundled owned version mismatch: ${item.name}`)
    if (!productPackages.has(item.name) && Object.hasOwn(profileManifest.dependencies ?? {}, item.name)) {
      throw new Error(`Internal kaiwu service is a direct product dependency: ${item.name}`)
    }
    const dependencies = productPackages.has(item.name) ? profileManifest.dependencies : profileManifest.optionalDependencies
    if (dependencies?.[item.name]?.replaceAll('\\', '/') !== `file:../../package-cache/${item.filename}`) {
      throw new Error(`Bundled ${item.name} must use a portable archive path in its expected dependency section`)
    }
    if (ENTERPRISE_PACKAGES.includes(item.name) && (!installed.exports?.['./desktop'] || installed.peerDependencies?.['@deepseek-ai/dsh'] !== DSH_VERSION)) {
      throw new Error(`Shipped ${item.name} has no compatible Desktop enterprise entry`)
    }
  }
  const patch = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')
  verifyDefaultComposition(patch)
  for (const name of release.packages.map(item => item.name).filter(name => !productPackages.has(name) && !ENTERPRISE_PACKAGES.includes(name))) {
    if (['workdsh-contracts', 'workdsh-ui', 'workdsh-provider-browser-session'].includes(name)) continue // inserted by the bundle patch
    if (!patch.includes(`name: ${name}`)) throw new Error(`Internal kaiwu service is missing from Profile patch: ${name}`)
  }
  if (/file:(?:\/|[a-z]:)/iu.test(lockfile)) {
    throw new Error('Bundled plugin lockfile contains a build-machine path')
  }
  const packages = join(runtime, 'profiles', 'kaiwu', 'node_modules', '@deepseek-ai')
  const residualLibre = readdirSync(packages).filter(name => name === 'libreoffice-kit' || name.startsWith('libreoffice-kit-'))
  if (residualLibre.length > 0) {
    throw new Error('Packaged runtime unexpectedly contains LibreOfficeKit: ' + residualLibre.join(', '))
  }
  const names = readdirSync(packages).filter(name => name === 'dsh' || name.startsWith('dsh-'))
  const instances = verifyInstalledDshVersions(profile, DSH_VERSION)
  const node = join(runtime, 'primary-runtime', 'dependencies', 'node', 'bin',
    context.electronPlatformName === 'win32' ? 'node.exe' : 'node')
  // Official release binaries carry the upstream signing identity. Re-sign with
  // Hardened Runtime entitlements that include allow-unsigned-executable-memory
  // (required for Intel V8 mprotect); final Developer ID signing follows afterPack.
  if (context.electronPlatformName === 'darwin') {
    const entitlements = fileURLToPath(new URL('./node-runtime-entitlements.plist', import.meta.url))
    const signed = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', entitlements, node], { encoding: 'utf8', timeout: 30_000 })
    if (signed.error || signed.status !== 0) throw new Error('Packaged Node runtime signing failed: ' + String(signed.error ?? signed.stderr))
  }
  const runNode = (args: readonly string[], timeout: number, maxBuffer?: number) => runPackagedNode(node, args, {
    expectedArch,
    timeout,
    ...(maxBuffer === undefined ? {} : { maxBuffer }),
  })
  const native = runNode(['--input-type=module', '-e',
    "import { createRequire } from 'node:module'; const root = createRequire(process.argv[1]); createRequire(root.resolve('@deepseek-ai/cordis-plugin-loader'))('node-addon-require-builtin'); console.log('native runtime load passed')", join(profile, 'package.json')], 30_000)
  if (native.error || native.status !== 0) throw new Error('Packaged Node cannot load the official native plugin dependency: ' + String(native.error ?? native.stderr))
  process.stdout.write(String(native.stdout ?? ''))
  const pnpm = join(runtime, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs')
  if (primary.pnpm !== OFFICIAL_PNPM_VERSION || !existsSync(pnpm)) throw new Error('Packaged official pnpm CLI is missing or has another version')
  const packageManager = runNode([pnpm, '--version'], 30_000)
  if (packageManager.error || packageManager.status !== 0 || String(packageManager.stdout ?? '').trim() !== primary.pnpm) {
    throw new Error('Packaged official pnpm JavaScript CLI cannot run with its bundled Node')
  }
  const inventoryCheck = fileURLToPath(new URL('./verify-product-plugin-inventory.mjs', import.meta.url))
  const inventory = runNode([inventoryCheck, runtime], 120_000)
  if (inventory.error || inventory.status !== 0) {
    throw new Error(`Packaged kaiwu plugin inventory check failed: ${String(inventory.error ?? inventory.stderr)}`)
  }
  process.stdout.write(String(inventory.stdout ?? ''))
  const hostCheck = fileURLToPath(new URL('./verify-installation-anchor.mjs', import.meta.url))
  const host = runNode([hostCheck, runtime], 150_000, 1024 * 1024)
  if (host.error || host.status !== 0) throw new Error('Packaged full Host startup check failed: ' + String(host.error ?? String(host.stderr ?? '') + String(host.stdout ?? '')))
  process.stdout.write(String(host.stdout ?? ''))
  console.log(`Verified thin Electron carrier and ${names.length} root / ${instances} total Harness ${DSH_VERSION} package instances`)
}

export default afterPack
