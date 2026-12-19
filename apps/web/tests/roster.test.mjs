/**
 * The roster's own rules, pinned without a server.
 *
 * These are the invariants the whole capability model rests on: exactly one
 * owner, hierarchy rather than equality, ownership only by transfer, one name per
 * account, and one credential per account at a time.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { scryptSync } from 'node:crypto'
import {
  MIN_SECRET_LENGTH,
  ROLE_RANK,
  activateMember,
  authenticate,
  canonicalOtp,
  emptyRoster,
  findMember,
  generateOtp,
  hashSecret,
  isInitialized,
  issueMember,
  normalizeRoster,
  ownerOf,
  publicMember,
  reissueOtp,
  removeMember,
  setSecret,
  transferOwnership,
  updateMember,
  verifySecret,
} from '../src/roster.mjs'

const secret = suffix => `secret-${suffix}`

/** Issue a one-time password and immediately spend it, which is what every test needs. */
const provision = (roster, id, options = {}) => {
  const issued = issueMember(roster, { id, ...options })
  const activated = activateMember(issued.roster, issued.member.id, options.secret ?? secret(id))
  return activated.roster
}

const populated = () => {
  let roster = emptyRoster('acme')
  roster = provision(roster, 'alice')
  roster = provision(roster, 'bob', { role: 'admin' })
  roster = provision(roster, 'carol', { role: 'member' })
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

test('a one-time password is 16 unambiguous characters in four groups', () => {
  const otp = generateOtp()
  assert.match(otp, /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/)
  assert.equal(/[01oOil]/.test(otp), false, 'no glyph that is misread when spoken')
  assert.notEqual(generateOtp(), otp)
  // The dashes are decoration: what is hashed is the canonical form.
  assert.equal(canonicalOtp(otp.toUpperCase()), otp.replace(/-/g, ''))
})

test('the first account issued is the owner and the organization becomes initialized', () => {
  const roster = emptyRoster('acme')
  assert.equal(isInitialized(roster), false)
  const { roster: next, member, otp } = issueMember(roster, { id: 'owner', issuedBy: 'console' })
  assert.equal(member.role, 'owner')
  assert.equal(ownerOf(next).id, 'owner')
  assert.equal(isInitialized(next), true)
  assert.equal(next.members[0].otp.issuedBy, 'console')
  assert.equal(otp.length, 19)
  assert.equal(JSON.stringify(next).includes(otp.replace(/-/g, '')), false, 'the plaintext is never stored')
})

test('a pending account can sign in with its one-time password and nothing else', () => {
  const { roster, otp } = issueMember(emptyRoster(), { id: 'alice' })
  assert.equal(authenticate(roster, 'alice', 'anything').outcome, 'invalid')
  assert.equal(authenticate(roster, 'alice', otp).outcome, 'pending')
  assert.equal(authenticate(roster, 'alice', otp.toUpperCase()).outcome, 'pending')
  assert.equal(authenticate(roster, 'alice', otp.replace(/-/g, '')).outcome, 'pending')
  const shown = publicMember(findMember(roster, 'alice'))
  assert.equal(shown.pendingActivation, true)
  assert.equal(shown.activated, false)
})

test('setting the password destroys the one-time password', () => {
  const issued = issueMember(emptyRoster(), { id: 'alice' })
  const activated = activateMember(issued.roster, 'alice', secret('alice'))
  assert.equal(authenticate(activated.roster, 'alice', issued.otp).outcome, 'invalid', 'the printed copy opens nothing')
  assert.equal(authenticate(activated.roster, 'alice', secret('alice')).outcome, 'ok')
  assert.equal(publicMember(activated.member).pendingActivation, false)
  assert.equal(publicMember(activated.member).activated, true)
  assert.equal(activated.member.otp, undefined)
  // And it cannot be spent twice.
  assert.throws(() => activateMember(activated.roster, 'alice', 'another-secret'), /already activated/)
})

test('a password may not be the account name or the one-time password itself', () => {
  const issued = issueMember(emptyRoster(), { id: 'zhangsan' })
  assert.throws(() => activateMember(issued.roster, 'zhangsan', 'zhangsan'), /cannot be the account name/)
  assert.throws(() => activateMember(issued.roster, 'zhangsan', 'ZhangSan'), /cannot be the account name/)
  assert.throws(() => activateMember(issued.roster, 'zhangsan', issued.otp), /cannot be the one-time password/)
  assert.throws(() => activateMember(issued.roster, 'zhangsan', issued.otp.toUpperCase()), /cannot be the one-time password/)
})

test('a one-time password has a window, and an expired one says so', () => {
  const issued = issueMember(emptyRoster(), { id: 'alice', now: 1_000_000, ttlMs: 1_000 })
  assert.equal(issued.expiresAt, new Date(1_001_000).toISOString())
  assert.equal(authenticate(issued.roster, 'alice', issued.otp, 1_000_500).outcome, 'pending')
  assert.equal(authenticate(issued.roster, 'alice', issued.otp, 1_001_000).outcome, 'expired')
  assert.equal(authenticate(issued.roster, 'alice', 'wrong', 1_001_000).outcome, 'invalid')
})

test('re-issuing replaces the password instead of adding a second way in', () => {
  const roster = populated()
  const { roster: next, otp } = reissueOtp(roster, 'carol')
  assert.equal(authenticate(next, 'carol', secret('carol')).outcome, 'invalid', 'the old password is gone')
  assert.equal(authenticate(next, 'carol', otp).outcome, 'pending')
  assert.equal(publicMember(findMember(next, 'carol')).pendingActivation, true)
  assert.equal(authenticate(next, 'bob', secret('bob')).outcome, 'ok', 'nobody else was touched')
})

test('a document holding a password and a one-time password is refused', () => {
  const document = {
    version: 2,
    members: [{ id: 'alice', role: 'owner', state: 'active', secretHash: hashSecret('one'), otp: { hash: hashSecret('two'), expiresAt: new Date().toISOString() } }],
  }
  assert.throws(() => normalizeRoster(document), /both a password and a pending one-time password/)
})

test('only admin and member can be granted; a second owner is refused', () => {
  const roster = populated()
  assert.throws(() => issueMember(roster, { id: 'dave', role: 'owner' }), /ownership moves by transfer/)
})

test('an unbranded account defaults to member', () => {
  const roster = issueMember(emptyRoster(), { id: 'alice' }).roster
  assert.equal(issueMember(roster, { id: 'bob' }).member.role, 'member')
})

test('an account name is ASCII and lower-cased, so Alice cannot shadow alice', () => {
  const roster = issueMember(emptyRoster(), { id: 'Alice' }).roster
  assert.equal(roster.members[0].id, 'alice')
  assert.throws(() => issueMember(roster, { id: 'Alice' }), /already exists/)
  assert.throws(() => issueMember(roster, { id: 'ALICE' }), /already exists/)
  assert.equal(findMember(roster, ' XIAOCHEN ') !== undefined, false)
  assert.equal(findMember(roster, ' ALICE ')?.id, 'alice')
  for (const bad of ['小陈', 'xiaòchen', 'xiaochen 陈']) {
    assert.throws(() => issueMember(roster, { id: bad }), /invalid member id/)
  }
})

test('a member id may not address anything but a directory inside members/', () => {
  for (const bad of ['../alice', 'alice/../../etc', '', '.hidden', 'a b', undefined, 42]) {
    assert.throws(() => issueMember(emptyRoster(), { id: bad }), /invalid member id/)
  }
})

test('the password floor applies when the password is set, not before', () => {
  const issued = issueMember(emptyRoster(), { id: 'alice' })
  assert.throws(
    () => activateMember(issued.roster, 'alice', 'x'.repeat(MIN_SECRET_LENGTH - 1)),
    new RegExp(`at least ${String(MIN_SECRET_LENGTH)} characters`),
  )
})

test('an ownerless roster still yields an owner, so an organization is never stuck', () => {
  // Only reachable by editing the document by hand; the console seeds the first
  // owner, and this is the path back if that roster lost it.
  const document = { version: 1, id: 'acme', members: [{ id: 'carol', role: 'member', state: 'active' }] }
  const roster = normalizeRoster(document)
  assert.equal(ownerOf(roster), undefined)
  const { roster: next, member } = issueMember(roster, { id: 'rescuer' })
  assert.equal(member.role, 'owner')
  assert.equal(ownerOf(next).id, 'rescuer')
  assert.equal(findMember(next, 'carol').role, 'member')
})

test('a version 1 roster keeps its activation state and preserves its display name', () => {
  const legacy = {
    version: 1,
    id: 'acme',
    members: [{ id: 'owner', name: '所有者', role: 'owner', state: 'active', secretHash: hashSecret('legacy-secret'), createdAt: '2026-01-01T00:00:00.000Z' }],
  }
  const roster = normalizeRoster(legacy)
  assert.equal(roster.version, 2)
  assert.equal(findMember(roster, 'owner').name, '所有者')
  assert.equal(publicMember(findMember(roster, 'owner')).name, '所有者')
  assert.equal(publicMember(findMember(roster, 'owner')).activated, true)
  assert.equal(authenticate(roster, 'owner', 'legacy-secret').outcome, 'ok')
  assert.equal(authenticate(roster, '所有者', 'legacy-secret').outcome, 'ok')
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

test('a pending account cannot sign in while suspended', () => {
  const issued = issueMember(populated(), { id: 'dan' })
  const next = updateMember(issued.roster, 'dan', { state: 'suspended' }).roster
  assert.equal(authenticate(next, 'dan', issued.otp).outcome, 'suspended')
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

test('changing a password rotates only that member', () => {
  const roster = populated()
  const rotated = setSecret(roster, 'carol', 'brand-new-secret')
  assert.equal(authenticate(rotated, 'carol', secret('carol')).outcome, 'invalid')
  assert.equal(authenticate(rotated, 'carol', 'brand-new-secret').outcome, 'ok')
  assert.equal(authenticate(rotated, 'bob', secret('bob')).outcome, 'ok')
  assert.throws(() => setSecret(issueMember(emptyRoster(), { id: 'dan' }).roster, 'dan', 'whatever-secret'), /pending/)
})

test('ownership transfer leaves exactly one owner and demotes the old one', () => {
  const roster = populated()
  const next = transferOwnership(roster, 'bob')
  assert.equal(ownerOf(next).id, 'bob')
  assert.equal(findMember(next, 'alice').role, 'admin')
  assert.equal(next.members.filter(member => member.role === 'owner').length, 1)
  assert.equal(authenticate(next, 'bob', secret('bob')).outcome, 'ok')
})

test('ownership cannot be transferred to itself, to a suspended member or to a pending one', () => {
  const roster = populated()
  assert.throws(() => transferOwnership(roster, 'alice'), /already owns/)
  const suspended = updateMember(roster, 'carol', { state: 'suspended' }).roster
  assert.throws(() => transferOwnership(suspended, 'carol'), /suspended member cannot become the owner/)

  const pending = issueMember(roster, { id: 'dave' }).roster
  assert.throws(() => transferOwnership(pending, 'dave'), /pending account cannot become the owner/)
})

test('a document with two owners or a suspended owner is refused by name', () => {
  const twoOwners = { version: 2, members: [{ id: 'a', role: 'owner' }, { id: 'b', role: 'owner' }] }
  assert.throws(() => normalizeRoster(twoOwners), /exactly one owner/)
  const suspendedOwner = { version: 2, members: [{ id: 'a', role: 'owner', state: 'suspended' }] }
  assert.throws(() => normalizeRoster(suspendedOwner), /owner cannot be suspended/)
  const unknownRole = { version: 2, members: [{ id: 'a', role: 'root' }] }
  assert.throws(() => normalizeRoster(unknownRole), /unknown role/)
  const duplicate = { version: 2, members: [{ id: 'Alice', role: 'member' }, { id: 'alice', role: 'member' }] }
  assert.throws(() => normalizeRoster(duplicate), /duplicate member id alice/)
})

test('the public projection never carries a hash', () => {
  const roster = populated()
  const shown = publicMember(findMember(roster, 'alice'))
  assert.deepEqual(Object.keys(shown).sort(), ['activated', 'createdAt', 'id', 'otpExpiresAt', 'pendingActivation', 'role', 'state'])
  assert.equal(JSON.stringify(shown).includes('scrypt'), false)
  assert.equal(shown.activated, true)
  assert.equal(shown.otpExpiresAt, undefined)
})

test('legacy praxis_web scrypt-legacy$N32768-r8-p1 hashes verify using UTF-8 salt and parameter allowlist', () => {
  const saltHex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
  const derived = scryptSync('legacy-pass-123', saltHex, 64, { N: 32_768, r: 8, p: 1, maxmem: 2 * 128 * 32_768 * 8 })
  const stored = `scrypt-legacy$N32768-r8-p1$${saltHex}$${derived.toString('hex')}`

  assert.equal(verifySecret('legacy-pass-123', stored), true)
  assert.equal(verifySecret('wrong-pass', stored), false)
  assert.equal(verifySecret('', stored), false)

  // Must NOT treat the hex salt as raw bytes.
  const wrongSaltEncoding = scryptSync('legacy-pass-123', Buffer.from(saltHex, 'hex'), 64, {
    N: 32_768,
    r: 8,
    p: 1,
    maxmem: 2 * 128 * 32_768 * 8,
  })
  assert.equal(verifySecret('legacy-pass-123', `scrypt-legacy$N32768-r8-p1$${saltHex}$${wrongSaltEncoding.toString('hex')}`), false)

  // Parameter allowlist and malformed formats fail closed.
  assert.equal(verifySecret('legacy-pass-123', `scrypt-legacy$N65536-r8-p1$${saltHex}$${derived.toString('hex')}`), false)
  assert.equal(verifySecret('legacy-pass-123', `scrypt-legacy$N32768-r8-p1$${saltHex}$deadbeef`), false)
  assert.equal(verifySecret('legacy-pass-123', `scrypt-legacy$N32768-r8-p1$$${derived.toString('hex')}`), false)

  // End-to-end authenticate() acceptance and hashSecret() permanence for new writes.
  const roster = {
    version: 2,
    id: 'acme',
    members: [{ id: 'legacyuser', role: 'member', state: 'active', secretHash: stored }],
  }
  assert.equal(authenticate(roster, 'legacyuser', 'legacy-pass-123').outcome, 'ok')
  assert.match(setSecret(roster, 'legacyuser', 'new-password-1').members[0].secretHash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
})

test('human-readable names support Chinese display, unambiguous login, and duplicate-name refusal', () => {
  const first = issueMember(emptyRoster(), { id: 'owner', name: ' 组织\n所有者 ' })
  let roster = activateMember(first.roster, 'owner', 'owner-pass-1').roster
  assert.equal(findMember(roster, 'owner').name, '组织 所有者')

  const wang1 = issueMember(roster, { id: 'member-a1', name: '王晶' })
  roster = activateMember(wang1.roster, 'member-a1', 'wang1-secret').roster
  assert.equal(authenticate(roster, ' 王晶 ', 'wang1-secret').member.id, 'member-a1')

  // Duplicate human names are allowed on the roster, but login never guesses passwords across them.
  const wang2 = issueMember(roster, { id: 'member-b2', name: '王晶' })
  roster = activateMember(wang2.roster, 'member-b2', 'wang2-secret').roster
  assert.equal(authenticate(roster, '王晶', 'wang1-secret').outcome, 'ambiguous')
  assert.equal(authenticate(roster, '王晶', 'wang2-secret').outcome, 'ambiguous')
  assert.equal(authenticate(roster, 'member-a1', 'wang1-secret').outcome, 'ok')
  assert.equal(authenticate(roster, 'member-b2', 'wang2-secret').outcome, 'ok')

  // Immutable id wins even if another account happens to carry that string as its display name.
  const clash = issueMember(roster, { id: 'lisi', name: '李四' })
  roster = activateMember(clash.roster, 'lisi', 'lisi-secret').roster
  roster = updateMember(roster, 'member-b2', { name: 'lisi' }).roster
  assert.equal(authenticate(roster, 'lisi', 'lisi-secret').member.id, 'lisi')

  // Updating & clearing name works cleanly without changing id.
  roster = updateMember(roster, 'member-b2', { name: '王晶（财务）' }).roster
  assert.equal(authenticate(roster, '王晶（财务）', 'wang2-secret').member.id, 'member-b2')
  assert.equal(authenticate(roster, '王晶', 'wang1-secret').member.id, 'member-a1')
  roster = updateMember(roster, 'member-b2', { name: '   ' }).roster
  assert.equal(findMember(roster, 'member-b2').name, undefined)
})
