/**
 * Member host launcher.
 *
 * A member host is an official Host process booted from an *installation* — a
 * directory holding `profile-installation.json` and the `node_modules` that anchor
 * describes — while its writable profile lives in that member's own home. The
 * official resolver reads `dsh.profile.bundles` from the profile and resolves each
 * name from the installation anchor first, so one installation serves every member
 * and a member profile needs no dependencies of its own.
 *
 * This is the same seam `apps/desktop` boots through; the shells differ in how many
 * instances they run, not in how one is booted. It is also why no member profile
 * links or copies an installation tree: a linked `node_modules` is refused by the
 * Desktop materializer for good reason — anything that installs into the profile
 * would write through the link into the shared installation.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const fail = message => {
  throw new Error(`web/launcher: ${message}`)
}

/** Directory, inside a member home, that holds the boot artifacts this shell writes. */
export const HOST_DIRECTORY = '.praxis-host'

/**
 * Describe and validate one installation.
 *
 * @param directory - the installation root (Desktop ships it as
 *   `workdsh-runtime/profiles/kaiwu`).
 * @returns `{ directory, anchor, boot, appBoot }` with absolute paths.
 */
export function readInstallation(directory) {
  const root = resolve(directory)
  const anchor = join(root, 'profile-installation.json')
  const boot = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')
  const appBoot = join(root, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')
  if (!existsSync(anchor)) {
    fail(`no installation at ${root}: it needs a profile-installation.json. Build one with "pnpm build" (Desktop ships it), or point --installation at an existing one`)
  }
  for (const [label, path] of [['profile boot', boot], ['app boot', appBoot]]) {
    if (!existsSync(path)) fail(`the installation at ${root} is missing its ${label} entry (${path})`)
  }
  return { directory: root, anchor, boot, appBoot }
}

/**
 * Write the launcher one member host is started with.
 *
 * The file is generated rather than shipped because it embeds absolute paths; it is
 * rewritten on every boot so an installation move cannot leave a stale copy behind.
 *
 * Two things are worth reading twice:
 *
 *   - `profile` is the **shared** organization profile: one directory, every member
 *     host. That is what makes a plugin installed by anybody visible to everybody,
 *     and what makes two simultaneous installs queue on one profile lock instead of
 *     racing in two.
 *   - `patchFiles` is the **door layer** — one patch per member, applied by the loader
 *     after the profile's own patch file. Identity, the workspace root, the
 *     organization's model policy and the closed panels live there, so a member
 *     cannot author them into the shared profile and have them stick.
 *
 * @param home - the member's `DSH_HOME`.
 * @param options - `{ installation, profile, profileName, patchFiles }`.
 * @returns the launcher's absolute path.
 */
export function writeMemberHostLauncher(home, options) {
  const { installation } = options
  const profileDirectory = resolve(options.profile)
  const profileName = options.profileName ?? 'web'
  const patchFiles = (options.patchFiles ?? []).map(file => resolve(file))
  const directory = join(home, HOST_DIRECTORY)
  mkdirSync(directory, { recursive: true })
  const launcher = join(directory, 'host.mjs')
  const receipt = join(directory, 'boot.json')
  const url = path => JSON.stringify(pathToFileURL(path).href)
  writeFileSync(launcher, `import { writeFileSync } from 'node:fs'
import { runProfile } from ${url(installation.boot)}
import { loadProfileDirectory, loadLayeredEnv, reportSkippedBundles } from ${url(installation.appBoot)}

const installAnchor = ${JSON.stringify(installation.anchor)}
const profile = loadProfileDirectory('dsh', ${JSON.stringify(profileDirectory)}, installAnchor)
// The shared profile lives at a path the loader would name after the directory; the
// name the deployment uses (and the one plugin tooling prints) is the product's.
profile.name = ${JSON.stringify(profileName)}
reportSkippedBundles('dsh', profile)
// A receipt of what this boot actually mounted, so the front door can tell
// "the installation is short a plugin" from "the member turned something off".
writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({
  profile: profile.name,
  installAnchor,
  mounted: profile.layers.map(layer => layer.packageName),
  skipped: profile.skippedBundles.map(entry => ({ packageName: entry.packageName, reason: entry.reason })),
}, null, 2) + '\\n')
await runProfile({
  environment: loadLayeredEnv('dsh'),
  profile: ${JSON.stringify(profileName)},
  resolvedProfile: { profile, installAnchor },
  patchFiles: ${JSON.stringify(patchFiles)},
  args: process.argv.slice(2),
})
`)
  return launcher
}

/** The boot receipt a member host wrote on its last start, if any. */
export function readBootReceipt(home) {
  try {
    return JSON.parse(readFileSync(join(home, HOST_DIRECTORY, 'boot.json'), 'utf8'))
  } catch {
    return undefined
  }
}
