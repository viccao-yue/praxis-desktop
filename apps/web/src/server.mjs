/**
 * The praxis Web front door: identity, authorization and routing.
 *
 * Every request is one of four things:
 *
 *   1. an identity request on this process (`/setup`, `/login`, `/logout`,
 *      `/whoami`, `/health`), answered here;
 *   2. the administration console and its API (`/admin`, `/admin/*`), answered
 *      here from the roster's roles;
 *   3. a platform request that the caller's role may not make — refused here,
 *      before it is forwarded, so the member's Host never sees it;
 *   4. anything else, which belongs to the signed-in member's own Host process.
 *
 * Rule 3 is the whole reason this door does authorization rather than leaving it
 * to DSH. A member owns their own Host process; inside it they are the owner, so
 * DSH cannot be asked to deny them their own settings. The door can, because the
 * door is the only thing that knows they are a member.
 */
import { createServer } from 'node:http'
import { parseCookies, serializeCookie } from './cookie.mjs'
import { adminConsolePage } from './admin-console.mjs'
import { createAdminApi } from './admin.mjs'
import { ControlError, answerOf } from './errors.mjs'
import { escapeHtml, html, json, once, readBody, readJson, redirect } from './http.mjs'
import { MEMBER_COOKIE } from './login-sessions.mjs'
import { denialOf, rpcEndpointOf, SETTINGS_WRITE_METHODS } from './policy.mjs'
import {
  MIN_SECRET_LENGTH,
  createMember,
  isInitialized,
  publicMember,
  readRoster,
  writeRoster,
} from './roster.mjs'
import { forwardHttp, forwardUpgrade } from './proxy.mjs'
import { COMPOSITION, MEMBER_BUNDLES } from './composition.mjs'
import { capabilityReport } from './instance.mjs'
import { listSnapshots, profileDigestOf, readBreaker } from './plugins.mjs'

const PAGE_STYLE = `
:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.6 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#0f1115;color:#e9edf5}
main{width:min(94vw,24rem);padding:2rem;border:1px solid #2a3040;border-radius:14px;background:#151924}
h1{margin:0 0 .35rem;font-size:1.25rem}
p.sub{margin:0 0 1.4rem;color:#93a0b8;font-size:.9rem}
label{display:block;margin:.9rem 0 .3rem;font-size:.85rem;color:#93a0b8}
input,select,button{width:100%;box-sizing:border-box;padding:.6rem .7rem;border-radius:9px;border:1px solid #2a3040;background:#0f1115;color:inherit;font:inherit}
button{margin-top:1.3rem;background:#2f6fed;border-color:#2f6fed;font-weight:600;cursor:pointer}
#error{min-height:1.3rem;margin-top:.8rem;color:#ff8a8a;font-size:.85rem;white-space:pre-wrap}
p.note{margin:1rem 0 0;color:#7d8798;font-size:.8rem}
`

const loginPage = (organization, members) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 — ${escapeHtml(organization)}</title><style>${PAGE_STYLE}</style></head><body>
<main><h1>${escapeHtml(organization)}</h1><p class="sub">选择一个成员身份进入</p>
<form id="login">
<label for="memberId">成员</label>
<select id="memberId" name="memberId">${members
  .map(member => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.name ?? member.id)}</option>`)
  .join('')}</select>
<label for="secret">口令</label>
<input id="secret" name="secret" type="password" autocomplete="current-password" required>
<button type="submit">进入</button><div id="error" role="alert"></div>
</form>
<p class="note">每个成员拥有独立的进程与主目录；组织看不到任何人的会话。</p>
</main>
<script>
document.getElementById('login').addEventListener('submit', async event => {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  const response = await fetch('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ memberId: form.get('memberId'), secret: form.get('secret') }) })
  const body = await response.json().catch(() => ({}))
  if (response.ok) { location.replace('/'); return }
  document.getElementById('error').textContent = (body.error ? body.error + '：' : '') + (body.message ?? '登录失败')
})
</script></body></html>`

const setupPage = (organization, message) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>初始化 — ${escapeHtml(organization)}</title><style>${PAGE_STYLE}</style></head><body>
<main><h1>创建所有者</h1>
<p class="sub">这是 <strong>${escapeHtml(organization)}</strong> 的首次启动。第一个账号即组织所有者（owner），此页面提交后不再出现。</p>
<form id="setup">
<label for="id">所有者账号</label>
<input id="id" name="id" required pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*" autocomplete="username" placeholder="如 owner">
<label for="name">显示名</label>
<input id="name" name="name" placeholder="可选">
<label for="secret">口令（至少 ${String(MIN_SECRET_LENGTH)} 位）</label>
<input id="secret" name="secret" type="password" minlength="${String(MIN_SECRET_LENGTH)}" autocomplete="new-password" required>
<label for="confirm">再次输入口令</label>
<input id="confirm" name="confirm" type="password" minlength="${String(MIN_SECRET_LENGTH)}" autocomplete="new-password" required>
<button type="submit">创建并进入</button><div id="error" role="alert">${message ?? ''}</div>
</form>
<p class="note">所有者可以创建成员、设定模型与密钥、转让所有权。组织只有一个所有者。</p>
</main>
<script>
document.getElementById('setup').addEventListener('submit', async event => {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  if (form.get('secret') !== form.get('confirm')) { document.getElementById('error').textContent = '两次输入的口令不一致'; return }
  const response = await fetch('/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: form.get('id'), name: form.get('name'), secret: form.get('secret') }) })
  const body = await response.json().catch(() => ({}))
  if (response.ok) { location.replace('/admin'); return }
  document.getElementById('error').textContent = (body.error ? body.error + '：' : '') + (body.message ?? '初始化失败')
})
</script></body></html>`

const noticePage = (title, message, status = 200) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body>
<main><h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(message)}</p><p class="note"><a href="/login" style="color:#8fb6ff">回到登录</a></p></main>
</body></html>`

/**
 * Build the front door.
 *
 * @param options - `{ layout, sessions, supervisor, log }`.
 */
export function createFrontDoor(options) {
  const { layout, sessions, supervisor } = options
  const logLine = options.log ?? (() => {})
  const audit = options.audit ?? { record: () => {}, read: () => [] }
  const admin = options.admin ?? createAdminApi({ layout, sessions, supervisor, audit, log: logLine })

  const cookieFor = (token, maxAge) => serializeCookie(MEMBER_COOKIE, token, { maxAge, sameSite: 'Lax', httpOnly: true })
  const memberOf = request => sessions.resolve(parseCookies(request.headers.cookie)[MEMBER_COOKIE])
  const organizationId = () => readRoster(layout).id

  /** A refusal, shaped for whoever asked: the client API or a browser. */
  const refuse = (request, response, status, code, message) => {
    const pathname = new URL(request.url ?? '/', 'http://front.door').pathname
    if (pathname.startsWith('/api/')) {
      json(response, status, { error: code, ...(message ? { message } : {}) })
      return
    }
    html(response, status, noticePage(titleOf(code), message ?? code, status))
  }

  const titleOf = code => {
    if (code === 'suspended') return '账号已停用'
    if (code === 'not-signed-in') return '需要登录'
    if (code === 'role-forbidden') return '权限不足'
    if (code === 'forbidden-endpoint') return '此操作由组织管理'
    return code
  }

  /** Answer the organization's own surfaces: identity, console, admin API. */
  const controlPlane = async (request, response, url, member) => {
    const method = request.method ?? 'GET'

    if (url.pathname === '/health') {
      const roster = readRoster(layout)
      json(response, 200, {
        ok: true,
        organization: roster.id,
        initialized: isInitialized(roster),
        members: roster.members.length,
        hosts: supervisor.status(),
        capabilities: capabilityReport(layout),
        // One shared composition: the digest says whether what boots is what was
        // snapshotted, and the breaker says whether it failed to boot already.
        plugins: {
          digest: profileDigestOf(layout),
          latestSnapshot: listSnapshots(layout)[0]?.id ?? null,
          breaker: readBreaker(layout)?.digest ?? null,
        },
      })
      return true
    }

    if (url.pathname === '/whoami') {
      if (member === undefined) {
        json(response, 401, { error: 'not-signed-in' })
        return true
      }
      json(response, 200, {
        member: publicMember(member),
        organization: organizationId(),
        hosts: supervisor.status(),
        // The shell reads this to decide how much workspace UI it may show; see
        // `apps/web/src/policy.mjs` for the matching refusal.
        workspaces: 'single',
      })
      return true
    }

    if (url.pathname === '/setup') {
      const roster = readRoster(layout)
      if (isInitialized(roster)) {
        if (method === 'GET') redirect(response, member === undefined ? '/login' : '/')
        else json(response, 409, { error: 'setup-complete', message: 'this organization already has an owner' })
        return true
      }
      if (method === 'GET') {
        html(response, 200, setupPage(roster.id))
        return true
      }
      if (method !== 'POST') {
        json(response, 405, { error: 'method-not-allowed' })
        return true
      }
      const body = await readJson(request)
      if (!body.ok) {
        json(response, body.status, { error: body.error })
        return true
      }
      try {
        const { roster: next, member: owner } = createMember(roster, body.value)
        // Record what this deployment provides alongside the organization it
        // creates, so a later drift between promise and reality is visible in the
        // document and in `/health` instead of being discovered by a member.
        writeRoster(layout, {
          ...next,
          capabilities: {
            dshVersion: COMPOSITION.dshVersion,
            bundles: [...MEMBER_BUNDLES],
            recordedAt: new Date().toISOString(),
          },
        })
        audit.record(owner.id, 'organization.create', { organization: next.id })
        const opened = sessions.login(owner.id, body.value?.secret)
        const maxAge = Math.max(0, Math.floor((opened.expiresAt - Date.now()) / 1000))
        logLine('setup', { member: owner.id })
        json(response, 201, { member: publicMember(owner), redirect: '/admin' }, { 'set-cookie': cookieFor(opened.token, maxAge) })
      } catch (error) {
        const answer = answerOf(error)
        json(response, answer.status, answer.body)
      }
      return true
    }

    if (url.pathname === '/login') {
      if (method === 'GET') {
        const roster = readRoster(layout)
        if (!isInitialized(roster)) {
          redirect(response, '/setup')
          return true
        }
        if (member !== undefined) {
          redirect(response, '/')
          return true
        }
        const active = roster.members.filter(entry => entry.state === 'active')
        html(response, 200, loginPage(roster.id, active))
        return true
      }
      if (method !== 'POST') {
        json(response, 405, { error: 'method-not-allowed' })
        return true
      }
      const body = await readJson(request)
      if (!body.ok) {
        json(response, body.status, { error: body.error })
        return true
      }
      const opened = sessions.login(body.value?.memberId, body.value?.secret)
      if (opened.error === 'suspended') {
        json(response, 403, { error: 'suspended', message: '该账号已停用' })
        return true
      }
      if (opened.error !== undefined) {
        json(response, 401, { error: 'invalid-credentials', message: '成员或口令不正确' })
        return true
      }
      const maxAge = Math.max(0, Math.floor((opened.expiresAt - Date.now()) / 1000))
      logLine('login', { member: opened.member.id, role: opened.member.role })
      json(response, 200, { member: publicMember(opened.member), redirect: '/' }, { 'set-cookie': cookieFor(opened.token, maxAge) })
      return true
    }

    if (url.pathname === '/logout') {
      if (method !== 'POST') {
        json(response, 405, { error: 'method-not-allowed' })
        return true
      }
      const token = parseCookies(request.headers.cookie)[MEMBER_COOKIE]
      const leaving = sessions.resolve(token)
      sessions.logout(token)
      if (leaving !== undefined) logLine('logout', { member: leaving.id })
      // The identity badge signs out with a plain form post, so a browser must be
      // moved back to the login page rather than shown a JSON body.
      const wantsJson = String(request.headers.accept ?? '').includes('application/json')
      if (wantsJson) json(response, 200, { signedOut: true }, { 'set-cookie': cookieFor('', 0) })
      else redirect(response, '/login', 303, { 'set-cookie': cookieFor('', 0) })
      return true
    }

    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      if (member === undefined) {
        if (url.pathname === '/admin' && method === 'GET') redirect(response, '/login')
        else json(response, 401, { error: 'not-signed-in' })
        return true
      }
      if (member.state !== 'active') {
        refuse(request, response, 403, 'suspended', '该账号已停用，请联系组织所有者')
        return true
      }
      if (member.role === 'member') {
        json(response, 403, { error: 'role-forbidden', message: '管理面板只对 admin 与 owner 开放' })
        return true
      }
      if (url.pathname === '/admin') {
        if (method !== 'GET') {
          json(response, 405, { error: 'method-not-allowed' })
          return true
        }
        html(response, 200, adminConsolePage({ member: publicMember(member), organization: organizationId() }))
        return true
      }
      return admin.handle(request, response, url, member)
    }

    return false
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://front.door')
    try {
      const member = memberOf(request)
      if (await controlPlane(request, response, url, member)) return

      if (!isInitialized(readRoster(layout))) {
        redirect(response, '/setup')
        return
      }
      if (member === undefined) {
        // A browser that has no cookie wants the login page, not a notice about
        // wanting it. Only the client API needs an explicit status.
        if (url.pathname.startsWith('/api/') || (request.method ?? 'GET') !== 'GET') {
          refuse(request, response, 401, 'not-signed-in', '请先登录')
          return
        }
        redirect(response, '/login')
        return
      }
      if (member.state !== 'active') {
        // A suspended member loses the process immediately; the home stays.
        supervisor.stop(member.id)
        sessions.logout(parseCookies(request.headers.cookie)[MEMBER_COOKIE])
        refuse(request, response, 403, 'suspended', '该账号已停用')
        return
      }

      // Authorization before forwarding: the Host never learns this was asked.
      const endpoint = rpcEndpointOf(url.pathname)
      let body
      let args
      if (endpoint !== undefined) {
        const [namespace, method] = endpoint.split('/')
        // A settings write is judged by *which* namespace it writes: a member keeps
        // their own preferences and loses the organization's provider configuration.
        if (namespace === 'settings' && SETTINGS_WRITE_METHODS.includes(method)) {
          const bytes = await readBody(request)
          if (bytes === undefined) {
            json(response, 413, { error: 'body-too-large' })
            return
          }
          body = bytes
          try {
            args = JSON.parse(bytes.toString('utf8'))?.payload?.args
          } catch {
            args = undefined
          }
        }
        // Fail closed: a settings write the door cannot read is not a member's to make.
        const denial = denialOf(member.role, endpoint, args)
        if (denial !== undefined) {
          audit.record(member.id, 'request.denied', { endpoint, ns: args?.ns, reason: denial })
          json(response, 403, {
            error: 'forbidden-endpoint',
            message: `${endpoint} 由组织统一配置，成员不能修改`,
            endpoint,
          })
          return
        }
      }

      const target = await supervisor.ensure(member.id)
      // Hold the host for the whole exchange so a deployment revision change never
      // stops a host that is still answering.
      const release = once(target.release ?? (() => {}))
      response.once('close', release)
      response.once('finish', release)
      // Nothing is spliced into the official document: identity and the way out come
      // from a client-plugin slot in the sidebar footer, which is a real seam. This
      // door only forwards bytes it did not author.
      forwardHttp(request, response, target, { body })
    } catch (error) {
      if (error instanceof ControlError) {
        json(response, error.status, { error: error.code, message: error.message })
        return
      }
      logLine('request-failed', { path: url.pathname, error: String(error?.message ?? error) })
      if (!response.headersSent) json(response, 502, { error: 'member-host-unavailable', message: String(error?.message ?? error) })
      else response.destroy()
    }
  })

  server.on('upgrade', async (request, socket, head) => {
    try {
      const url = new URL(request.url ?? '/', 'http://front.door')
      const member = memberOf(request)
      if (member === undefined) {
        socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
        return
      }
      if (member.state !== 'active') {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      // Streams ride this socket, so the namespace check is by path only; every
      // denied endpoint is a unary call and never reaches here.
      if (url.pathname.startsWith('/admin')) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      const target = await supervisor.ensure(member.id)
      const release = once(target.release ?? (() => {}))
      socket.once('close', release)
      forwardUpgrade(request, socket, head, target)
    } catch (error) {
      logLine('upgrade-failed', { error: String(error?.message ?? error) })
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    }
  })

  return server
}
