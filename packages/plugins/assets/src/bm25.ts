/**
 * Pure Okapi BM25 ranking & recursive document chunking for unified assets `knowledgeIndex`.
 * Zero external dependencies; deterministic tie-breaking by `chunkId`.
 */

export const BM25_K1 = 1.5;
export const BM25_B = 0.75;

function isCjkCode(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

function isLatinOrDigitCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0xc0 && code <= 0x24f)
  );
}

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
      tokens.push(cjk[0]!);
    } else {
      for (let i = 0; i + 1 < cjk.length; i += 1) tokens.push(cjk[i]! + cjk[i + 1]!);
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

export interface Bm25Doc {
  readonly chunkId: string;
  readonly indexText: string;
}

export interface Bm25Hit {
  readonly chunkId: string;
  readonly score: number;
}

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
    let total = 0;
    for (const len of docLengths.values()) total += len;
    const avgLength = docLengths.size === 0 ? 0 : total / docLengths.size;
    return new Bm25Index(docs.map((d) => d.chunkId), termFreqs, docLengths, avgLength);
  }

  search(query: string, limit: number): Bm25Hit[] {
    if (limit <= 0 || this.docIds.length === 0) return [];
    const terms = new Set(tokenize(query));
    if (terms.size === 0) return [];
    const n = this.docIds.length;
    const scores = new Map<string, number>();
    for (const term of terms) {
      const postings = this.termFreqs.get(term);
      if (!postings) continue;
      const df = postings.size;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      for (const [chunkId, tf] of postings) {
        const len = this.docLengths.get(chunkId) ?? 0;
        const norm = this.avgLength > 0 ? len / this.avgLength : 0;
        const weight = (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * norm));
        scores.set(chunkId, (scores.get(chunkId) ?? 0) + idf * weight);
      }
    }
    const hits = [...scores.entries()].map(([chunkId, score]) => ({ chunkId, score }));
    hits.sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0));
    return hits.slice(0, limit);
  }
}

export interface TextChunk {
  readonly ordinal: number;
  readonly location?: string;
  readonly content: string;
  readonly charOffset: number;
  readonly charLength: number;
}

/**
 * Heading-aware recursive chunker over derived Markdown (code-point safe),
 * recording exact character offsets (`charOffset`, `charLength`) into `markdown`
 * so `asset_search` hits can jump directly into `asset_read({ handle, offset })`.
 */
export function chunkDocumentText(
  markdown: string,
  options: { readonly chunkSize?: number; readonly chunkOverlap?: number; readonly maxChunks?: number } = {},
): TextChunk[] {
  const size = Math.max(64, Math.min(7500, Math.floor(options.chunkSize ?? 512)));
  const overlap = Math.max(0, Math.min(Math.floor(size / 2), Math.floor(options.chunkOverlap ?? 80)));
  const maxChunks = Math.max(1, Math.min(20_000, Math.floor(options.maxChunks ?? 5000)));
  if (!markdown.trim()) return [];

  const chunks: TextChunk[] = [];
  const rawLines = markdown.split('\n');
  let heading = '';
  let buf = '';
  let bufStartOffset = 0;
  let cursor = 0;

  const findOffset = (piece: string, hint: number): number => {
    const probe = piece.slice(0, Math.min(64, piece.length));
    const direct = markdown.indexOf(probe, Math.max(0, hint - 32));
    if (direct >= 0) return direct;
    const anywhere = markdown.indexOf(probe);
    return anywhere >= 0 ? anywhere : Math.max(0, hint);
  };

  const pushBuf = () => {
    const clean = buf.trim();
    if (!clean) return;
    const chars = Array.from(clean);
    if (chars.length <= size) {
      const charOffset = findOffset(clean, bufStartOffset);
      chunks.push({
        ordinal: chunks.length,
        ...(heading ? { location: heading } : {}),
        content: clean,
        charOffset,
        charLength: clean.length,
      });
      return;
    }
    const step = Math.max(1, size - overlap);
    let localHint = bufStartOffset;
    for (let pos = 0; pos < chars.length; pos += step) {
      const piece = chars.slice(pos, pos + size).join('').trim();
      if (!piece) continue;
      const charOffset = findOffset(piece, localHint);
      localHint = charOffset;
      chunks.push({
        ordinal: chunks.length,
        ...(heading ? { location: heading } : {}),
        content: piece,
        charOffset,
        charLength: piece.length,
      });
      if (chunks.length > maxChunks) {
        throw new Error(`ASSET_CHUNK_LIMIT: document exceeds maxChunks (${maxChunks})`);
      }
      if (pos + size >= chars.length) break;
    }
  };

  for (const rawLine of rawLines) {
    const line = rawLine.replace(/\r$/, '');
    const lineOffset = cursor;
    cursor += rawLine.length + 1;
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (headingMatch) {
      pushBuf();
      buf = '';
      bufStartOffset = lineOffset;
      heading = headingMatch[2]!.trim();
      continue;
    }
    if (!buf) bufStartOffset = lineOffset;
    const candidate = buf ? `${buf}\n${line}` : line;
    if (Array.from(candidate).length > size && buf.trim().length > 0) {
      pushBuf();
      const tail = overlap > 0 ? Array.from(buf).slice(-overlap).join('').trim() : '';
      buf = tail ? `${tail}\n${line}` : line;
      bufStartOffset = Math.max(0, lineOffset - tail.length);
    } else {
      buf = candidate;
    }
    if (chunks.length > maxChunks) {
      throw new Error(`ASSET_CHUNK_LIMIT: document exceeds maxChunks (${maxChunks})`);
    }
  }
  pushBuf();
  if (chunks.length === 0 && heading) {
    const charOffset = findOffset(heading, 0);
    chunks.push({ ordinal: 0, location: heading, content: heading, charOffset, charLength: heading.length });
  }
  return chunks.slice(0, maxChunks);
}
