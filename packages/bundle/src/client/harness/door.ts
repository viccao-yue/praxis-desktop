/**
 * Front-door capability probe for Web-only endpoints (`/whoami`, `/admin/self`).
 *
 * Desktop mounts this same bundle without the Web front door, so calling those
 * routes directly produces 404s on startup. The bundle's Host plugin reports
 * whether this process sits behind the Web front door, and `/whoami` is fetched
 * once and shared across the identity card and single-workspace layout.
 */

export interface WhoamiHostSummary {
  readonly member?: string
  readonly port?: number
  readonly revision?: string
  readonly ready?: boolean
  readonly stale?: boolean
}

export interface WhoamiHostState {
  readonly phase?: 'ready' | 'starting' | 'restarting' | 'stopped' | 'error'
  readonly port?: number
  readonly revision?: string
  readonly error?: string
}

export interface WhoamiBody {
  readonly bootId?: string
  readonly member?: { readonly name?: string; readonly id?: string; readonly role?: string }
  readonly name?: string
  readonly id?: string
  readonly role?: string
  readonly workspaces?: string
  readonly passwordChangeRequired?: boolean
  readonly hosts?: readonly WhoamiHostSummary[]
  readonly hostState?: WhoamiHostState
}

let frontDoorPromise: Promise<boolean> | undefined
let whoamiPromise: Promise<WhoamiBody | undefined> | undefined

export function hasFrontDoor(): Promise<boolean> {
  if (frontDoorPromise === undefined) {
    frontDoorPromise = fetch('/api/workdsh-shell', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    })
      .then(response => (response.ok ? response.json() : undefined))
      .then((body: { frontDoor?: unknown } | undefined) => body?.frontDoor === true)
      .catch(() => false)
  }
  return frontDoorPromise
}

export function readWhoami(): Promise<WhoamiBody | undefined> {
  if (whoamiPromise === undefined) {
    whoamiPromise = hasFrontDoor()
      .then(present => {
        if (!present) return undefined
        return fetch('/whoami', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
          .then(response => (response.ok ? response.json() : undefined) as Promise<WhoamiBody | undefined>)
      })
      .catch(() => undefined)
  }
  return whoamiPromise
}
