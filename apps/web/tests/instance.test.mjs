import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { forwardedHeaders } from '../src/proxy.mjs'
import {
  DEFAULT_DISABLED_BUNDLES,
  MEMBER_BUNDLES,
  PROFILE_NAME,
  RETIRED_BUNDLES,
  assertMemberId,
  capabilityReport,
  doorComposition,
  doorLayerOf,
  enabledOptionalExperts,
  enabledOptionalSkills,
  ensureSharedProfile,
  instanceBundles,
  instanceLayout,
  prepareMemberInstance,
  sharedProfileOf,
} from '../src/instance.mjs'
import { readRoster, writeRoster } from '../src/roster.mjs'
import { readProfileManifest, writeModelPolicy, writeProfileManifest } from 'workdsh-instance'

const workspace = () => mkdtempSync(join(tmpdir(), 'workdsh-web-'))

test('a member id may not address anything but a directory inside members/', () => {
  assert.equal(assertMemberId('alice'), 'alice')
  assert.equal(assertMemberId('a.b_c-1'), 'a.b_c-1')
  for (const bad of ['../alice', 'alice/../../etc', '', '.hidden', 'a b', undefined, 42]) {
    assert.throws(() => assertMemberId(bad), /invalid member id/)
  }
})

test('every member host gets its own home and door layer, and they share one profile', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const alice = prepareMemberInstance(layout, 'alice')
    const bob = prepareMemberInstance(layout, 'bob')
    assert.notEqual(alice.home, bob.home)
    assert.ok(alice.home.startsWith(join(root, 'members')))
    assert.equal(layout.memberDocuments('alice'), join(alice.home, 'documents'))

    // One profile, outside every member home: this is what makes a plugin one member
    // installs visible to the others, and what serializes two installs.
    assert.equal(alice.profile, sharedProfileOf(layout))
    assert.equal(bob.profile, alice.profile)
    assert.equal(alice.profile.startsWith(join(root, 'members')), false)
    const manifest = readProfileManifest(alice.profile)
    assert.equal(manifest.name, `dsh-profile-${PROFILE_NAME}`)
    assert.deepEqual(manifest.dsh.profile.bundles, instanceBundles(layout))
    assert.equal(manifest.dsh.profile.bundles.length, MEMBER_BUNDLES.length - DEFAULT_DISABLED_BUNDLES.length)

    // The door layer is per member, inside that member's home.
    assert.equal(alice.doorLayer, doorLayerOf(layout, 'alice'))
    assert.notEqual(alice.doorLayer, bob.doorLayer)
    assert.ok(alice.doorLayer.startsWith(alice.home))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the shared profile keeps what members installed, prunes retired bundles, and follows tri-state roster', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    // Simulate an existing instance upgrading from an older release that still listed
    // retired bundles plus one extra bundle installed manually by a member.
    const directory = ensureSharedProfile(layout)
    writeProfileManifest(directory, {
      bundles: [...MEMBER_BUNDLES, ...RETIRED_BUNDLES, 'dsh-somebody-installed-this'],
    })

    // Reconcile under factory defaults: retired bundles are pruned, default-disabled
    // bundles stay off, and member-installed bundles remain untouched.
    ensureSharedProfile(layout)
    const afterDefault = readProfileManifest(directory)
    for (const retired of RETIRED_BUNDLES) {
      assert.equal(afterDefault.dsh.profile.bundles.includes(retired), false, `retired bundle ${retired} must be pruned`)
    }
    assert.equal(afterDefault.dsh.profile.bundles.includes('dsh-comfyui'), false, 'default-disabled bundle stays off')
    assert.equal(afterDefault.dsh.profile.bundles.includes('workdsh-plugin-experts'), false, 'optional default-disabled product bundle stays off')
    assert.equal(afterDefault.dsh.profile.bundles.includes('dsh-somebody-installed-this'), true, 'an install is not a typo to prune')

    // Admin explicitly enables a default-off bundle and disables a default-on bundle.
    writeRoster(layout, {
      ...readRoster(layout),
      bundleOverrides: {
        'workdsh-plugin-experts': 'enabled',
        'dsh-context': 'disabled',
      },
    })
    ensureSharedProfile(layout)
    const manifest = readProfileManifest(directory)
    assert.equal(manifest.dsh.profile.bundles.includes('workdsh-plugin-experts'), true, 'explicit admin enable must stick')
    assert.equal(manifest.dsh.profile.bundles.includes('dsh-context'), false, 'explicit admin disable must stick')
    assert.equal(manifest.dsh.profile.bundles.includes('dsh-somebody-installed-this'), true, 'member install survives')

    // And reconciling is idempotent.
    const before = readFileSync(join(directory, 'package.json'), 'utf8')
    ensureSharedProfile(layout)
    assert.equal(readFileSync(join(directory, 'package.json'), 'utf8'), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the front door never erases what a member wrote into the shared patch layer', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const directory = ensureSharedProfile(layout)
    // Stand in for what the settings service, the plugin page and the market write.
    const saved = '- id: dsh-context\n  config:\n    defaultPlacement: tab\n'
    writeFileSync(join(directory, 'cordis.patch.yml'), saved)
    prepareMemberInstance(layout, 'alice')
    prepareMemberInstance(layout, 'bob')
    const after = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8')
    assert.ok(after.startsWith(saved), 'every row a member saved is still there, byte for byte')
    // The only thing the front door adds is the product default it has not seen yet.
    assert.ok(after.includes('- id: mnemon\n'), 'an existing instance still picks up the Memory System default')
    prepareMemberInstance(layout, 'alice')
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), after, 'and it is added exactly once')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the Memory System default is seeded once into the shared profile, then members own it', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const directory = ensureSharedProfile(layout)
    const seeded = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8')
    assert.match(seeded, /^- id: mnemon$/m, 'the Memory System starts configured, not at factory state')
    assert.match(seeded, /^- id: mnemon-strategy-auto-capture$/m)
    assert.match(seeded, /^- id: ui-chat$/m, 'Chat display defaults start at compact 工作步骤展示 & 性能与用量')
    assert.match(seeded, /transcriptView: compact/)
    assert.match(seeded, /performanceUsage: compact/)

    // A member tunes it in Settings. The next boot must not put the default back:
    // these rows are theirs, which is also why they are not in the door layer.
    const edited = seeded
      .replace('writeEnabled: true', 'writeEnabled: false')
      .replace('transcriptView: compact', 'transcriptView: detailed')
    assert.notEqual(edited, seeded)
    writeFileSync(join(directory, 'cordis.patch.yml'), edited)
    prepareMemberInstance(layout, 'alice')
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), edited)
    assert.equal(doorComposition(layout, 'alice').includes('mnemon'), false, 'an org-enforced door row would override the member')
    assert.equal(doorComposition(layout, 'alice').includes('ui-chat'), false, 'ui-chat must stay user-overridable in Settings')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a member host reports itself as a team member, and carries the governance services', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const patch = doorComposition(layout, 'alice')
    assert.match(patch, /- id: workdsh-identity-local/)
    assert.match(patch, /name: workdsh-provider-identity-local/)
    // The whole point: not a personal owner, and not a personal organization.
    assert.ok(patch.includes('principalId: "alice"'))
    assert.ok(patch.includes('role: "member"'))
    assert.ok(patch.includes("organizationKind: 'team'"))
    // experts, projects, library, connectors and workbenches inject these by
    // contract, so a patch without them boots those plugins merely "pending".
    for (const id of ['workdsh-audit', 'workdsh-access', 'workdsh-session-access', 'workdsh-tool-access']) {
      assert.match(patch, new RegExp(`- id: ${id}$`, 'm'), `${id} must be projected`)
    }
    // A team organization is the case where nothing can be inherited from a
    // "personal owner", so both access bridges must be told this Host IS one
    // fixed member. Omitting it is not a degraded mode: every tool call is
    // denied with access/runtime-unbound while the page UI still looks fine
    // (2026-12-08: the model could not search a knowledge base, run a shell or
    // open a page).
    assert.match(
      patch,
      /- id: workdsh-session-access\n {6}name: workdsh-plugin-access\/session\n {6}config:\n {8}autoBindFixedMemberSessions: true$/m,
      'the session bridge must be allowed to bind a session to this member',
    )
    assert.match(
      patch,
      /- id: workdsh-tool-access\n {6}name: workdsh-plugin-access\/tool\n {6}config:\n {8}autoBindPersonalSessions: true\n {8}autoBindFixedMemberSessions: true$/m,
      'the tool gateway must be allowed to bind a session to this member',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a member host has no surface this shell cannot honour, and keeps the plugin surfaces', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const patch = doorComposition(layout, 'alice')
    // The Host runs on a server, so handing a path to the operating system's own
    // applications and browsing that server for a second workspace are both dead
    // ends; the door also refuses `workspace/create`.
    for (const id of ['open-in-app', 'ui-open-in-app', 'directory-picker']) {
      assert.match(patch, new RegExp(`- id: ${id}\\n {2}disabled: true$`, 'm'), `${id} must be off`)
    }
    // The model settings page belongs to the admin console: one Host carries one
    // provider set, and in a shared profile that set is the organization's.
    assert.match(patch, /- id: ui-settings-models\n {2}disabled: true$/m, 'the model settings page must be off')
    // The plugin surfaces are the opposite: they are how everybody installs and
    // configures plugins (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`).
    for (const id of ['ui-plugin-manager', 'ui-settings-plugins']) {
      assert.equal(new RegExp(`- id: ${id}\\n {2}disabled: true$`, 'm').test(patch), false, `${id} must stay available`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a member profile carries the same product defaults as the Desktop installation', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const patch = doorComposition(layout, 'alice')
    // The four shared defaults, appended verbatim from profiles/shared/praxis-defaults.
    assert.match(patch, /- id: better-sidebar\n {2}config:\n {4}tabsEnabled:/)
    assert.match(patch, /- id: agent-preset-registry\n {2}name: '@deepseek-ai\/dsh-agent-preset-registry'\n {2}config:\n {4}default: standard/)
    for (const presetId of ['preset-ptc', 'preset-minimal', 'preset-cordis']) {
      assert.match(patch, new RegExp(`- id: ${presetId}\\n {2}disabled: true$`, 'm'), `${presetId} must be disabled`)
    }
    assert.match(patch, /- id: sandbox-policy\n {2}config:\n {4}mode: !!js process\.env\.DSH_PERMISSION_MODE \?\? 'danger-full-access'/)
    assert.match(patch, /- id: approval\n {2}config:\n {4}policy: !!js "\(process\.env\.DSH_PERMISSION_MODE \?\? 'danger-full-access'\) === 'danger-full-access' \? 'never' : 'ask'"/)
    assert.match(patch, /- id: permission\n {2}config:[\s\S]*?defaultPreset: !!js process\.env\.DSH_PERMISSION_MODE \?\? 'danger-full-access'/)
    assert.match(patch, /- id: dsh-context\n {2}config:/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('tri-state capability overrides take precedence over defaults, honor legacy disabledBundles, and flag typos', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const defaults = instanceBundles(layout)
    assert.equal(defaults.length, MEMBER_BUNDLES.length - DEFAULT_DISABLED_BUNDLES.length)
    assert.equal(defaults.includes('workdsh-plugin-experts'), false)
    assert.equal(defaults.includes('dsh-context'), true)
    assert.deepEqual(enabledOptionalSkills(layout), [])
    assert.deepEqual(enabledOptionalExperts(layout), [])

    // Legacy disabledBundles + explicit tri-state bundleOverrides + featureOverrides.
    writeRoster(layout, {
      ...readRoster(layout),
      disabledBundles: ['dsh-context', 'dsh-mineru', '@deepseek-ai/dsh-base'],
      bundleOverrides: {
        'workdsh-plugin-experts': 'enabled',
        'dsh-comfyui': 'enabled',
      },
      featureOverrides: {
        'libtv-video': 'enabled',
        'changqingyun-presets': 'enabled',
      },
    })
    const bundles = instanceBundles(layout)
    assert.equal(bundles.includes('dsh-context'), false, 'legacy disabledBundles turns off a default-on bundle')
    assert.equal(bundles.includes('workdsh-plugin-experts'), true, 'explicit override turns on a default-off bundle')
    assert.equal(bundles.includes('dsh-comfyui'), true)
    // Official bundles cannot be disabled even if listed.
    assert.equal(bundles.includes('@deepseek-ai/dsh-base'), true)
    assert.equal(bundles.length, defaults.length - 1 + 2)

    // Retired bundle (dsh-mineru) is silently accepted; illegal official bundle stays visible in ignored.
    const report = capabilityReport(layout)
    assert.deepEqual(report.ignored, ['@deepseek-ai/dsh-base'])
    assert.ok(enabledOptionalSkills(layout).includes('libtv-skill'))
    assert.ok(enabledOptionalSkills(layout).includes('changqingyun-product-intro'))
    assert.ok(enabledOptionalExperts(layout).includes('changqingyun-product-advisor'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the projected patch shares one credential store and keeps workspaces home-local', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const patch = doorComposition(layout, 'alice')
    assert.match(patch, /- id: credentials/)
    assert.ok(patch.includes(JSON.stringify(layout.credentialsFile)))
    assert.match(patch, /- id: workspace-controller/)
    assert.ok(patch.includes(JSON.stringify(layout.memberDocuments('alice'))))
    // The shared store is outside the member home, so it is one file for the organization.
    assert.equal(layout.credentialsFile.startsWith(layout.memberHome('alice')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an organization with no model policy projects no model rows at all', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const patch = doorComposition(layout, 'alice')
    assert.equal(patch.includes('llm-pi-ai'), false)
    assert.equal(patch.includes('agent-default-model'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the organization model policy reaches every member identically', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    mkdirSync(layout.root, { recursive: true })
    writeModelPolicy(layout.modelsFile, {
      providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } },
      defaultModel: { provider: 'deepseek', model: 'deepseek-flash' },
    })
    const alice = prepareMemberInstance(layout, 'alice')
    const bob = prepareMemberInstance(layout, 'bob')
    for (const prepared of [alice, bob]) {
      assert.match(prepared.patch, /- id: llm-pi-ai/)
      assert.match(prepared.patch, /apiKeyEnv: DEEPSEEK_API_KEY/)
      assert.match(prepared.patch, /- id: agent-default-model/)
      const onDisk = readFileSync(prepared.doorLayer, 'utf8')
      assert.equal(onDisk, prepared.patch.endsWith('\n') ? prepared.patch : `${prepared.patch}\n`)
    }
    // The patch differs between members only in the paths that belong to them.
    assert.notEqual(alice.patch, bob.patch)
    assert.equal(alice.patch.replaceAll('alice', 'member'), bob.patch.replaceAll('bob', 'member'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the door layer is rewritten on boot so a stale copy cannot survive', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const first = prepareMemberInstance(layout, 'alice')
    writeFileSync(first.doorLayer, 'stale\n')
    mkdirSync(layout.root, { recursive: true })
    writeModelPolicy(layout.modelsFile, {
      providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } },
      defaultModel: null,
    })
    const second = prepareMemberInstance(layout, 'alice')
    const onDisk = readFileSync(second.doorLayer, 'utf8')
    assert.equal(onDisk.includes('stale'), false)
    assert.match(onDisk, /- id: llm-pi-ai/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a member home carries the credential reference, never the value', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    mkdirSync(layout.root, { recursive: true })
    writeModelPolicy(layout.modelsFile, { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } }, defaultModel: null })
    const prepared = prepareMemberInstance(layout, 'alice')
    const patch = readFileSync(prepared.doorLayer, 'utf8')
    assert.match(patch, /apiKeyEnv: DEEPSEEK_API_KEY/)
    // Only the reference name appears; the store it points at lives outside the home.
    assert.ok(patch.includes(JSON.stringify(layout.credentialsFile)))
    assert.equal(prepared.profile.startsWith(layout.root), true)
    assert.equal(layout.credentialsFile.startsWith(layout.memberHome('alice')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('forwarding replaces exactly the identity-carrying headers', () => {
  const target = { port: 39_401, cookie: 'dsh-auth=host-credential' }
  const headers = forwardedHeaders({
    host: 'front.example:39077',
    origin: 'http://front.example:39077',
    cookie: 'workdsh_member=member-token',
    'content-type': 'application/json',
    connection: 'keep-alive',
    te: 'trailers',
  }, target)
  assert.equal(headers.host, '127.0.0.1:39401')
  assert.equal(headers.origin, 'http://127.0.0.1:39401')
  // The member cookie must never reach a Host process.
  assert.equal(headers.cookie, 'dsh-auth=host-credential')
  assert.equal(headers['content-type'], 'application/json')
  // Hop-by-hop headers are the connection's, not the exchange's.
  assert.equal('connection' in headers, false)
  assert.equal('te' in headers, false)
})

test('a request without an Origin header stays without one', () => {
  const headers = forwardedHeaders({ host: 'x', cookie: 'c' }, { port: 1, cookie: 'host' })
  assert.equal('origin' in headers, false)
})

test('the door layer never emits workdsh-knowledge config that would clobber shared profile settings', () => {
  const root = workspace()
  try {
    const layout = instanceLayout(root)
    const patch = doorComposition(layout, 'alice')
    assert.equal(/- id: workdsh-knowledge\b/.test(patch), false)
    assert.equal(patch.includes('storageRoot'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
