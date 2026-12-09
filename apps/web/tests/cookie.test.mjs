import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCookies, serializeCookie } from '../src/cookie.mjs'

test('a cookie header is read without inventing entries', () => {
  const jar = parseCookies('workdsh_member=abc; theme=dark; empty=; dup=first; dup=second')
  assert.equal(jar.workdsh_member, 'abc')
  assert.equal(jar.theme, 'dark')
  assert.equal(jar.empty, '')
  assert.equal(jar.dup, 'first')
  assert.deepEqual({ ...parseCookies(undefined) }, {})
  assert.deepEqual({ ...parseCookies('garbage') }, {})
  assert.equal(parseCookies('a=hello%20world').a, 'hello world')
  assert.equal(parseCookies('a=%E0%A4%A').a, '%E0%A4%A')
})

test('the member cookie is HttpOnly and scoped to the site root', () => {
  const cookie = serializeCookie('workdsh_member', 'token value', { maxAge: 60 })
  assert.match(cookie, /^workdsh_member=token%20value/)
  assert.match(cookie, /Path=\//)
  assert.match(cookie, /Max-Age=60/)
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /SameSite=Lax/)
  assert.equal(cookie.includes('Secure'), false)
  assert.match(serializeCookie('workdsh_member', '', { maxAge: 0 }), /Max-Age=0/)
})
