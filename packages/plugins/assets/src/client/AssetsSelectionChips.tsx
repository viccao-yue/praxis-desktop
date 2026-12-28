import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { TABULAR_ASSETS_ENABLED } from 'workdsh-asset-core/formats';
import type { AssetSelectionDetailDto, AssetsClient } from './management.js';
import {
  listenAssetsSelectionChanged,
  notifyAssetsSelectionChanged,
  requestAssetsPicker,
} from './selection-events.js';

const css = `
[data-composer-card]:has(.wd-assets-selection-chips){padding-top:50px}
.wd-assets-selection-chips{box-sizing:border-box;position:absolute;z-index:2;top:9px;left:12px;right:12px;height:34px;display:flex;align-items:center;gap:7px;overflow-x:auto;scrollbar-width:none;pointer-events:auto;font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif}
.wd-assets-selection-chips::-webkit-scrollbar{display:none}
.wd-assets-selection-source,.wd-assets-selection-chip{flex:none;height:30px;border:0;border-radius:10px;display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-primary,#eee);background:var(--dsw-specific-selector,rgba(127,127,127,.18));font:inherit}
.wd-assets-selection-source{padding:0 10px;cursor:pointer;font-weight:500}
.wd-assets-selection-source:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(127,127,127,.28))}
.wd-assets-selection-chip{max-width:250px;padding:0 5px 0 8px}
.wd-assets-selection-mark{display:grid;place-items:center;min-width:20px;height:20px;padding:0 3px;border-radius:5px;font-size:11px;line-height:1;background:color-mix(in srgb,#2563eb 24%,transparent)}
.wd-assets-selection-mark[data-space="my"]{background:color-mix(in srgb,#10b981 24%,transparent)}
.wd-assets-selection-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-assets-selection-remove{width:22px;height:22px;display:grid;place-items:center;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-tertiary,#999);cursor:pointer;font:inherit;font-size:14px}
.wd-assets-selection-remove:hover{background:rgba(127,127,127,.2);color:inherit}
`;

export interface AssetsSelectionChipsProps {
  readonly sessionId?: unknown;
  readonly management: Pick<AssetsClient, 'taskSelectionDetail' | 'setTaskSelectionRefs'>;
}

/**
 * Compact chip bar docked inside the top of `[data-composer-card]` (`conversation.input.overlay`),
 * showing every folder & file currently active for this session without polluting the user's message text.
 */
export function AssetsSelectionChips({
  sessionId,
  management,
}: AssetsSelectionChipsProps): React.ReactElement | null {
  const sid = sessionId ? String(sessionId) : '';
  const [items, setItems] = useState<AssetSelectionDetailDto[]>([]);

  const refresh = useCallback(() => {
    if (!sid) {
      setItems([]);
      return;
    }
    void management.taskSelectionDetail(sid)
      .then((res) => setItems(res.items))
      .catch(() => setItems([]));
  }, [sid, management]);

  useEffect(() => {
    refresh();
    return listenAssetsSelectionChanged(sid, refresh);
  }, [sid, refresh]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  if (!items.length) return null;

  const remove = async (target: AssetSelectionDetailDto) => {
    if (!sid) return;
    const nextRefs = items
      .filter((row) => !(row.space === target.space && row.nodeId === target.nodeId))
      .map(({ space, nodeId }) => ({ space, nodeId }));
    const updated = await management.setTaskSelectionRefs(sid, nextRefs);
    setItems(updated);
    notifyAssetsSelectionChanged(sid);
  };

  return (
    <>
      <style>{css}</style>
      <div className="wd-assets-selection-chips" aria-label="本会话已启用的资料" data-source="workdsh-assets-chips">
        <button
          type="button"
          className="wd-assets-selection-source"
          title="点击调整本会话启用的资料范围"
          onClick={requestAssetsPicker}
        >
          <span>资料</span>
          <small style={{ opacity: 0.75 }}>{items.length}</small>
        </button>
        {items.map((item) => {
          const icon = item.kind === 'folder' ? '📁' : TABULAR_ASSETS_ENABLED && item.category === 'table' ? '📊' : item.category === 'media' ? '🖼️' : '📄';
          const spaceText = item.space === 'team' ? '团队共享' : '我的资料';
          const title = `${spaceText}${item.folderPath ? `/${item.folderPath}` : ''}/${item.name}（本会话生效）`;
          return (
            <span
              className="wd-assets-selection-chip"
              key={`${item.space}:${item.nodeId}`}
              data-chip-node={item.nodeId}
            >
              <span className="wd-assets-selection-mark" data-space={item.space} aria-hidden="true">
                {icon}
              </span>
              <span className="wd-assets-selection-name" title={title}>
                {item.name}
              </span>
              <button
                type="button"
                className="wd-assets-selection-remove"
                aria-label={`移除 ${item.name}`}
                title={`取消启用 ${item.name}`}
                onClick={() => void remove(item)}
              >
                ×
              </button>
            </span>
          );
        })}
      </div>
    </>
  );
}
