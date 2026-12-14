/**
 * Per-member domain migrators:
 *   - Official Writing -> `workdsh-official-docs/docs.json` + `.md` backup
 *   - Personal Library (`workdsh_library` + filtered `library/objects`)
 *   - Collaborative Projects (`workdsh_projects` + sha256 directory recomputation)
 *   - Experts, Connectors, Skills (DSH_HOME + ~/.agents), Audit
 *   - Sessions (multi-frame zstd header rewrite + `--<encoded-cwd>--` + `workspace.json` + workspace import)
 *   - Retired plugin salvage (`workdsh_office`, `workdsh_ocr_results`)
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import {
  copyDirectorySafe,
  decompressZstdAllFrames,
  encodeSegment,
  isRecord,
  listFilesRecursive,
  loadOfficialWritingModule,
  projectKey,
  readJsonSafe,
  readPerRecordTable,
  readSingleUnit,
  rewriteZstdHeaderCwd,
  safeKeyPart,
  sanitizeFilename,
  writeDshPerRecordEntry,
  writeFileAtomic,
  writeJsonAtomic,
  writeSingleUnit,
} from './common.mjs'

function migrateOfficialWriting({ dshHomeCopy, plan, layout, accountLookup, officialWritingMod, report }) {
  const owRoot = join(dshHomeCopy, 'storages', 'workdsh_official_writing')
  if (!existsSync(owRoot)) return

  const sessions = readPerRecordTable(join(owRoot, 'sessions'))
  const drafts = readPerRecordTable(join(owRoot, 'drafts'))
  const records = readPerRecordTable(join(owRoot, 'records'))
  const outlines = readPerRecordTable(join(owRoot, 'outlines'))
  const citations = readPerRecordTable(join(owRoot, 'citations'))
  const inputs = readPerRecordTable(join(owRoot, 'inputs'))
  const tasks = readPerRecordTable(join(owRoot, 'tasks'))

  // Pick latest revision per sessionId
  const latestDraftBySession = new Map()
  for (const { record: d } of drafts) {
    if (!isRecord(d) || !d.sessionId) continue
    const prev = latestDraftBySession.get(d.sessionId)
    const newer =
      !prev ||
      Number(d.number ?? 0) > Number(prev.number ?? 0) ||
      (Number(d.number ?? 0) === Number(prev.number ?? 0) && Number(d.revision ?? 0) > Number(prev.revision ?? 0))
    if (newer) latestDraftBySession.set(d.sessionId, d)
  }

  const storesByMember = new Map()
  const storeFor = memberId => {
    let store = storesByMember.get(memberId)
    if (!store) {
      store = new officialWritingMod.OfficialDocStore(join(layout.memberHome(memberId), 'workdsh-official-docs', 'docs.json'))
      storesByMember.set(memberId, store)
    }
    return store
  }

  let convertedDrafts = 0
  let convertedRewrites = 0
  let skippedOrphans = 0

  for (const { record: sess } of sessions) {
    if (!isRecord(sess) || sess.archivedAt) continue
    const draft = latestDraftBySession.get(sess.id)
    if (!draft || typeof draft.content !== 'string' || !draft.content.trim()) continue
    const oldOwner = String(sess.owner?.ownerPrincipalId ?? draft.owner?.ownerPrincipalId ?? '')
    const targetMember = accountLookup.map.get(oldOwner) ?? accountLookup.orphanTarget
    if (!targetMember) {
      skippedOrphans += 1
      continue
    }

    const title = String(sess.subject ?? '历史公文草稿')
    const docType = ['notice', 'request', 'report', 'summary', 'letter', 'minutes'].includes(sess.docType) ? sess.docType : 'notice'
    const parsed = officialWritingMod.parseTextToDocDraft(draft.content, title)
    const doc = storeFor(targetMember).create({
      title: parsed.title || title,
      docType,
      templateId: plan.officialDocTemplate ?? 'gb9704',
      blocks: parsed.blocks,
    })

    const archiveDir = join(layout.memberDocuments(targetMember), '历史公文归档')
    mkdirSync(archiveDir, { recursive: true })
    writeFileAtomic(
      join(archiveDir, `${sanitizeFilename(title, sess.id)}-${doc.id}.md`),
      `# ${title}\n\n> 原会话：${sess.id} | 稿号 ${draft.number} v${draft.revision} | 已转换公文 ID：${doc.id}\n\n${draft.content}\n`,
    )
    convertedDrafts += 1
  }

  for (const { record: rec } of records) {
    if (!isRecord(rec) || rec.archivedAt) continue
    if (rec.kind !== 'rewrite' || typeof rec.rewriteResult?.content !== 'string' || !rec.rewriteResult.content.trim()) continue
    const oldOwner = String(rec.owner?.ownerPrincipalId ?? '')
    const targetMember = accountLookup.map.get(oldOwner) ?? accountLookup.orphanTarget
    if (!targetMember) {
      skippedOrphans += 1
      continue
    }
    const title = String(rec.subject ?? '历史公文改写')
    const parsed = officialWritingMod.parseTextToDocDraft(rec.rewriteResult.content, title)
    const doc = storeFor(targetMember).create({
      title: parsed.title || title,
      docType: 'notice',
      templateId: plan.officialDocTemplate ?? 'gb9704',
      blocks: parsed.blocks,
    })
    const archiveDir = join(layout.memberDocuments(targetMember), '历史公文归档')
    mkdirSync(archiveDir, { recursive: true })
    writeFileAtomic(
      join(archiveDir, `${sanitizeFilename(title, rec.id)}-${doc.id}.md`),
      `# ${title}\n\n> 原改写记录：${rec.id} | 已转换公文 ID：${doc.id}\n\n${rec.rewriteResult.content}\n`,
    )
    convertedRewrites += 1
  }

  if (convertedDrafts > 0 || convertedRewrites > 0) {
    report.addDowngraded(
      '公文写作',
      `已将 ${convertedDrafts} 篇最新草稿与 ${convertedRewrites} 条改写结果转为结构化 OfficialDoc 卡片（模板=${plan.officialDocTemplate ?? 'gb9704'}），并双备导出 .md 至成员 documents/历史公文归档/${skippedOrphans > 0 ? `（跳过 ${skippedOrphans} 个孤儿记录）` : ''}`,
    )
  }
  const checkCount = records.filter(e => isRecord(e.record) && e.record.kind === 'check').length
  if (outlines.length || citations.length || inputs.length || checkCount || tasks.length) {
    report.addUnmigratable(
      '公文辅助中间态',
      `老版公文提纲(${outlines.length})、多轮历史版本链、知识库引用绑定(${citations.length})、表单快照(${inputs.length})、规范检查报告(${checkCount})与生成任务(${tasks.length}) 在新版轻 RT 架构下不再保留。`,
    )
  }
}

function migrateLibrary({ dshHomeCopy, plan, layout, accountLookup, report }) {
  const statesDir = join(dshHomeCopy, 'storages', 'workdsh_library', 'states')
  const states = readPerRecordTable(statesDir)
  if (states.length === 0) return

  let migratedCount = 0
  let assetFileCount = 0

  for (const { record: state } of states) {
    if (!isRecord(state)) continue
    const oldOwner = String(state.space?.owner?.ownerPrincipalId ?? '')
    const targetMember = accountLookup.map.get(oldOwner) ?? accountLookup.orphanTarget
    if (!targetMember) continue

    const targetStateKey = `${plan.organizationId}_${targetMember}`.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 240)
    const memberHome = layout.memberHome(targetMember)
    const destStatesDir = join(memberHome, 'storages', 'workdsh_library', 'states')
    const nextState = structuredClone(state)
    if (nextState.space?.owner) {
      nextState.space.owner.organizationId = plan.organizationId
      nextState.space.owner.ownerPrincipalId = targetMember
    }
    for (const asset of Object.values(nextState.assets ?? {})) {
      if (isRecord(asset) && isRecord(asset.owner)) {
        asset.owner.organizationId = plan.organizationId
        asset.owner.ownerPrincipalId = targetMember
      }
      if (asset?.id) {
        const oldAssetDir = join(dshHomeCopy, 'library', 'objects', String(asset.id))
        if (existsSync(oldAssetDir)) {
          assetFileCount += copyDirectorySafe(oldAssetDir, join(memberHome, 'library', 'objects', String(asset.id)))
        }
      }
    }
    for (const rev of Object.values(nextState.revisions ?? {})) {
      if (isRecord(rev)) rev.createdBy = targetMember
    }
    for (const draft of Object.values(nextState.drafts ?? {})) {
      if (isRecord(draft)) draft.createdBy = targetMember
    }

    writeDshPerRecordEntry(destStatesDir, targetStateKey, 1, nextState)
    migratedCount += 1
  }

  report.addMigrated('个人资料库', `已分拣迁移 ${migratedCount} 份成员资料库状态（拷贝 ${assetFileCount} 个资料文件）`)
}

function migrateProjects({ dshHomeCopy, plan, layout, accountLookup, report }) {
  const states = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_projects', 'states'))
  const oldProjectsBase = join(dshHomeCopy, 'workdsh-projects')
  const projectWorkspaceMap = new Map() // `${oldOrg}:${oldMember}:${projectId}` or oldHash -> newPath

  if (states.length === 0) return { projectWorkspaceMap }

  let migratedStates = 0
  let copiedDirs = 0
  for (const { record: state } of states) {
    if (!isRecord(state)) continue
    const projectValues = Object.values(state.projects ?? {})
    const firstProj = projectValues.find(p => isRecord(p) && p.owner)
    const oldOrg = String(firstProj?.owner?.organizationId ?? '')
    const oldOwner = String(firstProj?.owner?.ownerPrincipalId ?? '')
    const targetMember = accountLookup.map.get(oldOwner) ?? accountLookup.orphanTarget
    if (!targetMember) continue

    const memberHome = layout.memberHome(targetMember)
    const targetStateKey = `${plan.organizationId}_${targetMember}`.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 240)
    const nextState = structuredClone(state)

    for (const proj of Object.values(nextState.projects ?? {})) {
      if (!isRecord(proj) || !proj.id) continue
      const origOrg = proj.owner?.organizationId ?? oldOrg
      const origPrincipal = proj.owner?.ownerPrincipalId ?? oldOwner
      const oldHash = createHash('sha256').update(JSON.stringify([origOrg, origPrincipal, proj.id])).digest('hex')
      const newHash = createHash('sha256').update(JSON.stringify([plan.organizationId, targetMember, proj.id])).digest('hex')
      const oldProjDir = join(oldProjectsBase, oldHash)
      const newProjDir = join(memberHome, 'workdsh-projects', newHash)
      if (existsSync(oldProjDir)) {
        copyDirectorySafe(oldProjDir, newProjDir)
        copiedDirs += 1
      }
      projectWorkspaceMap.set(oldHash, newProjDir)
      if (proj.owner) {
        proj.owner.organizationId = plan.organizationId
        proj.owner.ownerPrincipalId = targetMember
      }
    }

    writeDshPerRecordEntry(join(memberHome, 'storages', 'workdsh_projects', 'states'), targetStateKey, 1, nextState)
    migratedStates += 1
  }

  if (migratedStates > 0) {
    report.addMigrated('协同项目', `已迁移 ${migratedStates} 份项目状态并重算复制 ${copiedDirs} 个工作空间目录`)
  }
  return { projectWorkspaceMap }
}

function migrateExperts({ dshHomeCopy, plan, layout, accountLookup, report }) {
  const expertsRoot = join(dshHomeCopy, 'storages', 'workdsh_experts')
  if (!existsSync(expertsRoot)) return

  const experts = readPerRecordTable(join(expertsRoot, 'experts'))
  const drafts = readPerRecordTable(join(expertsRoot, 'drafts'))
  const revisions = readPerRecordTable(join(expertsRoot, 'revisions'))
  const bindings = readPerRecordTable(join(expertsRoot, 'bindings'))
  const preferences = readPerRecordTable(join(expertsRoot, 'preferences'))
  const operations = readPerRecordTable(join(expertsRoot, 'operations'))

  const targetByExpertId = new Map()
  let personalCount = 0
  let orgCount = 0

  for (const { key, record: exp } of experts) {
    if (!isRecord(exp)) continue
    const isOrg = exp.origin === 'organization' || exp.owner?.scope === 'organization'
    const targets = isOrg
      ? accountLookup.activeMembers
      : [accountLookup.map.get(String(exp.owner?.ownerPrincipalId ?? '')) ?? accountLookup.orphanTarget].filter(Boolean)

    if (targets.length === 0) continue
    targetByExpertId.set(exp.id, { isOrg, targets })
    if (isOrg) orgCount += 1
    else personalCount += 1

    for (const memberId of targets) {
      const nextExp = structuredClone(exp)
      if (nextExp.owner) {
        nextExp.owner.organizationId = plan.organizationId
        if (!isOrg) nextExp.owner.ownerPrincipalId = memberId
      }
      writeDshPerRecordEntry(join(layout.memberHome(memberId), 'storages', 'workdsh_experts', 'experts'), key, 1, nextExp)
    }
  }

  const copyMatching = (entries, tableName, idSelector, rewrite) => {
    for (const { key, record } of entries) {
      if (!isRecord(record)) continue
      const routing = targetByExpertId.get(idSelector(record))
      const targets = routing?.targets ?? []
      for (const memberId of targets) {
        const nextRec = rewrite ? rewrite(structuredClone(record), memberId) : record
        writeDshPerRecordEntry(join(layout.memberHome(memberId), 'storages', 'workdsh_experts', tableName), key, 1, nextRec)
      }
    }
  }

  copyMatching(drafts, 'drafts', r => r.expertId)
  copyMatching(revisions, 'revisions', r => r.expertId)
  copyMatching(bindings, 'bindings', r => r.expertRevisionRef?.expertId, (r, m) => {
    if (r.owner) {
      r.owner.organizationId = plan.organizationId
      r.owner.ownerPrincipalId = m
    }
    return r
  })
  for (const { key, record } of preferences) {
    if (!isRecord(record)) continue
    const mapped = accountLookup.map.get(record.principalId)
    if (!mapped) continue
    const nextRec = { ...record, principalId: mapped }
    writeDshPerRecordEntry(
      join(layout.memberHome(mapped), 'storages', 'workdsh_experts', 'preferences'),
      `${safeKeyPart(mapped)}_${safeKeyPart(record.expertId)}`,
      1,
      nextRec,
    )
  }
  for (const { key, record } of operations) {
    if (!isRecord(record)) continue
    const mapped = accountLookup.map.get(record.actorRef) ?? accountLookup.orphanTarget
    if (!mapped) continue
    writeDshPerRecordEntry(
      join(layout.memberHome(mapped), 'storages', 'workdsh_experts', 'operations'),
      key,
      1,
      { ...record, actorRef: mapped },
    )
  }

  if (personalCount + orgCount > 0) {
    report.addMigrated('数字员工', `个人数字员工 ${personalCount} 个按归属分拣，组织数字员工 ${orgCount} 个已分发至全体成员 home`)
  }
}

function migrateConnectors({ dshHomeCopy, layout, accountLookup, sessionMemberMap, report }) {
  const defs = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_connectors', 'definitions'))
  const globalDoc = readSingleUnit(join(dshHomeCopy, 'storages', 'workdsh_connectors', 'global.json'))
  const selections = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_connector_selections', 'selections'))

  if (defs.length === 0 && selections.length === 0) return

  for (const memberId of accountLookup.activeMembers) {
    const connDir = join(layout.memberHome(memberId), 'storages', 'workdsh_connectors')
    for (const { key, record } of defs) {
      writeDshPerRecordEntry(join(connDir, 'definitions'), key, 1, record)
    }
    if (globalDoc) writeJsonAtomic(join(connDir, 'global.json'), globalDoc)
  }
  for (const { record } of defs) {
    if (isRecord(record) && record.transport === 'stdio') {
      report.addWarning(
        '连接器本地路径',
        `stdio 连接器 ${record.id} (command=${record.command}) 已复制；迁移到新环境后需核对容器内该可执行路径是否有效。`,
      )
    }
  }

  for (const { key, record } of selections) {
    if (!isRecord(record) || !record.sessionId) continue
    const targetMember = sessionMemberMap.get(record.sessionId) ?? accountLookup.orphanTarget
    if (!targetMember) continue
    writeDshPerRecordEntry(
      join(layout.memberHome(targetMember), 'storages', 'workdsh_connector_selections', 'selections'),
      key,
      1,
      record,
    )
  }

  report.addMigrated('连接器', `已复制 ${defs.length} 个连接器定义与 ${selections.length} 条会话勾选记录`)
}

function migrateSkillsAndAudit({ dshHomeCopy, agentsHomeCopy, layout, accountLookup, report }) {
  // Custom skills from DSH_HOME/skills and ~/.agents/skills into each active member's home
  const dshSkills = join(dshHomeCopy, 'skills')
  const userAgentsDir = agentsHomeCopy ? join(agentsHomeCopy, 'skills') : undefined
  const hasDshSkills = existsSync(dshSkills)
  const hasUserSkills = Boolean(userAgentsDir && existsSync(userAgentsDir))
  let distributedMembers = 0

  if (hasDshSkills || hasUserSkills) {
    for (const memberId of accountLookup.activeMembers) {
      const memberHome = layout.memberHome(memberId)
      if (hasDshSkills) copyDirectorySafe(dshSkills, join(memberHome, 'skills'))
      if (hasUserSkills) copyDirectorySafe(userAgentsDir, join(memberHome, 'agents', 'skills'))
      distributedMembers += 1
    }
    report.addMigrated('自定义技能', `已将老 DSH_HOME/skills 与 ~/.agents/skills 分发至 ${distributedMembers} 个活跃成员 home`)
  }

  // Split audit events per mapped principalId
  const events = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_audit', 'events'))
  if (events.length > 0) {
    let migratedEvents = 0
    for (const { key, record } of events) {
      if (!isRecord(record)) continue
      const target = accountLookup.map.get(String(record.principalId ?? '')) ?? accountLookup.orphanTarget
      if (!target) continue
      writeDshPerRecordEntry(join(layout.memberHome(target), 'storages', 'workdsh_audit', 'events'), key, 1, {
        ...record,
        principalId: target,
      })
      migratedEvents += 1
    }
    report.addMigrated('审计事件', `已分拣迁移 ${migratedEvents} 条插件操作审计记录至各自成员 home`)
  }
}

function defaultMemberWorkspacePath(layout, memberId) {
  return join(layout.memberDocuments(memberId), 'deepseek-harness', 'default-workspace')
}

function extractSessionFallbackFromZstd(rawZstdBuf) {
  const { text } = decompressZstdAllFrames(rawZstdBuf)
  const lines = text.split('\n')
  let lastSeq = -1
  let title
  let hasTurnStart = false
  let lastPromptAt = null
  let firstUser = null
  let userCount = 0
  let lastUserSeq = null

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line) continue
    let evt
    try {
      evt = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(evt)) continue
    if (Number.isInteger(evt.seq) && evt.seq > lastSeq) lastSeq = evt.seq
    if (evt.type === 'turn/start') hasTurnStart = true
    if (evt.type === 'session/title' && typeof evt.data?.title === 'string' && evt.data.title.trim()) {
      title = evt.data.title.trim()
    } else if (evt.type === 'user/message' && evt.data?.source?.kind === 'user' && Array.isArray(evt.data.content)) {
      const msgText = evt.data.content
        .filter(b => isRecord(b) && b.type === 'text' && typeof b.text === 'string')
        .map(b => b.text)
        .join('\n')
        .trim()
      if (msgText) {
        if (!firstUser && Number.isInteger(evt.seq)) firstUser = { seq: evt.seq, text: msgText }
        userCount += 1
        if (Number.isInteger(evt.seq)) lastUserSeq = evt.seq
        if (typeof evt.time === 'number' && Number.isFinite(evt.time)) lastPromptAt = evt.time
      }
    }
  }

  if (!title && firstUser?.text) {
    const clean = firstUser.text.replace(/\s+/g, ' ').trim()
    title = clean.length > 36 ? `${clean.slice(0, 36)}…` : clean
  }
  return { lastSeq, title, hasTurnStart, lastPromptAt, firstUser, userCount, lastUserSeq }
}

/**
 * Build a DSH 0.2 `session_projcache` checkpoint record (`version: 7`) carrying only
 * version-invariant listing/title units (`title`, `titleInput`, `sessionListMetadata`)
 * bound to the rewritten session `header` and `targetCwd`.
 *
 * Unlisted units are intentionally omitted so `restore()` safely refolds them from
 * the `.zstd` log on first open without schema mismatch across 0.1 -> 0.2.
 */
export function buildSessionProjectionCacheRecord({ legacyProjCache, rawZstdBuf, header, targetCwd }) {
  const legacyIdentity = isRecord(legacyProjCache?.record?.identity) ? legacyProjCache.record.identity : undefined
  const legacyRows = isRecord(legacyProjCache?.record?.rows) ? legacyProjCache.record.rows : undefined
  const rows = {}

  const validRow = (key, expectedVer, predicate) => {
    const row = legacyRows?.[key]
    if (!isRecord(row) || row.ver !== expectedVer) return undefined
    if (!Number.isInteger(row.seq) || row.seq < -1) return undefined
    if (predicate && !predicate(row.val)) return undefined
    return { ver: expectedVer, seq: row.seq, val: row.val }
  }

  const cachedTitle = validRow(
    'title',
    1,
    val => val === null || (typeof val === 'string' && val.length > 0),
  )
  const cachedTitleInput = validRow(
    'titleInput',
    3,
    val => isRecord(val) && Number.isInteger(val.count) && val.count >= 0,
  )
  const cachedListMeta = validRow(
    'sessionListMetadata',
    1,
    val => isRecord(val) && typeof val.blank === 'boolean' && (val.lastPromptAt === null || typeof val.lastPromptAt === 'number'),
  )

  if (cachedTitle) rows.title = cachedTitle
  if (cachedTitleInput) rows.titleInput = cachedTitleInput
  if (cachedListMeta) rows.sessionListMetadata = cachedListMeta

  // Fallback to decoding zstd events when legacy projcache file was absent or missing listing metadata.
  if (!legacyProjCache || !rows.title || !rows.sessionListMetadata) {
    try {
      const scanned = extractSessionFallbackFromZstd(rawZstdBuf)
      const seq = scanned.lastSeq >= 0 ? scanned.lastSeq : -1
      if ((!rows.title || rows.title.val === null) && scanned.title) {
        rows.title = { ver: 1, seq: Math.max(0, seq), val: scanned.title }
      }
      if (!rows.sessionListMetadata) {
        rows.sessionListMetadata = {
          ver: 1,
          seq,
          val: { blank: !scanned.hasTurnStart, lastPromptAt: scanned.lastPromptAt },
        }
      }
      if (!rows.titleInput && scanned.firstUser && scanned.lastUserSeq !== null && scanned.userCount > 0) {
        rows.titleInput = {
          ver: 3,
          seq,
          val: { first: scanned.firstUser, count: scanned.userCount, lastSeq: scanned.lastUserSeq },
        }
      }
    } catch {
      // Leave whatever rows were recovered from legacy projcache; session remains openable via cold fold.
    }
  }

  if (Object.keys(rows).length === 0) return undefined

  const createdAt =
    Number.isInteger(header?.createdAt) && header.createdAt >= 0
      ? header.createdAt
      : Number.isInteger(legacyIdentity?.createdAt) && legacyIdentity.createdAt >= 0
        ? legacyIdentity.createdAt
        : 0

  return {
    version: 7,
    record: {
      identity: {
        formatVersion: Number.isInteger(header?.version) && header.version >= 0 ? header.version : 4,
        createdAt,
        cwd: targetCwd,
        isSeeded: Boolean(header?.isSeeded),
        inheritedEventCount:
          Number.isInteger(legacyIdentity?.inheritedEventCount) && legacyIdentity.inheritedEventCount >= 0
            ? legacyIdentity.inheritedEventCount
            : 0,
      },
      rows,
    },
  }
}

function migrateSessionsAndWorkspaces({ dshHomeCopy, plan, layout, accountLookup, projectWorkspaceMap, report }) {
  const bindings = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_runtime_binding', 'sessions'))
  const bindingBySession = new Map()
  for (const { record } of bindings) {
    if (isRecord(record) && record.sessionId) bindingBySession.set(String(record.sessionId), record)
  }

  const legacyProjCacheDir = join(dshHomeCopy, 'storages', 'session_projcache', 'sessions')
  const legacyWorkspace = readSingleUnit(join(dshHomeCopy, 'storages', 'workspace.json'))
  const archivedSet = new Set(legacyWorkspace?.global?.archivedSessionIds ?? [])
  const pinnedOrder = Array.isArray(legacyWorkspace?.global?.pinnedSessionIds) ? legacyWorkspace.global.pinnedSessionIds : []

  // Preserve original order of sessionIds from old workspaces
  const orderedOldSessionIds = []
  for (const ws of Object.values(legacyWorkspace?.tables?.workspaces ?? {})) {
    if (isRecord(ws) && Array.isArray(ws.sessionIds)) {
      for (const sid of ws.sessionIds) {
        if (!orderedOldSessionIds.includes(sid)) orderedOldSessionIds.push(sid)
      }
    }
  }

  const zstdFiles = listFilesRecursive(join(dshHomeCopy, 'sessions'), name => name === 'session.v4.jsonl.zstd')
  const sessionsByMember = new Map()
  const sessionMemberMap = new Map()
  let migratedSessions = 0
  let migratedTitles = 0
  let orphanAssigned = 0
  let orphanSkipped = 0

  for (const file of zstdFiles) {
    const rawBuf = readFileSync(file)
    // Parse header first to extract id & old cwd
    const probe = rewriteZstdHeaderCwd(rawBuf, '__probe__')
    const sessionId = String(probe.header.id ?? basename(join(file, '..')))
    const oldCwd = typeof probe.header.cwd === 'string' ? probe.header.cwd : ''
    const binding = bindingBySession.get(sessionId)
    const oldOwner = String(binding?.ownerPrincipalId ?? '')
    const mappedOwner = oldOwner ? accountLookup.map.get(oldOwner) : undefined
    const targetMember = mappedOwner ?? accountLookup.orphanTarget
    if (!targetMember) {
      orphanSkipped += 1
      continue
    }
    if (!mappedOwner) orphanAssigned += 1

    sessionMemberMap.set(sessionId, targetMember)
    const memberHome = layout.memberHome(targetMember)

    // Determine target cwd: matching migrated project workspace OR member's single default-workspace
    const projectMatch = /[/\\]workdsh-projects[/\\]([a-f0-9]{64})(?:[/\\]|$)/.exec(oldCwd)?.[1]
    const targetCwd = projectMatch && projectWorkspaceMap.has(projectMatch)
      ? projectWorkspaceMap.get(projectMatch)
      : defaultMemberWorkspacePath(layout, targetMember)

    mkdirSync(targetCwd, { recursive: true })
    const rewritten = rewriteZstdHeaderCwd(rawBuf, targetCwd)

    const sessionDestDir = join(
      memberHome,
      'sessions',
      projectKey(targetCwd),
      encodeSegment(sessionId),
    )
    mkdirSync(sessionDestDir, { recursive: true })
    writeFileAtomic(join(sessionDestDir, 'session.v4.jsonl.zstd'), rewritten.buffer)
    migratedSessions += 1

    // Preserve/rebuild session_projcache entry bound to the rewritten header & targetCwd
    const cacheKey = safeKeyPart(sessionId)
    const legacyProjCache = readJsonSafe(join(legacyProjCacheDir, `${cacheKey}.json`))
    const cacheDoc = buildSessionProjectionCacheRecord({
      legacyProjCache,
      rawZstdBuf: rewritten.buffer,
      header: rewritten.header,
      targetCwd,
    })
    if (cacheDoc) {
      writeJsonAtomic(join(memberHome, 'storages', 'session_projcache', 'sessions', `${cacheKey}.json`), cacheDoc)
      if (typeof cacheDoc.record.rows.title?.val === 'string' && cacheDoc.record.rows.title.val.length > 0) {
        migratedTitles += 1
      }
    }

    const list = sessionsByMember.get(targetMember) ?? []
    list.push(sessionId)
    sessionsByMember.set(targetMember, list)
  }

  // Rebuild workspace.json for every migrated member (ensuring default workspace exists)
  const nowIso = new Date().toISOString()
  for (const memberId of accountLookup.activeMembers) {
    const memberHome = layout.memberHome(memberId)
    const defPath = defaultMemberWorkspacePath(layout, memberId)
    mkdirSync(defPath, { recursive: true })
    const ownedSessions = sessionsByMember.get(memberId) ?? []
    const rank = new Map(orderedOldSessionIds.map((id, i) => [id, i]))
    ownedSessions.sort((a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER))
    const archivedSessionIds = ownedSessions.filter(id => archivedSet.has(id))
    const pinnedSessionIds = pinnedOrder.filter(id => ownedSessions.includes(id) && !archivedSet.has(id))
    const defaultWsId = `ws_${memberId}_default`

    writeSingleUnit(
      join(memberHome, 'storages', 'workspace.json'),
      'workspace',
      2,
      {
        initialized: true,
        defaultWorkspaceId: defaultWsId,
        workspaceIds: [defaultWsId],
        archivedSessionIds,
        pinnedSessionIds,
      },
      {
        workspaces: {
          [defaultWsId]: {
            path: defPath,
            title: 'default-workspace',
            sessionIds: ownedSessions,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        },
      },
    )
  }

  // Import legacy custom workspace files safely into target member's default-workspace
  let importedWsDirs = 0
  for (const item of plan.workspaceDirsToImport ?? []) {
    if (!item?.include || !item?.sourcePath || !existsSync(item.sourcePath)) continue
    const targetMember =
      item.targetMember === 'owner' || !item.targetMember ? accountLookup.ownerId : item.targetMember
    if (!accountLookup.activeMembers.includes(targetMember)) continue
    const subDest = join(defaultMemberWorkspacePath(layout, targetMember), 'legacy-workspaces', sanitizeFilename(item.title || basename(item.sourcePath), 'workspace'))
    const filesCopied = copyDirectorySafe(item.sourcePath, subDest)
    if (filesCopied > 0) importedWsDirs += 1
  }

  report.addMigrated(
    '聊天会话与工作区',
    `已分拣并流式重写 ${migratedSessions} 份多帧 zstd 会话（含 --encoded-cwd--、workspace.json 与 session_projcache 会话标题索引，保留 ${migratedTitles} 个已命名标题）；孤儿归并 ${orphanAssigned} 份、跳过 ${orphanSkipped} 份；合并导入 ${importedWsDirs} 个老工作区目录`,
  )
  return { sessionMemberMap }
}

function renderOfficeMarkdown(rec) {
  const title = rec.title || rec.documentId || '未命名文档'
  const state = rec.state ?? {}
  if (rec.kind === 'document' && Array.isArray(state.blockIds) && isRecord(state.blocks)) {
    const lines = [`# ${title}`, '']
    for (const bid of state.blockIds) {
      const b = state.blocks[bid]
      if (!b) continue
      const text = Array.isArray(b.runs) ? b.runs.map(r => r?.text ?? '').join('') : String(b.text ?? '')
      if (b.type === 'heading') lines.push(`${'#'.repeat(Math.min(6, Number(b.level ?? 1)))} ${text}`, '')
      else lines.push(text, '')
    }
    return lines.join('\n')
  }
  if (rec.kind === 'html' && typeof state.html === 'string') {
    return `# ${title}\n\n\`\`\`html\n${state.html}\n\`\`\`\n`
  }
  return `# ${title}\n\n> 类型：${rec.kind}（原 workdsh_office 结构化导出）\n\n\`\`\`json\n${JSON.stringify(state, null, 2)}\n\`\`\`\n`
}

function salvageRetiredPlugins({ dshHomeCopy, layout, accountLookup, report }) {
  // 1. workdsh_office
  const officeDocs = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_office', 'documents'))
  let exportedOffice = 0
  for (const { record: rec } of officeDocs) {
    if (!isRecord(rec)) continue
    const target = accountLookup.map.get(String(rec.owner?.ownerPrincipalId ?? '')) ?? accountLookup.orphanTarget
    if (!target) continue
    const outDir = join(layout.memberDocuments(target), '历史数据导出', 'office')
    mkdirSync(outDir, { recursive: true })
    const ext = rec.kind === 'html' ? 'html' : 'md'
    const body = rec.kind === 'html' && typeof rec.state?.html === 'string' ? rec.state.html : renderOfficeMarkdown(rec)
    writeFileAtomic(join(outDir, `${sanitizeFilename(rec.title || rec.documentId, 'doc')}-${rec.documentId}.${ext}`), body)
    exportedOffice += 1
  }
  if (exportedOffice > 0) {
    report.addDowngraded('workdsh-office（已下线）', `已将 ${exportedOffice} 份文档/表格/演示文稿抢救导出到成员 documents/历史数据导出/office/`)
  }

  // 2. workdsh_ocr_results
  const ocrResults = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_ocr_results', 'results'))
  let exportedOcr = 0
  for (const { record: res } of ocrResults) {
    if (!isRecord(res)) continue
    const target = accountLookup.map.get(String(res.owner?.ownerPrincipalId ?? '')) ?? accountLookup.orphanTarget
    if (!target) continue
    const outDir = join(layout.memberDocuments(target), '历史数据导出', 'ocr')
    mkdirSync(outDir, { recursive: true })
    const content = typeof res.markdown === 'string' && res.markdown.trim()
      ? res.markdown
      : Array.isArray(res.pages) ? res.pages.map(p => p?.text ?? '').join('\n\n') : ''
    if (!content.trim()) continue
    writeFileAtomic(join(outDir, `ocr-${sanitizeFilename(res.taskId, 'result')}.md`), content)
    exportedOcr += 1
  }
  const ocrTasksUnit = readSingleUnit(join(dshHomeCopy, 'storages', 'workdsh_ocr_tasks.json'))
  const ocrTaskCount = Object.keys(ocrTasksUnit?.tables?.tasks ?? {}).length
  if (exportedOcr > 0) {
    report.addDowngraded('workdsh-ocr（已下线）', `已将 ${exportedOcr} 份已完成 OCR 识别正文导出到成员 documents/历史数据导出/ocr/`)
  }
  if (ocrTaskCount > 0) {
    report.addUnmigratable('OCR 任务队列与引擎配置', `老版 ${ocrTaskCount} 条 workdsh_ocr_tasks 任务记录及 Paddle/MinerU 引擎设置已下线不迁移（新版由 dsh-mineru 替代）。`)
  }
}

export async function migrateAllMemberDomains({ dshHomeCopy, agentsHomeCopy, plan, layout, accountLookup, installationDir, report }) {
  const { projectWorkspaceMap } = migrateProjects({ dshHomeCopy, plan, layout, accountLookup, report })
  const { sessionMemberMap } = migrateSessionsAndWorkspaces({
    dshHomeCopy,
    plan,
    layout,
    accountLookup,
    projectWorkspaceMap,
    report,
  })
  const officialWritingMod = await loadOfficialWritingModule(installationDir)
  migrateOfficialWriting({ dshHomeCopy, plan, layout, accountLookup, officialWritingMod, report })
  migrateLibrary({ dshHomeCopy, plan, layout, accountLookup, report })
  migrateExperts({ dshHomeCopy, plan, layout, accountLookup, report })
  migrateConnectors({ dshHomeCopy, layout, accountLookup, sessionMemberMap, report })
  migrateSkillsAndAudit({ dshHomeCopy, agentsHomeCopy, layout, accountLookup, report })
  salvageRetiredPlugins({ dshHomeCopy, layout, accountLookup, report })
}
