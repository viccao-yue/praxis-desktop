import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemberLoginSessions } from '../src/login-sessions.mjs'
import { activateMember, emptyRoster, issueMember, updateMember } from '../src/roster.mjs'

const provision = (roster, id, options = {}) => {
  const issued = issueMember(roster, { id, ...options })
  return activateMember(issued.roster, issued.member.id, `${id}-secret`).roster
}

const rosterOf = () => {
  let roster = emptyRoster('acme')
  roster = provision(roster, 'alice')
  roster = provision(roster, 'bob', { role: 'member' })
  return roster
}

const sessionsFor = (options = {}) => createMemberLoginSessions({ rosterOf, ...options })

test('a login mints an opaque token that resolves back to one member', () => {
  const sessions = sessionsFor()
  const opened = sessions.login('alice', 'alice-secret')
  assert.ok(opened.token)
  assert.equal(opened.member.id, 'alice')
  assert.equal(opened.pendingActivation, false)
  assert.equal(opened.token.includes('alice'), false)
  assert.ok(opened.token.length >= 32)
  assert.equal(sessions.resolve(opened.token)?.id, 'alice')
  assert.equal(sessions.resolve('forged'), undefined)
  assert.equal(sessions.resolve(''), undefined)
  assert.equal(sessions.resolve(undefined), undefined)
})

test('bad credentials open nothing', () => {
  const sessions = sessionsFor()
  assert.equal(sessions.login('alice', 'wrong').error, 'invalid-credentials')
  assert.equal(sessions.login('mallory', 'alice-secret').error, 'invalid-credentials')
  assert.equal(sessions.login('', 'alice-secret').error, 'invalid-credentials')
  assert.equal(sessions.size, 0)
})

test('the account name is matched without case or padding', () => {
  const sessions = sessionsFor()
  assert.equal(sessions.login('  ALICE ', 'alice-secret')?.member.id, 'alice')
})

test('a suspended member is named, not silently refused', () => {
  const suspended = updateMember(rosterOf(), 'bob', { state: 'suspended' }).roster
  const sessions = createMemberLoginSessions({ rosterOf: () => suspended })
  assert.equal(sessions.login('bob', 'bob-secret').error, 'suspended')
  assert.equal(sessions.size, 0)
})

test('a one-time password opens a provisional session', () => {
  const issued = issueMember(emptyRoster(), { id: 'alice' })
  let roster = issued.roster
  const sessions = createMemberLoginSessions({ rosterOf: () => roster })
  const opened = sessions.login('alice', issued.otp)
  assert.equal(opened.pendingActivation, true)
  assert.equal(sessions.resolve(opened.token)?.id, 'alice')
  assert.equal(sessions.isProvisional(opened.token), true)
  // Setting the password promotes the session that is already open, because the
  // gate reads the document rather than what the login remembered.
  roster = activateMember(roster, 'alice', 'a-real-password').roster
  assert.equal(sessions.isProvisional(opened.token), false)
})

test('an expired one-time password is its own answer', () => {
  const issued = issueMember(emptyRoster(), { id: 'alice', now: 1_000_000, ttlMs: 1 })
  const sessions = createMemberLoginSessions({ rosterOf: () => issued.roster, now: () => 1_000_000 + 5_000 })
  assert.equal(sessions.login('alice', issued.otp).error, 'otp-expired')
  assert.equal(sessions.size, 0)
})

test('a session expires on its own clock', () => {
  let now = 1_000
  const sessions = sessionsFor({ ttlMs: 500, now: () => now })
  const opened = sessions.login('bob', 'bob-secret')
  assert.equal(sessions.resolve(opened.token)?.id, 'bob')
  now += 499
  assert.equal(sessions.resolve(opened.token)?.id, 'bob')
  now += 2
  assert.equal(sessions.resolve(opened.token), undefined)
  assert.equal(sessions.size, 0)
})

test('two members never share a token, and logout closes exactly one', () => {
  const sessions = sessionsFor()
  const alice = sessions.login('alice', 'alice-secret')
  const bob = sessions.login('bob', 'bob-secret')
  assert.notEqual(alice.token, bob.token)
  sessions.logout(alice.token)
  assert.equal(sessions.resolve(alice.token), undefined)
  assert.equal(sessions.resolve(bob.token)?.id, 'bob')
  sessions.logout('unknown-token')
  assert.equal(sessions.resolve(bob.token)?.id, 'bob')
})

test('a role change applies to a session that is already open', () => {
  let roster = rosterOf()
  const sessions = createMemberLoginSessions({ rosterOf: () => roster })
  const opened = sessions.login('bob', 'bob-secret')
  assert.equal(sessions.resolve(opened.token).role, 'member')
  roster = updateMember(roster, 'bob', { role: 'admin' }).roster
  assert.equal(sessions.resolve(opened.token).role, 'admin')
})

test('revoking one member leaves the others signed in, and can keep one session', () => {
  const sessions = sessionsFor()
  const first = sessions.login('alice', 'alice-secret')
  const second = sessions.login('alice', 'alice-secret')
  const bob = sessions.login('bob', 'bob-secret')
  sessions.revokeMember('alice', second.token)
  assert.equal(sessions.resolve(first.token), undefined)
  assert.equal(sessions.resolve(second.token)?.id, 'alice', 'the session that set the password survives')
  assert.equal(sessions.resolve(bob.token)?.id, 'bob')
  sessions.revokeMember('bob')
  assert.equal(sessions.resolve(bob.token), undefined)
  sessions.revokeAll()
  assert.equal(sessions.size, 0)
})

test('login resolves unique display names and reports ambiguous-name on duplicates', () => {
  let roster = emptyRoster('acme')
  roster = provision(roster, 'owner')
  roster = provision(roster, 'member-u1', { name: '张伟' })
  const sessions = createMemberLoginSessions({ rosterOf: () => roster })
  const ok = sessions.login('张伟', 'member-u1-secret')
  assert.equal(ok.member.id, 'member-u1')
  assert.equal(ok.member.name, '张伟')

  roster = provision(roster, 'member-u2', { name: '张伟' })
  assert.equal(sessions.login('张伟', 'member-u1-secret').error, 'ambiguous-name')
  assert.equal(sessions.login('member-u2', 'member-u2-secret').member.id, 'member-u2')
})
