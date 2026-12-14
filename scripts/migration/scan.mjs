/**
 * 100% read-only scanner for legacy `praxis_web` installations.
 * Used identically by `--scan` and Step 1 of the interactive wizard.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  decompressZstdAllFrames,
  isRecord,
  isValidMemberId,
  listFilesRecursive,
  loadLegacyPatchRows,
  loadYamlModule,
  normalizeMemberIdCandidate,
  readPerRecordTable,
  readSingleUnit,
  sanitizeOrganizationId,
} from './common.mjs'

function indexLibraryObjectDirs(dshHome) {
  const objectsDir = join(dshHome, 'library', 'objects')
  const map = new Set()
  if (!existsSync(objectsDir)) return map
  for (const assetEntry of readdirSync(objectsDir, { withFileTypes: true })) {
    if (!assetEntry.isDirectory()) continue
    const assetDir = join(objectsDir, assetEntry.name)
    for (const revEntry of readdirSync(assetDir, { withFileTypes: true })) {
      if (revEntry.isDirectory()) map.add(`${assetEntry.name}/${revEntry.name}`)
    }
  }
  return map
}

function scanLibraryAssetOrigins(dshHome) {
  const statesDir = join(dshHome, 'storages', 'workdsh_library', 'states')
  const revPaths = new Map()
  for (const entry of readPerRecordTable(statesDir)) {
    const state = entry.record
    if (!isRecord(state) || !isRecord(state.revisions)) continue
    for (const [revId, rev] of Object.entries(state.revisions)) {
      if (!isRecord(rev)) continue
      revPaths.set(`${rev.assetId ?? ''}/${revId}`, rev)
    }
  }
  return revPaths
}

export async function scanLegacyEnvironment({ sourceDshHome, sourceAgentsHome }) {
  const yaml = await loadYamlModule()

  // 1. Accounts
  const accountEntries = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_accounts', 'accounts'))
  const accounts = accountEntries.map(({ key, record }) => {
    const rec = isRecord(record) ? record : {}
    const principalId = String(rec.principalId ?? key)
    const suggestedId = normalizeMemberIdCandidate(principalId)
    return {
      key,
      principalId,
      suggestedId,
      validSuggestedId: isValidMemberId(suggestedId),
      organizationId: String(rec.organizationId ?? 'organization'),
      displayName: String(rec.displayName ?? principalId),
      role: String(rec.role ?? 'member'),
      status: String(rec.status ?? 'active'),
      mustChangeSecret: rec.mustChangeSecret === true,
      kdf: String(rec.kdf ?? ''),
      credentialSalt: String(rec.credentialSalt ?? ''),
      credentialHash: String(rec.credentialHash ?? ''),
      createdAt: rec.createdAt,
      lastLoginAt: rec.lastLoginAt,
    }
  })

  const rawOrgIds = [...new Set(accounts.map(a => a.organizationId).filter(Boolean))]
  const organizationId = sanitizeOrganizationId(rawOrgIds[0] ?? 'organization')
  const principalSet = new Set(accounts.map(a => a.principalId))

  // Detect lowercase collisions
  const collisions = []
  const byLower = new Map()
  for (const acc of accounts) {
    const prev = byLower.get(acc.suggestedId)
    if (prev) collisions.push([prev.principalId, acc.principalId, acc.suggestedId])
    else byLower.set(acc.suggestedId, acc)
  }

  // 2. Profiles, Models, Knowledge Embedding, Credentials
  const { primaryPatchFile, patchRows } = await loadLegacyPatchRows(sourceDshHome)

  const llmRow = patchRows.find(r => r?.id === 'llm-pi-ai')
  const defaultModelRow = patchRows.find(r => r?.id === 'agent-default-model')
  const knowledgeRow = patchRows.find(r => r?.id === 'workdsh-knowledge')
  const ocrRow = patchRows.find(r => r?.id === 'workdsh-ocr')
  let legacyCredentials = {}
  const credFile = join(sourceDshHome, '.credentials.yaml')
  if (existsSync(credFile)) {
    try {
      legacyCredentials = yaml.parse(readFileSync(credFile, 'utf8')) ?? {}
    } catch {
      legacyCredentials = {}
    }
  }

  // 3. Grants (cross-user share detection for personal KBs)
  const grantEntries = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_access', 'grants'))
  const grantsByResourceId = new Map()
  for (const { record } of grantEntries) {
    if (!isRecord(record) || !isRecord(record.resource)) continue
    const list = grantsByResourceId.get(record.resource.id) ?? []
    list.push(record)
    grantsByResourceId.set(record.resource.id, list)
  }

  // 4. Knowledge Bases & Docs & Missing Originals
  const kbSingle = readSingleUnit(join(sourceDshHome, 'storages', 'workdsh_knowledge_bases.json'))
  const rawBases = kbSingle?.tables?.bases ?? {}
  const rawRules = kbSingle?.tables?.rules ?? {}
  const rawKbSessions = kbSingle?.tables?.sessions ?? {}
  const rawKbSelections = kbSingle?.tables?.selections ?? {}

  const docsEntries = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_knowledge_docs', 'documents'))
  const chunksEntries = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_knowledge_docs', 'chunks'))
  const vectorsEntries = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_knowledge_docs', 'vectors'))
  const standaloneEntries = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_knowledge_docs', 'standalone'))
  const folderEntries = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_knowledge_docs', 'folders'))

  const libObjectsPresent = indexLibraryObjectDirs(sourceDshHome)
  const libRevisions = scanLibraryAssetOrigins(sourceDshHome)
  const missingOriginalDocs = []
  const docsByKb = new Map()
  for (const { record: doc } of docsEntries) {
    if (!isRecord(doc)) continue
    const list = docsByKb.get(doc.kbId) ?? []
    list.push(doc)
    docsByKb.set(doc.kbId, list)
    const revKey = `${doc.assetId ?? ''}/${doc.revisionId ?? ''}`
    const libRev = libRevisions.get(revKey)
    const origExistsInLib = libRev?.originalRelativePath && existsSync(join(sourceDshHome, 'library', libRev.originalRelativePath))
    const hasRevDir = libObjectsPresent.has(revKey)
    if (!origExistsInLib && !hasRevDir) {
      missingOriginalDocs.push({ id: doc.id, kbId: doc.kbId, name: doc.name, assetId: doc.assetId, revisionId: doc.revisionId })
    }
  }

  const knowledgeBases = Object.values(rawBases).map(kb => {
    const ownerPrincipalId = String(kb?.owner?.ownerPrincipalId ?? '')
    const scope = String(kb?.owner?.scope ?? 'personal')
    const kbDocs = docsByKb.get(kb.id) ?? []
    const kbGrants = grantsByResourceId.get(kb.id) ?? []
    const crossUserGrants = kbGrants.filter(g => g.subjectPrincipalId && g.subjectPrincipalId !== ownerPrincipalId)
    const missingOriginals = missingOriginalDocs.filter(d => d.kbId === kb.id)
    return {
      id: kb.id,
      title: String(kb.title ?? kb.id),
      status: String(kb.status ?? 'active'),
      ownerPrincipalId,
      ownerExists: principalSet.has(ownerPrincipalId),
      scope,
      crossUserGrants,
      docCount: kbDocs.length,
      missingOriginals,
    }
  })

  // 5. Official Writing
  const owRoot = join(sourceDshHome, 'storages', 'workdsh_official_writing')
  const owSessions = readPerRecordTable(join(owRoot, 'sessions'))
  const owDrafts = readPerRecordTable(join(owRoot, 'drafts'))
  const owRecords = readPerRecordTable(join(owRoot, 'records'))
  const owOutlines = readPerRecordTable(join(owRoot, 'outlines'))
  const owCitations = readPerRecordTable(join(owRoot, 'citations'))
  const owInputs = readPerRecordTable(join(owRoot, 'inputs'))
  const owTasks = readPerRecordTable(join(owRoot, 'tasks'))

  // Group latest draft per non-archived session
  const latestDraftBySession = new Map()
  for (const { record: draft } of owDrafts) {
    if (!isRecord(draft) || !draft.sessionId) continue
    const prev = latestDraftBySession.get(draft.sessionId)
    const isNewer =
      !prev ||
      Number(draft.number ?? 0) > Number(prev.number ?? 0) ||
      (Number(draft.number ?? 0) === Number(prev.number ?? 0) && Number(draft.revision ?? 0) > Number(prev.revision ?? 0))
    if (isNewer) latestDraftBySession.set(draft.sessionId, draft)
  }

  const activeOwSessions = owSessions.filter(e => isRecord(e.record) && !e.record.archivedAt)
  const activeOwDrafts = activeOwSessions.filter(e => latestDraftBySession.has(e.record.id)).length
  const activeOwRewrites = owRecords.filter(
    e => isRecord(e.record) && !e.record.archivedAt && e.record.kind === 'rewrite' && e.record.rewriteResult?.content,
  ).length

  // 6. Sessions + Runtime Bindings + Workspaces
  const bindings = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_runtime_binding', 'sessions'))
  const bindingBySession = new Map()
  for (const { record } of bindings) {
    if (isRecord(record) && record.sessionId) bindingBySession.set(String(record.sessionId), record)
  }

  const legacyWorkspaceUnit = readSingleUnit(join(sourceDshHome, 'storages', 'workspace.json'))
  const zstdFiles = listFilesRecursive(join(sourceDshHome, 'sessions'), name => name === 'session.v4.jsonl.zstd')
  const sessions = []
  const cwdCounts = new Map()
  for (const file of zstdFiles) {
    let header
    let frameCount = 1
    try {
      const buf = readFileSync(file)
      const decoded = decompressZstdAllFrames(buf)
      frameCount = decoded.frameCount
      const firstLine = decoded.text.split(/\r?\n/)[0]
      header = JSON.parse(firstLine)
    } catch {
      header = undefined
    }
    const sessionId = header?.id ?? basename(dirname(file))
    const binding = bindingBySession.get(sessionId)
    const ownerPrincipalId = binding?.ownerPrincipalId ?? ''
    const cwd = typeof header?.cwd === 'string' ? header.cwd : undefined
    if (cwd) cwdCounts.set(cwd, (cwdCounts.get(cwd) ?? 0) + 1)
    sessions.push({
      file,
      sessionId,
      cwd,
      frameCount,
      ownerPrincipalId,
      ownerExists: ownerPrincipalId ? principalSet.has(ownerPrincipalId) : false,
    })
  }

  const orphanSessions = sessions.filter(s => !s.ownerPrincipalId || !s.ownerExists)

  // Candidate workspace directories registered or referenced
  const workspaceDirs = []
  const registeredWorkspaces = legacyWorkspaceUnit?.tables?.workspaces ?? {}
  for (const [wsId, ws] of Object.entries(registeredWorkspaces)) {
    if (!isRecord(ws) || typeof ws.path !== 'string') continue
    const exists = existsSync(ws.path)
    let fileCount = 0
    if (exists) {
      try {
        fileCount = readdirSync(ws.path).length
      } catch {
        fileCount = 0
      }
    }
    workspaceDirs.push({ id: wsId, path: ws.path, title: ws.title ?? basename(ws.path), exists, entryCount: fileCount, sessionCount: Array.isArray(ws.sessionIds) ? ws.sessionIds.length : 0 })
  }

  // 7. Library / Projects / Experts / Connectors / Skills / Audit / Retired Office & OCR
  const libraryStates = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_library', 'states'))
  const projectStates = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_projects', 'states'))
  const expertRecords = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_experts', 'experts'))
  const connectorDefs = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_connectors', 'definitions'))
  const connectorSelections = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_connector_selections', 'selections'))
  const auditEvents = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_audit', 'events'))

  const dshSkills = listFilesRecursive(join(sourceDshHome, 'skills'))
  const userAgentsSkills = sourceAgentsHome ? listFilesRecursive(join(sourceAgentsHome, 'skills')) : []

  const officeDocs = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_office', 'documents'))
  const ocrTasksUnit = readSingleUnit(join(sourceDshHome, 'storages', 'workdsh_ocr_tasks.json'))
  const ocrTasks = Object.values(ocrTasksUnit?.tables?.tasks ?? {})
  const ocrResults = readPerRecordTable(join(sourceDshHome, 'storages', 'workdsh_ocr_results', 'results'))

  // Detect stdio connectors pointing outside container/portable Linux paths
  const suspiciousConnectors = connectorDefs
    .filter(({ record }) => isRecord(record) && record.transport === 'stdio')
    .map(({ record }) => ({ id: record.id, command: record.command, args: record.args ?? [] }))

  return {
    sourceDshHome,
    sourceAgentsHome,
    organizationId,
    accounts,
    collisions,
    models: {
      profilePatchFile: primaryPatchFile,
      providers: llmRow?.config?.providers ?? {},
      defaultModel: defaultModelRow?.config ?? null,
      embeddingEndpoint: knowledgeRow?.config?.embeddingEndpoint ?? '',
      embeddingModel: knowledgeRow?.config?.embeddingModel ?? '',
      embeddingProtocol: knowledgeRow?.config?.embeddingProtocol ?? '',
      rerankEndpoint: knowledgeRow?.config?.rerankEndpoint ?? '',
      hasLegacyOcrConfig: ocrRow !== undefined,
      credentialRefCount: Object.keys(legacyCredentials?.refs ?? {}).length,
      credentialRecordCount: Object.keys(legacyCredentials?.records ?? {}).length,
    },
    knowledge: {
      bases: knowledgeBases,
      rulesCount: Object.keys(rawRules).length,
      sessionsCount: Object.keys(rawKbSessions).length,
      selectionsCount: Object.keys(rawKbSelections).length,
      documentsCount: docsEntries.length,
      chunksCount: chunksEntries.length,
      vectorsCount: vectorsEntries.length,
      standaloneCount: standaloneEntries.length,
      foldersCount: folderEntries.length,
      missingOriginalDocs,
    },
    officialWriting: {
      totalSessions: owSessions.length,
      activeSessions: activeOwSessions.length,
      convertibleDrafts: activeOwDrafts,
      convertibleRewrites: activeOwRewrites,
      droppedCount: {
        outlines: owOutlines.length,
        citations: owCitations.length,
        inputs: owInputs.length,
        checkRecords: owRecords.filter(e => e.record?.kind === 'check').length,
        tasks: owTasks.length,
      },
    },
    sessions: {
      total: sessions.length,
      orphans: orphanSessions,
      cwdCounts: Object.fromEntries(cwdCounts),
      workspaceDirs,
      archivedCount: legacyWorkspaceUnit?.global?.archivedSessionIds?.length ?? 0,
      pinnedCount: legacyWorkspaceUnit?.global?.pinnedSessionIds?.length ?? 0,
    },
    domains: {
      libraryStatesCount: libraryStates.length,
      projectStatesCount: projectStates.length,
      expertsCount: expertRecords.length,
      connectorsCount: connectorDefs.length,
      connectorSelectionsCount: connectorSelections.length,
      suspiciousConnectors,
      auditEventsCount: auditEvents.length,
      dshSkillsFilesCount: dshSkills.length,
      userAgentsSkillsFilesCount: userAgentsSkills.length,
    },
    retired: {
      officeCount: officeDocs.length,
      ocrTasksCount: ocrTasks.length,
      ocrResultsCount: ocrResults.length,
    },
  }
}

export function formatScanSummary(inv) {
  const lines = [
    '================ 老版 praxis_web 只读盘点清单 ================',
    `源 DSH_HOME  : ${inv.sourceDshHome}`,
    `源 ~/.agents : ${inv.sourceAgentsHome && existsSync(inv.sourceAgentsHome) ? inv.sourceAgentsHome : '(未找到，跳过)'}`,
    `组织 ID      : ${inv.organizationId}`,
    '',
    `[1] 账号名册 (${inv.accounts.length} 个):`,
  ]
  for (const acc of inv.accounts) {
    const flags = []
    if (acc.mustChangeSecret) flags.push('未激活/待改密')
    if (acc.status !== 'active') flags.push(`状态:${acc.status}`)
    if (acc.principalId !== acc.suggestedId) flags.push(`规范化->${acc.suggestedId}`)
    if (!acc.validSuggestedId) flags.push('需重命名(含非法字符)')
    lines.push(`  - ${acc.principalId} (${acc.displayName}) [${acc.role}]${flags.length ? ' {' + flags.join(', ') + '}' : ''}`)
  }
  if (inv.collisions.length > 0) {
    lines.push(`  ⚠️ 小写化冲突：${inv.collisions.map(c => `${c[0]} vs ${c[1]} -> ${c[2]}`).join('; ')}`)
  }

  lines.push('', `[2] 模型与凭据:`)
  const providerRoutes = Object.keys(inv.models.providers)
  lines.push(`  - 提供商路线: ${providerRoutes.length ? providerRoutes.join(', ') : '(无)'}`)
  if (inv.models.defaultModel) lines.push(`  - 默认模型  : ${inv.models.defaultModel.provider}/${inv.models.defaultModel.model}`)
  lines.push(`  - Embedding : ${inv.models.embeddingEndpoint || '(未配置)'}${inv.models.embeddingModel ? ` (${inv.models.embeddingModel})` : ''}`)
  lines.push(`  - 组织凭据  : ${inv.models.credentialRefCount} 个 refs（${inv.models.credentialRecordCount} 个旧连接记录将剥离）`)
  if (inv.models.hasLegacyOcrConfig) lines.push('  - 注意：检测到旧版 workdsh-ocr 配置，新版已下线不迁移（dsh-mineru 内网默认禁用）')

  const orphanKbs = inv.knowledge.bases.filter(kb => !kb.ownerExists)
  const personalKbs = inv.knowledge.bases.filter(kb => kb.scope === 'personal')
  lines.push('', `[3] 共享知识库 (${inv.knowledge.bases.length} 个库, ${inv.knowledge.documentsCount} 篇文档, ${inv.knowledge.chunksCount} 分块, ${inv.knowledge.vectorsCount} 向量):`)
  lines.push(`  - personal scope: ${personalKbs.length} 个 | 孤儿库(原创建者已删): ${orphanKbs.length} 个 | 缺失原件文档: ${inv.knowledge.missingOriginalDocs.length} 篇`)
  for (const kb of inv.knowledge.bases) {
    const tags = [kb.scope, `${kb.docCount}篇`]
    if (kb.status !== 'active') tags.push(kb.status)
    if (!kb.ownerExists) tags.push('孤儿库!')
    if (kb.crossUserGrants.length > 0) tags.push(`跨人授权:${kb.crossUserGrants.length}`)
    if (kb.missingOriginals.length > 0) tags.push(`缺原件:${kb.missingOriginals.length}`)
    lines.push(`  - ${kb.id} 《${kb.title}》 (owner=${kb.ownerPrincipalId}, ${tags.join(', ')})`)
  }

  lines.push('', `[4] 公文写作 (会话 ${inv.officialWriting.totalSessions} / 活跃 ${inv.officialWriting.activeSessions}):`)
  lines.push(`  - 可转换最新草稿: ${inv.officialWriting.convertibleDrafts} 篇, 可转换改写记录: ${inv.officialWriting.convertibleRewrites} 条（双写 Docs + .md）`)
  lines.push(
    `  - 不迁移明细    : 提纲 ${inv.officialWriting.droppedCount.outlines} / 引用绑定 ${inv.officialWriting.droppedCount.citations} / 输入快照 ${inv.officialWriting.droppedCount.inputs} / 检查记录 ${inv.officialWriting.droppedCount.checkRecords}`,
  )

  lines.push('', `[5] 聊天会话与工作区 (${inv.sessions.total} 个会话, 孤儿/无绑定 ${inv.sessions.orphans.length} 个):`)
  for (const [cwd, count] of Object.entries(inv.sessions.cwdCounts)) {
    lines.push(`  - 原 cwd: ${cwd} (${count} 个会话)`)
  }

  lines.push('', `[6] 个人域与已下线插件:`)
  lines.push(
    `  - 资料库状态: ${inv.domains.libraryStatesCount} | 项目状态: ${inv.domains.projectStatesCount} | 数字员工: ${inv.domains.expertsCount} | 连接器: ${inv.domains.connectorsCount} | 技能文件: ${inv.domains.dshSkillsFilesCount + inv.domains.userAgentsSkillsFilesCount} | 审计事件: ${inv.domains.auditEventsCount}`,
  )
  if (inv.domains.suspiciousConnectors.length > 0) {
    lines.push(`  - ⚠️ stdio 本地命令连接器 (${inv.domains.suspiciousConnectors.length}): ${inv.domains.suspiciousConnectors.map(c => `${c.id}(${c.command})`).join(', ')}`)
  }
  lines.push(`  - 已下线插件存量: workdsh_office=${inv.retired.officeCount} 篇, workdsh_ocr_results=${inv.retired.ocrResultsCount} 条 (将抢救导出为 .md)`)
  lines.push('==============================================================')
  return lines.join('\n')
}
