/**
 * The composition snapshot history and the circuit breaker, pinned without a Host.
 *
 * These two are the only recovery this shell can honestly offer for a shared
 * profile (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`): the front door never sees who
 * installed what, so the unit of recovery is the whole composition — "the last
 * combination that booted" — and a broken composition must roll back once, not
 * restart every member forever.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureSharedProfile, instanceLayout, sharedProfileOf } from '../src/instance.mjs'
import {
  SNAPSHOT_LIMIT,
  clearBreaker,
  compositionOf,
  createCompositionWatcher,
  diffComposition,
  listSnapshots,
  memberBootsOf,
  pluginReport,
  profileDigestOf,
  readBreaker,
  recoverFromFailedBoot,
  rememberWorkingComposition,
  restoreSnapshot,
  snapshotsOf,
  toggleRowsOf,
  toggleSignatureOf,
  writeSnapshot,
} from '../src/plugins.mjs'

const workspace = () => mkdtempSync(join(tmpdir(), 'workdsh-plugins-'))

/** One instance whose shared profile exists, as the front door leaves it. */
function instance() {
  const root = workspace()
  const layout = instanceLayout(root)
  mkdirSync(layout.root, { recursive: true })
  const profile = ensureSharedProfile(layout)
  return { root, layout, profile }
}

/** Record one more composition, as an install would. */
function compose(profile, marker) {
  const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles, `bundle-${marker}`]
  writeFileSync(join(profile, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}

test('the digest covers the composition and only the composition', () => {
  const { root, layout, profile } = instance()
  try {
    const before = profileDigestOf(layout)
    compose(profile, 'one')
    const afterManifest = profileDigestOf(layout)
    assert.notEqual(afterManifest, before, 'a bundle change is a composition change')

    // The patch layer takes part here, unlike the restart revision: a snapshot has to
    // carry the toggles and settings too, or restoring it would not restore them.
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: dsh-context\n  config:\n    defaultPlacement: tab\n')
    const afterPatch = profileDigestOf(layout)
    assert.notEqual(afterPatch, afterManifest)

    // Something that is not part of the composition is not part of the digest.
    writeFileSync(join(profile, 'node_modules-note.txt'), 'unrelated\n')
    assert.equal(profileDigestOf(layout), afterPatch)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a snapshot is a full copy of the composition, newest first, capped', () => {
  const { root, layout, profile } = instance()
  try {
    const first = writeSnapshot(layout, { reason: 'manual', actor: 'owner' })
    assert.equal(listSnapshots(layout).length, 1)
    assert.equal(listSnapshots(layout)[0].id, first.id)
    assert.equal(listSnapshots(layout)[0].reason, 'manual')
    assert.equal(readFileSync(join(snapshotsOf(layout), first.id, 'package.json'), 'utf8'), readFileSync(join(profile, 'package.json'), 'utf8'))
    assert.equal(listSnapshots(layout)[0].digest, first.digest)

    for (let index = 0; index < SNAPSHOT_LIMIT + 3; index += 1) {
      compose(profile, `n${index}`)
      writeSnapshot(layout, { reason: 'boot-ok', actor: 'alice' })
    }
    assert.equal(listSnapshots(layout).length, SNAPSHOT_LIMIT, 'an instance cannot grow snapshots without bound')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('restoring a snapshot puts the whole composition back', () => {
  const { root, layout, profile } = instance()
  try {
    const good = writeSnapshot(layout, { reason: 'boot-ok', actor: 'alice' })
    const goodManifest = readFileSync(join(profile, 'package.json'), 'utf8')
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: whatever\n  disabled: true\n')
    compose(profile, 'broken')
    assert.notEqual(profileDigestOf(layout), good.digest)

    const restored = restoreSnapshot(layout, good.id)
    assert.equal(restored.id, good.id)
    assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), goodManifest)
    assert.equal(profileDigestOf(layout), good.digest)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a composition that booted is remembered once, not on every boot', () => {
  const { root, layout, profile } = instance()
  try {
    const first = rememberWorkingComposition(layout, 'alice')
    assert.equal(typeof first?.id, 'string')
    assert.equal(rememberWorkingComposition(layout, 'bob'), undefined, 'the same composition is one snapshot')
    compose(profile, 'changed')
    const second = rememberWorkingComposition(layout, 'bob')
    assert.equal(typeof second?.id, 'string')
    assert.notEqual(second.id, first.id)
    assert.equal(second.reason, 'boot-ok')
    assert.equal(second.actor, 'bob')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a composition that cannot boot is rolled back once, and then left alone', () => {
  const { root, layout, profile } = instance()
  try {
    const good = writeSnapshot(layout, { reason: 'boot-ok', actor: 'alice' })
    compose(profile, 'brick')
    const brokenManifest = readFileSync(join(profile, 'package.json'), 'utf8')
    const broken = profileDigestOf(layout)
    assert.notEqual(broken, good.digest)

    const restored = recoverFromFailedBoot(layout, 'member host alice exited with 1', 'alice')
    assert.equal(restored?.id, good.id, 'the last good composition comes back')
    assert.equal(profileDigestOf(layout), good.digest)
    const breaker = readBreaker(layout)
    assert.equal(breaker.digest, broken, 'the breaker remembers what failed')
    assert.equal(breaker.restoredFrom, good.id)
    assert.equal(breaker.member, 'alice')

    // The same broken composition again: the breaker refuses a second automatic
    // attempt, so a hopeless composition fails visibly instead of restarting every
    // member forever.
    writeFileSync(join(profile, 'package.json'), brokenManifest)
    assert.equal(profileDigestOf(layout), broken)
    assert.equal(recoverFromFailedBoot(layout, 'again', 'alice'), undefined)

    // Clearing the breaker allows exactly one more automatic attempt.
    clearBreaker(layout)
    assert.equal(readBreaker(layout), undefined)
    const again = recoverFromFailedBoot(layout, 'third time', 'alice')
    assert.equal(again?.id, good.id)
    assert.equal(profileDigestOf(layout), good.digest)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('with nothing but the broken composition there is nothing to go back to', () => {
  const { root, layout } = instance()
  try {
    assert.equal(recoverFromFailedBoot(layout, 'exited', 'alice'), undefined)
    assert.equal(readBreaker(layout), undefined, 'no restore happened, so nothing is remembered')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the ops report says what boots, what each member mounted, and why not', () => {
  const { root, layout, profile } = instance()
  try {
    compose(profile, 'installed-by-a-member')
    mkdirSync(join(layout.memberHome('alice'), '.praxis-host'), { recursive: true })
    writeFileSync(join(layout.memberHome('alice'), '.praxis-host', 'boot.json'), `${JSON.stringify({
      profile: 'web',
      mounted: ['@deepseek-ai/dsh-base', 'bundle-installed-by-a-member'],
      skipped: [{ packageName: 'dsh-broken', reason: 'cannot resolve profile bundle' }],
    })}\n`)

    const report = pluginReport(layout, [{ id: 'alice' }, { id: 'bob' }])
    assert.equal(report.profile, sharedProfileOf(layout))
    assert.equal(report.digest, profileDigestOf(layout))
    assert.ok(report.bundles.includes('bundle-installed-by-a-member'))
    assert.deepEqual(report.installed, [])
    assert.deepEqual(report.snapshots, [])
    assert.equal(report.breaker, null)

    const alice = report.members.find(row => row.member === 'alice')
    assert.equal(alice.booted, true)
    assert.equal(alice.mounted, 2)
    assert.equal(alice.skipped.length, 1)
    assert.equal(alice.skipped[0].packageName, 'dsh-broken')
    const bob = report.members.find(row => row.member === 'bob')
    assert.equal(bob.booted, false, 'a member who never booted is not healthy either')
    // The same shape for a member who never started: the console renders this row
    // without checking, so a missing field is a blank panel, not a detail.
    assert.deepEqual(bob, { member: 'bob', booted: false, mounted: 0, skipped: [] })

    // The same rows without a roster read: `memberBootsOf` is the pure half.
    assert.equal(memberBootsOf(layout, [{ id: 'alice' }]).length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ---- what counts as a composition change ------------------------------------

test('a toggle is a composition change and a setting is not', () => {
  const { root, layout, profile } = instance()
  try {
    const before = toggleSignatureOf(layout)
    // Exactly what a settings form writes: an entry's config is added, no `disabled`.
    // The file is appended to, not rewritten: erasing the rows that carry `disabled:`
    // would be a composition change, because it changes what runs.
    writeFileSync(join(profile, 'cordis.patch.yml'), `${readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')}- id: ui-theme\n  config:\n    preference: dark\n`)
    assert.equal(toggleSignatureOf(layout), before, 'a theme must not retire anybody')

    // Exactly what the plugin page writes when somebody flips a switch.
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: dsh-context\n  disabled: true\n')
    const off = toggleSignatureOf(layout)
    assert.notEqual(off, before)

    // Re-enabling it is a change of its own.
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: dsh-context\n  disabled: false\n')
    assert.notEqual(toggleSignatureOf(layout), off)

    // An inserted row is a new plugin, not a toggle: installs are seen through the
    // bundle list instead.
    writeFileSync(join(profile, 'cordis.patch.yml'), '- insert:\n    - id: workdsh-audit\n      name: workdsh-plugin-audit\n      config:\n        disabled: true\n')
    assert.equal(toggleSignatureOf(layout), '\u0001none')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the toggle scanner reads ids and flags, and nothing else', () => {
  const rows = toggleRowsOf([
    '# a comment',
    '- id: alpha',
    '  disabled: true',
    '- id: "beta"',
    '  name: something',
    '  disabled: false',
    '- id: gamma',
    '  config:',
    '    disabled: true',
    '- insert:',
    '    - id: delta',
    '      disabled: true',
    '',
  ].join('\n'))
  assert.deepEqual([...rows].sort(), [['alpha', true], ['beta', false]])
})

test('the diff names what arrived, what left, and which switches moved', () => {
  const before = { bundles: ['a', 'b'], dependencies: { a: '1' }, toggles: { c: 'on', d: 'on' } }
  const after = { bundles: ['a', 'c'], dependencies: { a: '1', c: '2' }, toggles: { c: 'off', d: 'on' } }
  const diff = diffComposition(before, after)
  assert.equal(diff.changed, true)
  assert.deepEqual(diff.addedBundles, ['c'])
  assert.deepEqual(diff.removedBundles, ['b'])
  assert.deepEqual(diff.addedPackages, ['c'])
  assert.deepEqual(diff.removedPackages, [])
  assert.deepEqual(diff.disabled, ['c'])
  assert.deepEqual(diff.enabled, [])
  assert.equal(diffComposition(after, after).changed, false, 'no change is no audit entry')
})

test('the watcher records one audit entry per composition change and rotates hosts', () => {
  const { root, layout, profile } = instance()
  const entries = []
  let rotations = 0
  const watcher = createCompositionWatcher({
    layout,
    audit: { record: (actor, action, detail) => entries.push({ actor, action, detail }) },
    supervisor: { invalidate: () => { rotations += 1; return 1 } },
    intervalMs: 60_000,
  })
  try {
    assert.equal(watcher.check(), undefined, 'nothing changed yet')

    // A setting: not a composition change, so nothing is recorded and nobody restarts.
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: ui-theme\n  config:\n    preference: dark\n')
    assert.equal(watcher.check(), undefined)
    assert.deepEqual(entries, [])
    assert.equal(rotations, 0)

    // An install, as the official plugin page leaves it behind.
    compose(profile, 'installed')
    const recorded = watcher.check()
    assert.equal(recorded.changed, true)
    assert.deepEqual(recorded.addedBundles, ['bundle-installed'])
    assert.equal(entries.length, 1)
    assert.equal(entries[0].actor, 'member-host')
    assert.equal(entries[0].action, 'plugins.changed')
    assert.equal(entries[0].detail.addedBundles[0], 'bundle-installed')
    assert.equal(rotations, 1, 'idle hosts have to come back on the new composition')

    assert.equal(watcher.check(), undefined, 'the same change is not recorded twice')
  } finally {
    watcher.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test('the composition facts a diff needs are read from the shared profile', () => {
  const { root, layout, profile } = instance()
  try {
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
    manifest.dependencies = { 'dsh-a': 'link:/tmp/a' }
    writeFileSync(join(profile, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: dsh-context\n  disabled: true\n')

    const facts = compositionOf(layout)
    assert.ok(facts.bundles.includes('@deepseek-ai/dsh-base'))
    assert.deepEqual(facts.dependencies, { 'dsh-a': 'link:/tmp/a' })
    assert.deepEqual(facts.toggles, { 'dsh-context': 'off' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
