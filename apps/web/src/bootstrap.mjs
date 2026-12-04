/**
 * The one-time password the console seeds on the first start.
 *
 * The first owner cannot be created by a web page: an anonymous `POST /setup` that
 * grants ownership is a race, and the winner is whoever opens the browser first.
 * So ownership comes from *being able to start this process* — the console prints
 * the account and a one-time password, and this file keeps a copy for the case
 * where the terminal scrolled past it or there is no terminal at all.
 *
 * The plaintext lives here only until the owner sets a password. After that the
 * account has a password and this file says nothing worth having — which is why it
 * is deleted at that moment rather than left to rot with a stale secret inside.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMPOSITION, MEMBER_BUNDLES } from './composition.mjs'
import { isInitialized, issueMember, readRoster, writeRoster } from './roster.mjs'

/** Where the seeded credential lives. Not inside `members/`: this is not a home. */
export const bootstrapFileOf = layout => join(layout.root, 'bootstrap.txt')

/**
 * Write the seed record.
 *
 * `0600` because it is a credential: the same trust boundary as being able to
 * start the front door, and no wider.
 */
export function writeBootstrap(layout, record) {
  const path = bootstrapFileOf(layout)
  const lines = [
    'praxis Web — 首次启动的所有者账号 / first-run owner',
    '',
    `account: ${record.member}`,
    `one-time password: ${record.otp}`,
    `expires at: ${record.expiresAt}`,
    '',
    '首次登录后必须设定自己的密码，本口令随即作废。',
    'The one-time password is destroyed as soon as a password is set.',
    '这个文件在所有者设定密码后会被自动删除；口令丢失时用 --rotate-owner-otp 重签。',
    '',
  ]
  writeFileSync(path, lines.join('\n'), { encoding: 'utf8', mode: 0o600 })
  return path
}

/** Read it back, for an operator or a test. Missing means "nothing was seeded". */
export function readBootstrap(layout) {
  const path = bootstrapFileOf(layout)
  if (!existsSync(path)) return undefined
  const text = readFileSync(path, 'utf8')
  const account = /^account:\s*(\S+)$/m.exec(text)?.[1]
  const otp = /^one-time password:\s*(\S+)$/m.exec(text)?.[1]
  const expiresAt = /^expires at:\s*(\S+)$/m.exec(text)?.[1]
  if (account === undefined || otp === undefined) return undefined
  return { member: account, otp, expiresAt, path }
}

/** Forget the seed: called when the owner's own password replaces it. */
export function clearBootstrap(layout) {
  rmSync(bootstrapFileOf(layout), { force: true })
}

/** Whether a seeded credential is still waiting to be spent. */
export const bootstrapPending = layout => existsSync(bootstrapFileOf(layout))

/**
 * Seed the first owner — the only way an organization comes into existence.
 *
 * Idempotent: an instance that already has an owner is left exactly as it is, so a
 * restart never rotates a credential someone is holding. This lives here rather
 * than in the start script so the door's own tests exercise the same call the
 * deployment does.
 *
 * @returns `{ member, otp, expiresAt, path }`, or undefined when nothing was seeded.
 */
export function seedOwner(layout, options = {}) {
  const roster = readRoster(layout)
  if (isInitialized(roster)) return undefined
  const issued = issueMember(roster, { id: options.member ?? 'owner', issuedBy: 'console' })
  writeRoster(layout, {
    ...issued.roster,
    // Record what this deployment provides alongside the organization it creates, so
    // a later drift between promise and reality is visible in the document and in
    // `/health` instead of being discovered by a member.
    capabilities: {
      dshVersion: COMPOSITION.dshVersion,
      bundles: [...MEMBER_BUNDLES],
      recordedAt: new Date().toISOString(),
    },
  })
  const record = { member: issued.member.id, otp: issued.otp, expiresAt: issued.expiresAt }
  record.path = writeBootstrap(layout, record)
  options.record?.('console', 'organization.bootstrap', { target: issued.member.id, expiresAt: issued.expiresAt })
  return record
}
