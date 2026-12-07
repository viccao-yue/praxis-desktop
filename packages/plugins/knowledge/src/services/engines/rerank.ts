/**
 * Rerank engine adapter (D17 / P1-13, KB-05; plan §3.3).
 *
 * `POST {endpoint}/rerank` `{ query, documents, topN? }` → `{ scores }`.
 *
 * Deliberate contract difference from the embedding adapter (issue-006): a
 * rerank service that is UNREACHABLE maps to `KB_RETRIEVAL_FAILED`, not
 * `KB_RETRIEVAL_UNAVAILABLE` — a rerank outage must fail the search loud
 * rather than being read as "the retrieval kernel is not configured". There
 * is no silent drop to the pre-rerank order and no BM25 fallback anywhere.
 *
 * The returned scores carry NO semantic weight in the citation output: the
 * retrieval layer uses them only to REORDER (and cut to topK); citation
 * `score` keeps its fused/normalized value (contract: rerank does not rewrite
 * scores).
 */
import { KbError } from '../../domain/values.js';
import { assertRetrievalOk, retrievalRequest } from './http.js';

/** Default per-request timeout (ms), aligned with the embedding default. */
export const DEFAULT_RERANK_TIMEOUT_MS = 30_000;

/** Rerank protocols: `custom` = `{query,documents,topN?}`; `cohere-compatible` adds `model`. */
export const RERANK_PROTOCOLS = Object.freeze(['custom', 'cohere-compatible'] as const);
export type RerankProtocol = typeof RERANK_PROTOCOLS[number];

/** Rerank settings as carried by `RetrievalConfig`. */
export interface RerankSettings {
  /** Protocol dialect; omitted = `custom` (the pre-protocol contract). */
  readonly protocol?: RerankProtocol;
  /** Base URL without a trailing slash (normalized by `resolveRerankConfig`). */
  readonly endpoint: string;
  /** Model name; required by `cohere-compatible`, carried in the request body. */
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

export function resolveRerankConfig(settings: RerankSettings): ResolvedRerankConfig {
  const protocol = settings.protocol ?? 'custom';
  if (!(RERANK_PROTOCOLS as readonly string[]).includes(protocol)) {
    throw new KbError('KB_PARSE_FAILED', 'rerank 配置非法：protocol 必须是 custom 或 cohere-compatible。', { field: 'rerank.protocol' });
  }
  const endpoint = settings.endpoint.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(endpoint)) {
    throw new KbError('KB_PARSE_FAILED', 'rerank 配置非法：endpoint 必须是 http(s) URL。', { field: 'rerank.endpoint' });
  }
  if (settings.timeoutMs !== undefined && (!Number.isInteger(settings.timeoutMs) || settings.timeoutMs <= 0)) {
    throw new KbError('KB_PARSE_FAILED', 'rerank 配置非法：timeoutMs 必须是正整数。', { field: 'rerank.timeoutMs' });
  }
  const model = settings.model?.trim() || undefined;
  if (protocol === 'cohere-compatible' && model === undefined) {
    throw new KbError('KB_PARSE_FAILED', 'rerank 配置非法：cohere-compatible 协议必须配置模型名。', { field: 'rerank.model' });
  }
  return {
    protocol,
    endpoint,
    ...(model === undefined ? {} : { model }),
    ...(settings.credentialRef === undefined ? {} : { credentialRef: settings.credentialRef }),
    timeoutMs: settings.timeoutMs ?? DEFAULT_RERANK_TIMEOUT_MS,
    allowSelfSignedTls: settings.allowSelfSignedTls === true,
  };
}

export class RerankClient {
  constructor(private readonly resolveCredential?: (credentialRef: string) => Promise<string | undefined>) {}

  /**
   * Score `documents` against `query`. Returns exactly one finite score per
   * document, in the input order.
   */
  async rerank(
    config: ResolvedRerankConfig,
    query: string,
    documents: readonly string[],
    topN: number | undefined,
    signal?: AbortSignal,
  ): Promise<number[]> {
    if (documents.length === 0) return [];
    const bearer =
      config.credentialRef !== undefined && this.resolveCredential !== undefined
        ? await this.resolveCredential(config.credentialRef)
        : undefined;
    let scores: unknown;
    try {
      const { status, json } = await retrievalRequest({
        method: 'POST',
        url: `${config.endpoint}/rerank`,
        body: {
          ...(config.protocol === 'cohere-compatible' && config.model !== undefined ? { model: config.model } : {}),
          query,
          documents: [...documents],
          ...(topN === undefined ? {} : { topN }),
        },
        ...(bearer === undefined ? {} : { bearer }),
        signal,
        timeoutMs: config.timeoutMs,
        allowSelfSignedTls: config.allowSelfSignedTls,
      });
      assertRetrievalOk(status, json, 'rerank 调用');
      scores = (json as { scores?: unknown } | null)?.scores;
    } catch (error) {
      // The contract split: an unreachable rerank endpoint is a FAILED engine
      // call, not an UNAVAILABLE kernel (no fallback either way).
      if (error instanceof KbError && error.code === 'KB_RETRIEVAL_UNAVAILABLE') {
        throw new KbError('KB_RETRIEVAL_FAILED', `rerank 服务不可达（按契约映射为 KB_RETRIEVAL_FAILED）：${error.message}`, { cause: error.message });
      }
      throw error;
    }
    if (!Array.isArray(scores) || scores.length !== documents.length || scores.some((score) => typeof score !== 'number' || !Number.isFinite(score))) {
      throw new KbError('KB_RETRIEVAL_FAILED', 'rerank 响应形状不符：scores 必须是与 documents 等长的有限数值数组。', {
        expectedCount: documents.length,
        received: Array.isArray(scores) ? scores.length : typeof scores,
      });
    }
    return scores;
  }
}
