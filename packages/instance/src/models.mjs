/**
 * Organization-level model provisioning.
 *
 * Model capability is never shared as a live object; it is *projected* into each
 * Host process. Two files carry it, and they are the only two:
 *
 *   credentials.yaml   the credential store (one for the organization). Every
 *                      member profile points its `credentials` entry at it, so a
 *                      rotation is one write rather than N copies.
 *   models.yml         the provider policy. It is rendered into the patch chain
 *                      every member profile composes, so the organization's
 *                      providers and default model exist in every member host.
 *
 * The policy is rendered as *loader patch rows* rather than as a settings
 * document on purpose. The official settings service persists live form edits
 * into the active profile patch ("Changes persist through the active profile's
 * Cordis patch"), so a patch row is the one representation that means the same
 * thing to the Loader as it does to a settings form. `settings.yaml` is only a
 * one-shot legacy import in that service, and writing it back would fight it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'

/** Value under which the credential store file lives in an instance root. */
export const CREDENTIALS_FILE = 'credentials.yaml'
/** Loader entry that owns the credential store in the base composition. */
export const CREDENTIALS_ENTRY_ID = 'credentials'
/** Credential documents are versioned; `refs` is the key space we write. */
export const CREDENTIALS_DOCUMENT_VERSION = 1
/** Value under which the organization's model policy lives in an instance root. */
export const MODEL_POLICY_FILE = 'models.yml'

/** Loader entries the model policy overrides, in the order they are emitted. */
export const MODEL_ADAPTER_ENTRY = 'llm-pi-ai'
export const DEFAULT_MODEL_ENTRY = 'agent-default-model'

/** Wire protocols a hand-declared route may name. */
export const PROVIDER_APIS = Object.freeze([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
])

const ROUTE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The two instance-owned model files. */
export function instanceFilesOf(instanceRoot) {
  return {
    credentials: join(instanceRoot, CREDENTIALS_FILE),
    models: join(instanceRoot, MODEL_POLICY_FILE),
  }
}

const fail = message => {
  throw new Error(`instance/models: ${message}`)
}

const readYaml = path => {
  if (!existsSync(path)) return undefined
  try {
    const value = parse(readFileSync(path, 'utf8'))
    return value === null ? undefined : value
  } catch (error) {
    fail(`${path} is not valid YAML: ${String(error?.message ?? error)}`)
  }
}

/** Replace a file's whole content without ever exposing a half-written one. */
export function writeFileAtomic(path, text, mode) {
  mkdirSync(join(path, '..'), { recursive: true })
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(temporary, text)
  if (mode !== undefined) {
    try {
      chmodSync(temporary, mode)
    } catch {
      // A Windows filesystem has no POSIX mode; the write already landed.
    }
  }
  renameSync(temporary, path)
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/* ------------------------------------------------------------------ credentials */

/** An empty, valid credential document. */
export const emptyCredentials = () => ({ version: CREDENTIALS_DOCUMENT_VERSION, refs: {} })

/**
 * Read the credential store.
 *
 * Fields this module does not own (`records`, and any foreign top-level key the
 * official store tolerates) are preserved, so a write here never drops a login
 * another surface stored.
 *
 * @param path - the credential document.
 */
export function readCredentials(path) {
  const value = readYaml(path)
  if (value === undefined) return emptyCredentials()
  if (!isRecord(value)) fail(`${path} must hold a mapping`)
  return { ...value, refs: isRecord(value.refs) ? { ...value.refs } : {} }
}

/** Write a credential document, keeping it owner-readable only where supported. */
export function writeCredentials(path, document) {
  const next = { ...document, version: CREDENTIALS_DOCUMENT_VERSION, refs: { ...(document?.refs ?? {}) } }
  if (Object.keys(next.refs).length === 0) delete next.refs
  if (next.records !== undefined && Object.keys(next.records).length === 0) delete next.records
  writeFileAtomic(path, stringify(next), 0o600)
}

/** Whether one reference currently resolves from the store. */
export function credentialRefConfigured(path, ref) {
  const value = readCredentials(path).refs[ref]
  return typeof value === 'string' && value.length > 0
}

/** Store one reference, preserving everything else in the document. */
export function setCredentialRef(path, ref, secret) {
  if (!CREDENTIAL_REF.test(String(ref ?? ''))) fail(`invalid credential reference ${JSON.stringify(ref)}`)
  if (typeof secret !== 'string' || secret.length === 0) fail('a credential value is required')
  const document = readCredentials(path)
  document.refs[ref] = secret
  writeCredentials(path, document)
  return document
}

/** Remove one reference. Returns whether it was there. */
export function unsetCredentialRef(path, ref) {
  const document = readCredentials(path)
  if (!(ref in document.refs)) return false
  delete document.refs[ref]
  writeCredentials(path, document)
  return true
}

/**
 * Patch row that points the credential store at the instance file.
 * @param credentialsPath - absolute path of the instance credential store.
 */
export function credentialsPatchRow(credentialsPath) {
  return [
    `- id: ${CREDENTIALS_ENTRY_ID}`,
    `  name: '@deepseek-ai/dsh-credentials-local'`,
    '  config:',
    `    path: ${JSON.stringify(credentialsPath)}`,
    '',
  ].join('\n')
}

/* ---------------------------------------------------------------- model policy */

/** An organization that has not configured a model yet. */
export const emptyModelPolicy = () => ({ providers: {}, defaultModel: null })

const normalizeModel = (route, model) => {
  if (typeof model === 'string' && model.length > 0) return { id: model }
  if (!isRecord(model)) fail(`provider ${route}: each model must be a model id or a mapping`)
  if (typeof model.id !== 'string' || !model.id) fail(`provider ${route}: a model needs an id`)
  const next = { id: model.id }
  if (typeof model.name === 'string' && model.name) next.name = model.name
  for (const field of ['contextWindow', 'maxTokens']) {
    if (model[field] === undefined) continue
    if (!Number.isInteger(model[field]) || model[field] <= 0) fail(`provider ${route}: ${model.id}.${field} must be a positive integer`)
    next[field] = model[field]
  }
  if (model.reasoningEfforts !== undefined) {
    if (!isRecord(model.reasoningEfforts)) fail(`provider ${route}: ${model.id}.reasoningEfforts must be a mapping`)
    next.reasoningEfforts = { ...model.reasoningEfforts }
  }
  return next
}

const normalizeProvider = (route, value) => {
  if (!ROUTE_ID.test(route)) fail(`invalid provider route name ${JSON.stringify(route)}`)
  if (!isRecord(value)) fail(`provider ${route} must be a mapping`)
  const next = {}
  if (typeof value.apiKeyEnv === 'string' && value.apiKeyEnv) {
    if (!CREDENTIAL_REF.test(value.apiKeyEnv)) fail(`provider ${route}: apiKeyEnv must be an environment-style name`)
    next.apiKeyEnv = value.apiKeyEnv
  }
  if (value.displayName !== undefined) {
    if (typeof value.displayName !== 'string') fail(`provider ${route}: displayName must be a string`)
    if (value.displayName) next.displayName = value.displayName
  }
  if (value.api !== undefined) {
    if (!PROVIDER_APIS.includes(value.api)) fail(`provider ${route}: api must be one of ${PROVIDER_APIS.join(', ')}`)
    next.api = value.api
  }
  if (value.baseURL !== undefined) {
    if (typeof value.baseURL !== 'string' || !/^https?:\/\//.test(value.baseURL)) fail(`provider ${route}: baseURL must be an http(s) URL`)
    next.baseURL = value.baseURL
  }
  if (value.models !== undefined) {
    if (!Array.isArray(value.models)) fail(`provider ${route}: models must be a list`)
    next.models = value.models.map(model => normalizeModel(route, model))
  }
  // A route the pi-ai catalog does not ship must describe itself completely.
  if (next.models !== undefined && next.models.length > 0 && next.api === undefined && next.baseURL !== undefined) {
    fail(`provider ${route}: a hand-declared route with its own baseURL also needs its api`)
  }
  return next
}

/**
 * Validate and copy a model policy.
 *
 * @param policy - `{ providers, defaultModel }`.
 * @returns a normalized policy; throws on anything the Loader would refuse.
 */
export function normalizeModelPolicy(policy) {
  if (policy === undefined || policy === null) return emptyModelPolicy()
  if (!isRecord(policy)) fail('a model policy must be a mapping')
  const providers = {}
  for (const [route, value] of Object.entries(policy.providers ?? {})) providers[route] = normalizeProvider(route, value)
  let defaultModel = null
  if (policy.defaultModel !== undefined && policy.defaultModel !== null) {
    const entry = policy.defaultModel
    if (!isRecord(entry)) fail('defaultModel must be a mapping')
    if (typeof entry.provider !== 'string' || !entry.provider) fail('defaultModel.provider is required')
    if (!(entry.provider in providers)) fail(`defaultModel.provider ${JSON.stringify(entry.provider)} is not a configured route`)
    if (typeof entry.model !== 'string' || !entry.model) fail('defaultModel.model is required')
    defaultModel = { provider: entry.provider, model: entry.model }
  }
  return { providers, defaultModel }
}

/** Read the organization's model policy; an absent file is an empty policy. */
export function readModelPolicy(path) {
  const value = readYaml(path)
  if (value === undefined) return emptyModelPolicy()
  return normalizeModelPolicy(value)
}

/** Write the organization's model policy. */
export function writeModelPolicy(path, policy) {
  const normalized = normalizeModelPolicy(policy)
  const document = { ...normalized }
  if (Object.keys(normalized.providers).length === 0) delete document.providers
  if (normalized.defaultModel === null) delete document.defaultModel
  writeFileAtomic(path, stringify(document))
  return normalized
}

/**
 * Render the policy as loader patch rows.
 *
 * Empty policy → empty string, so a member patch without a model is byte-for-byte
 * the same every time and a revision computed from it never drifts.
 *
 * @param policy - a normalized policy.
 */
export function modelPatchRows(policy) {
  const normalized = normalizeModelPolicy(policy)
  const rows = []
  if (Object.keys(normalized.providers).length > 0) {
    rows.push({ id: MODEL_ADAPTER_ENTRY, config: { providers: normalized.providers } })
  }
  if (normalized.defaultModel !== null) {
    rows.push({ id: DEFAULT_MODEL_ENTRY, config: { ...normalized.defaultModel } })
  }
  if (rows.length === 0) return ''
  return stringify(rows)
}

/** The credential reference a provider route resolves its key from. */
export function credentialRefOf(route, provider) {
  if (typeof provider?.apiKeyEnv === 'string' && provider.apiKeyEnv) return provider.apiKeyEnv
  const derived = `LLM_${String(route).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
  return derived
}
