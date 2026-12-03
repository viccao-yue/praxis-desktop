/**
 * Login sessions: the cookie a browser carries between requests, and the member it
 * resolves to.
 *
 * The token is opaque and random, and it names a member id — never a role. Roles,
 * names and states are read from the roster on every request, so a promotion, a
 * rename or a suspension applies to the browser that is already open. Sessions
 * live in this process only: a front-door restart signs everyone out, which is the
 * honest default for a process that may be recycled.
 *
 * A suspended member keeps their sessions by design: the door answers `403
 * suspended` instead of pretending the cookie is unknown, so the person is told
 * what happened. Everything they could reach is stopped either way.
 */
import { randomBytes } from 'node:crypto'
import { authenticate, findMember } from './roster.mjs'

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
   * @returns `{ token, member, expiresAt }`, or `{ error }` when refused.
   */
  const login = (memberId, secret) => {
    sweep()
    const result = authenticate(rosterOf(), memberId, secret)
    if (result.outcome === 'suspended') return { error: 'suspended', member: result.member }
    if (result.outcome !== 'ok') return { error: 'invalid-credentials' }
    const token = randomBytes(TOKEN_BYTES).toString('base64url')
    const expiresAt = now() + ttlMs
    tokens.set(token, { memberId: result.member.id, expiresAt })
    return { token, member: result.member, expiresAt }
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

  /** Close one session. Unknown tokens are ignored. */
  const logout = token => {
    if (typeof token === 'string') tokens.delete(token)
  }

  /** Close every session of one member: password reset, suspension, deletion. */
  const revokeMember = memberId => {
    for (const [token, entry] of tokens) if (entry.memberId === memberId) tokens.delete(token)
  }

  /** Close every session in the instance. */
  const revokeAll = () => tokens.clear()

  return { login, resolve, logout, revokeMember, revokeAll, sweep, get size() { return tokens.size } }
}
