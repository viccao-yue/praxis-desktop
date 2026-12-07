/**
 * Transport for the retrieval engine adapters (KB-05).
 *
 * Mirrors the OCR plugin's engine transport (packages/plugins/ocr/.../http.ts)
 * but maps to the knowledge error model: connection-layer failures (host
 * unreachable, refused, timeout, TLS rejection) become
 * `KB_RETRIEVAL_UNAVAILABLE` while HTTP/shape failures become
 * `KB_RETRIEVAL_FAILED` — the split the contract fixes (contract §KbErrorCode:
 * "未配置/不可达" vs "调用失败或响应形状不符").
 *
 * AbortError propagates unchanged (name === 'AbortError') so cancellation
 * semantics stay intact above this layer (values.ts `mapConversionFailure` /
 * the ingest pipeline treat abort distinctly).
 *
 * There is deliberately NO BM25 fallback anywhere above this file: an engine
 * failure fails the operation loud (issue-006 "全篇无 BM25 回退路径").
 */
import http from 'node:http';
import https from 'node:https';
import { KbError } from '../../domain/values.js';

export interface RetrievalRequestInit {
  readonly method: 'GET' | 'POST';
  /** Absolute URL (the adapter joins the configured endpoint and the protocol path). */
  readonly url: string;
  readonly body?: unknown;
  /** Bearer token resolved fresh per call; omitted when absent (intranet no-auth). */
  readonly bearer?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
  /** Opt-in only; the chain is verified by default. */
  readonly allowSelfSignedTls?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface RetrievalResponse {
  readonly status: number;
  readonly json: unknown;
}

/** Hard cap on a JSON response body; anything larger is torn down and failed loud. */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
]);

function isTlsError(error: NodeJS.ErrnoException & { code?: string }): boolean {
  if (!error.code) return false;
  return (
    error.code.startsWith('ERR_TLS_') ||
    error.code.startsWith('CERT_') ||
    error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    error.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    error.code === 'SELF_SIGNED_CERT_IN_CHAIN'
  );
}

function unavailable(message: string, cause?: unknown): KbError {
  return new KbError('KB_RETRIEVAL_UNAVAILABLE', message, {
    ...(cause === undefined ? {} : { cause: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause) }),
  });
}

function failed(message: string, details: Readonly<Record<string, unknown>> = {}): KbError {
  return new KbError('KB_RETRIEVAL_FAILED', message, details);
}

/** Propagate cancellation as a real AbortError (checked by name above this layer). */
function abortError(): Error {
  const error = new Error('请求已中止');
  error.name = 'AbortError';
  return error;
}

/**
 * Perform one retrieval-engine request. Resolves with the HTTP status and the
 * parsed JSON body. Throws `KbError` (`KB_RETRIEVAL_UNAVAILABLE` /
 * `KB_RETRIEVAL_FAILED`) for transport and HTTP failures; AbortError
 * propagates unchanged.
 */
export function retrievalRequest(init: RetrievalRequestInit): Promise<RetrievalResponse> {
  return new Promise<RetrievalResponse>((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(init.url);
    } catch (error) {
      reject(unavailable(`检索引擎地址无效：${init.url}`, error));
      return;
    }
    const secure = url.protocol === 'https:';
    if (!secure && url.protocol !== 'http:') {
      reject(unavailable(`不支持的检索引擎协议：${url.protocol}`));
      return;
    }
    const payload = init.body === undefined ? undefined : Buffer.from(JSON.stringify(init.body), 'utf8');
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(payload.length) }),
      ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
      ...init.headers,
    };
    const request = (secure ? https.request : http.request)(url, {
      method: init.method,
      headers,
      // The chain is verified by default; skipping is an explicit, opt-in configuration.
      rejectUnauthorized: !init.allowSelfSignedTls,
    });
    const timeout = setTimeout(() => {
      request.destroy(new Error(`检索引擎请求超时（${init.timeoutMs}ms）`));
    }, init.timeoutMs);
    const abort = () => request.destroy(abortError());
    init.signal?.addEventListener('abort', abort, { once: true });

    const settle = (resolveNow: (() => void) | undefined, error?: KbError | Error) => {
      clearTimeout(timeout);
      init.signal?.removeEventListener('abort', abort);
      if (error !== undefined) reject(error);
      else resolveNow?.();
    };

    request.on('response', (response) => {
      let oversize = false;
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        if (oversize) return;
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          // Stop reading immediately: continuing would buffer a truncated body
          // and misreport it as invalid JSON.
          oversize = true;
          response.destroy();
          request.destroy();
          settle(undefined, failed(`检索引擎响应体过大（超过 ${MAX_RESPONSE_BYTES} 字节）。`, { status: response.statusCode, size }));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        if (oversize) return;
        const raw = Buffer.concat(chunks).toString('utf8');
        let json: unknown = undefined;
        if (raw) {
          try {
            json = JSON.parse(raw);
          } catch {
            settle(undefined, failed(`检索引擎响应不是有效 JSON（HTTP ${response.statusCode}）。`, { status: response.statusCode }));
            return;
          }
        }
        settle(() => resolve({ status: response.statusCode ?? 0, json }));
      });
      response.on('error', (error: NodeJS.ErrnoException) => {
        if (oversize) return; // Oversize teardown already settled the request.
        settle(undefined, unavailable('检索引擎连接中断。', error));
      });
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (init.signal?.aborted || error.name === 'AbortError') {
        settle(undefined, abortError());
        return;
      }
      if (isTlsError(error)) {
        settle(undefined, unavailable('检索引擎 TLS 证书校验失败。', error));
        return;
      }
      if (error.code !== undefined && CONNECTION_ERROR_CODES.has(error.code)) {
        settle(undefined, unavailable('检索引擎服务不可达。', error));
        return;
      }
      settle(undefined, unavailable(error.message || '检索引擎连接失败。', error));
    });
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

/** Non-2xx → `KB_RETRIEVAL_FAILED`; the service-defined code/message ride along verbatim. */
export function assertRetrievalOk(status: number, json: unknown, what: string): void {
  if (status >= 200 && status < 300) return;
  const body = (json ?? {}) as { code?: unknown; message?: unknown };
  const serviceCode = typeof body.code === 'string' && body.code ? body.code : undefined;
  const serviceMessage = typeof body.message === 'string' && body.message ? body.message : undefined;
  const detail =
    serviceCode !== undefined || serviceMessage !== undefined
      ? `：${serviceCode ?? ''}${serviceCode && serviceMessage ? ' ' : ''}${serviceMessage ?? ''}`.trimEnd()
      : '';
  throw failed(`${what}失败（HTTP ${status}${detail ? `，服务返回 ${detail}` : ''}）。`, { status });
}
