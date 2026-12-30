/**
 * The instance control plane: the API behind the administration console.
 *
 * Everything here is an *organization* mutation — the roster, the model policy,
 * the credential store — and every one of them is decided in this process from
 * the caller's role in the roster, never from a request field. The console page is
 * only a client of these routes; the authority is this file.
 *
 * Nothing here is reachable from inside a member's Host process. Those routes
 * exist on the front door alone, so a member does not meet a disabled button —
 * they meet a namespace that is not there.
 */
import {
  PROVIDER_APIS,
  createPaddleOcrClient,
  credentialRefConfigured,
  credentialRefOf,
  normalizeModelPolicy,
  normalizeOcrPolicy,
  ocrPolicyFingerprint,
  readCredentials,
  readModelPolicy,
  readOcrPolicy,
  setCredentialRef,
  unsetCredentialRef,
  writeModelPolicy,
  writeOcrPolicy,
} from 'workdsh-instance'
import { ControlError, answerOf, controlError } from './errors.mjs'
import { json, readJson } from './http.mjs'
import {
  assertAdministrator,
  assertCanManageMember,
  assertCanReadMember,
  assertOwner,
} from './policy.mjs'
import {
  issueMember,
  ownerOf,
  publicMember,
  readRoster,
  reissueOtp,
  removeMember,
  requireMember,
  transferOwnership,
  updateMember,
  writeRoster,
} from './roster.mjs'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  OPTIONAL_FEATURE_PACKS,
  SWITCHABLE_BUNDLES,
  capabilityReport,
  effectiveBundleOverrides,
} from './instance.mjs'
import { REPOSITORY_ROOT } from './composition.mjs'
import {
  clearBreaker,
  listSnapshots,
  pluginReport,
  profileDigestOf,
  readBreaker,
  restoreSnapshot,
  writeSnapshot,
} from './plugins.mjs'

const MEMBER_PATH = /^\/admin\/members\/([^/]+)$/
const MEMBER_OTP_PATH = /^\/admin\/members\/([^/]+)\/otp$/

/**
 * The checked-in pi-ai catalog snapshot.
 *
 * The front door must not import pi-ai (a Host-side library), so it describes a
 * provider route from this file instead: which ids are built in, what endpoint and
 * protocols they default to. `scripts/pi-ai-catalog.test.mjs` keeps it honest.
 */
const CATALOG_FILE = join(REPOSITORY_ROOT, 'profiles', 'shared', 'pi-ai-catalog.json')

function readCatalog() {
  try {
    const document = JSON.parse(readFileSync(CATALOG_FILE, 'utf8'))
    const providers = document?.providers
    if (providers === null || typeof providers !== 'object' || Array.isArray(providers)) throw new Error('providers must be a mapping')
    return { generatedFrom: document.generatedFrom ?? null, providers }
  } catch {
    // A deployment without the snapshot still serves hand-declared routes; it just
    // cannot tell which ids are built in, so every route is treated as custom.
    return { generatedFrom: null, providers: {} }
  }
}

const decode = value => {
  try {
    return decodeURIComponent(value)
  } catch {
    throw controlError('invalid-input', `malformed path segment ${JSON.stringify(value)}`)
  }
}

/**
 * Build the control plane.
 *
 * @param options - `{ layout, sessions, supervisor, audit, log }`.
 */
export function createAdminApi(options) {
  const { layout, sessions, supervisor, audit, ocrProxy } = options
  const log = options.log ?? (() => {})
  /** Re-read on every request: the document is the authority, not a cache. */
  const rosterNow = () => readRoster(layout)
  /** The built-in catalog, read once: it is a checked-in file, not a runtime fact. */
  const catalog = readCatalog()

  const modelView = () => {
    const policy = readModelPolicy(layout.modelsFile)
    return {
      providers: Object.entries(policy.providers).map(([route, provider]) => {
        const credentialRef = credentialRefOf(route, provider)
        return {
          ...provider,
          route,
          displayName: provider.displayName ?? route,
          api: provider.api ?? null,
          baseURL: provider.baseURL ?? null,
          models: provider.models ?? null,
          catalog: catalog.providers[route] ?? null,
          credentialRef,
          credentialSet: credentialRefConfigured(layout.credentialsFile, credentialRef),
        }
      }),
      defaultModel: policy.defaultModel,
    }
  }

  const self = actor => ({
    member: publicMember(actor),
    organization: {
      id: rosterNow().id,
      members: rosterNow().members.length,
      owner: ownerOf(rosterNow())?.id ?? null,
    },
  })

  const listMembers = actor => {
    assertAdministrator(actor)
    const roster = rosterNow()
    return { members: roster.members.map(publicMember), owner: ownerOf(roster)?.id ?? null }
  }

  const readMember = (actor, memberId) => {
    const target = requireMember(rosterNow(), memberId)
    assertCanReadMember(actor, target)
    return { member: publicMember(target) }
  }

  /**
   * Add a member: an account name, a role, and a credential the system picks.
   *
   * The administrator never types a password — the response carries a one-time
   * password, which is the only time it exists in plaintext. See
   * `docs/adr/batch1/B1-008：一次性口令加进程播种owner.md`.
   */
  const addMember = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const { roster: next, member, otp, expiresAt } = issueMember(rosterNow(), {
      id: body.value?.id,
      name: body.value?.name,
      role: body.value?.role,
      issuedBy: actor.id,
    })
    writeRoster(layout, next)
    audit.record(actor.id, 'member.create', {
      target: member.id,
      role: member.role,
      ...(member.name === undefined ? {} : { name: member.name }),
    })
    audit.record(actor.id, 'member.otp.issue', { target: member.id, expiresAt })
    log('member-create', { target: member.id, role: member.role })
    return { status: 201, body: { member: publicMember(member), oneTimePassword: otp, expiresAt } }
  }

  const patchMember = async (actor, request, memberId) => {
    const target = requireMember(rosterNow(), memberId)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const patch = body.value && typeof body.value === 'object' ? body.value : {}
    // Self-edit is allowed exclusively for one's own display name; role/state changes still hit assertCanManageMember.
    const selfNameOnly = actor.id === target.id && patch.role === undefined && patch.state === undefined && patch.name !== undefined
    if (selfNameOnly) assertAdministrator(actor)
    else assertCanManageMember(actor, target)
    const roster = rosterNow()
    const { roster: next, member } = updateMember(roster, memberId, patch)
    writeRoster(layout, next)
    if (member.state === 'suspended') {
      // A suspended member loses the process, not the home.
      supervisor.stop(member.id)
    } else if (member.role !== target.role) {
      // The role decides which surfaces exist in that process, so a promotion and a
      // demotion are both composition changes.
      supervisor.invalidate()
    }
    audit.record(actor.id, 'member.update', {
      target: member.id,
      role: member.role,
      state: member.state,
      ...(member.name === undefined ? {} : { name: member.name }),
    })
    return { status: 200, body: { member: publicMember(member) } }
  }

  const deleteMember = (actor, url, memberId) => {
    const target = requireMember(rosterNow(), memberId)
    assertCanManageMember(actor, target)
    const roster = rosterNow()
    const next = removeMember(roster, memberId)
    writeRoster(layout, next)
    sessions.revokeMember(memberId)
    supervisor.stop(memberId)
    if (url.searchParams.get('purge') === '1') {
      rmSync(layout.memberRoot(memberId), { recursive: true, force: true })
      audit.record(actor.id, 'member.purge', { target: memberId })
    }
    audit.record(actor.id, 'member.delete', { target: memberId })
    return { status: 200, body: { deleted: memberId } }
  }

  /**
   * Replace a member's credential with a fresh one-time password.
   *
   * This is the only "reset" there is, and it destroys the old password rather than
   * adding a second way in: an administrator who could set a password would know it,
   * and "I revoked their access" would not be true.
   */
  const reissueOneTimePassword = (actor, memberId) => {
    const target = requireMember(rosterNow(), memberId)
    assertCanManageMember(actor, target)
    const { roster: next, otp, expiresAt } = reissueOtp(rosterNow(), memberId, { issuedBy: actor.id })
    writeRoster(layout, next)
    sessions.revokeMember(memberId)
    audit.record(actor.id, 'member.otp.issue', { target: memberId, expiresAt })
    log('member-otp-issue', { target: memberId })
    return {
      status: 200,
      body: { member: publicMember(requireMember(next, memberId)), oneTimePassword: otp, expiresAt, sessionsEnded: true },
    }
  }

  const transfer = async (actor, request) => {
    assertOwner(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const targetId = body.value?.memberId
    if (typeof targetId !== 'string' || !targetId) throw controlError('invalid-input', 'memberId is required')
    const next = transferOwnership(rosterNow(), targetId)
    writeRoster(layout, next)
    audit.record(actor.id, 'ownership.transfer', { target: targetId })
    return {
      status: 200,
      body: {
        owner: ownerOf(next).id,
        members: next.members.map(publicMember),
        // The caller is now an admin; the console has to re-render as one.
        self: publicMember(requireMember(next, actor.id)),
      },
    }
  }

  const readModels = actor => {
    assertAdministrator(actor)
    return modelView()
  }

  /**
   * The built-in provider catalog the console renders its preset picker from.
   *
   * Read-only and public to administrators: it is the same fixed list the server
   * validates against, so the console never has to guess a default endpoint.
   */
  const readModelCatalog = actor => {
    assertAdministrator(actor)
    return catalog
  }

  /**
   * A route the built-in catalog does not ship must describe itself completely.
   *
   * This is a product rule, not a data-shape rule, which is why it lives here: only
   * this process knows which ids are built in. A catalog route may override just its
   * endpoint (a gateway in front of `openai`); a hand-declared one that leaves the
   * protocol or the endpoint out would fail at the first request with
   * `needs a baseURL; the installed catalog does not describe this route`.
   */
  const assertRoutesComplete = policy => {
    for (const [route, provider] of Object.entries(policy.providers)) {
      if (catalog.providers[route] !== undefined) continue
      if (provider.api === undefined) {
        throw controlError('invalid-input', `自定义提供商 ${route} 必须选择 API 类型（${PROVIDER_APIS.join(' / ')}）`)
      }
      if (provider.baseURL === undefined) {
        throw controlError('invalid-input', `自定义提供商 ${route} 必须填写 baseURL：内置目录里没有这个提供商`)
      }
    }
  }

  const writeModels = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    let normalized
    try {
      normalized = normalizeModelPolicy(body.value)
      assertRoutesComplete(normalized)
    } catch (error) {
      if (error instanceof ControlError) throw error
      throw controlError('invalid-input', String(error?.message ?? error))
    }
    let policy
    try {
      policy = writeModelPolicy(layout.modelsFile, normalized)
    } catch (error) {
      throw controlError('invalid-input', String(error?.message ?? error))
    }
    // Immediately, not at the next idle sweep: the member's page is already open, so
    // waiting would mean "I saved a model and nothing happened". Warm up the acting
    // administrator's own host right after its stale process drains so the restart
    // progress modal and outer shell reconnect without waiting for backoff timers.
    const actorHadHost = supervisor.status().some(host => host.member === actor.id && host.ready)
    const replaced = supervisor.invalidate()
    if (replaced > 0 && actorHadHost && typeof supervisor.warmup === 'function') {
      void supervisor.warmup(actor.id)
    }
    audit.record(actor.id, 'model.policy', { routes: Object.keys(policy.providers), defaultModel: policy.defaultModel })
    log('model-policy', { routes: Object.keys(policy.providers), replaced })
    return {
      status: 200,
      body: {
        ...modelView(),
        hostsReplaced: replaced,
        memberHostRestarting: replaced > 0 && actorHadHost,
      },
    }
  }

  const setModelCredential = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const route = body.value?.route
    const secret = body.value?.secret
    if (typeof route !== 'string' || !route) throw controlError('invalid-input', 'route is required')
    const policy = readModelPolicy(layout.modelsFile)
    const provider = policy.providers[route]
    if (provider === undefined) throw controlError('not-found', `no configured provider route named ${route}`)
    const ref = credentialRefOf(route, provider)
    try {
      setCredentialRef(layout.credentialsFile, ref, secret)
    } catch (error) {
      throw controlError('invalid-input', String(error?.message ?? error))
    }
    // The store reloads itself, so a rotation reaches the next request without a restart.
    audit.record(actor.id, 'model.credential.set', { route, ref })
    return { status: 200, body: modelView() }
  }

  const clearModelCredential = (actor, url) => {
    assertAdministrator(actor)
    const route = url.searchParams.get('route')
    if (!route) throw controlError('invalid-input', 'route is required')
    const policy = readModelPolicy(layout.modelsFile)
    const provider = policy.providers[route]
    if (provider === undefined) throw controlError('not-found', `no configured provider route named ${route}`)
    const ref = credentialRefOf(route, provider)
    const removed = unsetCredentialRef(layout.credentialsFile, ref)
    audit.record(actor.id, 'model.credential.clear', { route, ref, removed })
    return { status: 200, body: modelView() }
  }

  /** Organization-level offline OCR policy & live queue status (hot-reloaded, zero Host restart). */
  const ocrView = () => {
    if (ocrProxy && typeof ocrProxy.view === 'function') return ocrProxy.view()
    const policy = readOcrPolicy(layout.ocrFile)
    const configured = Boolean(policy.enabled && policy.endpoint)
    return {
      ...policy,
      configured,
      credentialSet: credentialRefConfigured(layout.credentialsFile, policy.credentialRef),
      fingerprint: configured ? ocrPolicyFingerprint(policy) : '',
      queue: { running: 0, queued: 0, byPriority: { 0: 0, 1: 0, 2: 0 }, maxConcurrency: policy.maxConcurrency, totalCompleted: 0, totalFailed: 0 },
    }
  }

  const readOcr = actor => {
    assertAdministrator(actor)
    return ocrView()
  }

  const writeOcr = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    let normalized
    try {
      const current = readOcrPolicy(layout.ocrFile)
      const merged = {
        ...current,
        ...body.value,
        options: { ...current.options, ...(body.value?.options && typeof body.value.options === 'object' ? body.value.options : {}) },
      }
      normalized = normalizeOcrPolicy(merged)
    } catch (error) {
      throw controlError('invalid-input', String(error?.message ?? error))
    }
    const saved = writeOcrPolicy(layout.ocrFile, normalized)
    if (ocrProxy && typeof ocrProxy.reload === 'function') ocrProxy.reload()
    audit.record(actor.id, 'ocr.policy', {
      enabled: saved.enabled,
      provider: saved.provider,
      configured: Boolean(saved.endpoint),
      maxConcurrency: saved.maxConcurrency,
    })
    log('ocr-policy', { enabled: saved.enabled, configured: Boolean(saved.endpoint), maxConcurrency: saved.maxConcurrency })
    return { status: 200, body: { ...ocrView(), hotReloaded: true } }
  }

  const setOcrCredential = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const secret = body.value?.secret
    const policy = readOcrPolicy(layout.ocrFile)
    try {
      setCredentialRef(layout.credentialsFile, policy.credentialRef, secret)
    } catch (error) {
      throw controlError('invalid-input', String(error?.message ?? error))
    }
    if (ocrProxy && typeof ocrProxy.reload === 'function') ocrProxy.reload()
    audit.record(actor.id, 'ocr.credential.set', { ref: policy.credentialRef })
    return { status: 200, body: ocrView() }
  }

  const clearOcrCredential = actor => {
    assertAdministrator(actor)
    const policy = readOcrPolicy(layout.ocrFile)
    const removed = unsetCredentialRef(layout.credentialsFile, policy.credentialRef)
    if (ocrProxy && typeof ocrProxy.reload === 'function') ocrProxy.reload()
    audit.record(actor.id, 'ocr.credential.clear', { ref: policy.credentialRef, removed })
    return { status: 200, body: ocrView() }
  }

  const testOcr = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    if (ocrProxy && typeof ocrProxy.testConnection === 'function') {
      const result = await ocrProxy.testConnection(body.value)
      return { status: 200, body: result }
    }
    const current = readOcrPolicy(layout.ocrFile)
    let candidate
    try {
      candidate = normalizeOcrPolicy({ ...current, ...(body.value ?? {}) })
    } catch (error) {
      throw controlError('invalid-input', String(error?.message ?? error))
    }
    if (!candidate.endpoint) return { status: 200, body: { ok: false, latencyMs: 0, error: '尚未填写 OCR 服务地址' } }
    const token = typeof body.value?.secret === 'string' && body.value.secret.trim()
      ? body.value.secret.trim()
      : readCredentials(layout.credentialsFile).refs?.[candidate.credentialRef]
    const client = createPaddleOcrClient({ ...candidate, ...(token ? { token } : {}) })
    return { status: 200, body: await client.healthCheck() }
  }

  const readOcrQueue = actor => {
    assertAdministrator(actor)
    return { queue: ocrProxy?.queueSnapshot ? ocrProxy.queueSnapshot() : ocrView().queue }
  }

  /**
   * What this organization runs, which optional bundles/feature packs are enabled,
   * and which are explicitly overridden by an administrator (B8-002 / B8-003).
   */
  const readCapabilities = actor => {
    assertAdministrator(actor)
    return capabilityReport(layout)
  }

  const writeCapabilities = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const payload = body.value && typeof body.value === 'object' && !Array.isArray(body.value) ? body.value : {}
    const current = rosterNow()
    const next = { ...current }
    const packIds = Object.keys(OPTIONAL_FEATURE_PACKS)

    if (payload.resetDefaults === true) {
      delete next.disabledBundles
      delete next.bundleOverrides
      delete next.featureOverrides
    } else {
      // Tri-state explicit overrides (`bundleOverrides` / `featureOverrides`).
      const hasNewOverrides = payload.bundleOverrides !== undefined || payload.featureOverrides !== undefined
      if (hasNewOverrides) {
        if (payload.bundleOverrides !== undefined) {
          if (payload.bundleOverrides === null || typeof payload.bundleOverrides !== 'object' || Array.isArray(payload.bundleOverrides)) {
            throw controlError('invalid-input', 'bundleOverrides must be an object')
          }
          const merged = { ...effectiveBundleOverrides(current) }
          // Drop legacy entries that are no longer switchable when rewriting overrides.
          for (const key of Object.keys(merged)) {
            if (!SWITCHABLE_BUNDLES.includes(key)) delete merged[key]
          }
          for (const [name, state] of Object.entries(payload.bundleOverrides)) {
            if (!SWITCHABLE_BUNDLES.includes(name)) {
              throw controlError('invalid-input', `not a switchable package: ${name}`)
            }
            if (state === null || state === 'default') delete merged[name]
            else if (state === 'enabled' || state === 'disabled') merged[name] = state
            else throw controlError('invalid-input', `invalid override state for ${name}: ${String(state)}`)
          }
          delete next.disabledBundles
          if (Object.keys(merged).length === 0) delete next.bundleOverrides
          else next.bundleOverrides = merged
        }
        if (payload.featureOverrides !== undefined) {
          if (payload.featureOverrides === null || typeof payload.featureOverrides !== 'object' || Array.isArray(payload.featureOverrides)) {
            throw controlError('invalid-input', 'featureOverrides must be an object')
          }
          const merged = { ...(current.featureOverrides ?? {}) }
          for (const [id, state] of Object.entries(payload.featureOverrides)) {
            if (!packIds.includes(id)) {
              throw controlError('invalid-input', `not a switchable feature pack: ${id}`)
            }
            if (state === null || state === 'default') delete merged[id]
            else if (state === 'enabled' || state === 'disabled') merged[id] = state
            else throw controlError('invalid-input', `invalid override state for ${id}: ${String(state)}`)
          }
          if (Object.keys(merged).length === 0) delete next.featureOverrides
          else next.featureOverrides = merged
        }
      } else {
        // Legacy API compatibility: `{ disabledBundles: string[] }` treats the omitted
        // switchable bundles as explicitly enabled and listed ones as explicitly disabled.
        const requested = payload.disabledBundles
        if (requested !== undefined && (!Array.isArray(requested) || requested.some(name => typeof name !== 'string' || !name))) {
          throw controlError('invalid-input', 'disabledBundles must be a list of package names')
        }
        const unknown = (requested ?? []).filter(name => !SWITCHABLE_BUNDLES.includes(name))
        if (unknown.length > 0) throw controlError('invalid-input', `not a switchable package: ${unknown.join(', ')}`)
        const disabled = [...new Set(requested ?? [])]
        const disabledSet = new Set(disabled)
        const overrides = {}
        for (const name of SWITCHABLE_BUNDLES) {
          overrides[name] = disabledSet.has(name) ? 'disabled' : 'enabled'
        }
        if (disabled.length === 0) delete next.disabledBundles
        else next.disabledBundles = disabled
        next.bundleOverrides = overrides
      }
    }

    writeRoster(layout, next)
    const actorHadHost = supervisor.status().some(host => host.member === actor.id && host.ready)
    const replaced = supervisor.invalidate()
    if (replaced > 0 && actorHadHost && typeof supervisor.warmup === 'function') {
      void supervisor.warmup(actor.id)
    }
    audit.record(actor.id, 'capabilities.switch', {
      ...(payload.resetDefaults === true ? { resetDefaults: true } : {}),
      bundleOverrides: next.bundleOverrides ?? {},
      featureOverrides: next.featureOverrides ?? {},
    })
    log('capabilities', {
      bundleOverrides: next.bundleOverrides ?? {},
      featureOverrides: next.featureOverrides ?? {},
      replaced,
    })
    return {
      status: 200,
      body: {
        ...capabilityReport(layout),
        hostsReplaced: replaced,
        memberHostRestarting: replaced > 0 && actorHadHost,
      },
    }
  }

  const listAudit = (actor, url) => {    assertAdministrator(actor)
    return { entries: audit.read(Number(url.searchParams.get('limit') ?? 50)) }
  }

  /**
   * The organization's plugin composition: what boots, what each member's Host
   * actually mounted, the snapshots and the circuit breaker.
   *
   * Read-only on purpose. Installing, removing and configuring a plugin happens in
   * DSH's own plugin page and plugin market, for every member — this console only
   * looks, and offers the three things that keep a shared composition recoverable:
   * a snapshot, a rollback and a rotation.
   */
  const readPlugins = actor => {
    assertAdministrator(actor)
    return pluginReport(layout, readRoster(layout).members)
  }

  const takeSnapshot = actor => {
    assertAdministrator(actor)
    const snapshot = writeSnapshot(layout, { reason: 'manual', actor: actor.id })
    audit.record(actor.id, 'plugins.snapshot', { snapshot: snapshot.id })
    log('plugins-snapshot', { snapshot: snapshot.id })
    return { status: 201, body: { ...pluginReport(layout, readRoster(layout).members), snapshot } }
  }

  /**
   * Put a snapshot's composition back and retire every member Host.
   *
   * `{ id }` chooses one; without it the newest snapshot *other than the current
   * composition* is used, which is what "undo that install" means for a composition
   * nobody attributed to a member.
   */
  const rollbackPlugins = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const requested = body.value?.id
    const current = profileDigestOf(layout)
    const target = typeof requested === 'string' && requested !== ''
      ? { id: requested }
      : listSnapshots(layout).find(entry => entry.digest !== current)
    if (target === undefined) throw controlError('no-snapshot', 'there is no other snapshot to roll back to')
    const restored = restoreSnapshot(layout, target.id)
    const replaced = supervisor.invalidate()
    audit.record(actor.id, 'plugins.rollback', { snapshot: restored.id, replaced })
    log('plugins-rollback', { snapshot: restored.id, replaced })
    return { status: 200, body: { ...pluginReport(layout, readRoster(layout).members), restored, hostsReplaced: replaced } }
  }

  /** Retire every running member Host now, so they come back on the current composition. */
  const rotateHosts = actor => {
    assertAdministrator(actor)
    const replaced = supervisor.invalidate()
    audit.record(actor.id, 'plugins.rotate', { replaced })
    log('plugins-rotate', { replaced })
    return { ...pluginReport(layout, readRoster(layout).members), hostsReplaced: replaced }
  }

  /** Forget the composition that failed to boot, allowing one recovery attempt again. */
  const clearPluginBreaker = actor => {
    assertAdministrator(actor)
    const cleared = readBreaker(layout)
    clearBreaker(layout)
    audit.record(actor.id, 'plugins.breaker-clear', { cleared: cleared?.digest })
    log('plugins-breaker-clear', { digest: cleared?.digest })
    return { cleared: cleared ?? null, ...pluginReport(layout, readRoster(layout).members) }
  }

  /**
   * Answer one `/admin/*` request.
   *
   * @returns true when the route was this API's and the response was written.
   */
  const handle = async (request, response, url, actor) => {
    const method = request.method ?? 'GET'
    try {
      const pathname = url.pathname
      let result
      if (pathname === '/admin/self' && method === 'GET') result = { body: self(actor) }
      else if (pathname === '/admin/members' && method === 'GET') result = { body: listMembers(actor) }
      else if (pathname === '/admin/members' && method === 'POST') result = await addMember(actor, request)
      else if (pathname === '/admin/ownership' && method === 'POST') result = await transfer(actor, request)
      else if (pathname === '/admin/models' && method === 'GET') result = { body: readModels(actor) }
      else if (pathname === '/admin/models' && method === 'PUT') result = await writeModels(actor, request)
      else if (pathname === '/admin/model-catalog' && method === 'GET') result = { body: readModelCatalog(actor) }
      else if (pathname === '/admin/models/credential' && method === 'PUT') result = await setModelCredential(actor, request)
      else if (pathname === '/admin/models/credential' && method === 'DELETE') result = clearModelCredential(actor, url)
      else if (pathname === '/admin/ocr' && method === 'GET') result = { body: readOcr(actor) }
      else if (pathname === '/admin/ocr' && method === 'PUT') result = await writeOcr(actor, request)
      else if (pathname === '/admin/ocr/credential' && method === 'PUT') result = await setOcrCredential(actor, request)
      else if (pathname === '/admin/ocr/credential' && method === 'DELETE') result = clearOcrCredential(actor)
      else if (pathname === '/admin/ocr/test' && method === 'POST') result = await testOcr(actor, request)
      else if (pathname === '/admin/ocr/queue' && method === 'GET') result = { body: readOcrQueue(actor) }
      else if (pathname === '/admin/audit' && method === 'GET') result = { body: listAudit(actor, url) }
      else if (pathname === '/admin/capabilities' && method === 'GET') result = { body: readCapabilities(actor) }
      else if (pathname === '/admin/capabilities' && method === 'PUT') result = await writeCapabilities(actor, request)
      else if (pathname === '/admin/plugins' && method === 'GET') result = { body: readPlugins(actor) }
      else if (pathname === '/admin/plugins/snapshot' && method === 'POST') result = await takeSnapshot(actor)
      else if (pathname === '/admin/plugins/rollback' && method === 'POST') result = await rollbackPlugins(actor, request)
      else if (pathname === '/admin/plugins/rotate' && method === 'POST') result = { body: rotateHosts(actor) }
      else if (pathname === '/admin/plugins/breaker' && method === 'DELETE') result = { body: clearPluginBreaker(actor) }
      else {
        const otp = MEMBER_OTP_PATH.exec(pathname)
        if (otp !== null && method === 'POST') {
          result = reissueOneTimePassword(actor, decode(otp[1]))
        } else {
          const member = MEMBER_PATH.exec(pathname)
          if (member === null) return false
          const memberId = decode(member[1])
          if (method === 'GET') result = { body: readMember(actor, memberId) }
          else if (method === 'PATCH') result = await patchMember(actor, request, memberId)
          else if (method === 'DELETE') result = deleteMember(actor, url, memberId)
          else throw new ControlError('method-not-allowed', `${method} is not allowed on ${pathname}`)
        }
      }
      json(response, result.status ?? 200, result.body)
      return true
    } catch (error) {
      const answer = answerOf(error)
      if (answer.status >= 500) log('admin-failed', { error: String(error?.message ?? error) })
      json(response, answer.status, answer.body)
      return true
    }
  }

  return { handle }
}
