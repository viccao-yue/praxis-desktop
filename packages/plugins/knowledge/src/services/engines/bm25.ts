/**
 * BM25 lexical ranking engine (D17 / P1-13, KB-05; plan §3.2).
 *
 * The local baseline ranking over `kbChunkIndexText` inputs. The inverted
 * index is NOT persisted — `KbChunk` is the rebuildable source of truth
 * (storage/domain.ts) — so `Bm25Index` is a pure in-memory structure rebuilt
 * per knowledge base and held by the retrieval service's LRU handle map.
 *
 * Tokenization (plan §3.2): contiguous CJK runs become character bigrams (a
 * length-1 run degrades to a unigram — there is nothing to pair with), while
 * contiguous latin/digit runs become lowercase word tokens. Everything else
 * (whitespace, punctuation) only separates runs. This gives CJK queries
 * recall without a dictionary segmenter while keeping latin words whole.
 *
 * Scoring: Okapi BM25 with k1=1.5, b=0.75 and the non-negative IDF
 * `ln(1 + (N - df + 0.5) / (df + 0.5))`. The engine returns RAW scores;
 * normalizing them against the result-set max into [0,1] belongs to the
 * retrieval service (the "BM25-only citation score" contract semantics).
 *
 * Determinism: equal scores are ordered by chunkId ascending so a search is
 * reproducible across rebuilds (AC requirement).
 */

/** Okapi BM25 term-frequency saturation. */
export const BM25_K1 = 1.5;
/** Okapi BM25 document-length normalization. */
export const BM25_B = 0.75;

function isCjkCode(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) || // kana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK ext A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK unified
    (code >= 0xac00 && code <= 0xd7af) || // hangul
    (code >= 0xf900 && code <= 0xfaff) || // CJK compat
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

function isLatinOrDigitCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // digits
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0xc0 && code <= 0x24f) // latin-1/extended letters
  );
}

/**
 * Segment text into BM25 tokens: latin/digit runs → lowercase words, CJK runs
 * → bigrams (unigram for a length-1 run), everything else is a separator.
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let latin: string[] = [];
  let cjk: string[] = [];
  const flushLatin = () => {
    if (latin.length > 0) {
      tokens.push(latin.join('').toLowerCase());
      latin = [];
    }
  };
  const flushCjk = () => {
    if (cjk.length === 1) {
      tokens.push(cjk[0]);
    } else {
      for (let index = 0; index + 1 < cjk.length; index += 1) tokens.push(cjk[index] + cjk[index + 1]);
    }
    cjk = [];
  };
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (isCjkCode(code)) {
      flushLatin();
      cjk.push(ch);
    } else if (isLatinOrDigitCode(code)) {
      flushCjk();
      latin.push(ch);
    } else {
      flushLatin();
      flushCjk();
    }
  }
  flushLatin();
  flushCjk();
  return tokens;
}

/** One indexed document: the retrieval source id and its composed index text. */
export interface Bm25Doc {
  readonly chunkId: string;
  readonly indexText: string;
}

export interface Bm25Hit {
  readonly chunkId: string;
  /** Raw Okapi BM25 score (NOT normalized — see the module doc). */
  readonly score: number;
}

/**
 * In-memory BM25 index over one knowledge base's chunks. Build once per
 * invalidation generation; `search` is a read-only scoring pass.
 */
export class Bm25Index {
  private constructor(
    private readonly docIds: readonly string[],
    private readonly termFreqs: ReadonlyMap<string, ReadonlyMap<string, number>>,
    private readonly docLengths: ReadonlyMap<string, number>,
    private readonly avgLength: number,
  ) {}

  static build(docs: readonly Bm25Doc[]): Bm25Index {
    const termFreqs = new Map<string, Map<string, number>>();
    const docLengths = new Map<string, number>();
    for (const doc of docs) {
      const tokens = tokenize(doc.indexText);
      docLengths.set(doc.chunkId, tokens.length);
      for (const token of tokens) {
        let postings = termFreqs.get(token);
        if (!postings) {
          postings = new Map();
          termFreqs.set(token, postings);
        }
        postings.set(doc.chunkId, (postings.get(doc.chunkId) ?? 0) + 1);
      }
    }
    let totalLength = 0;
    for (const length of docLengths.values()) totalLength += length;
    const avgLength = docLengths.size === 0 ? 0 : totalLength / docLengths.size;
    return new Bm25Index(docs.map((doc) => doc.chunkId), termFreqs, docLengths, avgLength);
  }

  get size(): number {
    return this.docIds.length;
  }

  /**
   * Score the query against every posting and return at most `limit` hits,
   * ordered by score descending with chunkId ascending as the stability key.
   */
  search(query: string, limit: number): Bm25Hit[] {
    if (limit <= 0 || this.docIds.length === 0) return [];
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) return [];
    const docCount = this.docIds.length;
    const scores = new Map<string, number>();
    for (const term of new Set(queryTokens)) {
      const postings = this.termFreqs.get(term);
      if (!postings) continue;
      const df = postings.size;
      // Non-negative IDF: even a term in every document keeps a small weight.
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      for (const [chunkId, tf] of postings) {
        const length = this.docLengths.get(chunkId) ?? 0;
        const lengthNorm = this.avgLength > 0 ? length / this.avgLength : 0;
        const weight = (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * lengthNorm));
        scores.set(chunkId, (scores.get(chunkId) ?? 0) + idf * weight);
      }
    }
    const hits = [...scores.entries()].map(([chunkId, score]) => ({ chunkId, score }));
    hits.sort((left, right) =>
      right.score - left.score || (left.chunkId < right.chunkId ? -1 : left.chunkId > right.chunkId ? 1 : 0),
    );
    return hits.slice(0, limit);
  }
}
