import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TABULAR_ASSETS_ENABLED } from 'workdsh-asset-core/formats';
import type {
  AssetSelectionDetailDto,
  AssetSelectionRefDto,
  AssetSpace,
  AssetTreeEntryDto,
  AssetsClient,
} from './management.js';
import {
  ASSETS_PICKER_REQUESTED_EVENT,
  listenAssetsSelectionChanged,
  notifyAssetsSelectionChanged,
} from './selection-events.js';

const css = `
.wd-assets-picker{position:relative;display:inline-flex;align-items:center}
.wd-assets-picker-btn{position:relative;display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:transparent;color:var(--dsw-alias-label-secondary,#888);cursor:pointer}
.wd-assets-picker-btn:hover,.wd-assets-picker-btn[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#111)}
.wd-assets-picker-btn[data-has-selection="true"]{color:var(--dsw-alias-label-primary,#111)}
.wd-assets-picker-count{position:absolute;top:2px;right:1px;min-width:15px;height:15px;padding:0 4px;border-radius:999px;background:#2563eb;color:#fff;font-size:10px;font-weight:600;line-height:15px;text-align:center;box-sizing:border-box}
.wd-assets-pop{position:absolute;left:0;bottom:calc(100% + 10px);z-index:90;width:380px;max-width:calc(100vw - 24px);max-height:min(480px,66vh);display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:var(--dsw-elevation-panel,0 8px 28px rgba(0,0,0,.22));font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary,#111827);overflow:hidden}
.wd-assets-pop-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-assets-pop-tab{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font:inherit;font-size:12px;padding:4px 9px;border-radius:7px;cursor:pointer}
.wd-assets-pop-tab[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16));color:var(--dsw-alias-label-primary,#111827);font-weight:600}
.wd-assets-pop-stat{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-assets-pop-search{margin:8px 10px 4px;padding:5px 9px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:inherit;font:inherit;outline:none}
.wd-assets-pop-crumb{display:flex;align-items:center;gap:4px;padding:4px 10px;font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280);border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.12));overflow-x:auto;scrollbar-width:none}
.wd-assets-pop-crumb button{border:0;background:transparent;color:inherit;font:inherit;padding:1px 4px;border-radius:4px;cursor:pointer;white-space:nowrap}
.wd-assets-pop-crumb button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-pop-legend{display:flex;justify-content:space-between;padding:4px 12px 2px;font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-assets-pop-list{flex:1 1 auto;overflow-y:auto;padding:4px 6px 6px;display:flex;flex-direction:column;gap:2px}
.wd-assets-pop-item{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:8px}
.wd-assets-pop-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1))}
.wd-assets-pop-check{flex:none;margin:0;cursor:pointer;accent-color:#2563eb;width:15px;height:15px}
.wd-assets-pop-check:disabled{cursor:default;opacity:.55}
.wd-assets-pop-main{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:7px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:2px 0;cursor:pointer}
.wd-assets-pop-text{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}
.wd-assets-pop-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.wd-assets-pop-sub{font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-assets-pop-tag{flex:none;font-size:10px;padding:1px 5px;border-radius:999px;background:color-mix(in srgb,#2563eb 18%,var(--dsw-alias-bg-layer-1,transparent));color:color-mix(in srgb,#3b82f6 82%,var(--dsw-alias-label-primary,#1d4ed8))}
.wd-assets-pop-chev{flex:none;color:var(--dsw-alias-label-tertiary,#6b7280);font-size:14px;padding:0 2px}
.wd-assets-pop-star{flex:none;display:grid;place-items:center;width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#6b7280);font-size:15px;line-height:1;cursor:pointer}
.wd-assets-pop-star:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-pop-star[aria-pressed="true"]{color:#f5b942}
.wd-assets-pop-foot{display:flex;align-items:center;gap:8px;padding:8px 10px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-assets-pop-foot-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#4b5563);font:inherit;font-size:12px;cursor:pointer;padding:2px 6px;border-radius:6px}
.wd-assets-pop-foot-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-pop-foot-btn:disabled{opacity:.4;cursor:default}
.wd-assets-pop-done{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:transparent;color:var(--dsw-alias-label-primary,#111827);font:inherit;font-size:12px;padding:3px 10px;border-radius:8px;cursor:pointer}
.wd-assets-pop-done:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
@media(max-width:640px){.wd-assets-pop{position:fixed;left:12px;right:12px;bottom:86px;width:auto}}
`;

function rowIcon(row: Pick<AssetTreeEntryDto, 'kind' | 'category' | 'mediaType'>): string {
  if (row.kind === 'folder') return '📁';
  if (TABULAR_ASSETS_ENABLED && row.category === 'table') return '📊';
  if (row.category === 'media') {
    if (row.mediaType?.startsWith('image/')) return '🖼️';
    if (row.mediaType?.startsWith('audio/')) return '🎵';
    return '🎬';
  }
  return '📄';
}

const keyOf = (space: AssetSpace, nodeId: string): string => `${space}:${nodeId}`;

export interface AssetsAssetPickerProps {
  readonly sessionId?: unknown;
  readonly management: Pick<
    AssetsClient,
    | 'list'
    | 'listAll'
    | 'taskSelectionDetail'
    | 'setTaskSelectionRefs'
    | 'defaultSelection'
    | 'setDefaultSelection'
    | 'applyDefaultsIfUnset'
  >;
  readonly openLibrary: () => void;
  readonly triggerLabel?: string;
  /** Optional single-pick callback for non-chat callers (e.g. quality-analysis source chooser). */
  readonly onSelect?: (entry: AssetTreeEntryDto) => boolean | void;
}

/**
 * Conversation asset scope picker (`conversation.input.left`):
 * - Left checkbox: enable/disable folder or file for the current session (NO text inserted into composer!).
 * - Middle click: browse into folders, or toggle checkbox on files.
 * - Right star `★`: persist as default for every newly opened session (starring also checks for current session).
 * - Defaults to `团队共享` (`team`) first, with `我的资料` (`my`) second.
 */
export function AssetsAssetPicker({
  sessionId,
  management,
  openLibrary,
  triggerLabel = '选择本会话启用的资料（文件夹或文件）',
  onSelect,
}: AssetsAssetPickerProps): React.ReactElement {
  const sid = sessionId ? String(sessionId) : '';
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [space, setSpace] = useState<AssetSpace>('team');
  const [path, setPath] = useState<AssetTreeEntryDto[]>([]);
  const [allRows, setAllRows] = useState<AssetTreeEntryDto[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<AssetSelectionDetailDto[]>([]);
  const [defaults, setDefaults] = useState<AssetSelectionDetailDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  const selectedKeys = useMemo(() => new Set(selected.map((s) => keyOf(s.space, s.nodeId))), [selected]);
  const defaultKeys = useMemo(() => new Set(defaults.map((d) => keyOf(d.space, d.nodeId))), [defaults]);

  const syncSelectionState = useCallback(async (applyDefaults = false) => {
    if (!sid) return;
    try {
      const [selRes, defRes] = await Promise.all([
        applyDefaults
          ? management.applyDefaultsIfUnset(sid).then((r) => ({ items: r.items, applied: r.applied }))
          : management.taskSelectionDetail(sid).then((r) => ({ items: r.items, applied: false })),
        management.defaultSelection(),
      ]);
      setSelected(selRes.items);
      setDefaults(defRes);
      if (selRes.applied) notifyAssetsSelectionChanged(sid);
    } catch {
      // ignore transient load failures on background badge sync
    }
  }, [sid, management]);

  // Auto-apply starred defaults for brand-new untouched sessions and keep badge count synced.
  useEffect(() => {
    if (!sid) return;
    void syncSelectionState(true);
    return listenAssetsSelectionChanged(sid, () => {
      void syncSelectionState(false);
    });
  }, [sid, syncSelectionState]);

  // Allow clicking the chips bar header to open this picker.
  useEffect(() => {
    const onRequest = () => setOpen(true);
    window.addEventListener(ASSETS_PICKER_REQUESTED_EVENT, onRequest);
    return () => window.removeEventListener(ASSETS_PICKER_REQUESTED_EVENT, onRequest);
  }, []);

  const loadSpaceEntries = useCallback(async (targetSpace: AssetSpace) => {
    setLoading(true);
    setError('');
    try {
      const [entries, selRes, defRes] = await Promise.all([
        management.listAll(targetSpace),
        sid ? management.taskSelectionDetail(sid) : Promise.resolve({ explicit: true, items: [] as AssetSelectionDetailDto[] }),
        management.defaultSelection(),
      ]);
      setAllRows(entries);
      setSelected(selRes.items);
      setDefaults(defRes);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载资料失败');
    } finally {
      setLoading(false);
    }
  }, [management, sid]);

  useEffect(() => {
    if (!open) return;
    void loadSpaceEntries(space);
  }, [open, space, loadSpaceEntries]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const byId = useMemo(() => new Map(allRows.map((r) => [r.id, r])), [allRows]);
  const parentId = path.at(-1)?.id;

  const isInheritedSelected = useCallback(
    (row: AssetTreeEntryDto): boolean => {
      let cursor = row.parentId;
      const guard = new Set<string>();
      while (cursor && !guard.has(cursor)) {
        guard.add(cursor);
        if (selectedKeys.has(keyOf(row.space, cursor))) return true;
        cursor = byId.get(cursor)?.parentId;
      }
      return false;
    },
    [selectedKeys, byId],
  );

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      return allRows.filter((row) =>
        row.name.toLowerCase().includes(q) || (row.folderPath ?? '').toLowerCase().includes(q),
      );
    }
    return allRows.filter((row) => (row.parentId ?? undefined) === (parentId || undefined));
  }, [allRows, query, parentId]);

  const writeSessionRefs = async (nextRefs: AssetSelectionRefDto[]) => {
    if (!sid) return;
    const updated = await management.setTaskSelectionRefs(sid, nextRefs);
    setSelected(updated);
    notifyAssetsSelectionChanged(sid);
  };

  const handleToggleCheck = async (row: AssetTreeEntryDto, nextChecked: boolean) => {
    if (!sid) return;
    const targetKey = keyOf(row.space, row.id);
    setBusyKey(targetKey);
    setError('');
    try {
      const currentRefs: AssetSelectionRefDto[] = selected.map(({ space: sp, nodeId }) => ({ space: sp, nodeId }));
      const nextRefs = nextChecked
        ? [...currentRefs.filter((r) => keyOf(r.space, r.nodeId) !== targetKey), { space: row.space, nodeId: row.id }]
        : currentRefs.filter((r) => keyOf(r.space, r.nodeId) !== targetKey);
      await writeSessionRefs(nextRefs);
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新本会话资料选择失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleStar = async (row: AssetTreeEntryDto) => {
    const targetKey = keyOf(row.space, row.id);
    const nextStarred = !defaultKeys.has(targetKey);
    setBusyKey(`star:${targetKey}`);
    setError('');
    try {
      const currentDefaults: AssetSelectionRefDto[] = defaults.map(({ space: sp, nodeId }) => ({ space: sp, nodeId }));
      const nextDefaults = nextStarred
        ? [...currentDefaults.filter((r) => keyOf(r.space, r.nodeId) !== targetKey), { space: row.space, nodeId: row.id }]
        : currentDefaults.filter((r) => keyOf(r.space, r.nodeId) !== targetKey);
      const savedDefaults = await management.setDefaultSelection(nextDefaults);
      setDefaults(savedDefaults);

      // When starring an item, also enable it for the current session (next message) if not already enabled/inherited.
      if (nextStarred && sid && !selectedKeys.has(targetKey) && !isInheritedSelected(row)) {
        const currentRefs: AssetSelectionRefDto[] = selected.map(({ space: sp, nodeId }) => ({ space: sp, nodeId }));
        await writeSessionRefs([...currentRefs, { space: row.space, nodeId: row.id }]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存默认星标失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearSession = async () => {
    if (!sid) return;
    setBusyKey('clear');
    setError('');
    try {
      await writeSessionRefs([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '清空失败');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <>
      <style>{css}</style>
      <div className="wd-assets-picker" ref={rootRef} data-slot="workdsh-assets-picker">
        <button
          type="button"
          className="wd-assets-picker-btn"
          aria-label={triggerLabel}
          aria-expanded={open}
          data-has-selection={selected.length > 0 ? 'true' : 'false'}
          title={selected.length > 0 ? `本会话已启用 ${selected.length} 项资料（点击调整）` : triggerLabel}
          onClick={() => setOpen((v) => !v)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          </svg>
          {selected.length > 0 ? (
            <span className="wd-assets-picker-count" data-selected-count={selected.length}>
              {selected.length}
            </span>
          ) : null}
        </button>

        {open ? (
          <div className="wd-assets-pop" role="dialog" aria-label="选择本会话启用的资料">
            <div className="wd-assets-pop-head">
              <button
                type="button"
                className="wd-assets-pop-tab"
                data-space="team"
                data-active={space === 'team' ? 'true' : 'false'}
                onClick={() => { setSpace('team'); setPath([]); setQuery(''); }}
              >
                团队共享
              </button>
              <button
                type="button"
                className="wd-assets-pop-tab"
                data-space="my"
                data-active={space === 'my' ? 'true' : 'false'}
                onClick={() => { setSpace('my'); setPath([]); setQuery(''); }}
              >
                我的资料
              </button>
              <span className="wd-assets-pop-stat">本会话已选 {selected.length}</span>
            </div>

            <input
              className="wd-assets-pop-search"
              placeholder={`搜索${space === 'team' ? '团队共享' : '我的资料'}文件夹或文件…`}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />

            {!query.trim() && path.length > 0 ? (
              <div className="wd-assets-pop-crumb">
                <button type="button" onClick={() => setPath([])}>
                  {space === 'team' ? '团队共享' : '我的资料'}
                </button>
                {path.map((folder, idx) => (
                  <React.Fragment key={folder.id}>
                    <span>/</span>
                    <button type="button" onClick={() => setPath((cur) => cur.slice(0, idx + 1))}>
                      {folder.name}
                    </button>
                  </React.Fragment>
                ))}
                <button
                  type="button"
                  style={{ marginLeft: 'auto' }}
                  onClick={() => setPath((cur) => cur.slice(0, -1))}
                >
                  ← 上一级
                </button>
              </div>
            ) : null}

            <div className="wd-assets-pop-legend">
              <span>☑ 本会话启用（发消息自动附带，不插正文）</span>
              <span>★ 默认</span>
            </div>

            <div className="wd-assets-pop-list">
              {loading ? <div style={{ padding: 14, textAlign: 'center' }}>正在加载…</div> : null}
              {error ? <div style={{ padding: 10, color: '#ef4444' }}>{error}</div> : null}
              {!loading && !error && visibleRows.length === 0 ? (
                <div style={{ padding: 16, textAlign: 'center', color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                  {query.trim() ? '未找到匹配的文件夹或文件' : '当前目录为空'}
                </div>
              ) : null}
              {!loading && visibleRows.map((row) => {
                const rowKey = keyOf(row.space, row.id);
                const directChecked = selectedKeys.has(rowKey);
                const inherited = !directChecked && isInheritedSelected(row);
                const checked = directChecked || inherited;
                const starred = defaultKeys.has(rowKey);
                const rowBusy = busyKey === rowKey || busyKey === `star:${rowKey}`;
                return (
                  <div key={row.id} className="wd-assets-pop-item" data-picker-node={row.id} data-picker-kind={row.kind}>
                    <input
                      type="checkbox"
                      className="wd-assets-pop-check"
                      checked={checked}
                      disabled={inherited || rowBusy || !sid}
                      aria-label={`勾选 ${row.name}`}
                      title={inherited ? '已随上级目录启用' : checked ? '取消本会话启用' : '在本会话启用'}
                      onChange={(e) => void handleToggleCheck(row, e.currentTarget.checked)}
                    />
                    <button
                      type="button"
                      className="wd-assets-pop-main"
                      onClick={() => {
                        if (row.kind === 'folder') {
                          setQuery('');
                          setPath((cur) => [...cur, row]);
                          return;
                        }
                        if (onSelect) {
                          if (onSelect(row) !== false) setOpen(false);
                          return;
                        }
                        if (!inherited && !rowBusy && sid) {
                          void handleToggleCheck(row, !directChecked);
                        }
                      }}
                    >
                      <span aria-hidden="true">{rowIcon(row)}</span>
                      <span className="wd-assets-pop-text">
                        <span className="wd-assets-pop-name">{row.name}</span>
                        {query.trim() && row.folderPath ? (
                          <span className="wd-assets-pop-sub">{row.folderPath}</span>
                        ) : inherited ? (
                          <span className="wd-assets-pop-sub">已随上级目录启用</span>
                        ) : null}
                      </span>
                      {row.kind === 'folder' && row.knowledgeIndex?.enabled ? (
                        <span className="wd-assets-pop-tag">知识索引</span>
                      ) : null}
                      {row.kind === 'folder' ? <span className="wd-assets-pop-chev" aria-hidden="true">›</span> : null}
                    </button>
                    <button
                      type="button"
                      className="wd-assets-pop-star"
                      aria-pressed={starred}
                      aria-label={starred ? `取消默认：${row.name}` : `设为默认：${row.name}`}
                      title={starred ? '取消默认（不再于新会话自动勾选）' : '设为默认：新会话自动勾选，并立即对下条消息生效'}
                      disabled={rowBusy}
                      onClick={() => void handleToggleStar(row)}
                    >
                      {starred ? '★' : '☆'}
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="wd-assets-pop-foot">
              <span style={{ marginRight: 'auto' }}>
                ★ 默认 {defaults.length} 项
              </span>
              {selected.length > 0 ? (
                <button
                  type="button"
                  className="wd-assets-pop-foot-btn"
                  disabled={busyKey !== null}
                  onClick={() => void handleClearSession()}
                >
                  清空本会话
                </button>
              ) : null}
              <button
                type="button"
                className="wd-assets-pop-foot-btn"
                onClick={() => { setOpen(false); openLibrary(); }}
              >
                资料管理 ↗
              </button>
              <button type="button" className="wd-assets-pop-done" onClick={() => setOpen(false)}>
                完成
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
