/**
 * Web front-door disconnect recovery & session-expiry redirect.
 *
 * Background:
 * - Official `ConnectionController` retries WebSockets forever on disconnect because the
 *   browser `WebSocket` API hides HTTP 401/403 upgrade failures behind a generic close(1006).
 * - When the Web front door restarts (e.g., version upgrade / container recreation), in-memory
 *   login sessions are cleared and the door answers `HTTP/1.1 401 Unauthorized` to WebSocket
 *   upgrades, leaving open browser tabs spinning forever on "连接中".
 * - Conversely, if the user's session is still valid after a brief outage or member Host swap,
 *   probing `/whoami` lets us reload on a new `bootId` or immediately call `connection.reconnect()`
 *   once the door/host is back instead of waiting out long backoff timers.
 *
 * Desktop safety:
 * - Gated strictly behind `hasFrontDoor()`: Desktop never calls `/whoami` and registers nothing.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle, ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { hasFrontDoor, readWhoami, type WhoamiBody } from './door.js'

const INITIAL_PROBE_DELAY_MS = 800
const PROBE_INTERVAL_MS = 2_500
const RESTART_PROBE_INTERVAL_MS = 1_200
const RECONNECT_COOLDOWN_MS = 18_000
const RESTART_RECONNECT_COOLDOWN_MS = 2_500
const RESTART_NOTICE_TTL_MS = 120_000

export interface HostRestartNotice {
  readonly active: boolean
  readonly reason: 'models' | 'unknown'
  readonly action?: string
  readonly hostsReplaced?: number
  readonly since: number
}

const IDLE_RESTART_NOTICE: HostRestartNotice = Object.freeze({
  active: false,
  reason: 'unknown',
  since: 0,
})

let currentRestartNotice: HostRestartNotice = IDLE_RESTART_NOTICE
const restartNoticeListeners = new Set<() => void>()

function publishRestartNotice(next: HostRestartNotice): void {
  currentRestartNotice = next
  for (const listener of [...restartNoticeListeners]) {
    try {
      listener()
    } catch {
      // Isolate subscriber errors.
    }
  }
}

export const hostRestartNoticeSource = {
  getSnapshot: (): HostRestartNotice => currentRestartNotice,
  subscribe: (listener: () => void): (() => void) => {
    restartNoticeListeners.add(listener)
    return () => { restartNoticeListeners.delete(listener) }
  },
}

/** Parse a same-origin postMessage from `/admin` signaling a member Host restart. */
export function parseHostRestartMessage(
  data: unknown,
  origin?: string,
  expectedOrigin?: string,
): Omit<HostRestartNotice, 'active' | 'since'> | undefined {
  if (expectedOrigin && origin && origin !== expectedOrigin) return undefined
  if (!data || typeof data !== 'object') return undefined
  const record = data as Record<string, unknown>
  if (record.type !== 'workdsh:host-restarting') return undefined
  const reason = record.reason === 'models' ? 'models' : 'unknown'
  const action = typeof record.action === 'string' && record.action.trim() ? record.action.trim() : undefined
  const hostsReplaced = typeof record.hostsReplaced === 'number' && Number.isFinite(record.hostsReplaced)
    ? record.hostsReplaced
    : undefined
  return { reason, action, hostsReplaced }
}

export function setHostRestartingNotice(notice: Omit<HostRestartNotice, 'active' | 'since'>, now = Date.now()): void {
  publishRestartNotice({
    active: true,
    reason: notice.reason,
    action: notice.action,
    hostsReplaced: notice.hostsReplaced,
    since: now,
  })
}

export function clearHostRestartingNotice(): void {
  if (!currentRestartNotice.active) return
  publishRestartNotice(IDLE_RESTART_NOTICE)
}

export interface DoorProbeResult {
  readonly kind: 'network-error' | 'response'
  readonly status?: number
  readonly body?: WhoamiBody & { readonly error?: string }
}

export interface DoorProbeContext {
  readonly initialBootId?: string
  readonly memberId?: string
  readonly connectionState?: ConnectionState
  readonly sawOutage: boolean
  readonly restarting?: boolean
  readonly loginUrl: string
  readonly lastReconnectAt: number
  readonly now: number
  readonly reconnectCooldownMs?: number
}

export type DoorRecoveryDecision =
  | { readonly action: 'wait'; readonly markOutage?: boolean }
  | { readonly action: 'redirect'; readonly url: string }
  | { readonly action: 'reload' }
  | { readonly action: 'reconnect' }

/** Build `/login` (preserving current same-origin path+search as `?next=` when useful). */
export function loginUrlForLocation(loc?: Pick<Location, 'pathname' | 'search'>): string {
  if (!loc) return '/login'
  const pathname = typeof loc.pathname === 'string' ? loc.pathname : '/'
  const search = typeof loc.search === 'string' ? loc.search : ''
  if (
    !pathname ||
    pathname === '/' && !search ||
    pathname === '/login' ||
    pathname === '/logout' ||
    pathname === '/password' ||
    pathname.startsWith('/api/')
  ) {
    return '/login'
  }
  return `/login?next=${encodeURIComponent(`${pathname}${search}`)}`
}

/** Pure decision function for one `/whoami` probe outcome. */
export function evaluateDoorProbe(
  result: DoorProbeResult,
  context: DoorProbeContext,
): DoorRecoveryDecision {
  if (result.kind === 'network-error') {
    return { action: 'wait', markOutage: true }
  }
  const status = result.status ?? 0
  if (status === 0 || status >= 500) {
    return { action: 'wait', markOutage: true }
  }
  if (status === 401) {
    return { action: 'redirect', url: context.loginUrl }
  }
  if (status === 403) {
    if (result.body?.error === 'password-change-required') {
      return { action: 'redirect', url: '/password' }
    }
    return { action: 'redirect', url: context.loginUrl }
  }
  if (status >= 200 && status < 300) {
    const body = result.body
    if (body?.passwordChangeRequired === true) {
      return { action: 'redirect', url: '/password' }
    }
    if (context.initialBootId && body?.bootId && body.bootId !== context.initialBootId) {
      return { action: 'reload' }
    }
    if (context.connectionState !== 'connected') {
      const cooldown = context.reconnectCooldownMs ?? (context.restarting ? RESTART_RECONNECT_COOLDOWN_MS : RECONNECT_COOLDOWN_MS)
      const hostStatePhase = body?.hostState?.phase
      if (hostStatePhase === 'restarting' || hostStatePhase === 'starting') {
        return { action: 'wait' }
      }
      const hosts = Array.isArray(body?.hosts) ? body.hosts : undefined
      const memberHost = context.memberId && hosts
        ? hosts.find(h => h.member === context.memberId)
        : undefined
      if (memberHost?.stale === true) {
        return { action: 'wait' }
      }
      // If our host is already ready while the socket is still disconnected/backing off,
      // or we just came back from an outage, trigger an immediate reconnect (throttled so
      // we never abort an in-flight member Host cold start).
      const hostReady = hostStatePhase === 'ready' || (memberHost?.ready === true && memberHost?.stale !== true)
      const cooldownPassed = context.now - context.lastReconnectAt >= cooldown
      if (context.sawOutage || (hostReady && cooldownPassed)) {
        return { action: 'reconnect' }
      }
    }
    return { action: 'wait' }
  }
  return { action: 'wait' }
}

async function probeWhoami(fetchImpl: typeof fetch): Promise<DoorProbeResult> {
  try {
    const response = await fetchImpl('/whoami', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    })
    let body: (WhoamiBody & { readonly error?: string }) | undefined
    try {
      body = (await response.json()) as WhoamiBody & { readonly error?: string }
    } catch {
      body = undefined
    }
    return { kind: 'response', status: response.status, body }
  } catch {
    return { kind: 'network-error' }
  }
}

export interface DoorRecoveryRuntimeOptions {
  readonly fetchImpl?: typeof fetch
  readonly navigate?: (url: string) => void
  readonly reload?: () => void
  readonly currentLocation?: () => Pick<Location, 'pathname' | 'search'> | undefined
  readonly now?: () => number
  readonly initialDelayMs?: number
  readonly probeIntervalMs?: number
  readonly reconnectCooldownMs?: number
}

/**
 * Attach recovery watcher to a concrete `ConnectionHandle` (exported for unit tests).
 */
export function startDoorRecoveryWatcher(
  connection: Pick<ConnectionHandle, 'state' | 'reconnect'>,
  baseline: { readonly bootId?: string; readonly memberId?: string },
  options: DoorRecoveryRuntimeOptions = {},
): () => void {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const navigate = options.navigate ?? ((url: string) => { window.location.replace(url) })
  const reload = options.reload ?? (() => { window.location.reload() })
  const currentLocation = options.currentLocation ?? (() => (typeof window !== 'undefined' ? window.location : undefined))
  const now = options.now ?? Date.now
  const initialDelayMs = options.initialDelayMs ?? INITIAL_PROBE_DELAY_MS
  const probeIntervalMs = options.probeIntervalMs ?? PROBE_INTERVAL_MS
  const reconnectCooldownMs = options.reconnectCooldownMs ?? RECONNECT_COOLDOWN_MS

  let disposed = false
  let navigating = false
  let inflight = false
  let sawOutage = false
  let sawDisconnectDuringRestart = false
  let lastReconnectAt = 0
  let initialBootId = baseline.bootId
  let memberId = baseline.memberId
  let timer: ReturnType<typeof setTimeout> | undefined
  let restartExpiryTimer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const clearRestartExpiry = () => {
    if (restartExpiryTimer !== undefined) {
      clearTimeout(restartExpiryTimer)
      restartExpiryTimer = undefined
    }
  }

  const isRestarting = () => hostRestartNoticeSource.getSnapshot().active

  const isDisconnected = () => {
    const state = connection.state.getSnapshot()
    return state === 'connecting' || state === 'disconnected'
  }

  const scheduleNext = (delayMs: number) => {
    clearTimer()
    if (disposed || navigating || (!isDisconnected() && !isRestarting())) return
    timer = setTimeout(() => {
      timer = undefined
      void runProbe()
    }, delayMs)
  }

  const runProbe = async () => {
    if (disposed || navigating || inflight) return
    inflight = true
    try {
      const result = await probeWhoami(fetchImpl)
      if (disposed || navigating) return

      if (result.kind === 'response' && result.status === 200 && result.body) {
        if (!initialBootId && result.body.bootId) initialBootId = result.body.bootId
        const resolvedMemberId = result.body.member?.id ?? result.body.id
        if (!memberId && resolvedMemberId) memberId = resolvedMemberId
        const hsPhase = result.body.hostState?.phase
        if (isRestarting() && (hsPhase === 'restarting' || hsPhase === 'starting' || hsPhase === 'stopped')) {
          sawDisconnectDuringRestart = true
        }
        if (isRestarting() && sawDisconnectDuringRestart && hsPhase === 'ready' && connection.state.getSnapshot() === 'connected') {
          sawDisconnectDuringRestart = false
          clearRestartExpiry()
          clearHostRestartingNotice()
        }
      }

      const decision = evaluateDoorProbe(result, {
        initialBootId,
        memberId,
        connectionState: connection.state.getSnapshot(),
        sawOutage,
        restarting: isRestarting(),
        loginUrl: loginUrlForLocation(currentLocation()),
        lastReconnectAt,
        now: now(),
        reconnectCooldownMs,
      })

      if (decision.action === 'redirect') {
        navigating = true
        clearTimer()
        clearRestartExpiry()
        navigate(decision.url)
        return
      }
      if (decision.action === 'reload') {
        navigating = true
        clearTimer()
        clearRestartExpiry()
        reload()
        return
      }
      if (decision.action === 'reconnect') {
        sawOutage = false
        lastReconnectAt = now()
        connection.reconnect()
      } else if (decision.markOutage) {
        sawOutage = true
      }
    } finally {
      inflight = false
      if (!disposed && !navigating && (isDisconnected() || isRestarting())) {
        scheduleNext(isRestarting() ? Math.min(probeIntervalMs, RESTART_PROBE_INTERVAL_MS) : probeIntervalMs)
      }
    }
  }

  const onStateChange = () => {
    if (disposed || navigating) return
    if (connection.state.getSnapshot() === 'connected') {
      sawOutage = false
      if (isRestarting() && sawDisconnectDuringRestart) {
        sawDisconnectDuringRestart = false
        clearRestartExpiry()
        clearHostRestartingNotice()
      }
      if (!isRestarting()) clearTimer()
      return
    }
    if (isDisconnected()) {
      if (isRestarting()) sawDisconnectDuringRestart = true
      if (timer === undefined && !inflight) {
        scheduleNext(isRestarting() ? Math.min(initialDelayMs, RESTART_PROBE_INTERVAL_MS) : initialDelayMs)
      }
    }
  }

  const unsubscribe = connection.state.subscribe(onStateChange)
  if (isDisconnected()) scheduleNext(initialDelayMs)

  const onMessage = (event: MessageEvent) => {
    if (disposed || navigating) return
    const expectedOrigin = typeof window !== 'undefined' ? window.location.origin : undefined
    const parsed = parseHostRestartMessage(event.data, event.origin, expectedOrigin)
    if (!parsed) return
    sawDisconnectDuringRestart = isDisconnected()
    setHostRestartingNotice(parsed, now())
    clearRestartExpiry()
    restartExpiryTimer = setTimeout(() => {
      restartExpiryTimer = undefined
      clearHostRestartingNotice()
    }, RESTART_NOTICE_TTL_MS)
    scheduleNext(Math.min(probeIntervalMs, RESTART_PROBE_INTERVAL_MS))
  }

  const onWake = () => {
    if (disposed || navigating) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    clearTimer()
    void runProbe()
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onWake)
    window.addEventListener('message', onMessage)
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onWake)
  }

  return () => {
    disposed = true
    clearTimer()
    clearRestartExpiry()
    unsubscribe()
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', onWake)
      window.removeEventListener('message', onMessage)
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onWake)
    }
  }
}

/**
 * Install Web front-door recovery inside the official client harness.
 * No-ops completely on Desktop (where `hasFrontDoor()` is `false`).
 */
export function installDoorRecovery(ctx: Context): void {
  ctx.inject(['connection'] as never, (scope: Context) => {
    const connection = scope.get('connection') as Pick<ConnectionHandle, 'state' | 'reconnect'> | undefined
    if (!connection?.state || typeof connection.reconnect !== 'function') return

    let disposed = false
    let stopWatcher: (() => void) | undefined

    void hasFrontDoor().then(async present => {
      if (!present || disposed) return
      const initial = await readWhoami()
      if (disposed) return
      stopWatcher = startDoorRecoveryWatcher(connection, {
        bootId: initial?.bootId,
        memberId: initial?.member?.id ?? initial?.id,
      })
    })

    scope.effect(() => () => {
      disposed = true
      stopWatcher?.()
      stopWatcher = undefined
    }, 'workdsh.door-recovery')
  })
}
