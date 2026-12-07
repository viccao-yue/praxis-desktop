import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { KbTaskReference } from 'workdsh-contracts/knowledge';
import type { KnowledgeClient } from './management.js';
import { listenForKnowledgeSelection, notifyKnowledgeSelectionChanged, requestKnowledgePicker } from './knowledge-selection-events.js';

/**
 * Composer 已选知识库 chips（v9）。数据只来自服务端 `selection.get`（标题实时
 * 由库表解析，归档库在服务端就被剔除），本组件不缓存任何库对象；移除即整组
 * 覆盖写回，因此不会出现"界面有、服务端没有"的第二份状态。
 */
type Props = PropsRuntime<'conversation.input.overlay'> & { management: KnowledgeClient };

const css = `
[data-composer-card]:has(.wd-kb-selection-chips){padding-top:50px}
.wd-kb-selection-chips{box-sizing:border-box;position:absolute;z-index:2;top:9px;left:12px;right:12px;height:34px;display:flex;align-items:center;gap:7px;overflow-x:auto;scrollbar-width:none;pointer-events:auto}
.wd-kb-selection-chips::-webkit-scrollbar{display:none}.wd-kb-selection-chips button{font:inherit}
.wd-kb-selection-source,.wd-kb-selection-chip{flex:none;height:30px;border:0;border-radius:10px;display:flex;align-items:center;gap:7px;color:var(--dsw-alias-label-primary,#eee);background:var(--dsw-specific-selector,#303030)}
.wd-kb-selection-source{padding:0 11px;cursor:pointer}.wd-kb-selection-source:hover{background:var(--dsw-alias-interactive-bg-hover-solid,#3a3a3a)}
.wd-kb-selection-source b{font-size:17px;font-weight:500}.wd-kb-selection-chip{max-width:240px;padding:0 5px 0 8px}
.wd-kb-selection-mark{display:grid;place-items:center;min-width:22px;height:20px;padding:0 3px;border-radius:5px;background:#2f7d5d;color:#fff;font-size:10px;font-weight:700}
.wd-kb-selection-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wd-kb-selection-remove{width:22px;height:22px;display:grid;place-items:center;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-caption,#999);cursor:pointer}.wd-kb-selection-remove:hover{background:#ffffff16;color:inherit}
`;

export function KnowledgeSelectionChips({ management, sessionId }: Props) {
  const id = String(sessionId);
  const [refs, setRefs] = useState<readonly KbTaskReference[]>([]);
  const refresh = useCallback(() => {
    void management.taskSelection(id).then(setRefs).catch(() => setRefs([]));
  }, [id, management]);
  useEffect(() => { refresh(); return listenForKnowledgeSelection(id, refresh); }, [id, refresh]);
  // 归档/恢复发生在知识库页面：回到会话时重新读一次选择集，归档库自动消失。
  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  const remove = async (kbId: string) => {
    const next = await management.setTaskSelection(id, refs.filter(row => row.kbId !== kbId).map(row => row.kbId));
    setRefs(next);
    notifyKnowledgeSelectionChanged(id);
  };
  if (!refs.length) return null;
  return (
    <>
      <style>{css}</style>
      <div className="wd-kb-selection-chips" aria-label="随消息使用的知识库">
        <button type="button" className="wd-kb-selection-source" title="回答时会检索这些知识库" onClick={requestKnowledgePicker}><b>@</b><span>知识库</span></button>
        {refs.map(reference => (
          <span className="wd-kb-selection-chip" key={reference.kbId}>
            <span className="wd-kb-selection-mark">KB</span>
            <span className="wd-kb-selection-name" title={`${reference.title} · 回答时检索`}>{reference.title}</span>
            <button type="button" className="wd-kb-selection-remove" aria-label={`移除 ${reference.title}`} onClick={() => void remove(reference.kbId)}>×</button>
          </span>
        ))}
      </div>
    </>
  );
}
