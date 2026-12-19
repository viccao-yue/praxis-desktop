/**
 * The instance's own audit trail.
 *
 * Two kinds of record exist in an organization and they are not the same thing:
 * this one records what an *administrator did to the organization* — who was
 * created, whose role changed, which model was configured. Conversation auditing,
 * if a deployment ever needs it, is a separate channel with a separate switch and
 * does not live here.
 *
 * Nothing secret is ever written: a credential change is recorded by reference
 * name, never by value.
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'

const MAX_READ = 200

/**
 * @param layout - the instance layout (`auditFile`).
 * @param options - `{ log, now }`; `now` is injectable for tests.
 */
export function createAuditLog(layout, options = {}) {
  const now = options.now ?? (() => new Date())
  const log = options.log ?? (() => {})

  const record = (actorId, action, detail = {}) => {
    const entry = { at: now().toISOString(), actor: actorId, action, ...detail }
    try {
      mkdirSync(dirname(layout.auditFile), { recursive: true })
      appendFileSync(layout.auditFile, `${JSON.stringify(entry)}\n`)
    } catch (error) {
      // An unwritable audit file must not swallow the action it describes; the
      // process log is the fallback so the record still exists somewhere.
      log('audit-write-failed', { error: String(error?.message ?? error) })
    }
    log('audit', entry)
    return entry
  }

  const read = (limit = 50) => {
    if (!existsSync(layout.auditFile)) return []
    const lines = readFileSync(layout.auditFile, 'utf8').split('\n').filter(Boolean)
    const bounded = Math.max(1, Math.min(MAX_READ, Number.isFinite(limit) ? Math.trunc(limit) : 50))
    return lines.slice(-bounded).map(line => {
      try {
        return JSON.parse(line)
      } catch {
        return { unreadable: line }
      }
    })
  }

  return { record, read }
}
