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

const STYLE = `
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='sectionLabel'],
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='headerActions'],
html[data-workdsh-workspaces='single'] [data-row-key^='workspace:'] { display: none !important }
/* With the label and the action cluster gone the header is just the search
   affordance; the official row right-aligns it, which would leave it floating at
   the far edge of an otherwise empty line. */
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] { justify-content: flex-start }
html[data-workdsh-workspaces='single'] [data-sidebar-workspace-header] [class*='searchSlot'] { margin-left: 0 }`

let installed = false

function installStyle(): void {
  if (installed || typeof document === 'undefined') return
  installed = true
  const style = document.createElement('style')
  style.dataset.workdsh = 'single-workspace'
  style.textContent = STYLE
  document.head.append(style)
}

export function installSingleWorkspace(): void {
  if (typeof document === 'undefined') return
  void fetch('/whoami', { credentials: 'same-origin', headers: { accept: 'application/json' } })
    .then(response => (response.ok ? response.json() : undefined))
    .then((body: { workspaces?: string } | undefined) => {
      if (body?.workspaces !== 'single') return
      installStyle()
      document.documentElement.dataset.workdshWorkspaces = 'single'
    })
    .catch(() => {})
}

/** Exposed for the console diagnostics and for tests; no shell reads it. */
export const SINGLE_WORKSPACE_STYLE = STYLE
