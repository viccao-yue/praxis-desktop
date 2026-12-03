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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSupervisor } from '../src/supervisor.mjs'
import { instanceLayout, prepareMemberInstance } from '../src/instance.mjs'
import { setCredentialRef, writeModelPolicy } from 'workdsh-instance'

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

test('a member rewriting its own booted patch is not a deployment change either', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    const before = supervisor.revision('alice')
    // Exactly what an official settings form write would leave behind.
    writeFileSync(join(layout.memberProfile('alice'), 'cordis.patch.yml'), '# whatever a host would write\n')
    assert.equal(supervisor.revision('alice'), before)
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

test('two members revize differently because their compositions differ', () => {
  const root = workspace()
  try {
    const { layout, supervisor } = supervisorFor(root)
    // Each member patch carries its own documents path, so the compositions are
    // per member by construction.
    assert.notEqual(supervisor.revision('alice'), supervisor.revision('bob'))
    assert.notEqual(layout.memberProfile('alice'), layout.memberProfile('bob'))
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
