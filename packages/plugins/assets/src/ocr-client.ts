/**
 * Unified OCR runtime gateway for `workdsh-plugin-assets` (B7-001 / B7-003).
 *
 * - Web mode (`WORKDSH_OCR_PROXY_URL` + `WORKDSH_OCR_PROXY_TOKEN` injected by front door):
 *   routes all OCR calls through the front door's cross-member priority queue proxy
 *   (`/_internal/ocr/*`), automatically picking up `/admin/ocr` hot reloads with 0 restarts.
 * - Desktop / standalone mode (no proxy env): runs the exact same `PriorityOcrQueue` +
 *   `PaddleOcrVlProvider` in-process using local `<DSH_HOME>/ocr.json` or plugin config.
 * - Tracks per-Host active parsing/OCR progress so the chat client can show live Chinese
 *   waiting status during B7-002 synchronous `agent/pre-step` waits.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_OCR_MAX_CONCURRENCY,
  DEFAULT_OCR_PDF_BATCH_PAGES,
  DEFAULT_OCR_RUNTIME_OPTIONS,
  DEFAULT_OCR_TIMEOUT_MS,
  PaddleOcrVlProvider,
  PriorityOcrQueue,
  normalizeOcrRuntimeOptions,
  ocrConfigFingerprint,
  type OcrConfig,
  type OcrParseRequest,
  type OcrParseResult,
  type OcrPriority,
  type OcrProgressEvent,
  type OcrRuntimeOptions,
  type PriorityOcrQueueSnapshot,
} from 'workdsh-asset-core';

export interface OcrGatewayStatus {
  readonly mode: 'proxy' | 'local' | 'unconfigured';
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly provider: string;
  readonly fingerprint: string;
  readonly options: Required<OcrRuntimeOptions>;
  readonly queue: PriorityOcrQueueSnapshot;
}

export interface ActiveOcrJobStatus {
  readonly id: string;
  readonly sha256: string;
  readonly fileName: string;
  readonly source: 'chat' | 'assets' | 'standalone';
  readonly sessionId?: string;
  readonly priority: OcrPriority;
  readonly phase: 'queued' | 'running' | 'parsing';
  readonly queuePosition: number;
  readonly queueTotal: number;
  readonly message: string;
  readonly startedAt: number;
  readonly updatedAt: number;
}

export interface OcrGateway {
  getStatus(forceRefresh?: boolean): Promise<OcrGatewayStatus>;
  isConfigured(): Promise<boolean>;
  runOcr(
    request: OcrParseRequest & {
      readonly source?: 'chat' | 'assets' | 'standalone';
      readonly sessionId?: string;
    },
  ): Promise<OcrParseResult>;
  listActiveJobs(sessionId?: string): readonly ActiveOcrJobStatus[];
  trackActiveJob(
    key: string,
    info: Omit<ActiveOcrJobStatus, 'id' | 'startedAt' | 'updatedAt'>,
  ): () => void;
  updateActiveJob(key: string, patch: Partial<Pick<ActiveOcrJobStatus, 'phase' | 'queuePosition' | 'queueTotal' | 'message'>>): void;
}

const EMPTY_QUEUE_SNAPSHOT: PriorityOcrQueueSnapshot = Object.freeze({
  running: 0,
  queued: 0,
  byPriority: { 0: 0, 1: 0, 2: 0 },
  maxConcurrency: DEFAULT_OCR_MAX_CONCURRENCY,
  totalCompleted: 0,
  totalFailed: 0,
});

function readLocalDesktopOcrConfig(explicit?: Partial<OcrConfig>): OcrConfig | undefined {
  let raw: Partial<OcrConfig> | undefined = explicit;
  if (!raw?.endpoint) {
    const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
    const localFile = join(dshHome, 'ocr.json');
    if (existsSync(localFile)) {
      try {
        raw = JSON.parse(readFileSync(localFile, 'utf8')) as Partial<OcrConfig>;
      } catch {
        raw = undefined;
      }
    }
  }
  const envEndpoint = process.env.WORKDSH_OCR_ENDPOINT?.trim();
  const endpoint = (raw?.endpoint?.trim() || envEndpoint || '').replace(/\/+$/, '');
  if (!endpoint) return undefined;
  return {
    enabled: raw?.enabled !== false,
    provider: 'paddleocr-vl',
    endpoint,
    ...(raw?.token ? { token: raw.token } : {}),
    maxConcurrency: raw?.maxConcurrency ?? DEFAULT_OCR_MAX_CONCURRENCY,
    pdfBatchPages: raw?.pdfBatchPages ?? DEFAULT_OCR_PDF_BATCH_PAGES,
    timeoutMs: raw?.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS,
    allowSelfSignedTls: raw?.allowSelfSignedTls === true,
    options: normalizeOcrRuntimeOptions(raw?.options),
  };
}

export function createOcrGateway(options?: {
  readonly proxyUrl?: string;
  readonly proxyToken?: string;
  readonly localConfig?: Partial<OcrConfig>;
  readonly customRunner?: (req: OcrParseRequest) => Promise<OcrParseResult>;
  readonly customFingerprint?: string;
}): OcrGateway {
  const proxyUrl = (options?.proxyUrl ?? process.env.WORKDSH_OCR_PROXY_URL ?? '').trim().replace(/\/+$/, '');
  const proxyToken = (options?.proxyToken ?? process.env.WORKDSH_OCR_PROXY_TOKEN ?? '').trim();
  const useProxy = Boolean(proxyUrl && proxyToken && !options?.customRunner);

  const activeJobs = new Map<string, ActiveOcrJobStatus>();
  let cachedStatus: { at: number; value: OcrGatewayStatus } | undefined;

  let localProvider: PaddleOcrVlProvider | undefined;
  let localQueue: PriorityOcrQueue | undefined;

  const ensureLocal = (): { provider?: PaddleOcrVlProvider; queue?: PriorityOcrQueue; config?: OcrConfig } => {
    const cfg = readLocalDesktopOcrConfig(options?.localConfig);
    if (!cfg || !cfg.enabled) {
      localProvider = undefined;
      return {};
    }
    const nextFp = ocrConfigFingerprint(cfg);
    if (!localProvider || localProvider.fingerprint !== nextFp) {
      localProvider = new PaddleOcrVlProvider(cfg);
    }
    if (!localQueue) {
      localQueue = new PriorityOcrQueue({
        maxConcurrency: cfg.maxConcurrency,
        getProvider: () => localProvider,
      });
    } else {
      localQueue.setMaxConcurrency(cfg.maxConcurrency);
    }
    return { provider: localProvider, queue: localQueue, config: cfg };
  };

  const trackActiveJob = (
    key: string,
    info: Omit<ActiveOcrJobStatus, 'id' | 'startedAt' | 'updatedAt'>,
  ): (() => void) => {
    const now = Date.now();
    activeJobs.set(key, { id: key, ...info, startedAt: now, updatedAt: now });
    return () => {
      activeJobs.delete(key);
    };
  };

  const updateActiveJob = (
    key: string,
    patch: Partial<Pick<ActiveOcrJobStatus, 'phase' | 'queuePosition' | 'queueTotal' | 'message'>>,
  ): void => {
    const cur = activeJobs.get(key);
    if (!cur) return;
    activeJobs.set(key, { ...cur, ...patch, updatedAt: Date.now() });
  };

  const getStatus = async (forceRefresh = false): Promise<OcrGatewayStatus> => {
    if (options?.customRunner) {
      return {
        mode: 'local',
        enabled: true,
        configured: true,
        provider: 'paddleocr-vl',
        fingerprint: options.customFingerprint ?? 'custom-ocr',
        options: { ...DEFAULT_OCR_RUNTIME_OPTIONS },
        queue: EMPTY_QUEUE_SNAPSHOT,
      };
    }

    if (useProxy) {
      if (!forceRefresh && cachedStatus && Date.now() - cachedStatus.at < 3_000) {
        return cachedStatus.value;
      }
      try {
        const res = await fetch(`${proxyUrl}/_internal/ocr/status`, {
          method: 'GET',
          headers: { 'x-kaiwu-ocr-token': proxyToken },
          signal: AbortSignal.timeout(3_000),
        });
        if (res.ok) {
          const body = (await res.json()) as {
            enabled?: boolean;
            configured?: boolean;
            provider?: string;
            fingerprint?: string;
            options?: Partial<OcrRuntimeOptions>;
            queue?: PriorityOcrQueueSnapshot;
          };
          const status: OcrGatewayStatus = {
            mode: 'proxy',
            enabled: body.enabled !== false,
            configured: body.configured === true,
            provider: body.provider || 'paddleocr-vl',
            fingerprint: body.fingerprint || '',
            options: normalizeOcrRuntimeOptions(body.options),
            queue: body.queue ?? EMPTY_QUEUE_SNAPSHOT,
          };
          cachedStatus = { at: Date.now(), value: status };
          return status;
        }
      } catch {
        // Fail open when front-door status temporarily unreachable.
      }
      return {
        mode: 'proxy',
        enabled: false,
        configured: false,
        provider: 'paddleocr-vl',
        fingerprint: '',
        options: { ...DEFAULT_OCR_RUNTIME_OPTIONS },
        queue: EMPTY_QUEUE_SNAPSHOT,
      };
    }

    const local = ensureLocal();
    if (local.provider && local.config && local.queue) {
      return {
        mode: 'local',
        enabled: local.config.enabled,
        configured: true,
        provider: local.provider.name,
        fingerprint: local.provider.fingerprint,
        options: normalizeOcrRuntimeOptions(local.config.options),
        queue: local.queue.snapshot(),
      };
    }
    return {
      mode: 'unconfigured',
      enabled: false,
      configured: false,
      provider: 'paddleocr-vl',
      fingerprint: '',
      options: { ...DEFAULT_OCR_RUNTIME_OPTIONS },
      queue: EMPTY_QUEUE_SNAPSHOT,
    };
  };

  const runOcr: OcrGateway['runOcr'] = async (request) => {
    const jobKey = `${request.source ?? 'chat'}:${request.sha256}`;
    const release = trackActiveJob(jobKey, {
      sha256: request.sha256,
      fileName: request.fileName,
      source: request.source ?? 'chat',
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      priority: request.priority,
      phase: 'running',
      queuePosition: 0,
      queueTotal: 0,
      message: `正在进行 OCR 版面识别（${request.fileName}）…`,
    });

    const emitProgress = (evt: OcrProgressEvent): void => {
      updateActiveJob(jobKey, {
        phase: evt.phase === 'queued' ? 'queued' : 'running',
        queuePosition: evt.queuePosition,
        queueTotal: evt.queueTotal,
        message: evt.message,
      });
      try { request.onProgress?.(evt); } catch { /* ignore */ }
    };

    try {
      if (options?.customRunner) {
        return await options.customRunner({ ...request, onProgress: emitProgress });
      }

      if (useProxy) {
        let polling = true;
        const pollTimer = setInterval(() => {
          if (!polling) return;
          void fetch(`${proxyUrl}/_internal/ocr/progress?sha256=${encodeURIComponent(request.sha256)}`, {
            headers: { 'x-kaiwu-ocr-token': proxyToken },
            signal: AbortSignal.timeout(1_500),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((body: { progress?: OcrProgressEvent } | null) => {
              if (polling && body?.progress) emitProgress(body.progress);
            })
            .catch(() => {});
        }, 700);
        pollTimer.unref?.();

        try {
          const res = await fetch(`${proxyUrl}/_internal/ocr/parse`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-kaiwu-ocr-token': proxyToken,
            },
            body: JSON.stringify({
              fileBase64: Buffer.from(request.bytes).toString('base64'),
              fileName: request.fileName,
              fileType: request.fileType,
              sha256: request.sha256,
              priority: request.priority,
              force: request.force === true,
              ...(request.options ? { options: request.options } : {}),
            }),
            signal: request.signal,
          });
          const body = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            result?: OcrParseResult;
            error?: string;
            message?: string;
          };
          if (!res.ok || !body.ok || !body.result) {
            throw new Error(body.message || body.error || `OCR_PROXY_HTTP_${res.status}`);
          }
          return body.result;
        } finally {
          polling = false;
          clearInterval(pollTimer);
        }
      }

      const local = ensureLocal();
      if (!local.queue) {
        throw new Error('OCR_NOT_CONFIGURED');
      }
      return await local.queue.submit({ ...request, onProgress: emitProgress });
    } finally {
      release();
    }
  };

  return {
    getStatus,
    async isConfigured() {
      const status = await getStatus();
      return status.configured;
    },
    runOcr,
    listActiveJobs(sessionId?: string) {
      const all = [...activeJobs.values()];
      if (!sessionId) return all;
      return all.filter((item) => !item.sessionId || item.sessionId === sessionId);
    },
    trackActiveJob,
    updateActiveJob,
  };
}
