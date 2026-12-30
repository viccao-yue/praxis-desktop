/**
 * Reusable member workspace & session cwd path normalizer / repair engine.
 *
 * Fixes stale absolute prefixes left behind when an instance directory is moved,
 * mounted at a different path inside Docker (e.g. `/var/lib/kaiwu-neo/instance`
 * vs `/var/lib/kaiwu-instance`), or migrated from an older version.
 *
 * Handles, per member under `<instanceDir>/members/<memberId>/home`:
 *   1. `storages/workspace.json` (`tables.workspaces[*].path`)
 *   2. `sessions/<projectKey>/<sessionSeg>/session.v4.jsonl.zstd`
 *      (rewrites frame-0 header `cwd` preserving all multi-frame zstd events &
 *       checksums, and relocates `<sessionSeg>` into the matching `projectKey(newCwd)` dir)
 *   3. `storages/session_projcache/sessions/*.json`
 *      (`record.identity.cwd` and `record.rows.workingDirectory.val`)
 *   4. `storages/workdsh_experts/bindings/*.json` (`record.workspaceRef`)
 *   5. Ensures `<memberHome>/documents/deepseek-harness/default-workspace` exists on disk.
 *
 * All file writes are atomic and the operation is strictly idempotent:
 * running it a second time performs zero rewrites.
 */
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { join, posix, resolve } from 'node:path'
import zlib from 'node:zlib'
import {
  isRecord,
  projectKey,
  readJsonSafe,
  rewriteZstdHeaderCwd,
  scanZstdFrames,
  writeFileAtomic,
  writeJsonAtomic,
} from './common.mjs'

const MEMBER_HOME_PATH_RE = /^(.*)[/\\]members[/\\]([^/\\]+)[/\\]home(?:([/\\].*))?$/
const DEFAULT_WORKSPACE_TAIL_RE = /[/\\]documents[/\\]deepseek-harness[/\\]default-workspace[/\\]?$/

function isPosixTarget(targetPath) {
  return typeof targetPath === 'string' && targetPath.startsWith('/')
}

/** Join path segments using POSIX `/` when targeting a POSIX runtime root, else native `path.join`. */
export function joinRuntimePath(base, ...segments) {
  const cleanSegments = segments.flatMap(seg => String(seg).split(/[/\\]+/).filter(Boolean))
  if (isPosixTarget(base)) {
    return posix.join(base, ...cleanSegments)
  }
  return join(base, ...cleanSegments)
}

/**
 * Compute the canonical runtime path for a member-owned path string, or return
 * `undefined` when it already matches `targetMemberHome` or does not belong to
 * this member's home / default workspace.
 */
export function rewriteMemberHomePath(oldPath, memberId, targetMemberHome, options = {}) {
  if (typeof oldPath !== 'string' || oldPath.length === 0) return undefined
  const targetDefaultWs = joinRuntimePath(targetMemberHome, 'documents', 'deepseek-harness', 'default-workspace')

  const match = MEMBER_HOME_PATH_RE.exec(oldPath)
  if (match && match[2] === memberId) {
    const rawSuffix = match[3] ?? ''
    const suffixParts = rawSuffix.split(/[/\\]+/).filter(Boolean)
    const canonical =
      suffixParts.length > 0
        ? joinRuntimePath(targetMemberHome, ...suffixParts)
        : isPosixTarget(targetMemberHome)
          ? posix.normalize(targetMemberHome)
          : resolve(targetMemberHome)
    return canonical !== oldPath ? canonical : undefined
  }

  if (options.allowDefaultWorkspaceTail && DEFAULT_WORKSPACE_TAIL_RE.test(oldPath)) {
    return targetDefaultWs !== oldPath ? targetDefaultWs : undefined
  }

  return undefined
}

/** Inspect frame 0 header of a multi-frame DSH `.zstd` session log without modifying it. */
function readZstdSessionHeader(buffer) {
  const { frames } = scanZstdFrames(buffer)
  if (frames.length === 0) throw new Error('empty Zstandard session file')
  const frame0Text = zlib.zstdDecompressSync(buffer.subarray(frames[0].start, frames[0].end)).toString('utf8')
  const firstNewline = frame0Text.indexOf('\n')
  if (firstNewline === -1) throw new Error('invalid session header frame: missing newline')
  const header = JSON.parse(frame0Text.slice(0, firstNewline))
  if (header?.type !== 'session') {
    throw new Error(`unexpected first record type: ${JSON.stringify(header?.type)}`)
  }
  return header
}

function copySiblingSessionFiles(srcDir, dstDir) {
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === 'session.v4.jsonl.zstd') continue
    const from = join(srcDir, entry.name)
    const to = join(dstDir, entry.name)
    let st
    try {
      st = lstatSync(from)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) continue
    if (existsSync(to)) continue
    if (st.isDirectory()) {
      mkdirSync(to, { recursive: true })
      copySiblingSessionFiles(from, to)
    } else if (st.isFile()) {
      mkdirSync(dstDir, { recursive: true })
      cpSync(from, to, { preserveTimestamps: true })
    }
  }
}

/**
 * Fast O(1)-ish check used before booting a Web member host: returns `true` only
 * when `workspace.json` or top-level `sessions/` directory names show a stale
 * member-home prefix relative to `targetMemberHome`.
 */
export function memberNeedsWorkspacePathRepair(memberHome, memberId, targetMemberHome = memberHome) {
  if (!existsSync(memberHome)) return false

  const wsFile = join(memberHome, 'storages', 'workspace.json')
  const wsDoc = readJsonSafe(wsFile)
  if (isRecord(wsDoc?.tables?.workspaces)) {
    const defaultWsId = wsDoc.global?.defaultWorkspaceId
    for (const [wsId, ws] of Object.entries(wsDoc.tables.workspaces)) {
      if (!isRecord(ws) || typeof ws.path !== 'string') continue
      const rewritten = rewriteMemberHomePath(ws.path, memberId, targetMemberHome, {
        allowDefaultWorkspaceTail: wsId === defaultWsId || ws.title === 'default-workspace',
      })
      if (rewritten) return true
    }
  }

  const sessionsRoot = join(memberHome, 'sessions')
  if (existsSync(sessionsRoot)) {
    const expectedHomePrefix = projectKey(targetMemberHome).slice(0, -2) // strip trailing `--`
    const expectedDefaultWsKey = projectKey(
      joinRuntimePath(targetMemberHome, 'documents', 'deepseek-harness', 'default-workspace'),
    )
    const memberToken = `-members-${memberId}-home`
    for (const entry of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const name = entry.name
      if (!name.startsWith('--') || !name.endsWith('--')) continue
      if (name.includes(memberToken) && !name.startsWith(expectedHomePrefix)) {
        return true
      }
      if (name.endsWith('-documents-deepseek-harness-default-workspace--') && name !== expectedDefaultWsKey) {
        return true
      }
    }
  }

  return false
}

/**
 * Repair stale workspace / session `cwd` paths inside a single member's home.
 */
export function repairMemberWorkspacePaths({ memberHome, memberId, targetMemberHome = memberHome, dryRun = false }) {
  const result = {
    memberId,
    memberHome,
    targetMemberHome,
    workspaceJsonRewritten: false,
    workspaceEntriesRewritten: 0,
    sessionsRewritten: 0,
    sessionDirsMoved: 0,
    projCacheRewritten: 0,
    expertBindingsRewritten: 0,
    defaultWorkspaceEnsured: false,
    warnings: [],
    errors: [],
  }

  if (!existsSync(memberHome) || !statSync(memberHome).isDirectory()) {
    return result
  }

  // 0. Ensure physical default-workspace exists on disk
  const physicalDefaultWs = join(memberHome, 'documents', 'deepseek-harness', 'default-workspace')
  if (!existsSync(physicalDefaultWs)) {
    if (!dryRun) mkdirSync(physicalDefaultWs, { recursive: true })
    result.defaultWorkspaceEnsured = true
  }

  // 1. storages/workspace.json
  const wsFile = join(memberHome, 'storages', 'workspace.json')
  if (existsSync(wsFile)) {
    const wsDoc = readJsonSafe(wsFile)
    if (isRecord(wsDoc?.tables?.workspaces)) {
      const defaultWsId = wsDoc.global?.defaultWorkspaceId
      let changed = false
      for (const [wsId, ws] of Object.entries(wsDoc.tables.workspaces)) {
        if (!isRecord(ws) || typeof ws.path !== 'string') continue
        const nextPath = rewriteMemberHomePath(ws.path, memberId, targetMemberHome, {
          allowDefaultWorkspaceTail: wsId === defaultWsId || ws.title === 'default-workspace',
        })
        if (nextPath) {
          ws.path = nextPath
          changed = true
          result.workspaceEntriesRewritten += 1
        }
      }
      if (changed) {
        if (!dryRun) writeJsonAtomic(wsFile, wsDoc)
        result.workspaceJsonRewritten = true
      }
    }
  }

  // 2. sessions/<projectKey>/<sessionSeg>/session.v4.jsonl.zstd
  const sessionsRoot = join(memberHome, 'sessions')
  if (existsSync(sessionsRoot) && statSync(sessionsRoot).isDirectory()) {
    const projectDirs = readdirSync(sessionsRoot, { withFileTypes: true }).filter(e => e.isDirectory())
    for (const projEntry of projectDirs) {
      const srcProjDir = join(sessionsRoot, projEntry.name)
      let sessionEntries
      try {
        sessionEntries = readdirSync(srcProjDir, { withFileTypes: true }).filter(e => e.isDirectory())
      } catch {
        continue
      }

      for (const sessEntry of sessionEntries) {
        const srcSessDir = join(srcProjDir, sessEntry.name)
        const srcZstd = join(srcSessDir, 'session.v4.jsonl.zstd')
        if (!existsSync(srcZstd)) continue

        try {
          const rawBuf = readFileSync(srcZstd)
          const header = readZstdSessionHeader(rawBuf)
          const oldCwd = typeof header.cwd === 'string' ? header.cwd : ''
          if (!oldCwd) continue

          const nextCwd = rewriteMemberHomePath(oldCwd, memberId, targetMemberHome, {
            allowDefaultWorkspaceTail: true,
          })
          const finalCwd = nextCwd ?? oldCwd
          const desiredProjKey = projectKey(finalCwd)
          const needsDirMove = projEntry.name !== desiredProjKey

          if (!nextCwd && !needsDirMove) continue

          const dstProjDir = join(sessionsRoot, desiredProjKey)
          const dstSessDir = join(dstProjDir, sessEntry.name)
          const dstZstd = join(dstSessDir, 'session.v4.jsonl.zstd')

          if (needsDirMove && existsSync(dstZstd)) {
            result.warnings.push(
              `成员 ${memberId} 会话 ${sessEntry.name} 目标位置已存在（${dstZstd}），跳过移动以避免覆盖`,
            )
            continue
          }

          if (!dryRun) {
            mkdirSync(dstSessDir, { recursive: true })
            if (nextCwd) {
              const rewritten = rewriteZstdHeaderCwd(rawBuf, finalCwd)
              writeFileAtomic(dstZstd, rewritten.buffer)
            } else {
              writeFileAtomic(dstZstd, rawBuf)
            }
            if (needsDirMove) {
              copySiblingSessionFiles(srcSessDir, dstSessDir)
              rmSync(srcSessDir, { recursive: true, force: true })
            }
          }

          if (nextCwd) result.sessionsRewritten += 1
          if (needsDirMove) result.sessionDirsMoved += 1
        } catch (err) {
          result.errors.push(
            `成员 ${memberId} 会话 ${srcZstd} 处理失败：${err instanceof Error ? err.message : String(err)}`,
          )
        }
      }

      // Remove now-empty legacy projectKey directory
      if (!dryRun && existsSync(srcProjDir)) {
        try {
          if (readdirSync(srcProjDir).length === 0) {
            rmdirSync(srcProjDir)
          }
        } catch {
          // Leave directory untouched if not empty or busy.
        }
      }
    }
  }

  // 3. storages/session_projcache/sessions/*.json
  const projCacheDir = join(memberHome, 'storages', 'session_projcache', 'sessions')
  if (existsSync(projCacheDir) && statSync(projCacheDir).isDirectory()) {
    for (const file of readdirSync(projCacheDir)) {
      if (!file.endsWith('.json')) continue
      const full = join(projCacheDir, file)
      const doc = readJsonSafe(full)
      if (!isRecord(doc?.record)) continue
      let changed = false

      if (isRecord(doc.record.identity) && typeof doc.record.identity.cwd === 'string') {
        const nextCwd = rewriteMemberHomePath(doc.record.identity.cwd, memberId, targetMemberHome, {
          allowDefaultWorkspaceTail: true,
        })
        if (nextCwd) {
          doc.record.identity.cwd = nextCwd
          changed = true
        }
      }

      if (isRecord(doc.record.rows?.workingDirectory) && typeof doc.record.rows.workingDirectory.val === 'string') {
        const nextWd = rewriteMemberHomePath(doc.record.rows.workingDirectory.val, memberId, targetMemberHome, {
          allowDefaultWorkspaceTail: true,
        })
        if (nextWd) {
          doc.record.rows.workingDirectory.val = nextWd
          changed = true
        }
      }

      if (changed) {
        if (!dryRun) writeJsonAtomic(full, doc)
        result.projCacheRewritten += 1
      }
    }
  }

  // 4. storages/workdsh_experts/bindings/*.json
  const expertBindingsDir = join(memberHome, 'storages', 'workdsh_experts', 'bindings')
  if (existsSync(expertBindingsDir) && statSync(expertBindingsDir).isDirectory()) {
    for (const file of readdirSync(expertBindingsDir)) {
      if (!file.endsWith('.json')) continue
      const full = join(expertBindingsDir, file)
      const doc = readJsonSafe(full)
      if (!isRecord(doc?.record) || typeof doc.record.workspaceRef !== 'string') continue
      const nextRef = rewriteMemberHomePath(doc.record.workspaceRef, memberId, targetMemberHome, {
        allowDefaultWorkspaceTail: true,
      })
      if (nextRef) {
        doc.record.workspaceRef = nextRef
        if (!dryRun) writeJsonAtomic(full, doc)
        result.expertBindingsRewritten += 1
      }
    }
  }

  return result
}

/**
 * Repair stale workspace / session `cwd` paths across every member of an instance.
 *
 * @param options.instanceDir  Physical instance directory on disk to inspect/repair.
 * @param options.targetRoot   Runtime instance root path seen by the running process/container
 *                             (defaults to `resolve(instanceDir)`).
 * @param options.dryRun       When true, inspect and report changes without modifying any file.
 */
export function repairInstanceWorkspacePaths({ instanceDir, targetRoot, dryRun = false }) {
  const physicalRoot = resolve(instanceDir)
  const runtimeRoot = targetRoot ? (isPosixTarget(targetRoot) ? posix.normalize(targetRoot) : resolve(targetRoot)) : physicalRoot

  if (!existsSync(physicalRoot)) {
    throw new Error(`INSTANCE_NOT_FOUND: ${physicalRoot}`)
  }

  const report = {
    dryRun: Boolean(dryRun),
    instanceDir: physicalRoot,
    targetRoot: runtimeRoot,
    membersScanned: 0,
    membersChanged: 0,
    workspaceFilesRewritten: 0,
    workspaceEntriesRewritten: 0,
    sessionsRewritten: 0,
    sessionDirsMoved: 0,
    projCacheRewritten: 0,
    expertBindingsRewritten: 0,
    defaultWorkspacesEnsured: 0,
    members: [],
    warnings: [],
    errors: [],
  }

  const membersDir = join(physicalRoot, 'members')
  if (!existsSync(membersDir) || !statSync(membersDir).isDirectory()) {
    return report
  }

  for (const entry of readdirSync(membersDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const memberId = entry.name
    const memberHome = join(membersDir, memberId, 'home')
    if (!existsSync(memberHome) || !statSync(memberHome).isDirectory()) continue

    const targetMemberHome = joinRuntimePath(runtimeRoot, 'members', memberId, 'home')
    const m = repairMemberWorkspacePaths({ memberHome, memberId, targetMemberHome, dryRun })
    report.membersScanned += 1
    report.members.push(m)
    const changed =
      m.workspaceJsonRewritten ||
      m.sessionsRewritten > 0 ||
      m.sessionDirsMoved > 0 ||
      m.projCacheRewritten > 0 ||
      m.expertBindingsRewritten > 0 ||
      m.defaultWorkspaceEnsured
    if (changed) report.membersChanged += 1
    if (m.workspaceJsonRewritten) report.workspaceFilesRewritten += 1
    report.workspaceEntriesRewritten += m.workspaceEntriesRewritten
    report.sessionsRewritten += m.sessionsRewritten
    report.sessionDirsMoved += m.sessionDirsMoved
    report.projCacheRewritten += m.projCacheRewritten
    report.expertBindingsRewritten += m.expertBindingsRewritten
    if (m.defaultWorkspaceEnsured) report.defaultWorkspacesEnsured += 1
    report.warnings.push(...m.warnings)
    report.errors.push(...m.errors)
  }

  return report
}
