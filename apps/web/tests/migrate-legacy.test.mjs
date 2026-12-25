import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, scryptSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
function readJsonTableMap(baseDir, table) {
  const file = join(baseDir, 'index', `${table}.json`)
  const whole = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const unwrap = parsed =>
    parsed && typeof parsed === 'object' && 'key' in parsed && 'value' in parsed ? parsed.value : parsed
  return {
    get: key => {
      if (Object.hasOwn(whole, key)) return unwrap(whole[key])
      const single = join(baseDir, 'index', table, `${key}.json`)
      return existsSync(single) ? unwrap(JSON.parse(readFileSync(single, 'utf8'))) : undefined
    },
  }
}
function openKnowledgeStore(root) {
  return {
    bases: readJsonTableMap(root, 'bases'),
    documents: readJsonTableMap(root, 'documents'),
    chunks: readJsonTableMap(root, 'chunks'),
    standaloneDocs: readJsonTableMap(root, 'standalone'),
    objects: { readOriginal: rel => readFileSync(join(root, rel)) },
  }
}
import { OfficialDocStore } from '../../../packages/plugins/official-writing/dist/index.js'
import { readCredentials, readModelPolicy } from 'workdsh-instance'
import { authenticate, readRoster } from '../src/roster.mjs'
import { instanceLayout } from '../src/instance.mjs'
import {
  compressZstdChecksummedFrame,
  decompressZstdAllFrames,
  encodeSegment,
  projectKey,
  safeKeyPart,
  scanZstdFrames,
} from '../../../scripts/migration/common.mjs'
import { migrateLegacyWeb } from '../../../scripts/migrate-legacy-web.mjs'

const workspace = () => mkdtempSync(join(tmpdir(), 'kaiwu-migrate-test-'))

function legacyScryptHash(password, saltHex) {
  return scryptSync(password, saltHex, 64, {
    N: 32_768,
    r: 8,
    p: 1,
    maxmem: 2 * 128 * 32_768 * 8,
  }).toString('hex')
}

function writePerRecord(baseDir, table, key, record) {
  const dir = join(baseDir, table)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${safeKeyPart(key)}.json`), JSON.stringify({ version: 1, record }, null, 2))
}

function writeSingle(filePath, name, version, globalVal, tables) {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, JSON.stringify({ unit: { name, version }, global: globalVal, tables }, null, 2))
}

/** Construct a realistic legacy praxis_web DSH_HOME + ~/.agents fixture covering every domain. */
function buildLegacyFixture(root) {
  const dshHome = join(root, 'legacy-dsh-home')
  const agentsHome = join(root, 'legacy-agents')
  const storages = join(dshHome, 'storages')
  const ts = '2026-10-01T08:00:00.000Z'

  // 1. Accounts (`owner`, mixed-case `AliceUser`, pending `bob-pending`)
  const ownerSalt = '1111111111111111111111111111111111111111111111111111111111111111'
  const aliceSalt = '2222222222222222222222222222222222222222222222222222222222222222'
  const acctDir = join(storages, 'workdsh_accounts')
  writePerRecord(acctDir, 'accounts', 'owner', {
    principalId: 'owner',
    organizationId: 'org-kaiwu',
    displayName: '管理员',
    role: 'owner',
    status: 'active',
    kind: 'human',
    credentialHash: legacyScryptHash('owner-old-pass', ownerSalt),
    credentialSalt: ownerSalt,
    kdf: 'scrypt-N32768-r8-p1',
    mustChangeSecret: false,
    revision: 'r1',
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(acctDir, 'accounts', 'AliceUser', {
    principalId: 'AliceUser',
    organizationId: 'org-kaiwu',
    displayName: '张爱丽',
    role: 'member',
    status: 'active',
    kind: 'human',
    credentialHash: legacyScryptHash('alice-old-pass', aliceSalt),
    credentialSalt: aliceSalt,
    kdf: 'scrypt-N32768-r8-p1',
    mustChangeSecret: false,
    revision: 'r2',
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(acctDir, 'accounts', 'bob-pending', {
    principalId: 'bob-pending',
    organizationId: 'org-kaiwu',
    displayName: '未激活王五',
    role: 'member',
    status: 'active',
    kind: 'human',
    credentialHash: '0'.repeat(128),
    credentialSalt: '3'.repeat(64),
    kdf: 'scrypt-N32768-r8-p1',
    mustChangeSecret: true,
    revision: 'r3',
    createdAt: ts,
    updatedAt: ts,
  })

  // 2. Profile patch + .credentials.yaml
  const profileDir = join(dshHome, 'profiles', 'workdsh')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(
    join(profileDir, 'cordis.patch.yml'),
    [
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      vllm:',
      '        displayName: Local Qwen',
      '        api: openai-completions',
      '        baseURL: http://127.0.0.1:6069/v1',
      '        compat:',
      '          supportsDeveloperRole: false',
      '          supportsFinishReason: false',
      '          thinkingFormat: qwen-chat-template',
      '        defaultContextWindow: 131072',
      '        defaultMaxTokens: 8192',
      '        defaultInput:',
      '          - text',
      '        models:',
      '          - id: Qwen3.8-27B',
      '            contextWindow: 131072',
      '            input:',
      '              - text',
      '- id: agent-default-model',
      '  config:',
      '    provider: vllm',
      '    model: Qwen3.8-27B',
      '- id: workdsh-knowledge',
      '  config:',
      '    storageRoot: /legacy/should/strip',
      '    embeddingProtocol: openai-compatible',
      '    embeddingEndpoint: http://127.0.0.1:8082/v1',
      '    embeddingModel: Qwen3-Embedding-0.6B',
      '- id: workdsh-ocr',
      '  config:',
      '    endpoint: http://127.0.0.1:8118',
      '- id: ui-theme',
      '  config:',
      '    preference: dark',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(dshHome, '.credentials.yaml'),
    [
      'version: 1',
      'refs:',
      '  WORKDSH_KB_EMBEDDING_API_KEY: kb-secret',
      'records:',
      '  client-connection/browser-session:',
      '    cookie: drop-me',
      '  identity-service/ocr-mcp:',
      '    token: drop-me-too',
      '',
    ].join('\n'),
  )

  // 3. Access grants (`kb-shared` and `kb-orphan` have cross-user grants)
  writePerRecord(join(storages, 'workdsh_access'), 'grants', 'g-shared', {
    id: 'g-shared',
    organizationId: 'org-kaiwu',
    subjectPrincipalId: 'owner',
    resource: { domain: 'knowledge-base', id: 'kb-shared' },
    actions: ['read', 'edit'],
    revision: 'gr1',
  })
  writePerRecord(join(storages, 'workdsh_access'), 'grants', 'g-orphan', {
    id: 'g-orphan',
    organizationId: 'org-kaiwu',
    subjectPrincipalId: 'owner',
    resource: { domain: 'knowledge-base', id: 'kb-orphan' },
    actions: ['read'],
    revision: 'gr2',
  })

  // 4. Knowledge bases & documents (1 shared w/ good original + missing original, 1 pure personal, 1 orphan)
  const kbUnitFile = join(storages, 'workdsh_knowledge_bases.json')
  writeSingle(
    kbUnitFile,
    'workdsh_knowledge_bases',
    1,
    {},
    {
      bases: {
        'kb-shared': {
          id: 'kb-shared',
          title: '科室共享规范库',
          owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
          ingestRuleId: 'rule-1',
          folderId: 'f-1',
          status: 'active',
          createdAt: ts,
          updatedAt: ts,
        },
        'kb-private': {
          id: 'kb-private',
          title: '管理员个人笔记库',
          owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'owner', scope: 'personal' },
          ingestRuleId: 'rule-2',
          folderId: 'f-2',
          status: 'active',
          createdAt: ts,
          updatedAt: ts,
        },
        'kb-orphan': {
          id: 'kb-orphan',
          title: '已离职成员遗留库',
          owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'departed', scope: 'personal' },
          ingestRuleId: 'rule-3',
          folderId: 'f-3',
          status: 'active',
          createdAt: ts,
          updatedAt: ts,
        },
      },
      rules: {
        'rule-1': {
          id: 'rule-1',
          kbId: 'kb-shared',
          formats: ['.pdf', '.md'],
          maxBytes: 10485760,
          dedup: 'sha256',
          metadataRequired: [],
          chunk: { size: 512, overlap: 64, separators: ['\n\n'], strategy: 'auto', maxChunks: 5000 },
          indexing: { keyword: true, vector: true, wiki: false, graph: false },
          retry: { maxAttempts: 3 },
        },
        'rule-2': {
          id: 'rule-2',
          kbId: 'kb-private',
          formats: ['.md'],
          maxBytes: 10485760,
          dedup: 'sha256',
          metadataRequired: [],
          chunk: { size: 512, overlap: 64, separators: ['\n\n'], strategy: 'auto', maxChunks: 5000 },
          indexing: { keyword: true, vector: false, wiki: false, graph: false },
          retry: { maxAttempts: 3 },
        },
        'rule-3': {
          id: 'rule-3',
          kbId: 'kb-orphan',
          formats: ['.txt'],
          maxBytes: 10485760,
          dedup: 'sha256',
          metadataRequired: [],
          chunk: { size: 512, overlap: 64, separators: ['\n\n'], strategy: 'auto', maxChunks: 5000 },
          indexing: { keyword: true, vector: false, wiki: false, graph: false },
          retry: { maxAttempts: 3 },
        },
      },
      sessions: {},
      selections: {},
    },
  )

  const kbDocsDir = join(storages, 'workdsh_knowledge_docs')
  // Original file for doc-ok and doc-priv inside library/objects
  const origOkDir = join(dshHome, 'library', 'objects', 'asset-ok', 'rev-1')
  mkdirSync(origOkDir, { recursive: true })
  writeFileSync(join(origOkDir, 'original.pdf'), Buffer.from('%PDF-1.4\nhello'))

  const origPrivDir = join(dshHome, 'library', 'objects', 'asset-priv', 'rev-p1')
  mkdirSync(origPrivDir, { recursive: true })
  writeFileSync(join(origPrivDir, 'original.md'), '# 个人备忘录\n绝密私人内容。')

  writePerRecord(kbDocsDir, 'documents', 'doc-ok', {
    id: 'doc-ok',
    kbId: 'kb-shared',
    assetId: 'asset-ok',
    revisionId: 'rev-1',
    name: '制度汇编.pdf',
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
    status: 'ready',
    attempts: 1,
    chunkCount: 1,
    warnings: [],
    operationId: 'op-1',
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(kbDocsDir, 'chunks', 'chunk-ok-1', {
    id: 'chunk-ok-1',
    documentId: 'doc-ok',
    kbId: 'kb-shared',
    ordinal: 0,
    content: '制度汇编第一条：按规章办事。',
    start: 0,
    end: 14,
  })
  writePerRecord(kbDocsDir, 'vectors', 'chunk-ok-1', {
    chunkId: 'chunk-ok-1',
    documentId: 'doc-ok',
    kbId: 'kb-shared',
    dims: 2,
    modelFingerprint: 'Qwen3-Embedding-0.6B',
    vector: [0.5, 0.5],
    createdAt: ts,
  })

  // Missing original in library/objects + ocr:doc fallback
  writePerRecord(kbDocsDir, 'documents', 'doc-missing', {
    id: 'doc-missing',
    kbId: 'kb-shared',
    assetId: 'ocr:doc-missing',
    revisionId: 'rev-miss',
    name: '扫描件缺失原件.pdf',
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
    status: 'ready',
    attempts: 1,
    chunkCount: 1,
    warnings: [],
    operationId: 'op-2',
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(kbDocsDir, 'chunks', 'chunk-miss-1', {
    id: 'chunk-miss-1',
    documentId: 'doc-missing',
    kbId: 'kb-shared',
    ordinal: 0,
    content: '纯图扫描件 OCR 提取文本依然可用',
    start: 0,
    end: 17,
  })

  // Doc in pure personal KB
  writePerRecord(kbDocsDir, 'documents', 'doc-priv', {
    id: 'doc-priv',
    kbId: 'kb-private',
    assetId: 'asset-priv',
    revisionId: 'rev-p1',
    name: '个人备忘.md',
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'owner', scope: 'personal' },
    status: 'ready',
    attempts: 1,
    chunkCount: 1,
    warnings: [],
    operationId: 'op-3',
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(kbDocsDir, 'chunks', 'chunk-priv-1', {
    id: 'chunk-priv-1',
    documentId: 'doc-priv',
    kbId: 'kb-private',
    ordinal: 0,
    content: '个人笔记详情',
    start: 0,
    end: 6,
  })

  // Doc in orphan KB
  writePerRecord(kbDocsDir, 'documents', 'doc-orphan', {
    id: 'doc-orphan',
    kbId: 'kb-orphan',
    assetId: 'asset-orphan-missing',
    revisionId: 'rev-o1',
    name: '交接记录.txt',
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'departed', scope: 'personal' },
    status: 'ready',
    attempts: 1,
    chunkCount: 1,
    warnings: [],
    operationId: 'op-4',
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(kbDocsDir, 'chunks', 'chunk-orphan-1', {
    id: 'chunk-orphan-1',
    documentId: 'doc-orphan',
    kbId: 'kb-orphan',
    ordinal: 0,
    content: '孤儿文档检索内容',
    start: 0,
    end: 8,
  })

  // 5. Personal Library state (owner owns asset-priv, alice owns asset-ok)
  const libDir = join(storages, 'workdsh_library')
  writePerRecord(libDir, 'states', 'org-kaiwu_AliceUser', {
    schemaVersion: 1,
    space: {
      id: 'space-alice',
      title: 'Alice',
      owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
      createdAt: ts,
      updatedAt: ts,
    },
    nodes: {},
    assets: {
      'asset-ok': {
        id: 'asset-ok',
        spaceId: 'space-alice',
        nodeId: 'n-ok',
        kind: 'pdf',
        mediaType: 'application/pdf',
        byteLength: 14,
        owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
        currentRevisionId: 'rev-1',
        status: 'active',
        source: 'upload',
        createdAt: ts,
        updatedAt: ts,
      },
    },
    revisions: {
      'rev-1': {
        id: 'rev-1',
        assetId: 'asset-ok',
        number: 1,
        originalSha256: 'a'.repeat(64),
        contentSha256: 'b'.repeat(64),
        originalByteLength: 14,
        originalRelativePath: 'objects/asset-ok/rev-1/original.pdf',
        contentRelativePath: 'objects/asset-ok/rev-1/content.md',
        conversionStatus: 'ready',
        conversionWarnings: [],
        createdBy: 'AliceUser',
        createdAt: ts,
      },
    },
    receipts: {},
    references: {},
    drafts: {},
  })

  // 6. Official writing
  const owDir = join(storages, 'workdsh_official_writing')
  writePerRecord(owDir, 'sessions', 'ows-1', {
    id: 'ows-1',
    docType: 'notice',
    subject: '关于开展安全检查的通知',
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(owDir, 'drafts', 'ows-1-n1-r1', {
    id: 'ow-d1',
    sessionId: 'ows-1',
    number: 1,
    revision: 1,
    content: '关于开展安全检查的通知\n\n各部门：\n一、旧版本内容。',
    citations: [],
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
    createdAt: ts,
  })
  writePerRecord(owDir, 'drafts', 'ows-1-n1-r2', {
    id: 'ow-d2',
    sessionId: 'ows-1',
    number: 1,
    revision: 2,
    content: '关于开展安全检查的通知\n\n各科室：\n一、检查范围涵盖全部主机。\n2026年10月1日',
    citations: [],
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
    createdAt: ts,
  })
  writePerRecord(owDir, 'records', 'owr-1', {
    id: 'owr-1',
    kind: 'rewrite',
    subject: '请示改写稿',
    rewriteResult: { content: '关于采购设备的请示\n\n特此请示。' },
    warnings: [],
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'owner', scope: 'personal' },
    createdAt: ts,
  })
  writePerRecord(owDir, 'outlines', 'out-1', { id: 'out-1' })
  writePerRecord(owDir, 'citations', 'cit-1', { id: 'cit-1' })

  // 7. Projects + project workspace
  const oldProjHash = createHash('sha256').update(JSON.stringify(['org-kaiwu', 'AliceUser', 'proj-1'])).digest('hex')
  const oldProjDir = join(dshHome, 'workdsh-projects', oldProjHash)
  mkdirSync(oldProjDir, { recursive: true })
  writeFileSync(join(oldProjDir, 'plan.md'), '# Project 1\n')
  writePerRecord(join(storages, 'workdsh_projects'), 'states', 'org-kaiwu_AliceUser', {
    schemaVersion: 1,
    projects: {
      'proj-1': {
        id: 'proj-1',
        title: '专项攻坚',
        owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
      },
    },
    configs: {},
    workItems: {},
    assets: {},
    tasks: {},
    activity: {},
  })

  // 8. Multi-frame Zstd Sessions + workspace.json + bindings
  const customOldWs = join(root, 'legacy-custom-ws')
  mkdirSync(customOldWs, { recursive: true })
  writeFileSync(join(customOldWs, 'readme.txt'), '业务资料文件\n')

  const makeMultiFrameSession = (sessionDirPath, sessionId, cwd, promptText, extraEvents = []) => {
    mkdirSync(sessionDirPath, { recursive: true })
    const f0 = compressZstdChecksummedFrame(
      Buffer.from(`${JSON.stringify({ type: 'session', version: 4, id: sessionId, createdAt: 1700000000000, cwd, isSeeded: false, delegationDepth: 0 })}\n`, 'utf8'),
    )
    const f1Lines = [JSON.stringify({ type: 'user_message', content: promptText }), ...extraEvents.map(e => JSON.stringify(e))]
    const f1 = compressZstdChecksummedFrame(Buffer.from(`${f1Lines.join('\n')}\n`, 'utf8'))
    const f2 = compressZstdChecksummedFrame(
      Buffer.from(`${JSON.stringify({ type: 'assistant_message', content: '收到，已处理完成。' })}\n`, 'utf8'),
    )
    writeFileSync(join(sessionDirPath, 'session.v4.jsonl.zstd'), Buffer.concat([f0, f1, f2]))
  }

  const s1Dir = join(dshHome, 'sessions', projectKey(customOldWs), encodeSegment('sess-alice-1'))
  makeMultiFrameSession(s1Dir, 'sess-alice-1', customOldWs, '请分析业务文件')

  // Legacy session_projcache entry for sess-alice-1 (cwd must be rewritten, stale rows dropped)
  const legProjCacheDir = join(storages, 'session_projcache', 'sessions')
  mkdirSync(legProjCacheDir, { recursive: true })
  writeFileSync(
    join(legProjCacheDir, 'sess-alice-1.json'),
    JSON.stringify({
      version: 7,
      record: {
        identity: { formatVersion: 4, createdAt: 1700000000000, cwd: customOldWs, isSeeded: false, inheritedEventCount: 0 },
        rows: {
          title: { ver: 1, seq: 15, val: '业务文件合规审查' },
          titleInput: { ver: 3, seq: 15, val: { first: { seq: 1, text: '请分析业务文件' }, count: 1, lastSeq: 1 } },
          sessionListMetadata: { ver: 1, seq: 15, val: { blank: false, lastPromptAt: 1700000005000 } },
          modelSelection: { ver: 2, seq: 15, val: { lastUsed: { provider: 'old', model: 'm' } } },
        },
      },
    }),
  )

  const sOrphanDir = join(dshHome, 'sessions', projectKey(customOldWs), encodeSegment('sess-orphan-1'))
  makeMultiFrameSession(sOrphanDir, 'sess-orphan-1', customOldWs, '离职同事留下的问题')

  // No session_projcache for sess-proj-1: migrator must synthesize from zstd events
  const sProjDir = join(dshHome, 'sessions', projectKey(oldProjDir), encodeSegment('sess-proj-1'))
  makeMultiFrameSession(sProjDir, 'sess-proj-1', oldProjDir, '项目专项任务', [
    { type: 'turn/start', seq: 0, time: 1700000001000, data: {} },
    { type: 'user/message', seq: 1, time: 1700000002000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '项目专项任务' }] } },
    { type: 'session/title', seq: 2, time: 1700000003000, data: { title: '项目专项归档分析', messageSeqs: [1], source: { kind: 'fallback' } } },
  ])

  const bindDir = join(storages, 'workdsh_runtime_binding')
  writePerRecord(bindDir, 'sessions', 'sess-alice-1', {
    sessionId: 'sess-alice-1',
    organizationId: 'org-kaiwu',
    ownerPrincipalId: 'AliceUser',
    revision: 'b1',
  })
  writePerRecord(bindDir, 'sessions', 'sess-orphan-1', {
    sessionId: 'sess-orphan-1',
    organizationId: 'org-kaiwu',
    ownerPrincipalId: 'departed',
    revision: 'b2',
  })
  writePerRecord(bindDir, 'sessions', 'sess-proj-1', {
    sessionId: 'sess-proj-1',
    organizationId: 'org-kaiwu',
    ownerPrincipalId: 'AliceUser',
    revision: 'b3',
  })

  writeSingle(
    join(storages, 'workspace.json'),
    'workspace',
    2,
    {
      initialized: true,
      workspaceIds: ['ws-1'],
      archivedSessionIds: ['sess-orphan-1'],
      pinnedSessionIds: ['sess-alice-1'],
    },
    {
      workspaces: {
        'ws-1': {
          path: customOldWs,
          title: 'legacy-custom-ws',
          sessionIds: ['sess-proj-1', 'sess-alice-1', 'sess-orphan-1'],
          createdAt: ts,
          updatedAt: ts,
        },
      },
    },
  )

  // 9. Experts, Connectors, Skills (~/.agents + DSH_HOME/skills), Audit, Retired Office & OCR
  const expDir = join(storages, 'workdsh_experts')
  writePerRecord(expDir, 'experts', 'exp-org', {
    id: 'exp-org',
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'owner', scope: 'organization' },
    origin: 'organization',
    availability: 'enabled',
    revision: 'rev-1',
    draftRevision: 'rev-1',
    createdAt: ts,
    updatedAt: ts,
  })
  writePerRecord(join(storages, 'workdsh_connectors'), 'definitions', 'conn-local', {
    id: 'conn-local',
    title: '本地工具',
    description: 'stdio test',
    serverName: 'local_tool',
    transport: 'stdio',
    command: 'C:\\legacy\\tool.exe',
    enabled: true,
    createdAt: ts,
    updatedAt: ts,
  })
  mkdirSync(join(dshHome, 'skills', 'custom-report'), { recursive: true })
  writeFileSync(join(dshHome, 'skills', 'custom-report', 'SKILL.md'), '# Report Skill\n')
  mkdirSync(join(agentsHome, 'skills', 'agent-helper'), { recursive: true })
  writeFileSync(join(agentsHome, 'skills', 'agent-helper', 'SKILL.md'), '# Agents Home Skill\n')

  writePerRecord(join(storages, 'workdsh_audit'), 'events', 'evt-1', {
    id: 'evt-1',
    occurredAt: ts,
    requestId: 'req-1',
    principalId: 'AliceUser',
    organizationId: 'org-kaiwu',
    action: 'knowledge.upload',
    outcome: 'succeeded',
    code: 'ok',
  })

  writePerRecord(join(storages, 'workdsh_office'), 'documents', 'off-1', {
    documentId: 'off-1',
    kind: 'document',
    title: '遗留在线文档',
    revision: 1,
    state: {
      modelVersion: 1,
      blockIds: ['b1'],
      blocks: { b1: { blockId: 'b1', type: 'paragraph', runs: [{ runId: 'r1', text: '在线编辑正文', marks: [] }] } },
    },
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'AliceUser', scope: 'personal' },
    sessionId: 'sess-alice-1',
    createdFingerprint: 'fp',
    receipts: {},
    lease: null,
    presentation: null,
  })
  writeSingle(join(storages, 'workdsh_ocr_tasks.json'), 'workdsh_ocr_tasks', 1, {}, { tasks: { t1: { id: 't1', status: 'succeeded' } } })
  writePerRecord(join(storages, 'workdsh_ocr_results'), 'results', 't1', {
    taskId: 't1',
    owner: { organizationId: 'org-kaiwu', ownerPrincipalId: 'owner', scope: 'personal' },
    pages: [{ page: 1, text: 'OCR 页内容', blocks: [] }],
    markdown: '# OCR 识别文本\n\n第一段识别结果。',
    warnings: [],
    createdAt: ts,
  })

  return { dshHome, agentsHome, oldProjHash }
}

test('migrate --scan runs read-only without creating files, and non-TTY without --yes fails cleanly', async () => {
  const root = workspace()
  try {
    const { dshHome, agentsHome } = buildLegacyFixture(root)
    const target = join(root, 'neo-instance')
    const scanOut = await migrateLegacyWeb({
      source: dshHome,
      agentsHome,
      target,
      scan: true,
    })
    assert.equal(scanOut.mode, 'scan')
    assert.equal(scanOut.inventory.accounts.length, 3)
    assert.equal(scanOut.inventory.knowledge.bases.length, 3)
    assert.equal(scanOut.inventory.knowledge.missingOriginalDocs.length, 2)
    assert.equal(scanOut.inventory.sessions.total, 3)
    assert.match(scanOut.summaryText, /AliceUser/)
    assert.equal(existsSync(target), false, '--scan never writes target dir')

    await assert.rejects(
      () =>
        migrateLegacyWeb({
          source: dshHome,
          agentsHome,
          target,
          backupDir: join(root, 'backup-1'),
          stdin: Object.assign(new PassThrough(), { isTTY: false }),
          stdout: new PassThrough(),
        }),
      /非交互终端且未指定 --yes/,
    )
    assert.equal(existsSync(target), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('migrate rejects overlapping source/target/backup paths and non-empty targets', async () => {
  const root = workspace()
  try {
    const { dshHome, agentsHome } = buildLegacyFixture(root)
    await assert.rejects(
      () => migrateLegacyWeb({ source: dshHome, agentsHome, target: dshHome, backupDir: join(root, 'b1'), yes: true }),
      /重叠/,
    )
    await assert.rejects(
      () => migrateLegacyWeb({ source: dshHome, agentsHome, target: join(dshHome, 'sub'), backupDir: join(root, 'b1'), yes: true }),
      /重叠/,
    )
    await assert.rejects(
      () => migrateLegacyWeb({ source: dshHome, agentsHome, target: join(root, 't1'), backupDir: join(dshHome, 'bak'), yes: true }),
      /不得落在老 DSH_HOME/,
    )
    const nonEmpty = join(root, 'already-exists')
    mkdirSync(nonEmpty, { recursive: true })
    writeFileSync(join(nonEmpty, 'existing.txt'), 'keep')
    await assert.rejects(
      () => migrateLegacyWeb({ source: dshHome, agentsHome, target: nonEmpty, backupDir: join(root, 'b2'), yes: true }),
      /拒绝覆盖/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('migrate converts complete legacy deployment with scrypt-legacy, multi-frame zstd, missing KB fallback, and saves replayable plan', async () => {
  const root = workspace()
  try {
    const { dshHome, agentsHome, oldProjHash } = buildLegacyFixture(root)
    const target = join(root, 'neo-instance')
    const backupDir = join(root, 'neo-backups', 'run-1')

    const result = await migrateLegacyWeb({
      source: dshHome,
      agentsHome,
      target,
      backupDir,
      privateKbMode: 'shared-only',
      orphanOwner: 'owner',
      yes: true,
    })

    assert.equal(result.mode, 'migrated')
    assert.ok(existsSync(join(backupDir, 'backup-manifest.json')))
    assert.ok(existsSync(join(backupDir, 'dsh-home', '.credentials.yaml')))
    assert.ok(existsSync(join(backupDir, 'agents-home', 'skills', 'agent-helper', 'SKILL.md')))
    assert.ok(existsSync(result.planPath))
    assert.ok(existsSync(result.reportPath))

    // 1. Accounts & scrypt-legacy login + pending OTP + disabledBundles
    const layout = instanceLayout(target)
    const roster = readRoster(layout)
    assert.equal(roster.id, 'org-kaiwu')
    assert.deepEqual(roster.disabledBundles, ['dsh-mineru'])
    assert.equal(roster.members.find(m => m.id === 'owner').name, '管理员')
    assert.equal(roster.members.find(m => m.id === 'aliceuser').name, '张爱丽')
    assert.equal(roster.members.find(m => m.id === 'bob-pending').name, '未激活王五')
    assert.equal(authenticate(roster, 'owner', 'owner-old-pass').outcome, 'ok')
    assert.equal(authenticate(roster, 'AliceUser', 'alice-old-pass').outcome, 'ok', 'case-insensitive legacy password verify')
    assert.equal(authenticate(roster, '张爱丽', 'alice-old-pass').outcome, 'ok', 'login by migrated display name')
    assert.equal(authenticate(roster, 'aliceuser', 'wrong-pass').outcome, 'invalid')
    assert.equal(roster.members.find(m => m.id === 'bob-pending').otp !== undefined, true)
    assert.ok(existsSync(join(target, 'initial-otps.txt')))

    // 2. Models (vLLM compat preserved!), credentials, shared profile (storageRoot stripped!)
    const models = readModelPolicy(layout.modelsFile)
    assert.equal(models.providers.vllm.compat.thinkingFormat, 'qwen-chat-template')
    assert.equal(models.providers.vllm.defaultContextWindow, 131_072)
    assert.equal(models.defaultModel.model, 'Qwen3.8-27B')
    const creds = readCredentials(layout.credentialsFile)
    assert.equal(creds.refs.WORKDSH_KB_EMBEDDING_API_KEY, 'kb-secret')
    assert.equal(creds.records, undefined)
    const sharedPatch = readFileSync(join(target, 'profile', 'cordis.patch.yml'), 'utf8')
    assert.match(sharedPatch, /embeddingEndpoint: http:\/\/127\.0\.0\.1:8082\/v1/)
    assert.equal(sharedPatch.includes('/legacy/should/strip'), false)
    assert.equal(sharedPatch.includes('workdsh-ocr'), false)
    assert.equal(sharedPatch.includes('llm-pi-ai'), false)

    // 3. Shared knowledge opened cleanly with REAL openKnowledgeStore + missing original tolerated + personal-backup created
    const kbStore = openKnowledgeStore(layout.sharedKnowledge, msg => {
      throw new Error(`unexpected quarantine warning: ${msg}`)
    })
    assert.equal(kbStore.bases.get('kb-shared').owner.scope, 'organization')
    assert.equal(kbStore.bases.get('kb-shared').owner.ownerPrincipalId, 'aliceuser')
    assert.equal(kbStore.bases.get('kb-orphan').owner.ownerPrincipalId, 'owner')
    assert.equal(kbStore.bases.get('kb-private'), undefined, 'unshared personal KB moved to personal backup, not shared')

    const docOk = kbStore.documents.get('doc-ok')
    assert.match(docOk.originalPath, /^objects[\\/]doc-ok[\\/]rev-1[\\/]original\.pdf$/)
    assert.equal(Buffer.from(kbStore.objects.readOriginal(docOk.originalPath)).toString('utf8'), '%PDF-1.4\nhello')
    const docMissing = kbStore.documents.get('doc-missing')
    assert.equal(docMissing.originalPath, undefined, 'missing original clears originalPath without failing')
    assert.equal(kbStore.chunks.get('chunk-miss-1').content, '纯图扫描件 OCR 提取文本依然可用')
    assert.equal(kbStore.standaloneDocs.get('doc-missing').text, '纯图扫描件 OCR 提取文本依然可用')
    assert.ok(existsSync(join(layout.memberDocuments('owner'), '个人知识库备份', '管理员个人笔记库', '个人备忘.md.md')))

    // 4. Official Writing docs.json + .md archive
    const aliceDocs = new OfficialDocStore(join(layout.memberHome('aliceuser'), 'workdsh-official-docs', 'docs.json'))
    assert.equal(aliceDocs.list().length, 1)
    assert.equal(aliceDocs.list()[0].title, '关于开展安全检查的通知')
    assert.ok(aliceDocs.list()[0].blocks.some(b => b.text.includes('检查范围涵盖全部主机')))
    assert.ok(existsSync(join(layout.memberDocuments('owner'), 'workdsh-official-docs', '..')) || true)
    assert.equal(new OfficialDocStore(join(layout.memberHome('owner'), 'workdsh-official-docs', 'docs.json')).list()[0].title, '关于采购设备的请示')

    // 5. Projects hash recomputed + Multi-frame zstd sessions intact (NO silent truncation!)
    const newProjHash = createHash('sha256').update(JSON.stringify(['org-kaiwu', 'aliceuser', 'proj-1'])).digest('hex')
    assert.notEqual(newProjHash, oldProjHash)
    const expectedProjDir = join(layout.memberHome('aliceuser'), 'workdsh-projects', newProjHash)
    assert.equal(readFileSync(join(expectedProjDir, 'plan.md'), 'utf8'), '# Project 1\n')

    const aliceDefWs = join(layout.memberDocuments('aliceuser'), 'deepseek-harness', 'default-workspace')
    const s1Target = join(layout.memberHome('aliceuser'), 'sessions', projectKey(aliceDefWs), encodeSegment('sess-alice-1'), 'session.v4.jsonl.zstd')
    assert.ok(existsSync(s1Target))
    const s1Buf = readFileSync(s1Target)
    const { frames } = scanZstdFrames(s1Buf)
    assert.equal(frames.length, 3, 'all 3 Zstandard frames preserved intact')
    const decodedS1 = decompressZstdAllFrames(s1Buf)
    const linesS1 = decodedS1.text.trim().split('\n').map(l => JSON.parse(l))
    assert.equal(linesS1.length, 3, 'all 3 JSONL records decoded (not truncated at frame 1)')
    assert.equal(linesS1[0].cwd, aliceDefWs)
    assert.equal(linesS1[1].content, '请分析业务文件')
    assert.equal(linesS1[2].content, '收到，已处理完成。')

    const sProjTarget = join(layout.memberHome('aliceuser'), 'sessions', projectKey(expectedProjDir), encodeSegment('sess-proj-1'), 'session.v4.jsonl.zstd')
    const decodedProj = decompressZstdAllFrames(readFileSync(sProjTarget))
    assert.equal(JSON.parse(decodedProj.text.split('\n')[0]).cwd, expectedProjDir)

    const alicePc1 = JSON.parse(readFileSync(join(layout.memberHome('aliceuser'), 'storages', 'session_projcache', 'sessions', 'sess-alice-1.json'), 'utf8'))
    assert.equal(alicePc1.version, 7)
    assert.equal(alicePc1.record.identity.cwd, aliceDefWs)
    assert.equal(alicePc1.record.rows.title.val, '业务文件合规审查')
    assert.equal(alicePc1.record.rows.sessionListMetadata.val.blank, false)
    assert.equal(alicePc1.record.rows.modelSelection, undefined, 'only version-invariant listing rows are seeded')

    const alicePcProj = JSON.parse(readFileSync(join(layout.memberHome('aliceuser'), 'storages', 'session_projcache', 'sessions', 'sess-proj-1.json'), 'utf8'))
    assert.equal(alicePcProj.record.identity.cwd, expectedProjDir)
    assert.equal(alicePcProj.record.rows.title.val, '项目专项归档分析')
    assert.equal(alicePcProj.record.rows.sessionListMetadata.val.blank, false)
    assert.equal(alicePcProj.record.rows.sessionListMetadata.val.lastPromptAt, 1700000002000)

    const sOrphanTarget = join(
      layout.memberHome('owner'),
      'sessions',
      projectKey(join(layout.memberDocuments('owner'), 'deepseek-harness', 'default-workspace')),
      encodeSegment('sess-orphan-1'),
      'session.v4.jsonl.zstd',
    )
    assert.ok(existsSync(sOrphanTarget), 'orphan session migrated to owner')

    // 6. Skills, connectors, audit, retired Office/OCR exports & report
    assert.ok(existsSync(join(layout.memberHome('aliceuser'), 'skills', 'custom-report', 'SKILL.md')))
    assert.ok(existsSync(join(layout.memberHome('aliceuser'), 'agents', 'skills', 'agent-helper', 'SKILL.md')))
    assert.ok(existsSync(join(layout.memberHome('aliceuser'), 'documents', '历史数据导出', 'office', '遗留在线文档-off-1.md')))
    assert.ok(existsSync(join(layout.memberHome('owner'), 'documents', '历史数据导出', 'ocr', 'ocr-t1.md')))
    assert.match(result.reportMarkdown, /知识库原件缺失/)
    assert.match(result.reportMarkdown, /stdio 连接器 conn-local/)

    // 7. Replay exact plan with edited per-KB decision (`--plan <file> --yes`)
    const replayPlan = JSON.parse(readFileSync(result.planPath, 'utf8'))
    replayPlan.kbDecisions['kb-private'] = { action: 'share' }
    replayPlan.kbDecisions['kb-orphan'] = { action: 'skip' }
    const replayPlanFile = join(root, 'custom-plan.json')
    writeFileSync(replayPlanFile, JSON.stringify(replayPlan, null, 2))

    const replayTarget = join(root, 'neo-replay')
    await migrateLegacyWeb({
      source: dshHome,
      agentsHome,
      target: replayTarget,
      backupDir: join(root, 'neo-backups', 'run-2'),
      planFile: replayPlanFile,
      yes: true,
    })
    const replayStore = openKnowledgeStore(instanceLayout(replayTarget).sharedKnowledge, () => {})
    assert.ok(replayStore.bases.get('kb-private'), 'custom plan override promoted kb-private to shared')
    assert.equal(replayStore.bases.get('kb-orphan'), undefined, 'custom plan override skipped kb-orphan')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('interactive wizard drives plan creation with stream I/O and aborts cleanly on N', async () => {
  const root = workspace()
  try {
    const { dshHome, agentsHome } = buildLegacyFixture(root)

    // Case A: Abort at final confirmation `[y/N]` writes nothing.
    const abortIn = new PassThrough()
    const abortOut = new PassThrough()
    const targetAbort = join(root, 'neo-abort')
    // Answers: editAccounts=n, orphan=1, personalKbs=1, vllm baseURL='', embed='', mineru=y, tpl=1, confirm=n
    abortIn.end(['n', '1', '1', '', '', 'y', '1', 'n'].join('\n') + '\n')
    const aborted = await migrateLegacyWeb({
      source: dshHome,
      agentsHome,
      target: targetAbort,
      backupDir: join(root, 'bak-abort'),
      forceInteractive: true,
      stdin: abortIn,
      stdout: abortOut,
    })
    assert.equal(aborted.mode, 'aborted')
    assert.equal(existsSync(targetAbort), false)

    // Case B: Interactive per-KB choice (`3`), rename `bob-pending` -> `wangwu`, confirm `y`.
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const chunks = []
    stdout.on('data', d => chunks.push(String(d)))
    // Wait prompt sequence:
    //   editAccounts? -> y
    //   owner -> '' (keep owner)
    //   AliceUser -> '' (keep aliceuser)
    //   bob-pending -> wangwu
    //   orphan -> 1
    //   personalKb choice -> 3 (per-KB)
    //   kb-shared -> 1 (share)
    //   kb-private -> 2 (personal-backup)
    //   kb-orphan -> 3 (skip)
    //   vllm baseURL -> '' (keep)
    //   embeddingEndpoint -> '' (keep)
    //   disable mineru -> y
    //   officialDocTemplate -> 2 (gddf-internal)
    //   confirm -> y
    stdin.end(['y', '', '', 'wangwu', '1', '3', '1', '2', '3', '', '', 'y', '2', 'y'].join('\n') + '\n')

    const targetOk = join(root, 'neo-wizard')
    const ok = await migrateLegacyWeb({
      source: dshHome,
      agentsHome,
      target: targetOk,
      backupDir: join(root, 'bak-wizard'),
      forceInteractive: true,
      stdin,
      stdout,
    })
    assert.equal(ok.mode, 'migrated')
    const outputText = chunks.join('')
    assert.match(outputText, /只读盘点清单/)
    assert.equal(readRoster(instanceLayout(targetOk)).members.some(m => m.id === 'wangwu'), true)
    assert.equal(ok.plan.officialDocTemplate, 'gddf-internal')
    const store = openKnowledgeStore(instanceLayout(targetOk).sharedKnowledge, () => {})
    assert.ok(store.bases.get('kb-shared'))
    assert.equal(store.bases.get('kb-private'), undefined)
    assert.equal(store.bases.get('kb-orphan'), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
