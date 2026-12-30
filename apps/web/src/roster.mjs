/**
 * The organization roster: who exists, what they may do, and whether they may
 * sign in at all.
 *
 * This file is the single authority on identity for one instance. It is a
 * document on disk (`<instance>/instance.json`) rather than process state, so
 * restarting the front door logs nobody out of their *account* and a role change
 * applies to the next request instead of the next login.
 *
 * Two decisions shape everything here:
 *
 *   * Every account has **one** immutable filesystem/audit/cookie identifier `id`
 *     (ASCII, lower-cased on the way in, so `Alice` is not a second account next
 *     to `alice` on case-insensitive filesystems) plus an optional human-readable
 *     `name` (display name / username, Unicode-safe, editable in `/admin` without
 *     touching directories). When `name` is unique in the organization, users may
 *     also sign in with it directly; duplicate names require signing in by `id`.
 *   * An account is entered with **exactly one credential at a time**: a one-time
 *     password while it is pending (issued by the console, never typed by an
 *     administrator) or a password after the person has set one. The two never
 *     coexist, and setting the password destroys the one-time one.
 *
 * Every mutation here is a pure function on the document; the caller persists the
 * result. That keeps the invariants in one place and makes the whole model
 * testable without a server.
 */
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { writeFileAtomic } from 'workdsh-instance'
import { ControlError, controlError } from './errors.mjs'

/** Document version of `instance.json`. */
export const ROSTER_VERSION = 2

/** Roles, least to most privileged. */
export const ROLES = Object.freeze(['member', 'admin', 'owner'])

/** Account states. */
export const STATES = Object.freeze(['active', 'suspended'])

/** Numeric rank, so hierarchy comparisons read as comparisons. */
export const ROLE_RANK = Object.freeze({ member: 1, admin: 2, owner: 3 })

/** Roles an administrator may hand out. Ownership moves only by transfer. */
export const GRANTABLE_ROLES = Object.freeze(['admin', 'member'])

/** Shortest password the instance accepts. */
export const MIN_SECRET_LENGTH = 8

/** How long an issued one-time password stays usable before it must be re-issued. */
export const OTP_TTL_MS = 72 * 60 * 60 * 1000

/**
 * The only shape an immutable account id may take.
 *
 * No separators (it is a path segment), no uppercase (see `assertMemberId`), and
 * no non-ASCII: human-readable labels (including Chinese names) live in `name`.
 */
const MEMBER_ID = /^[a-z0-9][a-z0-9._-]*$/
const MAX_MEMBER_NAME_LENGTH = 64
const KEY_BYTES = 32
const SALT_BYTES = 16
const DEFAULT_IDLE_MINUTES = 15

/**
 * Characters a one-time password is drawn from: no `0 o 1 i l`, because these
 * strings get read out loud and typed by hand.
 */
const OTP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const OTP_GROUPS = 4
const OTP_GROUP_SIZE = 4

/**
 * Normalize and validate an account name.
 *
 * Lower-casing is not cosmetic: the name is a directory under `members/`, and a
 * case-insensitive filesystem would give `Alice` and `alice` one home directory —
 * two members sharing one `DSH_HOME`. Normalizing on the way in makes that
 * impossible by construction.
 */
export function assertMemberId(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!MEMBER_ID.test(id)) {
    throw controlError(
      'invalid-input',
      `invalid member id ${JSON.stringify(value)}: use a-z, 0-9 and . _ - only (pinyin, e.g. xiaochen)`,
    )
  }
  return id
}

/**
 * Normalize an optional human-readable username/display name.
 * Strips control characters, collapses whitespace runs, and caps length; empty becomes `undefined`.
 */
export function normalizeMemberName(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw controlError('invalid-input', 'member name must be a string')
  }
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned.length === 0) return undefined
  if (cleaned.length > MAX_MEMBER_NAME_LENGTH) {
    throw controlError('invalid-input', `member name must be at most ${String(MAX_MEMBER_NAME_LENGTH)} characters`)
  }
  return cleaned
}

/* ------------------------------------------------------------------- hashing */

/**
 * Legacy `praxis_web` (`workdsh-provider-identity-account`) `scrypt` parameters:
 * the stored 64-char hex salt was passed verbatim as a UTF-8 string to
 * `crypto.scryptSync` with 64-byte output (`scrypt-legacy$N32768-r8-p1$<salt>$<hashHex>`).
 */
const LEGACY_SCRYPT_PARAMS = Object.freeze({
  'N32768-r8-p1': Object.freeze({ N: 32_768, r: 8, p: 1, keylen: 64 }),
})

const verifyLegacyScrypt = (secret, stored) => {
  const parts = stored.split('$')
  if (parts.length !== 4) return false
  const [, paramTag, saltString, keyHex] = parts
  const params = Object.hasOwn(LEGACY_SCRYPT_PARAMS, paramTag) ? LEGACY_SCRYPT_PARAMS[paramTag] : undefined
  if (params === undefined || !saltString || !/^[0-9a-f]+$/iu.test(keyHex)) return false
  const expected = Buffer.from(keyHex, 'hex')
  if (expected.length !== params.keylen) return false
  const maxmem = Math.max(2 * 128 * 32_768 * 8, 128 * params.N * params.r)
  let actual
  try {
    actual = scryptSync(secret, saltString, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem })
  } catch {
    return false
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** Encode a secret as `scrypt$<salt hex>$<derived key hex>`. */
export function hashSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) throw controlError('invalid-input', 'a password is required')
  const salt = randomBytes(SALT_BYTES)
  const key = scryptSync(secret, salt, KEY_BYTES)
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`
}

/** Constant-time check of a secret against a stored `hashSecret` or `scrypt-legacy` value. */
export function verifySecret(secret, stored) {
  if (typeof secret !== 'string' || typeof stored !== 'string') return false
  if (stored.startsWith('scrypt-legacy$')) return verifyLegacyScrypt(secret, stored)
  const [scheme, saltHex, keyHex] = stored.split('$')
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false
  const expected = Buffer.from(keyHex, 'hex')
  if (expected.length !== KEY_BYTES) return false
  let actual
  try {
    actual = scryptSync(secret, Buffer.from(saltHex, 'hex'), KEY_BYTES)
  } catch {
    return false
  }
  return timingSafeEqual(actual, expected)
}

const assertSecret = secret => {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw controlError('invalid-input', `a password needs at least ${String(MIN_SECRET_LENGTH)} characters`)
  }
  return secret
}

/* ----------------------------------------------------------- one-time passwords */

/** A fresh one-time password, grouped so it can be read out loud: `k7qp-3m2x-9rtd-w4hn`. */
export function generateOtp() {
  const groups = []
  for (let group = 0; group < OTP_GROUPS; group += 1) {
    let part = ''
    for (let index = 0; index < OTP_GROUP_SIZE; index += 1) part += OTP_ALPHABET[randomInt(0, OTP_ALPHABET.length)]
    groups.push(part)
  }
  return groups.join('-')
}

/**
 * The form a one-time password is hashed and compared in.
 *
 * Dashes and spaces are decoration — they are what makes the value sayable — so
 * `K7QP-3M2X…` and `k7qp3m2x…` are one credential. A *password* never passes
 * through here: its spaces and dashes are its own.
 */
export const canonicalOtp = value => (typeof value === 'string' ? value.replace(/[\s-]+/g, '').toLowerCase() : '')

/** Whether an issued one-time password is past its window. */
export const otpExpired = (member, now = Date.now()) =>
  member.otp !== undefined && Date.parse(member.otp.expiresAt) <= now

/** Whether this account has an outstanding one-time password. */
export const isPending = member => member.otp !== undefined

/* ------------------------------------------------------------------ document */

/** A roster with no members: the state that asks the console to seed an owner. */
export const emptyRoster = (organizationId = 'organization') => ({
  version: ROSTER_VERSION,
  id: organizationId,
  createdAt: new Date().toISOString(),
  members: [],
  idleMinutes: DEFAULT_IDLE_MINUTES,
})

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Normalize the recorded capability set.
 *
 * What a deployment *provides* is the installation's business; this field only
 * records what the organization was created on, so a later drift is visible instead
 * of silent. A malformed record is refused rather than half-read.
 */
const normalizeCapabilities = value => {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error('instance: capabilities must be an object')
  if (typeof value.dshVersion !== 'string' || !value.dshVersion) throw new Error('instance: capabilities need a dshVersion')
  if (!Array.isArray(value.bundles) || value.bundles.some(name => typeof name !== 'string' || !name)) {
    throw new Error('instance: capabilities.bundles must be a list of package names')
  }
  return {
    dshVersion: value.dshVersion,
    bundles: [...value.bundles],
    recordedAt: typeof value.recordedAt === 'string' ? value.recordedAt : undefined,
  }
}

/** Normalize the legacy list of disabled bundles (retained for old instances). */
const normalizeDisabledBundles = value => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(name => typeof name !== 'string' || !name)) {
    throw new Error('instance: disabledBundles must be a list of package names')
  }
  return [...new Set(value)]
}

/** Normalize tri-state explicit overrides (`enabled` | `disabled`) keyed by id. */
const normalizeOverrideMap = (value, field) => {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error(`instance: ${field} must be an object`)
  const out = {}
  for (const [key, state] of Object.entries(value)) {
    if (!key) throw new Error(`instance: ${field} keys must be non-empty strings`)
    if (state !== 'enabled' && state !== 'disabled') {
      throw new Error(`instance: ${field}.${key} must be "enabled" or "disabled"`)
    }
    out[key] = state
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** Validate an outstanding one-time password record. */
const normalizeOtp = (value, memberId) => {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error(`instance: member ${memberId} has a malformed one-time password`)
  if (typeof value.hash !== 'string' || !value.hash) throw new Error(`instance: member ${memberId} has a one-time password without a hash`)
  if (typeof value.expiresAt !== 'string' || Number.isNaN(Date.parse(value.expiresAt))) {
    throw new Error(`instance: member ${memberId} has a one-time password without an expiry`)
  }
  return {
    hash: value.hash,
    expiresAt: value.expiresAt,
    issuedAt: typeof value.issuedAt === 'string' ? value.issuedAt : undefined,
    issuedBy: typeof value.issuedBy === 'string' ? value.issuedBy : undefined,
  }
}

const normalizeMember = (entry, index) => {
  if (!isRecord(entry)) throw new Error(`instance: member #${String(index)} is not an object`)
  const id = assertMemberId(entry.id)
  if (!ROLES.includes(entry.role)) throw new Error(`instance: member ${id} has unknown role ${JSON.stringify(entry.role)}`)
  const state = entry.state ?? 'active'
  if (!STATES.includes(state)) throw new Error(`instance: member ${id} has unknown state ${JSON.stringify(state)}`)
  const name = typeof entry.name === 'string' ? normalizeMemberName(entry.name) : undefined
  const otp = normalizeOtp(entry.otp, id)
  const secretHash = typeof entry.secretHash === 'string' ? entry.secretHash : undefined
  // The whole credential model rests on this: one account, one way in. A document
  // holding both would leave an administrator's re-issue unable to actually
  // revoke the old password.
  if (otp !== undefined && secretHash !== undefined) {
    throw new Error(`instance: member ${id} has both a password and a pending one-time password`)
  }
  return {
    id,
    ...(name === undefined ? {} : { name }),
    role: entry.role,
    state,
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : undefined,
    ...(secretHash === undefined ? {} : { secretHash }),
    ...(otp === undefined ? {} : { otp }),
  }
}

/**
 * Validate a roster document.
 *
 * The owner rule is enforced here rather than at each call site: exactly one
 * owner is what stops an organization from locking itself out, so a document that
 * breaks it is refused by name instead of half-working.
 */
export function normalizeRoster(document) {
  if (!isRecord(document)) throw new Error('instance: the roster must be an object')
  const members = (document.members ?? []).map(normalizeMember)
  const ids = new Set()
  for (const member of members) {
    // Members arrive normalized, so this also catches `Alice` next to `alice`.
    if (ids.has(member.id)) throw new Error(`instance: duplicate member id ${member.id}`)
    ids.add(member.id)
  }
  const owners = members.filter(member => member.role === 'owner')
  if (owners.length > 1) throw new Error('instance: an organization has exactly one owner')
  if (owners.length === 1 && owners[0].state !== 'active') {
    throw new Error('instance: the owner cannot be suspended')
  }
  const capabilities = normalizeCapabilities(document.capabilities)
  const disabledBundles = normalizeDisabledBundles(document.disabledBundles)
  const bundleOverrides = normalizeOverrideMap(document.bundleOverrides, 'bundleOverrides')
  const featureOverrides = normalizeOverrideMap(document.featureOverrides, 'featureOverrides')
  return {
    version: ROSTER_VERSION,
    id: typeof document.id === 'string' && document.id ? document.id : 'organization',
    createdAt: typeof document.createdAt === 'string' ? document.createdAt : new Date().toISOString(),
    members,
    idleMinutes: Number.isFinite(document.idleMinutes) ? document.idleMinutes : DEFAULT_IDLE_MINUTES,
    ...(capabilities === undefined ? {} : { capabilities }),
    ...(disabledBundles.length === 0 ? {} : { disabledBundles }),
    ...(bundleOverrides === undefined ? {} : { bundleOverrides }),
    ...(featureOverrides === undefined ? {} : { featureOverrides }),
  }
}

/** Read the roster; a missing file is an organization that has not started. */
export function readRoster(layout) {
  if (!existsSync(layout.rosterFile)) return emptyRoster()
  let document
  try {
    document = JSON.parse(readFileSync(layout.rosterFile, 'utf8'))
  } catch (error) {
    throw new Error(`instance: ${layout.rosterFile} is not valid JSON: ${String(error?.message ?? error)}`)
  }
  try {
    return normalizeRoster(document)
  } catch (error) {
    throw new Error(`instance: ${layout.rosterFile} is not a valid roster: ${String(error?.message ?? error)}`)
  }
}

/** Persist the roster atomically. */
export function writeRoster(layout, roster) {
  writeFileAtomic(layout.rosterFile, `${JSON.stringify(normalizeRoster(roster), null, 2)}\n`)
}

/* -------------------------------------------------------------------- queries */

/**
 * The member with this id, or undefined.
 *
 * Lenient on purpose: this is the lookup behind every request, and a malformed or
 * unknown name must read as "not found" rather than throwing in the middle of a
 * login.
 */
export const findMember = (roster, memberId) => {
  const id = typeof memberId === 'string' ? memberId.trim().toLowerCase() : ''
  return id === '' ? undefined : roster.members.find(member => member.id === id)
}

/**
 * Resolve a login identifier (either immutable `id` or unique `name`).
 * `id` always wins; duplicate `name` entries fail as `ambiguous` rather than
 * probing passwords across accounts.
 */
export function resolveLoginAccount(roster, identifier) {
  const trimmed = typeof identifier === 'string' ? identifier.trim() : ''
  if (trimmed === '') return { status: 'none' }
  const lower = trimmed.toLowerCase()
  const byId = roster.members.find(member => member.id === lower)
  if (byId !== undefined) return { status: 'found', member: byId }
  const byName = roster.members.filter(member => member.name !== undefined && member.name.toLowerCase() === lower)
  if (byName.length === 1) return { status: 'found', member: byName[0] }
  if (byName.length > 1) return { status: 'ambiguous', count: byName.length }
  return { status: 'none' }
}

/** The member with this id; `not-found` when absent. */
export function requireMember(roster, memberId) {
  const member = findMember(roster, memberId)
  if (member === undefined) throw new ControlError('not-found', `no such member: ${String(memberId)}`)
  return member
}

/** The single owner, or undefined before the first one exists. */
export const ownerOf = roster => roster.members.find(member => member.role === 'owner')

/** Whether the organization has been initialized. */
export const isInitialized = roster => ownerOf(roster) !== undefined

/** The shape a client may see: never a hash, never a secret. */
export const publicMember = member => ({
  id: member.id,
  ...(member.name === undefined ? {} : { name: member.name }),
  role: member.role,
  state: member.state,
  createdAt: member.createdAt,
  activated: member.secretHash !== undefined,
  pendingActivation: isPending(member),
  otpExpiresAt: member.otp?.expiresAt,
})

/**
 * Verify credentials.
 *
 * Outcomes are named for what the caller must do about them, because the answers
 * differ: `pending` means "let them in, but only to set a password", `expired`
 * means "the one-time password was right once and is too old", `ambiguous`
 * means multiple members share that human-readable `name`, and everything
 * unknown answers `invalid` alike — a stranger learns nothing about which
 * accounts exist.
 */
export function authenticate(roster, identifier, secret, now = Date.now) {
  const lookup = resolveLoginAccount(roster, identifier)
  if (lookup.status === 'ambiguous') return { outcome: 'ambiguous' }
  if (lookup.status !== 'found') return { outcome: 'invalid' }
  const member = lookup.member
  const at = typeof now === 'function' ? now() : now
  if (member.otp !== undefined) {
    if (!verifySecret(canonicalOtp(secret), member.otp.hash)) return { outcome: 'invalid' }
    if (otpExpired(member, at)) return { outcome: 'expired', member }
    if (member.state !== 'active') return { outcome: 'suspended', member }
    return { outcome: 'pending', member }
  }
  if (member.secretHash === undefined) return { outcome: 'invalid' }
  if (!verifySecret(secret, member.secretHash)) return { outcome: 'invalid' }
  if (member.state !== 'active') return { outcome: 'suspended', member }
  return { outcome: 'ok', member }
}

/* ------------------------------------------------------------------ mutations */

const replaceMember = (roster, memberId, next) => ({
  ...roster,
  members: roster.members.map(member => (member.id === memberId ? next : member)),
})

const otpRecord = (plaintext, options) => {
  const now = options.now ?? Date.now()
  const ttlMs = options.ttlMs ?? OTP_TTL_MS
  return {
    hash: hashSecret(canonicalOtp(plaintext)),
    expiresAt: new Date(now + ttlMs).toISOString(),
    issuedAt: new Date(now).toISOString(),
    ...(typeof options.issuedBy === 'string' && options.issuedBy ? { issuedBy: options.issuedBy } : {}),
  }
}

/**
 * Add one member and hand back the only plaintext of their one-time password.
 *
 * This is the only way an account comes into existence — for the first owner the
 * console seeds it, and afterwards an administrator issues it. There is
 * deliberately no "create with a password": an administrator who types the
 * password knows it, and then the account is only as private as that person.
 *
 * @returns `{ roster, member, otp, expiresAt }`; `otp` never appears again.
 */
export function issueMember(roster, input) {
  const id = assertMemberId(input?.id)
  if (findMember(roster, id) !== undefined) throw controlError('conflict', `member ${id} already exists`)
  const name = input?.name === undefined ? undefined : normalizeMemberName(input.name)
  // The first account of an organization that has no owner yet is the owner. A
  // roster can only be ownerless when it is empty or was edited by hand, and both
  // of those need a way back to a working organization.
  const first = ownerOf(roster) === undefined
  const role = first ? 'owner' : (input?.role ?? 'member')
  if (!first && !GRANTABLE_ROLES.includes(role)) {
    throw controlError('role-forbidden', `only ${GRANTABLE_ROLES.join(' and ')} can be granted; ownership moves by transfer`)
  }
  const plaintext = generateOtp()
  const otp = otpRecord(plaintext, input ?? {})
  const member = {
    id,
    ...(name === undefined ? {} : { name }),
    role,
    state: 'active',
    createdAt: otp.issuedAt,
    otp,
  }
  return { roster: { ...roster, members: [...roster.members, member] }, member, otp: plaintext, expiresAt: otp.expiresAt }
}

/**
 * Replace a member's credential with a fresh one-time password.
 *
 * Re-issuing *destroys* the current password, not just adds a way in: otherwise
 * "I issued a new one-time password" would leave the old password working, and the
 * administrator would have revoked nothing. The caller ends that member's sessions.
 */
export function reissueOtp(roster, memberId, input = {}) {
  const current = requireMember(roster, memberId)
  const plaintext = generateOtp()
  const otp = otpRecord(plaintext, input)
  const next = { ...current, otp }
  delete next.secretHash
  return { roster: replaceMember(roster, current.id, next), member: next, otp: plaintext, expiresAt: otp.expiresAt }
}

/**
 * Set the password that replaces the pending one-time password.
 *
 * This is the moment "one-time" takes effect: the one-time password is destroyed
 * here, so whatever happens to the printed copy afterwards, it opens nothing.
 */
export function activateMember(roster, memberId, password) {
  const current = requireMember(roster, memberId)
  if (current.otp === undefined) {
    throw controlError('conflict', 'this account is already activated; an administrator must issue a new one-time password')
  }
  const secret = assertSecret(password)
  if (secret.trim().toLowerCase() === current.id) throw controlError('invalid-input', 'a password cannot be the account name')
  if (verifySecret(canonicalOtp(secret), current.otp.hash)) {
    throw controlError('invalid-input', 'a password cannot be the one-time password')
  }
  const next = { ...current, secretHash: hashSecret(secret) }
  delete next.otp
  return { roster: replaceMember(roster, current.id, next), member: next }
}

/** Set a new password for an activated member. Every session of that member ends. */
export function setSecret(roster, memberId, secret) {
  const current = requireMember(roster, memberId)
  if (current.otp !== undefined) {
    throw controlError('conflict', 'this account is pending; set the password with the one-time password instead')
  }
  const next = { ...current, secretHash: hashSecret(assertSecret(secret)) }
  return replaceMember(roster, current.id, next)
}

/**
 * Change role, state, or display name.
 *
 * `id` stays immutable (it is the directory under `members/`, the audit actor and
 * the cookie subject), while `name` can be set, updated or cleared at any time.
 */
export function updateMember(roster, memberId, patch) {
  const current = requireMember(roster, memberId)
  const next = { ...current }
  if (patch?.name !== undefined) {
    const normalized = normalizeMemberName(patch.name)
    if (normalized === undefined) delete next.name
    else next.name = normalized
  }
  if (patch?.role !== undefined && patch.role !== current.role) {
    if (current.role === 'owner') throw controlError('conflict', 'ownership moves by transfer, not by a role edit')
    if (!GRANTABLE_ROLES.includes(patch.role)) {
      throw controlError('role-forbidden', 'ownership moves by transfer, not by a role edit')
    }
    next.role = patch.role
  }
  if (patch?.state !== undefined && patch.state !== current.state) {
    if (!STATES.includes(patch.state)) throw controlError('invalid-input', `unknown state ${JSON.stringify(patch.state)}`)
    if (current.role === 'owner') throw controlError('conflict', 'the owner cannot be suspended; transfer ownership first')
    next.state = patch.state
  }
  return { roster: replaceMember(roster, current.id, next), member: next }
}

/** Remove a member. A suspended member is the only removable kind. */
export function removeMember(roster, memberId) {
  const current = requireMember(roster, memberId)
  if (current.role === 'owner') throw controlError('conflict', 'the owner cannot be deleted; transfer ownership first')
  if (current.state === 'active') throw controlError('conflict', 'suspend the member before deleting them')
  return { ...roster, members: roster.members.filter(member => member.id !== current.id) }
}

/**
 * Hand ownership to another active member.
 *
 * The single-owner rule means there is no "add an owner" path and no "remove the
 * last owner" guard to get wrong: the old owner becomes an admin in the same
 * write, so the organization is never ownerless and never has two.
 */
export function transferOwnership(roster, targetId) {
  const owner = ownerOf(roster)
  if (owner === undefined) throw controlError('conflict', 'this organization has no owner yet')
  const target = requireMember(roster, targetId)
  if (target.id === owner.id) throw controlError('self-action-forbidden', 'the owner already owns the organization')
  if (target.state !== 'active') throw controlError('suspended', 'a suspended member cannot become the owner')
  // A pending account has not shown it can sign in yet; handing it the
  // organization would put the keys on a credential nobody has used.
  if (isPending(target)) throw controlError('conflict', 'a pending account cannot become the owner; let them set a password first')
  const members = roster.members.map(member => {
    if (member.id === owner.id) return { ...member, role: 'admin' }
    if (member.id === target.id) return { ...member, role: 'owner', state: 'active' }
    return member
  })
  return { ...roster, members }
}
