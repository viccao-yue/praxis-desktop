/**
 * Chunk quality validation.
 *
 * The five WeKnora-aligned checks run over the FINAL chunk list of one
 * document. Reconciliation note (documented for review): rule 2 ("oversized
 * document yields a single chunk") and rule 5 ("any chunk beyond 2×size")
 * overlap on the single-chunk case — a whole document in one chunk beyond
 * 2×size is rule 2's WARNING (the chunk is the document; splitting cannot
 * help), while rule 5's hard failure applies when the document has multiple
 * chunks and one of them still exceeds 2×size (a real configuration misfit —
 * typically a protected region kept whole; tune `chunk.size`).
 */
import type { KbErrorCode } from 'workdsh-contracts/knowledge';

export interface ChunkQualityFailure {
  readonly code: Extract<KbErrorCode, 'KB_PARSE_FAILED'>;
  readonly message: string;
}

export interface ChunkQualityReport {
  readonly warnings: readonly string[];
  readonly failure?: ChunkQualityFailure;
}

export interface ChunkQualityInput {
  readonly chunks: ReadonlyArray<{
    readonly content: string;
    /**
     * Code point span into the source markdown, when the caller has it (the
     * engine always does). `end - start` IS the chunk's code point length by
     * the KB-04 offset invariant, so the validator can skip re-scanning every
     * chunk with `Array.from` on the hot path.
     */
    readonly start?: number;
    readonly end?: number;
  }>;
  /** Effective size budget the chunker used (token-adjusted). */
  readonly size: number;
  /** Whole document length in code points. */
  readonly totalCodePoints: number;
}

const FRAGMENT_THRESHOLD = 50;

function codePointLengthOf(chunk: { readonly content: string; readonly start?: number; readonly end?: number }): number {
  return chunk.start !== undefined && chunk.end !== undefined
    ? chunk.end - chunk.start
    : Array.from(chunk.content).length;
}

export function validateChunkQuality(input: ChunkQualityInput): ChunkQualityReport {
  const { chunks, size, totalCodePoints } = input;
  // Rule 1: nothing produced at all.
  if (chunks.length === 0) {
    return {
      warnings: [],
      failure: { code: 'KB_PARSE_FAILED', message: '解析产物为空：未切分出任何块（纯图片 PDF 请先经 OCR）。' },
    };
  }
  const lengths = chunks.map(codePointLengthOf);
  const warnings: string[] = [];

  // Rule 2: document far beyond the budget yet only one chunk (covers the
  // single protected-region document; splitting cannot help there).
  if (totalCodePoints > 2 * size && chunks.length === 1) {
    warnings.push('文档远大于目标块大小却仅产出单块：separators 可能不适配，或文档主体为受保护区（请调大 chunk.size）。');
  }

  // Rule 3: too many fragments (non-final chunks below 50 code points).
  const fragments = lengths.slice(0, -1).filter((length) => length < FRAGMENT_THRESHOLD).length;
  if (fragments > chunks.length / 4 && fragments > 2) {
    warnings.push(`碎块过多：${fragments} 个非末尾块小于 ${FRAGMENT_THRESHOLD} 字符（占比超过 1/4），请检查内容结构或调整 size。`);
  }

  // Rule 4: the whole document is far below the target size.
  const maxLength = Math.max(...lengths);
  if (maxLength < size / 4) {
    warnings.push('整体远小于目标块大小（最大块低于 size/4）：可调小 chunk.size 以提高召回精度。');
  }

  // Rule 5: a chunk beyond 2×size in a multi-chunk result is a hard failure.
  if (chunks.length > 1) {
    const oversizedLengths = lengths.filter((length) => length > 2 * size);
    if (oversizedLengths.length > 0) {
      const maxOversized = Math.max(...oversizedLengths);
      return {
        warnings,
        failure: {
          code: 'KB_PARSE_FAILED',
          message: `存在 ${oversizedLengths.length} 个超出 2×size（当前上限 ${2 * size} 字，最大块 ${maxOversized} 字）的块，文档未生效；请调大入库规则的 chunk.size，或先缩减/拆分文档中的超长连续内容后重新上传。`,
        },
      };
    }
  }
  return { warnings };
}
