/**
 * One workspace per member, in the Web shell only.
 *
 * Web runs on a server: the member's browser cannot reach their own disk, so
 * "add a workspace" could only ever mean "pick a directory on the server". This
 * shell therefore keeps exactly one workspace — the member's default one — and
 * the door refuses to create more (see `apps/web/src/policy.mjs`). Nothing here
 * is a permission: a hidden button is not a denial.
 *
 * The sidebar belongs to the official shell, so this module hides only what the
 * workspace grouping adds and never re-implements it:
 *
 *   - the `工作区` label and the header's action cluster (view options, add
 *     workspace) — the add button would end in the door's `403`;
 *   - the single workspace row, so the session list reads directly under the
 *     search row;
 *   - the composer's top workspace selector chip (and collapses the top row
 *     when neither a summoned digital employee nor any hero option renders);
 *   - the fixed directory-picker row is disabled in the profile instead.
 *
 * The search field is NOT hidden: it renders inside the same header row and
 * expands in place, so hiding the row would hide the only way to search. Every
 * selector is a stable data attribute or a class-substring; if an upgrade drops
 * one, the sidebar simply looks the way the official shell ships (fail-open).
 *
 * The flag comes from the door (`/whoami` answers `workspaces: 'single'`), so
 * Desktop — which mounts this same package — keeps its own workspace behaviour.
 */

import { readWhoami } from './door.js'

const STYLE = `
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='sectionLabel'],
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='headerActions'],
html[data-workdsh-workspaces='single'] [data-row-key^='workspace:'],
html[data-workdsh-workspaces='single'] button[data-row-key^='overflow:'],
html[data-workdsh-workspaces='single'] [class*='_heroWorkspaceRow'] > button[class*='_workspace'],
html[data-workdsh-workspaces='single'] [data-slot='conversation.hero.workspace'] { display: none !important }
/* Collapse the top hero row on Web when nothing visible (such as a summoned digital employee
   or hero option) renders inside it, avoiding an empty gap above the composer. */
html[data-workdsh-workspaces='single'] [class*='_heroWorkspaceRow']:not(:has([data-praxis-summoned-expert])):not(:has([data-slot='conversation.hero.options'] > *)) {
  display: none !important;
}
/* With the label and action cluster gone, keep the search box permanently expanded
   across the full header row instead of collapsing into a lone icon. */
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] {
  justify-content: flex-start;
  margin-top: 8px !important;
  margin-bottom: 6px !important;
  margin-right: 0 !important;
  padding-inline: calc(var(--dsh-sidebar-paint-inset, 3px) + 1px) !important;
  gap: 0 !important;
}
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='searchSlot'] {
  margin-left: 0 !important;
  max-width: 100% !important;
  width: 100% !important;
}
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='searchSlot'] > [class*='search'] {
  width: 100% !important;
  height: 32px !important;
  padding: 0 4px 0 0 !important;
  border: 0.5px solid var(--dsw-alias-border-l4) !important;
  border-radius: var(--dsw-radius-md) !important;
  color: var(--dsw-alias-label-caption) !important;
}
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='searchButton'] {
  width: 28px !important;
  height: 32px !important;
}
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='searchInput'] {
  width: auto !important;
  margin-left: -2px !important;
  opacity: 1 !important;
  pointer-events: auto !important;
}`

let installed = false
let observerInstalled = false

function installStyle(): void {
  if (installed || typeof document === 'undefined') return
  installed = true
  const style = document.createElement('style')
  style.dataset.workdsh = 'single-workspace'
  style.textContent = STYLE
  document.head.append(style)
}

/** Auto-expand the single workspace row and any truncated session list so all sessions show directly. */
function installAutoExpandSessions(): void {
  if (observerInstalled || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  observerInstalled = true
  let pending = false
  const expandAll = (): void => {
    pending = false
    const collapsedWorkspaces = document.querySelectorAll<HTMLElement>("[data-row-key^='workspace:'][aria-expanded='false']")
    for (const row of collapsedWorkspaces) row.click()
    const buttons = document.querySelectorAll<HTMLButtonElement>("button[data-row-key^='overflow:'][aria-expanded='false']")
    for (const btn of buttons) btn.click()
  }
  const schedule = (): void => {
    if (pending) return
    pending = true
    queueMicrotask(expandAll)
  }
  const observer = new MutationObserver(schedule)
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] })
  schedule()
}

export function installSingleWorkspace(): void {
  if (typeof document === 'undefined') return
  void readWhoami()
    .then(body => {
      if (body?.workspaces !== 'single') return
      installStyle()
      document.documentElement.dataset.workdshWorkspaces = 'single'
      installAutoExpandSessions()
    })
}

/** Exposed for the console diagnostics and for tests; no shell reads it. */
export const SINGLE_WORKSPACE_STYLE = STYLE
