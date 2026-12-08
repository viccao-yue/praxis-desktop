import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { Icon } from 'workdsh-ui';
import type { KnowledgeClient } from './management.js';
import { knowledgePickerRequestedEvent, notifyKnowledgeSelectionChanged } from './knowledge-selection-events.js';
import type { KnowledgeBase } from 'workdsh-contracts/knowledge';

/**
 * 输入框左下角的知识库弹窗。两件事互不干扰：
 *
 * - **勾选** = 本会话使用这个库，即点即写服务端 `taskSelection`，并通知上方标签刷新；
 * - **★** = 这个库是否默认，逐库切换、立即保存；新会话没有勾选时自动带入（`composer.ts` 的 `warm`）。
 *
 * `@知识库` 触发器与这里共用同一份服务端选择，没有第二份状态。
 */

type Props = PropsRuntime<'conversation.input.left'> & {
  /** 打开 `@知识库` 触发器（保留的快捷通道）。 */
  openPicker: (sessionId: string, draft: string, draftRev: number) => void;
  management: KnowledgeClient;
};

const css = `
.wd-kb-picker{position:relative;display:inline-flex}
.wd-kb-picker-trigger{display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:transparent;color:var(--dsw-alias-label-secondary,#aaa);font:inherit;cursor:pointer}
.wd-kb-picker-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-kb-picker-trigger .icon{display:grid;place-items:center;width:23px;height:23px;color:currentColor}
.wd-kb-pop{position:absolute;left:0;bottom:44px;z-index:40;width:340px;max-height:440px;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 8px 28px rgba(0,0,0,.16);font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary)}
.wd-kb-pop-head{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-kb-pop-head strong{font-weight:500}
.wd-kb-pop-head small{color:var(--dsw-alias-label-tertiary)}
.wd-kb-pop-head .spacer{margin-left:auto}
.wd-kb-pop-head button{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;cursor:pointer;padding:0 2px}
.wd-kb-pop-head button:hover{color:var(--dsw-alias-label-primary)}
.wd-kb-pop-search{margin:8px 12px 4px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:inherit;font:inherit;outline:none}
.wd-kb-pop-legend{display:flex;justify-content:space-between;padding:2px 14px 4px;color:var(--dsw-alias-label-tertiary);font-size:11px}
.wd-kb-pop-list{flex:1 1 auto;overflow-y:auto;margin:0;padding:0 4px 4px;list-style:none}
.wd-kb-pop-item{display:flex;align-items:center;gap:4px;padding:2px 4px 2px 8px;border-radius:8px}
.wd-kb-pop-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-pop-item label{flex:1 1 auto;display:flex;align-items:center;gap:8px;min-width:0;padding:4px 0;cursor:pointer}
.wd-kb-pop-item input{accent-color:currentColor;margin:0}
.wd-kb-pop-item span{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-kb-pop-star{flex:none;display:grid;place-items:center;width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:15px;line-height:1;cursor:pointer}
.wd-kb-pop-star:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.wd-kb-pop-star[aria-pressed=true]{color:#f5b942}
.wd-kb-pop-star:disabled{cursor:default;opacity:.5}
.wd-kb-pop-foot{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l2)}
.wd-kb-pop-foot small{color:var(--dsw-alias-label-tertiary);margin-right:auto}
.wd-kb-pop-foot small b{font-weight:500;color:#f5b942}
.wd-kb-pop-foot .link{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;padding:0 2px;cursor:pointer}
.wd-kb-pop-foot .link:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.wd-kb-pop-foot .link:disabled{opacity:.4;cursor:default}
.wd-kb-pop-foot .done{border:1px solid var(--dsw-alias-label-tertiary);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;padding:3px 10px;border-radius:8px;cursor:pointer}
.wd-kb-pop-empty{padding:16px 12px;color:var(--dsw-alias-label-tertiary);text-align:center}
`;

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((id) => right.includes(id));

/** 一行：左边勾选（本会话），右边 ★（默认）。 */
function BaseRow({
  base,
  checked,
  starred,
  starBusy,
  onToggle,
  onStar,
}: {
  base: KnowledgeBase;
  checked: boolean;
  starred: boolean;
  starBusy: boolean;
  onToggle: (kbId: string, next: boolean) => void;
  onStar: (kbId: string) => void;
}): React.ReactElement {
  return (
    <li className="wd-kb-pop-item">
      <label title={base.description ? `${base.title} — ${base.description}` : base.title}>
        <input type="checkbox" checked={checked} onChange={(event) => onToggle(base.id, event.currentTarget.checked)} />
        <span>{base.title}</span>
      </label>
      <button
        type="button"
        className="wd-kb-pop-star"
        aria-pressed={starred}
        aria-label={starred ? `取消默认：${base.title}` : `设为默认：${base.title}`}
        title={starred ? '取消默认' : '设为默认：新对话自动选上'}
        disabled={starBusy}
        onClick={() => onStar(base.id)}
      >
        {starred ? '★' : '☆'}
      </button>
    </li>
  );
}

export function KnowledgePicker({ sessionId, management }: Props) {
  const [open, setOpen] = useState(false);
  const [bases, setBases] = useState<readonly KnowledgeBase[]>([]);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [defaults, setDefaults] = useState<readonly string[]>([]);
  const [query, setQuery] = useState('');
  const [starBusy, setStarBusy] = useState(false);
  const [error, setError] = useState('');
  const session = String(sessionId);

  /** 打开弹窗时拉一次真源：库列表 + 本会话已选 + 默认库。 */
  const load = async (): Promise<void> => {
    setError('');
    try {
      const [list, selection, defaultRefs] = await Promise.all([
        management.listBases(),
        management.taskSelection(session),
        management.defaultSelection(),
      ]);
      setBases(list.bases);
      setSelected(selection.map((ref) => ref.kbId));
      setDefaults(defaultRefs.map((ref) => ref.kbId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, session]);

  // `@知识库` 触发器仍然可用：它只负责把弹窗打开。
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(knowledgePickerRequestedEvent, show);
    return () => window.removeEventListener(knowledgePickerRequestedEvent, show);
  }, []);

  const active = useMemo(() => bases.filter((base) => base.status === 'active'), [bases]);
  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return active.filter((base) => text === '' || base.title.toLowerCase().includes(text));
  }, [active, query]);
  // 只统计仍可用的默认库（归档或已删除的不算）。
  const activeDefaults = useMemo(() => defaults.filter((id) => active.some((base) => base.id === id)), [defaults, active]);

  /** 本会话选择：整组写回服务端，成功后通知上方标签立即刷新。 */
  const writeSelection = (next: readonly string[]): void => {
    setSelected(next);
    void management.setTaskSelection(session, next)
      .then((refs) => {
        setSelected(refs.map((ref) => ref.kbId));
        notifyKnowledgeSelectionChanged(session);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
        void load();
      });
  };

  const toggle = (kbId: string, next: boolean): void => {
    writeSelection(next ? [...new Set([...selected, kbId])] : selected.filter((id) => id !== kbId));
  };

  /** ★：只改这一个库的默认状态，不碰本会话勾选。 */
  const toggleStar = (kbId: string): void => {
    // 以仍可用的默认库为底：已删除的库顺手剔除，否则服务端校验整组时会拒绝。
    const next = activeDefaults.includes(kbId) ? activeDefaults.filter((id) => id !== kbId) : [...activeDefaults, kbId];
    setDefaults(next);
    setStarBusy(true);
    void management.setDefaultSelection(next)
      .then((refs) => {
        setDefaults(refs.map((ref) => ref.kbId));
        setError('');
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
        void load();
      })
      .finally(() => setStarBusy(false));
  };

  return (
    <span className="wd-kb-picker">
      <style>{css}</style>
      <button
        type="button"
        className="wd-kb-picker-trigger"
        aria-label="选择知识库"
        aria-expanded={open}
        title="选择本会话使用的知识库（可多选）"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="icon"><Icon name="folder" size={22} /></span>
      </button>
      {open ? (
        <div className="wd-kb-pop" role="dialog" aria-label="选择知识库">
          <div className="wd-kb-pop-head">
            <strong>本会话使用的知识库</strong>
            <small>已选 {selected.length} 个</small>
            <span className="spacer" />
            <button type="button" onClick={() => writeSelection([])}>清空</button>
            <button type="button" onClick={() => writeSelection(visible.map((base) => base.id))}>全选</button>
            <button type="button" aria-label="关闭" onClick={() => setOpen(false)}>×</button>
          </div>
          <input
            className="wd-kb-pop-search"
            placeholder="按库名筛选"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          {error === '' ? null : <div className="wd-kb-pop-empty">{error}</div>}
          {visible.length === 0 ? (
            <div className="wd-kb-pop-empty">{bases.length === 0 ? '还没有知识库，先到「知识库」页建一个。' : '没有匹配的知识库。'}</div>
          ) : (
            <>
              <div className="wd-kb-pop-legend"><span>勾选 = 本会话立即使用</span><span>★ = 新对话默认</span></div>
              <ul className="wd-kb-pop-list">
                {visible.map((base) => (
                  <BaseRow
                    key={base.id}
                    base={base}
                    checked={selected.includes(base.id)}
                    starred={defaults.includes(base.id)}
                    starBusy={starBusy}
                    onToggle={toggle}
                    onStar={toggleStar}
                  />
                ))}
              </ul>
            </>
          )}
          <div className="wd-kb-pop-foot">
            <small>
              {activeDefaults.length === 0 ? '未设默认（点 ★ 设置）' : <>新对话自动选上 <b>★ {activeDefaults.length}</b> 个库</>}
            </small>
            <button
              type="button"
              className="link"
              disabled={activeDefaults.length === 0 || sameSet(activeDefaults, selected)}
              title="把本会话的勾选替换为 ★ 的库"
              onClick={() => writeSelection(activeDefaults)}
            >
              本会话改用默认
            </button>
            <button type="button" className="done" onClick={() => setOpen(false)}>完成</button>
          </div>
        </div>
      ) : null}
    </span>
  );
}
