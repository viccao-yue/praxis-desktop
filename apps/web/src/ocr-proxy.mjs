/**
 * Front-door cross-member priority OCR queue proxy (B7-003).
 *
 * Owns the single organization-wide `PriorityOcrQueue` (P0 chat > P1 manual > P2 KB ingest)
 * and hot-reloads `<instance>/ocr.yml` + `<instance>/credentials.yaml` without restarting
 * any running member Host.
 *
 * Exposed strictly on loopback `/_internal/ocr/*` with a per-boot 256-bit random secret
 * injected only into managed member Host processes via `memberHostEnv`.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import {
  OCR_PRIORITY_CHAT,
  OCR_PRIORITY_INGEST,
  OCR_PRIORITY_MANUAL,
  createPaddleOcrClient,
  createPriorityOcrQueue,
  credentialRefConfigured,
  normalizeOcrPolicy,
  ocrPolicyFingerprint,
  readCredentials,
  readOcrPolicy,
} from 'workdsh-instance'
import { json } from './http.mjs'

const MAX_OCR_BODY_BYTES = 100 * 1024 * 1024 // 100 MiB (base64 PDF/image)

function readLargeJson(request, limit = MAX_OCR_BODY_BYTES) {
  return new Promise(resolve => {
    const chunks = []
    let bytes = 0
    let done = false
    const finish = result => {
      if (done) return
      done = true
      resolve(result)
    }
    request.on('data', chunk => {
      bytes += chunk.length
      if (bytes > limit) {
        finish({ ok: false, status: 413, error: 'body-too-large' })
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (bytes === 0) return finish({ ok: true, value: {} })
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return finish({ ok: false, status: 400, error: 'invalid-json' })
        }
        finish({ ok: true, value: parsed })
      } catch {
        finish({ ok: false, status: 400, error: 'invalid-json' })
      }
    })
    request.on('error', () => finish({ ok: false, status: 400, error: 'request-aborted' }))
  })
}

function tokenEquals(expected, actual) {
  if (typeof actual !== 'string' || !actual) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function parsePriority(raw) {
  if (raw === 0 || raw === '0' || raw === 'chat') return OCR_PRIORITY_CHAT
  if (raw === 1 || raw === '1' || raw === 'manual') return OCR_PRIORITY_MANUAL
  return OCR_PRIORITY_INGEST
}

/**
 * Create the front-door priority OCR proxy service.
 *
 * @param options - `{ layout, log, token?, createProvider? }`.
 */
export function createOcrProxy(options) {
  const { layout } = options
  const log = options.log ?? (() => {})
  const token = typeof options.token === 'string' && options.token ? options.token : randomBytes(32).toString('hex')
  const createProvider = options.createProvider ?? (config => createPaddleOcrClient(config))

  let currentPolicy = readOcrPolicy(layout.ocrFile)
  let activeProvider = undefined
  const activeProgressBySha = new Map()

  const resolveToken = ref => {
    if (!ref) return undefined
    try {
      const value = readCredentials(layout.credentialsFile).refs?.[ref]
      return typeof value === 'string' && value.length > 0 ? value : undefined
    } catch {
      return undefined
    }
  }

  const buildProviderFromPolicy = (policy, overrideSecret) => {
    if (!policy.enabled || !policy.endpoint) return undefined
    const secret = overrideSecret !== undefined ? overrideSecret : resolveToken(policy.credentialRef)
    return createProvider({
      enabled: policy.enabled,
      provider: policy.provider,
      endpoint: policy.endpoint,
      credentialRef: policy.credentialRef,
      ...(secret ? { token: secret } : {}),
      maxConcurrency: policy.maxConcurrency,
      pdfBatchPages: policy.pdfBatchPages,
      timeoutMs: policy.timeoutMs,
      allowSelfSignedTls: policy.allowSelfSignedTls,
      options: policy.options,
    })
  }

  const queue = createPriorityOcrQueue({
    maxConcurrency: currentPolicy.maxConcurrency,
    getProvider: () => activeProvider,
  })

  const reload = () => {
    currentPolicy = readOcrPolicy(layout.ocrFile)
    activeProvider = buildProviderFromPolicy(currentPolicy)
    queue.setMaxConcurrency(currentPolicy.maxConcurrency)
    log('ocr-reload', {
      enabled: currentPolicy.enabled,
      configured: Boolean(currentPolicy.endpoint),
      provider: currentPolicy.provider,
      maxConcurrency: currentPolicy.maxConcurrency,
    })
    return currentPolicy
  }

  reload()

  const statusPayload = () => {
    const policy = readOcrPolicy(layout.ocrFile)
    const configured = Boolean(policy.enabled && policy.endpoint)
    return {
      enabled: policy.enabled,
      configured,
      provider: policy.provider,
      endpoint: policy.endpoint,
      credentialRef: policy.credentialRef,
      credentialSet: credentialRefConfigured(layout.credentialsFile, policy.credentialRef),
      maxConcurrency: policy.maxConcurrency,
      pdfBatchPages: policy.pdfBatchPages,
      timeoutMs: policy.timeoutMs,
      allowSelfSignedTls: policy.allowSelfSignedTls,
      options: policy.options,
      fingerprint: configured ? ocrPolicyFingerprint(policy) : '',
      queue: queue.snapshot(),
    }
  }

  const testConnection = async (overrideInput, signal) => {
    const base = readOcrPolicy(layout.ocrFile)
    const candidate = overrideInput
      ? normalizeOcrPolicy({ ...base, ...overrideInput, options: { ...base.options, ...(overrideInput.options ?? {}) } })
      : base
    if (!candidate.endpoint) {
      return { ok: false, latencyMs: 0, error: '尚未填写 OCR 服务地址（endpoint）' }
    }
    const overrideSecret = typeof overrideInput?.secret === 'string' && overrideInput.secret.trim()
      ? overrideInput.secret.trim()
      : undefined
    const probeProvider = createProvider({
      enabled: true,
      provider: candidate.provider,
      endpoint: candidate.endpoint,
      credentialRef: candidate.credentialRef,
      ...(overrideSecret !== undefined
        ? { token: overrideSecret }
        : (resolveToken(candidate.credentialRef) ? { token: resolveToken(candidate.credentialRef) } : {})),
      maxConcurrency: candidate.maxConcurrency,
      pdfBatchPages: candidate.pdfBatchPages,
      timeoutMs: candidate.timeoutMs,
      allowSelfSignedTls: candidate.allowSelfSignedTls,
      options: candidate.options,
    })
    return probeProvider.healthCheck(signal)
  }

  const handleInternal = async (request, response, url) => {
    if (!url.pathname.startsWith('/_internal/ocr/')) return false

    const presented = request.headers['x-kaiwu-ocr-token']
    if (!tokenEquals(token, Array.isArray(presented) ? presented[0] : presented)) {
      json(response, 403, { error: 'forbidden', message: 'internal OCR proxy requires valid host token' })
      return true
    }

    const method = request.method ?? 'GET'
    if (url.pathname === '/_internal/ocr/status' && method === 'GET') {
      const payload = statusPayload()
      json(response, 200, {
        enabled: payload.enabled,
        configured: payload.configured,
        provider: payload.provider,
        fingerprint: payload.fingerprint,
        pdfBatchPages: payload.pdfBatchPages,
        timeoutMs: payload.timeoutMs,
        options: payload.options,
        queue: payload.queue,
      })
      return true
    }

    if (url.pathname === '/_internal/ocr/progress' && method === 'GET') {
      const sha256 = url.searchParams.get('sha256') ?? ''
      const entry = sha256 ? activeProgressBySha.get(sha256) ?? null : null
      json(response, 200, { progress: entry, queue: queue.snapshot() })
      return true
    }

    if (url.pathname === '/_internal/ocr/parse' && method === 'POST') {
      if (!activeProvider) {
        json(response, 503, { ok: false, error: 'OCR_NOT_CONFIGURED', message: '组织尚未启用或配置离线 OCR 服务' })
        return true
      }
      const parsed = await readLargeJson(request)
      if (!parsed.ok) {
        json(response, parsed.status, { ok: false, error: parsed.error })
        return true
      }
      const body = parsed.value
      if (typeof body.fileBase64 !== 'string' || !body.fileBase64) {
        json(response, 400, { ok: false, error: 'invalid-input', message: 'fileBase64 is required' })
        return true
      }
      const fileType = body.fileType === 'pdf' ? 'pdf' : body.fileType === 'image' ? 'image' : undefined
      if (!fileType) {
        json(response, 400, { ok: false, error: 'invalid-input', message: 'fileType must be pdf or image' })
        return true
      }
      const sha256 = typeof body.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(body.sha256)
        ? body.sha256.toLowerCase()
        : randomBytes(32).toString('hex')
      const fileName = typeof body.fileName === 'string' && body.fileName ? body.fileName : `upload.${fileType === 'pdf' ? 'pdf' : 'png'}`
      const priority = parsePriority(body.priority)
      const force = body.force === true
      const reqOptions = body.options && typeof body.options === 'object' ? body.options : undefined
      const bytes = new Uint8Array(Buffer.from(body.fileBase64, 'base64'))

      const abortController = new AbortController()
      const onClose = () => {
        if (!response.writableEnded) abortController.abort(new Error('CLIENT_DISCONNECTED'))
      }
      request.once('aborted', onClose)
      response.once('close', onClose)

      try {
        const result = await queue.submit({
          bytes,
          fileName,
          fileType,
          sha256,
          priority,
          force,
          options: reqOptions,
          signal: abortController.signal,
          onProgress: evt => {
            activeProgressBySha.set(sha256, { ...evt, fileName, updatedAt: Date.now() })
          },
        })
        activeProgressBySha.delete(sha256)
        json(response, 200, { ok: true, result })
      } catch (error) {
        activeProgressBySha.delete(sha256)
        const message = error instanceof Error ? error.message : String(error)
        if (abortController.signal.aborted) {
          if (!response.headersSent) json(response, 499, { ok: false, error: 'OCR_ABORTED', message })
          return true
        }
        const status = message.startsWith('OCR_NOT_CONFIGURED') ? 503
          : message.startsWith('OCR_QUEUE_FULL') ? 429
            : 502
        if (!response.headersSent) json(response, status, { ok: false, error: message, message })
      } finally {
        request.off('aborted', onClose)
        response.off('close', onClose)
      }
      return true
    }

    json(response, 404, { error: 'not-found' })
    return true
  }

  return {
    token,
    reload,
    view: statusPayload,
    queueSnapshot: () => queue.snapshot(),
    testConnection,
    handleInternal,
  }
}
