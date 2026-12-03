/**
 * The organization roster: who exists, what they may do, and whether they may
 * sign in at all.
 *
 * This file is the single authority on identity for one instance. It is a
 * document on disk (`<instance>/instance.json`) rather than process state, so
 * restarting the front door logs nobody out of their *account* and a role change
 * applies to the next request instead of the next login.
 *
 * Every mutation here is a pure function on the document; the caller persists the
 * result. That keeps the invariants in one place and makes the whole model
 * testable without a server.
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { writeFileAtomic } from 'workdsh-instance'
import { ControlError, controlError } from './errors.mjs'

/** Document version of `instance.json`. */
export const ROSTER_VERSION = 1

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

const MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const KEY_BYTES = 32
const SALT_BYTES = 16
const DEFAULT_IDLE_MINUTES = 15

/** Refuse anything that could escape the instance tree. */
export function assertMemberId(memberId) {
  if (typeof memberId !== 'string' || !MEMBER_ID.test(memberId)) {
    throw new Error(`instance: invalid member id ${JSON.stringify(memberId)}`)
  }
  return memberId
}

/* ------------------------------------------------------------------- hashing */

/** Encode a secret as `scrypt$<salt hex>$<derived key hex>`. */
export function hashSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) throw controlError('invalid-input', 'a password is required')
  const salt = randomBytes(SALT_BYTES)
  const key = scryptSync(secret, salt, KEY_BYTES)
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`
}

/** Constant-time check of a secret against a stored `hashSecret` value. */
export function verifySecret(secret, stored) {
  if (typeof secret !== 'string' || typeof stored !== 'string') return false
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

/* ------------------------------------------------------------------ document */

/** A roster with no members: the state that asks for a first owner. */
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

/** Normalize the resources an organization switched off; only the catalog may be switched off. */
const normalizeDisabledBundles = value => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(name => typeof name !== 'string' || !name)) {
    throw new Error('instance: disabledBundles must be a list of package names')
  }
  return [...new Set(value)]
}

const normalizeMember = (entry, index) => {
  if (!isRecord(entry)) throw new Error(`instance: member #${String(index)} is not an object`)
  assertMemberId(entry.id)
  if (!ROLES.includes(entry.role)) throw new Error(`instance: member ${entry.id} has unknown role ${JSON.stringify(entry.role)}`)
  const state = entry.state ?? 'active'
  if (!STATES.includes(state)) throw new Error(`instance: member ${entry.id} has unknown state ${JSON.stringify(state)}`)
  return {
    id: entry.id,
    name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
    role: entry.role,
    state,
    secretHash: typeof entry.secretHash === 'string' ? entry.secretHash : undefined,
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : undefined,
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
  return {
    version: ROSTER_VERSION,
    id: typeof document.id === 'string' && document.id ? document.id : 'organization',
    createdAt: typeof document.createdAt === 'string' ? document.createdAt : new Date().toISOString(),
    members,
    idleMinutes: Number.isFinite(document.idleMinutes) ? document.idleMinutes : DEFAULT_IDLE_MINUTES,
    ...(capabilities === undefined ? {} : { capabilities }),
    ...(disabledBundles.length === 0 ? {} : { disabledBundles }),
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

/** The member with this id, or undefined. */
export const findMember = (roster, memberId) => roster.members.find(member => member.id === memberId)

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
  name: member.name,
  role: member.role,
  state: member.state,
  createdAt: member.createdAt,
  secretSet: typeof member.secretHash === 'string',
})

/**
 * Verify credentials.
 *
 * A missing member, a suspended member and a wrong secret answer alike, except
 * that a suspended member is named: they are a known account, and telling them so
 * is the difference between "ask your administrator" and "try again forever".
 */
export function authenticate(roster, memberId, secret) {
  const member = findMember(roster, memberId)
  if (member === undefined || member.secretHash === undefined) return { outcome: 'invalid' }
  if (!verifySecret(secret, member.secretHash)) return { outcome: 'invalid' }
  if (member.state !== 'active') return { outcome: 'suspended', member }
  return { outcome: 'ok', member }
}

/* ------------------------------------------------------------------ mutations */

const replaceMember = (roster, memberId, next) => ({
  ...roster,
  members: roster.members.map(member => (member.id === memberId ? next : member)),
})

/**
 * Add one member.
 *
 * The first account ever created is the owner; after that only `GRANTABLE_ROLES`
 * are accepted, because a second owner would break the invariant the transfer
 * path exists to preserve.
 */
export function createMember(roster, input) {
  const id = assertMemberId(input?.id)
  if (findMember(roster, id) !== undefined) throw controlError('conflict', `member ${id} already exists`)
  // The first account of an organization that has no owner yet is the owner. A
  // roster can only be ownerless when it is empty or was edited by hand, and both
  // of those need a way back to a working organization.
  const first = ownerOf(roster) === undefined
  const role = first ? 'owner' : (input?.role ?? 'member')
  if (!first && !GRANTABLE_ROLES.includes(role)) {
    throw controlError('role-forbidden', `only ${GRANTABLE_ROLES.join(' and ')} can be granted; ownership moves by transfer`)
  }
  const name = typeof input?.name === 'string' && input.name.trim() ? input.name.trim() : id
  const member = {
    id,
    name,
    role,
    state: 'active',
    secretHash: hashSecret(assertSecret(input?.secret)),
    createdAt: new Date().toISOString(),
  }
  return { roster: { ...roster, members: [...roster.members, member] }, member }
}

/** Change display name, role or state. */
export function updateMember(roster, memberId, patch) {
  const current = requireMember(roster, memberId)
  const next = { ...current }
  if (patch?.name !== undefined) {
    if (typeof patch.name !== 'string' || !patch.name.trim()) throw controlError('invalid-input', 'a name cannot be empty')
    next.name = patch.name.trim()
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
  return { roster: replaceMember(roster, memberId, next), member: next }
}

/** Set a new password. Every session of that member ends. */
export function setSecret(roster, memberId, secret) {
  const current = requireMember(roster, memberId)
  return replaceMember(roster, memberId, { ...current, secretHash: hashSecret(assertSecret(secret)) })
}

/** Remove a member. A suspended member is the only removable kind. */
export function removeMember(roster, memberId) {
  const current = requireMember(roster, memberId)
  if (current.role === 'owner') throw controlError('conflict', 'the owner cannot be deleted; transfer ownership first')
  if (current.state === 'active') throw controlError('conflict', 'suspend the member before deleting them')
  return { ...roster, members: roster.members.filter(member => member.id !== memberId) }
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
  const members = roster.members.map(member => {
    if (member.id === owner.id) return { ...member, role: 'admin' }
    if (member.id === target.id) return { ...member, role: 'owner', state: 'active' }
    return member
  })
  return { ...roster, members }
}
