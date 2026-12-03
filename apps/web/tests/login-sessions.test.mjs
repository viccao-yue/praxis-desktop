import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemberLoginSessions } from '../src/login-sessions.mjs'
import { createMember, emptyRoster, updateMember } from '../src/roster.mjs'

const rosterOf = () => {
  let roster = emptyRoster('acme')
  roster = createMember(roster, { id: 'alice', secret: 'alice-secret' }).roster
  roster = createMember(roster, { id: 'bob', role: 'member', secret: 'bob-secret' }).roster
  return roster
}

const sessionsFor = (options = {}) => createMemberLoginSessions({ rosterOf, ...options })

test('a login mints an opaque token that resolves back to one member', () => {
  const sessions = sessionsFor()
  const opened = sessions.login('alice', 'alice-secret')
  assert.ok(opened.token)
  assert.equal(opened.member.id, 'alice')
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
  assert.equal(sessions.size, 0)
})

test('a suspended member is named, not silently refused', () => {
  const suspended = updateMember(rosterOf(), 'bob', { state: 'suspended' }).roster
  const sessions = createMemberLoginSessions({ rosterOf: () => suspended })
  assert.equal(sessions.login('bob', 'bob-secret').error, 'suspended')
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

test('revoking one member leaves the others signed in', () => {
  const sessions = sessionsFor()
  const alice = sessions.login('alice', 'alice-secret')
  const bob = sessions.login('bob', 'bob-secret')
  sessions.revokeMember('bob')
  assert.equal(sessions.resolve(bob.token), undefined)
  assert.equal(sessions.resolve(alice.token)?.id, 'alice')
  sessions.revokeAll()
  assert.equal(sessions.resolve(alice.token), undefined)
  assert.equal(sessions.size, 0)
})
