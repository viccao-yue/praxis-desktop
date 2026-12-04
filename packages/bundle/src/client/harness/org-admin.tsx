/**
 * 组织管理 inside the official shell.
 *
 * The console is the front door's own page (`/admin`) and it stays the authority:
 * this only puts an entry in the native sidebar and shows that page in the main
 * pane, so an administrator never leaves the product to manage the organization.
 *
 * The entry is offered only when the door says this browser may use it: `/admin/self`
 * is the same check the console itself relies on, so a member never sees a link that
 * would 403. Nothing here is a permission — a hidden entry is not a denial.
 */
import { createElement as h, useEffect, useState, type FormEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'

/** Same value for the sidebar entry and the panel key: the sidebar selects by id. */
const PANEL_ID = 'workdsh-org-admin'

async function isAdministrator(): Promise<boolean> {
  try {
    const response = await fetch('/admin/self', { credentials: 'same-origin', headers: { accept: 'application/json' } })
    return response.ok
  } catch {
    return false
  }
}

function OrgAdminMark({ size }: { size?: number }) {
  const edge = size ?? 16
  return h('span', {
    'aria-hidden': 'true',
    style: { width: edge, height: edge, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
  }, h('svg', { width: edge, height: edge, viewBox: '0 0 16 16', fill: 'none', xmlns: 'http://www.w3.org/2000/svg' },
    h('path', { d: 'M8 1.6 13.2 4v4.2c0 3-2.1 5-5.2 5.7-3.1-.7-5.2-2.7-5.2-5.7V4L8 1.6Z', stroke: 'currentColor', strokeWidth: '1.2', strokeLinejoin: 'round' }),
    h('path', { d: 'M6.1 8.1l1.4 1.4 2.6-2.7', stroke: 'currentColor', strokeWidth: '1.2', strokeLinecap: 'round', strokeLinejoin: 'round' })))
}

function OrgAdminPanel() {
  return h('div', { style: { height: '100%', width: '100%', display: 'flex', overflow: 'hidden' } },
    h('iframe', {
      src: '/admin',
      title: '组织管理',
      style: { flex: '1 1 auto', width: '100%', height: '100%', border: '0', background: 'transparent', colorScheme: 'normal' },
    }))
}

/** Register the entry and its panel once the door has confirmed this is an administrator. */
export function installOrgAdmin(ctx: Context): void {  void isAdministrator().then(allowed => {
    if (!allowed) return
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: PANEL_ID, label: '组织管理', order: 40,
    }, OrgAdminMark))
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, OrgAdminPanel))
  })
}

/**
 * The member card, in the official sidebar's footer — the row the shell reserves
 * beside its footer actions, above 设置, so it never covers 设置.
 *
 * It replaces the front door's injected badge: the same facts (who you are, which
 * role, a way out) now come from a real slot instead of markup spliced into an
 * official document. `/whoami` is the door's own answer about this cookie.
 *
 * Geometry is copied from the shell's own account row, so the card reads as one
 * more seat of the column instead of a foreign widget.
 *
 * It renders only in the wide column. The rail is 56px, and the shell sizes its
 * workspaces section by what the foot does not take: a second rail seat squeezes
 * that section until its search icon overflows downward over the foot. The rail
 * therefore keeps exactly the shape the shell gives it — identity lives one click
 * away, in the expanded column, which is also where the shell's own account row
 * lives.
 */
export function installIdentityCard(ctx: Context): void {
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'workdsh-identity-card',
  }, IdentityCard))
}

/** Roles are stored for the door; a member reads them in the product's language. */
const ROLE_LABELS: Record<string, string> = { owner: '所有者', admin: '管理员', member: '成员' }

interface CardMember {
  readonly name: string
  readonly role: string
}

function useWhoami(): CardMember | undefined {
  const [member, setMember] = useState<CardMember>()
  useEffect(() => {
    let live = true
    fetch('/whoami', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(response => (response.ok ? response.json() : undefined))
      .then(body => {
        if (!live || body === undefined) return
        const holder = body.member ?? body
        const name = holder.name ?? holder.id
        if (typeof name !== 'string' || name === '') return
        setMember({ name, role: typeof holder.role === 'string' ? holder.role : '' })
      })
      .catch(() => {})
    return () => { live = false }
  }, [])
  return member
}

const signOutForm = (className: string, submit: unknown) => h('form', {
  className, method: 'post', action: '/logout',
  onSubmit: (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    void askSignOut().then(confirmed => { if (confirmed) form.submit() })
  },
}, submit as never)

/** A door with the arrow leaving it, at the rail's own 16px icon weight. */
function SignOutGlyph() {
  return h('svg', {
    width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false',
    xmlns: 'http://www.w3.org/2000/svg',
  },
  h('path', {
    d: 'M6.2 2.6H4.1c-.83 0-1.5.67-1.5 1.5v7.8c0 .83.67 1.5 1.5 1.5h2.1',
    stroke: 'currentColor', strokeWidth: '1.3', strokeLinecap: 'round',
  }),
  h('path', { d: 'M10.1 5.4 12.7 8l-2.6 2.6', stroke: 'currentColor', strokeWidth: '1.3', strokeLinecap: 'round', strokeLinejoin: 'round' }),
  h('path', { d: 'M6.6 8h6', stroke: 'currentColor', strokeWidth: '1.3', strokeLinecap: 'round' }))
}

/**
 * Signing out is confirmed first, in a real modal.
 *
 * A `<dialog>` opened with `showModal()` lives in the browser's top layer, so the
 * confirmation cannot be clipped by the sidebar, cannot land behind the shell and
 * gets Escape and backdrop-dismiss for free — none of which an absolutely
 * positioned div in a 56px column would. Nothing is submitted until the answer is
 * yes; cancelling neither navigates nor clears the cookie.
 */
function askSignOut(): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false)
  const dialog = document.createElement('dialog')
  dialog.className = 'wd-signout'

  const panel = document.createElement('div')
  panel.className = 'wd-signout-panel'

  const title = document.createElement('p')
  title.className = 'wd-signout-title'
  title.id = 'wd-signout-title'
  title.textContent = '退出登录？'
  dialog.setAttribute('aria-labelledby', title.id)

  const detail = document.createElement('p')
  detail.className = 'wd-signout-detail'
  detail.textContent = '退出后需要重新输入口令登录这个组织。'

  const actions = document.createElement('div')
  actions.className = 'wd-signout-actions'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'wd-signout-cancel'
  cancel.textContent = '取消'
  const accept = document.createElement('button')
  accept.type = 'button'
  accept.className = 'wd-signout-accept'
  accept.textContent = '退出'
  actions.append(cancel, accept)
  panel.append(title, detail, actions)
  dialog.append(panel)
  document.body.append(dialog)

  return new Promise<boolean>(resolve => {
    let settled = false
    const finish = (confirmed: boolean) => {
      if (settled) return
      settled = true
      resolve(confirmed)
      dialog.close()
      dialog.remove()
    }
    cancel.addEventListener('click', () => finish(false))
    accept.addEventListener('click', () => finish(true))
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false) })
    // A click on the backdrop is a click on the dialog box itself; the panel is
    // its only child, so anything else means "outside the panel".
    dialog.addEventListener('click', event => { if (event.target === dialog) finish(false) })
    dialog.showModal()
    cancel.focus()
  })
}

function IdentityCard({ wide = true }: { wide?: boolean }) {
  useCardStyles()
  const member = useWhoami()
  if (member === undefined) return null
  const role = ROLE_LABELS[member.role] ?? member.role
  const summary = role === '' ? member.name : `${member.name} · ${role}`

  if (!wide) {
    return signOutForm('wd-idcard-railform',
      h('button', {
        type: 'submit', className: 'wd-idcard-railout', title: `退出登录（${summary}）`, 'aria-label': '退出登录',
      }, h(SignOutGlyph)))
  }

  return h('div', { className: 'wd-idcard', title: summary },
    h('span', { className: 'wd-idcard-avatar', 'aria-hidden': 'true' }, [...member.name][0] ?? '?'),
    h('span', { className: 'wd-idcard-name' }, member.name),
    role === '' ? null : h('span', { className: 'wd-idcard-role' }, role),
    signOutForm('wd-idcard-form',
      h('button', { type: 'submit', className: 'wd-idcard-out' }, '退出')))
}

let stylesInstalled = false
/**
 * One scoped stylesheet, using the official sidebar's own design tokens.
 *
 * The row recipe is the shell's account row (`AccountMenu.module.css`): the same
 * 44px seat, the same `row-padding - paint-inset` inset with a transparent inline
 * border, the same radius and hover fill — so the card starts on the same left
 * edge as 设置 and its label, and only the contents are ours.
 */
function useCardStyles(): void {
  useEffect(() => {
    if (stylesInstalled || typeof document === 'undefined') return
    stylesInstalled = true
    const style = document.createElement('style')
    style.dataset.workdsh = 'identity-card'
    style.textContent = `
/* The shell hands this slot one row and gives every seat the full width, because it
   expects exactly one seat here. The session recycle bin registers in the same slot,
   so two full-width seats paint on top of each other. One seat per row instead: the
   recycle bin first, the member card directly above 设置 — the seat the shell's own
   account row takes. Keyed on the slot attribute (not on the shell's hashed class
   names) so a rename degrades to the previous layout instead of breaking it. The
   shell marks this wrapper \`style="display: contents"\` inline, so taking it over
   needs the one \`!important\` here: without it the seats stay in the shell's row. */
[data-slot="sidebar.footer.action"]{display:flex!important;flex-direction:column;align-items:stretch;gap:4px;
  width:100%;min-width:0}
[data-slot="sidebar.footer.action"]>*{min-width:0}
[data-slot="sidebar.footer.action"]>.wd-idcard,
[data-slot="sidebar.footer.action"]>.wd-idcard-railform{order:2}
.wd-idcard{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;height:44px;margin:0;
  padding:6px calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));
  border:0;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;
  border-radius:var(--dsw-radius-md,12px);background:transparent;background-clip:padding-box;
  color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:14px;line-height:22px;
  transition:background-color var(--ds-transition-duration-fast,.1s) linear}
@media (hover:hover){.wd-idcard:hover{background-color:var(--dsw-alias-interactive-bg-hover,transparent)}}
.wd-idcard-avatar{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;
  width:24px;height:24px;border-radius:50%;border:1px solid var(--dsw-alias-border-l3,rgba(128,128,128,.24));
  background:transparent;color:var(--dsw-alias-label-secondary,inherit);
  font-size:11px;font-weight:600;line-height:1;text-transform:uppercase;user-select:none}
.wd-idcard-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-idcard-role{flex:none;color:var(--dsw-alias-label-secondary,inherit);
  font-size:12px;line-height:1;white-space:nowrap}
.wd-idcard-form{flex:none;display:flex;margin:0}
.wd-idcard-out{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 10px;margin:0;
  border:.5px solid transparent;border-radius:var(--dsw-radius-sm,8px);
  box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsw-alias-border-l3,rgba(128,128,128,.24));
  background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12px;line-height:18px;
  cursor:pointer;transition:background-color var(--ds-transition-duration-fast,.1s) linear}
@media (hover:hover){.wd-idcard-out:hover{background-color:var(--dsw-alias-interactive-bg-hover,transparent)}}
.wd-idcard-out:active{background-color:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-interactive-bg-hover,transparent))}
.wd-idcard-out:focus-visible{outline-style:solid;outline-offset:1px}
.wd-idcard-railform{flex:none;display:flex;margin:0}
.wd-idcard-railout{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
  width:36px;height:36px;padding:0;border:0;border-radius:var(--dsw-radius-md,12px);background:transparent;
  color:var(--dsw-alias-label-secondary,inherit);cursor:pointer;
  transition:background-color var(--ds-transition-duration-fast,.1s) linear,color var(--ds-transition-duration-fast,.1s) linear}
@media (hover:hover){.wd-idcard-railout:hover{background-color:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}}
.wd-idcard-railout:active{background-color:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-interactive-bg-hover,transparent))}
.wd-idcard-railout:focus-visible{outline-style:solid;outline-offset:1px}
/* The rail section is 96px tall (header + 12 + search + 12) and it is laid out
   from the top, so it needs that much column; a second 36px seat plus the 54px
   settings seat leave it too little above ~834px of window, and its search button
   then paints over the seat and swallows the clicks. Measured break-even: the
   search ends at y=726 while this seat would start at height-96. Below that the
   rail keeps the shape the shell gave it; the card is one click away. */
@media (max-height:834px){.wd-idcard-railform{display:none}}
.wd-signout{border:0;padding:0;background:transparent;max-width:none;max-height:none;color:inherit}
.wd-signout::backdrop{background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.35))}
.wd-signout-panel{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;width:320px;max-width:calc(100vw - 32px);padding:18px;
  border:.5px solid transparent;border-radius:var(--dsw-radius-md,12px);
  box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsw-alias-border-l3,rgba(128,128,128,.24)),0 16px 48px rgba(0,0,0,.24);
  background:var(--dsw-alias-bg-elevated,#1f1f1f);color:var(--dsw-alias-label-primary,inherit);
  font:inherit;font-size:14px;line-height:1.45}
.wd-signout-title{margin:0;font-size:15px;font-weight:600;line-height:22px}
.wd-signout-detail{margin:0;color:var(--dsw-alias-label-secondary,inherit);font-size:13px}
.wd-signout-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}
.wd-signout-cancel,.wd-signout-accept{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
  height:28px;padding:0 12px;border-radius:var(--dsw-radius-sm,8px);font:inherit;font-size:12px;line-height:18px;cursor:pointer;
  transition:background-color var(--ds-transition-duration-fast,.1s) linear}
.wd-signout-cancel{border:.5px solid transparent;background:transparent;color:var(--dsw-alias-label-primary,inherit);
  box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsw-alias-border-l3,rgba(128,128,128,.24))}
.wd-signout-accept{border:0;background:var(--dsw-alias-button-primary-fill,#2b2b2b);color:var(--dsw-alias-label-primary-foreground,#fff)}
@media (hover:hover){
  .wd-signout-cancel:hover{background-color:var(--dsw-alias-interactive-bg-hover,transparent)}
  .wd-signout-accept:hover{background-color:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill,#2b2b2b))}
}
.wd-signout-cancel:focus-visible,.wd-signout-accept:focus-visible{outline-style:solid;outline-offset:1px}`
    document.head.append(style)
  }, [])
}
