import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  contentRevision,
  credentialRefConfigured,
  credentialRefOf,
  credentialsPatchRow,
  emptyModelPolicy,
  instanceRevision,
  materializeProfile,
  modelPatchRows,
  normalizeModelPolicy,
  profileDirectoryOf,
  profileRevision,
  readCredentials,
  readModelPolicy,
  readProfileManifest,
  setCredentialRef,
  unsetCredentialRef,
  writeCredentials,
  writeModelPolicy,
} from '../src/index.mjs'

const workspace = () => mkdtempSync(join(tmpdir(), 'workdsh-instance-'))

test('a materialized profile carries the three contract files', () => {
  const root = workspace()
  try {
    const directory = profileDirectoryOf(root, 'kaiwu')
    const { written } = materializeProfile(directory, {
      name: 'dsh-profile-kaiwu',
      bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
      patch: '- insert:\n    - id: demo\n',
    })
    assert.deepEqual(written.sort(), ['cordis.patch.yml', 'cordis.yml', 'package.json'])
    assert.equal(readFileSync(join(directory, 'cordis.yml'), 'utf8'), '[]\n')
    const manifest = readProfileManifest(directory)
    assert.equal(manifest.name, 'dsh-profile-kaiwu')
    assert.equal(manifest.private, true)
    assert.deepEqual(manifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), '- insert:\n    - id: demo\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('materializing twice keeps an operator edit instead of overwriting it', () => {
  const root = workspace()
  try {
    const directory = join(root, 'profile')
    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: 'first\n' })
    writeFileSync(join(directory, 'cordis.patch.yml'), 'edited by the operator\n')
    const { written } = materializeProfile(directory, { name: 'p', bundles: ['b'], patch: 'second\n' })
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), 'edited by the operator\n')
    // The bundle list is still the caller's to set: it is the composition, not a user edit.
    assert.deepEqual(readProfileManifest(directory).dsh.profile.bundles, ['b'])
    assert.equal(written.includes('cordis.patch.yml'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('overwrite replaces the patch chain and keeps unrelated manifest fields', () => {
  const root = workspace()
  try {
    const directory = join(root, 'profile')
    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: 'first\n' })
    const manifest = readProfileManifest(directory)
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ ...manifest, dependencies: { 'workdsh-bundle': '1.0.0' } }))
    materializeProfile(directory, { name: 'p', bundles: ['c'], patch: 'second\n', overwrite: true })
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), 'second\n')
    assert.deepEqual(readProfileManifest(directory).dependencies, { 'workdsh-bundle': '1.0.0' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a profile manifest refuses a nameless or malformed bundle list', () => {
  const root = workspace()
  try {
    assert.throws(() => materializeProfile(join(root, 'p'), { bundles: ['a'] }), /needs a name/)
    assert.throws(() => materializeProfile(join(root, 'p'), { name: 'p', bundles: ['a', ''] }), /bundles must be a list/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the credentials row points the profile at the instance store', () => {
  const row = credentialsPatchRow('C:/instance/credentials.yaml')
  assert.match(row, /- id: credentials/)
  assert.match(row, /@deepseek-ai\/dsh-credentials-local/)
  assert.match(row, /path: "C:\/instance\/credentials\.yaml"/)
})

test('a missing credential document reads as empty and keeps the version on write', () => {
  const root = workspace()
  try {
    const path = join(root, 'credentials.yaml')
    assert.deepEqual(readCredentials(path), { version: 1, refs: {} })
    setCredentialRef(path, 'DEEPSEEK_API_KEY', 'sk-test')
    assert.equal(credentialRefConfigured(path, 'DEEPSEEK_API_KEY'), true)
    const document = readCredentials(path)
    assert.equal(document.version, 1)
    assert.equal(document.refs.DEEPSEEK_API_KEY, 'sk-test')
    assert.match(readFileSync(path, 'utf8'), /version: 1/)

    assert.equal(unsetCredentialRef(path, 'DEEPSEEK_API_KEY'), true)
    assert.equal(credentialRefConfigured(path, 'DEEPSEEK_API_KEY'), false)
    assert.equal(unsetCredentialRef(path, 'DEEPSEEK_API_KEY'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('writing a credential ref preserves records and foreign sections it does not own', () => {
  const root = workspace()
  try {
    const path = join(root, 'credentials.yaml')
    writeCredentials(path, {
      records: { 'llm-pi-ai/deepseek': { kind: 'api-key', value: 'stored-login' } },
      refs: { OTHER_KEY: 'keep-me' },
    })
    setCredentialRef(path, 'DEEPSEEK_API_KEY', 'sk-test')
    const document = readCredentials(path)
    assert.equal(document.refs.OTHER_KEY, 'keep-me')
    assert.equal(document.refs.DEEPSEEK_API_KEY, 'sk-test')
    assert.equal(document.records['llm-pi-ai/deepseek'].value, 'stored-login')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unbranded route derives a stable credential reference', () => {
  assert.equal(credentialRefOf('deepseek', { apiKeyEnv: 'DEEPSEEK_API_KEY' }), 'DEEPSEEK_API_KEY')
  assert.equal(credentialRefOf('acme-gateway', {}), 'LLM_ACME_GATEWAY_API_KEY')
})

test('an empty model policy renders no rows at all', () => {
  assert.equal(modelPatchRows(emptyModelPolicy()), '')
  assert.deepEqual(readModelPolicy('/definitely/absent/models.yml'), emptyModelPolicy())
})

test('a model policy renders the two loader rows the Loader expects', () => {
  const rows = modelPatchRows({
    providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } },
    defaultModel: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  assert.match(rows, /- id: llm-pi-ai/)
  assert.match(rows, /providers:\n {6}deepseek:\n {8}apiKeyEnv: DEEPSEEK_API_KEY/)
  assert.match(rows, /- id: agent-default-model/)
  assert.match(rows, /provider: deepseek/)
  assert.match(rows, /model: deepseek-flash/)
})

test('a model policy round-trips through the instance file', () => {
  const root = workspace()
  try {
    const path = join(root, 'models.yml')
    const policy = writeModelPolicy(path, {
      providers: {
        'acme-gateway': {
          displayName: 'Acme',
          api: 'openai-completions',
          baseURL: 'https://gateway.acme.example/v1',
          apiKeyEnv: 'ACME_KEY',
          models: [{ id: 'acme-think', contextWindow: 262_144 }],
        },
      },
      defaultModel: { provider: 'acme-gateway', model: 'acme-think' },
    })
    assert.deepEqual(readModelPolicy(path), policy)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a model policy refuses what the Loader would refuse', () => {
  assert.throws(() => normalizeModelPolicy({ providers: { 'Bad Route': {} } }), /invalid provider route name/)
  assert.throws(() => normalizeModelPolicy({ providers: { deepseek: { apiKeyEnv: 'not-a-ref' } } }), /environment-style name/)
  assert.throws(
    () => normalizeModelPolicy({ providers: { deepseek: { api: 'carrier-pigeon' } } }),
    /api must be one of/,
  )
  assert.throws(
    () => normalizeModelPolicy({ providers: { deepseek: {} }, defaultModel: { provider: 'openai', model: 'x' } }),
    /is not a configured route/,
  )
  assert.throws(
    () => normalizeModelPolicy({ providers: { deepseek: { models: [{ id: '' }] } } }),
    /a model needs an id/,
  )
})

test('a revision changes when the composition or the plugin lock changes', () => {
  const root = workspace()
  try {
    const directory = join(root, 'profile')
    const lock = join(root, 'pnpm-lock.yaml')
    writeFileSync(lock, 'lock-v1\n')
    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: 'first\n' })
    const first = instanceRevision({ profileDirectory: directory, files: [lock] })
    assert.equal(instanceRevision({ profileDirectory: directory, files: [lock] }), first)

    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: 'second\n', overwrite: true })
    assert.notEqual(instanceRevision({ profileDirectory: directory, files: [lock] }), first)

    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: 'first\n', overwrite: true })
    writeFileSync(lock, 'lock-v2\n')
    assert.notEqual(instanceRevision({ profileDirectory: directory, files: [lock] }), first)
    // The profile layer is stable once the patch is back to its first content.
    assert.equal(profileRevision(directory), profileRevision(directory))
    assert.equal(instanceRevision({ profileDirectory: directory, files: [lock] }), instanceRevision({ profileDirectory: directory, files: [lock] }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a content revision depends only on the text it is given', () => {
  assert.equal(contentRevision('a', 'b'), contentRevision('a', 'b'))
  assert.notEqual(contentRevision('a', 'b'), contentRevision('a', 'c'))
  assert.equal(contentRevision('').length, 16)
})

test('a missing input is a stable revision, not a crash', () => {
  const root = workspace()
  try {
    const revision = instanceRevision({ profileDirectory: join(root, 'absent'), files: [join(root, 'nope.yaml')] })
    assert.equal(typeof revision, 'string')
    assert.equal(revision.length, 16)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
