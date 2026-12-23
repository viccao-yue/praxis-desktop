import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { AssetSpace, AssetTreeEntryDto, AssetsClient } from './management.js';

const css = `
.wd-assets-picker{position:relative;display:inline-flex;align-items:center}
.wd-assets-picker-btn{display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:transparent;color:var(--dsw-alias-label-secondary,#888);cursor:pointer}
.wd-assets-picker-btn:hover,.wd-assets-picker-btn[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#111)}
.wd-assets-pop{position:absolute;left:0;bottom:calc(100% + 10px);z-index:90;width:340px;max-width:calc(100vw - 24px);max-height:min(420px,60vh);display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:var(--dsw-elevation-panel,0 8px 28px rgba(0,0,0,.16));font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary,#111827);overflow:hidden}
.wd-assets-pop-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-assets-pop-head button{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font:inherit;padding:3px 8px;border-radius:6px;cursor:pointer}
.wd-assets-pop-head button[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.08));color:var(--dsw-alias-label-primary,#111827);font-weight:600}
.wd-assets-pop-list{flex:1 1 auto;overflow:auto;padding:6px;display:flex;flex-direction:column;gap:2px}
.wd-assets-pop-row{display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:8px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;width:100%}
.wd-assets-pop-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.06))}
.wd-assets-pop-foot{padding:8px 10px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);display:flex;justify-content:flex-end}
@media(max-width:640px){.wd-assets-pop{position:fixed;left:12px;right:12px;bottom:86px;width:auto}}
`;

export interface AssetsAssetPickerProps {
  readonly management: Pick<AssetsClient, 'list'>;
  readonly openLibrary: () => void;
  readonly onSelect: (entry: AssetTreeEntryDto) => boolean;
  readonly triggerLabel?: string;
}

export function AssetsAssetPicker({
  management,
  openLibrary,
  onSelect,
  triggerLabel = '从资产空间选择',
}: AssetsAssetPickerProps): React.ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [space, setSpace] = useState<AssetSpace>('my');
  const [path, setPath] = useState<AssetTreeEntryDto[]>([]);
  const [rows, setRows] = useState<AssetTreeEntryDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const parentId = path.at(-1)?.id;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void management
      .list(parentId, space)
      .then((items) => { if (!cancelled) setRows(items); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : '加载失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, space, parentId, management]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <>
      <style>{css}</style>
      <div className="wd-assets-picker" ref={rootRef}>
        <button
          type="button"
          className="wd-assets-picker-btn"
          aria-label={triggerLabel}
          aria-expanded={open}
          title={triggerLabel}
          onClick={() => setOpen((v) => !v)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          </svg>
        </button>
        {open ? (
          <div className="wd-assets-pop" role="dialog" aria-label="资产选择">
            <div className="wd-assets-pop-head">
              <button type="button" data-active={space === 'my' ? 'true' : 'false'} onClick={() => { setSpace('my'); setPath([]); }}>我的资产</button>
              <button type="button" data-active={space === 'team' ? 'true' : 'false'} onClick={() => { setSpace('team'); setPath([]); }}>团队共享</button>
              {path.length > 0 ? (
                <>
                  <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 110 }} title={path.map((p) => p.name).join(' / ')}>
                    / {path.at(-1)?.name}
                  </span>
                  <button type="button" style={{ marginLeft: 'auto' }} onClick={() => setPath((cur) => cur.slice(0, -1))}>← 返回</button>
                </>
              ) : null}
            </div>
            <div className="wd-assets-pop-list">
              {loading ? <div style={{ padding: 12 }}>正在加载…</div> : null}
              {error ? <div style={{ padding: 12, color: '#b42318' }}>{error}</div> : null}
              {!loading && !error && rows.length === 0 ? <div style={{ padding: 12, color: '#6b7280' }}>当前目录为空</div> : null}
              {rows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="wd-assets-pop-row"
                  onClick={() => {
                    if (row.kind === 'folder') { setPath((cur) => [...cur, row]); return; }
                    if (onSelect(row)) setOpen(false);
                  }}
                >
                  <span aria-hidden="true">
                    {row.kind === 'folder'
                      ? '📁'
                      : row.category === 'table'
                        ? '📊'
                        : row.category === 'media'
                          ? row.mediaType?.startsWith('image/')
                            ? '🖼️'
                            : row.mediaType?.startsWith('audio/')
                              ? '🎵'
                              : '🎬'
                          : '📄'}
                  </span>
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.name}</span>
                  <small style={{ color: '#6b7280' }}>{row.kind === 'folder' ? '打开' : '选择'}</small>
                </button>
              ))}
            </div>
            <div className="wd-assets-pop-foot">
              <button type="button" className="wd-assets-pop-row" style={{ width: 'auto', fontSize: 12 }} onClick={() => { setOpen(false); openLibrary(); }}>
                打开资产管理 ↗
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
