/**
 * Compact HTTP Embedding & Rerank retrieval engines for document-only vector recall (B5-001).
 *
 * Design guarantees:
 * - Only `category === 'document'` assets are ever embedded; tables and media NEVER enter vector search.
 * - `embeddingModelFingerprint` (`sha256(protocol|endpoint|model)`) matches M6 byte-for-byte so
 *   migrated M6 vectors are reused immediately with zero re-embedding.
 * - Credentials are resolved dynamically via `credentialRef` (never stored in plaintext).
 * - Unconfigured engines degrade cleanly to pure BM25; mismatched vector generations surface
 *   explicit warnings rather than silently mixing incompatible embeddings.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

export const EMBEDDING_PROTOCOLS = Object.freeze(['custom', 'openai-compatible'] as const);
export type EmbeddingProtocol = (typeof EMBEDDING_PROTOCOLS)[number];

export const RERANK_PROTOCOLS = Object.freeze(['custom', 'cohere-compatible'] as const);
export type RerankProtocol = (typeof RERANK_PROTOCOLS)[number];

export const DEFAULT_RETRIEVAL_TIMEOUT_MS = 30_000;
export const EMBEDDING_BATCH_SIZE = 64;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

export interface EmbeddingSettings {
  readonly protocol: EmbeddingProtocol;
  readonly endpoint: string;
  readonly model?: string;
  readonly credentialRef?: string;
  readonly timeoutMs?: number;
  readonly allowSelfSignedTls?: boolean;
}

export interface ResolvedEmbeddingConfig {
  readonly protocol: EmbeddingProtocol;
  readonly endpoint: string;
  readonly model?: string;
  readonly credentialRef?: string;
  readonly timeoutMs: number;
  readonly allowSelfSignedTls: boolean;
}

export interface RerankSettings {
  readonly protocol?: RerankProtocol;
  readonly endpoint: string;
  readonly model?: string;
  readonly credentialRef?: string;
  readonly timeoutMs?: number;
  readonly allowSelfSignedTls?: boolean;
}

export interface ResolvedRerankConfig {
  readonly protocol: RerankProtocol;
  readonly endpoint: string;
  readonly model?: string;
  readonly credentialRef?: string;
  readonly timeoutMs: number;
  readonly allowSelfSignedTls: boolean;
}

export interface RetrievalEngineSettings {
  readonly embedding?: EmbeddingSettings;
  readonly rerank?: RerankSettings;
  readonly rrfK?: number;
}

export type CredentialResolver = (credentialRef: string) => Promise<string | undefined>;

export function resolveEmbeddingConfig(settings: EmbeddingSettings): ResolvedEmbeddingConfig {
  if (typeof settings.protocol !== 'string' || !(EMBEDDING_PROTOCOLS as readonly string[]).includes(settings.protocol)) {
    throw new Error(`ASSET_RETRIEVAL_CONFIG: embedding.protocol 必须是 ${EMBEDDING_PROTOCOLS.join(' / ')}`);
  }
  const endpoint = settings.endpoint.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(endpoint)) {
    throw new Error('ASSET_RETRIEVAL_CONFIG: embedding.endpoint 必须是 http(s) URL');
  }
  const model = settings.model?.trim() || undefined;
  if (settings.protocol === 'openai-compatible' && !model) {
    throw new Error('ASSET_RETRIEVAL_CONFIG: openai-compatible 协议必须指定 embedding.model');
  }
  const timeoutMs = settings.timeoutMs ?? DEFAULT_RETRIEVAL_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error('ASSET_RETRIEVAL_CONFIG: embedding.timeoutMs 必须是正整数');
  }
  return {
    protocol: settings.protocol,
    endpoint,
    ...(model ? { model } : {}),
    ...(settings.credentialRef?.trim() ? { credentialRef: settings.credentialRef.trim() } : {}),
    timeoutMs,
    allowSelfSignedTls: settings.allowSelfSignedTls === true,
  };
}

export function resolveRerankConfig(settings: RerankSettings): ResolvedRerankConfig {
  const protocol = settings.protocol ?? 'custom';
  if (!(RERANK_PROTOCOLS as readonly string[]).includes(protocol)) {
    throw new Error(`ASSET_RETRIEVAL_CONFIG: rerank.protocol 必须是 ${RERANK_PROTOCOLS.join(' / ')}`);
  }
  const endpoint = settings.endpoint.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(endpoint)) {
    throw new Error('ASSET_RETRIEVAL_CONFIG: rerank.endpoint 必须是 http(s) URL');
  }
  const model = settings.model?.trim() || undefined;
  if (protocol === 'cohere-compatible' && !model) {
    throw new Error('ASSET_RETRIEVAL_CONFIG: cohere-compatible 协议必须指定 rerank.model');
  }
  const timeoutMs = settings.timeoutMs ?? DEFAULT_RETRIEVAL_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error('ASSET_RETRIEVAL_CONFIG: rerank.timeoutMs 必须是正整数');
  }
  return {
    protocol,
    endpoint,
    ...(model ? { model } : {}),
    ...(settings.credentialRef?.trim() ? { credentialRef: settings.credentialRef.trim() } : {}),
    timeoutMs,
    allowSelfSignedTls: settings.allowSelfSignedTls === true,
  };
}

/**
 * Exact M6-compatible generation fingerprint (`sha256(protocol|endpoint|model)`).
 */
export function embeddingModelFingerprint(config: Pick<ResolvedEmbeddingConfig, 'protocol' | 'endpoint' | 'model'>): string {
  return createHash('sha256').update(`${config.protocol}|${config.endpoint}|${config.model ?? ''}`).digest('hex');
}

export function l2Norm(vector: readonly number[]): number {
  let sum = 0;
  for (const v of vector) sum += v * v;
  return Math.sqrt(sum);
}

export function l2Normalize(vector: readonly number[]): number[] {
  const norm = l2Norm(vector);
  if (norm === 0 || !Number.isFinite(norm)) return [...vector];
  return vector.map((v) => v / norm);
}

export function dotProduct(left: readonly number[], right: readonly number[]): number {
  let sum = 0;
  const len = Math.min(left.length, right.length);
  for (let i = 0; i < len; i += 1) sum += left[i]! * right[i]!;
  return sum;
}

/** Reciprocal Rank Fusion over one or more ordered candidate ID lists. */
export function rrfFuse(rankings: readonly (readonly string[])[], k = 60): Map<string, number> {
  const scores = new Map<string, number>();
  const denomBase = Math.max(1, k);
  for (const list of rankings) {
    for (let rank = 0; rank < list.length; rank += 1) {
      const id = list[rank]!;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (denomBase + rank + 1));
    }
  }
  return scores;
}

function postJson(params: {
  readonly url: string;
  readonly body: unknown;
  readonly bearer?: string;
  readonly timeoutMs: number;
  readonly allowSelfSignedTls?: boolean;
  readonly signal?: AbortSignal;
}): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(params.url);
    } catch {
      reject(new Error(`ASSET_RETRIEVAL_UNAVAILABLE: 无效地址 ${params.url}`));
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error(`ASSET_RETRIEVAL_UNAVAILABLE: 不支持的协议 ${parsed.protocol}`));
      return;
    }
    const payload = Buffer.from(JSON.stringify(params.body), 'utf8');
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
      'content-length': String(payload.length),
      ...(params.bearer ? { authorization: `Bearer ${params.bearer}` } : {}),
    };
    const req = (parsed.protocol === 'https:' ? https.request : http.request)(parsed, {
      method: 'POST',
      headers,
      rejectUnauthorized: !params.allowSelfSignedTls,
    });
    let settled = false;
    const done = (err?: Error, value?: { status: number; json: unknown }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value!);
    };
    const timer = setTimeout(() => {
      req.destroy(new Error(`ASSET_RETRIEVAL_UNAVAILABLE: 请求超时（${params.timeoutMs}ms）`));
    }, params.timeoutMs);
    const onAbort = () => {
      const err = new Error('AbortError');
      err.name = 'AbortError';
      req.destroy(err);
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });
    if (params.signal?.aborted) {
      onAbort();
      return;
    }
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          res.destroy();
          done(new Error('ASSET_RETRIEVAL_FAILED: 检索引擎响应超过 64MB 上限'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          done(new Error(`ASSET_RETRIEVAL_FAILED: 非合法 JSON 响应（HTTP ${res.statusCode ?? 0}）`));
          return;
        }
        done(undefined, { status: res.statusCode ?? 0, json });
      });
      res.on('error', (err) => done(new Error(`ASSET_RETRIEVAL_UNAVAILABLE: ${err.message}`)));
    });
    req.on('error', (err) => {
      if (err.name === 'AbortError') done(err);
      else done(new Error(err.message.startsWith('ASSET_RETRIEVAL_') ? err.message : `ASSET_RETRIEVAL_UNAVAILABLE: ${err.message}`));
    });
    req.end(payload);
  });
}

function assertVectorMatrix(value: unknown, expectedCount: number): number[][] {
  if (!Array.isArray(value) || value.length !== expectedCount) {
    throw new Error('ASSET_RETRIEVAL_FAILED: embedding 返回条数与输入不一致');
  }
  for (const vec of value) {
    if (!Array.isArray(vec) || vec.length === 0 || vec.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new Error('ASSET_RETRIEVAL_FAILED: embedding 向量包含非法数值');
    }
  }
  return value as number[][];
}

export class EmbeddingClient {
  constructor(private readonly resolveCredential?: CredentialResolver) {}

  async embed(config: ResolvedEmbeddingConfig, inputs: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    if (inputs.length === 0) return [];
    const vectors: number[][] = [];
    let dims = -1;
    const bearer = config.credentialRef && this.resolveCredential
      ? await this.resolveCredential(config.credentialRef)
      : undefined;

    for (let offset = 0; offset < inputs.length; offset += EMBEDDING_BATCH_SIZE) {
      signal?.throwIfAborted();
      const batch = inputs.slice(offset, offset + EMBEDDING_BATCH_SIZE);
      let batchVectors: number[][];
      if (config.protocol === 'custom') {
        const { status, json } = await postJson({
          url: `${config.endpoint}/embed`,
          body: { input: [...batch] },
          bearer,
          timeoutMs: config.timeoutMs,
          allowSelfSignedTls: config.allowSelfSignedTls,
          signal,
        });
        if (status < 200 || status >= 300) {
          throw new Error(`ASSET_RETRIEVAL_FAILED: embedding HTTP ${status}`);
        }
        batchVectors = assertVectorMatrix((json as { embeddings?: unknown } | null)?.embeddings, batch.length);
      } else {
        const { status, json } = await postJson({
          url: `${config.endpoint}/embeddings`,
          body: { model: config.model, input: [...batch] },
          bearer,
          timeoutMs: config.timeoutMs,
          allowSelfSignedTls: config.allowSelfSignedTls,
          signal,
        });
        if (status < 200 || status >= 300) {
          throw new Error(`ASSET_RETRIEVAL_FAILED: embedding HTTP ${status}`);
        }
        const data = (json as { data?: unknown } | null)?.data;
        if (!Array.isArray(data) || data.length !== batch.length) {
          throw new Error('ASSET_RETRIEVAL_FAILED: openai-compatible embedding data 数量不匹配');
        }
        const indexed = data.map((item, pos) => {
          const rec = (item ?? {}) as { index?: unknown; embedding?: unknown };
          const index = typeof rec.index === 'number' && Number.isInteger(rec.index) ? rec.index : pos;
          return { index, embedding: rec.embedding };
        });
        indexed.sort((a, b) => a.index - b.index);
        batchVectors = assertVectorMatrix(indexed.map((r) => r.embedding), batch.length);
      }
      for (const vec of batchVectors) {
        if (dims === -1) dims = vec.length;
        else if (vec.length !== dims) {
          throw new Error(`ASSET_RETRIEVAL_FAILED: embedding 维度不一致（${dims} vs ${vec.length}）`);
        }
        vectors.push(vec);
      }
    }
    return vectors;
  }
}

export class RerankClient {
  constructor(private readonly resolveCredential?: CredentialResolver) {}

  async rerank(
    config: ResolvedRerankConfig,
    query: string,
    documents: readonly string[],
    topN?: number,
    signal?: AbortSignal,
  ): Promise<number[]> {
    if (documents.length === 0) return [];
    const bearer = config.credentialRef && this.resolveCredential
      ? await this.resolveCredential(config.credentialRef)
      : undefined;
    const { status, json } = await postJson({
      url: `${config.endpoint}/rerank`,
      body: {
        ...(config.protocol === 'cohere-compatible' && config.model ? { model: config.model } : {}),
        query,
        documents: [...documents],
        ...(topN !== undefined ? { topN, top_n: topN } : {}),
      },
      bearer,
      timeoutMs: config.timeoutMs,
      allowSelfSignedTls: config.allowSelfSignedTls,
      signal,
    });
    if (status < 200 || status >= 300) {
      throw new Error(`ASSET_RETRIEVAL_FAILED: rerank HTTP ${status}`);
    }
    const obj = json as { scores?: unknown; results?: unknown } | null;
    if (Array.isArray(obj?.scores) && obj.scores.length === documents.length) {
      const scores = obj.scores;
      if (scores.every((s) => typeof s === 'number' && Number.isFinite(s))) return scores as number[];
    }
    // Support standard Cohere/vLLM/Xinference `{ results: [{ index, relevance_score }] }` shape too.
    if (Array.isArray(obj?.results)) {
      const scores = new Array<number>(documents.length).fill(Number.NEGATIVE_INFINITY);
      for (const entry of obj.results) {
        const rec = entry as { index?: unknown; relevance_score?: unknown; score?: unknown } | null;
        const idx = typeof rec?.index === 'number' && Number.isInteger(rec.index) ? rec.index : -1;
        const val = typeof rec?.relevance_score === 'number'
          ? rec.relevance_score
          : typeof rec?.score === 'number'
            ? rec.score
            : Number.NaN;
        if (idx >= 0 && idx < documents.length && Number.isFinite(val)) {
          scores[idx] = val;
        }
      }
      if (scores.some((s) => Number.isFinite(s))) {
        return scores.map((s) => (Number.isFinite(s) ? s : -1e9));
      }
    }
    throw new Error('ASSET_RETRIEVAL_FAILED: rerank 响应格式不符（需返回 scores 或 results）');
  }
}
