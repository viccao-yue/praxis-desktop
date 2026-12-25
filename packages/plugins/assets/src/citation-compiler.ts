/**
 * Deterministic citation handle allocator & stream compiler (B5-003).
 *
 * Owned directly by `workdsh-plugin-assets` so deleting `workdsh-plugin-knowledge`
 * preserves 100% of deterministic `[1]..[m]` compilation across body, turnTail,
 * copy, export Markdown, and replay.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type CitationStreamChunk =
  | { readonly type: 'text-delta'; readonly index: number; readonly text: string }
  | { readonly type: 'block-end'; readonly index: number; readonly block: { readonly type: string; readonly text?: string; [key: string]: unknown } }
  | { readonly type: 'finish'; readonly reason: { readonly kind: string; [key: string]: unknown }; [key: string]: unknown }
  | { readonly type: string; [key: string]: unknown };

export interface CitationCandidate {
  readonly handle: string;
  readonly space?: 'my' | 'team';
  readonly node_id?: string;
  readonly asset_handle?: string;
  readonly kb_id: string;
  readonly asset_id?: string;
  readonly collection_id?: string;
  readonly document_id: string;
  readonly document_name: string;
  readonly chunk_id: string;
  readonly location?: string;
  readonly char_offset?: number;
  readonly total_chars?: number;
  readonly excerpt: string;
  readonly score: number;
  readonly table_only_metadata?: boolean;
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

function createState(candidates: readonly CitationCandidate[]): CompilerState {
  const byHandle = new Map<string, CitationCandidate>();
  const deduped: CitationCandidate[] = [];
  for (const item of candidates) {
    if (!item.handle || byHandle.has(item.handle)) continue;
    byHandle.set(item.handle, item);
    deduped.push(item);
  }
  return {
    byHandle,
    allCandidates: deduped,
    assigned: new Map(),
    sources: [],
    invalidSet: new Set(),
    invalidHandles: [],
  };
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

function snapshotResult(state: CompilerState, text: string): CompiledCitationResult {
  return {
    text,
    sources: [...state.sources],
    unusedCandidates: state.allCandidates.filter((item) => !state.assigned.has(item.handle)),
    invalidHandles: [...state.invalidHandles],
  };
}

export function compileCitationText(
  rawText: string,
  candidates: readonly CitationCandidate[],
): CompiledCitationResult {
  const state = createState(candidates);
  const block = new TextBlockCompiler(state);
  return snapshotResult(state, block.push(rawText) + block.flush());
}

export async function* compileCitationStream<T extends CitationStreamChunk>(
  source: AsyncIterable<T>,
  candidates: readonly CitationCandidate[],
  onCommitted?: (result: CompiledCitationResult, finishKind: string) => void,
): AsyncIterable<T> {
  const state = createState(candidates);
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
      if (rewritten.length > 0) yield { ...chunk, text: rewritten };
      continue;
    }
    if (chunk.type === 'block-end' && typeof chunk.index === 'number' && (chunk.block as { type?: string } | undefined)?.type === 'text') {
      const block = chunk.block as { type: 'text'; text: string; [key: string]: unknown };
      const compiler = blocks.get(chunk.index);
      if (compiler) {
        const tail = compiler.flush();
        if (tail.length > 0) yield { type: 'text-delta', index: chunk.index, text: tail } as unknown as T;
        yield { ...chunk, block: { ...block, text: compiler.fullText() } };
        blocks.delete(chunk.index);
        continue;
      }
      const single = new TextBlockCompiler(state);
      yield { ...chunk, block: { ...block, text: single.push(block.text) + single.flush() } };
      continue;
    }
    if (chunk.type === 'finish') {
      for (const [index, compiler] of blocks.entries()) {
        const tail = compiler.flush();
        if (tail.length > 0) yield { type: 'text-delta', index, text: tail } as unknown as T;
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
  readonly preStepForTurn: Map<string, CitationCandidate>;
  readonly allForTurn: Map<string, CitationCandidate>;
  readonly committedByTurn: Map<number, CompiledTurnCitations>;
}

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
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { turns?: Record<string, CompiledTurnCitations> };
        if (parsed.turns && typeof parsed.turns === 'object') {
          for (const rec of Object.values(parsed.turns)) {
            if (rec && typeof rec.turn === 'number') committedByTurn.set(rec.turn, rec);
          }
        }
      } catch {
        // Ignore corrupt sidecar
      }
    }
    state = {
      turn: 0,
      nextSeq: 1,
      byChunkKey: new Map(),
      byToolCall: new Map(),
      preStepForTurn: new Map(),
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

  noteTurn(sessionId: string, turn: number): void {
    const state = this.ensureSession(sessionId);
    if (state.turn === turn) return;
    state.turn = turn;
    state.nextSeq = 1;
    state.byChunkKey.clear();
    state.preStepForTurn.clear();
    state.allForTurn.clear();
  }

  /**
   * Register a direct-fed (`agent/pre-step`) selected asset as a first-class citation candidate
   * for the active turn so citing it produces deterministic `[1]..[m]` & bottom source cards
   * even without calling `asset_search`.
   */
  registerTurnCandidate(
    sessionId: string,
    item: Omit<CitationCandidate, 'handle'>,
    chunkKey: string,
  ): CitationCandidate {
    const state = this.ensureSession(sessionId);
    let handle = state.byChunkKey.get(chunkKey);
    if (!handle) {
      handle = `r${state.nextSeq}`;
      state.nextSeq += 1;
      state.byChunkKey.set(chunkKey, handle);
    }
    const candidate: CitationCandidate = { ...item, handle };
    state.preStepForTurn.set(handle, candidate);
    state.allForTurn.set(handle, candidate);
    return candidate;
  }

  activeTurnOf(sessionId: string): number {
    return this.ensureSession(sessionId).turn;
  }

  registerToolCandidates(
    sessionId: string,
    toolCallId: string | undefined,
    items: readonly Omit<CitationCandidate, 'handle'>[],
    chunkKeyFor: (item: Omit<CitationCandidate, 'handle'>) => string,
  ): CitationCandidate[] {
    const state = this.ensureSession(sessionId);
    const out: CitationCandidate[] = [];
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
      out.push(candidate);
    }
    if (toolCallId) state.byToolCall.set(toolCallId, out);
    return out;
  }

  candidatesForTurn(sessionId: string, toolCallIds?: readonly string[]): CitationCandidate[] {
    const state = this.ensureSession(sessionId);
    const ordered: CitationCandidate[] = [];
    const seen = new Set<string>();
    for (const item of state.preStepForTurn.values()) {
      if (seen.has(item.handle)) continue;
      seen.add(item.handle);
      ordered.push(item);
    }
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
    const file = this.sessionFile(sessionId);
    if (file && this.dir) {
      mkdirSync(this.dir, { recursive: true });
      const turns: Record<string, CompiledTurnCitations> = {};
      for (const [k, v] of state.committedByTurn.entries()) turns[String(k)] = v;
      const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      writeFileSync(tmp, JSON.stringify({ sessionId, turns }, null, 2), 'utf8');
      renameSync(tmp, file);
    }
    return record;
  }

  getTurn(sessionId: string, turn: number): CompiledTurnCitations | undefined {
    return this.ensureSession(sessionId).committedByTurn.get(turn);
  }

  listSession(sessionId: string): readonly CompiledTurnCitations[] {
    return [...this.ensureSession(sessionId).committedByTurn.values()].sort((a, b) => a.turn - b.turn);
  }
}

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
