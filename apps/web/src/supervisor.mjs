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
import {
  doorComposition,
  enabledOptionalExperts,
  enabledOptionalSkills,
  instanceBundles,
  prepareMemberInstance,
  sharedProfileOf,
} from './instance.mjs'
import { writeMemberHostLauncher } from './launcher.mjs'
import { recoverFromFailedBoot, rememberWorkingComposition, toggleSignatureOf } from './plugins.mjs'

const PROBE_TIMEOUT_MS = 2_000

/**
 * How long a stale host may keep serving after a policy change.
 *
 * Long enough for a pending unary request to finish, short enough that "I saved
 * the model" means "it works now". A page's WebSocket does not extend it: the
 * client reconnects on its own backoff and lands on the host with the new policy.
 */
const STALE_DRAIN_MS = 2_000

/**
 * Whether a stale host may be stopped right now.
 *
 * No pending unary request ⇒ stop at once. Otherwise wait out the drain window: a
 * policy change has to land even while somebody keeps a conversation open, and the
 * page reconnects on its own. Streams never block this — that is the whole point of
 * counting them apart from `unary`.
 *
 * @param host - one host record.
 * @param now - current time in ms, for the tests.
 */
export function memberHostEnv(layout, home, baseEnv = process.env, extras = {}) {
  return {
    ...baseEnv,
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(home, 'agents'),
    WORKDSH_ASSETS_SHARED_ROOT: layout.sharedAssets,
    // Private member derived cache (chat uploads & `my` assets stay strictly member-private);
    // `team` shared derived cache is passed separately via `WORKDSH_ASSETS_TEAM_CACHE_ROOT` (B7-003).
    WORKDSH_ASSETS_CACHE_ROOT: join(home, 'assets-cache'),
    WORKDSH_ASSETS_TEAM_CACHE_ROOT: layout.assetsCache,
    // Optional built-in skill & expert preset gates projected by the front door (B8-003).
    WORKDSH_ENABLED_OPTIONAL_SKILLS: enabledOptionalSkills(layout).join(','),
    WORKDSH_ENABLED_OPTIONAL_EXPERTS: enabledOptionalExperts(layout).join(','),
    ...(extras?.ocrProxyUrl ? { WORKDSH_OCR_PROXY_URL: extras.ocrProxyUrl } : {}),
    ...(extras?.ocrProxyToken ? { WORKDSH_OCR_PROXY_TOKEN: extras.ocrProxyToken } : {}),
  }
}

export function staleReplaced(host, now = Date.now()) {
  if (host?.stale !== true) return false
  if ((host.unary ?? 0) === 0) return true
  const since = typeof host.staleSince === 'number' && host.staleSince > 0 ? host.staleSince : now
  return now - since >= STALE_DRAIN_MS
}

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
  const getOcrProxy = typeof options.getOcrProxy === 'function' ? options.getOcrProxy : () => undefined
  /**
   * The supervisor's own state, per member:
   * `{ child, port, cookie, revision, lastUsed, ready, unary, streams, stale }`.
   * `unary` counts requests that must finish; `streams` counts the long-lived
   * carriers (the page's WebSocket) that a client re-establishes on its own.
   */
  const hosts = new Map()
  const starting = new Map()
  const pendingWarmup = new Set()
  const lastErrors = new Map()
  let nextPort = portBase
  let closing = false

  /**
   * Revision of what the *deployment* owns, for one member.
   *
   * The inputs are the text the deployment would write — the bundle list and this
   * member's door layer — plus which installation serves them, the repository lock
   * file, and the shared profile's own composition: its `package.json` (which
   * bundles and extra dependencies it carries) and its lockfile.
   *
   * The shared profile's **patch file is deliberately not hashed**. It is where
   * every member's settings, plugin toggles and MCP servers live; hashing it would
   * turn "somebody picked a dark theme" into "restart every member host". Installs
   * and removals do change `package.json` and the lockfile, so those still retire
   * every host — and the installing member keeps working through HMR meanwhile.
   *
   * Nothing a member host may rewrite is hashed as a file: an earlier version hashed
   * the model files, and every key save looked like a deployment change that
   * replaced the host in the middle of the request that saved it.
   */
  const lockText = () => {
    try {
      return readFileSync(join(cwd, 'pnpm-lock.yaml'), 'utf8')
    } catch {
      return '\u0001absent'
    }
  }
  const sharedProfileText = profile => {
    const read = file => {
      try {
        return readFileSync(join(profile, file), 'utf8')
      } catch {
        return '\u0001absent'
      }
    }
    return `${read('package.json')}\n${read('pnpm-lock.yaml')}`
  }
  const revisionOf = memberId =>
    contentRevision(
      // The bundles and optional built-in feature packs an organization runs, so
      // toggling any of them in `/admin` immediately triggers Host rotation.
      instanceBundles(layout).join('\n'),
      `skills=${enabledOptionalSkills(layout).join(',')}\nexperts=${enabledOptionalExperts(layout).join(',')}`,
      doorComposition(layout, memberId),
      `${installation.anchor}\n${lockText()}`,
      sharedProfileText(sharedProfileOf(layout)),
      // Plugin toggles only: `disabled:` rows retire every Host on its next sweep,
      // while a settings write (a theme, a locale, an MCP server) does not. Both live
      // in the same patch file, so the difference has to be read out of it.
      toggleSignatureOf(layout),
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
    if (host !== undefined) {
      host.ready = false
      try {
        host.child.kill()
      } catch {
        // Already gone.
      }
      log('stop', { member: memberId, port: host.port })
    }
    if (!closing && pendingWarmup.delete(memberId)) {
      queueMicrotask(() => { void startWarmup(memberId) })
    }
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
    // The door layer rides along as a `--patch` overlay: the loader applies overlays
    // after the shared profile's own patch, which is what keeps identity and the
    // organization's model policy out of a member's reach.
    const launcher = writeMemberHostLauncher(home, {
      installation,
      profile: prepared.profile,
      patchFiles: [prepared.doorLayer],
    })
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
      env: memberHostEnv(layout, home, process.env, getOcrProxy()),
    })
    const host = { child, port, cookie: undefined, revision: revisionOf(memberId), lastUsed: Date.now(), ready: false, unary: 0, streams: 0, stale: false, staleSince: 0 }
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
    // "The last composition that worked" is what a rollback can honestly mean here:
    // the front door never sees who installed what, so the unit of recovery is the
    // whole shared composition, recorded the moment one actually booted.
    const snapshot = rememberWorkingComposition(layout, memberId)
    if (snapshot !== undefined) log('composition-snapshot', { member: memberId, snapshot: snapshot.id })
    return host
  }

  /**
   * Start one member host, and survive one bad composition.
   *
   * A Host that cannot boot is the only fatal failure mode of a shared profile: one
   * member installs something that breaks the composition and *everybody* is down.
   * The breaker restores the last good snapshot and retries exactly once — never a
   * loop, because a composition broken beyond a restore must fail visibly.
   */
  const spawnWithBreaker = async memberId => {
    try {
      return await spawnHost(memberId)
    } catch (error) {
      const restored = recoverFromFailedBoot(layout, String(error?.message ?? error), memberId)
      if (restored === undefined) throw error
      log('breaker-restore', { member: memberId, from: restored.id })
      return await spawnHost(memberId)
    }
  }

  /**
   * Ensure the member host is running, and keep it running until the caller is
   * done with it.
   *
   * A host whose deployment revision changed is marked `stale` rather than
   * stopped here: stopping mid-request is what turned a model save into a 502.
   * The stale host keeps serving until the sweep replaces it — immediately when
   * nothing is pending, and after {@link STALE_DRAIN_MS} at the latest, because a
   * policy change must reach the product instead of waiting for an idle page.
   *
   * @param memberId - the member.
   * @param options - `{ stream }`: true for the long-lived carrier (a WebSocket),
   *   false for a request that must finish before the host may be replaced.
   * @returns `{ port, cookie, release }`; call `release` when the exchange ends.
   */
  const ensure = async (memberId, options = {}) => {
    if (closing) throw new Error('instance: supervisor is shutting down')
    // A stream is the page's carrier, not work in progress: the client reconnects
    // with its own backoff when the socket drops. Counting it as a pending request
    // would mean a host can never be replaced while somebody has the page open —
    // which is exactly how a model policy change used to need a service restart.
    const stream = options.stream === true
    const lease = host => {
      if (stream) host.streams += 1
      else host.unary += 1
      return { port: host.port, cookie: host.cookie, release: () => releaseHost(memberId, stream) }
    }
    const existing = hosts.get(memberId)
    if (existing !== undefined && existing.ready) {
      if (existing.revision !== revisionOf(memberId)) {
        if (!existing.stale) {
          log('revision-changed', { member: memberId, port: existing.port })
          existing.stale = true
          existing.staleSince = Date.now()
        }
      }
      existing.lastUsed = Date.now()
      return lease(existing)
    }
    const pending = starting.get(memberId)
    if (pending === undefined) {
      lastErrors.delete(memberId)
      const startingPromise = spawnWithBreaker(memberId)
        .then(host => {
          lastErrors.delete(memberId)
          return lease(host)
        })
        .catch(error => {
          lastErrors.set(memberId, { at: Date.now(), message: String(error?.message ?? error) })
          throw error
        })
        .finally(() => starting.delete(memberId))
      starting.set(memberId, startingPromise)
      return startingPromise
    }
    const settled = await pending
    const host = hosts.get(memberId)
    if (host !== undefined) return lease(host)
    return settled
  }

  const releaseHost = (memberId, stream) => {
    const host = hosts.get(memberId)
    if (host === undefined) return
    if (stream) host.streams = Math.max(0, host.streams - 1)
    else host.unary = Math.max(0, host.unary - 1)
    host.lastUsed = Date.now()
  }

  const sweep = () => {
    const now = Date.now()
    for (const [memberId, host] of hosts) {
      if (!host.ready) continue
      // A stale host is replaced as soon as no request is pending, and in any case
      // once the drain window has passed: a policy change must not wait for a page
      // to become idle. A page's WebSocket is cut here on purpose — the client
      // reconnects on its own backoff and lands on the host that has the new policy.
      if (staleReplaced(host, now)) {
        log('revision-restart', { member: memberId, port: host.port, unary: host.unary, streams: host.streams, forced: host.unary > 0 })
        stop(memberId)
        continue
      }
      // Idling is about resources, not policy: a page somebody still has open keeps
      // its host, so its stream counts here even though it does not block rotation.
      if (idleMs === 0 || host.unary > 0 || host.streams > 0) continue
      if (now - host.lastUsed < idleMs) continue
      log('idle-stop', { member: memberId })
      stop(memberId)
    }
  }
  const timer = setInterval(sweep, Math.min(60_000, Math.max(2_000, Math.floor(idleMs / 4) || 2_000)))
  timer.unref()

  const shutdown = () => {
    closing = true
    pendingWarmup.clear()
    clearInterval(timer)
    for (const memberId of [...hosts.keys()]) stop(memberId)
  }

  const isReady = memberId => {
    const host = hosts.get(memberId)
    return host !== undefined && host.ready === true && host.stale !== true
  }

  const startWarmup = async memberId => {
    if (closing || isReady(memberId)) return false
    try {
      const target = await ensure(memberId)
      target.release()
      return true
    } catch (error) {
      log('warmup-failed', { member: memberId, error: String(error?.message ?? error) })
      return false
    }
  }

  /**
   * Ensure a member host boots in the background without blocking the caller.
   *
   * If a stale host is still draining before `sweep` stops it, defer startup until
   * `stop()` clears the stale slot so warmup always spawns the fresh revision.
   */
  const warmup = memberId => {
    if (closing) return Promise.resolve(false)
    const host = hosts.get(memberId)
    if (host !== undefined && host.ready === true && host.stale !== true) return Promise.resolve(false)
    if (host !== undefined && host.stale === true) {
      pendingWarmup.add(memberId)
      setTimeout(sweep, 0).unref()
      return Promise.resolve(true)
    }
    void startWarmup(memberId)
    return Promise.resolve(true)
  }

  const memberState = memberId => {
    const host = hosts.get(memberId)
    if (host !== undefined) {
      if (host.stale === true) {
        return { phase: 'restarting', port: host.port, revision: host.revision }
      }
      if (host.ready === true) {
        return { phase: 'ready', port: host.port, revision: host.revision }
      }
      return { phase: 'starting', port: host.port, revision: host.revision }
    }
    if (pendingWarmup.has(memberId)) return { phase: 'restarting' }
    if (starting.has(memberId)) return { phase: 'starting' }
    const failure = lastErrors.get(memberId)
    if (failure !== undefined) return { phase: 'error', error: failure.message, at: failure.at }
    return { phase: 'stopped' }
  }

  /**
   * Mark every running host as out of date.
   *
   * A model policy change is a deployment change for every member at once, and
   * waiting for each of them to be asked for a page before noticing would leave a
   * running instance serving the previous providers. The sweep then replaces them
   * right away when idle, and after {@link STALE_DRAIN_MS} otherwise, so the change
   * always lands without a service restart.
   */
  const invalidate = () => {
    let marked = 0
    const now = Date.now()
    for (const host of hosts.values()) {
      if (!host.ready) continue
      if (!host.stale) host.staleSince = now
      host.stale = true
      marked += 1
    }
    if (marked > 0) {
      log('invalidate', { hosts: marked })
      // One pass now (rotates everything idle) and one after the drain window
      // (rotates what was busy). The interval sweep remains the backstop.
      setTimeout(sweep, 0).unref()
      setTimeout(sweep, STALE_DRAIN_MS + 250).unref()
    }
    return marked
  }

  return {
    ensure,
    stop,
    shutdown,
    invalidate,
    isReady,
    warmup,
    memberState,
    idleMs,
    revision: revisionOf,
    status: () => [...hosts].map(([memberId, host]) => ({ member: memberId, port: host.port, ready: host.ready, revision: host.revision, stale: host.stale === true, unary: host.unary, streams: host.streams })),
  }
}
