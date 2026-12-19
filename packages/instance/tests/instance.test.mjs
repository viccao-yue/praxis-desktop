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
  seedProfileDefaults,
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

test('a product default is seeded into a pristine patch chain and keeps its comments', () => {
  const root = workspace()
  try {
    const directory = profileDirectoryOf(root, 'kaiwu')
    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: '# the layer this module created\n[]\n' })
    const rows = '- id: mnemon\n  config:\n    writeEnabled: true\n- id: mnemon-source-skills\n  disabled: true\n'
    assert.equal(seedProfileDefaults(directory, rows), true)
    const written = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8')
    assert.ok(written.startsWith('# the layer this module created\n'), 'the layer keeps the comment it was created with')
    assert.ok(written.includes('- id: mnemon\n  config:\n    writeEnabled: true\n'))
    // Seeded once: the file now carries rows, so it is no longer pristine.
    assert.equal(seedProfileDefaults(directory, rows), false)
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), written)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a seed appends to a layer somebody else wrote, and removes nothing', () => {
  const root = workspace()
  try {
    const directory = profileDirectoryOf(root, 'kaiwu')
    const written = '- id: dsh-context\n  config:\n    defaultPlacement: tab\n'
    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: written })
    assert.equal(seedProfileDefaults(directory, '- id: mnemon\n  config: {}\n'), true)
    const after = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8')
    assert.ok(after.startsWith(written), 'the row somebody else wrote is still there, byte for byte')
    assert.ok(after.includes('- id: mnemon\n  config: {}\n'), 'the default arrives on an existing layer too')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a default whose ids are already present is left alone', () => {
  const root = workspace()
  try {
    const directory = profileDirectoryOf(root, 'kaiwu')
    materializeProfile(directory, { name: 'p', bundles: ['a'], patch: '- id: mnemon\n  config:\n    writeEnabled: false\n' })
    const before = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8')
    assert.equal(seedProfileDefaults(directory, '- id: mnemon\n  config:\n    writeEnabled: true\n'), false)
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), before, 'a member edit wins over the default')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a profile with no patch file yet is seeded once, and only once', () => {
  const root = workspace()
  try {
    const directory = join(root, 'fresh-profile')
    assert.equal(seedProfileDefaults(directory, '- id: mnemon\n  config: {}\n'), true)
    assert.equal(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), '- id: mnemon\n  config: {}\n')
    assert.equal(seedProfileDefaults(directory, '- id: mnemon\n  config: {}\n'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a seed with no rows is refused instead of writing an empty layer', () => {
  const root = workspace()
  try {
    assert.throws(() => seedProfileDefaults(join(root, 'p'), '   '), /default rows must be YAML text/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a model policy preserves vLLM compat, input modalities and route defaults end-to-end', () => {
  const root = workspace()
  try {
    const path = join(root, 'models.yml')
    const policy = writeModelPolicy(path, {
      providers: {
        vllm: {
          displayName: 'Local vLLM',
          api: 'openai-completions',
          baseURL: 'http://127.0.0.1:6069/v1',
          compat: {
            supportsDeveloperRole: false,
            supportsFinishReason: false,
            thinkingFormat: 'qwen-chat-template',
          },
          defaultContextWindow: 131_072,
          defaultMaxTokens: 8_192,
          defaultInput: ['text'],
          headers: { Authorization: 'Bearer EMPTY' },
          models: [
            {
              id: 'Qwen3.8-27B',
              name: 'Qwen 3.8 27B',
              contextWindow: 131_072,
              maxTokens: 16_384,
              input: ['text', 'image'],
              compat: { supportsDeveloperRole: false, chatTemplateKwargs: { enable_thinking: { $var: 'thinking.enabled' } } },
              reasoningEfforts: { off: null, high: 'high' },
            },
          ],
        },
      },
      defaultModel: { provider: 'vllm', model: 'Qwen3.8-27B' },
    })

    const roundtripped = readModelPolicy(path)
    assert.deepEqual(roundtripped, policy)
    assert.equal(roundtripped.providers.vllm.compat.thinkingFormat, 'qwen-chat-template')
    assert.equal(roundtripped.providers.vllm.defaultContextWindow, 131_072)
    assert.equal(roundtripped.providers.vllm.defaultMaxTokens, 8_192)
    assert.deepEqual(roundtripped.providers.vllm.defaultInput, ['text'])
    assert.deepEqual(roundtripped.providers.vllm.models[0].input, ['text', 'image'])
    assert.equal(roundtripped.providers.vllm.models[0].compat.supportsDeveloperRole, false)

    const patch = modelPatchRows(roundtripped)
    assert.match(patch, /thinkingFormat: qwen-chat-template/)
    assert.match(patch, /supportsFinishReason: false/)
    assert.match(patch, /defaultContextWindow: 131072/)
    assert.match(patch, /Qwen3\.8-27B/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
