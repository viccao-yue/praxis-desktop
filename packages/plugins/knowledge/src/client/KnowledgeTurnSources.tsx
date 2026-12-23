import * as React from 'react';
import { useEffect, useState } from 'react';
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { saveBlob, saveDownloadedFile, type DownloadedFile } from './download.js';
import type { CompiledTurnCitationsDto } from './management.js';

/**
 * 一轮回答结束后的「信息来源」显示框（B5-003）。
 *
 * 新轮次（`meta.version === 2`）：
 * - 直接消费 Host 落定端 `citation-compiler.ts` 编译并持久化的权威映射
 *   （`sources` 严格 `1..m`，`unusedCandidates` 收进默认折叠区且**不带主编号**，
 *   `invalidHandles` 显性告警）。
 * - 正文、来源框、复制正文+来源、导出 Markdown 四处 100% 同源；不再正则猜旧号、
 *   不再拼凑 `orphans`、不再有 `numbering: 'turn'` 双轨逻辑。
 *
 * 历史老会话（无 `meta.version === 2`）：
 * - 仅做安全只读回放（按持久化 `index` 排序原样展示），绝不崩溃。
 */
export interface KnowledgeSourceItem {
  readonly index?: number;
  readonly handle?: string;
  readonly document_name: string;
  readonly location?: string;
  readonly chunk_id: string;
  readonly excerpt?: string;
  readonly kb_id?: string;
  readonly document_id?: string;
}

export interface KnowledgeSourceMeta {
  readonly version?: number;
  readonly count: number;
  readonly truncated: boolean;
  readonly query?: string;
  readonly candidates?: readonly KnowledgeSourceItem[];
  readonly sources: readonly KnowledgeSourceItem[];
}

export const KB_SOURCE_TOOL_NAMES = ['kb_search', 'kb_ask'] as const;
export const SOURCE_PREVIEW_LINES = 3;
export const SOURCE_VISIBLE_ITEMS = 4;
export const SOURCE_ITEM_HEIGHT = 8 + 18 + 2 + SOURCE_PREVIEW_LINES * 18 + 8;
export const SOURCE_LIST_MAX_HEIGHT = SOURCE_VISIBLE_ITEMS * SOURCE_ITEM_HEIGHT + (SOURCE_VISIBLE_ITEMS - 1);

interface BlockLike {
  readonly kind?: string;
  readonly text?: unknown;
}

function textOfBlocks(holder: unknown): string[] {
  const blocks = (holder as { readonly blocks?: readonly BlockLike[] } | null | undefined)?.blocks;
  if (!Array.isArray(blocks)) return [];
  const parts: string[] = [];
  for (const block of blocks) {
    if (block?.kind === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text);
  }
  return parts;
}

function textOfAssistantData(data: unknown): string[] {
  const direct = textOfBlocks(data);
  if (direct.length > 0) return direct;
  return textOfBlocks((data as { readonly finalNode?: unknown } | null | undefined)?.finalNode);
}

export function answerTextOf(snapshot: ChatSnapshot, turn: number): string {
  const parts: string[] = [];
  let tailClosing: unknown;
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key);
    if (node === undefined) continue;
    if (node.kind === 'assistant' || node.kind === 'assistant-step') {
      parts.push(...textOfAssistantData(node.data));
    } else if (node.kind === 'turn-tail') {
      tailClosing = (node.data as { readonly closing?: unknown } | undefined)?.closing;
    }
  }
  if (parts.length > 0) return parts.join('\n');
  if (tailClosing !== undefined) {
    const closingParts = textOfAssistantData(tailClosing);
    if (closingParts.length > 0) return closingParts.join('\n');
  }
  const legacy = (snapshot.legacy as { readonly nodes?: readonly unknown[] } | undefined)?.nodes ?? [];
  for (const node of legacy) {
    const candidate = node as { readonly kind?: string; readonly turn?: number } | null | undefined;
    if (candidate?.kind !== 'assistant' || candidate.turn !== turn) continue;
    parts.push(...textOfBlocks(candidate));
  }
  return parts.join('\n');
}

function readSourceItems(rawList: unknown): KnowledgeSourceItem[] {
  if (!Array.isArray(rawList)) return [];
  const items: KnowledgeSourceItem[] = [];
  for (const raw of rawList) {
    if (raw === null || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.document_name !== 'string') continue;
    items.push({
      ...(typeof item.index === 'number' ? { index: item.index } : {}),
      ...(typeof item.handle === 'string' ? { handle: item.handle } : {}),
      document_name: item.document_name,
      ...(typeof item.location === 'string' ? { location: item.location } : {}),
      chunk_id: typeof item.chunk_id === 'string' ? item.chunk_id : '',
      ...(typeof item.excerpt === 'string' ? { excerpt: item.excerpt } : {}),
      ...(typeof item.kb_id === 'string' ? { kb_id: item.kb_id } : {}),
      ...(typeof item.document_id === 'string' ? { document_id: item.document_id } : {}),
    });
  }
  return items;
}

export function readSourceMeta(meta: unknown): KnowledgeSourceMeta | null {
  if (meta === null || typeof meta !== 'object') return null;
  const value = meta as Record<string, unknown>;
  if (typeof value.count !== 'number' || !Array.isArray(value.sources)) return null;
  return {
    ...(typeof value.version === 'number' ? { version: value.version } : {}),
    count: value.count,
    truncated: value.truncated === true,
    ...(typeof value.query === 'string' ? { query: value.query } : {}),
    ...(Array.isArray(value.candidates) ? { candidates: readSourceItems(value.candidates) } : {}),
    sources: readSourceItems(value.sources),
  };
}

export interface KnowledgeToolResult {
  readonly name: string | null;
  readonly meta: unknown;
}

interface ToolRootLike {
  readonly kind: string;
  readonly name?: string;
  readonly call?: { readonly name: string } | null;
  readonly meta?: unknown;
}

function toolResultsOf(snapshot: ChatSnapshot, turn: number): KnowledgeToolResult[] {
  const results: KnowledgeToolResult[] = [];
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key);
    if (node === undefined || node.kind !== 'tool-call') continue;
    const root = (node.data as { readonly root?: ToolRootLike }).root;
    if (root === undefined || root.kind !== 'tool-result') continue;
    const toolName = root.call?.name ?? (typeof root.name === 'string' && root.name !== '' ? root.name : null);
    results.push({ name: toolName, meta: root.meta });
  }
  return results;
}

export interface TurnSourceView {
  readonly text: string;
  readonly mode: 'compiled' | 'legacy';
  readonly cited: readonly KnowledgeSourceItem[];
  readonly other: readonly KnowledgeSourceItem[];
  readonly invalidHandles: readonly string[];
  readonly searched: boolean;
  readonly sessionId?: string;
}

/**
 * 纯函数视图投影：
 * - 当传入权威 `compiled` 记录（Host `citation-compiler.ts` 产物）时，直接使用 `sources` / `unusedCandidates` / `invalidHandles`。
 * - 当 `meta.version === 2` 但 `compiled` 尚未加载时，暂将候选放入折叠区（不赋主编号）。
 * - 历史老会话（无 `version: 2`）：安全只读回放，按持久化 `index` 排序展示。
 */
export function turnSourceView(
  snapshot: ChatSnapshot,
  turn: number,
  compiled?: CompiledTurnCitationsDto,
): TurnSourceView {
  const text = answerTextOf(snapshot, turn);
  const results = toolResultsOf(snapshot, turn);
  const metas: KnowledgeSourceMeta[] = [];
  let searched = false;
  for (const result of results) {
    if (result.name === null || !(KB_SOURCE_TOOL_NAMES as readonly string[]).includes(result.name)) continue;
    searched = true;
    const meta = readSourceMeta(result.meta);
    if (meta !== null) metas.push(meta);
  }

  if (compiled) {
    return {
      text,
      mode: 'compiled',
      cited: compiled.sources,
      other: compiled.unusedCandidates,
      invalidHandles: compiled.invalidHandles,
      searched: true,
    };
  }

  const isV2 = metas.some((meta) => meta.version === 2);
  if (isV2) {
    const seen = new Set<string>();
    const candidates: KnowledgeSourceItem[] = [];
    for (const meta of metas) {
      for (const item of meta.candidates ?? meta.sources) {
        const key = item.handle || item.chunk_id || `${item.document_name}\u0000${item.location ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({
          ...item,
          index: undefined, // 未编译候选绝不占主编号
        });
      }
    }
    return {
      text,
      mode: 'compiled',
      cited: [],
      other: candidates,
      invalidHandles: [],
      searched,
    };
  }

  // 历史老会话只读回放：不做正则猜号、不做双轨重排。
  const seen = new Set<string>();
  const legacyItems: KnowledgeSourceItem[] = [];
  for (const meta of metas) {
    for (const item of meta.sources) {
      const key = item.chunk_id === '' ? `${item.document_name}\u0000${item.location ?? ''}` : item.chunk_id;
      if (seen.has(key)) continue;
      seen.add(key);
      legacyItems.push(item);
    }
  }
  legacyItems.sort((a, b) => (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER));
  return {
    text,
    mode: 'legacy',
    cited: legacyItems,
    other: [],
    invalidHandles: [],
    searched,
  };
}

function sameSource(left: KnowledgeSourceItem, right: KnowledgeSourceItem): boolean {
  return left.index === right.index
    && left.handle === right.handle
    && left.chunk_id === right.chunk_id
    && left.document_name === right.document_name
    && left.location === right.location
    && left.excerpt === right.excerpt
    && left.kb_id === right.kb_id
    && left.document_id === right.document_id;
}

function sameView(left: TurnSourceView, right: TurnSourceView): boolean {
  if (left === right) return true;
  if (left.text !== right.text || left.searched !== right.searched || left.mode !== right.mode) return false;
  if (left.invalidHandles.length !== right.invalidHandles.length) return false;
  if (left.invalidHandles.some((value, idx) => value !== right.invalidHandles[idx])) return false;
  if (left.cited.length !== right.cited.length || left.other.length !== right.other.length) return false;
  return left.cited.every((source, idx) => sameSource(source, right.cited[idx]!))
    && left.other.every((source, idx) => sameSource(source, right.other[idx]!));
}

export function flattenLocation(location: string | undefined): string {
  if (location === undefined) return '';
  return location
    .split('\n')
    .map((line) => line.replace(/^#{1,6}\s*/, '').trim())
    .filter((line) => line.length > 0)
    .join(' › ');
}

export function citationLine(source: KnowledgeSourceItem): string {
  const place = flattenLocation(source.location);
  const label = typeof source.index === 'number' ? `[${source.index}] ` : '';
  return place === '' ? `${label}${source.document_name}` : `${label}${source.document_name}，${place}`;
}

export function invalidHandleNotice(handles: readonly string[]): string {
  return `已移除不存在的引用句柄：${handles.map((h) => `[^${h}]`).join('、')}`;
}

export function buildCitationAppendix(
  cited: readonly KnowledgeSourceItem[],
  invalidHandles: readonly string[] = [],
): string {
  const blocks: string[] = [];
  const lines = [...cited]
    .sort((left, right) => (left.index ?? Number.MAX_SAFE_INTEGER) - (right.index ?? Number.MAX_SAFE_INTEGER))
    .map(citationLine);
  if (lines.length > 0) blocks.push(['参考来源', ...lines].join('\n'));
  if (invalidHandles.length > 0) blocks.push(`注：${invalidHandleNotice(invalidHandles)}，未伪造来源条目。`);
  return blocks.join('\n\n');
}

export function composeAnswerWithSources(
  view: Pick<TurnSourceView, 'text' | 'cited' | 'invalidHandles'>,
): string {
  const body = view.text.replace(/\s+$/, '');
  const appendix = buildCitationAppendix(view.cited, view.invalidHandles);
  return appendix === '' ? body : `${body}\n\n---\n\n${appendix}`;
}

export function answerExportName(text: string, at: Date = new Date()): string {
  const firstLine = text.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? '';
  const title = firstLine
    .replace(/^#{1,6}\s*/, '')
    .replace(/[`*_>#]/g, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  const two = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`;
  return `${title === '' ? '回答' : title}-${stamp}.md`;
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface KnowledgeSourceHost {
  downloadDocument?: (kbId: string, documentId: string) => Promise<DownloadedFile>;
  loadCompiledTurns?: (sessionId: string) => Promise<readonly CompiledTurnCitationsDto[]>;
}

async function saveOriginal(host: KnowledgeSourceHost, source: KnowledgeSourceItem): Promise<void> {
  if (host.downloadDocument === undefined || source.kb_id === undefined || source.document_id === undefined) return;
  saveDownloadedFile(await host.downloadDocument(source.kb_id, source.document_id));
}

function sessionIdOfSnapshot(snapshot: ChatSnapshot): string | undefined {
  const raw = (snapshot as unknown as { readonly sessionId?: unknown; readonly id?: unknown });
  if (typeof raw?.sessionId === 'string' && raw.sessionId) return raw.sessionId;
  if (typeof raw?.id === 'string' && raw.id) return raw.id;
  return undefined;
}

export const sourceCardCss = `
.wd-kb-src{margin:10px 0 4px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-secondary)}
.wd-kb-src-head{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary)}
.wd-kb-src-head small{margin-left:auto;font-weight:400;color:var(--dsw-alias-label-tertiary)}
.wd-kb-src-list{display:grid;margin:0;padding:0;list-style:none;max-height:${SOURCE_LIST_MAX_HEIGHT}px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-label-caption) transparent}
.wd-kb-src-list::-webkit-scrollbar{width:8px}
.wd-kb-src-list::-webkit-scrollbar-thumb{background:var(--dsw-alias-label-caption);border-radius:4px;border:2px solid transparent;background-clip:content-box}
.wd-kb-src-list::-webkit-scrollbar-track{background:transparent}
.wd-kb-src-item{padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1);cursor:pointer;border-radius:0;background:transparent;outline:none}
.wd-kb-src-item:first-child{border-top:0}
.wd-kb-src-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-src-item:focus-visible{box-shadow:inset 0 0 0 2px var(--dsw-alias-border-l1)}
.wd-kb-src-name{display:flex;align-items:baseline;gap:6px;font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-kb-src-name em{font-style:normal;color:var(--dsw-alias-label-tertiary);font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-kb-src-get{margin-left:auto;flex:0 0 auto;border:0;background:transparent;padding:0 2px;font:inherit;color:var(--dsw-alias-label-tertiary);cursor:pointer;text-decoration:underline}
.wd-kb-src-get:hover{color:var(--dsw-alias-label-primary)}
.wd-kb-src-excerpt{margin-top:2px;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${SOURCE_PREVIEW_LINES};overflow:hidden}
.wd-kb-src-item[aria-expanded="true"] .wd-kb-src-excerpt{display:block;-webkit-line-clamp:unset;overflow:visible}
.wd-kb-src-more{border-top:1px solid var(--dsw-alias-border-l2)}
.wd-kb-src-more>summary{padding:7px 12px;cursor:pointer;color:var(--dsw-alias-label-tertiary);font-size:12px;list-style:none}
.wd-kb-src-more>summary::-webkit-details-marker{display:none}
.wd-kb-src-more>summary:hover{color:var(--dsw-alias-label-primary)}
.wd-kb-src-warn{margin:0;padding:7px 12px;border-bottom:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-status-danger-label,#b3261e)}
.wd-kb-src-warn:last-of-type{border-bottom:0}
`;

const turnActionCss = `
.wd-kb-turn-action{display:inline-flex;align-items:center;justify-content:center;width:calc(28px + var(--dsh-content-font-delta, 0px));height:calc(28px + var(--dsh-content-font-delta, 0px));padding:6px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.wd-kb-turn-action svg{width:calc(17px + var(--dsh-content-font-delta, 0px));height:calc(17px + var(--dsh-content-font-delta, 0px))}
@media(hover:hover){.wd-kb-turn-action:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}
.wd-kb-turn-action[data-state="copied"]{color:var(--dsw-alias-label-primary)}
.wd-kb-turn-action[data-state="failed"]{color:var(--dsw-alias-status-danger-label,#b3261e)}
`;

function SourceItem({
  source,
  host,
  numbered,
}: {
  source: KnowledgeSourceItem;
  host: KnowledgeSourceHost;
  numbered: boolean;
}): React.ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const excerpt = source.excerpt ?? '';
  const expandable = excerpt.length > 0;
  const downloadable = host.downloadDocument !== undefined
    && source.kb_id !== undefined
    && source.document_id !== undefined;
  const toggle = (): void => { if (expandable) setExpanded(value => !value); };
  const prefix = numbered && typeof source.index === 'number' ? `【${source.index}】` : '';
  return (
    <li
      className="wd-kb-src-item"
      data-expandable={expandable || undefined}
      {...(expandable ? { role: 'button', tabIndex: 0, 'aria-expanded': expanded } : {})}
      onClick={toggle}
      onKeyDown={(event: React.KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggle();
      }}
    >
      <div className="wd-kb-src-name">
        <span>{prefix}{source.document_name}</span>
        {source.location === undefined ? null : <em>{source.location}</em>}
        {downloadable ? (
          <button
            type="button"
            className="wd-kb-src-get"
            title={failed ? '原件不可用（可能已丢失），请重新上传' : '下载该来源的原文件'}
            onClick={(event: React.MouseEvent) => {
              event.stopPropagation();
              setFailed(false);
              void saveOriginal(host, source).catch(() => setFailed(true));
            }}
          >
            {failed ? '原件不可用' : '原件'}
          </button>
        ) : null}
      </div>
      {expandable ? <div className="wd-kb-src-excerpt">{excerpt}</div> : null}
    </li>
  );
}

function turnOfLocation(location: unknown): number | undefined {
  if (location === null || typeof location !== 'object') return undefined;
  const raw = (location as { readonly turn?: unknown }).turn;
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (raw !== null && typeof raw === 'object') {
    const nested = (raw as { readonly turn?: unknown }).turn;
    if (typeof nested === 'number' && Number.isInteger(nested)) return nested;
  }
  return undefined;
}

function turnOfNode(node: unknown): number | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const item = node as {
    readonly turn?: unknown;
    readonly location?: unknown;
    readonly data?: { readonly turn?: unknown; readonly finalNode?: { readonly turn?: unknown } };
  };
  if (typeof item.data?.turn === 'number' && Number.isInteger(item.data.turn)) return item.data.turn;
  if (typeof item.data?.finalNode?.turn === 'number' && Number.isInteger(item.data.finalNode.turn)) return item.data.finalNode.turn;
  const fromLocation = turnOfLocation(item.location);
  if (fromLocation !== undefined) return fromLocation;
  if (typeof item.turn === 'number' && Number.isInteger(item.turn)) return item.turn;
  return undefined;
}

function matchesMessageId(node: unknown, messageId: string): boolean {
  if (node === null || typeof node !== 'object') return false;
  const item = node as {
    readonly kind?: string;
    readonly messageId?: unknown;
    readonly data?: unknown;
  };
  if (item.kind === 'turn-tail') {
    const closing = (item.data as { readonly closing?: { readonly finalNode?: { readonly messageId?: unknown } } | null } | undefined)?.closing;
    return closing?.finalNode?.messageId === messageId;
  }
  if (item.kind === 'assistant-step' || item.kind === 'assistant') {
    if (item.messageId === messageId) return true;
    const data = item.data as { readonly messageId?: unknown; readonly finalNode?: { readonly messageId?: unknown } } | undefined;
    return data?.messageId === messageId || data?.finalNode?.messageId === messageId;
  }
  return false;
}

export function turnForMessageId(snapshot: ChatSnapshot, messageId: string): number | undefined {
  if (messageId === '') return undefined;
  const nodesObj = snapshot.nodes as unknown as { values?: () => Iterable<unknown> } | undefined;
  if (typeof nodesObj?.values === 'function') {
    for (const node of nodesObj.values()) {
      if (!matchesMessageId(node, messageId)) continue;
      const turn = turnOfNode(node);
      if (turn !== undefined) return turn;
    }
  }
  const turnOrder = (snapshot as unknown as { readonly timeline?: { readonly turnOrder?: readonly number[] } }).timeline?.turnOrder;
  if (Array.isArray(turnOrder)) {
    for (const turn of turnOrder) {
      for (const key of snapshot.locations.getTurn(turn)) {
        const node = snapshot.nodes.get(key);
        if (matchesMessageId(node, messageId)) return turn;
      }
    }
  }
  const legacy = (snapshot.legacy as { readonly nodes?: readonly unknown[] } | undefined)?.nodes ?? [];
  for (const node of legacy) {
    if (!matchesMessageId(node, messageId)) continue;
    const turn = turnOfNode(node);
    if (turn !== undefined) return turn;
  }
  return undefined;
}

const sameNullableView = (left: TurnSourceView | null, right: TurnSourceView | null): boolean =>
  left === right || (left !== null && right !== null && sameView(left, right));

function useCompiledTurn(
  sessionId: string | undefined,
  turn: number | undefined,
  active: boolean,
  loadCompiledTurns?: (sessionId: string) => Promise<readonly CompiledTurnCitationsDto[]>,
): CompiledTurnCitationsDto | undefined {
  const [compiled, setCompiled] = useState<CompiledTurnCitationsDto | undefined>(undefined);
  useEffect(() => {
    if (!active || !sessionId || turn === undefined || !loadCompiledTurns) return;
    let cancelled = false;
    void loadCompiledTurns(sessionId)
      .then((turns) => {
        if (cancelled) return;
        setCompiled(turns.find((item) => item.turn === turn));
      })
      .catch(() => {
        // 保持候选折叠态，不破坏对话呈现。
      });
    return () => { cancelled = true; };
  }, [active, sessionId, turn, loadCompiledTurns]);
  return compiled;
}

export interface KnowledgeAssistantActionsHost {
  Tooltip?: React.ComponentType<{ label: string; side?: 'top' | 'bottom' | 'left' | 'right'; children: React.ReactElement }>;
  loadCompiledTurns?: (sessionId: string) => Promise<readonly CompiledTurnCitationsDto[]>;
}

export function KnowledgeAssistantActions(
  { messageId, sessionId, useChat, Tooltip, loadCompiledTurns }:
    PropsRuntime<'conversation.chat.assistant-actions'> & KnowledgeAssistantActionsHost & { readonly sessionId?: unknown },
): React.ReactElement | null {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (resetTimer.current !== null) clearTimeout(resetTimer.current);
  }, []);
  const info = useChat((snapshot: ChatSnapshot) => {
    const turn = turnForMessageId(snapshot, String(messageId));
    if (turn === undefined) return null;
    return {
      turn,
      sessionId: typeof sessionId === 'string' && sessionId ? sessionId : sessionIdOfSnapshot(snapshot),
      view: turnSourceView(snapshot, turn),
    };
  }, (a, b) => a === b || (a !== null && b !== null && a.turn === b.turn && a.sessionId === b.sessionId && sameView(a.view, b.view)));
  const compiled = useCompiledTurn(
    info?.sessionId,
    info?.turn,
    Boolean(info?.view.searched && info.view.mode === 'compiled'),
    loadCompiledTurns,
  );
  const view = useChat((snapshot: ChatSnapshot) => {
    if (!info) return null;
    return turnSourceView(snapshot, info.turn, compiled);
  }, sameNullableView);

  if (view === null || (view.cited.length === 0 && view.other.length === 0 && view.invalidHandles.length === 0)) {
    return null;
  }
  const copyLabel = state === 'copied'
    ? '已复制（含来源）'
    : state === 'failed'
      ? '复制失败，请手动选中正文'
      : '复制正文 + 来源';
  const wrapTip = (label: string, button: React.ReactElement): React.ReactElement =>
    Tooltip === undefined ? button : <Tooltip label={label} side="bottom">{button}</Tooltip>;
  const copyButton = (
    <button
      type="button"
      className="wd-kb-turn-action"
      data-action="copy-answer-with-sources"
      data-state={state}
      aria-label={copyLabel}
      {...(Tooltip === undefined ? { title: copyLabel } : {})}
      onClick={() => {
        void copyText(composeAnswerWithSources(view)).then((ok) => {
          setState(ok ? 'copied' : 'failed');
          if (resetTimer.current !== null) clearTimeout(resetTimer.current);
          resetTimer.current = setTimeout(() => {
            resetTimer.current = null;
            setState('idle');
          }, ok ? 1500 : 4000);
        });
      }}
    >
      {state === 'copied' ? (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5.5" y="5.5" width="8" height="8.5" rx="1.5" />
          <path d="M10.5 5.5V3.5a1.5 1.5 0 0 0-1.5-1.5H3.5A1.5 1.5 0 0 0 2 3.5v6.5a1.5 1.5 0 0 0 1.5 1.5h2" />
        </svg>
      )}
    </button>
  );
  const exportLabel = '导出 Markdown（含来源）';
  const exportButton = (
    <button
      type="button"
      className="wd-kb-turn-action"
      data-action="export-answer-markdown"
      aria-label={exportLabel}
      {...(Tooltip === undefined ? { title: exportLabel } : {})}
      onClick={() => {
        saveBlob([composeAnswerWithSources(view)], answerExportName(view.text), 'text/markdown;charset=utf-8');
      }}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 2.5v7.5M5 7l3 3 3-3" />
        <path d="M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5" />
      </svg>
    </button>
  );
  return (
    <>
      <style>{turnActionCss}</style>
      {wrapTip(copyLabel, copyButton)}
      {wrapTip(exportLabel, exportButton)}
    </>
  );
}

export function KnowledgeTurnSources(
  { turn, sessionId, useChat, downloadDocument, loadCompiledTurns, compiled }:
    PropsRuntime<'conversation.chat.turnTail'> & Partial<KnowledgeSourceHost> & {
      readonly sessionId?: unknown;
      readonly compiled?: CompiledTurnCitationsDto;
    },
): React.ReactElement | null {
  const baseInfo = useChat((snapshot: ChatSnapshot) => ({
    sessionId: typeof sessionId === 'string' && sessionId ? sessionId : sessionIdOfSnapshot(snapshot),
    view: turnSourceView(snapshot, turn.turn, compiled),
  }), (a, b) => a.sessionId === b.sessionId && sameView(a.view, b.view));
  const loadedCompiled = useCompiledTurn(
    baseInfo.sessionId,
    turn.turn,
    !compiled && baseInfo.view.searched && baseInfo.view.mode === 'compiled',
    loadCompiledTurns,
  );
  const view = useChat((snapshot: ChatSnapshot) => turnSourceView(snapshot, turn.turn, compiled ?? loadedCompiled), sameView);

  const hasCited = view.cited.length > 0;
  const hasOther = view.other.length > 0;
  const hasInvalid = view.invalidHandles.length > 0;
  if (!hasCited && !hasOther && !hasInvalid) return null;

  const host: KnowledgeSourceHost = downloadDocument === undefined ? {} : { downloadDocument };
  const head = !hasCited
    ? (hasOther ? `${view.other.length} 条未编号参考` : '本次检索没有可列出的来源')
    : `正文引用 ${view.cited.length} 条` + (hasOther ? ` · 另有 ${view.other.length} 条未引用` : '');

  const list = (items: readonly KnowledgeSourceItem[], numbered: boolean) => (
    <ul className="wd-kb-src-list">
      {items.map((source, idx) => (
        <SourceItem key={`${source.handle ?? source.index ?? idx}-${source.chunk_id}`} source={source} host={host} numbered={numbered} />
      ))}
    </ul>
  );

  return (
    <>
      <style>{sourceCardCss}</style>
      <section
        className="wd-kb-src"
        aria-label="信息来源"
        data-source="kb-turn-tail"
        {...(!hasCited && !hasOther && hasInvalid ? { 'data-invalid-only': 'true' } : {})}
      >
        <div className="wd-kb-src-head">
          <span>信息来源</span>
          <small>{head}</small>
        </div>
        {hasInvalid ? (
          <p className="wd-kb-src-warn" data-invalid-handles={view.invalidHandles.join(',')}>
            {invalidHandleNotice(view.invalidHandles)}，未伪造来源条目。
          </p>
        ) : null}
        {hasCited ? list(view.cited, true) : null}
        {hasOther ? (
          <details className="wd-kb-src-more">
            <summary>其他参考检索结果（{view.other.length} 条，正文未引用）</summary>
            {list(view.other, false)}
          </details>
        ) : null}
      </section>
    </>
  );
}
