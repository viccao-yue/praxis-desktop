#!/usr/bin/env node
/**
 * Start one praxis Web instance.
 *
 * An instance is one organization: this process terminates HTTP and WebSocket,
 * authenticates the member, decides what that member may ask for, and forwards
 * everything else to that member's own Host process. Members are separated by one
 * process and one `DSH_HOME` each — the product layer, not the operating system:
 * every member host runs under the same OS account, so a member who starts a shell
 * in their own host can read the other homes directly. A deployment that needs that
 * separation must give each member their own account or container.
 *
 * The organization keeps one copy of what must be shared: the plugin composition
 * every member host composes, and the model policy each host receives.
 *
 * First start has no accounts, so this process *seeds* one: the owner account is
 * `owner`, its credential is a one-time password printed here and written to
 * `<instance>/bootstrap.txt`, and it is spent the moment the owner sets a password.
 * There is no page that hands out ownership — see `docs/adr/batch1/B1-008：一次性口令加进程播种owner.md`.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createMemberLoginSessions } from '../src/login-sessions.mjs'
import { createAuditLog } from '../src/audit.mjs'
import { WEB_INSTALLATION } from '../src/composition.mjs'
import { ensureSharedProfile, instanceLayout, MEMBER_BUNDLES } from '../src/instance.mjs'
import { readInstallation } from '../src/launcher.mjs'
import { bootstrapPending, readBootstrap, seedOwner, writeBootstrap } from '../src/bootstrap.mjs'
import { isInitialized, isPending, ownerOf, readRoster, reissueOtp, writeRoster } from '../src/roster.mjs'
import { createSupervisor } from '../src/supervisor.mjs'
import { createFrontDoor } from '../src/server.mjs'
import { createCompositionWatcher } from '../src/plugins.mjs'
import { emptyCredentials, writeCredentials } from 'workdsh-instance'

const repositoryRoot = resolve(import.meta.dirname, '../../..')

const usage = `praxis Web — one organization, one Host process per member

  node apps/web/scripts/start.mjs [options]

  --port <n>          front door port (default 39077)
  --bind <host>       front door bind address (default 127.0.0.1)
  --instance <dir>    instance root (default <repo>/.praxis-web)
  --installation <dir> the installation member hosts boot from, i.e. a directory
                      holding profile-installation.json (default the one the
                      Desktop build produces)
  --idle <minutes>    stop a member host after this much inactivity (default 15, 0 = never)
  --host-port <n>     first loopback port a member host may use (default 39400; busy ports are skipped)
  --secure-cookie     always mark login session cookies as Secure (by default, auto-detected from HTTPS / X-Forwarded-Proto)
  --rotate-owner-otp  re-issue the owner's one-time password, print it, and exit
                      (use when the seeded credential was lost or has expired)
  --help              this text

Open http://127.0.0.1:<port>/ — the first start prints the owner account and a
one-time password; every later start asks for a login. First sign-in must set a
password before anything else opens. Member hosts listen on loopback ports chosen
by the supervisor; nothing but this front door is reachable from outside the machine.
`

const options = { port: 39_077, bind: '127.0.0.1', instance: undefined, installation: undefined, idle: undefined, hostPort: 39_400, rotateOwnerOtp: false, secureCookie: undefined }
for (let index = 2; index < process.argv.length; index += 1) {
  const flag = process.argv[index]
  const value = () => {
    const next = process.argv[index + 1]
    if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`)
    index += 1
    return next
  }
  if (flag === '--help' || flag === '-h') {
    process.stdout.write(usage)
    process.exit(0)
  } else if (flag === '--port') options.port = Number(value())
  else if (flag === '--bind') options.bind = value()
  else if (flag === '--instance') options.instance = value()
  else if (flag === '--installation') options.installation = value()
  else if (flag === '--idle') options.idle = Number(value())
  else if (flag === '--host-port') options.hostPort = Number(value())
  else if (flag === '--secure-cookie') options.secureCookie = true
  else if (flag === '--no-secure-cookie') options.secureCookie = false
  else if (flag === '--rotate-owner-otp') options.rotateOwnerOtp = true
  else throw new Error(`unknown option ${flag}\n\n${usage}`)
}
if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65_535) throw new Error('--port must be an integer 0-65535')
if (options.idle !== undefined && (!Number.isFinite(options.idle) || options.idle < 0)) throw new Error('--idle must be a non-negative number of minutes')
if (!Number.isInteger(options.hostPort) || options.hostPort < 1 || options.hostPort > 65_535) throw new Error('--host-port must be an integer 1-65535')

const layout = instanceLayout(options.instance ?? join(repositoryRoot, '.praxis-web'))
mkdirSync(layout.root, { recursive: true })

/** The block a human has to read once and copy from. */
const credentialBlock = ({ member, otp, expiresAt, path }, title = '首次启动：已创建所有者账号（口令只显示这一次）') => [
  '',
  '  ┌──────────────────────────────────────────────────────────────────',
  '  │ ' + title,
  `  │ 账号        ${member}`,
  `  │ 一次性口令  ${otp}`,
  `  │ 有效期至    ${expiresAt}`,
  `  │ 副本        ${path}`,
  '  │ 首次登录后必须设定自己的密码；设定成功时这枚口令立即作废。',
  '  └──────────────────────────────────────────────────────────────────',
  '',
].join('\n')

let roster = readRoster(layout)

// Re-issuing is an operator action, not a request: it needs the console, and the
// console is the same trust boundary that seeded the account in the first place.
if (options.rotateOwnerOtp) {
  const owner = ownerOf(roster)
  if (owner === undefined) {
    process.stderr.write('this instance has no owner yet; start it once to seed one\n')
    process.exit(1)
  }
  const { roster: next, otp, expiresAt } = reissueOtp(roster, owner.id, { issuedBy: 'console' })
  writeRoster(layout, next)
  const path = writeBootstrap(layout, { member: owner.id, otp, expiresAt })
  process.stdout.write(credentialBlock({ member: owner.id, otp, expiresAt, path }, '已重签所有者的一次性口令（只显示这一次）'))
  process.stdout.write(`旧密码与 ${owner.id} 的全部会话已作废。门若在运行，下一个请求就会生效。\n`)
  process.exit(0)
}

// The one profile every member host boots. It exists before the first member host
// does, so the composition a member sees is never "whatever the first boot left".
const sharedProfile = ensureSharedProfile(layout)

// The organization owns exactly one credential store. It is created empty rather
// than lazily so a member host never boots against a missing path.
if (!existsSync(layout.credentialsFile)) writeCredentials(layout.credentialsFile, emptyCredentials())

const idleMinutes = options.idle ?? roster.idleMinutes

// One installation serves every member host. It carries the whole composition, so a
// member profile needs no dependencies of its own; see `src/launcher.mjs`.
const installation = readInstallation(options.installation ?? process.env.WORKDSH_WEB_INSTALLATION ?? WEB_INSTALLATION)

const log = (event, data = {}) => {
  process.stdout.write(`${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`)
}

const audit = createAuditLog(layout, { log })

/**
 * Seed the first owner.
 *
 * This is the only place an organization comes into existence, and it happens
 * because a process could be started — not because a browser arrived first. The
 * plaintext is printed and written once; the roster keeps only its hash.
 */
const seeded = seedOwner(layout, { record: audit.record })
if (seeded !== undefined) {
  roster = readRoster(layout)
  log('bootstrap', { member: seeded.member, expiresAt: seeded.expiresAt, file: seeded.path })
}

const sessions = createMemberLoginSessions({ rosterOf: () => readRoster(layout) })
let ocrProxyEnv = undefined
const supervisor = createSupervisor({
  layout,
  installation,
  cwd: repositoryRoot,
  idleMinutes,
  portBase: options.hostPort,
  getOcrProxy: () => ocrProxyEnv,
  log,
})
const frontDoor = createFrontDoor({
  layout,
  sessions,
  supervisor,
  audit,
  log,
  ...(options.secureCookie === undefined ? {} : { secureCookie: options.secureCookie }),
})

// Nobody at the front door sees the install a member performs inside their own Host,
// so a poll on the shared composition is the only honest record of it: one audit entry
// per change, naming the packages that arrived, left, were enabled or disabled, plus a
// rotation so an idle Host comes back on the new composition.
const watcher = createCompositionWatcher({ layout, audit, log, supervisor })
const origin = `http://${options.bind.includes(':') ? `[${options.bind}]` : options.bind}:${String(options.port)}`

frontDoor.listen(options.port, options.bind, () => {
  const boundAddress = frontDoor.address()
  const actualPort = typeof boundAddress === 'object' && boundAddress ? boundAddress.port : options.port
  if (frontDoor.ocrProxy?.token) {
    ocrProxyEnv = {
      ocrProxyUrl: `http://127.0.0.1:${String(actualPort)}`,
      ocrProxyToken: frontDoor.ocrProxy.token,
    }
  }
  const owner = ownerOf(roster)
  const pending = roster.members.filter(member => isPending(member))
  const lines = [
    `praxis Web instance "${roster.id}"`,
    `  instance  ${layout.root}`,
    `  profile   ${sharedProfile} (one composition, every member)`,
    `  models    ${layout.modelsFile}`,
    `  keys      ${layout.credentialsFile}`,
    `  install   ${installation.directory}`,
    `  bundles   ${String(MEMBER_BUNDLES.length)} (shared composition)`,
    `  front     ${origin}/login`,
    `  idle      ${idleMinutes === 0 ? 'never' : `${String(idleMinutes)} min`}`,
    `  hosts     from port ${String(options.hostPort)} (loopback only)`,
    '',
  ]
  if (owner !== undefined) {
    lines.push(
      `  owner     ${owner.id}${isPending(owner) ? '（待激活）' : ''}`,
      `  members   ${roster.members.map(member => `${member.id}(${member.role}${isPending(member) ? ',待激活' : ''})`).join(', ')}`,
      '',
    )
  }
  if (seeded !== undefined) lines.push(credentialBlock(seeded))
  else if (pending.length > 0) {
    const ownerPending = owner !== undefined && isPending(owner) && bootstrapPending(layout)
    lines.push(
      `  ${String(pending.length)} 个账号还没有设定密码：${pending.map(member => member.id).join('、')}`,
      ...(ownerPending
        ? [`  所有者的一次性口令在 ${readBootstrap(layout)?.path ?? 'bootstrap.txt'}；丢了就用 --rotate-owner-otp 重签`, '']
        : ['']),
    )
  }
  process.stdout.write(`${lines.join('\n')}\n`)
  log('listening', { origin, initialized: isInitialized(roster), members: roster.members.length, pending: pending.length })
  // Keep the printed roster honest after a login sets a password.
  const signatureOf = next => next.members.map(member => `${member.id}:${member.role}:${member.state}:${isPending(member) ? 'p' : 'a'}`).join(',')
  let signature = signatureOf(roster)
  const timer = setInterval(() => {
    const next = readRoster(layout)
    const current = signatureOf(next)
    if (current === signature) return
    signature = current
    roster = next
    log('roster-changed', { members: next.members.map(member => ({ id: member.id, role: member.role, pending: isPending(member) })) })
  }, 5_000)
  timer.unref()
})

let shuttingDown = false
const shutdown = signal => {
  if (shuttingDown) return
  shuttingDown = true
  log('shutdown', { signal })
  watcher.stop()
  frontDoor.closeAllConnections?.()
  frontDoor.close()
  supervisor.shutdown()
  if (process.connected) process.disconnect()
  setTimeout(() => process.exit(0), 200).unref()
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(signal))
process.on('message', message => {
  if (message === 'shutdown' || message?.type === 'shutdown') shutdown('SIGINT')
})
process.on('exit', () => {
  watcher.stop()
  supervisor.shutdown()
})
