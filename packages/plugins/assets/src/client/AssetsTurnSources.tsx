import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { assetFileUrl, type AssetSpace, type CompiledTurnCitationsDto } from './management.js';

export interface AssetsSourceItem {
  readonly index?: number;
  readonly handle?: string;
  readonly space?: AssetSpace;
  readonly node_id?: string;
  readonly document_name: string;
  readonly location?: string;
  readonly chunk_id: string;
  readonly excerpt?: string;
  readonly table_only_metadata?: boolean;
}

export interface AssetsTurnSourceView {
  readonly text: string;
  readonly cited: readonly AssetsSourceItem[];
  readonly other: readonly AssetsSourceItem[];
  readonly invalidHandles: readonly string[];
}

interface SnapshotLike {
  readonly sessionId?: string;
  readonly id?: string;
  readonly locations?: { readonly getTurn?: (t: number) => Iterable<string> };
  readonly nodes?: {
    readonly get?: (k: string) => {
      readonly kind?: string;
      readonly messageId?: unknown;
      readonly turn?: unknown;
      readonly location?: { readonly turn?: unknown };
      readonly data?: {
        readonly blocks?: unknown;
        readonly finalNode?: { readonly blocks?: unknown; readonly messageId?: unknown; readonly turn?: unknown };
        readonly closing?: { readonly finalNode?: { readonly blocks?: unknown; readonly messageId?: unknown; readonly turn?: unknown } } | null;
        readonly turn?: unknown;
        readonly messageId?: unknown;
        readonly root?: {
          readonly kind?: string;
          readonly call?: { readonly name?: string };
          readonly name?: string;
          readonly presentationMeta?: {
            readonly version?: number;
            readonly sources?: readonly Record<string, unknown>[];
          };
        };
      };
    } | undefined;
    readonly values?: () => Iterable<unknown>;
  };
  readonly timeline?: { readonly turnOrder?: readonly number[] };
  readonly legacy?: { readonly nodes?: readonly unknown[] };
}

function textOfBlocks(holder: unknown): string[] {
  const blocks = (holder as { readonly blocks?: readonly { kind?: string; text?: unknown }[] } | undefined)?.blocks;
  if (!Array.isArray(blocks)) return [];
  return blocks
    .filter((b) => b?.kind === 'text' && typeof b.text === 'string' && b.text !== '')
    .map((b) => String(b.text));
}

function answerTextOf(snapshot: unknown, turn: number): string {
  const snap = snapshot as SnapshotLike;
  const parts: string[] = [];
  let tailClosing: unknown;
  for (const key of snap.locations?.getTurn?.(turn) ?? []) {
    const node = snap.nodes?.get?.(key);
    if (!node) continue;
    if (node.kind === 'assistant' || node.kind === 'assistant-step') {
      const direct = textOfBlocks(node.data);
      parts.push(...(direct.length ? direct : textOfBlocks(node.data?.finalNode)));
    } else if (node.kind === 'turn-tail') {
      tailClosing = node.data?.closing;
    }
  }
  if (parts.length > 0) return parts.join('\n');
  if (tailClosing) {
    const closingParts = textOfBlocks((tailClosing as { finalNode?: unknown }).finalNode ?? tailClosing);
    if (closingParts.length > 0) return closingParts.join('\n');
  }
  for (const raw of snap.legacy?.nodes ?? []) {
    const node = raw as { kind?: string; turn?: number } | null | undefined;
    if (node?.kind === 'assistant' && node.turn === turn) parts.push(...textOfBlocks(node));
  }
  return parts.join('\n');
}

function inspectTurnState(snapshot: unknown, turn: number): {
  readonly searched: boolean;
  readonly isV2: boolean;
  readonly settled: boolean;
  readonly text: string;
  readonly legacySources: readonly AssetsSourceItem[];
} {
  const snap = snapshot as SnapshotLike;
  let searched = false;
  let isV2 = false;
  let settled = false;
  const legacySources: AssetsSourceItem[] = [];
  const seenLegacy = new Set<string>();

  for (const key of snap.locations?.getTurn?.(turn) ?? []) {
    const node = snap.nodes?.get?.(key);
    if (!node) continue;
    if (node.kind === 'turn-tail' && node.data?.closing !== null && node.data?.closing !== undefined) {
      settled = true;
    }
    if (node.kind === 'tool-call') {
      const root = node.data?.root;
      if (root?.kind !== 'tool-result') continue;
      const name = root.call?.name ?? root.name;
      if (name === 'asset_search' || name === 'asset_read' || name === 'table_inspect' || name === 'kb_search' || name === 'kb_ask') {
        searched = true;
        const meta = root.presentationMeta;
        if (meta?.version === 2) {
          isV2 = true;
        } else if (Array.isArray(meta?.sources)) {
          for (const raw of meta.sources) {
            if (!raw || typeof raw !== 'object' || typeof raw.document_name !== 'string') continue;
            const cid = typeof raw.chunk_id === 'string' ? raw.chunk_id : `${raw.document_name}:${raw.index ?? ''}`;
            if (seenLegacy.has(cid)) continue;
            seenLegacy.add(cid);
            legacySources.push({
              ...(typeof raw.index === 'number' ? { index: raw.index } : {}),
              ...(typeof raw.handle === 'string' ? { handle: raw.handle } : {}),
              ...(raw.space === 'my' || raw.space === 'team' ? { space: raw.space } : {}),
              ...(typeof raw.node_id === 'string' ? { node_id: raw.node_id } : {}),
              document_name: raw.document_name,
              ...(typeof raw.location === 'string' ? { location: raw.location } : {}),
              chunk_id: cid,
              ...(typeof raw.excerpt === 'string' ? { excerpt: raw.excerpt } : {}),
              ...(raw.table_only_metadata === true ? { table_only_metadata: true } : {}),
            });
          }
        }
      }
    }
  }
  legacySources.sort((a, b) => (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER));
  return { searched, isV2, settled, text: answerTextOf(snapshot, turn), legacySources };
}

/**
 * Pure turn view resolver:
 * - New v2 turns consume authoritative `compiled` citations from `TurnCitationStore`.
 * - Historical pre-M7 turns fall back to safe read-only replay of persisted `tool-result` sources.
 */
export function resolveTurnSourceView(
  snapshot: unknown,
  turn: number,
  compiled?: CompiledTurnCitationsDto,
): AssetsTurnSourceView | null {
  const info = inspectTurnState(snapshot, turn);
  if (compiled) {
    if (!compiled.sources.length && !compiled.unusedCandidates.length && !compiled.invalidHandles.length) return null;
    return {
      text: info.text,
      cited: compiled.sources,
      other: compiled.unusedCandidates,
      invalidHandles: compiled.invalidHandles,
    };
  }
  if (!info.isV2 && info.legacySources.length > 0) {
    return {
      text: info.text,
      cited: info.legacySources,
      other: [],
      invalidHandles: [],
    };
  }
  return null;
}

export function turnForMessageId(snapshot: unknown, messageId: string): number | undefined {
  if (!messageId) return undefined;
  const snap = snapshot as SnapshotLike;
  const matches = (node: any): boolean => {
    if (!node || typeof node !== 'object') return false;
    if (node.kind === 'turn-tail') return node.data?.closing?.finalNode?.messageId === messageId;
    if (node.kind === 'assistant' || node.kind === 'assistant-step') {
      return node.messageId === messageId || node.data?.messageId === messageId || node.data?.finalNode?.messageId === messageId;
    }
    return false;
  };
  const turnOf = (node: any): number | undefined => {
    const candidates = [node?.data?.turn, node?.data?.finalNode?.turn, node?.location?.turn?.turn, node?.location?.turn, node?.turn];
    for (const c of candidates) if (typeof c === 'number' && Number.isInteger(c)) return c;
    return undefined;
  };
  if (typeof snap.nodes?.values === 'function') {
    for (const node of snap.nodes.values()) {
      if (matches(node)) {
        const t = turnOf(node);
        if (t !== undefined) return t;
      }
    }
  }
  for (const t of snap.timeline?.turnOrder ?? []) {
    for (const key of snap.locations?.getTurn?.(t) ?? []) {
      const node = snap.nodes?.get?.(key);
      if (matches(node)) return t;
    }
  }
  for (const node of snap.legacy?.nodes ?? []) {
    if (matches(node)) {
      const t = turnOf(node);
      if (t !== undefined) return t;
    }
  }
  return undefined;
}

export function buildCitationAppendix(view: Pick<AssetsTurnSourceView, 'cited' | 'invalidHandles'>): string {
  const blocks: string[] = [];
  const lines = [...view.cited]
    .sort((a, b) => (a.index ?? 9999) - (b.index ?? 9999))
    .map((s) => `${typeof s.index === 'number' ? `[${s.index}] ` : ''}${s.document_name}${s.location ? `，${s.location}` : ''}`);
  if (lines.length) blocks.push(['参考来源', ...lines].join('\n'));
  if (view.invalidHandles.length) {
    blocks.push(`注：已移除不存在的引用句柄：${view.invalidHandles.map((h) => `[^${h}]`).join('、')}，未伪造来源条目。`);
  }
  return blocks.join('\n\n');
}

export function composeAnswerWithSources(view: AssetsTurnSourceView): string {
  const body = view.text.replace(/\s+$/, '');
  const appendix = buildCitationAppendix(view);
  return appendix ? `${body}\n\n---\n\n${appendix}` : body;
}

function answerExportFileName(text: string, at: Date = new Date()): string {
  const firstLine = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  const title = firstLine
    .replace(/^#{1,6}\s*/, '')
    .replace(/[`*_>#]/g, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `${title || '回答'}-${stamp}.md`;
}

function useCompiledTurnCitations(
  sid: string | undefined,
  turn: number | undefined,
  searched: boolean,
  settled: boolean,
  hasText: boolean,
  loadCompiledTurns?: (sessionId: string) => Promise<readonly CompiledTurnCitationsDto[]>,
): CompiledTurnCitationsDto | undefined {
  const [compiled, setCompiled] = useState<CompiledTurnCitationsDto | undefined>(undefined);
  const fetchedSettledRef = useRef(false);

  // Reset per turn/session change
  useEffect(() => {
    fetchedSettledRef.current = false;
    setCompiled(undefined);
  }, [sid, turn]);

  // Fetch once when settled (or when text finishes on tool-backed turns) so live streaming
  // and direct-fed selected documents (zero tool calls) never miss `commitTurn`.
  useEffect(() => {
    if (!sid || turn === undefined || !loadCompiledTurns) return;
    if (!settled && !(searched && hasText)) return;
    if (!hasText && !searched) return;
    if (settled && fetchedSettledRef.current) return;
    let cancelled = false;
    void loadCompiledTurns(sid)
      .then((turns) => {
        if (cancelled) return;
        const hit = turns.find((t) => t.turn === turn);
        if (hit) {
          setCompiled(hit);
          if (settled) fetchedSettledRef.current = true;
        } else if (settled) {
          // One brief retry in case `commitTurn` disk flush raced with `closing` frame.
          setTimeout(() => {
            if (cancelled) return;
            void loadCompiledTurns(sid)
              .then((retryTurns) => {
                if (cancelled) return;
                fetchedSettledRef.current = true;
                const retryHit = retryTurns.find((t) => t.turn === turn);
                if (retryHit) setCompiled(retryHit);
              })
              .catch(() => {});
          }, 180);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [searched, settled, hasText, sid, turn, loadCompiledTurns]);

  return compiled;
}

const css = `
.wd-asrc{margin:10px 0 4px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);overflow:hidden;font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-secondary,#4b5563)}
.wd-asrc-head{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary,#111827)}
.wd-asrc-head small{margin-left:auto;color:var(--dsw-alias-label-tertiary,#6b7280);font-weight:400;font-size:12px}
.wd-asrc-list{margin:0;padding:0;list-style:none;max-height:360px;overflow:auto}
.wd-asrc-item{padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1,#f1f5f9);cursor:pointer;transition:background .12s ease}
.wd-asrc-item:first-child{border-top:0}
.wd-asrc-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.08))}
.wd-asrc-item[data-expanded="true"]{background:color-mix(in srgb,#3b82f6 5%,var(--dsw-alias-bg-layer-1,transparent))}
.wd-asrc-name{display:flex;align-items:center;gap:8px;min-width:0}
.wd-asrc-idx{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:20px;padding:0 6px;border-radius:6px;background:#2563eb;color:#fff;font-size:12px;font-weight:700;line-height:1;letter-spacing:.02em}
.wd-asrc-title{font-size:14.5px;line-height:20px;font-weight:700;color:color-mix(in srgb,#3b82f6 76%,var(--dsw-alias-label-primary,#1d4ed8));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.wd-asrc-loc{flex:none;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#6b7280);white-space:nowrap}
.wd-asrc-right{margin-left:auto;display:inline-flex;align-items:center;gap:8px;flex:none}
.wd-asrc-link{font-size:12px;font-weight:500;color:color-mix(in srgb,#3b82f6 82%,var(--dsw-alias-label-primary,#2563eb));text-decoration:none;padding:1px 6px;border-radius:4px}
.wd-asrc-link:hover{background:color-mix(in srgb,#3b82f6 14%,transparent);text-decoration:underline}
.wd-asrc-chev{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280);transition:transform .14s ease}
.wd-asrc-item[data-expanded="true"] .wd-asrc-chev{transform:rotate(90deg)}
.wd-asrc-preview{margin-top:4px;font-size:12.5px;line-height:18px;color:var(--dsw-alias-label-secondary,#9ca3af);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-asrc-body{margin-top:6px;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.07));font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-primary,#e5e7eb);white-space:pre-wrap;word-break:break-word}
.wd-asrc-warn{margin:0;padding:7px 12px;color:color-mix(in srgb,#ef4444 85%,var(--dsw-alias-label-primary,#b42318));border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-asrc-more>summary{padding:8px 12px;cursor:pointer;color:var(--dsw-alias-label-tertiary,#6b7280);font-size:12px}
.wd-asrc-act{display:inline-flex;align-items:center;justify-content:center;width:calc(28px + var(--dsh-content-font-delta, 0px));height:calc(28px + var(--dsh-content-font-delta, 0px));padding:6px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary,#6b7280);cursor:pointer}
.wd-asrc-act:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#111827)}
.wd-asrc-act svg{width:calc(16px + var(--dsh-content-font-delta, 0px));height:calc(16px + var(--dsh-content-font-delta, 0px))}
`;

function singleLineExcerpt(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, '').trim())
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim();
}

function SourceItemRow({
  item,
  expanded,
  onToggle,
}: {
  readonly item: AssetsSourceItem;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): React.ReactElement {
  const hasExcerpt = Boolean(item.excerpt && item.excerpt.trim());
  const preview = hasExcerpt ? singleLineExcerpt(item.excerpt!) : '';
  return (
    <li
      className="wd-asrc-item"
      data-expanded={expanded ? 'true' : 'false'}
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggle();
        }
      }}
    >
      <div className="wd-asrc-name">
        {typeof item.index === 'number' ? (
          <span className="wd-asrc-idx">[{item.index}]</span>
        ) : null}
        <span className="wd-asrc-title" title={item.document_name}>
          {item.document_name}
        </span>
        {item.location ? <small className="wd-asrc-loc">{item.location}</small> : null}
        <span className="wd-asrc-right">
          {item.space && item.node_id ? (
            <a
              className="wd-asrc-link"
              href={assetFileUrl(item.space, item.node_id, true)}
              onClick={(e) => e.stopPropagation()}
            >
              原件
            </a>
          ) : null}
          {hasExcerpt ? (
            <span className="wd-asrc-chev" aria-hidden="true" title={expanded ? '收起正文' : '展开正文'}>
              ▸
            </span>
          ) : null}
        </span>
      </div>
      {hasExcerpt ? (
        expanded ? (
          <div className="wd-asrc-body">{item.excerpt}</div>
        ) : (
          <div className="wd-asrc-preview">{preview}</div>
        )
      ) : null}
    </li>
  );
}

export function AssetsTurnSources({
  turn,
  sessionId,
  useChat,
  loadCompiledTurns,
}: {
  readonly turn: { readonly turn: number };
  readonly sessionId?: unknown;
  readonly useChat: <T>(selector: (snapshot: unknown) => T) => T;
  readonly loadCompiledTurns?: (sessionId: string) => Promise<readonly CompiledTurnCitationsDto[]>;
}): React.ReactElement | null {
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const turnState = useChat((snap) => inspectTurnState(snap, turn.turn));
  const sid = useChat((snap) => {
    if (typeof sessionId === 'string' && sessionId) return sessionId;
    const raw = snap as SnapshotLike;
    return raw?.sessionId ?? raw?.id;
  });
  const compiled = useCompiledTurnCitations(
    sid,
    turn.turn,
    turnState.searched && turnState.isV2,
    turnState.settled,
    turnState.text.length > 0,
    loadCompiledTurns,
  );
  const view = useChat((snap) => resolveTurnSourceView(snap, turn.turn, compiled));

  useEffect(() => {
    setExpandedKeys(new Set());
  }, [sid, turn.turn]);

  if (!view) return null;

  const toggleKey = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <>
      <style>{css}</style>
      <section className="wd-asrc" aria-label="信息来源" data-source="assets-turn-tail">
        <div className="wd-asrc-head">
          <span>信息来源</span>
          <small>
            正文引用 {view.cited.length} 条
            {view.other.length ? ` · 另有 ${view.other.length} 条未引用` : ''}
          </small>
        </div>
        {view.invalidHandles.length ? (
          <p className="wd-asrc-warn" data-invalid-handles={view.invalidHandles.join(',')}>
            已移除不存在的引用句柄：{view.invalidHandles.map((h) => `[^${h}]`).join('、')}，未伪造来源条目。
          </p>
        ) : null}
        {view.cited.length ? (
          <ul className="wd-asrc-list">
            {view.cited.map((item, idx) => {
              const rowKey = `cited:${item.index ?? idx}:${item.chunk_id}`;
              return (
                <SourceItemRow
                  key={rowKey}
                  item={item}
                  expanded={expandedKeys.has(rowKey)}
                  onToggle={() => toggleKey(rowKey)}
                />
              );
            })}
          </ul>
        ) : null}
        {view.other.length ? (
          <details className="wd-asrc-more">
            <summary>其他参考检索结果（{view.other.length} 条，正文未引用）</summary>
            <ul className="wd-asrc-list">
              {view.other.map((item, idx) => {
                const rowKey = `other:${item.handle ?? idx}:${item.chunk_id}`;
                return (
                  <SourceItemRow
                    key={rowKey}
                    item={item}
                    expanded={expandedKeys.has(rowKey)}
                    onToggle={() => toggleKey(rowKey)}
                  />
                );
              })}
            </ul>
          </details>
        ) : null}
      </section>
    </>
  );
}

/**
 * Native `conversation.chat.assistant-actions` icons (B5-003):
 * copy answer + aligned `[1]..[m]` sources, or export Markdown.
 */
export function AssetsAssistantActions({
  messageId,
  sessionId,
  useChat,
  loadCompiledTurns,
}: {
  readonly messageId: unknown;
  readonly sessionId?: unknown;
  readonly useChat: <T>(selector: (snapshot: unknown) => T) => T;
  readonly loadCompiledTurns?: (sessionId: string) => Promise<readonly CompiledTurnCitationsDto[]>;
}): React.ReactElement | null {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const turn = useChat((snap) => turnForMessageId(snap, String(messageId ?? '')));
  const sid = useChat((snap) => {
    if (typeof sessionId === 'string' && sessionId) return sessionId;
    const raw = snap as SnapshotLike;
    return raw?.sessionId ?? raw?.id;
  });
  const turnState = useChat((snap) => (turn !== undefined ? inspectTurnState(snap, turn) : undefined));
  const compiled = useCompiledTurnCitations(
    sid,
    turn,
    Boolean(turnState?.searched && turnState?.isV2),
    Boolean(turnState?.settled),
    Boolean(turnState?.text.length),
    loadCompiledTurns,
  );
  const view = useChat((snap) => (turn !== undefined ? resolveTurnSourceView(snap, turn, compiled) : null));

  if (!view) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(composeAnswerWithSources(view));
      setCopyState('copied');
      setTimeout(() => setCopyState('idle'), 1600);
    } catch {
      setCopyState('failed');
      setTimeout(() => setCopyState('idle'), 1600);
    }
  };

  const handleExport = () => {
    const blob = new Blob([composeAnswerWithSources(view)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = answerExportFileName(view.text);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const copyLabel = copyState === 'copied' ? '已复制正文与来源' : copyState === 'failed' ? '复制失败' : '复制正文与来源';
  return (
    <>
      <style>{css}</style>
      <button
        type="button"
        className="wd-asrc-act"
        data-action="copy-answer-with-sources"
        aria-label={copyLabel}
        title={copyLabel}
        onClick={() => void handleCopy()}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="5" width="8" height="9" rx="1.5" />
          <path d="M3.5 11H3a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 3 2h5.5A1.5 1.5 0 0 1 10 3.5V4" />
        </svg>
      </button>
      <button
        type="button"
        className="wd-asrc-act"
        data-action="export-answer-markdown"
        aria-label="导出回答与来源（Markdown）"
        title="导出回答与来源（Markdown）"
        onClick={handleExport}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.5v7.5M5 7l3 3 3-3" />
          <path d="M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5" />
        </svg>
      </button>
    </>
  );
}

export { answerTextOf };
