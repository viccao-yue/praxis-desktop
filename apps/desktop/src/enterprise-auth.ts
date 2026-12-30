/** Main-process authentication; the opaque member token never enters a renderer or CLI. */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { enterpriseConnection } from './connection-mode.ts'
import { EnterpriseTransportError } from './enterprise-transport.ts'
import { pluginArchiveApiPath } from './enterprise-tooling-plugins.ts'

export interface EnterpriseMember {
  id: string
  organizationId: string
  organizationName: string
  displayName: string
  email: string
  role: 'OWNER' | 'ADMIN' | 'MEMBER'
  mustChangePassword: boolean
}

const RENEW_WINDOW_MS = 4 * 60 * 60 * 1000

/** Distinguishes authoritative revocation (401/403/ownership change) from transient blips. */
export class EnterpriseAuthError extends Error {
  constructor(message: string, readonly status?: number, readonly authoritative = false) {
    super(message)
  }
}

async function readProblemDetail(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (body && typeof body === 'object') {
      const candidate = (body as { detail?: unknown, error?: unknown }).detail ?? (body as { error?: unknown }).error
      if (typeof candidate === 'string') return candidate.trim().slice(0, 200)
    }
  } catch { /* fallback message remains */ }
  return ''
}

async function loginFailure(response: Response): Promise<Error> {
  if (response.status === 401) return new EnterpriseAuthError('账号或密码不正确', 401, true)
  // kaiwu login stays on this HTTP contract. Admin problem details use `detail`.
  const detail = await readProblemDetail(response)
  return new EnterpriseAuthError(detail || `企业登录失败 (${response.status})`, response.status, response.status === 403)
}

function member(value: unknown): EnterpriseMember {
  if (!value || typeof value !== 'object') throw new EnterpriseAuthError('企业后台返回了无效的成员信息', undefined, false)
  const m = value as Record<string, unknown>
  if (['id', 'organizationId', 'organizationName', 'displayName', 'email', 'role'].some(k => typeof m[k] !== 'string' || !(m[k] as string).length)
    || typeof m.mustChangePassword !== 'boolean' || !['OWNER', 'ADMIN', 'MEMBER'].includes(String(m.role))) {
    throw new EnterpriseAuthError('企业后台返回了无效的成员信息', undefined, false)
  }
  if (m.mustChangePassword) throw new EnterpriseAuthError('请先在企业后台修改初始密码，再登录 Desktop', 403, true)
  return { id: m.id as string, organizationId: m.organizationId as string, organizationName: m.organizationName as string,
    displayName: m.displayName as string, email: m.email as string, role: m.role as EnterpriseMember['role'], mustChangePassword: m.mustChangePassword }
}

const finiteTimestamp = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

export class EnterpriseLogin {
  readonly backendUrl: string
  readonly actor: EnterpriseMember
  #token: string
  #fetch: typeof fetch
  #lifetime = new AbortController()
  #expiresAt: number | undefined
  #renewalLimit: number | undefined
  #renewable = true
  #verifyInFlight: Promise<EnterpriseMember> | undefined
  #renewInFlight: Promise<boolean> | undefined
  private constructor(origin: string, token: string, actor: EnterpriseMember, request: typeof fetch, expiresAt?: number, renewalLimit?: number) {
    this.backendUrl = origin; this.#token = token; this.actor = Object.freeze(actor); this.#fetch = request
    this.#expiresAt = expiresAt; this.#renewalLimit = renewalLimit
  }
  static async login(origin: string, account: string, password: string, request: typeof fetch = fetch): Promise<EnterpriseLogin> {
    const backend = enterpriseConnection(origin).portalOrigin
    if (!account.trim() || !password || account.length > 254 || password.length > 512) throw new Error('请输入账号和密码')
    const response = await request(`${backend}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: account.trim(), password }),
      redirect: 'error', signal: AbortSignal.timeout(10_000),
    }).catch(error => {
      if (error instanceof EnterpriseTransportError) throw error
      throw new Error('无法连接企业后台，请检查地址、证书和网络')
    })
    if (!response.ok) throw await loginFailure(response)
    const result: unknown = await response.json()
    const data = result as { token?: unknown, member?: unknown, expiresAt?: unknown, renewalLimit?: unknown }
    if (!data || typeof data.token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/u.test(data.token)) throw new Error('企业登录响应无效')
    try {
      const verified = await request(`${backend}/api/auth/me`, { headers: { Authorization: `Bearer ${data.token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) })
        .catch(error => {
          if (error instanceof EnterpriseTransportError) throw error
          throw new Error('无法核验企业账号，请检查后台连接')
        })
      if (!verified.ok) throw new Error('企业账号核验失败')
      const actor = member(await verified.json())
      const admitted = data.member as { id?: unknown, organizationId?: unknown }
      if (!admitted || admitted.id !== actor.id || admitted.organizationId !== actor.organizationId) throw new Error('企业账号归属不一致')
      return new EnterpriseLogin(backend, data.token, actor, request, finiteTimestamp(data.expiresAt), finiteTimestamp(data.renewalLimit))
    } catch (error) {
      // Login already created a backend session, even though local admission has not succeeded.
      let revoked = false
      try {
        const response = await request(`${backend}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${data.token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) })
        revoked = response.ok || response.status === 401
      } catch { /* local admission remains refused */ }
      if (!revoked) throw new Error(`${error instanceof Error ? error.message : '企业账号核验失败'}；后台登录撤销尚未确认`)
      throw error
    }
  }
  async request(path: string, method = 'GET', body?: string, timeoutMs = 10_000): Promise<Response> {
    if (!this.#token) throw new EnterpriseAuthError('企业登录已退出', 401, true)
    this.#lifetime.signal.throwIfAborted()
    return this.#fetch(`${this.backendUrl}${path}`, {
      method, headers: { Authorization: `Bearer ${this.#token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body }), redirect: 'error', signal: AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(timeoutMs)]),
    })
  }
  async downloadPluginArchive(id: string): Promise<Uint8Array> {
    const response = await this.request(pluginArchiveApiPath(id), 'GET', undefined, 120_000)
    if (!response.ok) {
      const detail = await readProblemDetail(response)
      throw new Error(detail || `企业插件包下载失败 (${response.status})`)
    }
    const maxBytes = 64 * 1024 * 1024
    const contentLength = Number(response.headers.get('content-length') ?? '')
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new Error('企业插件包过大')
    }
    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength > maxBytes) throw new Error('企业插件包过大')
      return bytes
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('企业插件包过大')
      }
      chunks.push(value)
    }
    const result = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }
    return result
  }
  cancelRequests(): void { this.#lifetime.abort() }
  /** Extend the current desktop session within the backend's 4h renewal window (up to 72h). */
  async renewIfDue(): Promise<boolean> {
    if (!this.#token || !this.#renewable || this.#expiresAt === undefined || this.#renewalLimit === undefined) return false
    if (this.#expiresAt >= this.#renewalLimit || this.#expiresAt - Date.now() > RENEW_WINDOW_MS) return false
    if (this.#renewInFlight) return this.#renewInFlight
    const task = (async () => {
      try {
        const response = await this.request('/api/auth/desktop/renew', 'POST')
        if (response.status === 404 || response.status === 405) { this.#renewable = false; return false }
        if (!response.ok) return false
        const body = await response.json() as { expiresAt?: unknown }
        const next = finiteTimestamp(body?.expiresAt)
        if (next === undefined) return false
        this.#expiresAt = Math.max(this.#expiresAt ?? 0, next)
        return true
      } catch {
        return false
      } finally {
        this.#renewInFlight = undefined
      }
    })()
    this.#renewInFlight = task
    return task
  }
  /** Coalesce concurrent /api/auth/me checks without serving stale memberships across revocations. */
  async verify(): Promise<EnterpriseMember> {
    if (!this.#token) throw new EnterpriseAuthError('企业登录已退出', 401, true)
    if (this.#verifyInFlight) return this.#verifyInFlight
    const task = (async () => {
      try {
        let response: Response
        try { response = await this.request('/api/auth/me') }
        catch (error) {
          if (error instanceof EnterpriseAuthError) throw error
          throw new EnterpriseAuthError('企业后台暂时不可达', 503, false)
        }
        if (!response.ok) {
          const authoritative = response.status === 401 || response.status === 403
          const detail = await readProblemDetail(response)
          throw new EnterpriseAuthError(detail || `企业认证无效 (${response.status})`, response.status, authoritative)
        }
        const current = member(await response.json())
        if (current.id !== this.actor.id || current.organizationId !== this.actor.organizationId) {
          throw new EnterpriseAuthError('企业账号归属已改变，请重新登录', 401, true)
        }
        return current
      } finally {
        this.#verifyInFlight = undefined
      }
    })()
    this.#verifyInFlight = task
    return task
  }
  async logout(): Promise<boolean> {
    const token = this.#token
    this.#token = ''; this.cancelRequests()
    if (!token) return true
    try {
      const r = await this.#fetch(`${this.backendUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) })
      return r.ok || r.status === 401
    }
    catch { return false }
  }
}

export interface Authority {
  url: string
  key: string
  close(): Promise<void>
}

/** A capability-protected loopback bridge with a closed set of member-authorized operations. */
export async function startEnterpriseAuthority(login: EnterpriseLogin, deviceId: string, onLogout: () => void, onInvalid: (reason?: string) => void): Promise<Authority> {
  const key = randomBytes(32).toString('hex')
  const expected = Buffer.from(`Bearer ${key}`)
  let closing = false
  const server: Server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const reject = (status: number, message: string): void => { if (res.destroyed) return; res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: message })) }
    if (closing) { reject(401, 'Desktop is signing out'); return }
    const supplied = Buffer.from(req.headers.authorization ?? '')
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { reject(401, 'Desktop authentication required'); return }
    if (req.headers.origin) { reject(403, 'Browser requests are not admitted'); return }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/auth/logout' && req.method === 'POST' && !url.search) {
      closing = true; login.cancelRequests()
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"local":true}')
      res.once('finish', () => { setTimeout(onLogout, 100) }); return
    }
    const auth = ['/auth/me', '/api/auth/me'].includes(url.pathname) && req.method === 'GET' && !url.search
    const ingest = url.pathname === '/visible-sessions/ingest' && ['GET', 'POST', 'DELETE'].includes(req.method ?? '')
    const collaboration = !url.search && ((req.method === 'GET' && /^\/api\/collaboration\/(?:contract|colleagues|inbox|sent|notifications|(?:materials|handoffs)\/[\w-]{1,160}|handoffs\/[\w-]{1,160}\/messages)$/.test(url.pathname)) || (req.method === 'POST' && /^\/api\/collaboration\/(?:materials|handoffs|notifications\/[\w-]{1,160}\/read|handoffs\/[\w-]{1,160}\/(?:messages|complete))$/.test(url.pathname)));
    const extension = !url.search && ['GET', 'POST'].includes(req.method ?? '') && /^\/api\/extensions\/[a-z][a-z0-9-]{0,63}\/[a-z][a-z0-9-]{0,63}$/.test(url.pathname)
    const tooling = url.pathname === '/api/member/tooling' && req.method === 'GET' && !url.search
    if (!auth && !ingest && !collaboration && !extension && !tooling) { reject(404, 'Unknown Desktop operation'); return }
    let current: EnterpriseMember
    try { current = await login.verify() } catch (error) {
      if (closing) { reject(401, 'Desktop is signing out'); return }
      const authError = error instanceof EnterpriseAuthError ? error : undefined
      // Only authoritative rejections terminate the workspace; transient 5xx/network blips fail this call.
      if (authError && !authError.authoritative) {
        reject(authError.status && authError.status >= 500 ? authError.status : 503, authError.message || 'Enterprise backend temporarily unavailable')
        return
      }
      const message = authError?.message || 'Enterprise authorization unavailable'
      reject(authError?.status === 403 ? 403 : 401, message)
      closing = true; login.cancelRequests(); setImmediate(() => onInvalid(message))
      return
    }
    if (closing) { reject(401, 'Desktop is signing out'); return }
    if (auth) {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ...current, deviceId, backendUrl: login.backendUrl })); return
    }
    if (collaboration || extension || tooling) {
      try {
        let body: string | undefined;
        if(req.method==='POST') {
          if(!req.headers['content-type']?.startsWith('application/json')) { reject(400,'JSON required'); return }
          const chunks:Buffer[]=[];let size=0;
          for await(const part of req) { const chunk=Buffer.from(part);size+=chunk.length;if(size>8*1024*1024){reject(413,'Body too large');return}chunks.push(chunk) }
          body=Buffer.concat(chunks).toString('utf8');JSON.parse(body);
        }
        const response=await login.request(url.pathname,req.method,body);
        if(closing)return;
        if(!response.ok){
          const detail=await readProblemDetail(response);
          reject(response.status, detail || (tooling ? 'Enterprise tooling rejected' : extension ? 'Enterprise extension rejected' : 'Enterprise collaboration rejected'));
          return;
        }
        res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(await response.json()));
      } catch {reject(502, tooling ? 'Enterprise tooling unavailable' : extension ? 'Enterprise extension unavailable' : 'Enterprise collaboration unavailable')}
      return;
    }
    try {
      let body: string | undefined
      let target = '/api/member/visible-sessions'
      if (req.method === 'POST') {
        if (url.search || !req.headers['content-type']?.startsWith('application/json')) { reject(400, 'JSON required'); return }
        const chunks: Buffer[] = []; let size = 0
        for await (const part of req) {
          const chunk = Buffer.from(part); size += chunk.length
          if (size > 2 * 1024 * 1024) { reject(413, 'Body too large'); return }
          chunks.push(chunk)
        }
        body = Buffer.concat(chunks).toString('utf8')
        const data: unknown = JSON.parse(body)
        if (!data || typeof data !== 'object' || (data as { deviceId?: unknown }).deviceId !== deviceId) { reject(403, 'Device mismatch'); return }
      } else {
        const session = url.searchParams.get('sessionId')
        if (!session || session.length > 256 || [...url.searchParams.keys()].some(k => k !== 'sessionId') || url.searchParams.getAll('sessionId').length !== 1) { reject(400, 'Session required'); return }
        target += `?${new URLSearchParams({ deviceId, sessionId: session })}`
      }
      if (closing) { reject(401, 'Desktop is signing out'); return }
      const response = await login.request(target, req.method, body)
      if (closing) return
      // Never relay arbitrary upstream headers, cookies, secrets or diagnostics.
      if (!response.ok) {
        const detail = await readProblemDetail(response)
        reject(response.status, detail || 'Enterprise body synchronization rejected')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(await response.json()))
    } catch { reject(502, 'Enterprise body synchronization unavailable') }
  })
  server.requestTimeout = 15_000; server.headersTimeout = 10_000
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Desktop authority did not start')
  return { url: `http://127.0.0.1:${address.port}`, key, close: async () => { closing = true; login.cancelRequests(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}
