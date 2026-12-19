import * as React from 'react';
import { useState } from 'react';
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { saveBlob, saveDownloadedFile, type DownloadedFile } from './download.js';

/**
 * 一轮回答结束后的「信息来源」显示框。
 *
 * 落点是官方 list Slot `conversation.chat.turnTail`
 * （`@deepseek-ai/dsh-client-ui-chat` 的 slots.d.ts），渲染在 `TurnTailNodeView`
 * 内、复制/分支按钮行之前：即回答正文之后、整轮最末尾。只有本轮真正调用过
 * `kb_search`/`kb_ask` 且带来源时才有内容，否则返回 null。
 *
 * M2 优化三（引用一一对应）改了这里的三件事：
 * 1. **以正文为准**：先扫本轮助手回答正文里实际出现的 `[n]`，按出现顺序取去重集合；
 *    来源框按这个集合展示「正文已引用」——正文只引 `[1][2]` 时，底部不再堆 8 条。
 * 2. **其余折叠**：检索到但正文没引用的片段收进默认折叠的「其他参考检索结果」，
 *    信息不丢，但一眼看上去与正文对得上。
 * 3. **直连原件**：每条来源带 `kb_id` / `document_id`，可以当场下载原件
 *    （原件在共享存储里，别人的上传同样可取）。
 *
 * 数据只来自本轮工具结果的 `meta`（`output.presentationMeta` 的持久化投影，
 * 实时与回放同一份），组件不查任何服务、不持有第二份执行状态。
 *
 * M2ex-bc 在这里补的两件事（正文与来源必须一起走）：
 * - **(b) 来源随正文带走**：`composeAnswerWithSources` 把正文原文与尾注拼成一份纯文本，
 *   「复制正文 + 来源」与「导出 Markdown」都只调它——来源一律由本轮 meta 现算，
 *   不让模型补写清单（prompt 正在禁止它），也不触发任何一次模型调用。
 * - **(c) 孤儿编号可见**：正文写了 `[7]` 而本轮 meta 里没有 7，`orphans` 就非空，
 *   框里出提示、尾注里带一行注、本轮一条来源都没有时也仍渲染一张提示卡。
 *   判定放在这里（客户端）是因为 Host 没有「这一轮最终给用户看的正文」这个稳定时点，
 *   而客户端同时持有正文与本轮来源，且回放同源。
 */
export interface KnowledgeSourceItem {
  readonly index: number;
  readonly document_name: string;
  readonly location?: string;
  readonly chunk_id: string;
  /** 片段；alpha.9 及更早的结果没有该字段。 */
  readonly excerpt?: string;
  /** 所属知识库（M2 起）；缺省表示历史 meta，下载按钮不出现。 */
  readonly kb_id?: string;
  /** 原文件 id（M2 起）；与 `kb_id` 成对使用。 */
  readonly document_id?: string;
}

export interface KnowledgeSourceMeta {
  readonly count: number;
  readonly truncated: boolean;
  readonly query?: string;
  /** `turn`＝index 是会话轮次内全局编号，客户端不重排；缺省为历史 per-call 编号。 */
  readonly numbering?: 'turn';
  readonly sources: readonly KnowledgeSourceItem[];
}

/** 参与来源显示框的知识库数据工具（与工具注册名一致）。 */
export const KB_SOURCE_TOOL_NAMES = ['kb_search', 'kb_ask'] as const;

/** 折叠态显示的行数（需求：片段默认三行）。 */
export const SOURCE_PREVIEW_LINES = 3;

/** 未展开时列表可见的条目数；超出部分在框内滚动。 */
export const SOURCE_VISIBLE_ITEMS = 4;

/**
 * 单条折叠态的高度：上下内边距 8+8、标题一行 18、片段三行 18×3，外加
 * 片段上边距 2（见 {@link sourceCardCss}）。列表高度按纯 CSS 的同一组
 * 数值推导，展开某条后由列表自身滚动，不再撑高整页。
 */
export const SOURCE_ITEM_HEIGHT = 8 + 18 + 2 + SOURCE_PREVIEW_LINES * 18 + 8;

/** 列表最大高度：4 条折叠态条目 + 条目之间的 1px 分隔线。 */
export const SOURCE_LIST_MAX_HEIGHT = SOURCE_VISIBLE_ITEMS * SOURCE_ITEM_HEIGHT + (SOURCE_VISIBLE_ITEMS - 1);

/**
 * 从回答正文里抽出实际出现的引用编号。
 *
 * 只认 `[n]`（`n` 为 1–999 的十进制数字）：这是 `kb_search`/`kb_ask` 的工具说明
 * 里要求模型使用的写法。`[1][3]` 并列、句中夹带都按出现顺序收集，重复只留一次。
 * Markdown 链接 `[文字](url)`、脚注式上标都不匹配（前者的方括号里没有纯数字）。
 *
 * @param text 本轮助手回答的正文文本（多块拼接后传入）。
 * @returns 去重后的引用编号，按正文出现顺序。
 */
export function citedIndices(text: string): number[] {
  const seen = new Set<number>();
  const ordered: number[] = [];
  for (const match of text.matchAll(/\[(\d{1,3})\]/g)) {
    const value = Number(match[1]);
    if (!Number.isInteger(value) || value <= 0 || seen.has(value)) continue;
    seen.add(value);
    ordered.push(value);
  }
  return ordered;
}

/** 正文块的判别字段（只读这两个，别的一律不看）。 */
interface BlockLike {
  readonly kind?: string;
  readonly text?: unknown;
}

/**
 * 从任意带 `blocks` 的载荷里取正文文本块。
 *
 * 形状不符一律跳过：宁可少认一个引用，也不能因为一次官方形状变化把来源框打崩。
 */
function textOfBlocks(holder: unknown): string[] {
  const blocks = (holder as { readonly blocks?: readonly BlockLike[] } | null | undefined)?.blocks;
  if (!Array.isArray(blocks)) return [];
  const parts: string[] = [];
  for (const block of blocks) {
    if (block?.kind === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text);
  }
  return parts;
}

/**
 * 一条 assistant chat 行的正文。
 *
 * 官方 `AssistantChatData` 的 `blocks` 标称「流式与落定共用」，但落定行同时带一份
 * `finalNode`（durable 的 AssistantMessageNode），实测正文可能只在后者上。按"谁有
 * 内容用谁"取，绝不把两份拼起来（同一个回答会重复一遍）。
 */
function textOfAssistantData(data: unknown): string[] {
  const direct = textOfBlocks(data);
  if (direct.length > 0) return direct;
  return textOfBlocks((data as { readonly finalNode?: unknown } | null | undefined)?.finalNode);
}

/**
 * 本轮助手回答的正文（把该轮所有 assistant 节点的 `kind: 'text'` 块拼起来）。
 *
 * 三条来源，按"最贴近渲染的"顺序取，取到就不往下走：
 * 1. 本轮 chat 节点（`visibility` 可见与隐藏都算）的 `data.blocks` / `data.finalNode.blocks`；
 * 2. 快照的 `legacy` 投影（同一份事件派生的 durable 对话节点，`blocks` 直接挂在节点上）——
 *    chat 行的 `blocks` 在某些版本里只服务流式，落定后只剩 `finalNode`，这条兜底；
 * 3. 都没有就返回空串（调用方据此判断"正文还没写出来"）。
 */
export function answerTextOf(snapshot: ChatSnapshot, turn: number): string {
  const parts: string[] = [];
  let tailClosing: unknown;
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key);
    if (node === undefined) continue;
    // DSH 0.2.2-rc.5 emits `assistant-step`; retain `assistant` for older/test snapshots.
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

/** 来源框的两段投影：正文已引用（按正文编号顺序）与其余检索结果。 */
export interface SplitSources {
  readonly cited: readonly KnowledgeSourceItem[];
  readonly other: readonly KnowledgeSourceItem[];
}

/**
 * 按正文实际引用把来源分成两段。
 *
 * - `cited`：正文出现过的编号，**顺序跟随正文**（[2] 先出现就排前面），编号对不上
 *   任何来源的条目直接丢弃（正文引了 `[7]` 但没有第 7 条来源，说明检索结果被截断过，
 *   不该凭空造一条）。
 * - `other`：剩下的按原编号顺序进折叠区。
 *
 * @param sources 合并后的来源清单。
 * @param indices 正文里出现的引用编号（{@link citedIndices}）。
 */
export function splitSources(sources: readonly KnowledgeSourceItem[], indices: readonly number[]): SplitSources {
  const byIndex = new Map<number, KnowledgeSourceItem>();
  for (const source of sources) byIndex.set(source.index, source);
  const cited: KnowledgeSourceItem[] = [];
  const citedSet = new Set<number>();
  for (const index of indices) {
    const source = byIndex.get(index);
    if (source === undefined || citedSet.has(index)) continue;
    cited.push(source);
    citedSet.add(index);
  }
  const other = sources.filter((source) => !citedSet.has(source.index));
  return { cited, other };
}

/** 从工具结果 `meta` 里安全取出可渲染的来源清单；形状不符返回 null。 */
export function readSourceMeta(meta: unknown): KnowledgeSourceMeta | null {
  if (meta === null || typeof meta !== 'object') return null;
  const value = meta as Record<string, unknown>;
  if (typeof value.count !== 'number' || !Array.isArray(value.sources)) return null;
  const sources: KnowledgeSourceItem[] = [];
  for (const raw of value.sources) {
    if (raw === null || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.index !== 'number' || typeof item.document_name !== 'string') continue;
    sources.push({
      index: item.index,
      document_name: item.document_name,
      ...(typeof item.location === 'string' ? { location: item.location } : {}),
      chunk_id: typeof item.chunk_id === 'string' ? item.chunk_id : '',
      ...(typeof item.excerpt === 'string' ? { excerpt: item.excerpt } : {}),
      ...(typeof item.kb_id === 'string' ? { kb_id: item.kb_id } : {}),
      ...(typeof item.document_id === 'string' ? { document_id: item.document_id } : {}),
    });
  }
  return {
    count: value.count,
    truncated: value.truncated === true,
    ...(typeof value.query === 'string' ? { query: value.query } : {}),
    ...(value.numbering === 'turn' ? { numbering: 'turn' as const } : {}),
    sources,
  };
}

/** 一条已落定的知识库工具结果（本轮）。 */
export interface KnowledgeToolResult {
  readonly name: string | null;
  readonly meta: unknown;
}

/** 结构化读取工具根节点所需的判别字段（不 import 官方客户端运行时）。 */
interface ToolRootLike {
  readonly kind: string;
  readonly name?: string;
  readonly call?: { readonly name: string } | null;
  readonly meta?: unknown;
}

/**
 * 合并本轮所有知识库工具结果的来源。
 *
 * 工具结果 meta 带 `numbering: 'turn'` 时，`index` 已是会话轮次内
 * 全局编号（Host 侧注册表分配：多次检索/问答连续、同一 chunk 复用同号），这
 * 里只按 chunk 去重并按 index 排序——正文 [n] 与来源框【n】由同一编号保证
 * 一致，客户端不再重排。
 *
 * 历史路径（无标记，升级前的 meta）：各调用各自从 [1] 起编号，按出现顺序
 * 重排为 1..n（旧行为不变，回放兼容）。
 */
export function collectTurnSources(results: readonly KnowledgeToolResult[]): KnowledgeSourceItem[] {
  const metas: KnowledgeSourceMeta[] = [];
  for (const result of results) {
    if (result.name === null || !(KB_SOURCE_TOOL_NAMES as readonly string[]).includes(result.name)) continue;
    const meta = readSourceMeta(result.meta);
    if (meta === null) continue;
    metas.push(meta);
  }
  const turnNumbered = metas.some((meta) => meta.numbering === 'turn');
  const seen = new Set<string>();
  const merged: KnowledgeSourceItem[] = [];
  for (const meta of metas) {
    for (const source of meta.sources) {
      const key = source.chunk_id === '' ? `${source.document_name}\u0000${source.location ?? ''}` : source.chunk_id;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(turnNumbered ? source : { ...source, index: merged.length + 1 });
    }
  }
  if (turnNumbered) merged.sort((left, right) => left.index - right.index);
  return merged;
}

/**
 * 本轮最终来源 = 合并后的来源 + 正文实际引用集合。
 *
 * 这两者必须一起算：只按来源渲染会把没引用的堆在底部，只按正文渲染会丢掉
 * 「检索到了但没引用」的信息。`sameSources` 的等值比较也建立在这份组合上。
 */
export interface TurnSourceView {
  /** 本轮正文原文（多块拼接），复制/导出以它为准。 */
  readonly text: string;
  readonly all: readonly KnowledgeSourceItem[];
  readonly cited: readonly KnowledgeSourceItem[];
  readonly other: readonly KnowledgeSourceItem[];
  /**
   * 正文引用、但本轮来源里根本没有的编号，升序。
   *
   * 来源被截断、模型自创编号、或检索为空仍然标号，都会落进这里。它们不是来源
   * 条目（不凭空造一条），只用于提示与尾注里的那行注。
   */
  readonly orphans: readonly number[];
  /**
   * 本轮是否真的调用过知识库检索工具。
   *
   * 孤儿提示要靠它兜底：没勾知识库的普通对话里，模型为别的东西写 `[1]` 很常见，
   * 那种情况与本轮检索无关，不该弹「不存在的编号」。
   */
  readonly searched: boolean;
}

/** 本轮已落定的工具结果，供 {@link collectTurnSources} 合并。 */
function toolResultsOf(snapshot: ChatSnapshot, turn: number): KnowledgeToolResult[] {
  const results: KnowledgeToolResult[] = [];
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key);
    if (node === undefined || node.kind !== 'tool-call') continue;
    const root = (node.data as { readonly root?: ToolRootLike }).root;
    // 官方 `isSettledTool` 的判定，这里直接比较判别字段以免把官方客户端整包打进本插件。
    if (root === undefined || root.kind !== 'tool-result') continue;
    const toolName = root.call?.name ?? (typeof root.name === 'string' && root.name !== '' ? root.name : null);
    results.push({ name: toolName, meta: root.meta });
  }
  return results;
}

/** 纯函数版本：给定快照与轮次算出整份视图（测试直接打这个）。 */
export function turnSourceView(snapshot: ChatSnapshot, turn: number): TurnSourceView {
  const text = answerTextOf(snapshot, turn);
  const results = toolResultsOf(snapshot, turn);
  const all = collectTurnSources(results);
  const indices = citedIndices(text);
  const { cited, other } = splitSources(all, indices);
  const known = new Set(all.map((source) => source.index));
  const orphans = indices.filter((index) => !known.has(index)).sort((left, right) => left - right);
  const searched = results.some(
    (result) => result.name !== null && (KB_SOURCE_TOOL_NAMES as readonly string[]).includes(result.name),
  );
  return { text, all, cited, other, orphans, searched };
}

/** 选择器等值：内容不变时保持上一次引用，避免无意义重渲染。 */
function sameSource(left: KnowledgeSourceItem, right: KnowledgeSourceItem): boolean {
  return left.index === right.index
    && left.chunk_id === right.chunk_id
    && left.document_name === right.document_name
    && left.location === right.location
    && left.excerpt === right.excerpt
    && left.kb_id === right.kb_id
    && left.document_id === right.document_id;
}

function sameView(left: TurnSourceView, right: TurnSourceView): boolean {
  if (left === right) return true;
  // 正文参与比较：复制/导出读的就是它，正文变了而来源没变也必须重渲染。
  if (left.text !== right.text || left.searched !== right.searched) return false;
  if (left.orphans.length !== right.orphans.length) return false;
  if (left.orphans.some((value, index) => value !== right.orphans[index])) return false;
  if (left.cited.length !== right.cited.length || left.other.length !== right.other.length) return false;
  return left.cited.every((source, index) => sameSource(source, right.cited[index]!))
    && left.other.every((source, index) => sameSource(source, right.other[index]!));
}

// ── 尾注：来源随正文带走 ────────────────────────────────────────────────────

/**
 * 位置字段拍平成一行。
 *
 * meta 的 `location` 是片段所在标题的面包屑（文档没有标题、或片段在标题之前时
 * 整条缺省），可能多行且带 `#`：原样拼进尾注会把一行拆成几行。这里剥掉标题记号，
 * 用 ` › ` 连成一段。缺省时返回空串，由调用方决定「只写文件名」。
 */
export function flattenLocation(location: string | undefined): string {
  if (location === undefined) return '';
  return location
    .split('\n')
    .map((line) => line.replace(/^#{1,6}\s*/, '').trim())
    .filter((line) => line.length > 0)
    .join(' › ');
}

/** 尾注一行：`[1] 预案.md，第 3 片段`；没有位置字段时只写文件名，不留空逗号。 */
export function citationLine(source: KnowledgeSourceItem): string {
  const place = flattenLocation(source.location);
  return place === '' ? `[${source.index}] ${source.document_name}` : `[${source.index}] ${source.document_name}，${place}`;
}

/** `[7]、[9]`：提示语与尾注注脚共用的编号写法。 */
export function orphanList(orphans: readonly number[]): string {
  return orphans.map((index) => `[${index}]`).join('、');
}

/** 来源框顶部那条提示的文案。 */
export function orphanNotice(orphans: readonly number[]): string {
  return `正文引用了本次检索里不存在的编号 ${orphanList(orphans)}`;
}

/**
 * 尾注：已引用来源清单（编号升序）+ 孤儿编号那行注。
 *
 * - 只列正文**真正引用**的编号（与框里「正文已引用」同一集合），按编号升序；
 *   正文一个编号都没引用时不附尾注（零引用就没有东西可带）。
 * - 不带 `kb_id`/`document_id`：导出物是给人读的，id 是噪声。
 * - 不带片段正文：片段可能很长、也可能含内部信息，要原文去点框里的原件。
 * - 孤儿那行必须写进尾注：带走之后界面上的提示就丢了，拿到文件的人只会看到一个
 *   对不上任何条目的编号。
 */
export function buildCitationAppendix(cited: readonly KnowledgeSourceItem[], orphans: readonly number[]): string {
  const blocks: string[] = [];
  const lines = [...cited].sort((left, right) => left.index - right.index).map(citationLine);
  if (lines.length > 0) blocks.push(['参考来源', ...lines].join('\n'));
  if (orphans.length > 0) blocks.push(`注：正文中的 ${orphanList(orphans)} 不存在于本次检索来源。`);
  return blocks.join('\n\n');
}

/** 复制与导出共用的完整文本：正文原文 + 尾注（无尾注时就是正文本身）。 */
export function composeAnswerWithSources(view: Pick<TurnSourceView, 'text' | 'cited' | 'orphans'>): string {
  const body = view.text.replace(/\s+$/, '');
  const appendix = buildCitationAppendix(view.cited, view.orphans);
  return appendix === '' ? body : `${body}\n\n---\n\n${appendix}`;
}

/**
 * 导出文件名：正文首行（去掉 Markdown 记号与文件系统非法字符、截 40 字）+ 时间戳。
 *
 * 首行为空或全是记号时退回「回答」。带时间戳是为了同一轮导出多次不互相覆盖。
 */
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

/** 写剪贴板：只走 `navigator.clipboard`，失败就提示手动选中，不做 `execCommand` 兼容层。 */
async function copyText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** 下载原件所需的客户端面（由 `client.tsx` 经 slot inject 注入）。 */
export interface KnowledgeSourceHost {
  downloadDocument?: (kbId: string, documentId: string) => Promise<DownloadedFile>;
}

async function saveOriginal(host: KnowledgeSourceHost, source: KnowledgeSourceItem): Promise<void> {
  if (host.downloadDocument === undefined || source.kb_id === undefined || source.document_id === undefined) return;
  saveDownloadedFile(await host.downloadDocument(source.kb_id, source.document_id));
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

/** 单条来源：标题一行 + 三行片段，点击（Enter/Space）展开全文；右侧「原件」直取原文件。 */
function SourceItem({ source, host }: { source: KnowledgeSourceItem; host: KnowledgeSourceHost }): React.ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const excerpt = source.excerpt ?? '';
  const expandable = excerpt.length > 0;
  const downloadable = host.downloadDocument !== undefined
    && source.kb_id !== undefined
    && source.document_id !== undefined;
  const toggle = (): void => { if (expandable) setExpanded(value => !value); };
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
        <span>【{source.index}】{source.document_name}</span>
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
  // DSH 0.2.2-rc.5 `ConversationLocation` wraps `turn` inside a `TurnLocation` object `{ turn: number }`.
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

/** 根据持久化 `messageId` 反查所在轮次号（供 `conversation.chat.assistant-actions` 使用）。 */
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

export interface KnowledgeAssistantActionsHost {
  Tooltip?: React.ComponentType<{ label: string; side?: 'top' | 'bottom' | 'left' | 'right'; children: React.ReactElement }>;
}

/**
 * 原生底部操作行里的知识库图标（官方 `conversation.chat.assistant-actions`）：
 * 「复制正文 + 来源」与「导出 Markdown」，与原生图标同排渲染，仅在有来源或
 * 孤儿编号提示的轮次出现；普通聊天轮次返回 null。
 */
export function KnowledgeAssistantActions(
  { messageId, useChat, Tooltip }: PropsRuntime<'conversation.chat.assistant-actions'> & KnowledgeAssistantActionsHost,
): React.ReactElement | null {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => {
    if (resetTimer.current !== null) clearTimeout(resetTimer.current);
  }, []);
  const view = useChat((snapshot: ChatSnapshot) => {
    const turn = turnForMessageId(snapshot, String(messageId));
    return turn === undefined ? null : turnSourceView(snapshot, turn);
  }, sameNullableView);
  if (view === null || (view.all.length === 0 && !(view.searched && view.orphans.length > 0))) {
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

/**
 * 回答末尾的「信息来源」框。
 *
 * 正文已引用的来源直接列出，其余收进默认折叠的「其他参考检索结果」。本轮一条
 * 来源都没有、且正文也没给本轮检索标号时什么都不渲染；只有「检索过、却写了不存在
 * 的编号」这一种情况仍然渲染一张仅提示的卡（M2ex-bc：以前整块 `null`，等于静默）。
 */
export function KnowledgeTurnSources(
  { turn, useChat, downloadDocument }: PropsRuntime<'conversation.chat.turnTail'> & Partial<KnowledgeSourceHost>,
): React.ReactElement | null {
  const view = useChat((snapshot: ChatSnapshot) => turnSourceView(snapshot, turn.turn), sameView);
  const hasSources = view.all.length > 0;
  const orphanOnly = !hasSources && view.searched && view.orphans.length > 0;
  if (!hasSources && !orphanOnly) return null;
  const host: KnowledgeSourceHost = downloadDocument === undefined ? {} : { downloadDocument };
  const head = !hasSources
    ? '本次检索没有可列出的来源'
    : view.cited.length === 0
      ? `${view.all.length} 条参考`
      : `正文引用 ${view.cited.length} 条` + (view.other.length === 0 ? '' : ` · 另有 ${view.other.length} 条`);
  const list = (items: readonly KnowledgeSourceItem[]) => (
    <ul className="wd-kb-src-list">
      {items.map(source => <SourceItem key={`${source.index}-${source.chunk_id}`} source={source} host={host} />)}
    </ul>
  );
  const body = (): React.ReactNode => {
    if (!hasSources) return null;
    // 正文一个编号都没引用：全部来源进折叠区，不多占版面。
    if (view.cited.length === 0) {
      return (
        <details className="wd-kb-src-more">
          <summary>参考检索结果</summary>
          {list(view.all)}
        </details>
      );
    }
    return (
      <>
        {list(view.cited)}
        {view.other.length === 0 ? null : (
          <details className="wd-kb-src-more">
            <summary>其他参考检索结果（{view.other.length} 条，正文未引用）</summary>
            {list(view.other)}
          </details>
        )}
      </>
    );
  };
  return (
    <>
      <style>{sourceCardCss}</style>
      <section
        className="wd-kb-src"
        aria-label="信息来源"
        data-source="kb-turn-tail"
        {...(orphanOnly ? { 'data-orphan-only': 'true' } : {})}
      >
        <div className="wd-kb-src-head">
          <span>信息来源</span>
          <small>{head}</small>
        </div>
        {view.orphans.length === 0
          ? null
          : <p className="wd-kb-src-warn" data-orphans={view.orphans.join(',')}>{orphanNotice(view.orphans)}。</p>}
        {body()}
      </section>
    </>
  );
}
