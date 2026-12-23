import * as React from 'react';
import { useEffect, useState } from 'react';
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

function textOfBlocks(holder: unknown): string[] {
  const blocks = (holder as { readonly blocks?: readonly { kind?: string; text?: unknown }[] } | undefined)?.blocks;
  if (!Array.isArray(blocks)) return [];
  return blocks
    .filter((b) => b?.kind === 'text' && typeof b.text === 'string' && b.text !== '')
    .map((b) => String(b.text));
}

function answerTextOf(snapshot: unknown, turn: number): string {
  const snap = snapshot as {
    locations?: { getTurn?: (t: number) => Iterable<string> };
    nodes?: { get?: (k: string) => { kind?: string; data?: { blocks?: unknown; finalNode?: unknown; closing?: unknown } } | undefined };
  };
  const parts: string[] = [];
  for (const key of snap.locations?.getTurn?.(turn) ?? []) {
    const node = snap.nodes?.get?.(key);
    if (!node) continue;
    if (node.kind === 'assistant' || node.kind === 'assistant-step') {
      const direct = textOfBlocks(node.data);
      parts.push(...(direct.length ? direct : textOfBlocks(node.data?.finalNode)));
    }
  }
  return parts.join('\n');
}

function hasAssetSearchInTurn(snapshot: unknown, turn: number): boolean {
  const snap = snapshot as {
    locations?: { getTurn?: (t: number) => Iterable<string> };
    nodes?: { get?: (k: string) => { kind?: string; data?: { root?: { kind?: string; call?: { name?: string }; name?: string } } } | undefined };
  };
  for (const key of snap.locations?.getTurn?.(turn) ?? []) {
    const node = snap.nodes?.get?.(key);
    if (node?.kind !== 'tool-call') continue;
    const root = node.data?.root;
    if (root?.kind !== 'tool-result') continue;
    const name = root.call?.name ?? root.name;
    if (name === 'asset_search' || name === 'kb_search' || name === 'kb_ask') return true;
  }
  return false;
}

export function buildCitationAppendix(view: Pick<AssetsTurnSourceView, 'cited' | 'invalidHandles'>): string {
  const blocks: string[] = [];
  const lines = [...view.cited]
    .sort((a, b) => (a.index ?? 9999) - (b.index ?? 9999))
    .map((s) => `[${s.index}] ${s.document_name}${s.location ? `，${s.location}` : ''}`);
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

const css = `
.wd-asrc{margin:10px 0 4px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);overflow:hidden;font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-secondary,#4b5563)}
.wd-asrc-head{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);font-weight:500;color:var(--dsw-alias-label-primary,#111827)}
.wd-asrc-head small{margin-left:auto;color:var(--dsw-alias-label-tertiary,#6b7280);font-weight:400}
.wd-asrc-list{margin:0;padding:0;list-style:none;max-height:300px;overflow:auto}
.wd-asrc-item{padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1,#f1f5f9)}
.wd-asrc-item:first-child{border-top:0}
.wd-asrc-name{display:flex;align-items:center;gap:6px;font-weight:500;color:var(--dsw-alias-label-primary,#111827)}
.wd-asrc-warn{margin:0;padding:7px 12px;color:#b42318;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-asrc-more>summary{padding:7px 12px;cursor:pointer;color:var(--dsw-alias-label-tertiary,#6b7280)}
`;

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
  const searched = useChat((snap) => hasAssetSearchInTurn(snap, turn.turn));
  const sid = useChat((snap) => {
    if (typeof sessionId === 'string' && sessionId) return sessionId;
    const raw = snap as { sessionId?: string; id?: string };
    return raw?.sessionId ?? raw?.id;
  });
  const [compiled, setCompiled] = useState<CompiledTurnCitationsDto | undefined>(undefined);

  useEffect(() => {
    if (!searched || !sid || !loadCompiledTurns) return;
    let cancelled = false;
    void loadCompiledTurns(sid)
      .then((turns) => { if (!cancelled) setCompiled(turns.find((t) => t.turn === turn.turn)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [searched, sid, turn.turn, loadCompiledTurns]);

  if (!compiled) return null;
  if (!compiled.sources.length && !compiled.unusedCandidates.length && !compiled.invalidHandles.length) return null;

  return (
    <>
      <style>{css}</style>
      <section className="wd-asrc" aria-label="信息来源" data-source="assets-turn-tail">
        <div className="wd-asrc-head">
          <span>信息来源</span>
          <small>
            正文引用 {compiled.sources.length} 条
            {compiled.unusedCandidates.length ? ` · 另有 ${compiled.unusedCandidates.length} 条未引用` : ''}
          </small>
        </div>
        {compiled.invalidHandles.length ? (
          <p className="wd-asrc-warn" data-invalid-handles={compiled.invalidHandles.join(',')}>
            已移除不存在的引用句柄：{compiled.invalidHandles.map((h) => `[^${h}]`).join('、')}，未伪造来源条目。
          </p>
        ) : null}
        {compiled.sources.length ? (
          <ul className="wd-asrc-list">
            {compiled.sources.map((item) => (
              <li key={`${item.index}-${item.chunk_id}`} className="wd-asrc-item">
                <div className="wd-asrc-name">
                  <span>【{item.index}】{item.document_name}</span>
                  {item.location ? <small>{item.location}</small> : null}
                  {item.space && item.node_id ? (
                    <a
                      href={assetFileUrl(item.space, item.node_id, true)}
                      style={{ marginLeft: 'auto', fontSize: 11 }}
                    >
                      原件
                    </a>
                  ) : null}
                </div>
                {item.excerpt ? <div style={{ marginTop: 2, whiteSpace: 'pre-wrap' }}>{item.excerpt.slice(0, 240)}</div> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {compiled.unusedCandidates.length ? (
          <details className="wd-asrc-more">
            <summary>其他参考检索结果（{compiled.unusedCandidates.length} 条，正文未引用）</summary>
            <ul className="wd-asrc-list">
              {compiled.unusedCandidates.map((item) => (
                <li key={item.handle} className="wd-asrc-item">
                  <div className="wd-asrc-name">
                    <span>{item.document_name}</span>
                    {item.location ? <small>{item.location}</small> : null}
                  </div>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>
    </>
  );
}

export { answerTextOf };
