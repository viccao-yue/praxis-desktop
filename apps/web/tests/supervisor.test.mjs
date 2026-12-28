/**
 * The supervisor's own rules, pinned without booting a Host.
 *
 * The revision is the one number that decides whether a running member host is
 * still current, and it has been wrong in both directions before: it once hashed
 * the model files a host writes itself, so a key save looked like a deployment
 * change and the host was replaced mid-request; and it once ignored the model
 * policy, so a policy change reached nobody. These tests pin the corrected line:
 * only what the *deployment* writes takes part.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSupervisor, memberHostEnv, staleReplaced } from '../src/supervisor.mjs'
import { doorLayerOf, instanceLayout, prepareMemberInstance, sharedProfileOf } from '../src/instance.mjs'
import { readRoster, writeRoster } from '../src/roster.mjs'
import { readProfileManifest, setCredentialRef, writeModelPolicy, writeProfileManifest } from 'workdsh-instance'

const workspace = () => mkdtempSync(join(tmpdir(), 'workdsh-supervisor-'))

const supervisorFor = root => {
  const layout = instanceLayout(root)
  mkdirSync(layout.root, { recursive: true })
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lock-v1\n')
  prepareMemberInstance(layout, 'alice')
  prepareMemberInstance(layout, 'bob')
  // These tests never boot a Host, so the installation only has to be identified.
  const installation = { directory: root, anchor: join(root, 'profile-installation.json'), boot: join(root, 'boot.mjs'), appBoot: join(root, 'app-boot.mjs') }
  return { layout, supervisor: createSupervisor({ layout, installation, cwd: root, idleMinutes: 0 }) }
}

test('a revision is stable across repeated reads', () => {
  const root = workspace()
  try {
    const { supervisor } = supervisorFor(root)
    assert.equal(supervisor.revision('alice'), supervisor.revision('alice'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a key written into the organization store is not a deployment change', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    const before = supervisor.revision('alice')
    setCredentialRef(layout.credentialsFile, 'DEEPSEEK_API_KEY', 'sk-test')
    assert.equal(supervisor.revision('alice'), before, 'a rotation must not restart anybody')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a settings write into the shared profile is not a deployment change either', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    const beforeAlice = supervisor.revision('alice')
    const beforeBob = supervisor.revision('bob')
    // Exactly what a theme choice, an MCP server or a config form leaves behind: the
    // shared patch layer *gains* a row (a form edits its own entry, it never rewrites
    // the whole file), while `package.json` and the lockfile stay as they were.
    const patch = join(sharedProfileOf(layout), 'cordis.patch.yml')
    writeFileSync(patch, `${readFileSync(patch, 'utf8')}- id: ui-theme\n  config:\n    preference: dark\n`)
    assert.equal(supervisor.revision('alice'), beforeAlice, 'a theme must not restart everybody')
    assert.equal(supervisor.revision('bob'), beforeBob)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('installing a plugin into the shared profile is a deployment change for every member', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    const before = supervisor.revision('alice')
    const profile = sharedProfileOf(layout)
    // What the official plugin manager leaves behind after `installBundle`.
    const manifest = readProfileManifest(profile)
    writeProfileManifest(profile, { bundles: [...manifest.dsh.profile.bundles, 'dsh-installed-by-somebody'] })
    writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lock-with-one-more-package\n')
    assert.notEqual(supervisor.revision('alice'), before)
    assert.notEqual(supervisor.revision('bob'), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a model policy change is a deployment change for every member', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    const before = supervisor.revision('alice')
    writeModelPolicy(layout.modelsFile, {
      providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } },
      defaultModel: { provider: 'deepseek', model: 'deepseek-flash' },
    })
    assert.notEqual(supervisor.revision('alice'), before)
    assert.notEqual(supervisor.revision('bob'), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('two members revize differently because their door layers differ', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    // Each door layer carries its own identity and documents path, so the revision is
    // per member by construction — while the profile they boot is the same one.
    assert.notEqual(supervisor.revision('alice'), supervisor.revision('bob'))
    assert.notEqual(doorLayerOf(layout, 'alice'), doorLayerOf(layout, 'bob'))
    assert.equal(prepareMemberInstance(layout, 'alice').profile, prepareMemberInstance(layout, 'bob').profile)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the plugin lock file is part of the revision, so an upgrade restarts hosts', () => {
  const root = workspace()
  try {
    const { supervisor } = supervisorFor(root)
    const before = supervisor.revision('alice')
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lock-v2\n')
    assert.notEqual(supervisor.revision('alice'), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('no host is reported before one is started', () => {
  const root = workspace()
  try {
    const { supervisor } = supervisorFor(root)
    assert.deepEqual(supervisor.status(), [])
    assert.equal(supervisor.isReady('alice'), false)
    assert.deepEqual(supervisor.memberState('alice'), { phase: 'stopped' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('invalidating an idle instance marks nothing and reports zero', () => {
  const root = workspace()
  try {
    const { supervisor } = supervisorFor(root)
    assert.equal(supervisor.invalidate(), 0)
    supervisor.shutdown()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('turning a plugin on or off does retire every host, a theme does not', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    const profile = sharedProfileOf(layout)
    const before = supervisor.revision('alice')

    // A settings form write: the patch file gains a config row, nothing about what
    // runs does. A form edits its own entry — it never rewrites the whole file, and
    // erasing the product's `disabled:` rows would be a composition change.
    const patch = join(profile, 'cordis.patch.yml')
    writeFileSync(patch, `${readFileSync(patch, 'utf8')}- id: ui-theme\n  config:\n    preference: dark\n`)
    assert.equal(supervisor.revision('alice'), before, 'a theme must not retire anybody')

    // The plugin page flipping a switch: same file, different meaning.
    const bobBefore = supervisor.revision('bob')
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: dsh-context\n  disabled: true\n')
    const off = supervisor.revision('alice')
    assert.notEqual(off, before, 'a toggle is a composition change')
    assert.notEqual(supervisor.revision('bob'), bobBefore, 'for every member, not just the one who flipped it')

    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: dsh-context\n  disabled: false\n')
    assert.notEqual(supervisor.revision('alice'), off, 're-enabling is a change of its own')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a stale host is replaced even while a page keeps its stream open', () => {
  const now = 1_000_000
  // The member page is connected (stream) and nothing else is pending: replace now.
  // This is the case that used to need a service restart: the stream held the only
  // "in flight" lease, so the sweep skipped the host forever.
  assert.equal(staleReplaced({ stale: true, unary: 0, streams: 1, staleSince: now }, now), true)
  // A unary request is still running: it gets the drain window, then the host goes
  // anyway — a policy change must not wait for a long page.
  assert.equal(staleReplaced({ stale: true, unary: 1, streams: 1, staleSince: now }, now + 1), false)
  assert.equal(staleReplaced({ stale: true, unary: 1, streams: 1, staleSince: now }, now + 2_000), true)
  // Only stale hosts are replaced by this rule.
  assert.equal(staleReplaced({ stale: false, unary: 0, streams: 3, staleSince: 0 }, now), false)
  assert.equal(staleReplaced(undefined, now), false)
})

test('member host env isolates DSH_AGENTS_HOME, injects shared roots, and projects optional feature gates', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    const home = layout.memberHome('alice')
    const defaultEnv = memberHostEnv(layout, home, { PATH: '/usr/bin', DSH_AGENTS_HOME: '/root/.agents' })
    assert.equal(defaultEnv.DSH_HOME, home)
    assert.equal(defaultEnv.DSH_AGENTS_HOME, join(home, 'agents'))
    assert.equal(defaultEnv.WORKDSH_ASSETS_SHARED_ROOT, layout.sharedAssets)
    assert.equal(defaultEnv.WORKDSH_ASSETS_CACHE_ROOT, join(home, 'assets-cache'))
    assert.equal(defaultEnv.WORKDSH_ASSETS_TEAM_CACHE_ROOT, layout.assetsCache)
    assert.equal(defaultEnv.WORKDSH_ENABLED_OPTIONAL_SKILLS, '')
    assert.equal(defaultEnv.WORKDSH_ENABLED_OPTIONAL_EXPERTS, '')

    const beforeRev = supervisor.revision('alice')
    writeRoster(layout, {
      ...readRoster(layout),
      featureOverrides: { 'libtv-video': 'enabled', 'changqingyun-presets': 'enabled' },
    })
    assert.notEqual(supervisor.revision('alice'), beforeRev, 'toggling optional feature packs must invalidate revision')
    const enabledEnv = memberHostEnv(layout, home, { PATH: '/usr/bin' })
    assert.ok(enabledEnv.WORKDSH_ENABLED_OPTIONAL_SKILLS.split(',').includes('libtv-skill'))
    assert.ok(enabledEnv.WORKDSH_ENABLED_OPTIONAL_SKILLS.split(',').includes('changqingyun-product-intro'))
    assert.ok(enabledEnv.WORKDSH_ENABLED_OPTIONAL_EXPERTS.split(',').includes('changqingyun-product-advisor'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
