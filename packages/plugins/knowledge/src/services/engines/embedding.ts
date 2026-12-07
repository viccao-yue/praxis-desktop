/**
 * Embedding engine adapter (D17 / P1-13, KB-05; plan §3.3).
 *
 * Thin adapter over the two 0.1 protocols, mirroring the OCR plugin's engine
 * adapters (live config, per-call credential resolution, loud failure):
 *
 *   - `custom`             → `POST {endpoint}/embed` `{ input }` → `{ embeddings }`
 *   - `openai-compatible`  → `POST {endpoint}/embeddings` `{ model, input }` → `{ data: [{ index, embedding }] }`
 *
 * Inputs are batched (64 per request). Response validation is strict: matrix
 * shape, count match and finite values — any violation is
 * `KB_RETRIEVAL_FAILED` (a malformed response is an engine fault, not an
 * availability fault). Callers L2-normalize vectors through `l2Normalize` so
 * a plain dot product IS the cosine similarity.
 *
 * `embeddingModelFingerprint` is the generation key (KB-05): vectors written
 * under a different protocol/endpoint/model are a different GENERATION; the
 * retrieval layer refuses to mix them (`KB_RETRIEVAL_UNAVAILABLE`, no BM25
 * fallback) and demands an explicit per-document rebuild.
 */
import { createHash } from 'node:crypto';
import { KbError } from '../../domain/values.js';
import { assertRetrievalOk, retrievalRequest } from './http.js';

export const EMBEDDING_PROTOCOLS = Object.freeze(['custom', 'openai-compatible'] as const);
export type EmbeddingProtocol = (typeof EMBEDDING_PROTOCOLS)[number];

/** Default per-request timeout (ms), aligned with the OCR engine default. */
export const DEFAULT_EMBEDDING_TIMEOUT_MS = 30_000;
/** Inputs per embedding request. */
export const EMBEDDING_BATCH_SIZE = 64;

/** Embedding settings as carried by `RetrievalConfig` (KB-06 wires the page; tests inject directly). */
export interface EmbeddingSettings {
  readonly protocol: EmbeddingProtocol;
  /** Base URL without a trailing slash (normalized by `resolveEmbeddingConfig`). */
  readonly endpoint: string;
  /** Required for `openai-compatible`; ignored by `custom`. */
  readonly model?: string;
  /** Credential-domain reference resolved fresh per call (never an inline key). */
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

/**
 * Loud settings validation (mirrors `resolveOcrEngineConfig`): a malformed
 * configuration fails with `KB_PARSE_FAILED` + `details.field` instead of
 * surfacing later as an unexplained engine fault.
 */
export function resolveEmbeddingConfig(settings: EmbeddingSettings): ResolvedEmbeddingConfig {
  const field = 'embedding';
  if (typeof settings.protocol !== 'string' || !(EMBEDDING_PROTOCOLS as readonly string[]).includes(settings.protocol)) {
    throw new KbError('KB_PARSE_FAILED', `embedding 配置非法：protocol 必须是 ${EMBEDDING_PROTOCOLS.join(' / ')} 之一。`, { field: `${field}.protocol` });
  }
  const endpoint = settings.endpoint.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(endpoint)) {
    throw new KbError('KB_PARSE_FAILED', 'embedding 配置非法：endpoint 必须是 http(s) URL。', { field: `${field}.endpoint` });
  }
  if (settings.protocol === 'openai-compatible' && (typeof settings.model !== 'string' || !settings.model.trim())) {
    throw new KbError('KB_PARSE_FAILED', 'embedding 配置非法：openai-compatible 协议必须提供 model。', { field: `${field}.model` });
  }
  if (settings.timeoutMs !== undefined && (!Number.isInteger(settings.timeoutMs) || settings.timeoutMs <= 0)) {
    throw new KbError('KB_PARSE_FAILED', 'embedding 配置非法：timeoutMs 必须是正整数。', { field: `${field}.timeoutMs` });
  }
  return {
    protocol: settings.protocol,
    endpoint,
    ...(settings.model === undefined ? {} : { model: settings.model }),
    ...(settings.credentialRef === undefined ? {} : { credentialRef: settings.credentialRef }),
    timeoutMs: settings.timeoutMs ?? DEFAULT_EMBEDDING_TIMEOUT_MS,
    allowSelfSignedTls: settings.allowSelfSignedTls === true,
  };
}

/**
 * The vector generation key: sha256 over `protocol|endpoint|model`. Endpoint
 * changes are generation changes too (a different deployment may embed
 * differently even under the same model name).
 */
export function embeddingModelFingerprint(config: Pick<ResolvedEmbeddingConfig, 'protocol' | 'endpoint' | 'model'>): string {
  return createHash('sha256').update(`${config.protocol}|${config.endpoint}|${config.model ?? ''}`).digest('hex');
}

/**
 * L2-normalize in place-free: the returned array is a NEW normalized vector.
 * A zero (or non-finite-norm) vector is returned as a copy unchanged — callers
 * detect the zero case via the norm and handle it explicitly (query: empty
 * vector ranking; document: stored as-is, harmless at score time).
 */
export function l2Normalize(vector: readonly number[]): number[] {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const norm = Math.sqrt(sum);
  if (norm === 0 || !Number.isFinite(norm)) return [...vector];
  return vector.map((value) => value / norm);
}

/** Euclidean norm of a vector (the zero check the query path needs). */
export function l2Norm(vector: readonly number[]): number {
  let sum = 0;
  for (const value of vector) sum += value * value;
  return Math.sqrt(sum);
}

/** Plain dot product — cosine because both operands are L2-normalized. */
export function dotProduct(left: readonly number[], right: readonly number[]): number {
  let sum = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) sum += left[index] * right[index];
  return sum;
}

function failed(message: string, details: Readonly<Record<string, unknown>> = {}): KbError {
  return new KbError('KB_RETRIEVAL_FAILED', message, details);
}

/** Strict response-matrix validation: shape, count and finite values. */
function assertVectorMatrix(value: unknown, expectedCount: number, what: string): number[][] {
  if (!Array.isArray(value) || value.length !== expectedCount) {
    throw failed(`${what}响应形状不符：embeddings 数量与输入数量不一致。`, { expectedCount, received: Array.isArray(value) ? value.length : typeof value });
  }
  for (const vector of value) {
    if (
      !Array.isArray(vector) ||
      vector.length === 0 ||
      vector.some((component) => typeof component !== 'number' || !Number.isFinite(component))
    ) {
      throw failed(`${what}响应形状不符：embedding 向量必须是非空有限数值数组。`);
    }
  }
  return value;
}

/**
 * Embedding client: batches inputs and adapts the two protocols. The bearer
 * token is resolved fresh per call through the injected credential resolver —
 * credentials never live in the config or the logs.
 */
export class EmbeddingClient {
  constructor(private readonly resolveCredential?: (credentialRef: string) => Promise<string | undefined>) {}

  /** Embed every input; the result preserves input order. Cross-batch dims must agree. */
  async embed(config: ResolvedEmbeddingConfig, inputs: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    if (inputs.length === 0) return [];
    const vectors: number[][] = [];
    let dims = -1;
    for (let offset = 0; offset < inputs.length; offset += EMBEDDING_BATCH_SIZE) {
      signal?.throwIfAborted();
      const batch = inputs.slice(offset, offset + EMBEDDING_BATCH_SIZE);
      const batchVectors = await this.embedBatch(config, batch, signal);
      for (const vector of batchVectors) {
        if (dims === -1) dims = vector.length;
        else if (vector.length !== dims) {
          throw failed('embedding 响应维度不一致：同一批输入返回了不同 dims。', { expected: dims, received: vector.length });
        }
        vectors.push(vector);
      }
    }
    return vectors;
  }

  private async embedBatch(config: ResolvedEmbeddingConfig, batch: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    const bearer =
      config.credentialRef !== undefined && this.resolveCredential !== undefined
        ? await this.resolveCredential(config.credentialRef)
        : undefined;
    if (config.protocol === 'custom') {
      const { status, json } = await retrievalRequest({
        method: 'POST',
        url: `${config.endpoint}/embed`,
        body: { input: [...batch] },
        ...(bearer === undefined ? {} : { bearer }),
        signal,
        timeoutMs: config.timeoutMs,
        allowSelfSignedTls: config.allowSelfSignedTls,
      });
      assertRetrievalOk(status, json, 'embedding 调用');
      const embeddings = (json as { embeddings?: unknown } | null)?.embeddings;
      return assertVectorMatrix(embeddings, batch.length, 'embedding');
    }
    const { status, json } = await retrievalRequest({
      method: 'POST',
      url: `${config.endpoint}/embeddings`,
      body: { model: config.model, input: [...batch] },
      ...(bearer === undefined ? {} : { bearer }),
      signal,
      timeoutMs: config.timeoutMs,
      allowSelfSignedTls: config.allowSelfSignedTls,
    });
    assertRetrievalOk(status, json, 'embedding 调用');
    const data = (json as { data?: unknown } | null)?.data;
    if (!Array.isArray(data) || data.length !== batch.length) {
      throw failed('embedding 响应形状不符：openai data 数量与输入数量不一致。', { expectedCount: batch.length, received: Array.isArray(data) ? data.length : typeof data });
    }
    // Honor the declared index when present; otherwise the response order is
    // the input order.
    const indexed = data.map((item, position) => {
      const record = (item ?? {}) as { index?: unknown; embedding?: unknown };
      const index = typeof record.index === 'number' && Number.isInteger(record.index) ? record.index : position;
      return { index, embedding: record.embedding };
    });
    indexed.sort((left, right) => left.index - right.index);
    return assertVectorMatrix(indexed.map((item) => item.embedding), batch.length, 'embedding');
  }
}
