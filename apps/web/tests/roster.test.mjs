/**
 * The roster's own rules, pinned without a server.
 *
 * These are the invariants the whole capability model rests on: exactly one
 * owner, hierarchy rather than equality, ownership only by transfer, and a
 * suspended member who keeps their home but loses their access.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MIN_SECRET_LENGTH,
  ROLE_RANK,
  authenticate,
  createMember,
  emptyRoster,
  findMember,
  hashSecret,
  isInitialized,
  normalizeRoster,
  ownerOf,
  publicMember,
  removeMember,
  setSecret,
  transferOwnership,
  updateMember,
  verifySecret,
} from '../src/roster.mjs'

const secret = suffix => `secret-${suffix}`

const populated = () => {
  let roster = emptyRoster('acme')
  roster = createMember(roster, { id: 'alice', name: '爱丽丝', secret: secret('alice') }).roster
  roster = createMember(roster, { id: 'bob', role: 'admin', secret: secret('bob') }).roster
  roster = createMember(roster, { id: 'carol', role: 'member', secret: secret('carol') }).roster
  return roster
}

test('a secret is stored as a salted scrypt record, never as the secret', () => {
  const stored = hashSecret('correct horse')
  assert.match(stored, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
  assert.equal(stored.includes('correct horse'), false)
  assert.equal(verifySecret('correct horse', stored), true)
  assert.equal(verifySecret('correct horsE', stored), false)
  assert.equal(verifySecret('', stored), false)
  assert.notEqual(hashSecret('same'), hashSecret('same'))
})

test('the first account created is the owner and the organization becomes initialized', () => {
  const roster = emptyRoster('acme')
  assert.equal(isInitialized(roster), false)
  const { roster: next, member } = createMember(roster, { id: 'alice', secret: secret('alice') })
  assert.equal(member.role, 'owner')
  assert.equal(ownerOf(next).id, 'alice')
  assert.equal(isInitialized(next), true)
})

test('only admin and member can be granted; a second owner is refused', () => {
  const roster = populated()
  const withAdmin = createMember(roster, { id: 'dave', role: 'admin', secret: secret('dave') })
  assert.equal(withAdmin.member.role, 'admin')
  assert.throws(() => createMember(roster, { id: 'eve', role: 'owner', secret: secret('eve') }), /ownership moves by transfer/)
})

test('an unbranded account defaults to member', () => {
  const roster = createMember(emptyRoster(), { id: 'alice', secret: secret('alice') }).roster
  assert.equal(createMember(roster, { id: 'bob', secret: secret('bob') }).member.role, 'member')
})

test('a password has a floor and a duplicate id is refused', () => {
  const roster = populated()
  assert.throws(
    () => createMember(roster, { id: 'dave', secret: 'x'.repeat(MIN_SECRET_LENGTH - 1) }),
    new RegExp(`at least ${String(MIN_SECRET_LENGTH)} characters`),
  )
  assert.throws(() => createMember(roster, { id: 'alice', secret: secret('x') }), /already exists/)
  assert.throws(() => createMember(roster, { id: '../eve', secret: secret('eve') }), /invalid member id/)
})

test('a member id may not address anything but a directory inside members/', () => {
  for (const bad of ['../alice', 'alice/../../etc', '', '.hidden', 'a b', undefined, 42]) {
    assert.throws(() => createMember(emptyRoster(), { id: bad, secret: secret('x') }), /invalid member id/)
  }
})

test('an ownerless roster still yields an owner, so an organization is never stuck', () => {
  // Only reachable by editing the document by hand; the first-run page is the
  // caller, and it must be able to produce an owner.
  const document = { version: 1, id: 'acme', members: [{ id: 'carol', role: 'member', state: 'active' }] }
  const roster = normalizeRoster(document)
  assert.equal(ownerOf(roster), undefined)
  const { roster: next, member } = createMember(roster, { id: 'rescuer', secret: secret('rescuer') })
  assert.equal(member.role, 'owner')
  assert.equal(ownerOf(next).id, 'rescuer')
  assert.equal(findMember(next, 'carol').role, 'member')
})

test('roles compare by rank, and rank is what the hierarchy reads', () => {
  assert.ok(ROLE_RANK.owner > ROLE_RANK.admin)
  assert.ok(ROLE_RANK.admin > ROLE_RANK.member)
})

test('the owner cannot be suspended or demoted by a role edit', () => {
  const roster = populated()
  assert.throws(() => updateMember(roster, 'alice', { state: 'suspended' }), /transfer ownership first/)
  assert.throws(() => updateMember(roster, 'alice', { role: 'member' }), /ownership moves by transfer/)
})

test('a member can be suspended and reactivated without losing their record', () => {
  const roster = populated()
  const suspended = updateMember(roster, 'carol', { state: 'suspended' }).roster
  assert.equal(findMember(suspended, 'carol').state, 'suspended')
  assert.equal(authenticate(suspended, 'carol', secret('carol')).outcome, 'suspended')
  assert.equal(authenticate(suspended, 'carol', 'wrong').outcome, 'invalid')
  const active = updateMember(suspended, 'carol', { state: 'active' }).roster
  assert.equal(authenticate(active, 'carol', secret('carol')).outcome, 'ok')
})

test('a failed login never says whether the account exists', () => {
  const roster = populated()
  assert.equal(authenticate(roster, 'mallory', secret('alice')).outcome, 'invalid')
  assert.equal(authenticate(roster, 'alice', 'nope').outcome, 'invalid')
  assert.equal(authenticate(roster, 'alice', secret('alice')).outcome, 'ok')
})

test('deleting needs a suspension first, and the owner is not deletable', () => {
  const roster = populated()
  assert.throws(() => removeMember(roster, 'carol'), /suspend the member before deleting/)
  const suspended = updateMember(roster, 'carol', { state: 'suspended' }).roster
  const without = removeMember(suspended, 'carol')
  assert.equal(findMember(without, 'carol'), undefined)
  assert.throws(() => removeMember(updateMember(roster, 'alice', {}).roster, 'alice'), /the owner cannot be deleted/)
})

test('resetting a password rotates only that member', () => {
  const roster = populated()
  const rotated = setSecret(roster, 'carol', 'brand-new-secret')
  assert.equal(authenticate(rotated, 'carol', secret('carol')).outcome, 'invalid')
  assert.equal(authenticate(rotated, 'carol', 'brand-new-secret').outcome, 'ok')
  assert.equal(authenticate(rotated, 'bob', secret('bob')).outcome, 'ok')
})

test('ownership transfer leaves exactly one owner and demotes the old one', () => {
  const roster = populated()
  const next = transferOwnership(roster, 'bob')
  assert.equal(ownerOf(next).id, 'bob')
  assert.equal(findMember(next, 'alice').role, 'admin')
  assert.equal(next.members.filter(member => member.role === 'owner').length, 1)
  assert.equal(authenticate(next, 'bob', secret('bob')).outcome, 'ok')
})

test('ownership cannot be transferred to itself or to a suspended member', () => {
  const roster = populated()
  assert.throws(() => transferOwnership(roster, 'alice'), /already owns/)
  const suspended = updateMember(roster, 'carol', { state: 'suspended' }).roster
  assert.throws(() => transferOwnership(suspended, 'carol'), /suspended member cannot become the owner/)
})

test('a document with two owners or a suspended owner is refused by name', () => {
  const twoOwners = { version: 1, members: [{ id: 'a', role: 'owner' }, { id: 'b', role: 'owner' }] }
  assert.throws(() => normalizeRoster(twoOwners), /exactly one owner/)
  const suspendedOwner = { version: 1, members: [{ id: 'a', role: 'owner', state: 'suspended' }] }
  assert.throws(() => normalizeRoster(suspendedOwner), /owner cannot be suspended/)
  const unknownRole = { version: 1, members: [{ id: 'a', role: 'root' }] }
  assert.throws(() => normalizeRoster(unknownRole), /unknown role/)
})

test('the public projection never carries a hash', () => {
  const roster = populated()
  const shown = publicMember(findMember(roster, 'alice'))
  assert.deepEqual(Object.keys(shown).sort(), ['createdAt', 'id', 'name', 'role', 'secretSet', 'state'])
  assert.equal(JSON.stringify(shown).includes('scrypt'), false)
  assert.equal(shown.secretSet, true)
})
