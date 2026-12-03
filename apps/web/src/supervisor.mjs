/**
 * Member host supervisor.
 *
 * One member is one official Host process with its own `DSH_HOME`. The
 * supervisor owns their lifecycle and nothing else: it starts a host on demand,
 * keeps the browser cookie that host minted, restarts a host whose instance
 * revision changed, and stops idle hosts.
 *
 * Everything the proxy needs to reach a member is in `ensure()`: a loopback port
 * and the host's own sign-in cookie. No member port is ever published; only the
 * front door listens beyond loopback.
 */
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { contentRevision } from 'workdsh-instance'
import { instanceBundles, memberComposition, prepareMemberInstance } from './instance.mjs'
import { writeMemberHostLauncher } from './launcher.mjs'

const PROBE_TIMEOUT_MS = 2_000
/**
 * How long a member host may take to answer its first request.
 *
 * The composition is the whole product — official bundles, six kaiwu features and
 * the community catalog — so a cold boot opens SQLite domains and mounts every
 * plugin before it binds. Measured at tens of seconds on a loaded machine, so the
 * window is generous: waiting longer costs a slow first page, while giving up early
 * costs a `502` the member cannot explain.
 */
const READY_TIMEOUT_MS = 240_000
const READY_POLL_MS = 300
/** How many ports above the base the supervisor is willing to try. */
const PORT_ATTEMPTS = 400

/** Whether a loopback TCP port is free right now. */
const portIsFree = port =>
  new Promise(resolve => {
    const probe = createServer()
    probe.once('error', () => resolve(false))
    probe.once('listening', () => probe.close(() => resolve(true)))
    probe.listen(port, '127.0.0.1')
  })

/** The cookie header the official `/connect` exchange answers with. */
const cookieFrom = setCookie => {
  const entries = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []
  return entries.map(entry => entry.split(';')[0]).filter(Boolean).join('; ')
}

/**
 * @param options - `{ layout, installation, cwd, portBase, idleMinutes, log }`.
 */
export function createSupervisor(options) {
  const { layout, installation, cwd } = options
  if (installation === undefined) throw new Error('instance: the supervisor needs an installation to boot member hosts from')
  const portBase = options.portBase ?? 39_400
  const log = options.log ?? (() => {})
  const idleMs = Math.max(0, (options.idleMinutes ?? 15) * 60_000)
  /**
   * The supervisor's own state, per member:
   * `{ child, port, cookie, revision, lastUsed, ready, inFlight, stale }`.
   */
  const hosts = new Map()
  const starting = new Map()
  let nextPort = portBase
  let closing = false

  /**
   * Revision of what the *deployment* owns, for one member.
   *
   * The inputs are the text the deployment would write — the bundle list and the
   * whole projected patch chain — plus which installation serves them and the
   * workspace lock file. No file a member host may rewrite is hashed: doing that
   * once made every key save look like a deployment change, and the supervisor
   * replaced the host in the middle of the request that was saving it.
   */
  const lockText = () => {
    try {
      return readFileSync(join(cwd, 'pnpm-lock.yaml'), 'utf8')
    } catch {
      return '\u0001absent'
    }
  }
  const revisionOf = memberId =>
    contentRevision(
      // The bundles an organization actually runs, so switching one off is a
      // deployment change like any other.
      instanceBundles(layout).join('\n'),
      memberComposition(layout, memberId),
      `${installation.anchor}\n${lockText()}`,
    )

  /**
   * Reserve a loopback port for one member host.
   *
   * The port is *probed*, not assumed: a stale host from a previous deployment, a
   * second instance on the same machine, or anything else already listening would
   * otherwise make a member host exit at boot with `EADDRINUSE`, which surfaces as
   * an unexplained 502 on the member's first page.
   */
  const allocatePort = async () => {
    const used = new Set([...hosts.values()].map(host => host.port))
    for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt += 1) {
      const candidate = nextPort
      nextPort += 1
      if (used.has(candidate)) continue
      if (await portIsFree(candidate)) return candidate
      log('port-busy', { port: candidate })
    }
    throw new Error('instance: no free loopback port for a member host')
  }

  const stop = memberId => {
    const host = hosts.get(memberId)
    hosts.delete(memberId)
    if (host === undefined) return
    host.ready = false
    try {
      host.child.kill()
    } catch {
      // Already gone.
    }
    log('stop', { member: memberId, port: host.port })
  }

  /**
   * Exchange the host's launch token for its page cookie.
   *
   * The root token exchange (`/?token=…`) answers 303 with the cookie that
   * authorizes the index; `/connect?token=…` is the socket-side exchange and its
   * cookie does not authorize a page. The token is single-use, so this runs
   * exactly once per boot.
   */
  const adopt = async (memberId, port) => {
    const origin = `http://127.0.0.1:${String(port)}`
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const token = /token=([A-Za-z0-9_-]+)/.exec(transcriptOf(memberId) ?? '')?.[1]
      if (token !== undefined) {
        try {
          const response = await fetch(`${origin}/?token=${token}`, { redirect: 'manual' })
          const cookie = cookieFrom(response.headers.getSetCookie?.() ?? response.headers.get('set-cookie'))
          if (cookie) return cookie
        } catch {
          // The line naming the token is printed a moment before the socket accepts;
          // a refusal here is a retry, not a dead member.
        }
      }
      await delay(READY_POLL_MS)
    }
    return undefined
  }

  /** Everything the member host has printed so far; the token line lives there. */
  const transcripts = new Map()
  const transcriptOf = memberId => transcripts.get(memberId)
  const record = (memberId, chunk) => {
    const previous = transcripts.get(memberId) ?? ''
    transcripts.set(memberId, (previous + chunk).slice(-8_000))
  }

  const spawnHost = async memberId => {
    const startedAt = Date.now()
    const prepared = prepareMemberInstance(layout, memberId)
    const port = await allocatePort()
    const home = prepared.home
    // The launcher is generated per boot so it cannot outlive an installation move.
    const launcher = writeMemberHostLauncher(home, { installation, profile: prepared.profile })
    const logFile = layout.memberLog(memberId)
    mkdirSync(dirname(logFile), { recursive: true })
    const sink = createWriteStream(logFile, { flags: 'a' })
    const child = spawn(process.execPath, [
      launcher,
      '--no-open',
      '--port', String(port),
    ], {
      // A member's tools run in that member's own home, never the deployment's.
      cwd: home,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DSH_HOME: home },
    })
    const host = { child, port, cookie: undefined, revision: revisionOf(memberId), lastUsed: Date.now(), ready: false, inFlight: 0, stale: false }
    hosts.set(memberId, host)
    transcripts.set(memberId, '')
    const collect = chunk => {
      const text = String(chunk)
      record(memberId, text)
      sink.write(text)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('exit', code => {
      sink.end()
      if (hosts.get(memberId) === host) {
        hosts.delete(memberId)
        log('exit', { member: memberId, code })
      }
    })
    log('spawn', { member: memberId, port })

    const origin = `http://127.0.0.1:${String(port)}`
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`member host ${memberId} exited with ${String(child.exitCode)}`)
      try {
        const probe = await fetch(`${origin}/`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
        // 401 means "listening, needs its sign-in exchange"; 302 is our own front
        // door, never this host. Both prove the socket is bound.
        if (probe.status === 401 || probe.status === 200) break
        if (probe.status === 404) break
      } catch {
        // Not listening yet.
      }
      await delay(READY_POLL_MS)
    }
    const cookie = await adopt(memberId, port)
    if (cookie === undefined) {
      stop(memberId)
      throw new Error(`member host ${memberId} never answered the sign-in exchange; see ${logFile}`)
    }
    host.cookie = cookie
    host.ready = true
    log('ready', { member: memberId, port, ms: Date.now() - startedAt })
    return host
  }

  /**
   * Ensure the member host is running, and keep it running until the caller is
   * done with it.
   *
   * A host whose deployment revision changed is marked `stale` rather than
   * stopped here: stopping mid-flight is what turned a model save into a 502.
   * The stale host keeps serving, and the sweep replaces it once nothing is
   * in flight.
   *
   * @returns `{ port, cookie, release }`; call `release` when the exchange ends.
   */
  const ensure = async memberId => {
    if (closing) throw new Error('instance: supervisor is shutting down')
    const existing = hosts.get(memberId)
    if (existing !== undefined && existing.ready) {
      if (existing.revision !== revisionOf(memberId)) {
        if (!existing.stale) {
          log('revision-changed', { member: memberId, port: existing.port })
          existing.stale = true
        }
      }
      existing.lastUsed = Date.now()
      existing.inFlight += 1
      return { port: existing.port, cookie: existing.cookie, release: () => releaseHost(memberId) }
    }
    const pending = starting.get(memberId)
    if (pending === undefined) {
      const startingPromise = spawnHost(memberId)
        .then(host => {
          host.inFlight += 1
          return { port: host.port, cookie: host.cookie, release: () => releaseHost(memberId) }
        })
        .finally(() => starting.delete(memberId))
      starting.set(memberId, startingPromise)
      return startingPromise
    }
    const settled = await pending
    const host = hosts.get(memberId)
    if (host !== undefined) host.inFlight += 1
    return { ...settled, release: () => releaseHost(memberId) }
  }

  const releaseHost = memberId => {
    const host = hosts.get(memberId)
    if (host === undefined) return
    host.inFlight = Math.max(0, host.inFlight - 1)
    host.lastUsed = Date.now()
  }

  const sweep = () => {
    const now = Date.now()
    for (const [memberId, host] of hosts) {
      if (!host.ready) continue
      // Replace a stale host only once nothing is being served by it.
      if (host.stale && host.inFlight === 0) {
        log('revision-restart', { member: memberId, port: host.port })
        stop(memberId)
        continue
      }
      if (idleMs === 0 || host.inFlight > 0) continue
      if (now - host.lastUsed < idleMs) continue
      log('idle-stop', { member: memberId })
      stop(memberId)
    }
  }
  const timer = setInterval(sweep, Math.min(60_000, Math.max(2_000, Math.floor(idleMs / 4) || 2_000)))
  timer.unref()

  const shutdown = () => {
    closing = true
    clearInterval(timer)
    for (const memberId of [...hosts.keys()]) stop(memberId)
  }

  /**
   * Mark every running host as out of date.
   *
   * A model policy change is a deployment change for every member at once, and
   * waiting for each of them to be asked for a page before noticing would leave a
   * running instance serving the previous providers. Nothing is stopped here: the
   * sweep replaces a stale host only once it is answering nothing.
   */
  const invalidate = () => {
    let marked = 0
    for (const host of hosts.values()) {
      if (!host.ready) continue
      host.stale = true
      marked += 1
    }
    if (marked > 0) {
      log('invalidate', { hosts: marked })
      // Replace them promptly rather than at the next idle interval; a host that
      // is mid-request is still safe because the sweep waits for `inFlight`.
      setTimeout(sweep, 1_000).unref()
    }
    return marked
  }

  return {
    ensure,
    stop,
    shutdown,
    invalidate,
    idleMs,
    revision: revisionOf,
    status: () => [...hosts].map(([memberId, host]) => ({ member: memberId, port: host.port, ready: host.ready, revision: host.revision, stale: host.stale === true, inFlight: host.inFlight })),
  }
}
