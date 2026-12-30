/**
 * The control plane, exercised through a real listening front door.
 *
 * Nothing here is mocked at the level that matters: a real roster document, a real
 * credential store, real cookies, real HTTP. Only the member Host is a stand-in —
 * an origin that echoes what reached it — so a test can assert the thing that
 * actually matters about the design: **a refused request never reaches a Host**.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adminConsoleScript } from '../src/admin-console.mjs'
import { createAuditLog } from '../src/audit.mjs'
import { bootstrapPending, readBootstrap, seedOwner } from '../src/bootstrap.mjs'
import { instanceLayout } from '../src/instance.mjs'
import { createMemberLoginSessions } from '../src/login-sessions.mjs'
import { readRoster } from '../src/roster.mjs'
import { createFrontDoor } from '../src/server.mjs'
import { emptyCredentials, readCredentials, readModelPolicy, writeCredentials } from 'workdsh-instance'

const workspace = () => mkdtempSync(join(tmpdir(), 'workdsh-control-'))

const listen = server =>
  new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)))

/**
 * Start one instance with a stand-in member Host.
 *
 * `seen` records every request that reached the Host, which is how "the refusal
 * happened here, not there" is proven rather than assumed.
 *
 * The roster is seeded by `seedOwner`, the same call the start script makes, so
 * these tests walk the first-run path a deployment walks.
 */
async function startInstance(options = {}) {
  const root = workspace()
  const layout = instanceLayout(root)
  mkdirSync(layout.root, { recursive: true })
  writeCredentials(layout.credentialsFile, emptyCredentials())
  const audit = createAuditLog(layout)
  // Seed *after* the audit log exists: the first run is an auditable event.
  const bootstrap = options.seed === false ? undefined : seedOwner(layout, { record: audit.record })

  const seen = []
  const host = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      seen.push({ method: request.method, url: request.url, cookie: request.headers.cookie, body })
      if (request.url === '/html') {
        const page = '<!doctype html><html><body><div id="app"></div></body></html>'
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(page) })
        response.end(page)
        return
      }
      const text = JSON.stringify({ reachedHost: true, path: request.url, echo: body })
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
      response.end(text)
    })
  })
  const hostOrigin = await listen(host)
  const hostPort = Number(new URL(hostOrigin).port)

  const stopped = []
  const warmed = []
  let invalidateCount = 0
  let hostReady = options.hostReady !== false
  let hostPhase = hostReady ? 'ready' : 'stopped'
  let activeHosts = options.activeHosts ?? []
  const supervisor = {
    ensure: async memberId => ({ port: hostPort, cookie: `dsh-host=${memberId}`, release: () => {} }),
    stop: memberId => stopped.push(memberId),
    shutdown: () => {},
    invalidate: () => {
      invalidateCount += 1
      return activeHosts.filter(h => h.ready).length
    },
    ...(options.bootGate === true
      ? {
          isReady: () => hostReady,
          warmup: memberId => {
            warmed.push(memberId)
            return Promise.resolve(true)
          },
          memberState: memberId => {
            const row = activeHosts.find(h => h.member === memberId)
            return { phase: hostPhase, ...(row?.port ? { port: row.port } : {}), ...(row?.revision ? { revision: row.revision } : {}) }
          },
        }
      : {}),
    status: () => activeHosts,
    revision: () => 'test',
  }

  const sessions = createMemberLoginSessions({ rosterOf: () => readRoster(layout) })
  const door = createFrontDoor({
    layout,
    sessions,
    supervisor,
    audit,
    ...(options.secureCookie === undefined ? {} : { secureCookie: options.secureCookie }),
  })
  const origin = await listen(door)

  return {
    root,
    layout,
    origin,
    seen,
    stopped,
    warmed,
    setHostState: (next) => {
      if (next.ready !== undefined) hostReady = next.ready
      if (next.phase !== undefined) hostPhase = next.phase
      if (next.activeHosts !== undefined) activeHosts = next.activeHosts
    },
    getInvalidateCount: () => invalidateCount,
    bootstrap,
    async close() {
      await new Promise(resolve => door.close(resolve))
      await new Promise(resolve => host.close(resolve))
      rmSync(root, { recursive: true, force: true })
    },
  }
}

/** A cookie-carrying client that never follows a redirect. */
function client(origin) {
  const jar = new Map()
  const cookieHeader = () => [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  const absorb = response => {
    for (const entry of response.headers.getSetCookie?.() ?? []) {
      const [pair] = entry.split(';')
      const index = pair.indexOf('=')
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      if (value === '') jar.delete(name)
      else jar.set(name, value)
    }
  }
  const call = async (method, path, body) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(jar.size > 0 ? { cookie: cookieHeader() } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    absorb(response)
    const type = response.headers.get('content-type') ?? ''
    const payload = type.includes('application/json') ? await response.json() : await response.text()
    return { status: response.status, body: payload, headers: response.headers }
  }
  return {
    get: path => call('GET', path),
    post: (path, body) => call('POST', path, body ?? {}),
    patch: (path, body) => call('PATCH', path, body ?? {}),
    put: (path, body) => call('PUT', path, body ?? {}),
    del: (path, body) => call('DELETE', path, body),
    /** The raw cookie header, for a probe that is not fetch (a WebSocket upgrade). */
    cookieHeader,
    /** One official RPC in the transport's own envelope, as a browser sends it. */
    rpc: (endpoint, args) =>
      call('POST', `/api/${endpoint}`, {
        type: 'client-request',
        rpcId: 'test',
        method: endpoint,
        payload: { args },
      }),
    clear: () => jar.clear(),
  }
}

/**
 * Ask the door for a WebSocket upgrade and report what came back.
 *
 * `101` means the door let it through, a status means the door answered itself,
 * and `'reset'` means the door forwarded it to a Host that does not speak
 * WebSocket — which is all this test's stand-in can do.
 */
function upgradeStatus(origin, cookie) {
  const { hostname, port } = new URL(origin)
  return new Promise(resolve => {
    const request = httpRequest({
      host: hostname,
      port: Number(port),
      path: '/api/remote.mux',
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        cookie,
      },
    })
    request.on('response', response => {
      response.resume()
      resolve(response.statusCode)
    })
    request.on('upgrade', (response, socket) => {
      socket.destroy()
      resolve(101)
    })
    request.on('error', () => resolve('reset'))
    request.end()
  })
}

const OWNER_PASSWORD = 'owner-secret'

/**
 * Walk the real activation path: sign in with the one-time password, land on the
 * password page, set a password.
 *
 * Nothing here shortcuts to "the account already has a password" — the flow is
 * what is being tested, so the helper is used by every test that needs a signed-in
 * account.
 */
async function setPassword(browser, memberId, otp, password) {
  const opened = await browser.post('/login', { memberId, secret: otp })
  assert.equal(opened.status, 200, `${memberId} signs in with its one-time password`)
  assert.equal(opened.body.redirect, '/password', `${memberId} is sent to the password page first`)
  const changed = await browser.post('/password', { secret: password })
  assert.equal(changed.status, 200, `${memberId} sets a password`)
  assert.equal(changed.body.pendingActivation, false)
  return changed
}

/** An instance with one owner and one member, both activated and signed in. */
async function bootstrapped() {
  const instance = await startInstance()
  const owner = client(instance.origin)
  await setPassword(owner, instance.bootstrap.member, instance.bootstrap.otp, OWNER_PASSWORD)
  const carol = await addMember(instance, owner, 'carol', 'member', 'carol-secret')
  return { ...instance, owner, carol }
}

/** Add a member through the API and activate them, returning a signed-in client. */
async function addMember(instance, actor, id, role, password = `${id}-secret`) {
  const added = await actor.post('/admin/members', role === undefined ? { id } : { id, role })
  assert.equal(added.status, 201, `adding ${id}`)
  const browser = client(instance.origin)
  await setPassword(browser, id, added.body.oneTimePassword, password)
  return browser
}

test('a brand-new instance is seeded by the process, and a page cannot claim ownership', async () => {
  const instance = await startInstance()
  const browser = client(instance.origin)
  try {
    // The console seeded the owner before the door ever listened.
    const roster = readRoster(instance.layout)
    assert.equal(roster.members.length, 1)
    assert.equal(roster.members[0].id, 'owner')
    assert.equal(roster.members[0].role, 'owner')
    assert.equal(roster.members[0].otp !== undefined, true, 'the owner is pending, not pre-passwored')
    assert.equal(JSON.stringify(roster).includes(instance.bootstrap.otp.replace(/-/g, '')), false, 'the plaintext is never stored')
    assert.equal(readBootstrap(instance.layout)?.otp, instance.bootstrap.otp, 'and it is on disk for the operator')

    // There is no page that hands out ownership any more.
    const setup = await browser.get('/setup')
    assert.equal(setup.status, 302)
    assert.equal(setup.headers.get('location'), '/login')
    assert.equal((await browser.post('/setup', { id: 'second' })).status, 404)

    // The one-time password gets them in, and only as far as the password page.
    const opened = await browser.post('/login', { memberId: 'owner', secret: instance.bootstrap.otp })
    assert.equal(opened.status, 200)
    assert.equal(opened.body.redirect, '/password')
    const blocked = await browser.get('/admin')
    assert.equal(blocked.status, 302)
    assert.equal(blocked.headers.get('location'), '/password')
    const api = await browser.post('/api/session/list', {})
    assert.equal(api.status, 403)
    assert.equal(api.body.error, 'password-change-required')
    assert.deepEqual(instance.seen, [], 'a pending account never even starts a Host')

    const page = await browser.get('/password')
    assert.equal(page.status, 200)
    assert.match(page.body, /设定你自己的密码/)

    const set = await browser.post('/password', { secret: OWNER_PASSWORD })
    assert.equal(set.status, 200)
    assert.equal(set.body.redirect, '/admin')
    assert.equal(bootstrapPending(instance.layout), false, 'the seeded credential is spent and deleted')
    // The same one-time password opens nothing now.
    const stale = await client(instance.origin).post('/login', { memberId: 'owner', secret: instance.bootstrap.otp })
    assert.equal(stale.status, 401)
    // And the session that set the password is still signed in.
    assert.equal((await browser.get('/admin')).status, 200)
  } finally {
    await instance.close()
  }
})

test('an instance with no owner refuses to serve and says how to get one', async () => {
  const instance = await startInstance({ seed: false })
  try {
    const response = await client(instance.origin).get('/')
    assert.equal(response.status, 503)
    assert.match(String(response.body), /组织尚未初始化/)
    assert.match(String(response.body), /rotate-owner-otp/)
    const health = await client(instance.origin).get('/health')
    assert.equal(health.status, 200)
    assert.equal(health.body.initialized, false)
    const login = await client(instance.origin).get('/login')
    assert.equal(login.status, 503, 'a login page without an account to log in as is a lie')
  } finally {
    await instance.close()
  }
})

test('a browser without a cookie is sent to the login page; the client API is told 401', async () => {
  const instance = await startInstance()
  const browser = client(instance.origin)
  try {
    await setPassword(browser, instance.bootstrap.member, instance.bootstrap.otp, OWNER_PASSWORD)
    browser.clear()
    // A page wants the login page, not a notice saying a login is needed.
    const page = await browser.get('/')
    assert.equal(page.status, 302)
    assert.equal(page.headers.get('location'), '/login')
    // The client API needs an answer it can carry, not a redirect.
    const api = await browser.post('/api/session/list', {})
    assert.equal(api.status, 401)
    assert.equal(api.body.error, 'not-signed-in')
    assert.deepEqual(instance.seen, [], 'nothing anonymous may reach a Host')
  } finally {
    await instance.close()
  }
})

test('a member signs in with the password they set, and keeps their own session', async () => {
  const instance = await bootstrapped()
  try {
    assert.equal((await instance.carol.post('/login', { memberId: 'carol', secret: 'wrong-secret' })).status, 401)
    const opened = await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    assert.equal(opened.status, 200)
    assert.equal(opened.body.member.role, 'member')

    const who = await instance.carol.get('/whoami')
    assert.equal(who.status, 200)
    assert.equal(who.body.member.id, 'carol')
    assert.equal(who.body.member.role, 'member')
  } finally {
    await instance.close()
  }
})

test('the roster list is open to everyone, the console is not', async () => {
  const instance = await bootstrapped()
  try {
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    const members = await instance.carol.get('/admin/members')
    assert.equal(members.status, 403)
    assert.equal(members.body.error, 'role-forbidden')

    const console_ = await instance.carol.get('/admin')
    assert.equal(console_.status, 403)
    const api = await instance.carol.post('/admin/members', { id: 'mallory', secret: 'mallory-secret' })
    assert.equal(api.status, 403)
    assert.equal(api.body.error, 'role-forbidden')

    const roster = readRoster(instance.layout)
    assert.deepEqual(roster.members.map(member => member.id), ['owner', 'carol'])
  } finally {
    await instance.close()
  }
})

test('a member keeps their own settings and loses the organization\'s', async () => {
  const instance = await bootstrapped()
  try {
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })

    // The organization owns the provider configuration and the default model.
    for (const ns of ['llm-pi-ai', 'agent-default-model', 'credentials']) {
      const response = await instance.carol.rpc('settings/mutate', { ns, ops: [{ op: 'set', path: ['x'], value: 1 }] })
      assert.equal(response.status, 403, ns)
      assert.equal(response.body.error, 'forbidden-endpoint', ns)
    }
    // A write the door cannot attribute is not a member's to make.
    const unattributable = await instance.carol.rpc('settings/mutate', { ops: [] })
    assert.equal(unattributable.status, 403)
    assert.equal(unattributable.body.error, 'forbidden-endpoint')

    // Their own preferences are theirs, and the body survives the door.
    const own = await instance.carol.rpc('settings/mutate', { ns: 'ui-theme', ops: [{ op: 'set', path: ['mode'], value: 'dark' }] })
    assert.equal(own.status, 200)
    assert.equal(own.body.reachedHost, true)
    const forwarded = JSON.parse(own.body.echo)
    assert.deepEqual(forwarded.payload.args, { ns: 'ui-theme', ops: [{ op: 'set', path: ['mode'], value: 'dark' }] })

    assert.deepEqual(
      instance.seen.map(entry => entry.url),
      ['/api/settings/mutate'],
      'only the member\'s own settings write reached the Host',
    )
  } finally {
    await instance.close()
  }
})

test('a member may never reach the organization-owned model and credential surfaces', async () => {
  const instance = await bootstrapped()
  try {
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    for (const [endpoint, args] of [
      ['credentials/set', { ref: 'DEEPSEEK_API_KEY', value: 'sk-stolen' }],
      ['credentials/unset', { ref: 'DEEPSEEK_API_KEY' }],
      ['dynamicCordisRunner/invoke', {}],
      ['account/signOut', {}],
      ['llm/listConfigurableProviders', {}],
    ]) {
      const response = await instance.carol.rpc(endpoint, args)
      assert.equal(response.status, 403, endpoint)
      assert.equal(response.body.error, 'forbidden-endpoint', endpoint)
      assert.equal(response.body.endpoint, endpoint)
    }
    assert.deepEqual(instance.seen, [], 'a refused call must not reach the Host')
    const credentials = readCredentials(instance.layout.credentialsFile)
    assert.deepEqual(credentials.refs, {})

    // Plugins are the exception on purpose: one shared profile means one composition,
    // and the official plugin page and market are how anybody changes it
    // (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`).
    for (const endpoint of ['pluginManager/installBundle', 'pluginMarket/search']) {
      const response = await instance.carol.rpc(endpoint, {})
      assert.equal(response.status, 200, endpoint)
      assert.equal(response.body.reachedHost, true, endpoint)
    }
    const before = instance.seen.length
    assert.ok(instance.seen.some(entry => entry.url === '/api/pluginManager/installBundle'))

    // Reading whether a key is configured changes nothing and is how the official
    // interface renders; the write is what the door refuses.
    const described = await instance.carol.rpc('credentials/describe', { refs: ['DEEPSEEK_API_KEY'] })
    assert.equal(described.status, 200)
    assert.equal(described.body.reachedHost, true)

    // The rest of the interface keeps working: reads and session calls go through.
    const list = await instance.carol.rpc('session/list', {})
    assert.equal(list.status, 200)
    assert.equal(list.body.reachedHost, true)
    const read = await instance.carol.rpc('settings/describe', {})
    assert.equal(read.status, 200)
    assert.equal(instance.seen.length, before + 3)
  } finally {
    await instance.close()
  }
})

test('an administrator reaches what a member lost, and the same organization walls', async () => {
  const instance = await bootstrapped()
  try {
    // Administrator-only surfaces stay with the administrator.
    const inventory = await instance.owner.rpc('dynamicCordisRunner/inventory', {})
    assert.equal(inventory.status, 200)
    assert.equal(inventory.body.reachedHost, true)

    // What belongs to the instance control plane is closed to every role: there
    // must be exactly one place to configure a model.
    for (const endpoint of ['credentials/set', 'llm/listConfigurableProviders']) {
      const response = await instance.owner.rpc(endpoint, {})
      assert.equal(response.status, 403, endpoint)
      assert.equal(response.body.error, 'forbidden-endpoint', endpoint)
    }
    // Plugins reach the Host for the owner as well.
    const installed = await instance.owner.rpc('pluginManager/installBundle', {})
    assert.equal(installed.status, 200)
    assert.equal(installed.body.reachedHost, true)
    // And a personal preference is still nobody else's business.
    const own = await instance.owner.rpc('settings/mutate', { ns: 'ui-theme', ops: [] })
    assert.equal(own.status, 200)
  } finally {
    await instance.close()
  }
})

test('the hierarchy refuses self, peers and juniors alike', async () => {
  const instance = await bootstrapped()
  try {
    const dave = await addMember(instance, instance.owner, 'dave', 'admin', 'dave-secret')

    const self = await instance.owner.patch('/admin/members/owner', { role: 'member' })
    assert.equal(self.status, 409)
    assert.equal(self.body.error, 'self-action-forbidden')

    const peer = await dave.patch('/admin/members/dave', { role: 'member' })
    assert.equal(peer.status, 409)
    assert.equal(peer.body.error, 'self-action-forbidden')

    const crossAdmin = await dave.patch('/admin/members/carol', { role: 'admin' })
    assert.equal(crossAdmin.status, 200)
    const nowPeer = await dave.patch('/admin/members/carol', { state: 'suspended' })
    assert.equal(nowPeer.status, 409)
    assert.equal(nowPeer.body.error, 'peer-action-forbidden')

    const ontoOwner = await dave.patch('/admin/members/owner', { state: 'suspended' })
    assert.equal(ontoOwner.status, 409)
    assert.equal(ontoOwner.body.error, 'peer-action-forbidden')

    const promoteSelf = await dave.patch('/admin/members/dave', { role: 'owner' })
    assert.equal(promoteSelf.status, 409)
  } finally {
    await instance.close()
  }
})

test('a member is not manageable by a plain member', async () => {
  const instance = await bootstrapped()
  try {
    const dave = await addMember(instance, instance.owner, 'dave', 'member', 'dave-secret')
    const attempt = await dave.patch('/admin/members/carol', { state: 'suspended' })
    assert.equal(attempt.status, 403)
    assert.equal(attempt.body.error, 'role-forbidden')
  } finally {
    await instance.close()
  }
})

test('suspension ends the process, refuses the cookie, and refuses a new login', async () => {
  const instance = await bootstrapped()
  try {
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    assert.equal((await instance.carol.post('/api/session/list', {})).status, 200)

    const suspended = await instance.owner.patch('/admin/members/carol', { state: 'suspended' })
    assert.equal(suspended.status, 200)
    assert.deepEqual(instance.stopped, ['carol'])

    const again = await instance.carol.post('/api/session/list', {})
    assert.equal(again.status, 403)
    assert.equal(again.body.error, 'suspended')

    const relogin = await client(instance.origin).post('/login', { memberId: 'carol', secret: 'carol-secret' })
    assert.equal(relogin.status, 403)
    assert.equal(relogin.body.error, 'suspended')

    // The home survives; only the access did not.
    const roster = readRoster(instance.layout)
    assert.equal(roster.members.find(member => member.id === 'carol').state, 'suspended')
  } finally {
    await instance.close()
  }
})

test('deleting needs a suspension, and a re-issued password signs the member out', async () => {
  const instance = await bootstrapped()
  try {
    const early = await instance.owner.del('/admin/members/carol')
    assert.equal(early.status, 409)
    assert.equal(early.body.error, 'conflict')

    await instance.owner.patch('/admin/members/carol', { state: 'suspended' })
    const deleted = await instance.owner.del('/admin/members/carol')
    assert.equal(deleted.status, 200)

    const dave = await addMember(instance, instance.owner, 'dave', 'member', 'dave-secret')
    assert.equal((await dave.get('/whoami')).status, 200)

    // Re-issuing destroys the password instead of adding a second way in.
    const issued = await instance.owner.post('/admin/members/dave/otp')
    assert.equal(issued.status, 200)
    assert.equal(issued.body.sessionsEnded, true)
    assert.match(issued.body.oneTimePassword, /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/)
    assert.equal(issued.body.member.pendingActivation, true)
    assert.equal((await dave.get('/whoami')).status, 401, 'the old session is gone')
    assert.equal(
      (await client(instance.origin).post('/login', { memberId: 'dave', secret: 'dave-secret' })).status,
      401,
      'and the old password with it',
    )
    const refreshed = client(instance.origin)
    const reopened = await refreshed.post('/login', { memberId: 'dave', secret: issued.body.oneTimePassword })
    assert.equal(reopened.status, 200)
    assert.equal(reopened.body.redirect, '/password', 'a re-issued account must set a password again')
    // The one-time password never comes back through the roster.
    assert.equal(JSON.stringify((await instance.owner.get('/admin/members')).body).includes(issued.body.oneTimePassword), false)
  } finally {
    await instance.close()
  }
})

test('ownership moves by transfer and the old owner loses the owner-only routes', async () => {
  const instance = await bootstrapped()
  try {
    const dave = await addMember(instance, instance.owner, 'dave', 'admin', 'dave-secret')

    const refused = await dave.post('/admin/ownership', { memberId: 'dave' })
    assert.equal(refused.status, 403)
    assert.equal(refused.body.error, 'role-forbidden')

    const transferred = await instance.owner.post('/admin/ownership', { memberId: 'dave' })
    assert.equal(transferred.status, 200)
    assert.equal(transferred.body.owner, 'dave')
    assert.equal(transferred.body.self.role, 'admin')

    // The old owner is an admin now, so the owner-only route is closed to them.
    const again = await instance.owner.post('/admin/ownership', { memberId: 'owner' })
    assert.equal(again.status, 403)
    assert.equal(again.body.error, 'role-forbidden')

    const forward = await dave.post('/admin/ownership', { memberId: 'owner' })
    assert.equal(forward.status, 200)
    assert.equal(forward.body.owner, 'owner')
    assert.equal(readRoster(instance.layout).members.filter(member => member.role === 'owner').length, 1)
  } finally {
    await instance.close()
  }
})

test('the model policy is an organization decision, and the key never echoes back', async () => {
  const instance = await bootstrapped()
  try {
    const empty = await instance.owner.get('/admin/models')
    assert.equal(empty.status, 200)
    assert.deepEqual(empty.body.providers, [])

    const written = await instance.owner.put('/admin/models', {
      providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } },
      defaultModel: { provider: 'deepseek', model: 'deepseek-flash' },
    })
    assert.equal(written.status, 200)
    assert.equal(written.body.providers.length, 1)
    assert.equal(written.body.providers[0].credentialSet, false)
    assert.equal(readModelPolicy(instance.layout.modelsFile).defaultModel.model, 'deepseek-flash')

    const key = await instance.owner.put('/admin/models/credential', { route: 'deepseek', secret: 'sk-organization' })
    assert.equal(key.status, 200)
    assert.equal(key.body.providers[0].credentialSet, true)
    assert.equal(JSON.stringify(key.body).includes('sk-organization'), false, 'a key must never leave the store')
    assert.equal(readCredentials(instance.layout.credentialsFile).refs.DEEPSEEK_API_KEY, 'sk-organization')

    const unknown = await instance.owner.put('/admin/models/credential', { route: 'nobody', secret: 'x' })
    assert.equal(unknown.status, 404)

    const invalid = await instance.owner.put('/admin/models', { providers: { 'bad route': {} } })
    assert.equal(invalid.status, 400)

    const cleared = await instance.owner.del('/admin/models/credential?route=deepseek')
    assert.equal(cleared.status, 200)
    assert.equal(cleared.body.providers[0].credentialSet, false)
  } finally {
    await instance.close()
  }
})

test('a built-in route may override only its endpoint, and a custom route must describe itself', async () => {
  const instance = await bootstrapped()
  try {
    // 预设 + 覆写 baseURL + 列出模型：协议由目录给，管理员只换地址。
    // 这条以前被「有 baseURL 就必须给 api」的规则拒掉。
    const preset = await instance.owner.put('/admin/models', {
      providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: 'https://gw.internal/v1', models: [{ id: 'deepseek-flash' }] } },
    })
    assert.equal(preset.status, 200)
    const deepseek = preset.body.providers.find(provider => provider.route === 'deepseek')
    assert.ok(deepseek.catalog.modelCount > 0, 'the console needs the catalog facts to describe a preset route')

    // 自定义路由：缺协议、缺 baseURL 都是 400，两个都给了才 200。
    const noApi = await instance.owner.put('/admin/models', {
      providers: { 'my-gw': { apiKeyEnv: 'LLM_MY_GW_API_KEY', baseURL: 'https://gw.internal/v1' } },
    })
    assert.equal(noApi.status, 400)
    assert.match(noApi.body.message, /API 类型/u)

    const noBase = await instance.owner.put('/admin/models', {
      providers: { 'my-gw': { apiKeyEnv: 'LLM_MY_GW_API_KEY', api: 'openai-completions' } },
    })
    assert.equal(noBase.status, 400)
    assert.match(noBase.body.message, /baseURL/u)

    const custom = await instance.owner.put('/admin/models', {
      providers: {
        'my-gw': { apiKeyEnv: 'LLM_MY_GW_API_KEY', api: 'openai-completions', baseURL: 'https://gw.internal/v1', models: [{ id: 'internal-large' }] },
      },
    })
    assert.equal(custom.status, 200)
    assert.equal(custom.body.providers.find(provider => provider.route === 'my-gw').catalog, null)

    // 自定义模式复用内置 ID：等同覆写内置路由，仍然合法。
    const override = await instance.owner.put('/admin/models', {
      providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY', api: 'openai-completions', baseURL: 'https://gw.internal/openai' } },
    })
    assert.equal(override.status, 200)
    assert.notEqual(override.body.providers.find(provider => provider.route === 'openai').catalog, null)
  } finally {
    await instance.close()
  }
})

test('the provider catalog is an administrator read', async () => {
  const instance = await bootstrapped()
  try {
    const catalog = await instance.owner.get('/admin/model-catalog')
    assert.equal(catalog.status, 200)
    assert.ok(Object.keys(catalog.body.providers).length >= 40, 'the console\'s preset picker needs the built-in catalog')
    assert.ok(catalog.body.providers.deepseek.baseURLs.includes('https://api.deepseek.com'))

    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    assert.equal((await instance.carol.get('/admin/model-catalog')).status, 403)
  } finally {
    await instance.close()
  }
})

test('a member cannot read or write the organization model policy', async () => {
  const instance = await bootstrapped()
  try {
    await instance.owner.put('/admin/models', { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } } })
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    assert.equal((await instance.carol.get('/admin/models')).status, 403)
    assert.equal((await instance.carol.put('/admin/models', { providers: {} })).status, 403)
    assert.equal((await instance.carol.put('/admin/models/credential', { route: 'deepseek', secret: 'x' })).status, 403)
  } finally {
    await instance.close()
  }
})

test('tri-state capabilities control optional bundles and feature packs with admin-only access', async () => {
  const instance = await bootstrapped()
  try {
    const before = await instance.owner.get('/admin/capabilities')
    assert.equal(before.status, 200)
    // Default-disabled bundles stay off out of the box; default-on bundles are active.
    assert.equal(before.body.effective.bundles.includes('dsh-comfyui'), false)
    assert.equal(before.body.effective.bundles.includes('workdsh-plugin-experts'), false)
    assert.equal(before.body.effective.bundles.includes('dsh-context'), true)
    assert.ok(before.body.switchable.includes('dsh-comfyui'))
    assert.ok(before.body.switchable.includes('workdsh-plugin-experts'))
    assert.equal(before.body.featurePacks.every(pack => pack.enabled === false), true)
    assert.equal(before.body.recorded.dshVersion, before.body.effective.dshVersion)
    assert.deepEqual(before.body.drift, [])

    // Admin enables default-off product bundle & optional feature pack via tri-state overrides.
    const enabled = await instance.owner.put('/admin/capabilities', {
      bundleOverrides: { 'workdsh-plugin-experts': 'enabled', 'dsh-context': 'disabled' },
      featureOverrides: { 'changqingyun-presets': 'enabled' },
    })
    assert.equal(enabled.status, 200)
    assert.equal(enabled.body.effective.bundles.includes('workdsh-plugin-experts'), true)
    assert.equal(enabled.body.effective.bundles.includes('dsh-context'), false)
    assert.deepEqual(enabled.body.drift, ['dsh-context'])
    assert.equal(readRoster(instance.layout).bundleOverrides['workdsh-plugin-experts'], 'enabled')
    assert.equal(readRoster(instance.layout).featureOverrides['changqingyun-presets'], 'enabled')
    assert.equal(enabled.body.featurePacks.find(p => p.id === 'changqingyun-presets').enabled, true)

    // Resetting restores factory defaults cleanly.
    const reset = await instance.owner.put('/admin/capabilities', { resetDefaults: true })
    assert.equal(reset.status, 200)
    assert.equal(reset.body.effective.bundles.includes('workdsh-plugin-experts'), false)
    assert.equal(reset.body.effective.bundles.includes('dsh-context'), true)
    assert.equal(reset.body.featurePacks.every(pack => pack.enabled === false), true)

    // Legacy `{ disabledBundles }` shape still works for backward compatibility.
    const legacy = await instance.owner.put('/admin/capabilities', { disabledBundles: ['dsh-comfyui'] })
    assert.equal(legacy.status, 200)
    assert.equal(legacy.body.effective.bundles.includes('dsh-comfyui'), false)
    assert.equal(readRoster(instance.layout).disabledBundles.includes('dsh-comfyui'), true)

    // Mandatory official & core product bundles cannot be switched off.
    assert.equal((await instance.owner.put('/admin/capabilities', { bundleOverrides: { '@deepseek-ai/dsh-base': 'disabled' } })).status, 400)
    assert.equal((await instance.owner.put('/admin/capabilities', { bundleOverrides: { 'workdsh-plugin-assets': 'disabled' } })).status, 400)
    assert.equal((await instance.owner.put('/admin/capabilities', { featureOverrides: { 'unknown-pack': 'enabled' } })).status, 400)
    assert.equal((await instance.owner.put('/admin/capabilities', { disabledBundles: ['not-a-package'] })).status, 400)

    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    assert.equal((await instance.carol.get('/admin/capabilities')).status, 403)
    assert.equal((await instance.carol.put('/admin/capabilities', { resetDefaults: true })).status, 403)

    // The console is a client of this API, so the panel has to be in the page it serves.
    const consolePage = await instance.owner.get('/admin')
    assert.equal(consolePage.status, 200)
    assert.match(consolePage.body, /data-tab="capabilities"/)
    assert.match(consolePage.body, /id="capabilityRows"/)
    assert.match(consolePage.body, /id="capabilityReset"/)
  } finally {
    await instance.close()
  }
})

test('every administrative action leaves an audit trail without secrets', async () => {
  const instance = await bootstrapped()
  try {
    await instance.owner.put('/admin/models', { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } } })
    await instance.owner.put('/admin/models/credential', { route: 'deepseek', secret: 'sk-never-logged' })
    const trail = await instance.owner.get('/admin/audit?limit=50')
    assert.equal(trail.status, 200)
    const actions = trail.body.entries.map(entry => entry.action)
    for (const expected of ['organization.bootstrap', 'member.create', 'member.otp.issue', 'model.policy', 'model.credential.set']) {
      assert.ok(actions.includes(expected), expected)
    }
    const text = readFileSync(instance.layout.auditFile, 'utf8')
    assert.equal(text.includes('sk-never-logged'), false)
    assert.equal(text.includes('owner-secret'), false)
    assert.equal(text.includes(instance.bootstrap.otp.replace(/-/g, '')), false, 'a one-time password is never audited')
  } finally {
    await instance.close()
  }
})

test('every page this door serves carries a script that parses', async () => {
  const instance = await startInstance()
  try {
    const scripts = html => [...String(html).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1])

    const login = await client(instance.origin).get('/login')
    assert.equal(login.status, 200)
    for (const source of scripts(login.body)) assert.doesNotThrow(() => new Function(source))

    const browser = client(instance.origin)
    const reopened = await browser.post('/login', { memberId: instance.bootstrap.member, secret: instance.bootstrap.otp })
    assert.equal(reopened.status, 200)
    const password = await browser.get('/password')
    assert.equal(password.status, 200)
    for (const source of scripts(password.body)) assert.doesNotThrow(() => new Function(source))

    await browser.post('/password', { secret: OWNER_PASSWORD })
    const console_ = await browser.get('/admin')
    assert.equal(console_.status, 200)
    assert.match(console_.body, /组织管理/)
    for (const source of scripts(console_.body)) assert.doesNotThrow(() => new Function(source))
    // The console renders from the API only; it must never receive a hash.
    assert.equal(console_.body.includes('scrypt'), false)
  } finally {
    await instance.close()
  }
})

test('an account name is validated instead of a display name being escaped', async () => {
  const instance = await startInstance()
  try {
    const owner = client(instance.origin)
    await setPassword(owner, instance.bootstrap.member, instance.bootstrap.otp, OWNER_PASSWORD)

    // There is one field, and it is a path segment: hostile markup cannot be a name
    // at all, which is a stronger answer than escaping it later.
    for (const bad of ['<img src=x onerror=alert(1)>', '小陈', 'Zhang San', 'a/b']) {
      const created = await owner.post('/admin/members', { id: bad })
      assert.equal(created.status, 400, String(bad))
      assert.equal(created.body.error, 'invalid-input')
    }
    const accepted = await owner.post('/admin/members', { id: 'XiaoChen' })
    assert.equal(accepted.status, 201)
    assert.equal(accepted.body.member.id, 'xiaochen', 'normalized on the way in')
    assert.equal((await owner.post('/admin/members', { id: 'mallory' })).status, 201)

    // The login page names nobody: it does not list accounts at all.
    const login = await client(instance.origin).get('/login')
    assert.equal(login.status, 200)
    assert.equal(String(login.body).includes('mallory'), false, 'the login page must not enumerate accounts')
    assert.equal(/<select|<option/.test(String(login.body)), false)
    assert.match(String(login.body), /name="memberId"/, 'the account is typed, not chosen from a list')

    // The console renders its table from the API and its header from the signed-in
    // member, so a new account arrives there as data, never as markup.
    const consolePage = await owner.get('/admin')
    assert.equal(consolePage.status, 200)
    assert.equal(String(consolePage.body).includes('<img'), false)
  } finally {
    await instance.close()
  }
})

test('a pending account cannot open the live channel either', async () => {
  const instance = await bootstrapped()
  try {
    const added = await instance.owner.post('/admin/members', { id: 'xiao' })
    assert.equal(added.status, 201)
    const pending = client(instance.origin)
    const opened = await pending.post('/login', { memberId: 'xiao', secret: added.body.oneTimePassword })
    assert.equal(opened.status, 200)
    assert.equal(opened.body.redirect, '/password')
    // A stream is a way in too: the door refuses the upgrade, not just the page.
    assert.equal(await upgradeStatus(instance.origin, pending.cookieHeader()), 403)
    assert.deepEqual(instance.seen, [], 'a refused upgrade never reaches a Host')
    // Once the password exists the same session is let through the gate (the
    // stand-in Host in this test does not answer WebSocket, which is not the point).
    await pending.post('/password', { secret: 'xiao-password' })
    assert.notEqual(await upgradeStatus(instance.origin, pending.cookieHeader()), 403)
  } finally {
    await instance.close()
  }
})

test('the forwarded page is the Host\'s own document, byte for byte, for every role', async () => {
  const instance = await bootstrapped()
  try {
    const served = '<!doctype html><html><body><div id="app"></div></body></html>'
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    const page = await instance.carol.get('/html')
    assert.equal(page.status, 200)
    // Identity, the console and the way out are all client-plugin slots now, so the
    // door authors nothing: the bytes a member gets are the bytes the Host sent.
    assert.equal(String(page.body), served)
    assert.equal(String(page.body).includes('workdsh-identity'), false)

    await instance.owner.post('/login', { memberId: 'owner', secret: 'owner-secret' }).catch(() => {})
    const ownerPage = await instance.owner.get('/html')
    assert.equal(String(ownerPage.body), served, 'an administrator gets no spliced markup either')
  } finally {
    await instance.close()
  }
})

test('signing out from the badge lands on the login page', async () => {
  const instance = await bootstrapped()
  try {
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    // The badge is a plain form post, so the answer must move a browser onward.
    const out = await instance.carol.post('/logout')
    assert.equal(out.status, 303)
    assert.equal(out.headers.get('location'), '/login')
    assert.equal((await instance.carol.get('/whoami')).status, 401)
  } finally {
    await instance.close()
  }
})

test('a member can sign out and their cookie stops working', async () => {
  const instance = await bootstrapped()
  try {
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    assert.equal((await instance.carol.get('/whoami')).status, 200)
    const out = await instance.carol.post('/logout')
    assert.equal(out.status, 303, 'a browser is moved onward; the client API would get JSON instead')
    assert.equal((await instance.carol.get('/whoami')).status, 401)
  } finally {
    await instance.close()
  }
})

// ---- the plugin ops surface -------------------------------------------------
// One shared composition means one place to look at it and three ways to recover.
// Installing stays DSH's business; these routes only observe, snapshot, roll back
// and rotate (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`).

test('the plugin ops surface is an administrator surface', async () => {
  const instance = await bootstrapped()
  try {
    await instance.carol.post('/login', { memberId: 'carol', secret: 'carol-secret' })
    for (const [method, path] of [
      ['GET', '/admin/plugins'],
      ['POST', '/admin/plugins/snapshot'],
      ['POST', '/admin/plugins/rollback'],
      ['POST', '/admin/plugins/rotate'],
      ['DELETE', '/admin/plugins/breaker'],
    ]) {
      const answer = method === 'GET'
        ? await instance.carol.get(path)
        : method === 'DELETE' ? await instance.carol.del(path) : await instance.carol.post(path, {})
      assert.equal(answer.status, 403, `${method} ${path}`)
      assert.equal(answer.body.error, 'role-forbidden', `${method} ${path}`)
    }
    assert.deepEqual(instance.seen, [], 'a member never reaches a Host through the ops surface')
  } finally {
    await instance.close()
  }
})

test('the ops surface reports the composition, the members and the snapshots', async () => {
  const instance = await bootstrapped()
  try {
    const report = await instance.owner.get('/admin/plugins')
    assert.equal(report.status, 200)
    assert.equal(typeof report.body.digest, 'string')
    assert.ok(Array.isArray(report.body.bundles))
    assert.deepEqual(report.body.snapshots, [], 'nothing has booted, so nothing is known to work')
    assert.equal(report.body.breaker, null)
    assert.deepEqual(report.body.members.map(row => row.member).sort(), ['carol', 'owner'])
    assert.equal(report.body.members.every(row => row.booted === false), true)

    // A snapshot is what a rollback can go back to.
    const taken = await instance.owner.post('/admin/plugins/snapshot', {})
    assert.equal(taken.status, 201)
    assert.equal(taken.body.snapshots.length, 1)
    assert.equal(taken.body.snapshots[0].reason, 'manual')
    const audit = await instance.owner.get('/admin/audit')
    assert.ok(audit.body.entries.some(entry => entry.action === 'plugins.snapshot'))

    // Rolling back to the composition already in place is refused by name: there is
    // no *other* snapshot to restore.
    const refused = await instance.owner.post('/admin/plugins/rollback', {})
    assert.equal(refused.status, 409)
    assert.equal(refused.body.error, 'no-snapshot')

    // Rotation and breaker clearing are the two other recovery levers.
    const rotated = await instance.owner.post('/admin/plugins/rotate', {})
    assert.equal(rotated.status, 200)
    assert.equal(typeof rotated.body.hostsReplaced, 'number')
    const cleared = await instance.owner.del('/admin/plugins/breaker')
    assert.equal(cleared.status, 200)
    assert.equal(cleared.body.cleared, null)
  } finally {
    await instance.close()
  }
})

test('the admin models API preserves vLLM compat and model metadata across reads', async () => {
  const instance = await bootstrapped()
  try {
    const saved = await instance.owner.put('/admin/models', {
      providers: {
        vllm: {
          displayName: 'Local Qwen',
          api: 'openai-completions',
          baseURL: 'http://127.0.0.1:6069/v1',
          compat: { supportsDeveloperRole: false, supportsFinishReason: false, thinkingFormat: 'qwen-chat-template' },
          defaultContextWindow: 131_072,
          defaultMaxTokens: 8_192,
          defaultInput: ['text'],
          headers: { Authorization: 'Bearer EMPTY' },
          models: [{ id: 'Qwen3.8-27B', contextWindow: 131_072, maxTokens: 16_384, input: ['text'], compat: { supportsDeveloperRole: false } }],
        },
      },
      defaultModel: { provider: 'vllm', model: 'Qwen3.8-27B' },
    })
    assert.equal(saved.status, 200)
    const vllm = saved.body.providers.find(provider => provider.route === 'vllm')
    assert.equal(vllm.compat.thinkingFormat, 'qwen-chat-template')
    assert.equal(vllm.defaultContextWindow, 131_072)
    assert.equal(vllm.defaultMaxTokens, 8_192)
    assert.deepEqual(vllm.defaultInput, ['text'])
    assert.equal(vllm.models[0].contextWindow, 131_072)
    assert.equal(vllm.models[0].compat.supportsDeveloperRole, false)

    // Ensure admin console script keeps metadata preservation & allows empty keys for new local routes.
    const page = await instance.owner.get('/admin')
    assert.equal(page.status, 200)
    assert.equal(page.body.includes('新增提供商必须填写 API Key'), false)
    assert.match(page.body, /collectModels/)
  } finally {
    await instance.close()
  }
})

test('session cookies omit Secure over plain HTTP, add Secure on X-Forwarded-Proto: https, and obey secureCookie: true', async () => {
  const instance = await bootstrapped()
  try {
    const plain = await fetch(`${instance.origin}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: 'carol', secret: 'carol-secret' }),
    })
    assert.equal(plain.status, 200)
    assert.equal(plain.headers.get('set-cookie').includes('Secure'), false)

    const proxiedHttps = await fetch(`${instance.origin}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ memberId: 'carol', secret: 'carol-secret' }),
    })
    assert.equal(proxiedHttps.status, 200)
    assert.match(proxiedHttps.headers.get('set-cookie'), /; Secure/)
  } finally {
    await instance.close()
  }

  const forced = await startInstance({ secureCookie: true })
  try {
    const res = await fetch(`${forced.origin}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: forced.bootstrap.member, secret: forced.bootstrap.otp }),
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('set-cookie'), /; Secure/)
  } finally {
    await forced.close()
  }
})

test('members support Chinese usernames, unambiguous name login, admin renaming, and duplicate-name 409', async () => {
  const instance = await bootstrapped()
  try {
    const created = await instance.owner.post('/admin/members', { id: 'member-h8xehn7y', name: '王晶', role: 'member' })
    assert.equal(created.status, 201)
    assert.equal(created.body.member.name, '王晶')

    // Pending activation works by typing the Chinese name directly too.
    const wangBrowser = client(instance.origin)
    const pendingLogin = await wangBrowser.post('/login', { memberId: '王晶', secret: created.body.oneTimePassword })
    assert.equal(pendingLogin.status, 200)
    assert.equal(pendingLogin.body.redirect, '/password')
    const activated = await wangBrowser.post('/password', { secret: 'wang-real-pass' })
    assert.equal(activated.status, 200)

    // Activated login by Chinese name + /whoami projection keeps name.
    const secondBrowser = client(instance.origin)
    const loggedIn = await secondBrowser.post('/login', { memberId: ' 王晶 ', secret: 'wang-real-pass' })
    assert.equal(loggedIn.status, 200)
    const whoami = await secondBrowser.get('/whoami')
    assert.equal(whoami.status, 200)
    assert.equal(whoami.body.member.id, 'member-h8xehn7y')
    assert.equal(whoami.body.member.name, '王晶')

    // Owner can edit their own display name without loosening role/state self-forbid.
    const selfNamed = await instance.owner.patch('/admin/members/owner', { name: '组织所有者' })
    assert.equal(selfNamed.status, 200)
    assert.equal(selfNamed.body.member.name, '组织所有者')
    const selfWho = await instance.owner.get('/whoami')
    assert.equal(selfWho.body.member.name, '组织所有者')

    // Duplicate display name triggers explicit 409 ambiguous-name while id still works.
    const dup = await instance.owner.post('/admin/members', { id: 'member-wang2', name: '王晶', role: 'member' })
    assert.equal(dup.status, 201)
    const ambig = await client(instance.origin).post('/login', { memberId: '王晶', secret: 'wang-real-pass' })
    assert.equal(ambig.status, 409)
    assert.equal(ambig.body.error, 'ambiguous-name')

    // Differentiating one name in /admin unblocks name login for both.
    const renamed = await instance.owner.patch('/admin/members/member-wang2', { name: '王晶（财务）' })
    assert.equal(renamed.status, 200)
    const afterRename = await client(instance.origin).post('/login', { memberId: '王晶', secret: 'wang-real-pass' })
    assert.equal(afterRename.status, 200)
  } finally {
    await instance.close()
  }
})

test('front door exposes non-cacheable bootId on /health and /whoami and honors only safe relative login next paths', async () => {
  const instance = await bootstrapped()
  try {
    const health = await instance.owner.get('/health')
    assert.equal(health.status, 200)
    assert.equal(health.headers.get('cache-control'), 'no-store')
    assert.equal(typeof health.body.bootId, 'string')
    assert.ok(health.body.bootId.length > 0)

    const whoami = await instance.owner.get('/whoami')
    assert.equal(whoami.status, 200)
    assert.equal(whoami.headers.get('cache-control'), 'no-store')
    assert.equal(whoami.body.bootId, health.body.bootId)

    const anonWho = await client(instance.origin).get('/whoami')
    assert.equal(anonWho.status, 401)
    assert.equal(anonWho.headers.get('cache-control'), 'no-store')
    assert.equal(anonWho.body.bootId, health.body.bootId)

    // Safe relative next path survives login; external/protocol-relative paths fall back to '/'.
    const created = await instance.owner.post('/admin/members', { id: 'bob-next', name: 'Bob', role: 'member' })
    const bob = client(instance.origin)
    await bob.post('/login', { memberId: 'bob-next', secret: created.body.oneTimePassword })
    await bob.post('/password', { secret: 'bob-real-pass' })

    const safeLogin = await client(instance.origin).post('/login', {
      memberId: 'bob-next',
      secret: 'bob-real-pass',
      next: '/?view=assets&foo=1',
    })
    assert.equal(safeLogin.status, 200)
    assert.equal(safeLogin.body.redirect, '/?view=assets&foo=1')

    const evilLogin = await client(instance.origin).post('/login', {
      memberId: 'bob-next',
      secret: 'bob-real-pass',
      next: '//evil.example/phish',
    })
    assert.equal(evilLogin.status, 200)
    assert.equal(evilLogin.body.redirect, '/')

    // Suspended member gets 403 suspended on /whoami so open tabs stop spinning and redirect.
    const suspended = await instance.owner.patch('/admin/members/bob-next', { state: 'suspended' })
    assert.equal(suspended.status, 200)
    const suspendedWho = await bob.get('/whoami')
    assert.equal(suspendedWho.status, 403)
    assert.equal(suspendedWho.body.error, 'suspended')
  } finally {
    await instance.close()
  }
})

test('M8: browser GET / shows host booting waiting page until ready, /whoami exposes hostState, and model writes warm up acting admin', async () => {
  const instance = await startInstance({
    bootGate: true,
    hostReady: false,
    activeHosts: [],
  })
  const owner = client(instance.origin)
  try {
    await setPassword(owner, instance.bootstrap.member, instance.bootstrap.otp, OWNER_PASSWORD)

    // 1. Browser HTML navigation to `/` while member Host is not ready gets immediate waiting page + background warmup.
    const bootRes = await fetch(`${instance.origin}/`, {
      redirect: 'manual',
      headers: {
        cookie: owner.cookieHeader(),
        accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        'sec-fetch-dest': 'document',
      },
    })
    assert.equal(bootRes.status, 200)
    assert.equal(bootRes.headers.get('cache-control'), 'no-store')
    const bootHtml = await bootRes.text()
    assert.match(bootHtml, /data-praxis-host-booting="true"/)
    assert.match(bootHtml, /正在启动工作台/)
    assert.deepEqual(instance.warmed, ['owner'])
    assert.equal(instance.seen.length, 0, 'waiting page never hits the member host')

    // Non-HTML probe (`*/*`) still routes straight through `ensure` without waiting page interference.
    const probeRes = await owner.get('/')
    assert.equal(probeRes.status, 200)
    assert.equal(probeRes.body.reachedHost, true)

    // 2. `/whoami` exposes `hostState`.
    const whoStopped = await owner.get('/whoami')
    assert.equal(whoStopped.status, 200)
    assert.equal(whoStopped.body.hostState.phase, 'stopped')

    // 3. Once Host becomes ready, browser HTML navigation forwards directly to the member Host.
    instance.setHostState({
      ready: true,
      phase: 'ready',
      activeHosts: [{ member: 'owner', port: 39400, ready: true, revision: 'rev-1', stale: false, unary: 0, streams: 1 }],
    })
    const readyRes = await fetch(`${instance.origin}/`, {
      redirect: 'manual',
      headers: {
        cookie: owner.cookieHeader(),
        accept: 'text/html',
        'sec-fetch-dest': 'document',
      },
    })
    assert.equal(readyRes.status, 200)
    const readyBody = await readyRes.json()
    assert.equal(readyBody.reachedHost, true)

    // 4. PUT /admin/models invalidates online hosts, warms up the acting admin's host, and reports memberHostRestarting.
    instance.warmed.length = 0
    const saved = await owner.put('/admin/models', {
      providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY', displayName: 'DeepSeek' } },
      defaultModel: { provider: 'deepseek', model: 'deepseek-flash' },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.hostsReplaced, 1)
    assert.equal(saved.body.memberHostRestarting, true)
    assert.equal(instance.getInvalidateCount(), 1)
    assert.deepEqual(instance.warmed, ['owner'])

    // 5. Admin console inline script parses cleanly and wires confirmModal + showRestartModal + postMessage.
    const script = adminConsoleScript()
    assert.doesNotThrow(() => new Function(script))
    assert.match(script, /function confirmModal\(/)
    assert.match(script, /function showRestartModal\(/)
    assert.match(script, /workdsh:host-restarting/)
    assert.match(script, /确认移除并重启服务/)
    assert.match(script, /确认清除密钥/)
  } finally {
    await instance.close()
  }
})
