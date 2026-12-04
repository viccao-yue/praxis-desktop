/**
 * Who may do what.
 *
 * Two separate questions live here, and they are deliberately not the same
 * mechanism:
 *
 *   1. **Administration** — roster and model changes. Answered from the roster's
 *      roles, in this process, before anything is read or written.
 *   2. **Platform surface** — which RPC endpoints a member's own Host may be
 *      asked for. Answered by namespace, again in this process, before the
 *      request is forwarded.
 *
 * The second one exists because of an uncomfortable fact about this design: a
 * member owns their own Host process, so *inside* that process they are the owner
 * by definition. No DSH-side policy can stop a member from editing "their" model
 * settings, because those settings are that process's. So the only place a member
 * can be told "no" is here, and the answer has to be structural — the request
 * never reaches the Host at all.
 *
 * The line is drawn at *ownership*, not at read-versus-write: a member's own
 * preferences, sessions, workspaces and terminal are theirs and stay writable, and
 * so is everything the organization shares through its one profile — plugins, MCP
 * servers, plugin configuration. What the organization owns and a member may never
 * rewrite is the provider configuration, the default model and the one credential
 * store.
 *
 * Plugins used to be on the closed side. They are not any more: one shared profile
 * means one composition, and the answer to "who may install a plugin" is "everybody,
 * through DSH's own surfaces" (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`). What a member
 * still cannot do is author their own identity, their own model policy or a
 * re-enabled organization panel into that profile — the door layer outranks it.
 */
import { ControlError, controlError } from './errors.mjs'
import { ROLE_RANK } from './roster.mjs'

/**
 * RPC endpoints no Web user may reach, whatever their role.
 *
 * Plugins are deliberately **not** here any more: the organization runs one shared
 * profile, so installing, removing and configuring a plugin is a member's own work
 * in DSH's own surfaces — the plugin page, the plugin market, the settings forms.
 * See `docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`.
 *
 * `credentials/describe` is deliberately *not* here: it answers "is a key
 * configured for this route", which the official interface asks while rendering,
 * and which cannot change anything. What is closed is writing the store — the one
 * action that edits every member's key resolution at once.
 */
export const ORGANIZATION_ENDPOINTS = Object.freeze([
  /^credentials\/(?!describe$)/,
  /^llm\/listConfigurableProviders$/,
])

/** RPC namespaces closed to a plain member on top of the ones above. */
export const MEMBER_ONLY_DENIED_NAMESPACES = Object.freeze(['dynamicCordisRunner', 'account'])

/**
 * Endpoints no Web user may reach, because the surface they open does not exist
 * in this shell.
 *
 * A Web member's browser cannot see their own disk: the Host that owns files
 * runs on a server. So a Workspace here is always a directory on that server,
 * and "add a workspace" can only mean "register another directory on the
 * machine we all share". One Workspace per member — the default one the Host
 * creates — keeps that question from being asked at all. Creating more is
 * refused here, not in the UI: the sidebar hides the button, but a hidden button
 * is not a denial.
 */
export const SINGLE_WORKSPACE_ENDPOINTS = Object.freeze(['workspace/create'])


/**
 * Settings namespaces the organization owns.
 *
 * A member keeps their own preferences — theme, locale, shortcuts, session and
 * workspace behaviour are theirs, in their own home. What nobody writes through
 * DSH is the provider configuration and the default model, because one Host
 * process carries one provider set and that set is the organization's.
 */
export const ORGANIZATION_SETTINGS_NAMESPACES = Object.freeze([/^llm/, /^agent-default-model$/, /^credentials$/])

/** Settings methods that write rather than read. */
export const SETTINGS_WRITE_METHODS = Object.freeze(['mutate', 'replace', 'update'])

/** Whether one `namespace/method` is closed to every role. */
export const isOrganizationEndpoint = endpoint =>
  ORGANIZATION_ENDPOINTS.some(pattern => pattern.test(endpoint))

/** Whether a settings namespace belongs to the organization. */
export const isOrganizationSettingsNamespace = ns =>
  typeof ns === 'string' && ORGANIZATION_SETTINGS_NAMESPACES.some(pattern => pattern.test(ns))

/**
 * The RPC endpoint a request addresses, or undefined for a non-RPC path.
 *
 * The browser transport posts each unary call to `/api/<namespace>/<method>`, so
 * the endpoint is visible on the request line and needs no body inspection.
 */
export function rpcEndpointOf(pathname) {
  const match = /^\/api\/([^/]*)\/([^/]*)$/.exec(pathname ?? '')
  if (match === null || !match[1] || !match[2]) return undefined
  return `${match[1]}/${match[2]}`
}

/** The RPC namespace of a request, or undefined. */
export const rpcNamespaceOf = pathname => rpcEndpointOf(pathname)?.split('/')[0]

/**
 * Why this role may not make this call, or undefined when it may.
 *
 * `args` is the RPC argument object when the door has read it, and undefined when
 * it has not. A settings write with no inspectable namespace is denied: failing
 * closed on the one surface that carries the organization's model configuration
 * costs nobody anything they are entitled to.
 *
 * @param role - `owner`, `admin` or `member`.
 * @param endpoint - `namespace/method`.
 * @param args - the parsed RPC arguments, when available.
 */
export function denialOf(role, endpoint, args) {
  const [namespace, method] = endpoint.split('/')
  if (isOrganizationEndpoint(endpoint)) return 'organization-owned-namespace'
  if (SINGLE_WORKSPACE_ENDPOINTS.includes(endpoint)) return 'single-workspace'
  if (role === 'member' && MEMBER_ONLY_DENIED_NAMESPACES.includes(namespace)) return 'organization-owned-namespace'
  if (namespace === 'settings' && SETTINGS_WRITE_METHODS.includes(method)) {
    const ns = args?.ns
    if (typeof ns !== 'string' || ns.length === 0) return 'unreadable-settings-write'
    return isOrganizationSettingsNamespace(ns) ? 'organization-owned-settings' : undefined
  }
  return undefined
}

/** Refuse unless the caller is an administrator of some kind. */
export function assertAdministrator(actor) {
  if (actor === undefined) throw new ControlError('not-signed-in', 'sign in first')
  if (actor.role === 'member') throw controlError('role-forbidden', 'this action is for administrators')
  return actor
}

/** Refuse unless the caller is the owner. */
export function assertOwner(actor) {
  assertAdministrator(actor)
  if (actor.role !== 'owner') throw controlError('role-forbidden', 'only the owner may do this')
  return actor
}

/**
 * Refuse unless `actor` may change `target`'s account.
 *
 * Three rules, in the order a caller will hit them: nobody acts on themselves,
 * administrators outrank only their juniors, and the owner is nobody's target
 * except through an explicit ownership transfer.
 */
export function assertCanManageMember(actor, target) {
  assertAdministrator(actor)
  if (actor.id === target.id) throw controlError('self-action-forbidden', 'an account cannot manage itself')
  if (target.role === 'owner') throw controlError('peer-action-forbidden', 'the owner is not a member-management target')
  if (ROLE_RANK[actor.role] <= ROLE_RANK[target.role]) {
    throw controlError('peer-action-forbidden', `an ${actor.role} cannot manage another ${target.role}`)
  }
  return actor
}

/**
 * Refuse unless `actor` may read one member's detail.
 *
 * Everyone may read their own record; an administrator reads the rows they can
 * act on; the owner reads every row. Allowing the owner their own record is the
 * one place this is looser than the role table ("owner: all except self") — the
 * roster listing already carries that row, so refusing it would be theatre.
 */
export function assertCanReadMember(actor, target) {
  if (actor === undefined) throw new ControlError('not-signed-in', 'sign in first')
  if (actor.id === target.id) return actor
  if (actor.role === 'owner') return actor
  if (actor.role === 'admin' && target.role === 'member') return actor
  throw controlError('role-forbidden', `a ${actor.role} cannot read another member's record`)
}
