/**
 * Shared primitives for offline migration from legacy `praxis_web` (`dsh@0.1.x`)
 * to `praxis-neo` (`dsh@0.2.2-rc.5`).
 *
 * Enforces read-only treatment of the legacy root, path overlap / non-empty target
 * refusal, DSH multi-frame Zstandard session frame codec, and report construction.
 */
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const REPOSITORY_ROOT = resolve(MODULE_DIR, '../..')

const require = createRequire(join(REPOSITORY_ROOT, 'package.json'))
let cachedYaml
/** Lazy-load `yaml` from root or packages/instance so both repo and stripped Docker images work. */
export async function loadYamlModule() {
  if (cachedYaml !== undefined) return cachedYaml
  try {
    cachedYaml = await import('yaml')
    return cachedYaml
  } catch {
    const candidate = join(REPOSITORY_ROOT, 'packages/instance/node_modules/yaml/dist/index.js')
    cachedYaml = await import(pathToFileURL(candidate).href)
    return cachedYaml
  }
}

let cachedOfficialWriting
/**
 * Resolve `workdsh-plugin-official-writing` helpers (`parseTextToDocDraft`, `OfficialDocStore`).
 * Works both in workspace dev (packages/plugins/official-writing/dist) and inside a packaged
 * installation's `node_modules`.
 */
export async function loadOfficialWritingModule(installationDir) {
  if (cachedOfficialWriting !== undefined) return cachedOfficialWriting
  const candidates = [
    join(REPOSITORY_ROOT, 'packages/plugins/official-writing/dist/index.js'),
    join(REPOSITORY_ROOT, 'packages/plugins/official-writing/dist/runtime/store.js'),
  ]
  if (installationDir) {
    candidates.push(join(resolve(installationDir), 'node_modules/workdsh-plugin-official-writing/dist/index.js'))
    candidates.push(join(resolve(installationDir), 'node_modules/workdsh-plugin-official-writing/dist/runtime/store.js'))
  }
  for (const path of candidates) {
    if (existsSync(path)) {
      cachedOfficialWriting = await import(pathToFileURL(path).href)
      return cachedOfficialWriting
    }
  }
  throw new Error(
    'Unable to locate built workdsh-plugin-official-writing (run `pnpm --filter workdsh-plugin-official-writing build` or provide --installation).',
  )
}

export const MEMBER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/
export const LEGACY_SCRYPT_TAG = 'N32768-r8-p1'

export function isValidMemberId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 && MEMBER_ID_PATTERN.test(value)
}

export function sanitizeOrganizationId(raw) {
  const candidate = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-') : ''
  const cleaned = candidate.replace(/^[^a-z0-9]+|[^a-z0-9._-]+$/g, '')
  return cleaned || 'organization'
}

export function normalizeMemberIdCandidate(raw) {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function listFilesRecursive(dir, predicate) {
  const out = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, predicate))
    else if (entry.isFile() && (!predicate || predicate(entry.name, full))) out.push(full)
  }
  return out
}

export async function loadLegacyPatchRows(dshHome) {
  const yaml = await loadYamlModule()
  const profilesDir = join(dshHome, 'profiles')
  let primaryPatchFile
  let patchRows = []
  if (!existsSync(profilesDir)) return { primaryPatchFile, patchRows }
  for (const entry of readdirSync(profilesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const patchFile = join(profilesDir, entry.name, 'cordis.patch.yml')
    if (!existsSync(patchFile)) continue
    try {
      const parsed = yaml.parse(readFileSync(patchFile, 'utf8'))
      if (Array.isArray(parsed)) {
        const hasCore = parsed.some(r => r && (r.id === 'llm-pi-ai' || r.id === 'workdsh-knowledge'))
        if (!primaryPatchFile || hasCore) {
          primaryPatchFile = patchFile
          patchRows = parsed
          if (hasCore) break
        }
      }
    } catch {
      // Ignore malformed secondary profile patch files.
    }
  }
  return { primaryPatchFile, patchRows }
}

export function resolveRealOrAbsolute(path) {
  const abs = resolve(path)
  try {
    return realpathSync(abs)
  } catch {
    return abs
  }
}

/** True when `a` and `b` are the same path or one strictly contains the other. */
export function pathsOverlap(a, b) {
  const left = resolveRealOrAbsolute(a)
  const right = resolveRealOrAbsolute(b)
  const relLeft = relative(left, right)
  const relRight = relative(right, left)
  const contains = rel => rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  return contains(relLeft) || contains(relRight)
}

const INSTANCE_MARKERS = ['instance.json', 'members', 'shared', 'profile', 'models.yml', 'credentials.yaml']

/** Verify source exists and target/backup paths never collide with legacy roots or non-empty targets. */
export function assertSafePaths({ sourceDshHome, sourceAgentsHome, backupDir, targetInstance, dryRun = false }) {
  if (!sourceDshHome || !existsSync(sourceDshHome)) {
    throw new Error(`老版本 DSH_HOME 目录不存在：${sourceDshHome ?? '(未指定)'}`)
  }
  const hasDshContent = ['storages', 'profiles', 'sessions', 'library', '.credentials.yaml'].some(item =>
    existsSync(join(sourceDshHome, item)),
  )
  if (!hasDshContent) {
    throw new Error(`源目录不像有效的老版 DSH_HOME（缺少 storages/profiles/sessions 等目录）：${sourceDshHome}`)
  }
  if (dryRun) return

  if (!targetInstance) throw new Error('必须指定新的目标实例目录（--target <dir>），禁止为空。')
  if (!backupDir) throw new Error('必须指定独立备份目录（--backup-dir <dir>）。')

  if (pathsOverlap(sourceDshHome, targetInstance)) {
    throw new Error(
      `安全拒绝：目标实例目录（${targetInstance}）不得与老 DSH_HOME（${sourceDshHome}）相同或重叠。请使用独立新路径（例如 /home/kaiwu-neo/instance）。`,
    )
  }
  if (sourceAgentsHome && existsSync(sourceAgentsHome) && pathsOverlap(sourceAgentsHome, targetInstance)) {
    throw new Error(`安全拒绝：目标实例目录不得与老 ~/.agents 目录（${sourceAgentsHome}）重叠。`)
  }
  if (pathsOverlap(sourceDshHome, backupDir)) {
    throw new Error(`安全拒绝：备份目录（${backupDir}）不得落在老 DSH_HOME（${sourceDshHome}）之内或之上。`)
  }
  if (sourceAgentsHome && existsSync(sourceAgentsHome) && pathsOverlap(sourceAgentsHome, backupDir)) {
    throw new Error(`安全拒绝：备份目录不得与老 ~/.agents 目录（${sourceAgentsHome}）重叠。`)
  }
  if (pathsOverlap(targetInstance, backupDir)) {
    throw new Error(`安全拒绝：备份目录（${backupDir}）不得与目标实例目录（${targetInstance}）重叠。`)
  }

  if (existsSync(targetInstance)) {
    const entries = readdirSync(targetInstance)
    const dirty = entries.some(name => INSTANCE_MARKERS.includes(name)) || entries.length > 0
    if (dirty) {
      throw new Error(
        `安全拒绝：目标实例目录 ${targetInstance} 已存在内容（含 ${entries.slice(0, 5).join('、')}）；拒绝覆盖，请先更换空目录或清理后再运行。`,
      )
    }
  }
}

export function readJsonSafe(filePath, fallback = undefined) {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

export function writeFileAtomic(filePath, content, mode) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, content)
  if (mode !== undefined) {
    try {
      chmodSync(tmp, mode)
    } catch {
      // Windows does not enforce POSIX file modes.
    }
  }
  renameSync(tmp, filePath)
}

export function writeJsonAtomic(filePath, value, mode) {
  writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, mode)
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath))
}

/**
 * Recursively copy `src` to `dst`, skipping symlinks cleanly so sockets/external
 * links in old homes cannot corrupt backup or escape boundaries.
 */
export function copyDirectorySafe(src, dst, onWarning) {
  if (!existsSync(src)) return 0
  mkdirSync(dst, { recursive: true })
  let count = 0
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, entry.name)
    const to = join(dst, entry.name)
    let stat
    try {
      stat = lstatSync(from)
    } catch {
      continue
    }
    if (stat.isSymbolicLink()) {
      onWarning?.(`跳过符号链接（未跟随拷贝）：${from}`)
      continue
    }
    if (stat.isDirectory()) {
      count += copyDirectorySafe(from, to, onWarning)
    } else if (stat.isFile()) {
      mkdirSync(dirname(to), { recursive: true })
      cpSync(from, to, { preserveTimestamps: true })
      count += 1
    }
  }
  return count
}

/** Sanitize per-record storage key exactly matching DSH & `shared-store.ts` `safePart()`. */
export function safeKeyPart(value) {
  const str = String(value)
  const sanitized = str.replace(/[^a-zA-Z0-9_-]+/g, '-')
  if (sanitized && /[^_-]/.test(sanitized)) return sanitized
  let hash = 0x811c9dc5
  for (let index = 0; index < str.length; index += 1) {
    hash ^= str.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `k-${hash.toString(16).padStart(8, '0')}`
}

/** Read legacy `single` layout unit `{ unit, global, tables }`. */
export function readSingleUnit(filePath) {
  const raw = readJsonSafe(filePath)
  if (!isRecord(raw) || !isRecord(raw.tables)) return undefined
  return {
    unit: isRecord(raw.unit) ? raw.unit : { name: '', version: 1 },
    global: raw.global ?? {},
    tables: raw.tables,
  }
}

/** Write Neo `single` layout unit `{ unit, global, tables }`. */
export function writeSingleUnit(filePath, name, version, globalVal, tablesObj) {
  writeJsonAtomic(filePath, {
    unit: { name, version },
    global: globalVal ?? {},
    tables: tablesObj,
  })
}

/** Read legacy `per-record` table dir (`<table>/<key>.json` holding `{ version, record }` or `{ key, value }`). */
export function readPerRecordTable(dirPath) {
  const entries = []
  if (!existsSync(dirPath)) return entries
  for (const name of readdirSync(dirPath)) {
    if (!name.endsWith('.json') || name.endsWith('.invalid.json')) continue
    const file = join(dirPath, name)
    const parsed = readJsonSafe(file)
    if (!isRecord(parsed)) continue
    if ('record' in parsed) {
      entries.push({ file, key: name.slice(0, -5), version: parsed.version ?? 1, record: parsed.record })
    } else if ('key' in parsed && 'value' in parsed) {
      entries.push({ file, key: String(parsed.key), version: 1, record: parsed.value })
    }
  }
  return entries
}

/** Write DSH `per-record` record file `{ version, record }`. */
export function writeDshPerRecordEntry(tableDir, key, version, record) {
  writeJsonAtomic(join(tableDir, `${safeKeyPart(key)}.json`), { version, record })
}

/** Write shared-knowledge `RecordJsonTable` file `{ key, value }`. */
export function writeSharedRecordEnvelope(tableDir, key, value) {
  mkdirSync(tableDir, { recursive: true })
  writeFileAtomic(join(tableDir, `${safeKeyPart(key)}.json`), JSON.stringify({ key, value }))
}

export const MEDIA_TYPES = Object.freeze({
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv; charset=utf-8',
})

export function inferMediaType(filename, fallback = 'application/octet-stream') {
  const lower = String(filename ?? '').toLowerCase()
  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot) : ''
  return MEDIA_TYPES[ext] ?? fallback
}

export function safeExtensionOf(filename) {
  const dot = String(filename ?? '').lastIndexOf('.')
  const raw = dot > 0 ? filename.slice(dot + 1).toLowerCase() : ''
  return /^[a-z0-9]{1,8}$/.test(raw) ? raw : 'bin'
}

export function sanitizeFilename(name, fallback = 'export') {
  const cleaned = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()
  return cleaned.slice(0, 100) || fallback
}

/* ---------------- DSH multi-frame Zstandard & session path codec ---------------- */

const ZSTD_MAGIC = 0xfd2fb528
const ZSTD_CHECKSUM_OPTIONS = { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }

/**
 * Scan concatenated Zstandard frames without stopping at the first frame boundary.
 * Mirrors `@deepseek-ai/dsh-session-persistence-jsonl/src/zstd.ts`.
 */
export function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`corrupt Zstandard session log: invalid frame magic at byte ${offset}`)
    }
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) {
      throw new Error(`corrupt Zstandard session log: reserved frame-header bit at byte ${offset - 1}`)
    }
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes

    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) {
        throw new Error(`corrupt Zstandard session log: reserved block type at byte ${offset - 3}`)
      }
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

/**
 * Decode EVERY concatenated Zstandard frame in a buffer.
 * `zlib.zstdDecompressSync` alone stops after frame 1 and silently drops the rest;
 * scanning frame ranges guarantees full multi-frame fidelity.
 */
export function decompressZstdAllFrames(buffer) {
  const { frames, tornStart } = scanZstdFrames(buffer)
  if (frames.length === 0) {
    throw new Error('empty or invalid Zstandard stream')
  }
  const decoded = frames.map(frame => zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)))
  return {
    text: Buffer.concat(decoded).toString('utf8'),
    frameCount: frames.length,
    tornStart,
    frames,
  }
}

export function compressZstdChecksummedFrame(input) {
  return zlib.zstdCompressSync(input, ZSTD_CHECKSUM_OPTIONS)
}

/**
 * Rewrite line 1 header's `cwd` while guaranteeing DSH's multi-frame contract:
 * Frame 1 holds ONLY the single JSONL header line ending in `\n`, followed by
 * all subsequent event frames intact (never silently truncating concatenated frames!).
 */
export function rewriteZstdHeaderCwd(buffer, newCwd) {
  const { frames, tornStart } = scanZstdFrames(buffer)
  if (frames.length === 0) throw new Error('empty Zstandard session file')

  const frame0Text = zlib.zstdDecompressSync(buffer.subarray(frames[0].start, frames[0].end)).toString('utf8')
  const firstNewline = frame0Text.indexOf('\n')
  if (firstNewline === -1) {
    throw new Error('invalid session header frame: missing newline')
  }
  const headerLine = frame0Text.slice(0, firstNewline)
  const remainderInFrame0 = frame0Text.slice(firstNewline + 1)
  const header = JSON.parse(headerLine)
  if (header?.type !== 'session') {
    throw new Error(`unexpected first record type: ${JSON.stringify(header?.type)}`)
  }
  const nextHeader = { ...header, cwd: newCwd }
  const nextFrame0 = compressZstdChecksummedFrame(Buffer.from(`${JSON.stringify(nextHeader)}\n`, 'utf8'))

  const chunks = [nextFrame0]
  if (remainderInFrame0.trim().length > 0) {
    // Handle edge case where legacy fixture packed events into frame 0: split into event frame 1.
    chunks.push(compressZstdChecksummedFrame(Buffer.from(remainderInFrame0, 'utf8')))
  }
  if (frames.length > 1) {
    const tailStart = frames[1].start
    const tailEnd = frames[frames.length - 1].end
    chunks.push(buffer.subarray(tailStart, tailEnd))
  }
  return {
    buffer: Buffer.concat(chunks),
    header,
    newHeader: nextHeader,
    frameCount: frames.length,
    hadTornTail: tornStart !== undefined,
  }
}

/** Exact match for `@deepseek-ai/dsh-session-persistence-jsonl/src/format.ts` `encodeSegment()`. */
export function encodeSegment(raw) {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** Exact match for `@deepseek-ai/dsh-session-persistence-jsonl/src/format.ts` `projectKey()`. */
export function projectKey(cwd) {
  if (!cwd) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

export function createReportTracker() {
  return {
    startedAt: new Date().toISOString(),
    sourceDshHome: '',
    sourceAgentsHome: '',
    backupDir: '',
    targetInstance: '',
    accountMappings: [],
    kbMappings: [],
    migrated: [],
    downgraded: [],
    unmigratable: [],
    warnings: [],
    addMigrated(domain, detail) {
      this.migrated.push({ domain, detail })
    },
    addDowngraded(domain, detail) {
      this.downgraded.push({ domain, detail })
    },
    addUnmigratable(domain, detail) {
      this.unmigratable.push({ domain, detail })
    },
    addWarning(domain, detail) {
      this.warnings.push({ domain, detail })
    },
  }
}

export function renderMigrationReport(report) {
  const lines = [
    '# kaiwu 老版 Web 数据迁移报告',
    '',
    `- 生成时间：${report.finishedAt ?? new Date().toISOString()}`,
    `- 老版 DSH_HOME（保持只读）：\`${report.sourceDshHome}\``,
    `- 老版 ~/.agents（保持只读）：\`${report.sourceAgentsHome || '(无)'}\``,
    `- 冷备份目录：\`${report.backupDir}\``,
    `- 新版实例目录：\`${report.targetInstance}\``,
    '',
    '## 一、已迁移项目',
    ...report.migrated.map(item => `- **${item.domain}**：${item.detail}`),
    '',
    '## 二、账号映射对照表',
    '| 原 principalId | 新版账号 id | 姓名/展示名 | 角色 | 状态 | 认证迁移方式 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...report.accountMappings.map(
      a => `| \`${a.oldPrincipalId}\` | \`${a.newMemberId}\` | ${a.displayName || '—'} | ${a.role} | ${a.action === 'skip' ? '已跳过' : a.status} | ${a.authMode} |`,
    ),
    '',
  ]

  if (report.kbMappings.length > 0) {
    lines.push(
      '## 三、知识库处理明细',
      '| KB ID | 标题 | 原创建者 | 原 scope | 文档数 | 处理动作 | 目标归属 / 说明 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...report.kbMappings.map(
        kb => `| \`${kb.id}\` | ${kb.title} | \`${kb.oldOwner}\` | ${kb.oldScope} | ${kb.docCount} | ${kb.action} | ${kb.note} |`,
      ),
      '',
    )
  }

  lines.push('## 四、已降级 / 抢救导出项目')
  if (report.downgraded.length === 0) lines.push('- 无')
  else lines.push(...report.downgraded.map(item => `- **${item.domain}**：${item.detail}`))
  lines.push('')

  lines.push('## 五、无法迁移 / 语义变化项目')
  if (report.unmigratable.length === 0) lines.push('- 无')
  else lines.push(...report.unmigratable.map(item => `- **${item.domain}**：${item.detail}`))
  lines.push('')

  lines.push('## 六、告警与待核对事项')
  if (report.warnings.length === 0) lines.push('- 无')
  else lines.push(...report.warnings.map(item => `- **[${item.domain}]** ${item.detail}`))
  lines.push('')

  return lines.join('\n')
}
