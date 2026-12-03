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
  credentialRefConfigured,
  credentialRefOf,
  readModelPolicy,
  setCredentialRef,
  unsetCredentialRef,
  writeModelPolicy,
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
  createMember,
  ownerOf,
  publicMember,
  readRoster,
  removeMember,
  requireMember,
  setSecret,
  transferOwnership,
  updateMember,
  writeRoster,
} from './roster.mjs'
import { rmSync } from 'node:fs'
import { capabilityReport, SWITCHABLE_BUNDLES } from './instance.mjs'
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
const MEMBER_PASSWORD_PATH = /^\/admin\/members\/([^/]+)\/password$/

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
  const { layout, sessions, supervisor, audit } = options
  const log = options.log ?? (() => {})
  /** Re-read on every request: the document is the authority, not a cache. */
  const rosterNow = () => readRoster(layout)

  const modelView = () => {
    const policy = readModelPolicy(layout.modelsFile)
    return {
      providers: Object.entries(policy.providers).map(([route, provider]) => {
        const credentialRef = credentialRefOf(route, provider)
        return {
          route,
          displayName: provider.displayName ?? route,
          api: provider.api ?? null,
          baseURL: provider.baseURL ?? null,
          models: provider.models ?? null,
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

  const addMember = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const roster = rosterNow()
    const { roster: next, member } = createMember(roster, body.value)
    writeRoster(layout, next)
    audit.record(actor.id, 'member.create', { target: member.id, role: member.role })
    return { status: 201, body: { member: publicMember(member) } }
  }

  const patchMember = async (actor, request, memberId) => {
    const target = requireMember(rosterNow(), memberId)
    assertCanManageMember(actor, target)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const roster = rosterNow()
    const { roster: next, member } = updateMember(roster, memberId, body.value)
    writeRoster(layout, next)
    if (member.state === 'suspended') {
      // A suspended member loses the process, not the home.
      supervisor.stop(member.id)
    } else if (member.role !== target.role) {
      // The role decides which surfaces exist in that process, so a promotion and a
      // demotion are both composition changes.
      supervisor.invalidate()
    }
    audit.record(actor.id, 'member.update', { target: member.id, role: member.role, state: member.state })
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

  const resetPassword = async (actor, request, memberId) => {
    const target = requireMember(rosterNow(), memberId)
    assertCanManageMember(actor, target)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    writeRoster(layout, setSecret(rosterNow(), memberId, body.value?.secret))
    sessions.revokeMember(memberId)
    audit.record(actor.id, 'member.password', { target: memberId })
    return { status: 200, body: { member: publicMember(requireMember(rosterNow(), memberId)), sessionsEnded: true } }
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

  const writeModels = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    let policy
    try {
      policy = writeModelPolicy(layout.modelsFile, body.value)
    } catch (error) {
      throw controlError('invalid-input', String(error?.message ?? error))
    }
    const replaced = supervisor.invalidate()
    audit.record(actor.id, 'model.policy', { routes: Object.keys(policy.providers), defaultModel: policy.defaultModel })
    log('model-policy', { routes: Object.keys(policy.providers), replaced })
    return { status: 200, body: { ...modelView(), hostsReplaced: replaced } }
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

  /**
   * What this organization runs, and which catalog packages it switched off.
   *
   * The valve is not a permission: it removes a resource-hungry community plugin
   * from every member's composition so a small machine can carry the product. It is
   * deliberately limited to the catalog — the official bundles and the kaiwu
   * features are the product, and a deployment that wants less builds less.
   */
  const readCapabilities = actor => {
    assertAdministrator(actor)
    return capabilityReport(layout)
  }

  const writeCapabilities = async (actor, request) => {
    assertAdministrator(actor)
    const body = await readJson(request)
    if (!body.ok) throw controlError('invalid-input', body.error)
    const requested = body.value?.disabledBundles
    if (requested !== undefined && (!Array.isArray(requested) || requested.some(name => typeof name !== 'string' || !name))) {
      throw controlError('invalid-input', 'disabledBundles must be a list of package names')
    }
    const unknown = (requested ?? []).filter(name => !SWITCHABLE_BUNDLES.includes(name))
    if (unknown.length > 0) throw controlError('invalid-input', `not a switchable package: ${unknown.join(', ')}`)
    const next = { ...rosterNow() }
    const disabled = [...new Set(requested ?? [])]
    if (disabled.length === 0) delete next.disabledBundles
    else next.disabledBundles = disabled
    writeRoster(layout, next)
    const replaced = supervisor.invalidate()
    audit.record(actor.id, 'capabilities.switch', { disabled })
    log('capabilities', { disabled, replaced })
    return { status: 200, body: { ...capabilityReport(layout), hostsReplaced: replaced } }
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
      else if (pathname === '/admin/models/credential' && method === 'PUT') result = await setModelCredential(actor, request)
      else if (pathname === '/admin/models/credential' && method === 'DELETE') result = clearModelCredential(actor, url)
      else if (pathname === '/admin/audit' && method === 'GET') result = { body: listAudit(actor, url) }
      else if (pathname === '/admin/capabilities' && method === 'GET') result = { body: readCapabilities(actor) }
      else if (pathname === '/admin/capabilities' && method === 'PUT') result = await writeCapabilities(actor, request)
      else if (pathname === '/admin/plugins' && method === 'GET') result = { body: readPlugins(actor) }
      else if (pathname === '/admin/plugins/snapshot' && method === 'POST') result = await takeSnapshot(actor)
      else if (pathname === '/admin/plugins/rollback' && method === 'POST') result = await rollbackPlugins(actor, request)
      else if (pathname === '/admin/plugins/rotate' && method === 'POST') result = { body: rotateHosts(actor) }
      else if (pathname === '/admin/plugins/breaker' && method === 'DELETE') result = { body: clearPluginBreaker(actor) }
      else {
        const password = MEMBER_PASSWORD_PATH.exec(pathname)
        if (password !== null && method === 'POST') {
          result = await resetPassword(actor, request, decode(password[1]))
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
