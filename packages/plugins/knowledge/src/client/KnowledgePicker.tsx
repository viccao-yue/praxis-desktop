import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { Icon } from 'workdsh-ui';
import type { KnowledgeClient } from './management.js';
import { knowledgePickerRequestedEvent } from './knowledge-selection-events.js';
import type { KnowledgeBase } from 'workdsh-contracts/knowledge';

/**
 * 输入框左下角的知识库入口（M2 优化二）。
 *
 * 改法：点图标不再只弹 `@` 单选菜单，而是打开一个**独立的多选弹窗**——
 * 勾选不关闭、可连续点多个库、顶部显示「已选 N 个」，并提供全选/清空与
 * 「设为默认问答库」。
 *
 * `@知识库` 触发器仍然保留（`composer.ts`），两者共用同一份服务端
 * `taskSelection` 真源：弹窗里勾选 = 写入会话选择 = chips 立刻刷新，没有第二份状态。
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
.wd-kb-pop{position:absolute;left:0;bottom:44px;z-index:40;width:320px;max-height:420px;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 8px 28px rgba(0,0,0,.16);font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary)}
.wd-kb-pop-head{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-kb-pop-head strong{font-weight:500}
.wd-kb-pop-head small{color:var(--dsw-alias-label-tertiary)}
.wd-kb-pop-head .spacer{margin-left:auto}
.wd-kb-pop-head button{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;cursor:pointer;padding:0 2px}
.wd-kb-pop-head button:hover{color:var(--dsw-alias-label-primary)}
.wd-kb-pop-search{margin:8px 12px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:inherit;font:inherit;outline:none}
.wd-kb-pop-list{flex:1 1 auto;overflow-y:auto;margin:0;padding:0 4px 4px;list-style:none}
.wd-kb-pop-item{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;cursor:pointer}
.wd-kb-pop-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-pop-item input{accent-color:currentColor}
.wd-kb-pop-item span{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-kb-pop-item i{font-style:normal;color:var(--dsw-alias-label-tertiary);font-size:11px}
.wd-kb-pop-foot{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l2)}
.wd-kb-pop-foot small{color:var(--dsw-alias-label-tertiary);margin-right:auto}
.wd-kb-pop-foot button{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;padding:3px 10px;border-radius:8px;cursor:pointer}
.wd-kb-pop-foot button[data-primary]{border-color:var(--dsw-alias-label-tertiary);color:var(--dsw-alias-label-primary)}
.wd-kb-pop-empty{padding:16px 12px;color:var(--dsw-alias-label-tertiary);text-align:center}
`;

/** 弹窗里的一个库：勾选不关闭，纯受控。 */
function BaseRow({
  base,
  checked,
  onToggle,
}: {
  base: KnowledgeBase;
  checked: boolean;
  onToggle: (kbId: string, next: boolean) => void;
}): React.ReactElement {
  return (
    <li className="wd-kb-pop-item" onClick={() => onToggle(base.id, !checked)}>
      <input type="checkbox" checked={checked} readOnly tabIndex={-1} />
      <span title={base.description ? `${base.title} — ${base.description}` : base.title}>{base.title}</span>
      {base.status === 'archived' ? <i>已归档</i> : null}
    </li>
  );
}

export function KnowledgePicker({ sessionId, management, openPicker }: Props) {
  const [open, setOpen] = useState(false);
  const [bases, setBases] = useState<readonly KnowledgeBase[]>([]);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [defaults, setDefaults] = useState<readonly string[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /** 打开弹窗时拉一次真源：库列表 + 本会话已选 + 默认问答库。 */
  const load = async (): Promise<void> => {
    setError('');
    try {
      const [list, selection, defaultRefs] = await Promise.all([
        management.listBases(),
        management.taskSelection(String(sessionId)),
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
  }, [open, sessionId]);

  // `@知识库` 触发器仍然可用：它只负责把菜单打开，选择结果同样落到服务端。
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(knowledgePickerRequestedEvent, show);
    return () => window.removeEventListener(knowledgePickerRequestedEvent, show);
  }, []);

  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return bases
      .filter((base) => base.status === 'active')
      .filter((base) => text === '' || base.title.toLowerCase().includes(text));
  }, [bases, query]);

  /** 勾选即整组写回服务端（会话级），不自动关闭弹窗。 */
  const toggle = (kbId: string, next: boolean): void => {
    const updated = next ? [...new Set([...selected, kbId])] : selected.filter((id) => id !== kbId);
    setSelected(updated);
    setBusy(true);
    void management.setTaskSelection(String(sessionId), updated)
      .then((refs) => setSelected(refs.map((ref) => ref.kbId)))
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
        void load();
      })
      .finally(() => setBusy(false));
  };

  const applyDefault = (): void => {
    setBusy(true);
    void management.setDefaultSelection(selected)
      .then((refs) => {
        setDefaults(refs.map((ref) => ref.kbId));
        setError('');
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  };

  return (
    <span className="wd-kb-picker">
      <style>{css}</style>
      <button
        type="button"
        className="wd-kb-picker-trigger"
        aria-label="选择知识库"
        aria-expanded={open}
        title="选择知识库后提问（可多选）"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="icon"><Icon name="folder" size={22} /></span>
      </button>
      {open ? (
        <div className="wd-kb-pop" role="dialog" aria-label="选择知识库">
          <div className="wd-kb-pop-head">
            <strong>选择知识库</strong>
            <small>已选 {selected.length} 个</small>
            <span className="spacer" />
            <button type="button" onClick={() => { setSelected([]); void management.setTaskSelection(String(sessionId), []).catch(() => undefined); }}>清空</button>
            <button type="button" onClick={() => { const all = visible.map((base) => base.id); setSelected(all); void management.setTaskSelection(String(sessionId), all).catch(() => undefined); }}>全选</button>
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
            <ul className="wd-kb-pop-list">
              {visible.map((base) => (
                <BaseRow key={base.id} base={base} checked={selected.includes(base.id)} onToggle={toggle} />
              ))}
            </ul>
          )}
          <div className="wd-kb-pop-foot">
            <small>{busy ? '保存中…' : defaults.length === 0 ? '未设默认问答库' : `默认 ${defaults.length} 个`}</small>
            <button type="button" disabled={busy} onClick={applyDefault}>设为默认问答库</button>
            <button type="button" data-primary disabled={busy} onClick={() => setOpen(false)}>完成</button>
          </div>
        </div>
      ) : null}
    </span>
  );
}
