/**
 * Settings dialog left-navigation simplification:
 * Adds a `···` ("更多") toggle entry right after core sections (`通用设置`, `模型`, `内置插件`),
 * hiding third-party plugin settings sections (`IM机器人`, `视觉模型`, `ComfyUI`, `WorkBuddy`,
 * `侧边卡片`, etc., all with `order >= 21`) by default until the user explicitly clicks `···`.
 *
 * Design (B1-009 / redline #4 & #5):
 * - Zero official source patches and zero copied official markup.
 * - Registers native `settings.section` (`order: 20.5`) + `settings.section.icon` marker.
 * - Uses CSS adjacent sibling rule (`button:has([data-praxis-settings-more-toggle]) ~ button`)
 *   so every third-party section after core settings collapses cleanly and fails open.
 * - Intercepts clicks on the `···` nav button in capture phase so toggling expands/collapses
 *   in place without navigating away from `通用设置` to an empty panel.
 */
import * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'

export const SETTINGS_MORE_SECTION_ID = 'workdsh-settings-more'
const STYLE_ID = 'workdsh-settings-more-toggle-style'
const ATTR_NAME = 'data-praxis-settings-more'

export const SETTINGS_MORE_TOGGLE_STYLE = `
html:not([${ATTR_NAME}="expanded"]) button:has([data-praxis-settings-more-toggle]) ~ button {
  display: none !important;
}
/* Hide the "··· 更多" toggle itself when no third-party sections exist after it. */
button:has([data-praxis-settings-more-toggle]):last-child {
  display: none !important;
}
html[${ATTR_NAME}="expanded"] button:has([data-praxis-settings-more-toggle]) {
  color: var(--dsw-alias-label-primary, inherit);
}
`

let settingsMoreExpanded = false
const listeners = new Set<() => void>()

function syncDocumentAttribute(): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  if (settingsMoreExpanded) {
    document.documentElement.setAttribute(ATTR_NAME, 'expanded')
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
  style.textContent = SETTINGS_MORE_TOGGLE_STYLE
  document.head.append(style)
}

export function getSettingsMoreExpanded(): boolean {
  return settingsMoreExpanded
}

export function setSettingsMoreExpanded(next: boolean): void {
  if (settingsMoreExpanded === next) {
    syncDocumentAttribute()
    return
  }
  settingsMoreExpanded = next
  syncDocumentAttribute()
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // Isolate subscriber errors.
    }
  }
}

export function toggleSettingsMore(): void {
  setSettingsMoreExpanded(!settingsMoreExpanded)
}

/** If collapsing while a third-party tab after the toggle is active, switch back to the first core tab (`通用设置`). */
function returnToCoreSectionIfNeeded(toggleButton: HTMLElement): void {
  let activeInThirdParty = false
  let cursor = toggleButton.nextElementSibling
  while (cursor) {
    if (cursor.getAttribute('aria-current') === 'true') {
      activeInThirdParty = true
      break
    }
    cursor = cursor.nextElementSibling
  }
  if (!activeInThirdParty) return
  const navList = toggleButton.parentElement
  if (!navList) return
  const firstCore = navList.querySelector('button') as HTMLButtonElement | null
  if (firstCore && firstCore !== toggleButton) {
    firstCore.click()
  }
}

export function SettingsMoreIcon({ size = 16 }: { readonly size?: number }): React.ReactElement {
  React.useEffect(() => {
    ensureStyle()
    syncDocumentAttribute()
    return () => {
      // Reset to collapsed whenever the Settings dialog unmounts so reopening starts clean.
      setSettingsMoreExpanded(false)
    }
  }, [])

  return (
    <span
      data-praxis-settings-more-toggle=""
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="currentColor"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <circle cx="3.25" cy="8" r="1.25" />
        <circle cx="8" cy="8" r="1.25" />
        <circle cx="12.75" cy="8" r="1.25" />
      </svg>
    </span>
  )
}

function EmptySettingsMoreBody(): null {
  return null
}

/**
 * Install the `··· 更多` collapse toggle in the Settings dialog left navigation.
 * Works identically on Web and Desktop.
 */
export function installSettingsMoreToggle(ctx: Context): void {
  ctx.effect(() => {
    ensureStyle()
    syncDocumentAttribute()

    const onClickCapture = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      const button = target?.closest('button') as HTMLButtonElement | null
      if (!button || !button.querySelector('[data-praxis-settings-more-toggle]')) return
      event.preventDefault()
      event.stopPropagation()
      if (settingsMoreExpanded) {
        returnToCoreSectionIfNeeded(button)
        setSettingsMoreExpanded(false)
      } else {
        setSettingsMoreExpanded(true)
      }
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('click', onClickCapture, { capture: true })
    }

    return () => {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('click', onClickCapture, { capture: true })
      }
      setSettingsMoreExpanded(false)
      if (typeof document !== 'undefined') {
        const existing = typeof document.getElementById === 'function'
          ? document.getElementById(STYLE_ID)
          : document.querySelector?.(`#${STYLE_ID}`)
        existing?.remove?.()
      }
    }
  }, 'workdsh.settings-more-toggle.core')

  ctx.slots.inject('settings.section' as any, () => ctx.slots.register(
    {
      name: 'settings.section',
      id: SETTINGS_MORE_SECTION_ID,
      order: 20.5,
      label: '更多',
    } as any,
    EmptySettingsMoreBody,
  ))

  ctx.slots.inject('settings.section.icon' as any, () => ctx.slots.register(
    {
      name: 'settings.section.icon',
      id: SETTINGS_MORE_SECTION_ID,
      priority: -100,
    } as any,
    SettingsMoreIcon,
  ))
}
