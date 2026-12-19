/**
 * End-to-end acceptance for one praxis Web instance.
 *
 * Opt-in because it boots real Host processes:
 *
 *   WORKDSH_WEB_ACCEPTANCE=1 pnpm --filter workdsh-web test
 *
 * Every judgement is asserted against a live front door and the Host processes it
 * started. Nothing here is inferred from unit tests.
 *
 * One judgement — a real answer from a real model — needs a key and is therefore
 * gated separately:
 *
 *   WORKDSH_WEB_ACCEPTANCE=1 WORKDSH_WEB_ACCEPTANCE_KEY=sk-… pnpm --filter workdsh-web test
 *
 * Without the key the model is still *configured and routable*; only the token
 * stream is not exercised.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const enabled = process.env.WORKDSH_WEB_ACCEPTANCE === '1'
const modelKey = process.env.WORKDSH_WEB_ACCEPTANCE_KEY
const repositoryRoot = resolve(import.meta.dirname, '../../..')
const instanceRoot = resolve(repositoryRoot, '.praxis-web-acceptance')
const port = 39_500 + (process.pid % 100)
const origin = `http://127.0.0.1:${String(port)}`

const OWNER_PASSWORD = 'owner-secret'
const passwordOf = memberId => `${memberId}-secret`

/** The seed record the console left for the operator. */
const readSeed = root => {
  const text = readFileSync(resolve(root, 'bootstrap.txt'), 'utf8')
  const member = /^account:\s*(\S+)$/m.exec(text)?.[1]
  const otp = /^one-time password:\s*(\S+)$/m.exec(text)?.[1]
  assert.ok(member && otp, 'the first start leaves the owner account and its one-time password on disk')
  return { member, otp }
}

/**
 * Walk the real activation path against one instance: sign in with the one-time
 * password, set the password that replaces it, and return the session cookie.
 */
const activate = async (at, memberId, otp, password) => {
  const opened = await fetch(`${at}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memberId, secret: otp }),
    redirect: 'manual',
  })
  assert.equal(opened.status, 200, `${memberId} signs in with the issued one-time password`)
  const body = await opened.clone().json()
  assert.equal(body.redirect, '/password', `${memberId} lands on the password page`)
  const cookie = cookiesOf(opened)
  const changed = await fetch(`${at}/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ secret: password }),
    redirect: 'manual',
  })
  assert.equal(changed.status, 200, `${memberId} sets a password`)
  return cookie
}

const cookiesOf = response => (response.headers.getSetCookie?.() ?? []).map(entry => entry.split(';')[0]).join('; ')

const post = async (path, body, cookie) => {
  const response = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body ?? {}),
    redirect: 'manual',
  })
  return { status: response.status, cookie: cookiesOf(response), body: await response.json().catch(() => ({})) }
}

const call = async (method, path, body, cookie) => {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'manual',
  })
  const type = response.headers.get('content-type') ?? ''
  return {
    status: response.status,
    headers: response.headers,
    body: type.includes('application/json') ? await response.json() : await response.text(),
  }
}

const login = async memberId => {
  const answer = await post('/login', { memberId, secret: passwordOf(memberId) })
  return { status: answer.status, cookie: answer.cookie }
}

/** One official RPC through the front door, as the member's own browser would. */
const rpc = async (cookie, endpoint, args) => {
  const response = await fetch(`${origin}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: `acc-${String(Math.random())}`, method: endpoint, payload: { args } }),
  })
  const text = await response.text()
  let envelope
  try {
    envelope = JSON.parse(text)
  } catch {
    return { http: response.status, raw: text.slice(0, 200) }
  }
  const result = envelope?.result
  return {
    http: response.status,
    ok: result?.ok === true,
    code: result?.ok === false ? result.error?.code : undefined,
    value: result?.ok === true ? result.value : undefined,
  }
}

/** A real WebSocket handshake through the front door; resolves the status line. */
const upgradeThroughDoor = cookie =>
  new Promise((resolvePromise, reject) => {
    const socket = connect(port, '127.0.0.1')
    let received = ''
    const finish = value => {
      socket.destroy()
      resolvePromise(value)
    }
    socket.on('connect', () => {
      socket.write([
        'GET /api/remote.mux HTTP/1.1',
        `Host: 127.0.0.1:${String(port)}`,
        `Origin: ${origin}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
        `Cookie: ${cookie}`,
        '',
        '',
      ].join('\r\n'))
    })
    socket.on('data', chunk => {
      received += String(chunk)
      const line = /^HTTP\/1\.1 (\d{3})/.exec(received)?.[1]
      if (line !== undefined) finish(Number(line))
    })
    socket.on('error', reject)
    socket.setTimeout(30_000, () => finish(0))
  })

const health = async () => (await fetch(`${origin}/health`)).json()
const hostOf = async member => (await health()).hosts.find(host => host.member === member)

const waitForDoor = async (child, at = origin) => {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`instance exited with ${String(child.exitCode)}`)
    try {
      const probe = await fetch(`${at}/health`, { signal: AbortSignal.timeout(2_000) })
      if (probe.ok) return
    } catch {
      // Not listening yet.
    }
    await delay(250)
  }
  throw new Error('instance did not start listening')
}

test('one instance isolates members by process and shares only what it owns', { skip: !enabled ? 'set WORKDSH_WEB_ACCEPTANCE=1 to run' : false, timeout: 900_000 }, async t => {
  rmSync(instanceRoot, { recursive: true, force: true })
  const child = spawn(process.execPath, [resolve(import.meta.dirname, '../scripts/start.mjs'), '--port', String(port), '--instance', instanceRoot, '--idle', '0'], {
    cwd: repositoryRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const transcript = []
  child.stdout.on('data', chunk => transcript.push(String(chunk)))
  child.stderr.on('data', chunk => transcript.push(String(chunk)))
  t.after(() => {
    child.kill()
    rmSync(instanceRoot, { recursive: true, force: true })
  })

  await waitForDoor(child)

  // ---- first run: the process seeded the owner, no page can claim it ------
  const anonymous = await fetch(`${origin}/`, { redirect: 'manual' })
  assert.equal(anonymous.status, 302)
  assert.equal(anonymous.headers.get('location'), '/login', 'there is no first-run page to race for')

  const seed = readSeed(instanceRoot)
  assert.equal(seed.member, 'owner', 'the console seeds an account named owner')
  assert.match(seed.otp, /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/, 'and a one-time password a human can read out loud')
  assert.equal((await call('GET', '/setup')).status, 302, 'the claimable setup page is gone')
  assert.equal((await post('/setup', { id: 'second' })).status, 404)
  assert.equal((await health()).initialized, true)

  // The one-time password opens a session and nothing else.
  const firstOpen = await post('/login', { memberId: seed.member, secret: seed.otp })
  assert.equal(firstOpen.status, 200)
  assert.equal(firstOpen.body.redirect, '/password')
  assert.equal((await post('/api/session/list', {}, firstOpen.cookie)).status, 403, 'a pending account reaches no Host')
  const ownerCookie = await activate(origin, seed.member, seed.otp, OWNER_PASSWORD)
  assert.equal(existsSync(resolve(instanceRoot, 'bootstrap.txt')), false, 'the spent credential is deleted')
  assert.equal((await post('/login', { memberId: 'owner', secret: seed.otp })).status, 401, 'and it opens nothing afterwards')

  // ---- the organization is administered at the front door ----------------
  assert.equal((await call('GET', '/admin', undefined, ownerCookie)).status, 200)
  const carolSeeded = await post('/admin/members', { id: 'carol', role: 'member' }, ownerCookie)
  assert.equal(carolSeeded.status, 201)
  assert.match(carolSeeded.body.oneTimePassword, /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/, 'the API hands the one-time password back once')
  const daveSeeded = await post('/admin/members', { id: 'dave', role: 'admin' }, ownerCookie)
  assert.equal(daveSeeded.status, 201)
  await activate(origin, 'carol', carolSeeded.body.oneTimePassword, passwordOf('carol'))
  await activate(origin, 'dave', daveSeeded.body.oneTimePassword, passwordOf('dave'))
  const members = await call('GET', '/admin/members', undefined, ownerCookie)
  assert.deepEqual(members.body.members.map(member => `${member.id}:${member.role}`), ['owner:owner', 'carol:member', 'dave:admin'])
  assert.equal(JSON.stringify(members.body).includes('scrypt'), false, 'the roster API never shows a hash')
  assert.equal(JSON.stringify(members.body).includes(carolSeeded.body.oneTimePassword), false, 'nor the one-time password')
  assert.equal(members.body.members.every(member => member.activated), true)

  const modelPolicy = await call('PUT', '/admin/models', {
    providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY', displayName: 'DeepSeek' } },
    defaultModel: { provider: 'deepseek', model: 'deepseek-flash' },
  }, ownerCookie)
  assert.equal(modelPolicy.status, 200)
  assert.equal(modelPolicy.body.providers[0].credentialSet, false)
  // A placeholder proves routing without needing a real secret: a route whose
  // reference resolves is routable, and the installed catalog supplies its models
  // with no network call. `WORKDSH_WEB_ACCEPTANCE_KEY` replaces it for a real turn.
  const probeKey = modelKey ?? 'sk-acceptance-routability-probe'
  {
    const keyed = await call('PUT', '/admin/models/credential', { route: 'deepseek', secret: probeKey }, ownerCookie)
    assert.equal(keyed.status, 200)
    assert.equal(keyed.body.providers[0].credentialSet, true)
    assert.equal(JSON.stringify(keyed.body).includes(probeKey), false, 'a key never comes back out of the store')
  }

  // ---- a member signs in, an administrator signs in ----------------------
  const carol = await login('carol')
  const dave = await login('dave')
  assert.equal(carol.status, 200)
  assert.equal(dave.status, 200)
  assert.equal((await login('mallory')).status, 401)
  assert.equal((await post('/login', { memberId: 'carol', secret: 'wrong-secret' })).status, 401)

  // ---- the door decides, and a refusal never reaches a Host -------------
  const denied = await rpc(carol.cookie, 'credentials/set', { refs: { DEEPSEEK_API_KEY: 'sk-member' } })
  assert.equal(denied.http, 403, 'a member cannot write the organization credential store')
  assert.equal(denied.code, undefined, 'the refusal came from the door, not from a Host')
  const deniedSettings = await rpc(carol.cookie, 'settings/mutate', { ns: 'llm-pi-ai', ops: [] })
  assert.equal(deniedSettings.http, 403)
  const ownerCannotWriteKeys = await rpc(ownerCookie, 'credentials/set', { refs: { DEEPSEEK_API_KEY: 'sk-owner' } })
  assert.equal(ownerCannotWriteKeys.http, 403, 'the organization configures models in /admin, not in DSH')
  const ownerCannotWriteProviders = await rpc(ownerCookie, 'settings/mutate', { ns: 'llm-pi-ai', ops: [] })
  assert.equal(ownerCannotWriteProviders.http, 403)
  const adminOnly = await call('GET', '/admin/members', undefined, carol.cookie)
  assert.equal(adminOnly.status, 403)
  assert.equal(adminOnly.body.error, 'role-forbidden')
  // An administrator keeps the surfaces a member lost; the Host itself answers.
  const allowed = await rpc(dave.cookie, 'credentials/describe', { refs: ['DEEPSEEK_API_KEY'] })
  assert.notEqual(allowed.http, 403, 'an administrator reaches the organization surfaces')
  assert.equal(existsSync(resolve(instanceRoot, 'credentials.yaml')), true)
  const stored = readFileSync(resolve(instanceRoot, 'credentials.yaml'), 'utf8')
  assert.equal(stored.includes('sk-member'), false, 'the member write never landed')
  assert.equal(stored.includes(probeKey), true, 'the owner write did land')

  // ---- each member gets their own Host ----------------------------------
  const carolPage = await fetch(`${origin}/`, { headers: { cookie: carol.cookie } })
  assert.equal(carolPage.status, 200)
  const carolHtml = await carolPage.text()
  assert.equal(carolHtml.includes('__DSH_BOOT__'), true, 'the official app shell is served')
  // Identity and the way out are a client-plugin slot now, so the forwarded document
  // is the Host's own bytes: the front door splices nothing into it.
  assert.equal(carolHtml.includes('workdsh-identity'), false, 'the door authors nothing in the official document')
  assert.equal(carolHtml.includes('href="/admin"'), false, 'a member gets no console link')
  await fetch(`${origin}/`, { headers: { cookie: dave.cookie } })

  // A browser with no cookie is sent to the login page, not shown a notice.
  const anonymousAfterSetup = await fetch(`${origin}/`, { redirect: 'manual' })
  assert.equal(anonymousAfterSetup.status, 302)
  assert.equal(anonymousAfterSetup.headers.get('location'), '/login')

  const hosts = (await health()).hosts
  assert.equal(hosts.length, 2, 'two members run two Host processes')
  assert.equal(new Set(hosts.map(host => host.port)).size, 2, 'the two hosts listen on distinct loopback ports')
  for (const host of hosts) assert.notEqual(host.port, port, 'a member host never takes the front door port')

  // ---- sessions are isolated -------------------------------------------
  const carolSession = (await rpc(carol.cookie, 'session/create', { request: {} })).value?.sessionId
  const daveSession = (await rpc(dave.cookie, 'session/create', { request: {} })).value?.sessionId
  assert.ok(carolSession && daveSession)
  assert.notEqual(carolSession, daveSession)

  const carolList = (await rpc(carol.cookie, 'session/list', { _request: {} })).value?.items?.map(item => item.sessionId) ?? []
  const daveList = (await rpc(dave.cookie, 'session/list', { _request: {} })).value?.items?.map(item => item.sessionId) ?? []
  assert.deepEqual(carolList, [carolSession], 'carol sees her own session and nothing else')
  assert.deepEqual(daveList, [daveSession], 'dave sees his own session and nothing else')

  // The member cookie is the door's, never a Host credential: replaying it on a
  // Host port is meaningless because that port speaks a different cookie.
  const carolHostPort = (await hostOf('carol')).port
  const direct = await fetch(`http://127.0.0.1:${String(carolHostPort)}/api/session/list`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: carol.cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: 'direct', method: 'session/list', payload: { args: { _request: {} } } }),
  })
  assert.equal(direct.status, 401, 'the member cookie grants nothing on a Host port')

  // ---- the live channel survives the door ------------------------------
  assert.equal(await upgradeThroughDoor(carol.cookie), 101, 'the official WebSocket mux upgrades through the front door')

  // ---- the organization model policy is what members route -------------
  const catalog = await rpc(carol.cookie, 'session/modelCatalog', {})
  assert.equal(catalog.ok, true)
  const value = catalog.value ?? {}
  assert.ok(
    (value.routableProviders ?? []).includes('deepseek'),
    `the organization route is routable for a member: ${JSON.stringify(value.routableProviders)}`,
  )
  const modelIds = (value.groups ?? []).flatMap(group => (group.models ?? []).map(model => model.id))
  assert.ok(modelIds.includes('deepseek-flash'), `the catalog offers the configured model: ${JSON.stringify(modelIds)}`)
  assert.equal(value.default?.provider, 'deepseek', 'the organization default model is what a member starts from')

  // ---- one copy of what the organization owns --------------------------
  const homes = readdirSync(resolve(instanceRoot, 'members')).sort()
  // Only members who have signed in own a home: a roster entry is not a process.
  assert.deepEqual(homes, ['carol', 'dave'])
  // One profile for the whole organization, outside every member home
  // (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`): that is what makes a plugin one member
  // installs visible to the others.
  const profile = resolve(instanceRoot, 'profile')
  assert.equal(existsSync(resolve(profile, 'package.json')), true, 'the shared profile exists')
  assert.equal(existsSync(resolve(instanceRoot, 'profile', 'cordis.patch.yml')), true)
  for (const memberId of homes) {
    assert.equal(existsSync(resolve(instanceRoot, 'members', memberId, 'home', 'profiles', 'web')), false, `${memberId} has no profile of its own any more`)
    assert.equal(existsSync(resolve(instanceRoot, 'members', memberId, 'home', 'documents')), true, `${memberId} keeps its own first-use workspace root`)
    // What a member cannot author for themselves rides in the door layer, and the
    // door layer carries the organization's credential store and model policy.
    const patch = readFileSync(resolve(instanceRoot, 'members', memberId, 'home', '.praxis-host', 'door.patch.yml'), 'utf8')
    assert.ok(patch.includes(JSON.stringify(resolve(instanceRoot, 'credentials.yaml'))), `${memberId} reads the one credential store`)
    assert.match(patch, /- id: llm-pi-ai/, `${memberId} receives the organization model policy`)
    assert.ok(patch.includes(`principalId: "${memberId}"`), `${memberId} carries its own identity`)
    if (patch.includes('DEEPSEEK_API_KEY')) {
      assert.equal(patch.includes(probeKey), false, `${memberId} never receives the key itself`)
    }
  }
  // The shared layer is the members' document: the door must not have written any of
  // its own rows into it.
  const sharedPatch = readFileSync(resolve(profile, 'cordis.patch.yml'), 'utf8')
  assert.equal(sharedPatch.includes('workdsh-identity-local'), false, 'identity never lands in the shared layer')
  assert.equal(sharedPatch.includes('llm-pi-ai'), false, 'the model policy never lands in the shared layer')

  // ---- plugins are the organization's, and anybody may change them ------
  // The door no longer refuses the plugin surfaces: one shared profile means one
  // composition, and DSH's own plugin page and plugin market are how it changes
  // (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`).
  const listed = await rpc(carol.cookie, 'pluginManager/listBundles', {})
  assert.notEqual(listed.http, 403, 'a member reaches the official plugin manager')
  assert.equal(listed.http, 200, `the Host answers listBundles: ${JSON.stringify(listed).slice(0, 200)}`)
  assert.ok(
    (listed.value ?? []).some(row => row.name === 'dsh-context'),
    'the official plugin page has the organization composition to render',
  )
  const market = await rpc(carol.cookie, 'pluginMarket/search', { query: 'context' })
  assert.notEqual(market.http, 403, 'the plugin market is reachable through the door too')

  // ---- a change to the shared profile is a deployment change for everybody ----
  // What an install leaves behind is `package.json` plus the lockfile. The install
  // itself spawns pnpm and needs a registry, so this pins the part this shell owns:
  // one mutation retires every member host, and the shared patch layer is not the
  // front door's to rewrite.
  const sharedManifestFile = resolve(profile, 'package.json')
  const sharedManifest = JSON.parse(readFileSync(sharedManifestFile, 'utf8'))
  sharedManifest.dsh.profile.bundles = [...sharedManifest.dsh.profile.bundles, 'dsh-acceptance-not-installed']
  writeFileSync(sharedManifestFile, `${JSON.stringify(sharedManifest, null, 2)}\n`)
  for (const member of ['carol', 'dave']) await fetch(`${origin}/`, { headers: { cookie: member === 'carol' ? carol.cookie : dave.cookie } })
  await delay(4_000)
  const afterInstall = (await health()).hosts
  for (const member of ['carol', 'dave']) {
    const row = afterInstall.find(host => host.member === member)
    assert.ok(row === undefined || row.stale === true, `${member}'s host must be retired by the shared change: ${JSON.stringify(row)}`)
  }
  assert.equal(readFileSync(resolve(profile, 'cordis.patch.yml'), 'utf8').includes('workdsh-identity-local'), false, 'the front door still does not write the shared layer')

  // ---- and a member host boots again from the shared profile ------------
  // The retired hosts are gone; asking for a page boots one from the one profile every
  // member shares, with its own door layer on top.
  const revived = await fetch(`${origin}/`, { headers: { cookie: carol.cookie } })
  assert.equal(revived.status, 200, 'a member host boots again from the shared profile')
  const revivedReceipt = JSON.parse(readFileSync(resolve(instanceRoot, 'members', 'carol', 'home', '.praxis-host', 'boot.json'), 'utf8'))
  assert.equal(revivedReceipt.profile, 'web', 'the shared profile boots under the product profile name')
  assert.ok(revivedReceipt.skipped.some(row => row.packageName === 'dsh-acceptance-not-installed'), `an unknown bundle is skipped with a reason: ${JSON.stringify(revivedReceipt.skipped).slice(0, 300)}`)

  // ---- a model policy change restarts the member hosts -----------------
  const beforePolicyChange = (await hostOf('carol')).port
  const changed = await call('PUT', '/admin/models', {
    providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY', displayName: 'DeepSeek' } },
    defaultModel: { provider: 'deepseek', model: 'deepseek-v4-pro' },
  }, ownerCookie)
  assert.equal(changed.status, 200)
  await delay(2_500)
  await fetch(`${origin}/`, { headers: { cookie: carol.cookie } })
  await delay(3_000)
  const afterPolicyChange = (await hostOf('carol'))?.port
  assert.notEqual(afterPolicyChange, beforePolicyChange, 'a model policy change replaces the member host')

  // ---- a real answer from a real model ---------------------------------
  if (modelKey) {
    const session = (await rpc(carol.cookie, 'session/create', { request: {} })).value?.sessionId
    const prompted = await rpc(carol.cookie, 'session/prompt', {
      request: {
        requestId: `acceptance-${String(Date.now())}`,
        sessionId: session,
        mode: 'queue',
        content: [{ type: 'text', text: '用一句话回答：1+1 等于几？' }],
      },
    })
    assert.equal(prompted.ok, true, JSON.stringify(prompted))
    const waited = await rpc(carol.cookie, 'session/wait', { request: { sessionId: session, timeoutMs: 180_000, maxMessages: 4 } })
    assert.equal(waited.ok, true, JSON.stringify(waited).slice(0, 400))
    assert.match(JSON.stringify(waited.value ?? {}), /2|二|two/i, 'the model answered')
  }

  // ---- suspension is immediate ----------------------------------------
  const suspended = await call('PATCH', '/admin/members/carol', { state: 'suspended' }, ownerCookie)
  assert.equal(suspended.status, 200)
  await delay(500)
  assert.equal((await hostOf('carol')), undefined, 'a suspended member loses their Host process')
  assert.equal((await call('POST', '/api/session/list', {}, carol.cookie)).status, 403)
  assert.equal((await login('carol')).status, 403)

  // ---- an idle host is stopped ----------------------------------------
  // A separate root on purpose: a second supervisor must never share member homes
  // with the first one.
  const idleRoot = `${instanceRoot}-idle`
  rmSync(idleRoot, { recursive: true, force: true })
  const idle = spawn(process.execPath, [resolve(import.meta.dirname, '../scripts/start.mjs'), '--port', String(port + 1), '--instance', idleRoot, '--idle', '0.02'], {
    cwd: repositoryRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => {
    idle.kill()
    rmSync(idleRoot, { recursive: true, force: true })
  })
  const idleOrigin = `http://127.0.0.1:${String(port + 1)}`
  await waitForDoor(idle, idleOrigin)
  const idleSeed = readSeed(idleRoot)
  const idleCookie = await activate(idleOrigin, idleSeed.member, idleSeed.otp, OWNER_PASSWORD)
  await fetch(`${idleOrigin}/`, { headers: { cookie: idleCookie } })
  const spawned = (await (await fetch(`${idleOrigin}/health`)).json()).hosts.length
  assert.ok(spawned >= 1)
  await delay(8_000)
  const reaped = (await (await fetch(`${idleOrigin}/health`)).json()).hosts.length
  assert.equal(reaped, 0, 'an idle member host is stopped')

  t.diagnostic(`instance transcript tail:\n${transcript.join('').split('\n').slice(-12).join('\n')}`)
})
