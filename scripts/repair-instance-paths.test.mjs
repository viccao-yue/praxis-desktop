import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  compressZstdChecksummedFrame,
  decompressZstdAllFrames,
  encodeSegment,
  projectKey,
} from './migration/common.mjs'
import {
  memberNeedsWorkspacePathRepair,
  repairInstanceWorkspacePaths,
} from './migration/repair-workspace-paths.mjs'
import { migrateM6ToM7 } from './migrate-m6-to-m7.mjs'
import { instanceLayout, prepareMemberInstance } from '../apps/web/src/instance.mjs'
import { writeRoster } from '../apps/web/src/roster.mjs'

function makeMultiFrameSessionZstd(sessionId, cwd, events) {
  const headerLine = `${JSON.stringify({
    type: 'session',
    version: 4,
    id: sessionId,
    createdAt: 1798092945635,
    cwd,
    isSeeded: false,
  })}\n`
  const frames = [compressZstdChecksummedFrame(Buffer.from(headerLine, 'utf8'))]
  for (const evt of events) {
    frames.push(compressZstdChecksummedFrame(Buffer.from(`${JSON.stringify(evt)}\n`, 'utf8')))
  }
  return Buffer.concat(frames)
}

function seedStaleMemberHome(instanceDir, memberId, oldRoot) {
  const home = join(instanceDir, 'members', memberId, 'home')
  const oldDefaultWs = `${oldRoot}/members/${memberId}/home/documents/deepseek-harness/default-workspace`
  const oldProjWs = `${oldRoot}/members/${memberId}/home/workdsh-projects/${'a'.repeat(64)}`

  // 1. workspace.json
  mkdirSync(join(home, 'storages'), { recursive: true })
  writeFileSync(
    join(home, 'storages', 'workspace.json'),
    JSON.stringify(
      {
        unit: { name: 'workspace', version: 2 },
        global: {
          initialized: true,
          defaultWorkspaceId: `ws_${memberId}_default`,
          workspaceIds: [`ws_${memberId}_default`],
          archivedSessionIds: [],
          pinnedSessionIds: [],
        },
        tables: {
          workspaces: {
            [`ws_${memberId}_default`]: {
              path: oldDefaultWs,
              title: 'default-workspace',
              sessionIds: ['session-1', 'session-proj'],
            },
          },
        },
      },
      null,
      2,
    ),
  )

  // 2. Multi-frame zstd session under default-workspace + sibling file
  const s1Dir = join(home, 'sessions', projectKey(oldDefaultWs), encodeSegment('session-1'))
  mkdirSync(s1Dir, { recursive: true })
  const s1Events = [
    { seq: 0, type: 'turn/start', time: 1798093000000, data: { turn: 1 } },
    {
      seq: 1,
      type: 'user/message',
      time: 1798093000100,
      data: { role: 'user', content: [{ type: 'text', text: '测试多帧保留' }] },
    },
    { seq: 2, type: 'turn/end', time: 1798093001000, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  writeFileSync(join(s1Dir, 'session.v4.jsonl.zstd'), makeMultiFrameSessionZstd('session-1', oldDefaultWs, s1Events))
  writeFileSync(join(s1Dir, 'note.txt'), 'keep sibling', 'utf8')

  // 3. Multi-frame zstd session under workdsh-projects/<sha256>
  const sProjDir = join(home, 'sessions', projectKey(oldProjWs), encodeSegment('session-proj'))
  mkdirSync(sProjDir, { recursive: true })
  writeFileSync(
    join(sProjDir, 'session.v4.jsonl.zstd'),
    makeMultiFrameSessionZstd('session-proj', oldProjWs, [{ seq: 0, type: 'turn/start', data: { turn: 1 } }]),
  )

  // 4. session_projcache
  mkdirSync(join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true })
  writeFileSync(
    join(home, 'storages', 'session_projcache', 'sessions', 'session-1.json'),
    JSON.stringify({
      version: 7,
      record: {
        identity: { formatVersion: 4, createdAt: 1798092945635, cwd: oldDefaultWs, isSeeded: false, inheritedEventCount: 0 },
        rows: {
          title: { ver: 1, seq: 1, val: '历史会话标题' },
          workingDirectory: { ver: 1, seq: 1, val: oldDefaultWs },
        },
      },
    }),
  )

  // 5. workdsh_experts/bindings
  mkdirSync(join(home, 'storages', 'workdsh_experts', 'bindings'), { recursive: true })
  writeFileSync(
    join(home, 'storages', 'workdsh_experts', 'bindings', 'session-1.json'),
    JSON.stringify({
      version: 1,
      record: { id: 'b-1', sessionId: 'session-1', workspaceRef: oldDefaultWs },
    }),
  )

  return { home, oldDefaultWs, oldProjWs }
}

test('repairInstanceWorkspacePaths repairs stale Docker paths with multi-frame zstd fidelity, dry-run, and idempotency', () => {
  const work = mkdtempSync(join(tmpdir(), 'repair-ws-'))
  const inst = join(work, 'instance')
  const oldRoot = '/var/lib/kaiwu-neo/instance'
  const newRoot = '/var/lib/kaiwu-instance'
  try {
    const { home, oldDefaultWs, oldProjWs } = seedStaleMemberHome(inst, 'owner', oldRoot)
    const newDefaultWs = `${newRoot}/members/owner/home/documents/deepseek-harness/default-workspace`
    const newProjWs = `${newRoot}/members/owner/home/workdsh-projects/${'a'.repeat(64)}`

    assert.equal(memberNeedsWorkspacePathRepair(home, 'owner', `${newRoot}/members/owner/home`), true)

    // 1. Dry-run reports exact counts and modifies nothing
    const dry = repairInstanceWorkspacePaths({ instanceDir: inst, targetRoot: newRoot, dryRun: true })
    assert.equal(dry.dryRun, true)
    assert.equal(dry.membersChanged, 1)
    assert.equal(dry.workspaceFilesRewritten, 1)
    assert.equal(dry.sessionsRewritten, 2)
    assert.equal(dry.sessionDirsMoved, 2)
    assert.equal(dry.projCacheRewritten, 1)
    assert.equal(dry.expertBindingsRewritten, 1)
    assert.equal(dry.defaultWorkspacesEnsured, 1)
    assert.equal(dry.errors.length, 0)
    assert.ok(existsSync(join(home, 'sessions', projectKey(oldDefaultWs), 'session-1', 'session.v4.jsonl.zstd')))
    assert.equal(existsSync(join(home, 'sessions', projectKey(newDefaultWs))), false)

    // 2. Real repair rewrites every target and preserves all zstd frames + sibling files
    const run1 = repairInstanceWorkspacePaths({ instanceDir: inst, targetRoot: newRoot, dryRun: false })
    assert.equal(run1.errors.length, 0)
    assert.equal(run1.warnings.length, 0)
    assert.equal(run1.workspaceFilesRewritten, 1)
    assert.equal(run1.sessionsRewritten, 2)
    assert.equal(run1.sessionDirsMoved, 2)
    assert.equal(run1.projCacheRewritten, 1)
    assert.equal(run1.expertBindingsRewritten, 1)

    // Physical default-workspace ensured
    assert.ok(existsSync(join(home, 'documents', 'deepseek-harness', 'default-workspace')))

    // workspace.json updated
    const ws = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'))
    assert.equal(ws.tables.workspaces.ws_owner_default.path, newDefaultWs)

    // Old empty session project dirs cleaned up; new dirs populated
    assert.equal(existsSync(join(home, 'sessions', projectKey(oldDefaultWs))), false)
    assert.equal(existsSync(join(home, 'sessions', projectKey(oldProjWs))), false)

    const movedZstd = join(home, 'sessions', projectKey(newDefaultWs), 'session-1', 'session.v4.jsonl.zstd')
    assert.ok(existsSync(movedZstd))
    assert.equal(readFileSync(join(home, 'sessions', projectKey(newDefaultWs), 'session-1', 'note.txt'), 'utf8'), 'keep sibling')

    // Multi-frame zstd content preserved completely
    const decoded = decompressZstdAllFrames(readFileSync(movedZstd))
    assert.equal(decoded.frameCount, 4)
    const lines = decoded.text.trim().split('\n').map(l => JSON.parse(l))
    assert.equal(lines[0].cwd, newDefaultWs)
    assert.equal(lines[2].data.content[0].text, '测试多帧保留')

    // Project workspace session also preserved suffix hash
    const movedProjZstd = join(home, 'sessions', projectKey(newProjWs), 'session-proj', 'session.v4.jsonl.zstd')
    assert.ok(existsSync(movedProjZstd))
    const projHeader = JSON.parse(decompressZstdAllFrames(readFileSync(movedProjZstd)).text.split('\n')[0])
    assert.equal(projHeader.cwd, newProjWs)

    // projcache updated (both identity.cwd and workingDirectory row)
    const pc = JSON.parse(readFileSync(join(home, 'storages', 'session_projcache', 'sessions', 'session-1.json'), 'utf8'))
    assert.equal(pc.record.identity.cwd, newDefaultWs)
    assert.equal(pc.record.rows.workingDirectory.val, newDefaultWs)
    assert.equal(pc.record.rows.title.val, '历史会话标题')

    // expert binding updated
    const eb = JSON.parse(readFileSync(join(home, 'storages', 'workdsh_experts', 'bindings', 'session-1.json'), 'utf8'))
    assert.equal(eb.record.workspaceRef, newDefaultWs)

    // Fast-path detector now clean
    assert.equal(memberNeedsWorkspacePathRepair(home, 'owner', `${newRoot}/members/owner/home`), false)

    // 3. Idempotent second run changes nothing
    const run2 = repairInstanceWorkspacePaths({ instanceDir: inst, targetRoot: newRoot, dryRun: false })
    assert.equal(run2.membersChanged, 0)
    assert.equal(run2.workspaceFilesRewritten, 0)
    assert.equal(run2.sessionsRewritten, 0)
    assert.equal(run2.sessionDirsMoved, 0)
    assert.equal(run2.projCacheRewritten, 0)
    assert.equal(run2.expertBindingsRewritten, 0)
    assert.equal(run2.defaultWorkspacesEnsured, 0)

    // 4. Standalone CLI works cleanly with --json
    const cliOut = execFileSync(
      process.execPath,
      [resolve('scripts/repair-instance-paths.mjs'), '--instance', inst, '--target-root', newRoot, '--json'],
      { encoding: 'utf8' },
    )
    const cliParsed = JSON.parse(cliOut)
    assert.equal(cliParsed.membersChanged, 0)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('migrateM6ToM7 automatically normalizes stale workspace paths to --runtime-root', () => {
  const work = mkdtempSync(join(tmpdir(), 'm6-m7-path-fix-'))
  const src = join(work, 'm6')
  const dst = join(work, 'm7')
  const oldRoot = '/var/lib/kaiwu-neo/instance'
  const runtimeRoot = '/var/lib/kaiwu-instance'
  try {
    mkdirSync(join(src, 'profile'), { recursive: true })
    writeFileSync(join(src, 'instance.json'), JSON.stringify({ id: 'org-1', members: [{ id: 'owner', role: 'owner' }] }))
    seedStaleMemberHome(src, 'owner', oldRoot)

    const report = migrateM6ToM7({ source: src, target: dst, runtimeRoot, dryRun: false })
    assert.equal(report.workspacePathsRepaired.workspaceFilesRewritten, 1)
    assert.equal(report.workspacePathsRepaired.sessionsRewritten, 2)
    assert.equal(report.workspacePathsRepaired.projCacheRewritten, 1)
    assert.equal(report.workspacePathsRepaired.expertBindingsRewritten, 1)

    const dstWs = JSON.parse(readFileSync(join(dst, 'members', 'owner', 'home', 'storages', 'workspace.json'), 'utf8'))
    assert.equal(
      dstWs.tables.workspaces.ws_owner_default.path,
      `${runtimeRoot}/members/owner/home/documents/deepseek-harness/default-workspace`,
    )
    // Source remains strictly untouched
    const srcWs = JSON.parse(readFileSync(join(src, 'members', 'owner', 'home', 'storages', 'workspace.json'), 'utf8'))
    assert.equal(
      srcWs.tables.workspaces.ws_owner_default.path,
      `${oldRoot}/members/owner/home/documents/deepseek-harness/default-workspace`,
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('prepareMemberInstance auto-heals stale member paths before member host boot', () => {
  const work = mkdtempSync(join(tmpdir(), 'web-self-heal-'))
  const inst = join(work, 'instance')
  try {
    const layout = instanceLayout(inst)
    mkdirSync(inst, { recursive: true })
    writeRoster(layout, {
      id: 'org-test',
      createdAt: new Date().toISOString(),
      members: [{ id: 'owner', role: 'owner', state: 'active' }],
    })
    seedStaleMemberHome(inst, 'owner', '/var/lib/kaiwu-neo/instance')

    const prepared = prepareMemberInstance(layout, 'owner')
    const expectedWs = join(prepared.home, 'documents', 'deepseek-harness', 'default-workspace')
    const ws = JSON.parse(readFileSync(join(prepared.home, 'storages', 'workspace.json'), 'utf8'))
    assert.equal(ws.tables.workspaces.ws_owner_default.path, expectedWs)
    assert.ok(existsSync(join(prepared.home, 'sessions', projectKey(expectedWs), 'session-1', 'session.v4.jsonl.zstd')))
    assert.equal(memberNeedsWorkspacePathRepair(prepared.home, 'owner', prepared.home), false)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
