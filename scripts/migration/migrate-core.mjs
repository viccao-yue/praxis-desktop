/**
 * Core organization migrators:
 *   1. Account roster (`instance.json` + `scrypt-legacy$N32768-r8-p1` + fresh OTPs)
 *   2. Models (`models.yml`), credentials (`credentials.yaml`), and shared profile (`profile/`)
 *   3. Shared knowledge store (`shared/knowledge/` + missing-original fallback + personal backup downgrade)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { COMPOSITION } from '../../apps/web/src/composition.mjs'
import { MEMBER_BUNDLES, ensureSharedProfile, instanceLayout } from '../../apps/web/src/instance.mjs'
import { ROSTER_VERSION, canonicalOtp, generateOtp, hashSecret, normalizeMemberName, writeRoster } from '../../apps/web/src/roster.mjs'
import { writeCredentials, writeModelPolicy } from '../../packages/instance/src/index.mjs'
import {
  LEGACY_SCRYPT_TAG,
  copyDirectorySafe,
  inferMediaType,
  isRecord,
  loadLegacyPatchRows,
  loadYamlModule,
  readPerRecordTable,
  readSingleUnit,
  safeExtensionOf,
  safeKeyPart,
  sanitizeFilename,
  sha256Buffer,
  writeFileAtomic,
  writeSharedRecordEnvelope,
  writeSingleUnit,
} from './common.mjs'

const RETIRED_PROFILE_IDS = new Set([
  'llm-pi-ai',
  'agent-default-model',
  'credentials',
  'webserver',
  'workdsh-ocr',
  'hmr',
  'workdsh-identity',
  'workdsh-identity-local',
  'workdsh-identity-account',
  'workdsh-team',
])

const RETIRED_PATCH_PREFIX = 'workdsh-team'

export function resolveAccountLookup(plan) {
  const map = new Map()
  let ownerId = ''
  const activeMembers = []
  for (const acc of plan.accounts) {
    if (acc.action === 'skip') continue
    map.set(acc.oldPrincipalId, acc.newMemberId)
    if (acc.status === 'active') activeMembers.push(acc.newMemberId)
    if (acc.role === 'owner') ownerId = acc.newMemberId
  }
  const orphanTarget =
    plan.orphanOwner === 'skip'
      ? undefined
      : plan.orphanOwner === 'owner'
        ? ownerId
        : plan.orphanOwner
  return { map, ownerId, orphanTarget, activeMembers }
}

/** Migrate account roster into `<instance>/instance.json` + optional `initial-otps.txt`. */
export function migrateAccountsAndInstance({ inventory, plan, targetInstance, report }) {
  const layout = instanceLayout(targetInstance)
  mkdirSync(layout.root, { recursive: true })

  const byOldId = new Map(inventory.accounts.map(a => [a.principalId, a]))
  const members = []
  const initialOtps = []

  for (const entry of plan.accounts) {
    if (entry.action === 'skip') {
      report.accountMappings.push({
        oldPrincipalId: entry.oldPrincipalId,
        newMemberId: '—',
        displayName: entry.displayName,
        role: entry.role,
        status: entry.status,
        action: 'skip',
        authMode: '已跳过（不迁入新系统）',
      })
      continue
    }

    const src = byOldId.get(entry.oldPrincipalId)
    const createdAt = typeof src?.createdAt === 'string' ? src.createdAt : new Date().toISOString()
    const displayName = normalizeMemberName(entry.displayName)

    if (!src || src.mustChangeSecret || !src.credentialHash || !src.credentialSalt || src.kdf !== 'scrypt-N32768-r8-p1') {
      const otp = generateOtp()
      const ttlDays = Math.max(1, Number(entry.otpDays ?? 30))
      const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString()
      members.push({
        id: entry.newMemberId,
        ...(displayName === undefined ? {} : { name: displayName }),
        role: entry.role,
        state: entry.status === 'suspended' ? 'suspended' : 'active',
        createdAt,
        otp: {
          hash: hashSecret(canonicalOtp(otp)),
          expiresAt,
          issuedAt: new Date().toISOString(),
          issuedBy: 'migration',
        },
      })
      initialOtps.push({ id: entry.newMemberId, oldId: entry.oldPrincipalId, displayName: entry.displayName, otp, expiresAt })
      report.accountMappings.push({
        oldPrincipalId: entry.oldPrincipalId,
        newMemberId: entry.newMemberId,
        displayName: entry.displayName,
        role: entry.role,
        status: entry.status,
        action: 'migrate',
        authMode: `待激活，已重签 ${ttlDays} 天一次性口令`,
      })
    } else {
      members.push({
        id: entry.newMemberId,
        ...(displayName === undefined ? {} : { name: displayName }),
        role: entry.role,
        state: entry.status === 'suspended' ? 'suspended' : 'active',
        createdAt,
        secretHash: `scrypt-legacy$${LEGACY_SCRYPT_TAG}$${src.credentialSalt}$${src.credentialHash}`,
      })
      report.accountMappings.push({
        oldPrincipalId: entry.oldPrincipalId,
        newMemberId: entry.newMemberId,
        displayName: entry.displayName,
        role: entry.role,
        status: entry.status,
        action: 'migrate',
        authMode: '原密码直接登录（scrypt-legacy 只读兼容）',
      })
    }
  }

  const disabledBundles = plan.models?.disableDshMineru ? ['dsh-mineru'] : []
  const rosterDoc = {
    version: ROSTER_VERSION,
    id: plan.organizationId,
    createdAt: new Date().toISOString(),
    members,
    idleMinutes: 15,
    capabilities: {
      dshVersion: COMPOSITION.dshVersion,
      bundles: [...MEMBER_BUNDLES],
      recordedAt: new Date().toISOString(),
    },
    ...(disabledBundles.length > 0 ? { disabledBundles } : {}),
  }

  writeRoster(layout, rosterDoc)

  if (initialOtps.length > 0) {
    const otpLines = [
      '# kaiwu 迁移未激活账号一次性口令（管理员私下转达，首次登录后必须设新密码，之后此口令作废）',
      ...initialOtps.map(o => `${o.id}\t(原:${o.oldId} ${o.displayName})\tOTP=${o.otp}\t有效期至=${o.expiresAt}`),
      '',
    ].join('\n')
    writeFileAtomic(join(layout.root, 'initial-otps.txt'), otpLines, 0o600)
  }

  report.addMigrated('账号名册', `已迁移 ${members.length} 个账号至 instance.json（其中 ${initialOtps.length} 个未激活账号已生成一次性口令到 initial-otps.txt）`)
  report.addUnmigratable('登录态与旧令牌', '老版 workdsh_accounts/sessions 与账号级 ocr-mcp 令牌已作废，用户切换后需重新登录。')

  // Prepare member home directories upfront so every downstream domain lands inside valid layout.
  for (const member of members) {
    mkdirSync(layout.memberHome(member.id), { recursive: true })
    mkdirSync(layout.memberDocuments(member.id), { recursive: true })
    mkdirSync(join(layout.memberHome(member.id), 'agents'), { recursive: true })
  }

  return layout
}

/** Migrate `models.yml`, `credentials.yaml`, and cleaned shared `profile/cordis.patch.yml`. */
export async function migrateModelsCredentialsAndProfile({ dshHomeCopy, plan, layout, report }) {
  const yaml = await loadYamlModule()
  const { patchRows: sourcePatchRows } = await loadLegacyPatchRows(dshHomeCopy)

  // 1. Model policy (`models.yml`)
  const llmRow = sourcePatchRows.find(r => r?.id === 'llm-pi-ai')
  const defaultRow = sourcePatchRows.find(r => r?.id === 'agent-default-model')
  const rawProviders = isRecord(llmRow?.config?.providers) ? structuredClone(llmRow.config.providers) : {}
  for (const [route, nextUrl] of Object.entries(plan.models?.overrideBaseUrls ?? {})) {
    if (rawProviders[route] && nextUrl) rawProviders[route].baseURL = nextUrl
  }
  const policyInput = {
    providers: rawProviders,
    defaultModel: isRecord(defaultRow?.config) && defaultRow.config.provider && defaultRow.config.model
      ? { provider: String(defaultRow.config.provider), model: String(defaultRow.config.model) }
      : null,
  }
  const normalizedPolicy = writeModelPolicy(layout.modelsFile, policyInput)
  report.addMigrated(
    '组织模型策略',
    `已迁移 ${Object.keys(normalizedPolicy.providers).length} 条模型路线（保留 compat/input/contextWindow 等参数）至 models.yml${normalizedPolicy.defaultModel ? `，默认模型 ${normalizedPolicy.defaultModel.provider}/${normalizedPolicy.defaultModel.model}` : ''}`,
  )

  // 2. Credentials (`credentials.yaml`) — refs only, strip browser-session & ocr-mcp records
  const credFile = join(dshHomeCopy, '.credentials.yaml')
  let rawRefs = {}
  let droppedRecords = 0
  if (existsSync(credFile)) {
    try {
      const parsed = yaml.parse(readFileSync(credFile, 'utf8'))
      if (isRecord(parsed?.refs)) rawRefs = { ...parsed.refs }
      if (isRecord(parsed?.records)) droppedRecords = Object.keys(parsed.records).length
    } catch (err) {
      report.addWarning('组织凭据', `解析老 .credentials.yaml 失败：${String(err?.message ?? err)}`)
    }
  }
  writeCredentials(layout.credentialsFile, { version: 1, refs: rawRefs })
  report.addMigrated('组织凭据', `已迁移 ${Object.keys(rawRefs).length} 个密钥引用（creds refs）至 credentials.yaml`)
  if (droppedRecords > 0) {
    report.addUnmigratable('旧浏览器/OCR 凭据记录', `已剥离 ${droppedRecords} 条老版 records（如 client-connection/browser-session 与 ocr-mcp 令牌）。`)
  }

  // 3. Shared profile (`profile/cordis.patch.yml`)
  const cleanedRows = []
  for (const row of sourcePatchRows) {
    if (!isRecord(row) || typeof row.id !== 'string') continue
    if (RETIRED_PROFILE_IDS.has(row.id) || row.id.startsWith(RETIRED_PATCH_PREFIX)) continue
    if (row.id === 'workdsh-knowledge') {
      const cfg = isRecord(row.config) ? { ...row.config } : {}
      delete cfg.storageRoot // Shared storage root is injected via WORKDSH_KNOWLEDGE_STORAGE_ROOT env.
      if (plan.models?.embeddingEndpoint) cfg.embeddingEndpoint = plan.models.embeddingEndpoint
      if (plan.models?.embeddingModel) cfg.embeddingModel = plan.models.embeddingModel
      cleanedRows.push({ ...row, config: cfg })
      continue
    }
    cleanedRows.push(row)
  }

  // If plan introduced embedding overrides even when old patch had no workdsh-knowledge row:
  if (
    !cleanedRows.some(r => r.id === 'workdsh-knowledge') &&
    (plan.models?.embeddingEndpoint || plan.models?.embeddingModel)
  ) {
    cleanedRows.push({
      id: 'workdsh-knowledge',
      config: {
        ...(plan.models.embeddingEndpoint ? { embeddingEndpoint: plan.models.embeddingEndpoint } : {}),
        ...(plan.models.embeddingModel ? { embeddingModel: plan.models.embeddingModel } : {}),
      },
    })
  }

  // Materialize shared profile skeleton first so subsequent patch write is never overwritten.
  ensureSharedProfile(layout)

  const sharedProfileDir = join(layout.root, 'profile')
  mkdirSync(sharedProfileDir, { recursive: true })
  const headerComment = [
    '# Shared profile migrated from legacy praxis_web cordis.patch.yml.',
    '# Model routes and identity are owned by the front door; storageRoot uses WORKDSH_KNOWLEDGE_STORAGE_ROOT.',
  ].join('\n')
  const patchBody = cleanedRows.length > 0 ? yaml.stringify(cleanedRows) : '[]\n'
  writeFileAtomic(join(sharedProfileDir, 'cordis.patch.yml'), `${headerComment}\n${patchBody}`)
  ensureSharedProfile(layout)

  report.addMigrated(
    '共享 Profile',
    `已生成共享 profile/cordis.patch.yml（保留 ${cleanedRows.length} 个插件/偏好/MCP 配置行，剥离老门层与 OCR 项）`,
  )
}

function locateLegacyOriginalFile(dshHomeCopy, doc, libRevMap) {
  const revKey = `${doc.assetId ?? ''}/${doc.revisionId ?? ''}`
  const libRev = libRevMap.get(revKey)
  if (libRev?.originalRelativePath) {
    const candidate = join(dshHomeCopy, 'library', libRev.originalRelativePath)
    if (existsSync(candidate)) return candidate
  }
  const objDir = join(dshHomeCopy, 'library', 'objects', String(doc.assetId ?? ''), String(doc.revisionId ?? ''))
  if (existsSync(objDir)) {
    const files = readdirSync(objDir).filter(name => name.startsWith('original.') || name === basename(doc.name ?? ''))
    const preferred = files.find(name => name.startsWith('original.')) ?? files.find(name => name !== 'content.md')
    if (preferred) return join(objDir, preferred)
  }
  return undefined
}

function locateLegacyContentMd(dshHomeCopy, doc, libRevMap) {
  const revKey = `${doc.assetId ?? ''}/${doc.revisionId ?? ''}`
  const libRev = libRevMap.get(revKey)
  if (libRev?.contentRelativePath) {
    const candidate = join(dshHomeCopy, 'library', libRev.contentRelativePath)
    if (existsSync(candidate)) return candidate
  }
  const candidate = join(dshHomeCopy, 'library', 'objects', String(doc.assetId ?? ''), String(doc.revisionId ?? ''), 'content.md')
  return existsSync(candidate) ? candidate : undefined
}

/** Migrate knowledge bases to `<instance>/shared/knowledge` and downgrade `personal-backup` KBs. */
export function migrateKnowledgeBases({ dshHomeCopy, inventory, plan, layout, accountLookup, report }) {
  const kbSingle = readSingleUnit(join(dshHomeCopy, 'storages', 'workdsh_knowledge_bases.json'))
  const rawBases = kbSingle?.tables?.bases ?? {}
  const rawRules = kbSingle?.tables?.rules ?? {}
  const rawSessions = kbSingle?.tables?.sessions ?? {}
  const rawSelections = kbSingle?.tables?.selections ?? {}

  const docsEntries = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_knowledge_docs', 'documents'))
  const chunksEntries = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_knowledge_docs', 'chunks'))
  const vectorsEntries = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_knowledge_docs', 'vectors'))
  const standaloneEntries = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_knowledge_docs', 'standalone'))
  const folderEntries = readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_knowledge_docs', 'folders'))

  // Index library revisions from backup copy to locate originals.
  const libRevMap = new Map()
  for (const { record: state } of readPerRecordTable(join(dshHomeCopy, 'storages', 'workdsh_library', 'states'))) {
    if (!isRecord(state) || !isRecord(state.revisions)) continue
    for (const [revId, rev] of Object.entries(state.revisions)) {
      if (isRecord(rev)) libRevMap.set(`${rev.assetId ?? ''}/${revId}`, rev)
    }
  }

  const standaloneMap = new Map()
  for (const { key, record } of standaloneEntries) {
    standaloneMap.set(key, record)
  }

  const sharedRoot = layout.sharedKnowledge
  const indexDir = join(sharedRoot, 'index')
  mkdirSync(indexDir, { recursive: true })
  mkdirSync(join(sharedRoot, 'objects'), { recursive: true })
  mkdirSync(join(sharedRoot, 'locks'), { recursive: true })
  for (const sub of ['documents', 'folders', 'chunks', 'vectors', 'standalone']) {
    mkdirSync(join(indexDir, sub), { recursive: true })
  }

  const sharedBases = {}
  const sharedRules = {}
  const sharedSessions = {}
  const sharedSelections = {}
  const keptKbIds = new Set()
  const personalBackupKbs = new Map() // kbId -> { kb, targetMember }

  const metaByKbId = new Map(inventory.knowledge.bases.map(b => [b.id, b]))
  const mapOwner = rawOwner => {
    const oldId = String(rawOwner?.ownerPrincipalId ?? '')
    const mapped = accountLookup.map.get(oldId)
    return mapped ?? accountLookup.orphanTarget
  }

  let sharedCount = 0
  let personalBackupCount = 0
  let skippedKbCount = 0

  for (const [kbId, kb] of Object.entries(rawBases)) {
    if (!isRecord(kb)) continue
    const decision = plan.kbDecisions?.[kbId]?.action ?? 'share'
    const resolvedOwner = mapOwner(kb.owner)

    if (decision === 'skip' || !resolvedOwner) {
      skippedKbCount += 1
      report.kbMappings.push({
        id: kbId,
        title: kb.title ?? kbId,
        oldOwner: kb.owner?.ownerPrincipalId ?? '(未知)',
        oldScope: kb.owner?.scope ?? 'personal',
        docCount: metaByKbId.get(kbId)?.docCount ?? 0,
        action: '已跳过',
        note: resolvedOwner ? '计划决策 skip' : '原创建者已删且孤儿策略为 skip',
      })
      continue
    }

    if (decision === 'personal-backup') {
      personalBackupKbs.set(kbId, { kb, targetMember: resolvedOwner })
      personalBackupCount += 1
      report.kbMappings.push({
        id: kbId,
        title: kb.title ?? kbId,
        oldOwner: kb.owner?.ownerPrincipalId ?? '',
        oldScope: kb.owner?.scope ?? 'personal',
        docCount: metaByKbId.get(kbId)?.docCount ?? 0,
        action: '降级归档至个人资料库',
        note: `已转存原件与正文至 ${resolvedOwner} 的 documents/个人知识库备份/`,
      })
      continue
    }

    // Shared KB
    keptKbIds.add(kbId)
    sharedCount += 1
    const wasPrivate = kb.owner?.scope === 'personal' && (metaByKbId.get(kbId)?.crossUserGrants?.length ?? 0) === 0
    const wasOrphan = !accountLookup.map.has(String(kb.owner?.ownerPrincipalId ?? ''))
    const nextKb = {
      ...kb,
      folderId: typeof kb.folderId === 'string' && kb.folderId ? kb.folderId : kbId,
      description: typeof kb.description === 'string' ? kb.description : '',
      owner: {
        organizationId: plan.organizationId,
        ownerPrincipalId: resolvedOwner,
        scope: 'organization',
      },
    }
    sharedBases[kbId] = nextKb
    if (kb.ingestRuleId && rawRules[kb.ingestRuleId]) {
      sharedRules[kb.ingestRuleId] = rawRules[kb.ingestRuleId]
    }
    const notes = []
    if (wasOrphan) notes.push(`孤儿库归属已转为 ${resolvedOwner}`)
    if (wasPrivate) notes.push('原纯个人库已变为组织共享（全员可见可读）')
    if (notes.length === 0) notes.push('已并入组织共享知识库')
    report.kbMappings.push({
      id: kbId,
      title: kb.title ?? kbId,
      oldOwner: kb.owner?.ownerPrincipalId ?? '',
      oldScope: kb.owner?.scope ?? 'personal',
      docCount: metaByKbId.get(kbId)?.docCount ?? 0,
      action: '并入组织共享',
      note: notes.join('；'),
    })
  }

  for (const [key, rule] of Object.entries(rawRules)) {
    if (isRecord(rule) && keptKbIds.has(rule.kbId)) sharedRules[key] = rule
  }
  for (const [key, sess] of Object.entries(rawSessions)) {
    if (!isRecord(sess) || !keptKbIds.has(sess.kbId)) continue
    const principal = accountLookup.map.get(sess.principalId) ?? accountLookup.orphanTarget
    if (!principal) continue
    sharedSessions[key] = { ...sess, organizationId: plan.organizationId, principalId: principal }
  }
  for (const [key, sel] of Object.entries(rawSelections)) {
    if (!isRecord(sel)) continue
    const kbIds = (sel.kbIds ?? []).filter(id => keptKbIds.has(id))
    if (kbIds.length === 0) continue
    const principal = accountLookup.map.get(sel.principalId) ?? accountLookup.orphanTarget
    if (!principal) continue
    sharedSelections[key] = { ...sel, organizationId: plan.organizationId, principalId: principal, kbIds }
  }

  writeFileAtomic(join(indexDir, 'bases.json'), JSON.stringify(sharedBases))
  writeFileAtomic(join(indexDir, 'rules.json'), JSON.stringify(sharedRules))
  writeFileAtomic(join(indexDir, 'sessions.json'), JSON.stringify(sharedSessions))
  writeFileAtomic(join(indexDir, 'selections.json'), JSON.stringify(sharedSelections))
  writeFileAtomic(join(indexDir, 'defaults.json'), '{}')

  // Folders
  for (const { key, record: folder } of folderEntries) {
    if (!isRecord(folder) || !keptKbIds.has(folder.kbId)) continue
    const folderOwner = mapOwner(folder.owner) ?? accountLookup.ownerId
    writeSharedRecordEnvelope(join(indexDir, 'folders'), key, {
      ...folder,
      owner: { organizationId: plan.organizationId, ownerPrincipalId: folderOwner, scope: 'organization' },
    })
  }

  // Documents + original files extraction
  let missingOriginals = 0
  let extractedOriginals = 0
  const chunksByDoc = new Map()
  for (const { record: chunk } of chunksEntries) {
    if (!isRecord(chunk) || !chunk.documentId) continue
    const arr = chunksByDoc.get(chunk.documentId) ?? []
    arr.push(chunk)
    chunksByDoc.set(chunk.documentId, arr)
  }

  const migratedDocIds = new Set()
  for (const { key, record: doc } of docsEntries) {
    if (!isRecord(doc)) continue

    if (personalBackupKbs.has(doc.kbId)) {
      // Export files & markdown into owner's personal backup directory
      const { kb, targetMember } = personalBackupKbs.get(doc.kbId)
      const destDir = join(
        layout.memberDocuments(targetMember),
        '个人知识库备份',
        sanitizeFilename(kb.title ?? kb.id, kb.id),
      )
      mkdirSync(destDir, { recursive: true })
      const origFile = locateLegacyOriginalFile(dshHomeCopy, doc, libRevMap)
      if (origFile) {
        writeFileAtomic(join(destDir, sanitizeFilename(doc.name, `${doc.id}.bin`)), readFileSync(origFile))
      }
      const chunks = (chunksByDoc.get(doc.id) ?? []).sort((a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0))
      const mdPath = locateLegacyContentMd(dshHomeCopy, doc, libRevMap)
      const mdText = mdPath
        ? readFileSync(mdPath, 'utf8')
        : chunks.map(c => (c.contextHeader ? `## ${c.contextHeader}\n\n${c.content}` : c.content)).join('\n\n')
      if (mdText.trim()) {
        writeFileAtomic(join(destDir, `${sanitizeFilename(doc.name, doc.id)}.md`), mdText)
      }
      continue
    }

    if (!keptKbIds.has(doc.kbId)) continue
    migratedDocIds.add(doc.id)

    const nextDocOwner = mapOwner(doc.owner) ?? accountLookup.ownerId
    const nextDoc = {
      ...doc,
      owner: { organizationId: plan.organizationId, ownerPrincipalId: nextDocOwner, scope: 'organization' },
    }
    delete nextDoc.originalPath

    const origFile = locateLegacyOriginalFile(dshHomeCopy, doc, libRevMap)
    if (origFile) {
      const bytes = readFileSync(origFile)
      const ext = safeExtensionOf(doc.name || origFile)
      const rel = join('objects', safeKeyPart(doc.id), safeKeyPart(doc.revisionId), `original.${ext}`)
      const target = join(sharedRoot, rel)
      mkdirSync(join(sharedRoot, 'objects', safeKeyPart(doc.id), safeKeyPart(doc.revisionId)), { recursive: true })
      writeFileAtomic(target, bytes)
      nextDoc.originalPath = rel.replaceAll('\\', '/')
      nextDoc.mediaType = nextDoc.mediaType || inferMediaType(doc.name || origFile)
      nextDoc.originalSha256 = nextDoc.originalSha256 || sha256Buffer(bytes)
      nextDoc.originalByteLength = nextDoc.originalByteLength ?? bytes.byteLength
      extractedOriginals += 1
    } else {
      missingOriginals += 1
      report.addWarning(
        '知识库原件缺失',
        `文档《${doc.name}》(doc=${doc.id}, kb=${doc.kbId}) 在老 library/objects 中缺少原件（asset=${doc.assetId}），已保留索引分块与向量并置空 originalPath（不影响检索与问答）。`,
      )
    }

    writeSharedRecordEnvelope(join(indexDir, 'documents'), key, nextDoc)

    // Preserve standalone fallback text if doc uses `ocr:<docId>` or legacy standalone entry exists
    const standaloneRec = standaloneMap.get(doc.id)
    if (isRecord(standaloneRec) && typeof standaloneRec.text === 'string') {
      writeSharedRecordEnvelope(join(indexDir, 'standalone'), safeKeyPart(doc.id), standaloneRec)
    } else if (String(doc.assetId ?? '').startsWith('ocr:') || !origFile) {
      const chunks = (chunksByDoc.get(doc.id) ?? []).sort((a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0))
      const fallbackText = chunks.map(c => c.content ?? '').join('\n\n').trim()
      if (fallbackText) {
        writeSharedRecordEnvelope(join(indexDir, 'standalone'), safeKeyPart(doc.id), { text: fallbackText })
      }
    }
  }

  let chunkCount = 0
  for (const { key, record: chunk } of chunksEntries) {
    if (isRecord(chunk) && migratedDocIds.has(chunk.documentId)) {
      writeSharedRecordEnvelope(join(indexDir, 'chunks'), key, chunk)
      chunkCount += 1
    }
  }
  let vectorCount = 0
  for (const { key, record: vec } of vectorsEntries) {
    if (isRecord(vec) && migratedDocIds.has(vec.documentId)) {
      writeSharedRecordEnvelope(join(indexDir, 'vectors'), key, vec)
      vectorCount += 1
    }
  }

  report.addMigrated(
    '共享知识库',
    `共处理 ${Object.keys(rawBases).length} 个库：并入组织共享 ${sharedCount} 个（文档 ${migratedDocIds.size} 篇，抽回原件 ${extractedOriginals} 份，缺原件 ${missingOriginals} 篇，分块 ${chunkCount}，向量 ${vectorCount}）；转个人资料库备份 ${personalBackupCount} 个；跳过 ${skippedKbCount} 个`,
  )
  if (personalBackupCount > 0) {
    report.addDowngraded('个人知识库', `${personalBackupCount} 个纯个人知识库已降级导出原件与 Markdown 至创建者工作区 documents/个人知识库备份/。`)
  }
}
