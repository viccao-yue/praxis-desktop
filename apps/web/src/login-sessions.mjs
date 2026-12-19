/**
 * Login sessions: the cookie a browser carries between requests, and the member it
 * resolves to.
 *
 * The token is opaque and random, and it names a member id — never a role. Roles,
 * names and states are read from the roster on every request, so a promotion, a
 * re-issue or a suspension applies to the browser that is already open. Sessions
 * live in this process only: a front-door restart signs everyone out, which is the
 * honest default for a process that may be recycled.
 *
 * A suspended member keeps their sessions by design: the door answers `403
 * suspended` instead of pretending the cookie is unknown, so the person is told
 * what happened. Everything they could reach is stopped either way.
 *
 * A *pending* member (one-time password used, no password set yet) also keeps a
 * session. That is the point of the design: they are signed in, and the door
 * confines them to the password page. Whether an account is pending is read from
 * the roster, not remembered here — one source of truth, and it survives the
 * front door restarting.
 */
import { randomBytes } from 'node:crypto'
import { authenticate, findMember, isPending } from './roster.mjs'

export const MEMBER_COOKIE = 'workdsh_member'

const TOKEN_BYTES = 32
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000

/**
 * @param options - `{ rosterOf, ttlMs, now }`.
 *   `rosterOf()` returns the current roster; `now` is injectable for tests.
 */
export function createMemberLoginSessions(options) {
  const rosterOf = options.rosterOf
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  const now = options.now ?? Date.now
  /** token -> { memberId, expiresAt } */
  const tokens = new Map()

  const sweep = () => {
    const at = now()
    for (const [token, entry] of tokens) if (entry.expiresAt <= at) tokens.delete(token)
  }

  /**
   * Verify credentials and open a session.
   *
   * `pendingActivation` says the credential was a one-time password: the session
   * is real, and the door will let it do exactly one thing until a password is set.
   *
   * @returns `{ token, member, expiresAt, pendingActivation }`, or `{ error }` when refused.
   */
  const login = (identifier, secret) => {
    sweep()
    const result = authenticate(rosterOf(), identifier, secret, now)
    if (result.outcome === 'ambiguous') return { error: 'ambiguous-name' }
    if (result.outcome === 'suspended') return { error: 'suspended', member: result.member }
    if (result.outcome === 'expired') return { error: 'otp-expired' }
    if (result.outcome !== 'ok' && result.outcome !== 'pending') return { error: 'invalid-credentials' }
    const token = randomBytes(TOKEN_BYTES).toString('base64url')
    const expiresAt = now() + ttlMs
    tokens.set(token, { memberId: result.member.id, expiresAt })
    return { token, member: result.member, expiresAt, pendingActivation: result.outcome === 'pending' }
  }

  /** The member a live token belongs to, or undefined when absent or expired. */
  const resolve = token => {
    if (typeof token !== 'string' || !token) return undefined
    const entry = tokens.get(token)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= now()) {
      tokens.delete(token)
      return undefined
    }
    return findMember(rosterOf(), entry.memberId)
  }

  /** Whether one live token belongs to an account that still has to set a password. */
  const isProvisional = token => {
    const member = resolve(token)
    return member !== undefined && isPending(member)
  }

  /** Close one session. Unknown tokens are ignored. */
  const logout = token => {
    if (typeof token === 'string') tokens.delete(token)
  }

  /**
   * Close every session of one member: password change, re-issue, suspension, deletion.
   *
   * `exceptToken` keeps the caller's own session alive — the person who just set a
   * password should not be signed out by their own success.
   */
  const revokeMember = (memberId, exceptToken) => {
    const id = typeof memberId === 'string' ? memberId.trim().toLowerCase() : ''
    for (const [token, entry] of tokens) {
      if (entry.memberId === id && token !== exceptToken) tokens.delete(token)
    }
  }

  /** Close every session in the instance. */
  const revokeAll = () => tokens.clear()

  return { login, resolve, isProvisional, logout, revokeMember, revokeAll, sweep, get size() { return tokens.size } }
}
