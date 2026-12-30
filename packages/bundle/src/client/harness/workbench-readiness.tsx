/**
 * Native Cordis / Slot readiness gate for workbench bootstrap, empty-workspace guard,
 * and live host-restart / reconnect status (B6-001 / B6-002).
 *
 * Design:
 * - Zero official source patches and zero CSS hiding hacks for fake empty states.
 * - While initial connection/session/workspace snapshots are loading or restoring:
 *   1. Shadow `sidebar.workspaces` at `priority: -10` (declaring NO children, so all
 *      official & third-party child slots stay intact) with a native loading skeleton,
 *      then `dispose()` the shadow registration the instant data & main session settle.
 *   2. Short-circuit `conversation.hero.frame` (official `hoc` slot) with a native
 *      centered loading view so "选择工作区" / "选择一个工作区开始" never mount.
 *   3. If an empty `sessionId === undefined` hero ever occurs after boot (e.g., archiving
 *      the last session), automatically invoke `uiWorkspace.startSession()` instead of
 *      exposing a workspace picker prompt.
 * - After boot settles, surface host restarts (model policy changes) and disconnects via
 *   a non-intrusive `shell.overlay` banner without clearing the user's current view.
 */
import * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle, ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import { hostRestartNoticeSource, type HostRestartNotice } from './door-recovery.js'

export type WorkbenchReadinessPhase =
  | 'connecting'
  | 'loading-data'
  | 'restoring-session'
  | 'ready'
  | 'restarting'
  | 'reconnecting'
  | 'error'

export interface ReadinessInputs {
  readonly connectionState?: ConnectionState
  readonly sessionsPhase: 'pending' | 'ready'
  readonly workspacesPhase: 'pending' | 'ready'
  readonly workspacesStreamState: 'loading' | 'idle' | 'error'
  readonly hasAnySession?: boolean
  readonly hasMainSession: boolean
  readonly activePanelId: string | null
  readonly bootSettled: boolean
  readonly elapsedWaitSec?: number
  readonly stalled?: boolean
  readonly hostRestarting: boolean
  readonly restartReason?: HostRestartNotice['reason']
  readonly restartAction?: string
}

export interface WorkbenchReadinessSnapshot {
  readonly phase: WorkbenchReadinessPhase
  readonly bootSettled: boolean
  readonly hasMainSession: boolean
  readonly showSidebarLoading: boolean
  readonly showConversationLoading: boolean
  readonly showOverlayBanner: boolean
  readonly showFallbackActions: boolean
  readonly title: string
  readonly detail: string
}

const SLOW_LOADING_HINT_SEC = 8

/** Pure state machine deciding which native Slot gates are active. */
export function computeWorkbenchReadiness(input: ReadinessInputs): WorkbenchReadinessSnapshot {
  const dataReady = input.sessionsPhase === 'ready' && input.workspacesPhase === 'ready'
  const hasAnySession = input.hasAnySession === true || input.hasMainSession
  const elapsedSec = typeof input.elapsedWaitSec === 'number' && input.elapsedWaitSec > 0
    ? Math.floor(input.elapsedWaitSec)
    : 0
  const isSlow = elapsedSec >= SLOW_LOADING_HINT_SEC
  const showFallbackActions = input.stalled === true
  // Once real history sessions are loaded, release the sidebar immediately so the user
  // can browse/open any history session instead of waiting on blank-session creation.
  // For brand-new accounts with 0 sessions, hold the skeleton until the initial blank
  // session arrives so official WorkspaceBrowser never flashes "暂无会话".
  const sidebarReady = dataReady && (hasAnySession || input.activePanelId !== null)

  if (input.hostRestarting) {
    const title = '工作台服务正在重启'
    const detail = input.restartReason === 'models'
      ? '模型配置已更新，正在重启工作台服务并重新连接，请稍候…'
      : '工作台服务正在重启并重新连接，请稍候…'
    return {
      phase: 'restarting',
      bootSettled: input.bootSettled,
      hasMainSession: input.hasMainSession,
      showSidebarLoading: !input.bootSettled && !sidebarReady,
      showConversationLoading: !input.bootSettled,
      showOverlayBanner: input.bootSettled,
      showFallbackActions: false,
      title,
      detail,
    }
  }

  if (input.bootSettled) {
    if (input.connectionState === 'connecting' || input.connectionState === 'disconnected') {
      return {
        phase: 'reconnecting',
        bootSettled: true,
        hasMainSession: input.hasMainSession,
        showSidebarLoading: false,
        showConversationLoading: false,
        showOverlayBanner: true,
        showFallbackActions: false,
        title: '正在重新连接工作台',
        detail: '与工作台服务的连接已中断，正在自动重新连接，请稍候…',
      }
    }
    return {
      phase: 'ready',
      bootSettled: true,
      hasMainSession: input.hasMainSession,
      showSidebarLoading: false,
      showConversationLoading: false,
      showOverlayBanner: false,
      showFallbackActions: false,
      title: '',
      detail: '',
    }
  }

  // Only surface a hard error screen when DSH genuinely reports a stream failure.
  if (input.workspacesStreamState === 'error') {
    return {
      phase: 'error',
      bootSettled: false,
      hasMainSession: input.hasMainSession,
      showSidebarLoading: !sidebarReady,
      showConversationLoading: !input.hasMainSession,
      showOverlayBanner: false,
      showFallbackActions: true,
      title: '工作台数据加载失败',
      detail: dataReady
        ? '会话列表已加载，但工作台数据同步失败，请点击重试或刷新页面。'
        : '未能完成工作台与会话列表加载，请点击重试或刷新页面。',
    }
  }

  if (
    input.connectionState === undefined ||
    input.connectionState === 'connecting' ||
    input.connectionState === 'disconnected'
  ) {
    return {
      phase: 'connecting',
      bootSettled: false,
      hasMainSession: input.hasMainSession,
      showSidebarLoading: true,
      showConversationLoading: true,
      showOverlayBanner: false,
      showFallbackActions,
      title: '正在连接工作台服务…',
      detail: showFallbackActions
        ? `连接耗时较长（已等待 ${elapsedSec} 秒），仍在自动重连；你也可以手动重试或刷新页面。`
        : isSlow
          ? `正在建立连接并读取账号环境（已等待 ${elapsedSec} 秒），就绪后会自动进入，无需刷新。`
          : '正在建立连接并读取账号环境，请稍候…',
    }
  }

  if (!dataReady) {
    return {
      phase: 'loading-data',
      bootSettled: false,
      hasMainSession: input.hasMainSession,
      showSidebarLoading: true,
      showConversationLoading: true,
      showOverlayBanner: false,
      showFallbackActions,
      title: '正在加载历史会话…',
      detail: showFallbackActions
        ? `历史会话同步耗时较长（已等待 ${elapsedSec} 秒），仍在继续加载；如长时间无变化可尝试重试或刷新。`
        : isSlow
          ? `正在同步工作台与历史会话列表（已等待 ${elapsedSec} 秒），完成后会自动显示，无需刷新。`
          : '正在同步工作台与历史会话列表，请稍候…',
    }
  }

  if (!input.hasMainSession) {
    const canOpenHistory = hasAnySession
    return {
      phase: 'restoring-session',
      bootSettled: false,
      hasMainSession: false,
      showSidebarLoading: !sidebarReady,
      showConversationLoading: true,
      showOverlayBanner: false,
      showFallbackActions,
      title: '正在准备对话环境…',
      detail: showFallbackActions
        ? (canOpenHistory
          ? `仍在等待新建对话就绪（已等待 ${elapsedSec} 秒）；你可以先从左侧直接打开历史会话，或手动重新准备。`
          : `仍在等待工作台对话环境就绪（已等待 ${elapsedSec} 秒）；如长时间无变化可点击重新准备或刷新页面。`)
        : isSlow
          ? (canOpenHistory
            ? `服务冷启动后首次初始化对话环境耗时较长（已等待 ${elapsedSec} 秒），完成后会自动进入，无需刷新；也可以先从左侧打开历史会话。`
            : `服务冷启动后首次初始化对话环境耗时较长（已等待 ${elapsedSec} 秒），完成后会自动进入，无需刷新。`)
          : '正在初始化当前会话，请稍候…',
    }
  }

  return {
    phase: 'ready',
    bootSettled: true,
    hasMainSession: true,
    showSidebarLoading: false,
    showConversationLoading: false,
    showOverlayBanner: false,
    showFallbackActions: false,
    title: '',
    detail: '',
  }
}

interface WorkspaceListSnapshot {
  readonly items: readonly { readonly workspaceId: string; readonly sessionIds?: readonly string[] }[]
  readonly archivedSessionIds?: readonly string[]
  readonly phase: 'pending' | 'ready'
  readonly state: 'loading' | 'idle' | 'error'
  readonly error: unknown
}

interface WorkspacesServiceLike {
  readonly list: {
    getSnapshot(): WorkspaceListSnapshot
    subscribe(listener: () => void): () => void
  }
}

interface UiWorkspaceServiceLike {
  startSession(workspaceId?: string, options?: unknown): void
}

const READINESS_STYLE_ID = 'workdsh-readiness-styles'
const READINESS_CSS = `
@keyframes wd-ready-spin { to { transform: rotate(360deg); } }
@keyframes wd-ready-pulse { 0%, 100% { opacity: 0.42; } 50% { opacity: 0.85; } }
.wd-sb-load {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px));
  color: var(--dsw-alias-label-secondary, #8b949e);
  font-size: 13px;
  user-select: none;
}
.wd-sb-load-rail {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  color: var(--dsw-alias-label-secondary, #8b949e);
}
.wd-sb-load-head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary, #8b949e);
}
.wd-ready-spinner {
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, currentColor 24%, transparent);
  border-top-color: var(--dsw-alias-state-business-primary, #3b82f6);
  flex: none;
  animation: wd-ready-spin 0.85s linear infinite;
}
.wd-ready-spinner-lg {
  width: 24px;
  height: 24px;
  border-width: 2.5px;
}
.wd-sb-skel-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.wd-sb-skel-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 4px;
}
.wd-sb-skel-bar {
  height: 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-skeleton, rgba(128, 128, 128, 0.14));
  animation: wd-ready-pulse 1.5s ease-in-out infinite;
}
.wd-conv-load {
  box-sizing: border-box;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  width: 100%;
  height: 100%;
  min-height: 280px;
  padding: 24px;
  color: var(--dsw-alias-label-primary, inherit);
  text-align: center;
}
.wd-conv-load-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 360px;
  padding: 20px 24px;
  border-radius: var(--dsw-radius-lg, 14px);
  background: transparent;
}
.wd-conv-load-title {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
  line-height: 22px;
  color: var(--dsw-alias-label-primary, inherit);
}
.wd-conv-load-detail {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary, #8b949e);
}
.wd-conv-load-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
.wd-ready-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.3));
  background: var(--dsw-alias-button-elevated-fill, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.wd-ready-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
}
.wd-ready-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-state-business-primary, #2f6fed);
  color: #fff;
}
.wd-ready-btn-primary:hover {
  opacity: 0.92;
}
.wd-conn-banner-wrap {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 90;
  pointer-events: none;
  max-width: calc(100vw - 32px);
}
.wd-conn-banner {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
  background: var(--dsw-alias-bg-layer-2, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}
@media (prefers-reduced-motion: reduce) {
  .wd-ready-spinner, .wd-sb-skel-bar { animation: none; }
}
`

type TimerHandle = ReturnType<typeof setTimeout> | number

function scheduleTimer(callback: () => void, delayMs: number): TimerHandle | undefined {
  if (typeof globalThis.setTimeout === 'function') return globalThis.setTimeout(callback, delayMs)
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') return window.setTimeout(callback, delayMs)
  return undefined
}

function cancelTimer(handle: TimerHandle | undefined): void {
  if (handle === undefined) return
  if (typeof globalThis.clearTimeout === 'function') {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>)
    return
  }
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(handle as number)
  }
}

function ensureReadinessStyles(): void {
  if (typeof document === 'undefined' || !document.head) return
  if (typeof document.getElementById === 'function' && document.getElementById(READINESS_STYLE_ID)) return
  if (typeof document.querySelector === 'function' && document.querySelector(`#${READINESS_STYLE_ID}`)) return
  const style = document.createElement('style')
  style.id = READINESS_STYLE_ID
  style.textContent = READINESS_CSS
  document.head.append(style)
}

function hasRetainedMainSession(
  sessions: ISessions,
  workspaces?: WorkspaceListSnapshot,
): boolean {
  const byId = sessions.list.getSnapshot().byId
  const main = Object.values(byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
  if (!main) return false
  if (!main.blank || workspaces === undefined) return true
  // For a blank hero session, wait until the workspace projection includes it so
  // ConversationContent never briefly evaluates `chipTitle === undefined` ("选择一个工作区开始").
  if (workspaces.items.some(ws => Array.isArray(ws.sessionIds) && ws.sessionIds.includes(main.id))) {
    return true
  }
  return typeof main.cwd === 'string' && main.cwd.length > 0 && workspaces.phase !== 'ready'
}

const SKELETON_WIDTHS = ['78%', '62%', '86%', '54%', '71%'] as const

export function SidebarSessionsLoading(props: {
  readonly wide?: boolean
  readonly useReadiness: <T>(selector: (state: WorkbenchReadinessSnapshot) => T) => T
}): React.ReactElement {
  React.useEffect(() => { ensureReadinessStyles() }, [])
  const phase = props.useReadiness(s => s.phase)
  const title = props.useReadiness(s => s.title)

  if (props.wide === false) {
    return (
      <div
        className="wd-sb-load-rail"
        role="status"
        aria-label={title || '正在加载历史会话…'}
        data-praxis-sidebar-loading={phase}
      >
        <span className="wd-ready-spinner" aria-hidden="true" />
      </div>
    )
  }

  return (
    <div
      className="wd-sb-load"
      role="status"
      aria-live="polite"
      data-praxis-sidebar-loading={phase}
    >
      <div className="wd-sb-load-head">
        <span className="wd-ready-spinner" aria-hidden="true" />
        <span>{title || '正在加载历史会话…'}</span>
      </div>
      <div className="wd-sb-skel-list" aria-hidden="true">
        {SKELETON_WIDTHS.map((width, index) => (
          <div className="wd-sb-skel-row" key={index}>
            <span className="wd-sb-skel-bar" style={{ width }} />
          </div>
        ))}
      </div>
    </div>
  )
}

export function ConversationLoadingFrame(props: {
  readonly hero?: boolean
  readonly children?: React.ReactNode
  readonly useReadiness: <T>(selector: (state: WorkbenchReadinessSnapshot) => T) => T
  readonly retrySession: () => void
  readonly reloadPage: () => void
}): React.ReactElement {
  React.useEffect(() => { ensureReadinessStyles() }, [])
  const readiness = props.useReadiness(s => s)

  // Never let the official "选择工作区 / 选择一个工作区开始" empty hero mount.
  const emptyHeroWithoutSession = props.hero === true && !readiness.hasMainSession
  const shouldGate = readiness.showConversationLoading || emptyHeroWithoutSession

  const autoStartAttemptedRef = React.useRef(false)
  React.useEffect(() => {
    if (!emptyHeroWithoutSession) {
      autoStartAttemptedRef.current = false
      return
    }
    if (!readiness.bootSettled || readiness.phase !== 'ready' || autoStartAttemptedRef.current) {
      return
    }
    const timer = scheduleTimer(() => {
      autoStartAttemptedRef.current = true
      props.retrySession()
    }, 400)
    return () => { cancelTimer(timer) }
  }, [emptyHeroWithoutSession, readiness.bootSettled, readiness.phase, props.retrySession])

  if (!shouldGate) {
    return <>{props.children}</>
  }

  if (readiness.phase === 'error') {
    return (
      <div className="wd-conv-load" role="alert" data-praxis-workbench-loading="error">
        <div className="wd-conv-load-card">
          <p className="wd-conv-load-title">{readiness.title}</p>
          <p className="wd-conv-load-detail">{readiness.detail}</p>
          <div className="wd-conv-load-actions">
            <button type="button" className="wd-ready-btn wd-ready-btn-primary" onClick={props.retrySession}>
              重试
            </button>
            <button type="button" className="wd-ready-btn" onClick={props.reloadPage}>
              刷新页面
            </button>
          </div>
        </div>
      </div>
    )
  }

  const title = readiness.showConversationLoading
    ? (readiness.title || '正在加载工作台…')
    : '正在准备新会话…'
  const detail = readiness.showConversationLoading
    ? (readiness.detail || '正在同步工作台与历史会话列表，请稍候…')
    : '正在自动进入默认工作台，请稍候…'

  return (
    <div
      className="wd-conv-load"
      role="status"
      aria-live="polite"
      data-praxis-workbench-loading={readiness.showConversationLoading ? readiness.phase : 'preparing-session'}
    >
      <div className="wd-conv-load-card">
        <span className="wd-ready-spinner wd-ready-spinner-lg" aria-hidden="true" />
        <p className="wd-conv-load-title">{title}</p>
        <p className="wd-conv-load-detail">{detail}</p>
        {readiness.showConversationLoading && readiness.showFallbackActions ? (
          <div className="wd-conv-load-actions">
            <button type="button" className="wd-ready-btn" onClick={props.retrySession}>
              重新准备
            </button>
            <button type="button" className="wd-ready-btn" onClick={props.reloadPage}>
              刷新页面
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function ConnectionStatusBanner(props: {
  readonly useReadiness: <T>(selector: (state: WorkbenchReadinessSnapshot) => T) => T
  readonly reconnect: () => void
}): React.ReactElement | null {
  React.useEffect(() => { ensureReadinessStyles() }, [])
  const show = props.useReadiness(s => s.showOverlayBanner)
  const phase = props.useReadiness(s => s.phase)
  const detail = props.useReadiness(s => s.detail)

  if (!show) return null

  return (
    <div className="wd-conn-banner-wrap">
      <div className="wd-conn-banner" role="status" aria-live="polite" data-praxis-connection-banner={phase}>
        <span className="wd-ready-spinner" aria-hidden="true" />
        <span>{detail}</span>
        {phase === 'reconnecting' ? (
          <button type="button" className="wd-ready-btn" onClick={props.reconnect}>
            立即重连
          </button>
        ) : null}
      </div>
    </div>
  )
}

const SLOW_LOADING_HINT_MS = SLOW_LOADING_HINT_SEC * 1_000
const BOOT_STALLED_FALLBACK_MS = 90_000
const WAIT_TICK_MS = 1_000

/**
 * Install the native Slot readiness gate inside `workdsh-client`.
 * Synchronously registers both `sidebar.workspaces` (priority -10) and
 * `conversation.hero.frame` (hoc) so frame 0 renders clean loading states.
 */
export function installWorkbenchReadiness(ctx: Context): void {
  const sessions = ctx.sessions as unknown as ISessions
  let connection: Pick<ConnectionHandle, 'state' | 'reconnect'> | undefined
  let workspaces: WorkspacesServiceLike | undefined
  let uiWorkspace: UiWorkspaceServiceLike | undefined

  let bootSettled = false
  let waitStartedAt = Date.now()
  let elapsedWaitSec = 0
  let stalled = false
  let waitTickTimer: TimerHandle | undefined
  let stalledTimer: TimerHandle | undefined

  const listeners = new Set<() => void>()

  const readInputs = (): ReadinessInputs => {
    const sessionSnap = sessions.list.getSnapshot()
    const wsSnap = workspaces?.list.getSnapshot()
    const connState = connection?.state.getSnapshot()
    const panelInfo = (ctx.layout as { panelInfo?: { getSnapshot(): { activePanelId: string | null } } }).panelInfo?.getSnapshot()
    const restart = hostRestartNoticeSource.getSnapshot()
    const hasMain = hasRetainedMainSession(sessions, wsSnap)
    const archived = new Set(wsSnap?.archivedSessionIds ?? [])
    const hasAnySession = Boolean(
      wsSnap?.items.some(ws =>
        Array.isArray(ws.sessionIds) && ws.sessionIds.some(id => Boolean(sessionSnap.byId[id]) && !archived.has(id)),
      ),
    )
    return {
      connectionState: connState,
      sessionsPhase: sessionSnap.phase === 'ready' ? 'ready' : 'pending',
      workspacesPhase: wsSnap?.phase === 'ready' ? 'ready' : 'pending',
      workspacesStreamState: wsSnap?.state ?? 'loading',
      hasAnySession,
      hasMainSession: hasMain,
      activePanelId: panelInfo?.activePanelId ?? null,
      bootSettled,
      elapsedWaitSec,
      stalled,
      hostRestarting: restart.active,
      restartReason: restart.reason,
      restartAction: restart.action,
    }
  }

  let snapshot: WorkbenchReadinessSnapshot = computeWorkbenchReadiness(readInputs())

  const clearTimers = () => {
    if (waitTickTimer !== undefined) {
      cancelTimer(waitTickTimer)
      waitTickTimer = undefined
    }
    if (stalledTimer !== undefined) {
      cancelTimer(stalledTimer)
      stalledTimer = undefined
    }
  }

  const startDefaultSession = () => {
    const firstWorkspaceId = workspaces?.list.getSnapshot().items[0]?.workspaceId
    uiWorkspace?.startSession(firstWorkspaceId)
  }

  let sidebarSlotDeclared = false
  let disposeSidebarLoading: (() => void) | undefined

  const readinessSource = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  const syncSidebarSlot = () => {
    const shouldMount = sidebarSlotDeclared && snapshot.showSidebarLoading
    if (shouldMount && !disposeSidebarLoading) {
      disposeSidebarLoading = ctx.slots.register(
        {
          name: 'sidebar.workspaces',
          priority: -10,
          inject: () => ({ hooks: { readiness: readinessSource } }),
        } as any,
        SidebarSessionsLoading,
      )
    } else if (!shouldMount && disposeSidebarLoading) {
      const dispose = disposeSidebarLoading
      disposeSidebarLoading = undefined
      dispose()
    }
  }

  const scheduleSlowWaitTick = (delayMs: number) => {
    if (waitTickTimer !== undefined) cancelTimer(waitTickTimer)
    waitTickTimer = scheduleTimer(() => {
      waitTickTimer = undefined
      if (bootSettled) return
      elapsedWaitSec = Math.max(SLOW_LOADING_HINT_SEC, Math.floor((Date.now() - waitStartedAt) / 1000))
      reconcile()
      if (!bootSettled) scheduleSlowWaitTick(WAIT_TICK_MS)
    }, delayMs)
  }

  const armBootstrapTimers = () => {
    clearTimers()
    waitStartedAt = Date.now()
    elapsedWaitSec = 0
    stalled = false
    scheduleSlowWaitTick(SLOW_LOADING_HINT_MS)
    stalledTimer = scheduleTimer(() => {
      stalledTimer = undefined
      if (!bootSettled) {
        stalled = true
        elapsedWaitSec = Math.max(Math.floor(BOOT_STALLED_FALLBACK_MS / 1000), Math.floor((Date.now() - waitStartedAt) / 1000))
        reconcile()
      }
    }, BOOT_STALLED_FALLBACK_MS)
  }

  const reconcile = () => {
    const raw = readInputs()
    const dataReady = raw.sessionsPhase === 'ready' && raw.workspacesPhase === 'ready'

    if (!bootSettled && dataReady && raw.hasMainSession) {
      bootSettled = true
      stalled = false
      elapsedWaitSec = 0
      clearTimers()
    }

    const next = computeWorkbenchReadiness(readInputs())
    const changed =
      next.phase !== snapshot.phase ||
      next.bootSettled !== snapshot.bootSettled ||
      next.hasMainSession !== snapshot.hasMainSession ||
      next.showSidebarLoading !== snapshot.showSidebarLoading ||
      next.showConversationLoading !== snapshot.showConversationLoading ||
      next.showOverlayBanner !== snapshot.showOverlayBanner ||
      next.showFallbackActions !== snapshot.showFallbackActions ||
      next.title !== snapshot.title ||
      next.detail !== snapshot.detail

    snapshot = next
    syncSidebarSlot()

    if (changed) {
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch {
          // Isolate subscriber errors.
        }
      }
    }
  }

  const retrySession = () => {
    if (!bootSettled) armBootstrapTimers()
    try {
      startDefaultSession()
    } catch {
      // Best effort.
    }
    try {
      if (connection && connection.state.getSnapshot() !== 'connected') {
        connection.reconnect()
      }
    } catch {
      // Best effort.
    }
    reconcile()
  }

  const reloadPage = () => {
    if (typeof window !== 'undefined') window.location.reload()
  }

  const reconnect = () => {
    try {
      connection?.reconnect()
    } catch {
      // Best effort.
    }
  }

  // Subscribe synchronously to sessions, layout panelInfo, and /admin restart messages.
  ctx.effect(() => {
    const offs: (() => void)[] = [
      sessions.list.subscribe(reconcile),
      hostRestartNoticeSource.subscribe(reconcile),
    ]
    const panelInfo = (ctx.layout as { panelInfo?: { subscribe(fn: () => void): () => void } }).panelInfo
    if (panelInfo) offs.push(panelInfo.subscribe(reconcile))

    armBootstrapTimers()
    reconcile()
    return () => {
      clearTimers()
      for (const off of offs) off()
    }
  }, 'workdsh.workbench-readiness.core')

  ctx.inject(['connection'] as never, (scope: Context) => {
    const handle = scope.get('connection') as Pick<ConnectionHandle, 'state' | 'reconnect'> | undefined
    if (!handle?.state) return
    connection = handle
    reconcile()
    const off = handle.state.subscribe(reconcile)
    scope.effect(() => () => {
      off()
      if (connection === handle) connection = undefined
    }, 'workdsh.workbench-readiness.connection')
  })

  ctx.inject(['workspaces'] as never, (scope: Context) => {
    const service = scope.get('workspaces') as WorkspacesServiceLike | undefined
    if (!service?.list) return
    workspaces = service
    reconcile()
    const off = service.list.subscribe(reconcile)
    scope.effect(() => () => {
      off()
      if (workspaces === service) workspaces = undefined
    }, 'workdsh.workbench-readiness.workspaces')
  })

  ctx.inject(['uiWorkspace'] as never, (scope: Context) => {
    const service = scope.get('uiWorkspace') as UiWorkspaceServiceLike | undefined
    if (!service) return
    uiWorkspace = service
    scope.effect(() => () => {
      if (uiWorkspace === service) uiWorkspace = undefined
    }, 'workdsh.workbench-readiness.ui-workspace')
  })

  // 1. Sidebar session list native Slot shadow (`priority: -10`, zero declared children).
  ctx.slots.inject('sidebar.workspaces', () => {
    sidebarSlotDeclared = true
    syncSidebarSlot()
    return () => {
      sidebarSlotDeclared = false
      if (disposeSidebarLoading) {
        const dispose = disposeSidebarLoading
        disposeSidebarLoading = undefined
        dispose()
      }
    }
  })

  // 2. Main conversation area official `hoc` slot gate (never shows "选择一个工作区开始").
  ctx.slots.inject('conversation.hero.frame' as any, () => ctx.slots.register(
    {
      name: 'conversation.hero.frame',
      id: 'workdsh-readiness-gate',
      order: -100,
      inject: () => ({
        hooks: { readiness: readinessSource },
        retrySession,
        reloadPage,
      }),
    } as any,
    ConversationLoadingFrame,
  ))

  // 3. Running-phase restart / disconnect status pill in `shell.overlay`.
  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    {
      name: 'shell.overlay',
      id: 'workdsh-connection-status',
      inject: () => ({
        hooks: { readiness: readinessSource },
        reconnect,
      }),
    } as any,
    ConnectionStatusBanner,
  ))
}
