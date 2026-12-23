/**
 * Deterministic citation handle allocator & stream compiler (B5-003).
 *
 * Replaces `CitationRegistry` and the fragile `agent/inbox/claimed` integer
 * pre-numbering flow:
 * 1. Retrieval tools (`kb_search` / `kb_ask`) issue short, opaque per-turn
 *    handles (`r1`, `r2`, ..., rendered as `[^r1]`, `[^r2]`, ...).
 * 2. Inside the official `'llm/stream'` waterfall hook, text streams are
 *    compiled deterministically:
 *    - Valid handles outside code fences / inline code are rewritten to
 *      strictly sequential `[1]..[m]` in FIRST-APPEARANCE order (repeats reuse
 *      the same index).
 *    - Invalid / hallucinated handles are stripped and logged in
 *      `invalidHandles` (never fabricating a source entry).
 *    - Unused candidates are excluded from `1..m` and recorded separately in
 *      `unusedCandidates` without main numbers.
 * 3. Only committed terminal finishes (`stop`, `tool-calls`, `max-tokens`)
 *    persist the compiled turn record atomically to disk so `turnTail`, copy,
 *    export Markdown, and historical replay share 100% identical state.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Structural slice of `@deepseek-ai/dsh-llm` `StreamChunk` so we avoid adding an extra runtime peer. */
export type CitationStreamChunk =
  | { readonly type: 'text-delta'; readonly index: number; readonly text: string }
  | { readonly type: 'block-end'; readonly index: number; readonly block: { readonly type: string; readonly text?: string; [key: string]: unknown } }
  | { readonly type: 'finish'; readonly reason: { readonly kind: string; [key: string]: unknown }; [key: string]: unknown }
  | { readonly type: string; [key: string]: unknown };

export interface CitationCandidate {
  readonly handle: string;
  readonly kb_id: string;
  readonly asset_id?: string;
  readonly collection_id?: string;
  readonly document_id: string;
  readonly document_name: string;
  readonly chunk_id: string;
  readonly location?: string;
  readonly excerpt: string;
  readonly score: number;
}

export interface CompiledSourceItem extends CitationCandidate {
  readonly index: number;
}

export interface CompiledCitationResult {
  readonly text: string;
  readonly sources: readonly CompiledSourceItem[];
  readonly unusedCandidates: readonly CitationCandidate[];
  readonly invalidHandles: readonly string[];
}

export interface CompiledTurnCitations {
  readonly version: 2;
  readonly sessionId: string;
  readonly turn: number;
  readonly compiledAt: string;
  readonly sources: readonly CompiledSourceItem[];
  readonly unusedCandidates: readonly CitationCandidate[];
  readonly invalidHandles: readonly string[];
}

const HANDLE_RE = /^\[\^(r[a-z0-9_-]{1,16})\]/;
const PARTIAL_HANDLE_RE = /^\[\^(?:r[a-z0-9_-]{0,16})?$/;
const MAX_CACHED_SESSIONS = 500;

interface CompilerState {
  readonly byHandle: ReadonlyMap<string, CitationCandidate>;
  readonly allCandidates: readonly CitationCandidate[];
  readonly assigned: Map<string, number>;
  readonly sources: CompiledSourceItem[];
  readonly invalidSet: Set<string>;
  readonly invalidHandles: string[];
}

function createState(
  candidates: readonly CitationCandidate[],
  seed?: { readonly assigned?: ReadonlyMap<string, number>; readonly invalidHandles?: readonly string[] },
): CompilerState {
  const byHandle = new Map<string, CitationCandidate>();
  const deduped: CitationCandidate[] = [];
  for (const item of candidates) {
    if (!item.handle || byHandle.has(item.handle)) continue;
    byHandle.set(item.handle, item);
    deduped.push(item);
  }
  const assigned = new Map<string, number>();
  const sources: CompiledSourceItem[] = [];
  if (seed?.assigned) {
    const ordered = [...seed.assigned.entries()].sort((a, b) => a[1] - b[1]);
    for (const [handle, index] of ordered) {
      const candidate = byHandle.get(handle);
      if (!candidate) continue;
      assigned.set(handle, index);
      sources.push({ ...candidate, index });
    }
  }
  const invalidSet = new Set<string>(seed?.invalidHandles ?? []);
  const invalidHandles = [...invalidSet];
  return { byHandle, allCandidates: deduped, assigned, sources, invalidSet, invalidHandles };
}

function resolveHandle(state: CompilerState, handle: string): string {
  const candidate = state.byHandle.get(handle);
  if (!candidate) {
    if (!state.invalidSet.has(handle)) {
      state.invalidSet.add(handle);
      state.invalidHandles.push(handle);
    }
    return '';
  }
  const existing = state.assigned.get(handle);
  if (existing !== undefined) return `[${existing}]`;
  const nextIndex = state.sources.length + 1;
  state.assigned.set(handle, nextIndex);
  state.sources.push({ ...candidate, index: nextIndex });
  return `[${nextIndex}]`;
}

function snapshotResult(state: CompilerState, text: string): CompiledCitationResult {
  const unusedCandidates = state.allCandidates.filter((item) => !state.assigned.has(item.handle));
  return {
    text,
    sources: [...state.sources],
    unusedCandidates,
    invalidHandles: [...state.invalidHandles],
  };
}

class TextBlockCompiler {
  private pending = '';
  private assembled = '';
  private atLineStart = true;
  private fenceChar: '`' | '~' | null = null;
  private fenceLen = 0;
  private fenceLineBuf = '';
  private inInlineCode = false;
  private inlineTickLen = 0;

  constructor(private readonly state: CompilerState) {}

  push(chunk: string): string {
    this.pending += chunk;
    const out = this.drain(false);
    this.assembled += out;
    return out;
  }

  flush(): string {
    const out = this.drain(true);
    this.assembled += out;
    return out;
  }

  fullText(): string {
    return this.assembled;
  }

  private drain(final: boolean): string {
    let out = '';
    let i = 0;
    const buf = this.pending;

    while (i < buf.length) {
      const ch = buf[i]!;

      // Track fenced code blocks (``` / ~~~) at line starts so code examples are never rewritten.
      if (this.fenceChar !== null) {
        out += ch;
        if (ch === '\n') {
          const trimmed = this.fenceLineBuf.trimStart();
          const marker = this.fenceChar.repeat(this.fenceLen);
          if (trimmed.startsWith(marker) && trimmed.slice(this.fenceLen).trim().length === 0) {
            this.fenceChar = null;
            this.fenceLen = 0;
          }
          this.fenceLineBuf = '';
          this.atLineStart = true;
        } else {
          this.fenceLineBuf += ch;
          this.atLineStart = false;
        }
        i += 1;
        continue;
      }

      if (this.atLineStart && !this.inInlineCode && (ch === '`' || ch === '~')) {
        let j = i;
        while (j < buf.length && buf[j] === ch) j += 1;
        if (j === buf.length && !final && j - i < 3) {
          this.pending = buf.slice(i);
          return out;
        }
        const run = j - i;
        if (run >= 3) {
          this.fenceChar = ch;
          this.fenceLen = run;
          this.fenceLineBuf = '';
          this.atLineStart = false;
          out += buf.slice(i, j);
          i = j;
          continue;
        }
      }

      // Track inline backtick spans (`...`).
      if (ch === '`') {
        let j = i;
        while (j < buf.length && buf[j] === '`') j += 1;
        if (j === buf.length && !final) {
          this.pending = buf.slice(i);
          return out;
        }
        const run = j - i;
        if (!this.inInlineCode) {
          this.inInlineCode = true;
          this.inlineTickLen = run;
        } else if (run === this.inlineTickLen) {
          this.inInlineCode = false;
          this.inlineTickLen = 0;
        }
        this.atLineStart = false;
        out += buf.slice(i, j);
        i = j;
        continue;
      }

      // Outside code: detect `[^r...]` handles.
      if (!this.inInlineCode && ch === '[') {
        const rest = buf.slice(i);
        const match = HANDLE_RE.exec(rest);
        if (match) {
          out += resolveHandle(this.state, match[1]!);
          this.atLineStart = false;
          i += match[0].length;
          continue;
        }
        if (!final && (rest === '[' || PARTIAL_HANDLE_RE.test(rest))) {
          this.pending = rest;
          return out;
        }
      }

      out += ch;
      this.atLineStart = ch === '\n';
      i += 1;
    }

    this.pending = '';
    return out;
  }
}

/** Pure single-shot compiler: maps handles in first-appearance order to `[1]..[m]`. */
export function compileCitationText(
  rawText: string,
  candidates: readonly CitationCandidate[],
): CompiledCitationResult {
  const state = createState(candidates);
  const block = new TextBlockCompiler(state);
  const text = block.push(rawText) + block.flush();
  return snapshotResult(state, text);
}

/**
 * Wraps an `AsyncIterable<StreamChunk>` from `'llm/stream'`.
 * Rewrites handles on both `text-delta` and `block-end` so live output and
 * persisted durable `AssistantMessage` text are 100% identical.
 * Commits the compiled mapping ONLY on non-error terminal finishes.
 */
export async function* compileCitationStream<T extends CitationStreamChunk>(
  source: AsyncIterable<T>,
  candidates: readonly CitationCandidate[],
  onCommitted?: (result: CompiledCitationResult, finishKind: string) => void,
  seed?: { readonly assigned?: ReadonlyMap<string, number>; readonly invalidHandles?: readonly string[] },
): AsyncIterable<T> {
  if (candidates.length === 0 && !source) return;
  const state = createState(candidates, seed);
  const blocks = new Map<number, TextBlockCompiler>();
  const getBlock = (index: number): TextBlockCompiler => {
    let compiler = blocks.get(index);
    if (!compiler) {
      compiler = new TextBlockCompiler(state);
      blocks.set(index, compiler);
    }
    return compiler;
  };

  for await (const chunk of source) {
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && typeof chunk.index === 'number') {
      const rewritten = getBlock(chunk.index).push(chunk.text);
      if (rewritten.length > 0) {
        yield { ...chunk, text: rewritten };
      }
      continue;
    }
    if (chunk.type === 'block-end' && typeof chunk.index === 'number' && (chunk.block as { type?: string } | undefined)?.type === 'text') {
      const block = chunk.block as { type: 'text'; text: string; [key: string]: unknown };
      const compiler = blocks.get(chunk.index);
      if (compiler) {
        const tail = compiler.flush();
        if (tail.length > 0) {
          yield { type: 'text-delta', index: chunk.index, text: tail } as unknown as T;
        }
        yield {
          ...chunk,
          block: { ...block, text: compiler.fullText() },
        };
        blocks.delete(chunk.index);
        continue;
      }
      const single = new TextBlockCompiler(state);
      const text = single.push(block.text) + single.flush();
      yield { ...chunk, block: { ...block, text } };
      continue;
    }
    if (chunk.type === 'finish') {
      for (const [index, compiler] of blocks.entries()) {
        const tail = compiler.flush();
        if (tail.length > 0) {
          yield { type: 'text-delta', index, text: tail } as unknown as T;
        }
      }
      blocks.clear();
      const kind = String((chunk.reason as { kind?: string } | undefined)?.kind ?? '');
      if (onCommitted && (kind === 'stop' || kind === 'tool-calls' || kind === 'max-tokens')) {
        onCommitted(snapshotResult(state, ''), kind);
      }
      yield chunk;
      continue;
    }
    yield chunk;
  }
}

interface SessionCandidateState {
  turn: number;
  nextSeq: number;
  readonly byChunkKey: Map<string, string>;
  readonly byToolCall: Map<string, CitationCandidate[]>;
  readonly allForTurn: Map<string, CitationCandidate>;
  readonly committedByTurn: Map<number, CompiledTurnCitations>;
}

/**
 * Durable per-session store for issued citation handles & compiled turn mappings.
 * Written atomically (`tmp` + `rename`) under `<storageRoot>/compiled-citations/`.
 */
export class TurnCitationStore {
  private readonly sessions = new Map<string, SessionCandidateState>();
  private readonly dir: string | undefined;

  constructor(storageRoot?: string) {
    this.dir = storageRoot ? join(storageRoot, 'compiled-citations') : undefined;
  }

  private sessionFile(sessionId: string): string | undefined {
    if (!this.dir) return undefined;
    const hash = createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
    return join(this.dir, `${hash}.json`);
  }

  private ensureSession(sessionId: string): SessionCandidateState {
    let state = this.sessions.get(sessionId);
    if (state) return state;
    const committedByTurn = new Map<number, CompiledTurnCitations>();
    const file = this.sessionFile(sessionId);
    if (file && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
          turns?: Record<string, CompiledTurnCitations>;
        };
        if (parsed.turns && typeof parsed.turns === 'object') {
          for (const record of Object.values(parsed.turns)) {
            if (record && typeof record.turn === 'number') {
              committedByTurn.set(record.turn, record);
            }
          }
        }
      } catch {
        // Corrupt sidecar degrades cleanly rather than breaking chat.
      }
    }
    state = {
      turn: 0,
      nextSeq: 1,
      byChunkKey: new Map(),
      byToolCall: new Map(),
      allForTurn: new Map(),
      committedByTurn,
    };
    this.sessions.set(sessionId, state);
    if (this.sessions.size > MAX_CACHED_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== undefined) this.sessions.delete(oldest);
    }
    return state;
  }

  /** Advance/reset active handle scope when a new turn enters `agent/pre-step`. */
  noteTurn(sessionId: string, turn: number): void {
    const state = this.ensureSession(sessionId);
    if (state.turn === turn) return;
    state.turn = turn;
    state.nextSeq = 1;
    state.byChunkKey.clear();
    state.allForTurn.clear();
  }

  activeTurnOf(sessionId: string): number {
    return this.ensureSession(sessionId).turn;
  }

  /** Allocate opaque handles (`r1`, `r2`, ...) for a tool call's citations. */
  registerToolCandidates(
    sessionId: string,
    toolCallId: string | undefined,
    items: readonly Omit<CitationCandidate, 'handle'>[],
    chunkKeyFor: (item: Omit<CitationCandidate, 'handle'>) => string,
  ): CitationCandidate[] {
    const state = this.ensureSession(sessionId);
    const results: CitationCandidate[] = [];
    for (const item of items) {
      const key = chunkKeyFor(item);
      let handle = state.byChunkKey.get(key);
      if (!handle) {
        handle = `r${state.nextSeq}`;
        state.nextSeq += 1;
        state.byChunkKey.set(key, handle);
      }
      const candidate: CitationCandidate = { ...item, handle };
      state.allForTurn.set(handle, candidate);
      results.push(candidate);
    }
    if (toolCallId) {
      state.byToolCall.set(toolCallId, results);
    }
    return results;
  }

  /** Retrieve candidates for the current turn, preferring exact toolCallIds from `options.messages`. */
  candidatesForTurn(sessionId: string, toolCallIds?: readonly string[]): CitationCandidate[] {
    const state = this.ensureSession(sessionId);
    const ordered: CitationCandidate[] = [];
    const seen = new Set<string>();
    if (toolCallIds && toolCallIds.length > 0) {
      for (const id of toolCallIds) {
        const list = state.byToolCall.get(id);
        if (!list) continue;
        for (const item of list) {
          if (seen.has(item.handle)) continue;
          seen.add(item.handle);
          ordered.push(item);
        }
      }
    }
    if (ordered.length > 0) return ordered;
    return [...state.allForTurn.values()];
  }

  commitTurn(sessionId: string, turn: number, result: CompiledCitationResult): CompiledTurnCitations {
    const state = this.ensureSession(sessionId);
    const record: CompiledTurnCitations = {
      version: 2,
      sessionId,
      turn,
      compiledAt: new Date().toISOString(),
      sources: result.sources,
      unusedCandidates: result.unusedCandidates,
      invalidHandles: result.invalidHandles,
    };
    state.committedByTurn.set(turn, record);
    this.persistSession(sessionId, state);
    return record;
  }

  getTurn(sessionId: string, turn: number): CompiledTurnCitations | undefined {
    return this.ensureSession(sessionId).committedByTurn.get(turn);
  }

  listSession(sessionId: string): readonly CompiledTurnCitations[] {
    const state = this.ensureSession(sessionId);
    return [...state.committedByTurn.values()].sort((a, b) => a.turn - b.turn);
  }

  private persistSession(sessionId: string, state: SessionCandidateState): void {
    const file = this.sessionFile(sessionId);
    if (!file || !this.dir) return;
    mkdirSync(this.dir, { recursive: true });
    const turns: Record<string, CompiledTurnCitations> = {};
    for (const [turn, record] of state.committedByTurn.entries()) {
      turns[String(turn)] = record;
    }
    const payload = JSON.stringify({ sessionId, turns }, null, 2);
    const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, payload, 'utf8');
    renameSync(tmp, file);
  }
}

/** Count user turns and collect toolCallIds since the last user message in `GenerateOptions.messages`. */
export function inspectTurnFromMessages(messages: readonly unknown[]): {
  readonly inferredTurn: number;
  readonly toolCallIds: readonly string[];
} {
  let inferredTurn = 0;
  let lastUserIdx = -1;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i] as { role?: string; source?: { kind?: string } } | null | undefined;
    if (msg?.role === 'user' && (msg.source?.kind === 'user' || msg.source === undefined)) {
      inferredTurn += 1;
      lastUserIdx = i;
    }
  }
  const toolCallIds: string[] = [];
  for (let i = lastUserIdx + 1; i < messages.length; i += 1) {
    const msg = messages[i] as { role?: string; source?: { kind?: string; callId?: string } } | null | undefined;
    if (msg?.role === 'tool' && typeof msg.source?.callId === 'string') {
      toolCallIds.push(msg.source.callId);
    }
  }
  return { inferredTurn: Math.max(1, inferredTurn), toolCallIds };
}
