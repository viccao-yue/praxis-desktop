import * as React from 'react';
import { useState } from 'react';
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';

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
  /** `turn`＝index 是会话轮次内全局编号（v14），客户端不重排；缺省为历史 per-call 编号。 */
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

/**
 * 本轮助手回答的正文（把该轮所有 assistant 节点的 `kind: 'text'` 块拼起来）。
 *
 * 只做结构读取：不 import 官方对话运行时的类型，避免把整包打进本插件。
 * 形状不符一律跳过——宁可少认一个引用，也不能因为一次形状变化把来源框打崩。
 */
export function answerTextOf(snapshot: ChatSnapshot, turn: number): string {
  const parts: string[] = [];
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key);
    if (node === undefined || node.kind !== 'assistant') continue;
    const blocks = (node.data as { readonly blocks?: readonly { readonly kind?: string; readonly text?: unknown }[] }).blocks;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (block?.kind === 'text' && typeof block.text === 'string') parts.push(block.text);
    }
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
  readonly call?: { readonly name: string } | null;
  readonly meta?: unknown;
}

/**
 * 合并本轮所有知识库工具结果的来源。
 *
 * v14 起：工具结果 meta 带 `numbering: 'turn'` 时，`index` 已是会话轮次内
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
  readonly all: readonly KnowledgeSourceItem[];
  readonly cited: readonly KnowledgeSourceItem[];
  readonly other: readonly KnowledgeSourceItem[];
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
    results.push({ name: root.call?.name ?? null, meta: root.meta });
  }
  return results;
}

/** 纯函数版本：给定快照与轮次算出三段视图（测试直接打这个）。 */
export function turnSourceView(snapshot: ChatSnapshot, turn: number): TurnSourceView {
  const all = collectTurnSources(toolResultsOf(snapshot, turn));
  const { cited, other } = splitSources(all, citedIndices(answerTextOf(snapshot, turn)));
  return { all, cited, other };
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
  if (left.cited.length !== right.cited.length || left.other.length !== right.other.length) return false;
  return left.cited.every((source, index) => sameSource(source, right.cited[index]!))
    && left.other.every((source, index) => sameSource(source, right.other[index]!));
}

/** 下载原件所需的客户端面（由 `client.tsx` 经 slot inject 注入）。 */
export interface KnowledgeSourceHost {
  downloadDocument?: (kbId: string, documentId: string) => Promise<{
    readonly file_name: string;
    readonly media_type: string;
    readonly base64: string;
  }>;
}

/** base64 → Blob → `<a download>`：不依赖任何 UI 组件，故障时只影响这一条。 */
async function saveOriginal(host: KnowledgeSourceHost, source: KnowledgeSourceItem): Promise<void> {
  if (host.downloadDocument === undefined || source.kb_id === undefined || source.document_id === undefined) return;
  const file = await host.downloadDocument(source.kb_id, source.document_id);
  const binary = atob(file.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const url = URL.createObjectURL(new Blob([bytes], { type: file.media_type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.file_name;
  document.body.append(link);
  link.click();
  link.remove();
  // 交给浏览器接管下载后再回收，避免部分浏览器读到已吊销的 URL。
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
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

/**
 * 回答末尾的「信息来源」框；本轮没有任何知识库来源时什么都不渲染。
 *
 * 正文已引用的来源直接列出，其余收进默认折叠的「其他参考检索结果」。
 */
export function KnowledgeTurnSources(
  { turn, useChat, downloadDocument }: PropsRuntime<'conversation.chat.turnTail'> & Partial<KnowledgeSourceHost>,
): React.ReactElement | null {
  const view = useChat((snapshot: ChatSnapshot) => turnSourceView(snapshot, turn.turn), sameView);
  if (view.all.length === 0) return null;
  const host: KnowledgeSourceHost = downloadDocument === undefined ? {} : { downloadDocument };
  const head = view.cited.length === 0
    ? `${view.all.length} 条参考`
    : `正文引用 ${view.cited.length} 条` + (view.other.length === 0 ? '' : ` · 另有 ${view.other.length} 条`);
  const list = (items: readonly KnowledgeSourceItem[]) => (
    <ul className="wd-kb-src-list">
      {items.map(source => <SourceItem key={`${source.index}-${source.chunk_id}`} source={source} host={host} />)}
    </ul>
  );
  return (
    <>
      <style>{sourceCardCss}</style>
      <section className="wd-kb-src" aria-label="信息来源" data-source="kb-turn-tail">
        <div className="wd-kb-src-head">
          <span>信息来源</span>
          <small>{head}</small>
        </div>
        {view.cited.length > 0 ? list(view.cited) : null}
        {view.other.length === 0
          ? (view.cited.length > 0 ? null : list(view.all))
          : (
            <details className="wd-kb-src-more">
              <summary>{view.cited.length === 0 ? '参考检索结果' : `其他参考检索结果（${view.other.length} 条，正文未引用）`}</summary>
              {list(view.other)}
            </details>
          )}
      </section>
    </>
  );
}
