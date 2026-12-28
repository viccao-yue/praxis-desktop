/**
 * The praxis Web front door: identity, authorization and routing.
 *
 * Every request is one of four things:
 *
 *   1. an identity request on this process (`/login`, `/password`, `/logout`,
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
 *
 * There is no `/setup`. The first owner is seeded by the process itself
 * (`scripts/start.mjs` + `bootstrap.mjs`), because an anonymous page that grants
 * ownership is a race, not an installation step.
 */
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { parseCookies, serializeCookie } from './cookie.mjs'
import { adminConsolePage } from './admin-console.mjs'
import { createAdminApi } from './admin.mjs'
import { clearBootstrap } from './bootstrap.mjs'
import { ControlError, answerOf } from './errors.mjs'
import { escapeHtml, html, json, once, readBody, readJson, redirect } from './http.mjs'
import { MEMBER_COOKIE } from './login-sessions.mjs'
import { denialOf, rpcEndpointOf, SETTINGS_WRITE_METHODS } from './policy.mjs'
import {
  MIN_SECRET_LENGTH,
  activateMember,
  authenticate,
  isInitialized,
  isPending,
  ownerOf,
  publicMember,
  readRoster,
  setSecret,
  writeRoster,
} from './roster.mjs'
import { forwardHttp, forwardUpgrade } from './proxy.mjs'
import { COMPOSITION, MEMBER_BUNDLES } from './composition.mjs'
import { capabilityReport } from './instance.mjs'
import { createOcrProxy } from './ocr-proxy.mjs'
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
button:disabled{opacity:.65;cursor:wait}
#error{min-height:1.3rem;margin-top:.8rem;color:#ff8a8a;font-size:.85rem;white-space:pre-wrap}
p.note{margin:1rem 0 0;color:#7d8798;font-size:.8rem}
.boot-status{display:flex;align-items:center;gap:.65rem;margin:1rem 0 .4rem;padding:.75rem .9rem;border:1px solid #222839;border-radius:10px;background:#0f1115;font-size:.88rem;color:#cfd8ea}
.boot-spinner{width:16px;height:16px;border-radius:50%;border:2px solid #2f6fed44;border-top-color:#6ca0ff;flex:none;animation:boot-spin .85s linear infinite}
@keyframes boot-spin{to{transform:rotate(360deg)}}
`

/**
 * Paths a pending account may reach.
 *
 * Everything else — including `/admin` and the whole proxied application — is
 * refused before the member's Host is even started. `/whoami` and `/logout` are
 * here so the shell can explain itself and the person can walk away.
 */
const PENDING_ALLOWED = new Set(['/password', '/logout', '/whoami', '/health'])

const NO_STORE = { 'cache-control': 'no-store' }

/** Allow only same-origin relative application paths for post-login return. */
export function safeNextPath(raw) {
  if (typeof raw !== 'string') return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/'
  if (/[\r\n\u0000]/.test(trimmed)) return '/'
  try {
    const parsed = new URL(trimmed, 'http://front.door')
    if (parsed.origin !== 'http://front.door') return '/'
    if (
      parsed.pathname === '/login' ||
      parsed.pathname === '/logout' ||
      parsed.pathname === '/password' ||
      parsed.pathname.startsWith('/api/')
    ) {
      return '/'
    }
    return `${parsed.pathname}${parsed.search}`
  } catch {
    return '/'
  }
}

const loginPage = (organization, message) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 — ${escapeHtml(organization)}</title><style>${PAGE_STYLE}</style></head><body>
<main><h1>${escapeHtml(organization)}</h1><p class="sub">用你的账号与口令进入</p>
<form id="login">
<label for="memberId">用户名或账号 ID</label>
<input id="memberId" name="memberId" required autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="如 李三 或 xiaochen">
<label for="secret">口令</label>
<input id="secret" name="secret" type="password" autocomplete="current-password" required>
<button type="submit" id="loginSubmit">进入</button><div id="error" role="alert">${escapeHtml(message ?? '')}</div>
</form>
<p class="note">首次登录请使用启动控制台（或管理员）签发的一次性口令。设定自己的密码之后，该口令立即作废。</p>
<p class="note">每个成员拥有独立的进程与主目录；组织看不到任何人的会话。</p>
</main>
<script>
document.getElementById('login').addEventListener('submit', async event => {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  const button = document.getElementById('loginSubmit')
  const errorBox = document.getElementById('error')
  const next = new URLSearchParams(location.search).get('next') || undefined
  errorBox.textContent = ''
  button.disabled = true
  button.textContent = '正在登录…'
  try {
    const response = await fetch('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ memberId: form.get('memberId'), secret: form.get('secret'), next }) })
    const body = await response.json().catch(() => ({}))
    if (response.ok) {
      button.textContent = '登录成功，正在进入工作台…'
      location.replace(body.redirect || '/')
      return
    }
    errorBox.textContent = body.message ?? '登录失败'
  } catch {
    errorBox.textContent = '网络连接失败，请稍后重试'
  }
  button.disabled = false
  button.textContent = '进入'
})
</script></body></html>`

/**
 * The one page a pending account can use.
 *
 * `pending` is the difference between "choose a password" and "change a
 * password": a pending account has no password to confirm yet, so asking for the
 * current one would be asking for the one-time password twice.
 */
const passwordPage = (member, pending) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${pending ? '设定密码' : '修改密码'} — ${escapeHtml(member.name ? `${member.name} (${member.id})` : member.id)}</title><style>${PAGE_STYLE}</style></head><body>
<main><h1>${pending ? '设定你自己的密码' : '修改密码'}</h1>
<p class="sub">${pending
  ? `账号 <strong>${escapeHtml(member.name ? `${member.name} (${member.id})` : member.id)}</strong> 正在用一次性口令登录。设定密码后才能进入。`
  : `账号 <strong>${escapeHtml(member.name ? `${member.name} (${member.id})` : member.id)}</strong>。改完密码后，其他设备上的会话会结束。`}</p>
<form id="password">
${pending ? '' : `<label for="current">当前口令</label>
<input id="current" name="current" type="password" autocomplete="current-password" required>`}
<label for="secret">新口令（至少 ${String(MIN_SECRET_LENGTH)} 位）</label>
<input id="secret" name="secret" type="password" minlength="${String(MIN_SECRET_LENGTH)}" autocomplete="new-password" required>
<label for="confirm">再次输入新口令</label>
<input id="confirm" name="confirm" type="password" minlength="${String(MIN_SECRET_LENGTH)}" autocomplete="new-password" required>
<button type="submit">${pending ? '设定并进入' : '保存新口令'}</button><div id="error" role="alert"></div>
</form>
<p class="note">${pending
  ? '设定成功后，这枚一次性口令立即作废，谁拿着它都进不来。'
  : '忘记当前口令只能由管理员重新签发一次性口令。'}</p>
<p class="note"><form method="post" action="/logout"><button type="submit" style="background:none;border:none;color:#8fb6ff;padding:0;margin:0;font:inherit;cursor:pointer;width:auto">先退出</button></form></p>
</main>
<script>
document.getElementById('password').addEventListener('submit', async event => {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  const box = document.getElementById('error')
  if (form.get('secret') !== form.get('confirm')) { box.textContent = '两次输入的口令不一致'; return }
  const payload = { secret: form.get('secret') }
  if (form.get('current')) payload.current = form.get('current')
  const response = await fetch('/password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  const body = await response.json().catch(() => ({}))
  if (response.ok) { location.replace(body.redirect || '/'); return }
  box.textContent = body.message ?? '设定失败'
})
</script></body></html>`

const noticePage = (title, message, status = 200) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body>
<main><h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(message)}</p><p class="note"><a href="/login" style="color:#8fb6ff">回到登录</a></p></main>
</body></html>`

/**
 * Front-door waiting page served directly by this process when a browser navigates
 * to `/` before the member's Host process has finished cold-starting or restarting.
 * Never modifies official DSH HTML documents (B1-009 / B6-001).
 */
const hostBootingPage = (organization, member) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>正在启动工作台 — ${escapeHtml(organization)}</title><style>${PAGE_STYLE}</style></head><body>
<main data-praxis-host-booting="true">
<h1>正在启动工作台</h1>
<p class="sub">正在为 <strong>${escapeHtml(member.name ? `${member.name} (${member.id})` : member.id)}</strong> 准备专属工作台服务，首次启动或模型配置变更后通常需要 15–40 秒，就绪后会自动进入。</p>
<div class="boot-status" role="status"><span class="boot-spinner" id="bootSpinner" aria-hidden="true"></span><span id="bootText">正在启动工作台服务…</span></div>
<div id="error" role="alert"></div>
<button type="button" id="bootRetry" hidden>重新尝试</button>
<p class="note">无需反复刷新页面；服务准备完成后会自动跳转。</p>
</main>
<script>
(() => {
  const startedAt = Date.now()
  const textEl = document.getElementById('bootText')
  const spinnerEl = document.getElementById('bootSpinner')
  const errorEl = document.getElementById('error')
  const retryBtn = document.getElementById('bootRetry')
  retryBtn.addEventListener('click', () => location.reload())
  let stopped = false
  const poll = async () => {
    if (stopped) return
    const elapsed = Math.max(1, Math.floor((Date.now() - startedAt) / 1000))
    try {
      const res = await fetch('/whoami', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
      if (res.status === 401 || res.status === 403) {
        stopped = true
        location.replace('/login')
        return
      }
      if (res.ok) {
        const body = await res.json().catch(() => ({}))
        const hs = body.hostState
        const memberId = body.member?.id || body.id
        const row = Array.isArray(body.hosts) ? body.hosts.find(h => h.member === memberId) : undefined
        const phase = hs?.phase ?? (row ? (row.stale ? 'restarting' : (row.ready ? 'ready' : 'starting')) : 'starting')
        if (phase === 'ready') {
          stopped = true
          textEl.textContent = '工作台已就绪，正在进入…'
          location.replace(location.href)
          return
        }
        if (phase === 'error') {
          stopped = true
          spinnerEl.hidden = true
          textEl.textContent = '工作台启动失败'
          errorEl.textContent = hs?.error || '成员服务未能正常启动，请点击重试或联系管理员。'
          retryBtn.hidden = false
          return
        }
        textEl.textContent = phase === 'restarting'
          ? '正在重启工作台服务以加载最新配置（已等待 ' + elapsed + ' 秒）…'
          : '正在启动工作台服务（已等待 ' + elapsed + ' 秒）…'
      }
    } catch {
      textEl.textContent = '正在等待服务响应（已等待 ' + elapsed + ' 秒）…'
    }
    if (!stopped) setTimeout(poll, 1200)
  }
  setTimeout(poll, 600)
})()
</script></body></html>`

function isBrowserDocumentNavigation(request) {
  const accept = String(request?.headers?.accept ?? '').toLowerCase()
  if (!accept.includes('text/html')) return false
  const dest = String(request?.headers?.['sec-fetch-dest'] ?? '').toLowerCase()
  if (dest !== '' && dest !== 'document') return false
  return true
}

const isSecureRequest = (request, setting) => {
  if (setting === true) return true
  if (setting === false) return false
  if (request?.socket?.encrypted === true) return true
  const proto = String(request?.headers?.['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase()
  return proto === 'https'
}

/**
 * Build the front door.
 *
 * @param options - `{ layout, sessions, supervisor, log, secureCookie }`.
 */
export function createFrontDoor(options) {
  const { layout, sessions, supervisor } = options
  const logLine = options.log ?? (() => {})
  const audit = options.audit ?? { record: () => {}, read: () => [] }
  const ocrProxy = options.ocrProxy ?? createOcrProxy({ layout, log: logLine })
  const admin = options.admin ?? createAdminApi({ layout, sessions, supervisor, audit, ocrProxy, log: logLine })
  const secureCookie = options.secureCookie
  const bootId = typeof options.bootId === 'string' && options.bootId ? options.bootId : randomUUID()

  const cookieFor = (token, maxAge, request) => serializeCookie(MEMBER_COOKIE, token, {
    maxAge,
    sameSite: 'Lax',
    httpOnly: true,
    secure: isSecureRequest(request, secureCookie),
  })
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
    if (code === 'password-change-required') return '需要设定密码'
    if (code === 'otp-expired') return '一次性口令已过期'
    return code
  }

  /**
   * Answer the organization's own surfaces: identity, console, admin API.
   *
   * Returning `false` means "this is not mine" and lets the caller proxy the
   * request to the member's Host. A pending account never gets that far: the check
   * below answers `true` for every path it is not allowed to use, so the Host is
   * not even started for someone who has not set a password.
   */
  const controlPlane = async (request, response, url, member) => {
    const method = request.method ?? 'GET'

    if (member !== undefined && isPending(member) && !PENDING_ALLOWED.has(url.pathname)) {
      const message = '这个账号还在用一次性口令，请先设定自己的密码'
      if (url.pathname.startsWith('/api/') || method !== 'GET') {
        json(response, 403, { error: 'password-change-required', message })
        return true
      }
      redirect(response, '/password')
      return true
    }

    if (url.pathname === '/health') {
      const roster = readRoster(layout)
      json(response, 200, {
        ok: true,
        bootId,
        organization: roster.id,
        initialized: isInitialized(roster),
        hosts: supervisor.status(),
        capabilities: capabilityReport(layout),
        // One shared composition: the digest says whether what boots is what was
        // snapshotted, and the breaker says whether it failed to boot already.
        plugins: {
          digest: profileDigestOf(layout),
          latestSnapshot: listSnapshots(layout)[0]?.id ?? null,
          breaker: readBreaker(layout)?.digest ?? null,
        },
      }, NO_STORE)
      return true
    }

    if (url.pathname === '/whoami') {
      if (member === undefined) {
        json(response, 401, { error: 'not-signed-in', bootId }, NO_STORE)
        return true
      }
      if (member.state !== 'active') {
        json(response, 403, { error: 'suspended', bootId }, NO_STORE)
        return true
      }
      json(response, 200, {
        bootId,
        member: publicMember(member),
        organization: organizationId(),
        hosts: supervisor.status(),
        ...(typeof supervisor.memberState === 'function' ? { hostState: supervisor.memberState(member.id) } : {}),
        // The shell reads this to decide how much workspace UI it may show; see
        // `apps/web/src/policy.mjs` for the matching refusal.
        workspaces: 'single',
        // A pending account is signed in but confined; a client that asks can say
        // why instead of rendering a wall of 403s.
        passwordChangeRequired: isPending(member),
      }, NO_STORE)
      return true
    }

    if (url.pathname === '/setup') {
      // Ownership is seeded by the process, never claimed by a browser. The path is
      // kept only so an old bookmark lands somewhere honest.
      if (method === 'GET') redirect(response, member === undefined ? '/login' : '/')
      else json(response, 404, { error: 'not-found', message: 'this instance has no setup page; the console seeds the first owner' })
      return true
    }

    if (url.pathname === '/login') {
      if (method === 'GET') {
        const roster = readRoster(layout)
        if (!isInitialized(roster)) {
          html(response, 503, noticePage('组织尚未初始化', '这个实例没有所有者账号。请重启服务让控制台播撒所有者，或用 --rotate-owner-otp 重签一次性口令。', 503))
          return true
        }
        if (member !== undefined) {
          redirect(response, safeNextPath(url.searchParams.get('next')))
          return true
        }
        html(response, 200, loginPage(roster.id))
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
      if (opened.error === 'ambiguous-name') {
        json(response, 409, {
          error: 'ambiguous-name',
          message: '机构内存在多个同名用户，请改用英文账号 ID 登录（或联系管理员在用户名后加注部门区分）',
        })
        return true
      }
      if (opened.error === 'suspended') {
        json(response, 403, { error: 'suspended', message: '该账号已停用' })
        return true
      }
      if (opened.error === 'otp-expired') {
        // Saying "expired" tells nobody anything they did not prove by typing the
        // right password; hiding it would leave them with no way forward.
        json(response, 401, { error: 'otp-expired', message: '一次性口令已过期，请联系管理员重新签发' })
        return true
      }
      if (opened.error !== undefined) {
        json(response, 401, { error: 'invalid-credentials', message: '账号或口令不正确' })
        return true
      }
      const maxAge = Math.max(0, Math.floor((opened.expiresAt - Date.now()) / 1000))
      logLine('login', { member: opened.member.id, role: opened.member.role, pending: opened.pendingActivation === true })
      json(
        response,
        200,
        { member: publicMember(opened.member), redirect: opened.pendingActivation === true ? '/password' : safeNextPath(body.value?.next) },
        { 'set-cookie': cookieFor(opened.token, maxAge, request) },
      )
      return true
    }

    if (url.pathname === '/password') {
      if (member === undefined) {
        if (method === 'GET') redirect(response, '/login')
        else json(response, 401, { error: 'not-signed-in' })
        return true
      }
      if (member.state !== 'active') {
        json(response, 403, { error: 'suspended', message: '该账号已停用' })
        return true
      }
      const pending = isPending(member)
      if (method === 'GET') {
        html(response, 200, passwordPage(publicMember(member), pending))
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
      const token = parseCookies(request.headers.cookie)[MEMBER_COOKIE]
      try {
        const roster = readRoster(layout)
        if (pending) {
          const { roster: next } = activateMember(roster, member.id, body.value?.secret)
          writeRoster(layout, next)
          // The seeded first owner is the only account whose one-time password is
          // also on disk; once they have a password, that file is spent.
          if (ownerOf(next)?.id === member.id) clearBootstrap(layout)
          audit.record(member.id, 'member.activate', { target: member.id })
        } else {
          const current = authenticate(roster, member.id, body.value?.current)
          if (current.outcome !== 'ok') {
            json(response, 401, { error: 'invalid-credentials', message: '当前口令不正确' })
            return true
          }
          writeRoster(layout, setSecret(roster, member.id, body.value?.secret))
          audit.record(member.id, 'member.password.change', { target: member.id })
        }
        // Everything except the session that just proved itself.
        sessions.revokeMember(member.id, token)
        logLine('password-set', { member: member.id, pending })
        json(response, 200, {
          changed: true,
          pendingActivation: false,
          redirect: member.role === 'member' ? '/' : '/admin',
        })
      } catch (error) {
        const answer = answerOf(error)
        json(response, answer.status, answer.body)
      }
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
      if (wantsJson) json(response, 200, { signedOut: true }, { 'set-cookie': cookieFor('', 0, request) })
      else redirect(response, '/login', 303, { 'set-cookie': cookieFor('', 0, request) })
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
      // Loopback internal OCR queue proxy authenticated strictly by per-boot host token (B7-003).
      if (url.pathname.startsWith('/_internal/ocr/')) {
        await ocrProxy.handleInternal(request, response, url)
        return
      }
      const member = memberOf(request)
      if (await controlPlane(request, response, url, member)) return

      if (!isInitialized(readRoster(layout))) {
        html(response, 503, noticePage('组织尚未初始化', '这个实例没有所有者账号。请重启服务让控制台播撒所有者，或用 --rotate-owner-otp 重签一次性口令。', 503))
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

      // When a browser navigates directly to `/` while the member's Host has not
      // finished cold-starting or restarting, answer immediately with the front
      // door's own waiting page and warm up the Host in the background (B6-001).
      if (
        (request.method ?? 'GET') === 'GET' &&
        url.pathname === '/' &&
        isBrowserDocumentNavigation(request) &&
        typeof supervisor.isReady === 'function' &&
        typeof supervisor.warmup === 'function' &&
        !supervisor.isReady(member.id)
      ) {
        void supervisor.warmup(member.id)
        html(response, 200, hostBootingPage(organizationId(), publicMember(member)), NO_STORE)
        return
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
      // A stream is a way in too: a pending account gets no socket, for the same
      // reason it gets no page.
      if (isPending(member)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      // Streams ride this socket, so the namespace check is by path only; every
      // denied endpoint is a unary call and never reaches here.
      if (url.pathname.startsWith('/admin')) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      // A stream is the page's own carrier, not work in progress: it must not make
      // the host un-replaceable, because a policy change has to reach the product
      // without a service restart (see `supervisor.ensure`).
      const target = await supervisor.ensure(member.id, { stream: true })
      const release = once(target.release ?? (() => {}))
      socket.once('close', release)
      forwardUpgrade(request, socket, head, target)
    } catch (error) {
      logLine('upgrade-failed', { error: String(error?.message ?? error) })
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    }
  })

  server.ocrProxy = ocrProxy
  return server
}
