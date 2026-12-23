import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { buildUploadAccept } from 'workdsh-asset-core/formats';
import {
  assetFileUrl,
  type AssetSearchHitDto,
  type AssetSpace,
  type AssetTreeEntryDto,
  type AssetsClient,
} from './management.js';

const css = `
.wd-assets{display:flex;flex-direction:column;height:100%;width:100%;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827);font:13px/20px "PingFang SC","Microsoft YaHei",sans-serif;overflow:hidden}
.wd-assets-top{display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-1,#fff);flex-wrap:wrap}
.wd-assets-tabs{display:inline-flex;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;overflow:hidden}
.wd-assets-tab{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#4b5563);padding:5px 14px;font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.wd-assets-tab[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.08));color:var(--dsw-alias-label-primary,#111827);font-weight:600}
.wd-assets-search{flex:1 1 200px;max-width:340px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827);font:inherit}
.wd-assets-btn{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827);padding:5px 12px;border-radius:8px;font:inherit;font-size:12px;cursor:pointer}
.wd-assets-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.wd-assets-btn-primary{background:var(--dsw-alias-label-primary,#111827);color:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-body{flex:1 1 auto;display:grid;grid-template-columns:minmax(0,1fr) minmax(280px,36%);min-height:0;overflow:hidden}
.wd-assets-main{display:flex;flex-direction:column;min-height:0;overflow:hidden;border-right:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-assets-crumb{display:flex;align-items:center;gap:4px;padding:8px 16px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);border-bottom:1px solid var(--dsw-alias-border-l1,#f1f5f9)}
.wd-assets-crumb button{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:2px 4px;border-radius:4px}
.wd-assets-crumb button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-list{flex:1 1 auto;overflow:auto;padding:8px 12px;display:flex;flex-direction:column;gap:4px}
.wd-assets-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;border:1px solid transparent;cursor:pointer}
.wd-assets-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.05))}
.wd-assets-row[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.09));border-color:var(--dsw-alias-border-l2,#cbd5e1)}
.wd-assets-row-main{flex:1 1 auto;min-width:0}
.wd-assets-row-main strong{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-assets-row-main small{display:block;font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-assets-badge{font-size:10px;padding:1px 6px;border-radius:999px;background:color-mix(in srgb,#2563eb 18%,var(--dsw-alias-bg-layer-1,transparent));color:color-mix(in srgb,#3b82f6 80%,var(--dsw-alias-label-primary,#1d4ed8));white-space:nowrap}
.wd-assets-badge-warn{background:color-mix(in srgb,#f59e0b 20%,var(--dsw-alias-bg-layer-1,transparent));color:color-mix(in srgb,#f59e0b 85%,var(--dsw-alias-label-primary,#b45309))}
.wd-assets-side{overflow:auto;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,#fff);display:flex;flex-direction:column;gap:12px}
.wd-assets-notice{padding:6px 16px;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-pre{margin:0;padding:10px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827);font:12px/18px ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word;max-height:420px;overflow:auto}
.wd-assets-media{max-width:100%;max-height:360px;border-radius:8px;background:#000}
.wd-assets-index-box{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;font-size:12px}
.wd-assets-field{display:flex;flex-direction:column;gap:3px}
.wd-assets-field input,.wd-assets-field select,.wd-assets-field textarea{border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:6px;padding:4px 8px;font:inherit;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827)}
@media(max-width:760px){.wd-assets-body{grid-template-columns:1fr}.wd-assets-side{border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb)}}
`;

export interface AssetsPanelProps {
  readonly management: AssetsClient;
  readonly toggleNavigation?: () => void;
}

export function AssetsPanel({ management }: AssetsPanelProps): React.ReactElement {
  const [space, setSpace] = useState<AssetSpace>('my');
  const [path, setPath] = useState<AssetTreeEntryDto[]>([]);
  const [rows, setRows] = useState<AssetTreeEntryDto[]>([]);
  const [selected, setSelected] = useState<AssetTreeEntryDto | null>(null);
  const [previewText, setPreviewText] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<AssetSearchHitDto[] | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [metaRequiredDraft, setMetaRequiredDraft] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const parentId = path.at(-1)?.id;
  const uploadAccept = buildUploadAccept(['document', 'table', 'media']);

  const refresh = useCallback(async (nextSpace = space, nextParent = parentId) => {
    setBusy(true);
    try {
      const list = await management.list(nextParent, nextSpace);
      setRows(list);
      setSearchHits(null);
      setSelected((prev) => (prev ? list.find((r) => r.id === prev.id) ?? null : null));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '加载资产失败');
    } finally {
      setBusy(false);
    }
  }, [management, space, parentId]);

  useEffect(() => {
    void refresh(space, parentId);
  }, [space, parentId, refresh]);

  useEffect(() => {
    if (!selected || selected.kind !== 'asset') {
      setPreviewText('');
      if (selected?.kind === 'folder') {
        setMetaRequiredDraft((selected.knowledgeIndex?.metadataRequired ?? []).join(','));
      }
      return;
    }
    if (selected.category === 'document') {
      void management.readText(selected.id, selected.revision?.id, selected.space)
        .then((res) => setPreviewText(res.content))
        .catch(() => setPreviewText('（暂未提取出文本内容，仍可下载原件）'));
    } else {
      setPreviewText('');
    }
  }, [selected, management]);

  const switchSpace = (next: AssetSpace) => {
    setSpace(next);
    setPath([]);
    setSelected(null);
    setSearchHits(null);
    setNotice('');
  };

  const handleCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await management.createFolder(trimmed, parentId, space);
      setNewFolderName('');
      setShowNewFolder(false);
      setNotice(`已在「${space === 'team' ? '团队共享' : '我的资产'}」创建文件夹「${trimmed}」`);
      await refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '创建文件夹失败');
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setNotice('');
    try {
      let okCount = 0;
      for (const file of [...files]) {
        await management.importFile(file, parentId, space);
        okCount += 1;
      }
      setNotice(`已上传 ${okCount} 个文件`);
      await refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '上传失败');
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSearch = async () => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    setBusy(true);
    try {
      const hits = await management.search(q, { space });
      setSearchHits(hits);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '检索失败');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleIndex = async (folder: AssetTreeEntryDto, enabled: boolean) => {
    setBusy(true);
    try {
      const metadataRequired = metaRequiredDraft.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      const updated = await management.updateFolderIndex(folder.space, folder.id, {
        enabled,
        metadataRequired,
      });
      setNotice(enabled ? `已为「${folder.name}」开启知识索引` : `已关闭「${folder.name}」知识索引`);
      await refresh();
      setSelected(updated);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '更新索引开关失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (entry: AssetTreeEntryDto) => {
    setBusy(true);
    try {
      await management.remove(entry.space, entry.id);
      setNotice(`已删除「${entry.name}」`);
      setSelected(null);
      await refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wd-assets" data-source="workdsh-assets-panel">
      <style>{css}</style>
      <header className="wd-assets-top">
        <div className="wd-assets-tabs" role="tablist" aria-label="资产空间">
          <button
            type="button"
            role="tab"
            className="wd-assets-tab"
            data-space="my"
            data-active={space === 'my' ? 'true' : 'false'}
            aria-selected={space === 'my'}
            onClick={() => switchSpace('my')}
          >
            我的资产
          </button>
          <button
            type="button"
            role="tab"
            className="wd-assets-tab"
            data-space="team"
            data-active={space === 'team' ? 'true' : 'false'}
            aria-selected={space === 'team'}
            onClick={() => switchSpace('team')}
          >
            团队共享
          </button>
        </div>

        <input
          className="wd-assets-search"
          placeholder="检索已开启知识索引的内容…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void handleSearch(); }}
        />
        <button type="button" className="wd-assets-btn" onClick={() => void handleSearch()} disabled={busy}>
          检索
        </button>
        <button type="button" className="wd-assets-btn" onClick={() => setShowNewFolder((v) => !v)} disabled={busy}>
          ＋ 新建文件夹
        </button>
        <button type="button" className="wd-assets-btn wd-assets-btn-primary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
          上传文件
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          accept={uploadAccept}
          data-accept={uploadAccept}
          onChange={(e) => void handleUpload(e.currentTarget.files)}
        />
      </header>

      {showNewFolder ? (
        <div className="wd-assets-notice" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="wd-assets-search"
            placeholder="输入新文件夹名称"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleCreateFolder(); }}
          />
          <button type="button" className="wd-assets-btn wd-assets-btn-primary" onClick={() => void handleCreateFolder()}>
            创建
          </button>
          <button type="button" className="wd-assets-btn" onClick={() => setShowNewFolder(false)}>
            取消
          </button>
        </div>
      ) : null}

      {notice ? <div className="wd-assets-notice" role="status">{notice}</div> : null}

      <div className="wd-assets-body">
        <section className="wd-assets-main">
          <div className="wd-assets-crumb">
            <button type="button" onClick={() => { setPath([]); setSearchHits(null); }}>
              {space === 'team' ? '团队共享' : '我的资产'}
            </button>
            {path.map((folder, idx) => (
              <React.Fragment key={folder.id}>
                <span>/</span>
                <button type="button" onClick={() => { setPath((cur) => cur.slice(0, idx + 1)); setSearchHits(null); }}>
                  {folder.name}
                </button>
              </React.Fragment>
            ))}
          </div>

          <div className="wd-assets-list">
            {searchHits !== null ? (
              searchHits.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                  未检索到匹配片段（请确认相关文件夹已开启「知识索引」）
                </div>
              ) : (
                searchHits.map((hit) => (
                  <div key={`${hit.space}:${hit.chunkId}`} className="wd-assets-row" data-hit-node={hit.nodeId}>
                    <div className="wd-assets-row-main">
                      <strong>
                        {hit.documentName}
                        {hit.tableOnlyMetadata ? <span className="wd-assets-badge wd-assets-badge-warn" style={{ marginLeft: 6 }}>仅元信息/计算走 table_exec</span> : null}
                      </strong>
                      <small>{hit.location ? `${hit.location} · ` : ''}分值 {hit.score}</small>
                      <div style={{ fontSize: 12, marginTop: 4, color: 'var(--dsw-alias-label-secondary,#4b5563)' }}>{hit.excerpt}</div>
                    </div>
                    <button
                      type="button"
                      className="wd-assets-btn"
                      onClick={() => management.downloadOriginal(hit.space, hit.nodeId)}
                    >
                      下载原件
                    </button>
                  </div>
                ))
              )
            ) : rows.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center', color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                {busy ? '正在加载…' : '当前目录为空，可新建文件夹或上传文档 / 表格 / 图片音视频。'}
              </div>
            ) : (
              rows.map((entry) => (
                <div
                  key={entry.id}
                  className="wd-assets-row"
                  data-node-id={entry.id}
                  data-active={selected?.id === entry.id ? 'true' : 'false'}
                  onClick={() => setSelected(entry)}
                  onDoubleClick={() => {
                    if (entry.kind === 'folder') {
                      setPath((cur) => [...cur, entry]);
                      setSelected(null);
                    }
                  }}
                >
                  <span aria-hidden="true">{entry.kind === 'folder' ? '📁' : entry.category === 'table' ? '📊' : entry.category === 'media' ? '🎬' : '📄'}</span>
                  <div className="wd-assets-row-main">
                    <strong>{entry.name}</strong>
                    <small>
                      {entry.kind === 'folder'
                        ? '文件夹'
                        : `${entry.asset?.kind?.toUpperCase() ?? 'FILE'} · ${(entry.asset?.byteLength ?? 0).toLocaleString()} B`}
                    </small>
                  </div>
                  {entry.kind === 'folder' && entry.knowledgeIndex?.enabled ? (
                    <span className="wd-assets-badge">知识索引</span>
                  ) : null}
                  {entry.missingOriginal ? (
                    <span className="wd-assets-badge wd-assets-badge-warn">原件缺失</span>
                  ) : null}
                  {entry.kind === 'folder' ? (
                    <button
                      type="button"
                      className="wd-assets-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPath((cur) => [...cur, entry]);
                        setSelected(null);
                      }}
                    >
                      打开
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </section>

        <aside className="wd-assets-side">
          {!selected ? (
            <div style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontSize: 12 }}>
              选中文件或文件夹以查看预览、原件下载或配置「知识索引」。
              <br />
              当前空间：{space === 'team' ? '团队共享（组织提供，跨成员共享）' : '我的资产（成员私有）'}
            </div>
          ) : selected.kind === 'folder' ? (
            <>
              <h3 style={{ margin: 0, fontSize: 15 }}>📁 {selected.name}</h3>
              <div className="wd-assets-index-box">
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={selected.knowledgeIndex?.enabled === true}
                    onChange={(e) => void handleToggleIndex(selected, e.currentTarget.checked)}
                  />
                  启用知识索引（RAG 检索）
                </label>
                <div style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                  开启后：目录内文档会自动切片并支持 BM25 检索与 `[1]..[m]` 溯源引用；表格仅索引表头/描述/元信息，数值计算走 `table_exec`。
                </div>
                <div className="wd-assets-field">
                  <label>必填元数据键（逗号分隔）</label>
                  <input
                    value={metaRequiredDraft}
                    onChange={(e) => setMetaRequiredDraft(e.currentTarget.value)}
                    placeholder="如：department, year"
                  />
                </div>
                <button
                  type="button"
                  className="wd-assets-btn"
                  onClick={() => void handleToggleIndex(selected, selected.knowledgeIndex?.enabled === true)}
                >
                  保存索引规则
                </button>
              </div>
              <button type="button" className="wd-assets-btn" onClick={() => void handleDelete(selected)}>
                删除文件夹
              </button>
            </>
          ) : (
            <>
              <h3 style={{ margin: 0, fontSize: 15 }}>{selected.name}</h3>
              <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary,#4b5563)' }}>
                句柄：<code>asset:{selected.space}:{selected.id}</code>
                {selected.sha256 ? <> · SHA256：<code>{selected.sha256.slice(0, 12)}</code></> : null}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="wd-assets-btn wd-assets-btn-primary"
                  onClick={() => management.downloadOriginal(selected.space, selected.id)}
                >
                  下载原件
                </button>
                <button type="button" className="wd-assets-btn" onClick={() => void handleDelete(selected)}>
                  删除
                </button>
              </div>
              {selected.ingestWarning ? (
                <div className="wd-assets-badge wd-assets-badge-warn" style={{ padding: '6px 10px', borderRadius: 8 }}>
                  {selected.ingestWarning}
                </div>
              ) : null}
              {selected.category === 'media' && selected.mediaType?.startsWith('image/') ? (
                <img className="wd-assets-media" src={assetFileUrl(selected.space, selected.id)} alt={selected.name} />
              ) : null}
              {selected.category === 'media' && selected.mediaType?.startsWith('audio/') ? (
                <audio controls src={assetFileUrl(selected.space, selected.id)} style={{ width: '100%' }} />
              ) : null}
              {selected.category === 'media' && selected.mediaType?.startsWith('video/') ? (
                <video className="wd-assets-media" controls src={assetFileUrl(selected.space, selected.id)} />
              ) : null}
              {selected.category === 'table' ? (
                <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary,#4b5563)' }}>
                  表格资产已按无损网格与只读 SQLite 镜像派生。在对话中直接引用句柄 <code>asset:{selected.space}:{selected.id}</code> 即可用 <code>table_inspect</code> / <code>table_exec</code> 与会话临时表联合计算。
                </div>
              ) : null}
              {previewText ? <pre className="wd-assets-pre">{previewText.slice(0, 12_000)}</pre> : null}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
