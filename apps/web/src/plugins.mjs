/**
 * The organization's plugin composition, seen from the front door.
 *
 * Two jobs live here, and both exist because the composition is now one shared
 * profile that any member may change through DSH's own surfaces
 * (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`):
 *
 *   1. **A way back.** A composition is snapshotted every time it actually boots.
 *      "The last combination that worked" is the only recovery a hand-edited shared
 *      profile can honestly offer: the front door never sees who installed what, so
 *      it cannot undo one install selectively — but it can put the whole composition
 *      back.
 *   2. **A circuit breaker.** One member can install a plugin that no Host can boot,
 *      which is the only fatal failure mode of a shared profile. The supervisor then
 *      restores the last good snapshot once and retries once, and stops: a broken
 *      shared profile must never turn into a restart storm across the organization.
 *
 * Nothing here is an install path. Installing is DSH's business, in the plugin page
 * and the plugin market, for every member. This module only observes, snapshots and
 * restores.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readBootReceipt } from './launcher.mjs'
import { sharedProfileOf } from './instance.mjs'

/** The profile files a snapshot carries: the composition and its exact versions. */
export const SNAPSHOT_FILES = Object.freeze(['package.json', 'pnpm-lock.yaml', 'cordis.patch.yml'])

/** How many snapshots are kept; older ones are pruned so an instance cannot grow unbounded. */
export const SNAPSHOT_LIMIT = 10

/** Directory holding one instance's composition snapshots. */
export const snapshotsOf = layout => join(layout.root, 'plugin-snapshots')

/** File recording the composition that failed to boot, so the breaker trips once. */
export const breakerFileOf = layout => join(layout.root, 'plugin-breaker.json')

const readOrMark = path => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return '\u0001absent'
  }
}

/** The composition digest: exactly the files a snapshot carries.
 *
 * The shared patch layer takes part here, unlike the supervisor's restart revision
 * which ignores it so a theme change does not restart everybody. A snapshot has to
 * capture the toggles and the settings as well, because putting the composition back
 * means putting all of it back.
 */
export function profileDigestOf(layout) {
  const profile = sharedProfileOf(layout)
  const hash = createHash('sha256')
  for (const file of SNAPSHOT_FILES) {
    hash.update(file).update('\u0000').update(readOrMark(join(profile, file))).update('\u0000')
  }
  return hash.digest('hex').slice(0, 16)
}

/**
 * The digest of the plugin toggles alone.
 *
 * This is what a Host restart is allowed to react to inside the patch layer: turning
 * a plugin on or off changes what runs, while a theme, a locale or an MCP server does
 * not. Both are written into the same file by the same settings service, so the
 * difference has to be read out of it rather than assumed from the file's mtime.
 */
export function toggleSignatureOf(layout) {
  const rows = [...toggleRowsOf(readOrMark(join(sharedProfileOf(layout), 'cordis.patch.yml')))]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, disabled]) => `${id}=${disabled ? 'off' : 'on'}`)
    .join('\n')
  return rows === '' ? '\u0001none' : createHash('sha256').update(rows).digest('hex').slice(0, 16)
}

/** Every snapshot, newest first: `{ id, at, digest, reason, actor }`. */
export function listSnapshots(layout) {
  const directory = snapshotsOf(layout)
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => {
      try {
        const read = JSON.parse(readFileSync(join(directory, entry.name, 'meta.json'), 'utf8'))
        return { id: entry.name, at: read.at, digest: read.digest, reason: read.reason, actor: read.actor }
      } catch {
        // A snapshot whose metadata is unreadable is still one somebody can restore by
        // hand; listing it with what is provable beats hiding it.
        return { id: entry.name, at: entry.name.slice(0, 15), digest: undefined, reason: 'unreadable', actor: undefined }
      }
    })
    .sort((left, right) => {
      // `at` first: two snapshots can land in the same second, and "newest first" is
      // what both the breaker and the ops page rely on.
      const byTime = String(right.at ?? '').localeCompare(String(left.at ?? ''))
      return byTime !== 0 ? byTime : (left.id < right.id ? 1 : -1)
    })
}

/**
 * Snapshot the composition as it is right now.
 *
 * @param layout - from `instanceLayout`.
 * @param options - `{ reason, actor }`, recorded in `meta.json`.
 * @returns the new snapshot's `{ id, digest }`.
 */
export function writeSnapshot(layout, options = {}) {
  const profile = sharedProfileOf(layout)
  const digest = profileDigestOf(layout)
  const at = new Date().toISOString()
  const id = `${at.replace(/[-:]/gu, '').replace(/\..*$/u, '')}Z-${digest.slice(0, 8)}`
  const directory = join(snapshotsOf(layout), id)
  mkdirSync(directory, { recursive: true })
  for (const file of SNAPSHOT_FILES) {
    const source = join(profile, file)
    if (existsSync(source)) cpSync(source, join(directory, file))
  }
  const meta = { id, at, digest, ...options }
  writeFileSync(join(directory, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`)
  pruneSnapshots(layout)
  return meta
}

/** Keep only the newest {@link SNAPSHOT_LIMIT} snapshots. */
function pruneSnapshots(layout) {
  for (const entry of listSnapshots(layout).slice(SNAPSHOT_LIMIT)) {
    rmSync(join(snapshotsOf(layout), entry.id), { recursive: true, force: true })
  }
}

/**
 * Snapshot the composition if it is not the one already known to boot.
 *
 * Called after a Host comes up, so "the last good composition" means what it says.
 */
export function rememberWorkingComposition(layout, member) {
  const digest = profileDigestOf(layout)
  if (listSnapshots(layout)[0]?.digest === digest) return undefined
  return writeSnapshot(layout, { reason: 'boot-ok', actor: member })
}

/**
 * Put one snapshot's composition back.
 *
 * Only the files a snapshot carries are restored. Modules installed after it stay in
 * `node_modules`, which is harmless: the bundle list is what decides what boots.
 *
 * @returns `{ id, digest }` of the restored snapshot.
 */
export function restoreSnapshot(layout, id) {
  const directory = join(snapshotsOf(layout), id)
  if (!existsSync(directory)) throw new Error(`no such snapshot: ${id}`)
  const profile = sharedProfileOf(layout)
  mkdirSync(profile, { recursive: true })
  for (const file of SNAPSHOT_FILES) {
    const source = join(directory, file)
    if (existsSync(source)) cpSync(source, join(profile, file))
  }
  const meta = join(directory, 'meta.json')
  const digest = existsSync(meta) ? JSON.parse(readFileSync(meta, 'utf8')).digest : profileDigestOf(layout)
  return { id, digest }
}

/** The composition that already failed to boot, or undefined. */
export function readBreaker(layout) {
  try {
    return JSON.parse(readFileSync(breakerFileOf(layout), 'utf8'))
  } catch {
    return undefined
  }
}

/** Record a circuit-breaker trip. */
export function writeBreaker(layout, record) {
  writeFileSync(breakerFileOf(layout), `${JSON.stringify(record, null, 2)}\n`)
  return record
}

/** Forget the breaker, so the next failure is allowed one recovery attempt again. */
export function clearBreaker(layout) {
  rmSync(breakerFileOf(layout), { force: true })
}

/**
 * Restore the last good composition after a Host failed to boot.
 *
 * One attempt per composition, never a loop: the breaker remembers which digest was
 * already rolled back, so a composition that is broken beyond a restore fails
 * visibly instead of restarting every member forever.
 *
 * @param layout - from `instanceLayout`.
 * @param failure - the error that killed the boot, as text.
 * @param member - the member whose Host failed.
 * @returns the snapshot that was restored, or undefined when there was nothing to do.
 */
export function recoverFromFailedBoot(layout, failure, member) {
  const digest = profileDigestOf(layout)
  if (readBreaker(layout)?.digest === digest) return undefined
  const snapshot = listSnapshots(layout).find(entry => entry.digest !== digest)
  if (snapshot === undefined) return undefined
  restoreSnapshot(layout, snapshot.id)
  writeBreaker(layout, {
    at: new Date().toISOString(),
    member,
    digest,
    restoredFrom: snapshot.id,
    reason: failure,
  })
  return snapshot
}

/**
 * The plugin toggles in the shared patch layer: `entry id → disabled?`.
 *
 * Read with a scanner rather than a YAML parser on purpose. The file is written by
 * the official settings service and by the plugin page as a flat sequence of
 * operations, and the only ones that change *what runs* are the `- id: …` rows that
 * carry `disabled:`. A full parse would also have to survive whatever a member typed
 * into that file, while this only has to answer one question.
 *
 * Rows inside an `insert:` block are skipped: an inserted row is a new plugin, and a
 * member installing one appends to `dsh.profile.bundles` instead.
 */
export function toggleRowsOf(patchText) {
  const toggles = new Map()
  const chunks = String(patchText ?? '').split(/^(?=- )/mu)
  for (const chunk of chunks) {
    if (/^- insert:/u.test(chunk)) continue
    const id = /^- id:\s*(\S.*?)\s*$/mu.exec(chunk)?.[1]
    if (id === undefined) continue
    // Exactly two spaces: a `disabled:` nested under `config:` is a plugin's own
    // field, not the row's switch.
    const flagged = /^ {2}disabled:\s*(\S+)\s*$/mu.exec(chunk)?.[1]
    if (flagged === undefined) continue
    toggles.set(id.replace(/^["']|["']$/gu, ''), flagged === 'true')
  }
  return toggles
}

/** The composition facts that decide what boots: bundles, extra packages, toggles. */
export function compositionOf(layout) {
  const profile = sharedProfileOf(layout)
  let bundles = []
  let dependencies = {}
  try {
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
    bundles = manifest.dsh?.profile?.bundles ?? []
    dependencies = manifest.dependencies ?? {}
  } catch {
    // An unreadable manifest is reported by the ops page; here it is simply empty.
  }
  const toggles = {}
  for (const [id, disabled] of [...toggleRowsOf(readOrMark(join(profile, 'cordis.patch.yml')))].sort(([left], [right]) => left.localeCompare(right))) {
    toggles[id] = disabled ? 'off' : 'on'
  }
  return { bundles: [...bundles], dependencies: { ...dependencies }, toggles }
}

/**
 * What changed between two compositions, in the terms an audit entry should carry.
 *
 * @returns `{ changed, addedBundles, removedBundles, addedPackages, removedPackages, enabled, disabled }`.
 */
export function diffComposition(before, after) {
  const of = (list, other) => list.filter(name => !other.includes(name))
  const enabled = []
  const disabled = []
  for (const [id, state] of Object.entries(after.toggles)) {
    const previous = before.toggles[id]
    if (previous === state) continue
    if (state === 'off') disabled.push(id)
    else enabled.push(id)
  }
  const addedBundles = of(after.bundles, before.bundles)
  const removedBundles = of(before.bundles, after.bundles)
  const addedPackages = of(Object.keys(after.dependencies), Object.keys(before.dependencies))
  const removedPackages = of(Object.keys(before.dependencies), Object.keys(after.dependencies))
  return {
    changed: addedBundles.length + removedBundles.length + addedPackages.length + removedPackages.length + enabled.length + disabled.length > 0,
    addedBundles,
    removedBundles,
    addedPackages,
    removedPackages,
    enabled,
    disabled,
  }
}

/**
 * Watch the shared composition and record what changed.
 *
 * The front door never sees the install that a member performs inside their own Host,
 * so this is the only honest record of it: a poll on the composition facts, and one
 * audit entry per change naming the packages and the toggles. Settings still do not
 * count — a theme change is not a composition change, and it must not retire anybody.
 *
 * @param options - `{ layout, audit, log, supervisor, intervalMs, onSnapshot }`.
 * @returns `{ check, stop, current }`; `check` is exposed for tests and for the
 *   console's "refresh".
 */
export function createCompositionWatcher(options) {
  const { layout, audit, log } = options
  const intervalMs = options.intervalMs ?? 5_000
  let current = compositionOf(layout)
  let stopped = false

  const check = () => {
    const next = compositionOf(layout)
    const diff = diffComposition(current, next)
    current = next
    if (!diff.changed) return undefined
    const entry = { ...diff, compositor: 'member-host' }
    audit?.record('member-host', 'plugins.changed', entry)
    log?.('plugins-changed', entry)
    // An idle host has to come back on the new composition, and a running one is only
    // marked: the sweep replaces it once it is answering nothing
    // (`writeCapabilities` does the same thing for a catalog switch).
    options.supervisor?.invalidate()
    return entry
  }

  const timer = setInterval(check, intervalMs)
  timer.unref?.()

  return {
    check,
    current: () => current,
    stop: () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
    },
  }
}

/** What each member's last boot actually mounted, and what it had to skip. */
export function memberBootsOf(layout, members) {
  return members.map(member => {
    const receipt = readBootReceipt(join(layout.root, 'members', member.id, 'home'))
    // The row shape is the same whether or not a Host ever started: a reader that
    // has to guard every field against `undefined` will forget one.
    if (receipt === undefined) return { member: member.id, booted: false, mounted: 0, skipped: [] }
    return {
      member: member.id,
      booted: true,
      profile: receipt.profile,
      mounted: Array.isArray(receipt.mounted) ? receipt.mounted.length : 0,
      skipped: Array.isArray(receipt.skipped) ? receipt.skipped : [],
    }
  })
}

/**
 * Everything the ops page shows: the composition, the snapshots, the breaker, and
 * per-member boot health. Read-only — the three actions are routes in `admin.mjs`.
 *
 * @param layout - from `instanceLayout`.
 * @param members - the roster's members (`readRoster(layout).members`).
 */
export function pluginReport(layout, members) {
  const profile = sharedProfileOf(layout)
  let bundles = []
  let installed = []
  try {
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
    bundles = manifest.dsh?.profile?.bundles ?? []
    installed = Object.keys(manifest.dependencies ?? {})
  } catch {
    // A profile that cannot be read is exactly what the ops page must be able to say.
  }
  const snapshots = listSnapshots(layout)
  return {
    profile,
    digest: profileDigestOf(layout),
    bundles,
    installed,
    snapshots,
    latestSnapshot: snapshots[0] ?? null,
    breaker: readBreaker(layout) ?? null,
    members: memberBootsOf(layout, members),
  }
}
