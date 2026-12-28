/**
 * Default-hidden conversation view tabs (`轨迹`, `上下文`, `编队`, `记忆系统`, etc.)
 * with an explicit toggle button in the top-right session header utilities cluster.
 *
 * Design (B1-009 / redline #4 & #5):
 * - Zero official source patches and zero copied official markup.
 * - Uses official stable `[data-conversation-tabs]` attribute + CSS (`fail-open` if renamed).
 * - Registers one compact icon button in official `conversation.session.header.utilities`
 *   alongside the bottom-bar, `...`, and right-sidebar buttons.
 * - Hidden by default on every fresh page load so enterprise users focus on the conversation;
 *   toggling OFF while viewing a secondary tab automatically switches back to `对话` (first tab).
 */
import * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'

const STYLE_ID = 'workdsh-conversation-tabs-toggle-style'
const ATTR_NAME = 'data-praxis-conversation-tabs'

export const CONVERSATION_TABS_TOGGLE_STYLE = `
html:not([${ATTR_NAME}="visible"]) [class*="_tabs"]:has(> [data-conversation-tabs]) {
  display: none !important;
}
html:not([${ATTR_NAME}="visible"]) header:has([data-conversation-tabs]) {
  min-height: 0 !important;
  padding-bottom: 10px !important;
}
.wd-tabs-toggle-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, currentColor);
  cursor: pointer;
  flex: none;
  transition: background-color 120ms ease, color 120ms ease;
}
.wd-tabs-toggle-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--dsw-alias-label-primary, currentColor);
}
.wd-tabs-toggle-btn[aria-pressed="true"] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--dsw-alias-label-primary, currentColor);
}
.wd-tabs-toggle-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #3b82f6);
  outline-offset: 1px;
}
.wd-tabs-toggle-icon {
  width: 15px;
  height: 15px;
  display: block;
}
`

let tabsVisible = false
const listeners = new Set<() => void>()

function syncDocumentAttribute(): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  if (tabsVisible) {
    document.documentElement.setAttribute(ATTR_NAME, 'visible')
  } else {
    document.documentElement.removeAttribute(ATTR_NAME)
  }
}

function ensureStyle(): void {
  if (typeof document === 'undefined' || !document.head) return
  if (typeof document.getElementById === 'function' && document.getElementById(STYLE_ID)) return
  if (typeof document.querySelector === 'function' && document.querySelector(`#${STYLE_ID}`)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CONVERSATION_TABS_TOGGLE_STYLE
  document.head.append(style)
}

/** When hiding the tab bar, return to the primary `对话` (`chat`) tab if another view is active. */
function ensureChatTabSelected(): void {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return
  const tablist = document.querySelector('[data-conversation-tabs]')
  if (!tablist) return
  const firstTab = tablist.querySelector('button[role="tab"]') as HTMLButtonElement | null
  if (firstTab && firstTab.getAttribute('aria-selected') !== 'true') {
    firstTab.click()
  }
}

export function getConversationTabsVisible(): boolean {
  return tabsVisible
}

export function setConversationTabsVisible(next: boolean): void {
  if (tabsVisible === next) {
    syncDocumentAttribute()
    return
  }
  if (!next) {
    ensureChatTabSelected()
  }
  tabsVisible = next
  syncDocumentAttribute()
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // Isolate subscriber errors.
    }
  }
}

export function toggleConversationTabs(): void {
  setConversationTabsVisible(!tabsVisible)
}

export const conversationTabsVisibilitySource = {
  getSnapshot: (): boolean => tabsVisible,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

function TabsBarIcon(): React.ReactElement {
  return (
    <svg
      className="wd-tabs-toggle-icon"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.35" />
      <line x1="2" y1="6.25" x2="14" y2="6.25" stroke="currentColor" strokeWidth="1.35" />
      <line x1="6" y1="2.5" x2="6" y2="6.25" stroke="currentColor" strokeWidth="1.25" />
      <line x1="10" y1="2.5" x2="10" y2="6.25" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  )
}

export function ConversationTabsToggleButton(props: {
  readonly useTabsVisible: <T>(selector: (visible: boolean) => T) => T
  readonly hasExtraViews: () => boolean
  readonly onToggle: () => void
}): React.ReactElement | null {
  const visible = props.useTabsVisible(v => v)
  if (!props.hasExtraViews()) return null

  const label = visible ? '隐藏视图标签页' : '显示视图标签页（轨迹、上下文、编队等）'
  return (
    <button
      type="button"
      className="wd-tabs-toggle-btn"
      aria-label={label}
      title={label}
      aria-pressed={visible}
      data-praxis-tabs-toggle={visible ? 'visible' : 'hidden'}
      onClick={props.onToggle}
    >
      <TabsBarIcon />
    </button>
  )
}

/**
 * Install default-hidden conversation tabs + top-right header toggle button.
 * Works identically on Web and Desktop.
 */
export function installConversationTabsToggle(ctx: Context): void {
  ctx.effect(() => {
    ensureStyle()
    syncDocumentAttribute()
    return () => {
      if (typeof document !== 'undefined') {
        document.documentElement?.removeAttribute(ATTR_NAME)
        const existing = typeof document.getElementById === 'function'
          ? document.getElementById(STYLE_ID)
          : document.querySelector?.(`#${STYLE_ID}`)
        existing?.remove?.()
      }
    }
  }, 'workdsh.conversation-tabs-toggle.style')

  const hasExtraViews = (): boolean => {
    try {
      const entries = (ctx.slots as { entriesOfSlot?: (name: string) => readonly unknown[] }).entriesOfSlot?.('conversation.view')
      if (Array.isArray(entries) && entries.length > 1) return true
    } catch {
      // Fall back to DOM check below.
    }
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      return document.querySelector('[data-conversation-tabs]') !== null
    }
    return false
  }

  ctx.slots.inject('conversation.session.header.utilities' as any, () => ctx.slots.register(
    {
      name: 'conversation.session.header.utilities',
      id: 'workdsh-conversation-tabs-toggle',
      order: 15,
      inject: () => ({
        hooks: { tabsVisible: conversationTabsVisibilitySource },
        hasExtraViews,
        onToggle: toggleConversationTabs,
      }),
    } as any,
    ConversationTabsToggleButton,
  ))
}
