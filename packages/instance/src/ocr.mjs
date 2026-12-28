/**
 * Organization-level offline OCR policy (`<instance>/ocr.yml`), PaddleOCR-VL
 * client, and cross-member 3-tier priority queue runtime (B7-003).
 *
 * Managed exclusively by administrators in `/admin`. Unlike `models.yml`,
 * changes take effect immediately in the front-door priority OCR proxy without
 * restarting any running member Host. Credentials remain in `credentials.yaml`
 * and are referenced by name only (`credentialRef`).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { parse, stringify } from 'yaml'
import { writeFileAtomic } from './models.mjs'

export const OCR_POLICY_FILE = 'ocr.yml'
export const OCR_DEFAULT_CREDENTIAL_REF = 'OCR_API_KEY'
export const OCR_PROVIDERS = Object.freeze(['paddleocr-vl'])

export const OCR_PRIORITY_CHAT = 0
export const OCR_PRIORITY_MANUAL = 1
export const OCR_PRIORITY_INGEST = 2

const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z0-9_]*$/
const MAX_OCR_RESPONSE_BYTES = 128 * 1024 * 1024
const IMAGE_OCR_TEXT_THRESHOLD = 20
const IMAGE_OCR_DOMINANT_CHARS = 80

const VISUAL_BLOCK_LABELS = new Set(['image', 'figure', 'chart', 'photo', 'picture'])
const TEXT_BLOCK_LABELS = new Set([
  'text', 'doc_title', 'paragraph_title', 'title', 'table', 'formula',
  'display_formula', 'inline_formula', 'seal', 'abstract', 'content',
  'reference', 'algorithm', 'caption', 'figure_title', 'table_title',
  'chart_title', 'list', 'footnote', 'header', 'footer', 'ocr',
])

const fail = message => {
  throw new Error(`instance/ocr: ${message}`)
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export const DEFAULT_OCR_OPTIONS = Object.freeze({
  useLayoutDetection: true,
  useSealRecognition: true,
  useChartRecognition: true,
  useOcrForImageBlock: false,
  mergeTables: true,
  relevelTitles: true,
  restructurePages: true,
  prettifyMarkdown: true,
  useDocOrientationClassify: false,
  useDocUnwarping: false,
})

/** Default OCR policy: enabled by default, ready once an endpoint is configured. */
export const emptyOcrPolicy = () => ({
  enabled: true,
  provider: 'paddleocr-vl',
  endpoint: '',
  credentialRef: OCR_DEFAULT_CREDENTIAL_REF,
  maxConcurrency: 2,
  pdfBatchPages: 10,
  timeoutMs: 180_000,
  allowSelfSignedTls: false,
  options: { ...DEFAULT_OCR_OPTIONS },
})

function normalizeOptions(raw) {
  const input = isRecord(raw) ? raw : {}
  const bool = (key, fallback) => (typeof input[key] === 'boolean' ? input[key] : fallback)
  return {
    useLayoutDetection: bool('useLayoutDetection', DEFAULT_OCR_OPTIONS.useLayoutDetection),
    useSealRecognition: bool('useSealRecognition', DEFAULT_OCR_OPTIONS.useSealRecognition),
    useChartRecognition: bool('useChartRecognition', DEFAULT_OCR_OPTIONS.useChartRecognition),
    useOcrForImageBlock: bool('useOcrForImageBlock', DEFAULT_OCR_OPTIONS.useOcrForImageBlock),
    mergeTables: bool('mergeTables', DEFAULT_OCR_OPTIONS.mergeTables),
    relevelTitles: bool('relevelTitles', DEFAULT_OCR_OPTIONS.relevelTitles),
    restructurePages: bool('restructurePages', DEFAULT_OCR_OPTIONS.restructurePages),
    prettifyMarkdown: bool('prettifyMarkdown', DEFAULT_OCR_OPTIONS.prettifyMarkdown),
    useDocOrientationClassify: bool('useDocOrientationClassify', DEFAULT_OCR_OPTIONS.useDocOrientationClassify),
    useDocUnwarping: bool('useDocUnwarping', DEFAULT_OCR_OPTIONS.useDocUnwarping),
  }
}

/** Validate and normalize an OCR policy document. */
export function normalizeOcrPolicy(input) {
  if (input === undefined || input === null) return emptyOcrPolicy()
  if (!isRecord(input)) fail('OCR policy must be a mapping')

  const enabled = typeof input.enabled === 'boolean' ? input.enabled : true
  const provider = typeof input.provider === 'string' && input.provider.trim()
    ? input.provider.trim()
    : 'paddleocr-vl'
  if (!OCR_PROVIDERS.includes(provider)) {
    fail(`unsupported OCR provider ${JSON.stringify(provider)}; expected ${OCR_PROVIDERS.join(' / ')}`)
  }

  let endpoint = ''
  if (typeof input.endpoint === 'string') {
    endpoint = input.endpoint.trim().replace(/\/+$/, '')
    if (endpoint !== '' && !/^https?:\/\/[^\s]+$/i.test(endpoint)) {
      fail('endpoint 必须是有效的 http:// 或 https:// URL（或留空表示未配置）')
    }
  } else if (input.endpoint !== undefined && input.endpoint !== null) {
    fail('endpoint must be a string')
  }

  let credentialRef = OCR_DEFAULT_CREDENTIAL_REF
  if (typeof input.credentialRef === 'string' && input.credentialRef.trim() !== '') {
    credentialRef = input.credentialRef.trim()
    if (!CREDENTIAL_REF.test(credentialRef)) {
      fail(`invalid credentialRef ${JSON.stringify(credentialRef)}`)
    }
  }

  const maxConcurrency = input.maxConcurrency === undefined ? 2 : Number(input.maxConcurrency)
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 8) {
    fail('maxConcurrency 必须是 1 到 8 之间的整数')
  }

  const pdfBatchPages = input.pdfBatchPages === undefined ? 10 : Number(input.pdfBatchPages)
  if (!Number.isInteger(pdfBatchPages) || pdfBatchPages < 1 || pdfBatchPages > 100) {
    fail('pdfBatchPages 必须是 1 到 100 之间的整数')
  }

  const timeoutMs = input.timeoutMs === undefined ? 180_000 : Number(input.timeoutMs)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 5_000 || timeoutMs > 600_000) {
    fail('timeoutMs 必须是 5000 到 600000 之间的整数毫秒值')
  }

  const allowSelfSignedTls = input.allowSelfSignedTls === true

  return {
    enabled,
    provider,
    endpoint,
    credentialRef,
    maxConcurrency,
    pdfBatchPages,
    timeoutMs,
    allowSelfSignedTls,
    options: normalizeOptions(input.options),
  }
}

/** Read `<instance>/ocr.yml`, returning the default unconfigured policy when absent. */
export function readOcrPolicy(path) {
  if (!existsSync(path)) return emptyOcrPolicy()
  let parsed
  try {
    parsed = parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(`${path} is not valid YAML: ${String(error?.message ?? error)}`)
  }
  return normalizeOcrPolicy(parsed)
}

/** Write `<instance>/ocr.yml` atomically. */
export function writeOcrPolicy(path, policy) {
  const normalized = normalizeOcrPolicy(policy)
  writeFileAtomic(path, stringify(normalized))
  return normalized
}

export function ocrPolicyFingerprint(policy, override) {
  const merged = normalizeOptions({ ...(policy?.options ?? {}), ...(override ?? {}) })
  const key = [
    policy?.provider ?? 'paddleocr-vl',
    String(policy?.endpoint ?? '').trim().replace(/\/+$/, ''),
    merged.useLayoutDetection ? '1' : '0',
    merged.useSealRecognition ? '1' : '0',
    merged.useChartRecognition ? '1' : '0',
    merged.useOcrForImageBlock ? '1' : '0',
    merged.mergeTables ? '1' : '0',
    merged.relevelTitles ? '1' : '0',
    merged.restructurePages ? '1' : '0',
    merged.useDocOrientationClassify ? '1' : '0',
    merged.useDocUnwarping ? '1' : '0',
  ].join('|')
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

function stripMarkdownImageLinks(markdown) {
  return String(markdown ?? '')
    .replace(/<div[^>]*>\s*<img\b[^>]*>\s*<\/div>/gi, '')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function countMeaningfulChars(markdown) {
  return stripMarkdownImageLinks(markdown)
    .replace(/[#>*`|~_\-\[\]()]/g, '')
    .replace(/\s+/g, '')
    .length
}

function bboxArea(bbox) {
  if (!Array.isArray(bbox) || bbox.length < 4) return 0
  return Math.max(0, (bbox[2] ?? 0) - (bbox[0] ?? 0)) * Math.max(0, (bbox[3] ?? 0) - (bbox[1] ?? 0))
}

function classifyVisual(pages, markdown) {
  const extractedChars = countMeaningfulChars(markdown)
  const hasText = extractedChars >= IMAGE_OCR_TEXT_THRESHOLD
  let textArea = 0, visualArea = 0, textBlocks = 0, visualBlocks = 0, hasStructuredDocBlock = false
  for (const page of pages) {
    for (const block of page.blocks ?? []) {
      const label = String(block.label ?? '').toLowerCase()
      const area = bboxArea(block.bbox) || 1
      if (VISUAL_BLOCK_LABELS.has(label)) {
        visualBlocks += 1
        visualArea += area
      } else if (TEXT_BLOCK_LABELS.has(label)) {
        textBlocks += 1
        textArea += area
        if (label === 'table' || label === 'seal' || label === 'formula' || label === 'doc_title') {
          hasStructuredDocBlock = true
        }
      }
    }
  }
  if (extractedChars < IMAGE_OCR_TEXT_THRESHOLD && !hasStructuredDocBlock) {
    return { visualClass: 'visual', extractedChars, hasText }
  }
  const totalArea = textArea + visualArea
  const visualShare = totalArea > 0 ? visualArea / totalArea : 0
  if (visualBlocks > 0 && visualShare >= 0.35 && extractedChars < 600) {
    return { visualClass: 'mixed', extractedChars, hasText: true }
  }
  if (visualBlocks > 0 && visualShare >= 0.55) {
    return { visualClass: 'mixed', extractedChars, hasText: true }
  }
  if (extractedChars >= IMAGE_OCR_DOMINANT_CHARS || hasStructuredDocBlock || textBlocks > visualBlocks) {
    return { visualClass: 'text_dominant', extractedChars, hasText: true }
  }
  return { visualClass: visualBlocks > 0 ? 'mixed' : 'text_dominant', extractedChars, hasText }
}

function httpJsonRequest({ url, method, headers = {}, body, timeoutMs, allowSelfSignedTls, signal }) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('OCR_ABORTED'))
  const parsed = new URL(url)
  const isHttps = parsed.protocol === 'https:'
  const transport = isHttps ? https : http

  return new Promise((resolve, reject) => {
    let settled = false
    let timer
    let onAbort
    const finish = fn => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      fn()
    }
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          ...(body !== undefined
            ? { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body, 'utf8') }
            : {}),
          ...headers,
        },
        ...(isHttps && allowSelfSignedTls ? { rejectUnauthorized: false } : {}),
      },
      res => {
        const chunks = []
        let total = 0
        res.on('data', chunk => {
          total += chunk.length
          if (total > MAX_OCR_RESPONSE_BYTES) {
            req.destroy(new Error(`OCR_RESPONSE_TOO_LARGE:${total}`))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => finish(() => resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })))
        res.on('error', err => finish(() => reject(err)))
      },
    )
    req.on('error', err => finish(() => reject(err)))
    timer = setTimeout(() => req.destroy(new Error(`OCR_TIMEOUT:${timeoutMs}ms`)), timeoutMs)
    onAbort = () => req.destroy(signal?.reason instanceof Error ? signal.reason : new Error('OCR_ABORTED'))
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    if (body !== undefined) req.write(body)
    req.end()
  })
}

function extractBlocks(page) {
  const blocks = []
  const parsedList = page?.prunedResult?.parsing_res_list
  if (Array.isArray(parsedList) && parsedList.length > 0) {
    for (const item of parsedList) {
      if (!item || typeof item.block_label !== 'string') continue
      blocks.push({
        label: item.block_label,
        ...(Array.isArray(item.block_bbox) ? { bbox: item.block_bbox } : {}),
        ...(typeof item.block_content === 'string' ? { contentLength: item.block_content.length } : {}),
      })
    }
    return blocks
  }
  const boxes = page?.prunedResult?.layout_det_res?.boxes
  if (Array.isArray(boxes)) {
    for (const b of boxes) {
      if (!b || typeof b.label !== 'string') continue
      blocks.push({ label: b.label, ...(Array.isArray(b.coordinate) ? { bbox: b.coordinate } : {}) })
    }
  }
  return blocks
}

/** Pure-Node PaddleOCR-VL HTTP adapter for the Web front door. */
export function createPaddleOcrClient(config) {
  const endpoint = String(config.endpoint ?? '').trim().replace(/\/+$/, '')
  const baseOptions = normalizeOptions(config.options)
  const timeoutMs = config.timeoutMs ?? 180_000
  const authHeaders = () => (config.token ? { authorization: `Bearer ${config.token}` } : {})

  const healthCheck = async signal => {
    const started = Date.now()
    try {
      const res = await httpJsonRequest({
        url: `${endpoint}/health`,
        method: 'GET',
        headers: authHeaders(),
        timeoutMs: Math.min(timeoutMs, 10_000),
        allowSelfSignedTls: config.allowSelfSignedTls,
        signal,
      })
      const latencyMs = Date.now() - started
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return { ok: false, latencyMs, statusCode: res.statusCode, error: `HTTP ${res.statusCode}: ${res.body.slice(0, 200)}` }
      }
      let details
      try { details = JSON.parse(res.body) } catch { details = { raw: res.body.slice(0, 200) } }
      if (details && typeof details.errorCode === 'number' && details.errorCode !== 0) {
        return { ok: false, latencyMs, statusCode: res.statusCode, error: String(details.errorMsg ?? `errorCode=${details.errorCode}`), details }
      }
      return { ok: true, latencyMs, statusCode: res.statusCode, details }
    } catch (error) {
      return { ok: false, latencyMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) }
    }
  }

  const buildPayload = (bytes, fileType, opts, minimal) => {
    const base = { file: Buffer.from(bytes).toString('base64'), fileType: fileType === 'pdf' ? 0 : 1, visualize: false }
    if (minimal) return base
    return {
      ...base,
      useLayoutDetection: opts.useLayoutDetection,
      useSealRecognition: opts.useSealRecognition,
      useChartRecognition: opts.useChartRecognition,
      useOcrForImageBlock: opts.useOcrForImageBlock,
      prettifyMarkdown: opts.prettifyMarkdown,
      mergeTables: opts.mergeTables,
      relevelTitles: opts.relevelTitles,
      restructurePages: fileType === 'pdf' ? opts.restructurePages : false,
      ...(opts.useDocOrientationClassify ? { useDocOrientationClassify: true } : {}),
      ...(opts.useDocUnwarping ? { useDocUnwarping: true } : {}),
    }
  }

  const parseDocument = async request => {
    const started = Date.now()
    const mergedOpts = normalizeOptions({ ...baseOptions, ...(request.options ?? {}) })
    const warnings = []
    const callApi = minimal => httpJsonRequest({
      url: `${endpoint}/layout-parsing`,
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(buildPayload(request.bytes, request.fileType, mergedOpts, minimal)),
      timeoutMs,
      allowSelfSignedTls: config.allowSelfSignedTls,
      signal: request.signal,
    })

    let res = await callApi(false)
    if (res.statusCode >= 400 && /model settings|invalid|422|500/i.test(`${res.statusCode} ${res.body}`)) {
      warnings.push('OCR 服务端不支持部分扩展开关，已自动降级为基础版面解析参数重试。')
      res = await callApi(true)
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`OCR_HTTP_${res.statusCode}:${res.body.slice(0, 300)}`)
    }
    let parsed
    try { parsed = JSON.parse(res.body) } catch { throw new Error(`OCR_INVALID_JSON:${res.body.slice(0, 200)}`) }
    if (typeof parsed.errorCode === 'number' && parsed.errorCode !== 0) {
      throw new Error(`OCR_PROVIDER_ERROR:${parsed.errorCode}:${parsed.errorMsg ?? ''}`)
    }
    const rawPages = parsed.result?.layoutParsingResults ?? []
    const pages = rawPages.map((p, idx) => ({
      pageIndex: idx + 1,
      markdown: stripMarkdownImageLinks(p.markdown?.text ?? ''),
      ...(typeof p.prunedResult?.width === 'number' ? { width: p.prunedResult.width } : {}),
      ...(typeof p.prunedResult?.height === 'number' ? { height: p.prunedResult.height } : {}),
      blocks: extractBlocks(p),
    }))
    const markdown = request.fileType === 'pdf'
      ? pages.map(p => `## 第 ${p.pageIndex} 页\n\n${p.markdown}`).join('\n\n') + (pages.length ? '\n' : '')
      : pages.map(p => p.markdown).filter(Boolean).join('\n\n') + (pages.some(p => p.markdown) ? '\n' : '')
    const classified = request.fileType === 'image'
      ? classifyVisual(pages, markdown)
      : {
          visualClass: 'none',
          extractedChars: countMeaningfulChars(markdown),
          hasText: countMeaningfulChars(markdown) >= IMAGE_OCR_TEXT_THRESHOLD,
        }
    return {
      provider: 'paddleocr-vl',
      markdown,
      pages,
      visualClass: classified.visualClass,
      extractedChars: classified.extractedChars,
      hasText: classified.hasText,
      durationMs: Date.now() - started,
      warnings,
      fingerprint: ocrPolicyFingerprint({ provider: 'paddleocr-vl', endpoint, options: baseOptions }, request.options),
    }
  }

  return {
    name: 'paddleocr-vl',
    fingerprint: ocrPolicyFingerprint({ provider: 'paddleocr-vl', endpoint, options: baseOptions }),
    healthCheck,
    parse: parseDocument,
  }
}

/** Three-tier cross-member priority OCR queue with same-sha256 dedup & dynamic promotion. */
export function createPriorityOcrQueue({ maxConcurrency = 2, maxQueueSize = 500, getProvider }) {
  let limit = Math.max(1, Math.min(16, Math.floor(maxConcurrency)))
  const pending = []
  const running = new Set()
  const byKey = new Map()
  let seq = 0
  let totalCompleted = 0
  let totalFailed = 0

  const sortPending = () => pending.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.seq - b.seq))

  const emitPositions = () => {
    const queueTotal = pending.length
    const runningCount = running.size
    for (let i = 0; i < pending.length; i += 1) {
      const job = pending[i]
      const evt = {
        phase: 'queued',
        priority: job.priority,
        queuePosition: i + 1,
        queueTotal,
        runningCount,
        message: `排队等待 OCR 识别（第 ${i + 1}/${queueTotal} 位）…`,
      }
      for (const w of job.waiters) { try { w.onProgress?.(evt) } catch {} }
    }
  }

  const cancelJob = job => {
    const idx = pending.indexOf(job)
    if (idx >= 0) {
      pending.splice(idx, 1)
      job.state = 'settled'
      byKey.delete(job.dedupKey)
      emitPositions()
      return
    }
    job.controller.abort(new Error('OCR_ABORTED'))
  }

  const runJob = async job => {
    job.state = 'running'
    running.add(job)
    const startEvt = {
      phase: 'running',
      priority: job.priority,
      queuePosition: 0,
      queueTotal: pending.length,
      runningCount: running.size,
      message: `正在进行 OCR 版面识别（${job.request.fileName}）…`,
    }
    for (const w of job.waiters) { try { w.onProgress?.(startEvt) } catch {} }
    try {
      const provider = getProvider()
      if (!provider) throw new Error('OCR_NOT_CONFIGURED')
      const result = await provider.parse({ ...job.request, signal: job.controller.signal })
      totalCompleted += 1
      job.state = 'settled'
      const doneEvt = {
        phase: 'done',
        priority: job.priority,
        queuePosition: 0,
        queueTotal: pending.length,
        runningCount: Math.max(0, running.size - 1),
        pageCount: result.pages.length,
        completedPages: result.pages.length,
        message: 'OCR 识别完成',
      }
      for (const w of job.waiters) {
        w.cleanupAbort?.()
        try { w.onProgress?.(doneEvt) } catch {}
        w.resolve(result)
      }
      job.waiters.clear()
    } catch (error) {
      totalFailed += 1
      job.state = 'settled'
      const failEvt = {
        phase: 'failed',
        priority: job.priority,
        queuePosition: 0,
        queueTotal: pending.length,
        runningCount: Math.max(0, running.size - 1),
        message: `OCR 识别失败：${error instanceof Error ? error.message : String(error)}`,
      }
      for (const w of job.waiters) {
        w.cleanupAbort?.()
        try { w.onProgress?.(failEvt) } catch {}
        w.reject(error)
      }
      job.waiters.clear()
    } finally {
      running.delete(job)
      byKey.delete(job.dedupKey)
      pump()
    }
  }

  const pump = () => {
    while (running.size < limit && pending.length > 0) {
      const next = pending.shift()
      if (next.waiters.size === 0) {
        next.state = 'settled'
        byKey.delete(next.dedupKey)
        continue
      }
      void runJob(next)
    }
    emitPositions()
  }

  const attachWaiter = (job, request) => new Promise((resolve, reject) => {
    let onAbort
    const waiter = {
      resolve,
      reject,
      onProgress: request.onProgress,
      cleanupAbort: () => { if (request.signal && onAbort) request.signal.removeEventListener('abort', onAbort) },
    }
    onAbort = () => {
      if (!job.waiters.delete(waiter)) return
      waiter.cleanupAbort()
      reject(request.signal?.reason instanceof Error ? request.signal.reason : new Error('OCR_ABORTED'))
      if (job.waiters.size === 0 && job.state !== 'settled') cancelJob(job)
    }
    if (request.signal) {
      if (request.signal.aborted) return reject(request.signal.reason ?? new Error('OCR_ABORTED'))
      request.signal.addEventListener('abort', onAbort, { once: true })
    }
    job.waiters.add(waiter)
    if (job.state === 'running') {
      try {
        request.onProgress?.({
          phase: 'running',
          priority: job.priority,
          queuePosition: 0,
          queueTotal: pending.length,
          runningCount: running.size,
          message: `正在进行 OCR 版面识别（${job.request.fileName}）…`,
        })
      } catch {}
    } else if (job.state === 'queued') {
      const pos = pending.indexOf(job) + 1
      if (pos > 0) {
        try {
          request.onProgress?.({
            phase: 'queued',
            priority: job.priority,
            queuePosition: pos,
            queueTotal: pending.length,
            runningCount: running.size,
            message: `排队等待 OCR 识别（第 ${pos}/${pending.length} 位）…`,
          })
        } catch {}
      }
    }
  })

  return {
    setMaxConcurrency(next) {
      limit = Math.max(1, Math.min(16, Math.floor(next)))
      pump()
    },
    snapshot() {
      const byPriority = { 0: 0, 1: 0, 2: 0 }
      for (const job of pending) byPriority[job.priority] = (byPriority[job.priority] ?? 0) + 1
      return { running: running.size, queued: pending.length, byPriority, maxConcurrency: limit, totalCompleted, totalFailed }
    },
    submit(request) {
      if (request.signal?.aborted) return Promise.reject(request.signal.reason ?? new Error('OCR_ABORTED'))
      if (!getProvider()) return Promise.reject(new Error('OCR_NOT_CONFIGURED'))
      const optKey = request.options ? JSON.stringify(request.options) : ''
      const dedupKey = `${request.sha256}:${request.fileType}:${request.force ? 'f' : 'a'}:${optKey}`
      const existing = byKey.get(dedupKey)
      if (existing && existing.state !== 'settled') {
        if (request.priority < existing.priority && existing.state === 'queued') {
          existing.priority = request.priority
          sortPending()
          emitPositions()
        }
        return attachWaiter(existing, request)
      }
      if (pending.length >= maxQueueSize) return Promise.reject(new Error(`OCR_QUEUE_FULL:${maxQueueSize}`))
      seq += 1
      const job = {
        dedupKey,
        request,
        priority: request.priority,
        enqueuedAt: Date.now(),
        seq,
        state: 'queued',
        controller: new AbortController(),
        waiters: new Set(),
      }
      byKey.set(dedupKey, job)
      pending.push(job)
      sortPending()
      const promise = attachWaiter(job, request)
      pump()
      return promise
    },
  }
}
