/**
 * Chunking service front-end (D17 / P1-13, KB-04; plan §7.2/§7.4).
 *
 * Wires the pure `chunkMarkdown` engine into the service surface:
 *
 *   - `previewConverted` previews the chunking result for an ALREADY-INGESTED
 *     document (v8 semantics, plan §9): the caller (the manager's
 *     `previewDocument`) resolves the document's library revision and hands the
 *     converted markdown in — the SAME `LibraryService.readText` source the
 *     ingest pipeline uses, so preview coordinates always match the stored
 *     chunk offsets. Nothing here can touch the documents/chunks tables or the
 *     index. The former `name+bytes` → `previewConversion` shape was removed
 *     with the local-file preview entry: bytes → markdown conversion is owned
 *     by the library ingest pipeline alone.
 *   - `kbChunkIndexText` is the single composition rule for the per-chunk
 *     indexing input (plan §6 / KB-04): `documentName + "\n" + indexText()`
 *     with `indexText() = contextHeader ? contextHeader + "\n\n" + content :
 *     content`. The ingest run composes index input through THIS helper
 *     so the breadcrumb stays out of `content` and the offset invariant
 *     (`end - start == codePointLength(content)`) is never broken by indexing.
 *
 * ADR-0019: library/governance contract types are imported `type`-only; the
 * runtime error mapping (`mapConversionFailure`, `KbError`) lives in
 * `../domain/values.js`.
 */
import type { ActorContext } from 'workdsh-contracts';
import type { IngestRule, KbChunk, KbChunkConfig } from 'workdsh-contracts/knowledge';
import { assertActorContext, KbError } from '../domain/values.js';
import { chunkMarkdown, resolveEffectiveBudget, type ChunkPiece } from './chunker.js';
import { normalizeChunkConfig } from './rule.js';
import { validateChunkQuality } from './validator.js';

/** One preview chunk: the contract's stored chunk shape minus server identity. */
export type KbPreviewChunk = Omit<KbChunk, 'id' | 'documentId'>;

export interface PreviewResult {
  readonly chunks: readonly KbPreviewChunk[];
  /** Content-source warnings + engine notes + validator warnings. */
  readonly diagnostics: readonly string[];
}

export interface ChunkingServiceDeps {}

/**
 * Compose the per-chunk indexing input (plan §6; AC "indexText").
 */
export function kbChunkIndexText(
  documentName: string,
  chunk: { readonly content: string; readonly contextHeader?: string },
): string {
  const body = chunk.contextHeader !== undefined && chunk.contextHeader !== ''
    ? `${chunk.contextHeader}\n\n${chunk.content}`
    : chunk.content;
  return `${documentName}\n${body}`;
}

export class ChunkingService {
  // The deps record is kept for assembly symmetry with the other service
  // fronts (retrieval/qa); the preview path is pure computation and reads no
  // injected service.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  constructor(private readonly deps: ChunkingServiceDeps = {}) {}

  /**
   * Preview the chunking result for one converted document against a rule
   * (plus temporary config overrides). Zero persistence: this service holds
   * no tables — there is nothing to write to. The manager's `previewDocument`
   * loads the rule and delegates here; `overrides` re-enter the SAME
   * normalization (defaults + clamp + 7500 ceiling) so a preview can never
   * show a config the persisted rule path would reject.
   *
   * PRECONDITION (ownership / authorization / audit): this layer is a pure
   * composition step and holds no storage handles, so it CANNOT resolve the
   * owning knowledge base's `owner`, and it deliberately appends no audit row.
   * The caller (the manager's `previewDocument`) MUST have already
   * (a) loaded the rule it passes in, (b) run the `assertSameOrganization` +
   * `ctx.workdshAccess.authorize` check against the base owner under the
   * `knowledge.previewDocument` action, and (c) audited the outcome. The
   * `assertActorContext` guard below is defence in depth, NOT the authority:
   * it only rejects a structurally invalid actor, it does not verify access to
   * `kbId`. Passing a `kbId`/`rule` the actor cannot read is a caller bug.
   */
  async previewConverted(
    actor: ActorContext,
    kbId: string,
    rule: IngestRule,
    content: { readonly markdown: string; readonly warnings?: readonly string[] },
    overrides?: Partial<KbChunkConfig>,
    signal?: AbortSignal,
  ): Promise<PreviewResult> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    const config = normalizeChunkConfig({ ...rule.chunk, ...overrides });

    const budget = resolveEffectiveBudget(config, content.markdown);
    const engine = chunkMarkdown(content.markdown, {
      size: budget.size,
      overlap: budget.overlap,
      separators: config.separators,
      maxChunks: config.maxChunks,
    });

    const report = validateChunkQuality({
      chunks: engine.chunks,
      size: budget.size,
      totalCodePoints: engine.totalCodePoints,
    });
    if (report.failure) {
      throw new KbError(report.failure.code, report.failure.message);
    }

    const diagnostics = [...(content.warnings ?? []), ...engine.notes, ...report.warnings];
    // 0.1 implements the recursive strategy only; surface any other stored
    // strategy honestly instead of silently implying it was honored. Read the
    // NORMALIZED config (defaults + validation applied) — not the raw rule
    // field, which may be `undefined` and would then claim a non-recursive
    // strategy the rule never declared.
    if (config.strategy !== 'recursive') {
      diagnostics.unshift(`0.1 仅实现 recursive 切分策略，规则声明的「${config.strategy}」按 recursive 执行。`);
    }
    const chunks: KbPreviewChunk[] = engine.chunks.map((piece: ChunkPiece, ordinal: number) => ({
      kbId,
      ordinal,
      content: piece.content,
      ...(piece.contextHeader === undefined ? {} : { contextHeader: piece.contextHeader }),
      start: piece.start,
      end: piece.end,
    }));
    return { chunks, diagnostics };
  }
}
