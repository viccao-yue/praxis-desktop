/**
 * Recursive chunking engine.
 *
 * Splits a CONVERTED markdown document (the library revision content — the
 * chunk offset coordinate system per plan §6) into chunks with WeKnora-aligned
 * semantics:
 *
 *   - All offsets are UNICODE CODE POINT indices (`Array.from`), never UTF-16
 *     units — the KB-04 decision that keeps JS aligned with Go runes, so emoji
 *     (surrogate pairs) count as one position. The invariant
 *     `end - start == codePointLength(content)` holds for every chunk because
 *     `content` IS the exact slice `[start, end)` of the input.
 *   - Recursive separators drill down by priority (default `["\n\n", "\n",
 *     "。"]`); a range no separator can reduce is hard-cut with protected-span
 *     avoidance.
 *   - Protected regions — fenced code, block LaTeX, GFM tables (per line),
 *     inline code, images and links — are never cut through; a single
 *     protected region beyond the 7500-rune absolute ceiling is force-split at
 *     newline boundaries (space fallback).
 *   - `overlap` is a hard cap, not a target: a chunk may start at a semantic
 *     boundary (paragraph > newline > sentence punctuation) taken from the
 *     previous chunk's tail; without a legal boundary no overlap is kept.
 *     Overlap never crosses a heading boundary (the carried text would be
 *     indexed under the wrong section breadcrumb) and is skipped when the next
 *     chunk is an oversized atomic piece.
 *   - Heading breadcrumbs are structural: a heading line closes the current
 *     chunk and is stored in `contextHeader`, NEVER inside `content` — the
 *     separation the contract prescribes so `indexText` composes breadcrumb +
 *     content without duplicating offsets.
 *   - GFM table headers are tracked; when a force-split continuation piece
 *     starts with body rows whose column count matches the tracked header, the
 *     header block is composed into `contextHeader` (after the heading
 *     breadcrumb). It must NOT go into `content`: the header is not contiguous
 *     with the continuation rows, and prepending it would break the offset
 *     invariant. `contextHeader` participates in `indexText`, so retrieval
 *     still sees the header.
 *
 * The engine is a pure function — no storage, no services, no I/O.
 */
import { KbError } from '../domain/values.js';
import { ABSOLUTE_CHUNK_SIZE_CEILING } from './rule.js';

/** One engine output chunk: an exact code point slice of the input markdown. */
export interface ChunkPiece {
  readonly content: string;
  /** Code point start offset into the input markdown (inclusive). */
  readonly start: number;
  /** Code point end offset into the input markdown (exclusive). */
  readonly end: number;
  /** Heading breadcrumb, optionally composed with a backfilled table header. */
  readonly contextHeader?: string;
}

export interface ChunkEngineConfig {
  /** Effective size budget in code points (token-adjusted upstream). */
  readonly size: number;
  /** Hard cap for carried overlap in code points (already clamped to size/2). */
  readonly overlap: number;
  readonly separators: readonly string[];
  readonly maxChunks: number;
}

export interface ChunkEngineResult {
  readonly chunks: readonly ChunkPiece[];
  /** Human-readable diagnostics (force splits, header backfills, …). */
  readonly notes: readonly string[];
  /**
   * Whole input length in code points — the same count the engine already
   * computes while building the UTF-16 → code point map, exposed so callers
   * (the validator) do not have to re-scan the markdown with `Array.from`.
   */
  readonly totalCodePoints: number;
}

interface Span {
  start: number;
  end: number;
}

interface Block {
  kind: 'heading' | 'paragraph' | 'code' | 'latex' | 'table';
  start: number;
  end: number;
  lines: Span[];
  /** Heading only. */
  level?: number;
  headingText?: string;
  /** Table only: header row + separator row spans (when recognized). */
  tableHeader?: Span;
  tableSeparator?: Span;
  tableRows?: Span[];
}

interface Segment {
  start: number;
  end: number;
  contextHeader?: string;
  /** Beyond the size budget (protected atomic or hard-cut remainder): standalone chunk. */
  oversized: boolean;
  /** No heading was scanned between the previous segment and this one. */
  overlapAllowed: boolean;
}

/** Language → characters-per-token ratios fixed by plan §7.2. */
const TOKEN_CHAR_RATIOS = { en: 4.0, de: 4.5, zh: 1.7, mixed: 3.0 } as const;

const SENTENCE_ENDINGS = new Set(['。', '！', '？', '!', '?']);

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) || // kana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK ext A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK unified
    (code >= 0xac00 && code <= 0xd7af) || // hangul
    (code >= 0xf900 && code <= 0xfaff) || // CJK compat
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

function isLatinLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0xc0 && code <= 0x24f);
}

/**
 * Detect the document's dominant script and return the plan-fixed
 * characters-per-token ratio. Buckets: ≥70% CJK → zh, ≤10% CJK → de when
 * German umlauts are present else en, everything between → mixed.
 */
export function detectLanguageRatio(markdown: string): number {
  let cjk = 0;
  let latin = 0;
  let germanMarkers = 0;
  for (const ch of markdown) {
    const code = ch.codePointAt(0)!;
    if (isCjk(code)) cjk += 1;
    else if (isLatinLetter(code)) {
      latin += 1;
      if ('äöüßÄÖÜ'.includes(ch)) germanMarkers += 1;
    }
  }
  const total = cjk + latin;
  if (total === 0) return TOKEN_CHAR_RATIOS.en;
  const cjkRatio = cjk / total;
  if (cjkRatio >= 0.7) return TOKEN_CHAR_RATIOS.zh;
  if (cjkRatio <= 0.1) {
    return germanMarkers / Math.max(latin, 1) > 0.01 ? TOKEN_CHAR_RATIOS.de : TOKEN_CHAR_RATIOS.en;
  }
  return TOKEN_CHAR_RATIOS.mixed;
}

/**
 * Resolve the effective size/overlap budget: `tokenLimit > 0` converts the
 * token budget through the language ratio with the 0.9 safety factor and takes
 * the SMALLER of it and the character budget; overlap is re-clamped to half of
 * the effective size (with no tokenLimit this is exactly the plan §7.2 clamp).
 */
export function resolveEffectiveBudget(
  config: { readonly size: number; readonly overlap: number; readonly tokenLimit?: number },
  markdown: string,
): { size: number; overlap: number } {
  if (!config.tokenLimit || config.tokenLimit <= 0) {
    return { size: config.size, overlap: Math.min(config.overlap, Math.floor(config.size / 2)) };
  }
  const ratio = detectLanguageRatio(markdown);
  const tokenBudget = Math.floor(config.tokenLimit * ratio * 0.9);
  const size = Math.max(1, Math.min(config.size, tokenBudget));
  return { size, overlap: Math.min(config.overlap, Math.floor(size / 2)) };
}

interface Scan {
  readonly cps: string[];
  readonly text: string;
  /** `utf16ToCp[u]` = number of code points before UTF-16 offset u. */
  readonly utf16ToCp: Int32Array;
  /** Sorted, non-overlapping protected spans (code point offsets). */
  protectedSpans: Span[];
}

function inProtectedSpan(scan: Scan, pos: number): boolean {
  const spans = scan.protectedSpans;
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = spans[mid];
    if (pos < span.start) hi = mid - 1;
    else if (pos >= span.end) lo = mid + 1;
    else return true;
  }
  return false;
}

function protectedSpanContaining(scan: Scan, pos: number): Span | undefined {
  const spans = scan.protectedSpans;
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = spans[mid];
    if (pos < span.start) hi = mid - 1;
    else if (pos >= span.end) lo = mid + 1;
    else return span;
  }
  return undefined;
}

function toCpSpan(scan: Scan, startUtf16: number, endUtf16: number): Span {
  return { start: scan.utf16ToCp[startUtf16], end: scan.utf16ToCp[endUtf16] };
}

/** First UTF-16 offset whose code point index equals `cp` (monotonic map). */
function utf16IndexFor(scan: Scan, cp: number): number {
  let lo = 0;
  let hi = scan.utf16ToCp.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (scan.utf16ToCp[mid] < cp) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const TABLE_SEPARATOR_CELL = /^:?-+:?$/;

function isBlankLine(lineText: string): boolean {
  return /^\s*$/.test(lineText);
}

function headingOf(lineText: string): { level: number; text: string } | undefined {
  const match = /^(#{1,6})(?:[ \t]+(.*))?[ \t]*$/.exec(lineText.replace(/^ {1,3}/, ''));
  if (!match) return undefined;
  return { level: match[1].length, text: (match[2] ?? '').trim() };
}

function isTableSeparator(lineText: string): boolean {
  const compact = lineText.trim().replace(/\s+/g, '');
  if (!compact.includes('-') || !compact.includes('|')) return false;
  const inner = compact.replace(/^\|/, '').replace(/\|$/, '');
  if (inner.length === 0) return false;
  return inner.split('|').every((cell) => TABLE_SEPARATOR_CELL.test(cell));
}

/** Count GFM cells of a row, ignoring escaped `\|`. */
function countTableCells(lineText: string): number {
  const trimmed = lineText.trim().replace(/^\|/, '').replace(/\|$/, '');
  if (trimmed.length === 0) return 0;
  return trimmed.split(/(?<!\\)\|/).length;
}

const INLINE_CODE = /`[^`\r\n]*`/g;
const IMAGE = /!\[[^\]\r\n]*\]\([^)\r\n]*\)/g;
const LINK = /(?<!\!)\[[^\]\r\n]*\]\([^)\r\n]*\)/g;

function collectInlineAtoms(scan: Scan, lineStartUtf16: number, lineText: string): Span[] {
  const found: Array<{ start: number; end: number }> = [];
  for (const pattern of [INLINE_CODE, IMAGE, LINK]) {
    pattern.lastIndex = 0;
    for (const match of lineText.matchAll(pattern)) {
      found.push({ start: lineStartUtf16 + match.index, end: lineStartUtf16 + match.index + match[0].length });
    }
  }
  // Sweep by start order; the earliest claim wins any overlap.
  found.sort((a, b) => a.start - b.start);
  const atoms: Span[] = [];
  for (const candidate of found) {
    if (atoms.length > 0 && candidate.start < atoms[atoms.length - 1].end) continue;
    atoms.push(toCpSpan(scan, candidate.start, candidate.end));
  }
  return atoms;
}

/**
 * Structural scan: lines → blocks. Fenced code swallows everything up to its
 * closing fence first, so fence content can never be misclassified.
 */
function scanBlocks(scan: Scan): Block[] {
  const { text } = scan;
  const blocks: Block[] = [];
  const lines: Array<{ start: number; end: number; text: string }> = [];
  {
    let lineStart = 0;
    for (let u = 0; u <= text.length; u++) {
      if (u === text.length || text[u] === '\n') {
        lines.push({ start: lineStart, end: u, text: text.slice(lineStart, u) });
        lineStart = u + 1;
      }
    }
  }

  const pushLineBlock = (kind: Block['kind'], from: number, to: number): Block => {
    const lineSpans = lines.slice(from, to + 1).map((line) => toCpSpan(scan, line.start, line.end));
    const block: Block = { kind, start: lineSpans[0].start, end: lineSpans[lineSpans.length - 1].end, lines: lineSpans };
    blocks.push(block);
    return block;
  };

  const isTableLine = (lineText: string) => lineText.trim().startsWith('|');
  const isLatexOpen = (lineText: string) => lineText.trim().startsWith('$$') || lineText.trim() === '\\[';

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlankLine(line.text)) {
      i += 1;
      continue;
    }
    const fence = FENCE_OPEN.exec(line.text);
    if (fence) {
      const marker = fence[1];
      const markerChar = marker[0];
      const close = new RegExp(`^ {0,3}\\${markerChar}{${marker.length},}\\s*$`);
      let j = i + 1;
      while (j < lines.length && !close.test(lines[j].text)) j += 1;
      pushLineBlock('code', i, Math.min(j, lines.length - 1));
      i = Math.min(j, lines.length - 1) + 1;
      continue;
    }
    if (isLatexOpen(line.text)) {
      const compact = line.text.trim();
      if (compact.startsWith('$$') && compact.length > 4 && compact.endsWith('$$')) {
        pushLineBlock('latex', i, i);
        i += 1;
        continue;
      }
      let j = i + 1;
      while (j < lines.length) {
        const trimmed = lines[j].text.trim();
        if (compact === '\\[' ? trimmed === '\\]' : trimmed.endsWith('$$')) break;
        j += 1;
      }
      pushLineBlock('latex', i, Math.min(j, lines.length - 1));
      i = Math.min(j, lines.length - 1) + 1;
      continue;
    }
    const heading = headingOf(line.text);
    if (heading) {
      const span = toCpSpan(scan, line.start, line.end);
      blocks.push({ kind: 'heading', start: span.start, end: span.end, lines: [span], level: heading.level, headingText: heading.text });
      i += 1;
      continue;
    }
    if (isTableLine(line.text)) {
      let j = i;
      while (j < lines.length && isTableLine(lines[j].text)) j += 1;
      const block = pushLineBlock('table', i, j - 1);
      if (j - i >= 2 && isTableSeparator(lines[i + 1].text)) {
        block.tableHeader = block.lines[0];
        block.tableSeparator = block.lines[1];
        block.tableRows = block.lines.slice(2);
      } else {
        block.tableRows = block.lines;
      }
      i = j;
      continue;
    }
    // paragraph: consecutive plain lines
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j];
      if (isBlankLine(next.text) || FENCE_OPEN.test(next.text) || headingOf(next.text) || isLatexOpen(next.text) || isTableLine(next.text)) break;
      j += 1;
    }
    pushLineBlock('paragraph', i, j - 1);
    i = j;
  }
  return blocks;
}

/** Global protected-span list: block atoms + table lines + paragraph inline atoms. */
function collectProtectedSpans(scan: Scan, blocks: readonly Block[]): Span[] {
  const spans: Span[] = [];
  for (const block of blocks) {
    if (block.kind === 'code' || block.kind === 'latex' || block.kind === 'table') {
      spans.push(...block.lines);
    } else if (block.kind === 'paragraph') {
      for (const line of block.lines) {
        const lineStartUtf16 = utf16IndexFor(scan, line.start);
        const lineEndUtf16 = utf16IndexFor(scan, line.end);
        spans.push(...collectInlineAtoms(scan, lineStartUtf16, scan.text.slice(lineStartUtf16, lineEndUtf16)));
      }
    }
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  return spans;
}

/** Cut positions (AFTER each separator occurrence) outside protected spans. */
function findCuts(scan: Scan, from: number, to: number, separator: readonly string[]): number[] {
  const cuts: number[] = [];
  for (let p = from; p <= to - separator.length; p++) {
    if (scan.cps[p] !== separator[0]) continue;
    let matched = true;
    for (let k = 1; k < separator.length; k++) {
      if (scan.cps[p + k] !== separator[k]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    let protectedHit = false;
    for (let k = 0; k < separator.length; k++) {
      if (inProtectedSpan(scan, p + k)) {
        protectedHit = true;
        break;
      }
    }
    p += separator.length - 1;
    if (protectedHit) continue;
    cuts.push(p + 1);
  }
  return cuts;
}

/** Hard cut of a separator-exhausted range; cut points never fall inside protected spans. */
function hardSplit(scan: Scan, from: number, to: number, size: number): Span[] {
  const pieces: Span[] = [];
  let cur = from;
  while (to - cur > size) {
    let cut = cur + size;
    const atom = protectedSpanContaining(scan, cut);
    if (atom) {
      if (atom.start > cur) cut = atom.start;
      else cut = Math.min(atom.end, to);
    }
    if (cut <= cur) break;
    pieces.push({ start: cur, end: cut });
    cur = cut;
  }
  if (cur < to) pieces.push({ start: cur, end: to });
  return pieces;
}

function splitRange(scan: Scan, from: number, to: number, sepIndex: number, separators: readonly string[], size: number): Span[] {
  if (to - from <= size) return [{ start: from, end: to }];
  const separator = separators[sepIndex];
  if (separator !== undefined) {
    const sepCps = Array.from(separator);
    if (sepCps.length > 0) {
      const cuts = findCuts(scan, from, to, sepCps);
      if (cuts.length > 0) {
        const pieces: Span[] = [];
        let cur = from;
        for (const cut of cuts) {
          if (cut > cur) pieces.push({ start: cur, end: cut });
          cur = cut;
        }
        if (to > cur) pieces.push({ start: cur, end: to });
        const out: Span[] = [];
        for (const piece of pieces) {
          if (piece.end - piece.start <= size) out.push(piece);
          else out.push(...splitRange(scan, piece.start, piece.end, sepIndex + 1, separators, size));
        }
        return out;
      }
    }
    return splitRange(scan, from, to, sepIndex + 1, separators, size);
  }
  return hardSplit(scan, from, to, size);
}

/**
 * Force-split one protected block beyond the absolute ceiling at newline
 * boundaries (space fallback, then atom-avoiding hard cut) so no piece
 * exceeds the target.
 */
function forceSplitLines(scan: Scan, lines: readonly Span[], target: number): Span[] {
  const pieces: Span[] = [];
  let cur: Span | undefined;
  for (const line of lines) {
    if (line.end - line.start > target) {
      if (cur) {
        pieces.push(cur);
        cur = undefined;
      }
      pieces.push(...splitAtSpaces(scan, line.start, line.end, target));
      continue;
    }
    if (!cur) {
      cur = { start: line.start, end: line.end };
    } else if (line.end - cur.start <= target) {
      cur = { start: cur.start, end: line.end };
    } else {
      pieces.push(cur);
      cur = { start: line.start, end: line.end };
    }
  }
  if (cur) pieces.push(cur);
  return pieces;
}

function splitAtSpaces(scan: Scan, from: number, to: number, target: number): Span[] {
  const pieces: Span[] = [];
  let cur = from;
  while (to - cur > target) {
    let cut = cur + target;
    let adjusted = -1;
    for (let p = cut; p > cur + 1 && p > cut - Math.floor(target / 4); p--) {
      if (inProtectedSpan(scan, p)) continue;
      const prev = scan.cps[p - 1];
      if (prev === ' ' || prev === '\t' || prev === '\u00a0') {
        adjusted = p;
        break;
      }
    }
    if (adjusted > cur) cut = adjusted;
    const atom = protectedSpanContaining(scan, cut);
    if (atom && atom.start > cur && atom.start < cut) cut = atom.start;
    if (cut <= cur) break;
    pieces.push({ start: cur, end: cut });
    cur = cut;
  }
  if (cur < to) pieces.push({ start: cur, end: to });
  return pieces;
}

/**
 * Latest semantic boundary in `[max(prevStart+1, prevEnd-cap), prevEnd)`:
 * positions p where the text right before p ends a paragraph, line or
 * sentence, with neither side inside a protected span. Paragraph boundaries
 * win over line breaks, which win over sentence punctuation; within a class
 * the LATEST position wins (largest legal overlap of that quality).
 */
function findOverlapBoundary(scan: Scan, prevStart: number, prevEnd: number, cap: number): number | undefined {
  const lo = Math.max(prevStart + 1, prevEnd - cap);
  let paragraph: number | undefined;
  let line: number | undefined;
  let sentence: number | undefined;
  for (let p = prevEnd - 1; p >= lo; p--) {
    if (p <= prevStart) break;
    if (inProtectedSpan(scan, p) || inProtectedSpan(scan, p - 1)) continue;
    const prev = scan.cps[p - 1];
    if (prev === '\n') {
      if (p >= 2 && scan.cps[p - 2] === '\n') {
        if (paragraph === undefined) paragraph = p;
      } else if (line === undefined) {
        line = p;
      }
    } else if (SENTENCE_ENDINGS.has(prev)) {
      if (sentence === undefined) sentence = p;
    } else if (prev === '.' && /\s/.test(scan.cps[p])) {
      if (sentence === undefined) sentence = p;
    }
  }
  return paragraph ?? line ?? sentence;
}

function sliceSpan(scan: Scan, span: Span): string {
  return scan.cps.slice(span.start, span.end).join('');
}

/**
 * Chunk one converted markdown document. Throws `KB_CHUNK_LIMIT` when the
 * result would exceed `maxChunks` — an explicit failure, never a silent
 * truncation.
 */
export function chunkMarkdown(markdown: string, config: ChunkEngineConfig): ChunkEngineResult {
  const { size, overlap, separators, maxChunks } = config;
  const text = markdown;
  const cps = Array.from(text);
  const utf16ToCp = new Int32Array(text.length + 1);
  {
    let c = 0;
    for (let u = 0; u < text.length; ) {
      utf16ToCp[u] = c;
      const code = text.charCodeAt(u);
      if (isHighSurrogate(code) && u + 1 < text.length && isLowSurrogate(text.charCodeAt(u + 1))) {
        utf16ToCp[u + 1] = c;
        u += 2;
      } else {
        u += 1;
      }
      c += 1;
    }
    utf16ToCp[text.length] = c;
  }
  const scan: Scan = { cps, text, utf16ToCp, protectedSpans: [] };
  const blocks = scanBlocks(scan);
  scan.protectedSpans = collectProtectedSpans(scan, blocks);

  const notes: string[] = [];
  const segments: Segment[] = [];
  const breadcrumb: Array<{ level: number; text: string }> = [];
  const breadcrumbText = () =>
    breadcrumb.length === 0
      ? undefined
      : breadcrumb.map((entry) => '#'.repeat(entry.level) + (entry.text ? ` ${entry.text}` : '')).join('\n');
  let headingSinceLastSegment = false;
  const pushSegment = (span: Span, contextHeader: string | undefined, oversized: boolean) => {
    segments.push({ start: span.start, end: span.end, contextHeader, oversized, overlapAllowed: !headingSinceLastSegment });
    headingSinceLastSegment = false;
  };

  const contentBlockCount = blocks.filter((b) => b.kind !== 'heading').length;
  const protectedLimit = contentBlockCount > 1
    ? Math.min(ABSOLUTE_CHUNK_SIZE_CEILING, Math.max(1, 2 * size))
    : ABSOLUTE_CHUNK_SIZE_CEILING;

  const segmentizeTable = (block: Block) => {
    const wholeLength = block.end - block.start;
    if (wholeLength <= protectedLimit) {
      // Protected: a table within the limit is never split.
      pushSegment({ start: block.start, end: block.end }, breadcrumbText(), wholeLength > size);
      return;
    }
    // Beyond the limit: force-split at row boundaries; continuation pieces
    // re-carry the header through contextHeader when columns still match.
    const rows = block.tableRows ?? block.lines;
    const headerCells = block.tableHeader ? countTableCells(sliceSpan(scan, block.tableHeader)) : 0;
    const composeBackfill = (rowSpan: Span): string | undefined => {
      if (!block.tableHeader || !block.tableSeparator) return undefined;
      if (countTableCells(sliceSpan(scan, rowSpan)) !== headerCells) return undefined;
      return `${sliceSpan(scan, block.tableHeader)}\n${sliceSpan(scan, block.tableSeparator)}`;
    };

    const pieces: Array<{ span: Span; firstRow?: Span }> = [];
    let pieceStart = block.start;
    let pieceEnd = block.tableHeader && block.tableSeparator ? block.tableSeparator.end : block.start;
    let firstRow: Span | undefined = rows[0];
    for (const row of rows) {
      if (row.end - row.start > protectedLimit) {
        // A single row beyond the limit: close the pending piece, split the row.
        if (pieceEnd > pieceStart) pieces.push({ span: { start: pieceStart, end: pieceEnd }, firstRow });
        pieces.push(...forceSplitLines(scan, [row], protectedLimit).map((span) => ({ span, firstRow: undefined as Span | undefined })));
        pieceStart = row.end;
        pieceEnd = row.end;
        firstRow = undefined;
        continue;
      }
      if (row.end - pieceStart > protectedLimit) {
        pieces.push({ span: { start: pieceStart, end: pieceEnd }, firstRow });
        pieceStart = row.start;
        firstRow = row;
      }
      pieceEnd = row.end;
      if (firstRow === undefined) firstRow = row;
    }
    if (pieceEnd > pieceStart) pieces.push({ span: { start: pieceStart, end: pieceEnd }, firstRow });

    pieces.forEach((piece, index) => {
      const continuation = index > 0;
      const backfill = continuation && piece.firstRow ? composeBackfill(piece.firstRow) : undefined;
      const context = [breadcrumbText(), backfill].filter(Boolean).join('\n\n') || undefined;
      if (continuation) {
        notes.push(backfill ? `表格已跨块切分：续片已补齐表头。` : '表格已跨块切分：续片列数与表头不匹配，未补齐表头。');
      } else {
        notes.push(
          protectedLimit < ABSOLUTE_CHUNK_SIZE_CEILING
            ? `表格超出 2×size（${protectedLimit} 字），已在行边界自动切分。`
            : '表格超过 7500 rune，已在行边界强制切开。',
        );
      }
      pushSegment(piece.span, context, piece.span.end - piece.span.start > size);
    });
  };

  for (const block of blocks) {
    if (block.kind === 'heading') {
      while (breadcrumb.length > 0 && breadcrumb[breadcrumb.length - 1].level >= block.level!) breadcrumb.pop();
      breadcrumb.push({ level: block.level!, text: block.headingText ?? '' });
      headingSinceLastSegment = true;
      continue;
    }
    if (block.kind === 'table') {
      segmentizeTable(block);
      continue;
    }
    if (block.kind === 'code' || block.kind === 'latex') {
      const wholeLength = block.end - block.start;
      if (wholeLength <= protectedLimit) {
        pushSegment({ start: block.start, end: block.end }, breadcrumbText(), wholeLength > size);
      } else {
        notes.push(
          protectedLimit < ABSOLUTE_CHUNK_SIZE_CEILING
            ? `受保护区（代码块/公式）超出 2×size（${protectedLimit} 字），已在换行边界自动切分。`
            : '受保护区（代码块/公式）超过 7500 rune，已在换行边界强制切开。',
        );
        for (const piece of forceSplitLines(scan, block.lines, protectedLimit)) {
          pushSegment(piece, breadcrumbText(), piece.end - piece.start > size);
        }
      }
      continue;
    }
    // paragraph: recursive separator split
    for (const piece of splitRange(scan, block.start, block.end, 0, separators, size)) {
      pushSegment(piece, breadcrumbText(), piece.end - piece.start > size);
    }
  }

  // A document made only of headings produces no segments: heading text lives
  // in the breadcrumb, never in a body block. That would fail validation with
  // "no chunks" although the source is not empty (OCR results of a title-only
  // image, a converted document with just section titles). The scanned range
  // becomes one chunk instead — here the headings ARE the content.
  if (segments.length === 0 && blocks.length > 0) {
    const start = blocks[0].start;
    const end = blocks[blocks.length - 1].end;
    if (end > start) pushSegment({ start, end }, undefined, end - start > size);
  }

  // Assembly: pack segments up to the size budget; oversized segments stand
  // alone; overlap carries the previous chunk's tail at a semantic boundary.
  const chunks: ChunkPiece[] = [];
  type OpenChunk = { start: number; end: number; contextHeader?: string };
  let current: OpenChunk | undefined;
  const emit = (chunk: OpenChunk) => {
    chunks.push({
      content: cps.slice(chunk.start, chunk.end).join(''),
      start: chunk.start,
      end: chunk.end,
      ...(chunk.contextHeader === undefined ? {} : { contextHeader: chunk.contextHeader }),
    });
  };

  for (const segment of segments) {
    // Merge only within one section: `overlapAllowed` is false exactly when a
    // heading was scanned since the previous segment — merging anyway would
    // leak the heading line into content (it must live in contextHeader).
    if (current && segment.overlapAllowed && !segment.oversized && segment.end - current.start <= size) {
      current.end = segment.end;
      continue;
    }
    const previous = current ?? chunks[chunks.length - 1];
    if (current) {
      emit(current);
      current = undefined;
    }
    let start = segment.start;
    if (segment.overlapAllowed && overlap > 0 && !segment.oversized && previous) {
      const boundary = findOverlapBoundary(scan, previous.start, previous.end, Math.min(overlap, Math.floor(size / 2)));
      if (boundary !== undefined && segment.end - boundary <= size) start = boundary;
    }
    current = { start, end: segment.end, contextHeader: segment.contextHeader };
    if (segment.oversized) {
      emit(current);
      current = undefined;
    }
  }
  if (current) emit(current);

  if (chunks.length > maxChunks) {
    throw new KbError('KB_CHUNK_LIMIT', `切分结果 ${chunks.length} 块，超出单文档上限 ${maxChunks}。`, {
      chunks: chunks.length,
      maxChunks,
    });
  }
  return { chunks, notes, totalCodePoints: utf16ToCp[text.length] };
}
