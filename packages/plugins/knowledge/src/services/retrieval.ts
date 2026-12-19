/**
 * Retrieval service.
 *
 * Hybrid ranking over one knowledge base's chunks:
 *
 *   1. BM25 leg — always computed over the in-memory index rebuilt from
 *      `KbChunk` (the rebuildable source of truth) through
 *      `kbChunkIndexText`, with an LRU handle map (16 KBs) + per-KB build
 *      lock + generation-based invalidation.
 *   2. Vector leg — only when the rule enables `indexing.vector`. The store
 *      must be uniform in generation (`modelFingerprint` + dims) and match
 *      the LIVE config (re-read on every call — no captured settings, the
 *      OCR dispatcher precedent); any mismatch is a loud
 *      `KB_RETRIEVAL_UNAVAILABLE`.
 *
 * NO BM25 FALLBACK: a missing embedding config on a
 * vector-enabled base fails the search even when zero vectors are stored —
 * boundary order is (config missing → UNAVAILABLE) BEFORE (empty store →
 * empty vector leg). The "empty store → empty vector leg" boundary only
 * applies once the config exists.
 *
 * Fusion: Reciprocal Rank Fusion over at most two rankings,
 * `score(d) = Σ 1/(60 + rank_r(d))` (rank starts at 1), candidate pool
 * `M = max(topK*4, 20)` capped at 200. A chunk hit by both legs accumulates
 * once per leg. Rerank (optional) REORDERS the fused top and cuts to topK —
 * it never rewrites `citation.score`.
 *
 * Citation scores (contract semantics, see KbCitation.score): BM25-only
 * bases return the result-set-max-normalized BM25 score in [0,1];
 * vector-enabled bases return the RRF fused score (upper bound 2/(60+1)).
 */
import type { KnowledgeTable } from '../storage/shared-store.js';
import type { ActorContext } from 'workdsh-contracts';
import type { IngestRule, KbCitation, KbQuery } from 'workdsh-contracts/knowledge';
import { assertActorContext, KbError } from '../domain/values.js';
import { kbChunkIndexText } from './chunking.js';
import {
  Bm25Index,
  type Bm25Doc,
} from './engines/bm25.js';
import {
  EmbeddingClient,
  dotProduct,
  embeddingModelFingerprint,
  l2Normalize,
  l2Norm,
  resolveEmbeddingConfig,
  type EmbeddingSettings,
} from './engines/embedding.js';
import { RerankClient, resolveRerankConfig, type RerankSettings } from './engines/rerank.js';
import { documentKey, chunkKey, vectorKey, type IngestRuleRecord, type KbChunkRecord, type KbDocumentRecord, type KbVectorRecord, type KnowledgeBaseRecord } from '../storage/domain.js';

/** Reciprocal Rank Fusion constant. */
export const RRF_K = 60;
/** Candidate pool: M = max(topK * POOL_FACTOR, POOL_MIN), capped at POOL_CAP. */
export const POOL_FACTOR = 4;
export const POOL_MIN = 20;
export const POOL_CAP = 200;
/**
 * Per-KB stored-vector ceiling (plan §13; the EMFILE probe evidence keeps the
 * final value open — see docs/evidence/knowledge-probe.md). Injectable at the
 * deps/config level so the failure path is testable without 20k rows; the
 * shipped default stays 20,000.
 */
export const VECTOR_TOTAL_LIMIT = 20_000;
/** LRU capacity for per-KB BM25 index handles. */
export const INDEX_LRU_LIMIT = 16;
/** KbQuery.topK default / ceiling (contract §KbQuery). */
export const DEFAULT_TOP_K = 8;
export const MAX_TOP_K = 50;

/** Live retrieval configuration (re-read on every use; KB-06 wires settings into it). */
export interface RetrievalConfig {
  readonly embedding?: EmbeddingSettings;
  readonly rerank?: RerankSettings;
  /** Injectable per-KB vector ceiling (test/deferral calibration; default VECTOR_TOTAL_LIMIT). */
  readonly vectorTotalLimit?: number;
}

export interface RetrievalTables {
  readonly documents: KnowledgeTable<string, KbDocumentRecord>;
  readonly chunks: KnowledgeTable<string, KbChunkRecord>;
  readonly vectors: KnowledgeTable<string, KbVectorRecord>;
}

export interface RetrievalDeps {
  readonly tables: RetrievalTables;
  /** Live config accessor — invoked on EVERY use, never captured. */
  readonly config: () => RetrievalConfig;
  /** Credential-domain resolver (KB-06 wires ctx.credentials; tests may omit). */
  readonly resolveCredential?: (credentialRef: string) => Promise<string | undefined>;
  /** Boundary-⑤ audit hook: a stored vector without its chunk row. */
  readonly auditOrphanVector?: (actor: ActorContext, info: { readonly kbId: string; readonly chunkId: string; readonly reason: string }) => Promise<void> | void;
  /** Injectable clock (ms); tests fix it. */
  readonly now?: () => number;
}

interface IndexHandle {
  readonly index: Bm25Index;
}

/**
 * Pre-scanned vector-store state, handed to `indexDocumentVectors` so the
 * ingest run pays ONE scan of the kb's vectors instead of three: `hadVectors`
 * is the explicit-rebuild flag (this document HAD vectors before the run
 * dropped them) and `remaining` is the kb's surviving store AFTER the drop.
 */
export interface PriorVectorState {
  readonly hadVectors: boolean;
  readonly remaining: readonly KbVectorRecord[];
}

/**
 * The KB-05 retrieval engine surface. The manager owns authorization/audit;
 * this class owns ranking, the vector store semantics and the index handles.
 */
export class RetrievalService {
  private readonly embeddingClient: EmbeddingClient;
  private readonly rerankClient: RerankClient;
  /** kbId → BM25 index handle, LRU-touched on use. */
  private readonly handles = new Map<string, IndexHandle>();
  /** kbId → invalidation generation (bumped by `invalidateIndex`). */
  private readonly generations = new Map<string, number>();
  /** Per-KB in-flight index builds (single-build lock). */
  private readonly builds = new Map<string, Promise<Bm25Index>>();

  constructor(private readonly deps: RetrievalDeps) {
    this.embeddingClient = new EmbeddingClient(deps.resolveCredential);
    this.rerankClient = new RerankClient(deps.resolveCredential);
  }

  /** Drop all in-memory index handles (registered as a ctx.effect by the manager). */
  dispose(): void {
    this.handles.clear();
    this.builds.clear();
  }

  /** Bump the kb's invalidation generation and drop any installed handle. */
  invalidateIndex(kbId: string): void {
    this.generations.set(kbId, (this.generations.get(kbId) ?? 0) + 1);
    this.handles.delete(kbId);
  }

  // ------------------------------------------------------------------ search

  async search(actor: ActorContext, base: KnowledgeBaseRecord, rule: IngestRuleRecord, query: KbQuery, signal?: AbortSignal): Promise<readonly KbCitation[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    if (typeof query.text !== 'string' || !query.text.trim()) {
      throw new KbError('KB_PARSE_FAILED', '检索词不能为空。', { field: 'text' });
    }
    const topK = query.topK ?? DEFAULT_TOP_K;
    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
      throw new KbError('KB_PARSE_FAILED', `topK 必须是 [1, ${MAX_TOP_K}] 内的整数。`, { field: 'topK' });
    }
    // Candidate pool M: both legs are cut to M before fusion.
    const poolSize = Math.min(Math.max(topK * POOL_FACTOR, POOL_MIN), POOL_CAP);

    // 元数据过滤门：query.metadata 全键精确匹配的文档才留在候选
    // 集；命中元数据的文本检索也叠加元数据命中排名（见 metaRanking）。
    const metadataFilter = query.metadata;
    const metadataAllowed =
      metadataFilter === undefined
        ? undefined
        : new Set(
            [...this.deps.tables.documents.entries()].map(([, doc]) => doc)
              .filter(
                (doc) =>
                  doc.kbId === base.id &&
                  Object.entries(metadataFilter).every(([key, value]) => doc.metadata?.[key] === value),
              )
              .map((doc) => doc.id),
          );

    const index = await this.ensureIndex(base.id);
    const bm25Hits = metadataAllowed === undefined
      ? index.search(query.text, poolSize)
      : index.search(query.text, poolSize).filter((hit) => {
          const chunk = this.deps.tables.chunks.get(hit.chunkId);
          return chunk !== undefined && metadataAllowed.has(chunk.documentId);
        });
    const maxBm25 = bm25Hits.length > 0 ? bm25Hits[0].score : 0;
    const config = this.deps.config();

    // 元数据文本命中：任一元数据值含检索词（大小写不敏感）的
    // ready 文档进入一条文档级排名，按 RRF 并入综合分——正文不含关键词但
    // 标签命中的文档也能被检索到。
    const metadataTextRanking = (): string[] => {
      const needle = query.text.trim().toLowerCase();
      if (needle === '') return [];
      const ranked: string[] = [];
      for (const [, doc] of this.deps.tables.documents.entries()) {
        if (doc.kbId !== base.id || doc.status !== 'ready') continue;
        if (metadataAllowed !== undefined && !metadataAllowed.has(doc.id)) continue;
        const hit = Object.values(doc.metadata ?? {}).some((value) => value.toLowerCase().includes(needle));
        if (!hit) continue;
        for (const [, chunk] of this.deps.tables.chunks.entries()) {
          if (chunk.documentId === doc.id && chunk.kbId === base.id) ranked.push(chunk.id);
          if (ranked.length >= poolSize) break;
        }
        if (ranked.length >= poolSize) break;
      }
      return ranked;
    };

    let scores: Map<string, number>;
    if (!rule.indexing.vector) {
      // BM25-only: result-set-max-normalized scores in [0,1] — the contract's
      // "BM25-only citation score" semantics. No RRF distortion of a single leg.
      scores = new Map(bm25Hits.map((hit) => [hit.chunkId, maxBm25 > 0 ? hit.score / maxBm25 : 0]));
    } else {
      // Boundary order: a missing embedding config fails BEFORE the empty-store
      // check (no BM25 fallback, even with zero vectors stored).
      if (!config.embedding) {
        throw new KbError('KB_RETRIEVAL_UNAVAILABLE', '该库开启向量索引但 embedding 未配置；检索不可用（无 BM25 回退）。', { field: 'embedding' });
      }
      const embedding = resolveEmbeddingConfig(config.embedding);
      const fingerprint = embeddingModelFingerprint(embedding);
      const stored = this.loadKbVectors(base.id);

      let vectorRanking: string[] = [];
      if (stored.length > 0) {
        // Generation gate: the whole store must share ONE generation that
        // matches the live config; otherwise the search fails loud and the
        // fix is an explicit per-document retry rebuild (no silent mixing).
        const referenceDims = stored[0].dims;
        const mixed = stored.some((record) => record.modelFingerprint !== fingerprint || record.dims !== referenceDims);
        if (mixed) {
          throw new KbError(
            'KB_RETRIEVAL_UNAVAILABLE',
            '库存向量与当前 embedding 配置的代际（模型指纹/维度）不一致；请对相关文档执行重试以重建向量（无 BM25 回退）。',
            { kbId: base.id, expectedFingerprint: fingerprint },
          );
        }
        const [queryVector] = await this.embeddingClient.embed(embedding, [query.text], signal);
        // A silent dimension change is a generation change: an engine that keeps
        // the same protocol/endpoint/model but changes its output length would
        // otherwise be scored by `dotProduct`'s silent `min` truncation — a
        // wrong-order result that looks healthy. Fail loud instead (no fallback).
        if (queryVector.length !== referenceDims) {
          throw new KbError(
            'KB_RETRIEVAL_UNAVAILABLE',
            `查询向量维度（${queryVector.length}）与库存向量维度（${referenceDims}）不一致；请对相关文档执行重试以重建向量（无 BM25 回退）。`,
            { kbId: base.id, expectedDims: referenceDims, receivedDims: queryVector.length, expectedFingerprint: fingerprint },
          );
        }
        // A zero-norm query ranks nothing on the vector leg (boundary ②'s
        // degenerate form) — the BM25 leg still stands.
        if (l2Norm(queryVector) > 0) {
          const normalizedQuery = l2Normalize(queryVector);
          // 元数据过滤门：向量腿同样只留过滤后文档的 chunk。
          const readyDocs = new Set(
            [...this.readyDocumentIds(base.id)].filter((docId) => metadataAllowed === undefined || metadataAllowed.has(docId)),
          );
          const scored: { chunkId: string; score: number }[] = [];
          for (const record of stored) {
            const chunk = this.deps.tables.chunks.get(chunkKey(record.chunkId));
            if (!chunk || chunk.kbId !== base.id) {
              // Boundary ⑤: vector without its chunk row — skip loud via audit.
              await this.deps.auditOrphanVector?.(actor, { kbId: base.id, chunkId: record.chunkId, reason: 'vector 无对应 chunk 记录' });
              continue;
            }
            if (!readyDocs.has(chunk.documentId)) continue; // mid-rebuild doc: not searchable yet
            // Zero similarity never enters the vector ranking — mirrors the BM25
            // inverted index, which only contains documents that actually hit.
            const score = dotProduct(normalizedQuery, record.vector);
            if (score > 0) scored.push({ chunkId: record.chunkId, score });
          }
          scored.sort((left, right) =>
            right.score - left.score || (left.chunkId < right.chunkId ? -1 : left.chunkId > right.chunkId ? 1 : 0),
          );
          vectorRanking = scored.slice(0, poolSize).map((entry) => entry.chunkId);
        }
      }

      // RRF fusion over the (at most) two rankings — duplicates accumulate.
      scores = new Map();
      const addRanking = (ranking: readonly string[]) => {
        for (const [position, chunkId] of ranking.entries()) {
          scores.set(chunkId, (scores.get(chunkId) ?? 0) + 1 / (RRF_K + position + 1));
        }
      };
      addRanking(bm25Hits.map((hit) => hit.chunkId));
      addRanking(vectorRanking);
      addRanking(metadataTextRanking());
    }

    // BM25-only 路径同样并入元数据命中排名（RRF 同款配额，仅对未命中的 chunk
    // 追加；向量路径在上面已抛错，不会走到这里）。
    if (!rule.indexing.vector) {
      for (const [position, chunkId] of metadataTextRanking().entries()) {
        if (scores.has(chunkId)) continue;
        scores.set(chunkId, 1 / (RRF_K + position + 1));
      }
    }

    const ordered = [...scores.entries()]
      .sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
      .slice(0, topK);

    // Optional rerank: REORDER + cut only — citation.score keeps its fused /
    // normalized value (contract: rerank never rewrites scores).
    let finalOrder = ordered.map(([chunkId]) => chunkId);
    // The candidate SET is fixed by `ordered` above; rerank only reorders it, so
    // the joined rows are loaded once and reused by both the rerank documents
    // and the citation projection below.
    const rows = this.loadCandidateRows(finalOrder);
    if (config.rerank && finalOrder.length > 1) {
      const rerankConfig = resolveRerankConfig(config.rerank);
      const documents = finalOrder.map((chunkId) => {
        const row = rows.get(chunkId);
        return row ? kbChunkIndexText(row.name, row.chunk) : '';
      });
      if (documents.every((text) => text.length > 0)) {
        const rerankScores = await this.rerankClient.rerank(rerankConfig, query.text, documents, finalOrder.length, signal);
        finalOrder = finalOrder
          .map((chunkId, position) => ({ chunkId, rerankScore: rerankScores[position] }))
          .sort((left, right) =>
            right.rerankScore - left.rerankScore || (left.chunkId < right.chunkId ? -1 : left.chunkId > right.chunkId ? 1 : 0),
          )
          .map((entry) => entry.chunkId);
      }
    }

    return finalOrder.flatMap((chunkId) => {
      const row = rows.get(chunkId);
      const score = scores.get(chunkId);
      if (!row || score === undefined) return [];
      const citation: KbCitation = {
        documentId: row.chunk.documentId,
        assetId: row.assetId,
        revisionId: row.revisionId,
        chunkId,
        name: row.name,
        excerpt: row.chunk.content,
        score,
        ...(row.chunk.contextHeader === undefined || row.chunk.contextHeader === '' ? {} : { location: row.chunk.contextHeader }),
      };
      return [citation];
    });
  }

  // --------------------------------------------------------- vector indexing

  /**
   * Embed and persist one document's chunk vectors (called by the ingest run
   * AFTER its chunks are persisted; old vectors of the SAME document are
   * already deleted by the run). `prior` is the run's single pre-drop scan of
   * the kb's vectors — `hadVectors` drives the explicit-rebuild transition,
   * `remaining` is the surviving store used for the generation gate and the
   * ceiling (no second scan here).
   *
   * Generation policy: if the kb's remaining vectors are uniform and
   * match the live config, proceed. If they mismatch: a document that HAD
   * vectors is allowed through (the explicit per-document retry rebuild
   * transition — the store becomes mixed, and SEARCH fails loud until every
   * document is rebuilt); a document without prior vectors is blocked
   * (`KB_RETRIEVAL_UNAVAILABLE`) so a stray upload cannot silently seed a
   * second generation.
   */
  async indexDocumentVectors(
    base: KnowledgeBaseRecord,
    rule: IngestRuleRecord,
    doc: Pick<KbDocumentRecord, 'id' | 'name'>,
    chunks: readonly KbChunkRecord[],
    prior: PriorVectorState,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!rule.indexing.vector || chunks.length === 0) return;
    const config = this.deps.config();
    if (!config.embedding) {
      throw new KbError('KB_RETRIEVAL_UNAVAILABLE', '该库开启向量索引但 embedding 未配置；无法生成向量（无 BM25 回退）。', { field: 'embedding' });
    }
    const embedding = resolveEmbeddingConfig(config.embedding);
    const fingerprint = embeddingModelFingerprint(embedding);

    const texts = chunks.map((chunk) => kbChunkIndexText(doc.name, chunk));
    const vectors = await this.embeddingClient.embed(embedding, texts, signal);
    const dims = vectors[0].length;

    const stored = prior.remaining;
    const generationMismatch = stored.some((record) => record.modelFingerprint !== fingerprint || record.dims !== dims);
    if (generationMismatch && !prior.hadVectors) {
      throw new KbError(
        'KB_RETRIEVAL_UNAVAILABLE',
        '库存向量与当前 embedding 配置的代际（模型指纹/维度）不一致；已阻止混代写入。请先对既有文档执行重试以重建向量。',
        { kbId: base.id, expectedFingerprint: fingerprint },
      );
    }

    // Per-KB vector ceiling: reuses KB_CHUNK_LIMIT (no new error code), with a
    // message that names the total-volume trigger (vs the per-document chunk
    // limit) — the two triggers must stay distinguishable.
    const limit = config.vectorTotalLimit ?? VECTOR_TOTAL_LIMIT;
    if (stored.length + chunks.length > limit) {
      throw new KbError(
        'KB_CHUNK_LIMIT',
        `单库向量总量将超过上限：已有 ${stored.length} 条，本次新增 ${chunks.length} 条，上限 ${limit}。请精简文档、调大 chunk.size 或移除旧文档后重试。`,
        { limit, existing: stored.length, incoming: chunks.length },
      );
    }

    const createdAt = new Date((this.deps.now ?? Date.now)()).toISOString();
    for (const [position, chunk] of chunks.entries()) {
      const record: KbVectorRecord = {
        chunkId: chunk.id,
        documentId: doc.id,
        kbId: base.id,
        dims,
        modelFingerprint: fingerprint,
        vector: l2Normalize(vectors[position]),
        createdAt,
      };
      await this.deps.tables.vectors.put(vectorKey(chunk.id), record);
    }
  }

  // ---------------------------------------------------------------- internals

  /** All stored vectors of one kb (full scan; no ANN at 0.1). */
  private loadKbVectors(kbId: string): KbVectorRecord[] {
    const records: KbVectorRecord[] = [];
    for (const [, record] of this.deps.tables.vectors.entries()) {
      if (record.kbId === kbId) records.push(record);
    }
    return records;
  }

  /** ready-status document ids of one kb (the searchable set; 归档文档不可检索). */
  private readyDocumentIds(kbId: string): Set<string> {
    const ids = new Set<string>();
    for (const [, record] of this.deps.tables.documents.entries()) {
      if (record.kbId === kbId && record.status === 'ready' && record.archivedAt === undefined) ids.add(record.id);
    }
    return ids;
  }

  /** Chunk + owning-document rows for citation/rerank assembly (missing rows dropped). */
  private loadCandidateRows(chunkIds: readonly string[]): Map<string, { chunk: KbChunkRecord; name: string; assetId: string; revisionId: string }> {
    const rows = new Map<string, { chunk: KbChunkRecord; name: string; assetId: string; revisionId: string }>();
    const docCache = new Map<string, KbDocumentRecord | undefined>();
    for (const chunkId of chunkIds) {
      const chunk = this.deps.tables.chunks.get(chunkKey(chunkId));
      if (!chunk) continue;
      if (!docCache.has(chunk.documentId)) {
        docCache.set(chunk.documentId, this.deps.tables.documents.get(documentKey(chunk.documentId)));
      }
      const doc = docCache.get(chunk.documentId);
      if (!doc) continue;
      rows.set(chunkId, { chunk, name: doc.name, assetId: doc.assetId, revisionId: doc.revisionId });
    }
    return rows;
  }

  /** Return the kb's index, rebuilding it once per invalidation generation. */
  private async ensureIndex(kbId: string): Promise<Bm25Index> {
    const existing = this.handles.get(kbId);
    if (existing) {
      // LRU touch: re-insertion moves the key to the newest position.
      this.handles.delete(kbId);
      this.handles.set(kbId, existing);
      return existing.index;
    }
    const inFlight = this.builds.get(kbId);
    if (inFlight) return inFlight;
    const generation = this.generations.get(kbId) ?? 0;
    const build = this.buildIndex(kbId, generation);
    this.builds.set(kbId, build);
    try {
      return await build;
    } finally {
      this.builds.delete(kbId);
    }
  }

  private async buildIndex(kbId: string, generation: number): Promise<Bm25Index> {
    const readyDocs = new Map<string, string>();
    for (const [, record] of this.deps.tables.documents.entries()) {
      // 归档文档既不进索引也不进候选集：归档的语义就是「留着但不再被召回」。
      if (record.kbId === kbId && record.status === 'ready' && record.archivedAt === undefined) readyDocs.set(record.id, record.name);
    }
    const docs: Bm25Doc[] = [];
    for (const [, chunk] of this.deps.tables.chunks.entries()) {
      if (chunk.kbId !== kbId) continue;
      const name = readyDocs.get(chunk.documentId);
      if (name === undefined) continue; // chunks of non-ready docs are not searchable
      docs.push({ chunkId: chunk.id, indexText: kbChunkIndexText(name, chunk) });
    }
    const index = Bm25Index.build(docs);
    // Install only if no invalidation happened while building; otherwise the
    // caller's next ensureIndex rebuilds from the newer state.
    if ((this.generations.get(kbId) ?? 0) === generation) {
      this.handles.delete(kbId);
      this.handles.set(kbId, { index });
      while (this.handles.size > INDEX_LRU_LIMIT) {
        const oldest = this.handles.keys().next().value;
        if (oldest === undefined) break;
        this.handles.delete(oldest);
      }
    }
    return index;
  }
}

/** Re-exported for convenience of the manager's pipeline (single import site). */
export type { IngestRule };
