import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TABULAR_ASSETS_ENABLED, buildUploadAccept, isOcrDerivableExtension } from 'workdsh-asset-core/formats';
import {
  assetFileUrl,
  type AssetSearchHitDto,
  type AssetSpace,
  type AssetTreeEntryDto,
  type AssetsClient,
  type TablePreviewDto,
} from './management.js';

const css = `
.wd-assets{display:flex;flex-direction:column;height:100%;width:100%;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827);font:13px/20px "PingFang SC","Microsoft YaHei",sans-serif;overflow:hidden}
.wd-assets-top{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-1,#fff);flex-wrap:wrap}
.wd-assets-tabs{display:inline-flex;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;overflow:hidden}
.wd-assets-tab{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#4b5563);padding:5px 14px;font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.wd-assets-tab[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.08));color:var(--dsw-alias-label-primary,#111827);font-weight:600}
.wd-assets-search-wrap{position:relative;flex:1 1 200px;max-width:340px;display:flex;align-items:center}
.wd-assets-search{width:100%;padding:5px 28px 5px 10px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827);font:inherit}
.wd-assets-search-clear{position:absolute;right:6px;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#6b7280);cursor:pointer;padding:2px 4px;border-radius:4px;font-size:12px;line-height:1}
.wd-assets-search-clear:hover{color:var(--dsw-alias-label-primary,#111827);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.wd-assets-input{padding:5px 10px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827);font:inherit}
.wd-assets-btn{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827);padding:5px 12px;border-radius:8px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.wd-assets-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.wd-assets-btn:disabled{opacity:.55;cursor:not-allowed}
.wd-assets-btn-subtle{border-color:transparent;color:var(--dsw-alias-label-secondary,#4b5563);padding:5px 8px}
.wd-assets-btn-primary{background:var(--dsw-alias-label-primary,#111827);color:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-btn-primary:hover:not(:disabled){background:var(--dsw-alias-label-primary,#111827);opacity:.88}
.wd-assets-btn-danger{border-color:color-mix(in srgb,#dc2626 42%,var(--dsw-alias-border-l2,#d1d5db));color:color-mix(in srgb,#ef4444 82%,var(--dsw-alias-label-primary,#b91c1c));background:color-mix(in srgb,#dc2626 8%,var(--dsw-alias-bg-layer-1,#fff))}
.wd-assets-btn-danger:hover:not(:disabled){background:color-mix(in srgb,#dc2626 16%,var(--dsw-alias-bg-layer-1,#fff))}
.wd-assets-btn-danger-solid{background:#dc2626;color:#fff;border-color:#dc2626}
.wd-assets-btn-danger-solid:hover:not(:disabled){background:#b91c1c}
.wd-assets-body{flex:1 1 auto;display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,38%);min-height:0;overflow:hidden}
.wd-assets-main{display:flex;flex-direction:column;min-height:0;overflow:hidden;border-right:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-assets-crumb{display:flex;align-items:center;gap:6px;padding:8px 16px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);border-bottom:1px solid var(--dsw-alias-border-l1,#f1f5f9);flex-wrap:wrap}
.wd-assets-crumb button{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:2px 6px;border-radius:5px}
.wd-assets-crumb button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-list{flex:1 1 auto;overflow:auto;padding:8px 12px;display:flex;flex-direction:column;gap:4px}
.wd-assets-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;border:1px solid transparent;cursor:pointer}
.wd-assets-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.08))}
.wd-assets-row[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));border-color:var(--dsw-alias-border-l2,#cbd5e1)}
.wd-assets-row-main{flex:1 1 auto;min-width:0}
.wd-assets-row-main strong{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-assets-row-main small{display:block;font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-assets-badge{font-size:10px;padding:1px 6px;border-radius:999px;background:color-mix(in srgb,#2563eb 18%,var(--dsw-alias-bg-layer-1,transparent));color:color-mix(in srgb,#3b82f6 80%,var(--dsw-alias-label-primary,#1d4ed8));white-space:nowrap}
.wd-assets-badge-warn{background:color-mix(in srgb,#f59e0b 20%,var(--dsw-alias-bg-layer-1,transparent));color:color-mix(in srgb,#f59e0b 85%,var(--dsw-alias-label-primary,#b45309))}
.wd-assets-side{overflow:auto;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,#fff);display:flex;flex-direction:column;gap:12px}
.wd-assets-notice{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 16px;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827)}
.wd-assets-notice[data-tone="error"]{background:color-mix(in srgb,#dc2626 12%,var(--dsw-alias-bg-layer-1,#fff));color:color-mix(in srgb,#ef4444 85%,var(--dsw-alias-label-primary,#991b1b));border-bottom-color:color-mix(in srgb,#dc2626 35%,var(--dsw-alias-border-l2,#e5e7eb))}
.wd-assets-notice[data-tone="warn"]{background:color-mix(in srgb,#f59e0b 12%,var(--dsw-alias-bg-layer-1,#fff));color:color-mix(in srgb,#f59e0b 85%,var(--dsw-alias-label-primary,#92400e))}
.wd-assets-notice-close{border:0;background:transparent;color:inherit;cursor:pointer;padding:2px 6px;border-radius:4px;font-size:13px;line-height:1;opacity:.75}
.wd-assets-notice-close:hover{opacity:1;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.wd-assets-pre{margin:0;padding:10px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827);font:12px/18px ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word;max-height:420px;overflow:auto}
.wd-assets-media{max-width:100%;max-height:360px;border-radius:8px;background:#000}
img.wd-assets-media{background:transparent;border:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-assets-index-box{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:10px;font-size:12px}
.wd-assets-table-wrap{overflow:auto;max-height:340px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:8px}
.wd-assets-table{width:100%;border-collapse:collapse;font-size:11px;line-height:16px}
.wd-assets-table th,.wd-assets-table td{padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,#f1f5f9);border-right:1px solid var(--dsw-alias-border-l1,#f1f5f9);text-align:left;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-assets-table th{background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-secondary,#4b5563);font-weight:600;position:sticky;top:0}
.wd-assets-sheet-tabs{display:flex;gap:6px;flex-wrap:wrap}
.wd-assets-sheet-tab{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:transparent;color:var(--dsw-alias-label-secondary,#4b5563);padding:3px 9px;border-radius:6px;font:inherit;font-size:11px;cursor:pointer}
.wd-assets-sheet-tab[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary,#111827);font-weight:600}
.wd-assets-modal-backdrop{position:fixed;inset:0;z-index:120;background:rgba(0,0,0,.5);display:grid;place-items:center;padding:16px}
.wd-assets-modal{width:min(420px,100%);border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827);box-shadow:0 16px 40px rgba(0,0,0,.28);padding:18px 20px;display:flex;flex-direction:column;gap:12px}
.wd-assets-modal h4{margin:0;font-size:15px;font-weight:600}
.wd-assets-modal p{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary,#4b5563)}
.wd-assets-modal-warn{padding:8px 10px;border-radius:8px;font-size:12px;background:color-mix(in srgb,#dc2626 10%,var(--dsw-alias-bg-layer-1,#fff));color:color-mix(in srgb,#ef4444 85%,var(--dsw-alias-label-primary,#991b1b))}
.wd-assets-modal-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
.wd-assets-select{padding:5px 8px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827);font:inherit;font-size:12px}
@media(max-width:760px){.wd-assets-body{grid-template-columns:1fr}.wd-assets-side{border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb)}}
`;

function cleanErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const stripped = raw.replace(/^ASSET_[A-Z_]+:\s*/, '').trim();
  return stripped || fallback;
}

function entryIcon(entry: Pick<AssetTreeEntryDto, 'kind' | 'category' | 'mediaType'>): string {
  if (entry.kind === 'folder') return '📁';
  if (TABULAR_ASSETS_ENABLED && entry.category === 'table') return '📊';
  if (entry.category === 'media') {
    if (entry.mediaType?.startsWith('image/')) return '🖼️';
    if (entry.mediaType?.startsWith('audio/')) return '🎵';
    return '🎬';
  }
  return '📄';
}

function retrievalModeLabel(mode: 'bm25' | 'hybrid' | 'hybrid+rerank' | undefined): string {
  if (mode === 'hybrid+rerank') return '混合检索 + 重排';
  if (mode === 'hybrid') return '关键词 + 向量混合检索';
  return '关键词检索';
}

function isOcrCandidate(entry: Pick<AssetTreeEntryDto, 'kind' | 'name' | 'asset'>): boolean {
  if (entry.kind !== 'asset') return false;
  const dot = entry.name.lastIndexOf('.');
  const ext = dot >= 0 ? entry.name.slice(dot).toLowerCase() : (entry.asset?.kind ? `.${entry.asset.kind.toLowerCase()}` : '');
  return Boolean(ext) && isOcrDerivableExtension(ext);
}

function ocrStatusBadge(entry: AssetTreeEntryDto): { label: string; warn: boolean } | null {
  if (entry.kind !== 'asset') return null;
  if (entry.ocrStatus === 'pending') return { label: 'OCR 识别中…', warn: false };
  if (entry.ocrStatus === 'failed') return { label: 'OCR 失败', warn: true };
  if (entry.ocrStatus === 'no_text') return { label: '纯图片', warn: false };
  if (entry.ocrStatus === 'ready' && (entry.parserEngine === 'paddleocr-vl' || entry.parserEngine === 'hybrid')) {
    return { label: '已 OCR', warn: false };
  }
  return null;
}

const PREVIEW_CHAR_LIMIT = 12_000;

export interface AssetsPanelProps {
  readonly management: AssetsClient;
  readonly toggleNavigation?: () => void;
}

export function AssetsPanel({ management }: AssetsPanelProps): React.ReactElement {
  const [space, setSpace] = useState<AssetSpace>('team');
  const [path, setPath] = useState<AssetTreeEntryDto[]>([]);
  const [rows, setRows] = useState<AssetTreeEntryDto[]>([]);
  const [selected, setSelected] = useState<AssetTreeEntryDto | null>(null);
  const [previewText, setPreviewText] = useState<string>('');
  const [previewTotalChars, setPreviewTotalChars] = useState<number>(0);
  const [tablePreview, setTablePreview] = useState<TablePreviewDto | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(0);
  const [copiedHandle, setCopiedHandle] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeSearchQuery, setActiveSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<AssetSearchHitDto[] | null>(null);
  const [searchMode, setSearchMode] = useState<'bm25' | 'hybrid' | 'hybrid+rerank'>('bm25');
  const [searchWarnings, setSearchWarnings] = useState<readonly string[]>([]);
  const [activeHitKey, setActiveHitKey] = useState<string | null>(null);

  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'warn' | 'error' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);

  const [showRetrievalCfg, setShowRetrievalCfg] = useState(false);
  const [hasExistingRetrievalCfg, setHasExistingRetrievalCfg] = useState(false);
  const [confirmClearCfg, setConfirmClearCfg] = useState(false);
  const [embProtocol, setEmbProtocol] = useState<'openai-compatible' | 'custom'>('openai-compatible');
  const [embEndpoint, setEmbEndpoint] = useState('');
  const [embModel, setEmbModel] = useState('');
  const [embCredRef, setEmbCredRef] = useState('');
  const [rerankProtocol, setRerankProtocol] = useState<'cohere-compatible' | 'custom'>('cohere-compatible');
  const [rerankEndpoint, setRerankEndpoint] = useState('');
  const [rerankModel, setRerankModel] = useState('');
  const [rerankCredRef, setRerankCredRef] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<AssetTreeEntryDto | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const parentId = path.at(-1)?.id;
  const uploadAccept = buildUploadAccept(['document', 'table', 'media']);

  const showNotice = useCallback((text: string, tone: 'info' | 'warn' | 'error' = 'info') => {
    setNotice(text ? { text, tone } : null);
  }, []);

  const refresh = useCallback(async (nextSpace = space, nextParent = parentId, keepSelectedId?: string) => {
    setBusy(true);
    try {
      const list = await management.list(nextParent, nextSpace);
      setRows(list);
      setSearchHits(null);
      setActiveSearchQuery('');
      setSearchWarnings([]);
      setActiveHitKey(null);
      setSelected((prev) => {
        const targetId = keepSelectedId ?? prev?.id;
        return targetId ? list.find((r) => r.id === targetId) ?? null : null;
      });
    } catch (e) {
      showNotice(cleanErrorMessage(e, '加载资料失败'), 'error');
    } finally {
      setBusy(false);
    }
  }, [management, space, parentId, showNotice]);

  useEffect(() => {
    void refresh(space, parentId);
  }, [space, parentId, refresh]);

  const hasPendingOcr = rows.some((r) => r.ocrStatus === 'pending');
  useEffect(() => {
    if (!hasPendingOcr || searchHits !== null) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void management.list(parentId, space)
        .then((list) => {
          if (cancelled) return;
          setRows(list);
          setSelected((prev) => (prev ? list.find((r) => r.id === prev.id) ?? prev : null));
        })
        .catch(() => {});
    }, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hasPendingOcr, searchHits, management, parentId, space]);

  useEffect(() => {
    if (!deleteTarget && !confirmClearCfg) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        setDeleteTarget(null);
        setConfirmClearCfg(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [deleteTarget, confirmClearCfg, busy]);

  useEffect(() => {
    setCopiedHandle(false);
    setActiveSheetIdx(0);
    if (!selected || selected.kind !== 'asset') {
      setPreviewText('');
      setPreviewTotalChars(0);
      setTablePreview(null);
      return;
    }
    if (selected.category === 'document' || (selected.category === 'media' && selected.ocrStatus === 'ready')) {
      setTablePreview(null);
      let cancelled = false;
      void management.readText(selected.id, selected.revision?.id, selected.space)
        .then((res) => {
          if (!cancelled) {
            setPreviewText(res.content);
            setPreviewTotalChars(res.totalChars ?? res.content.length);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setPreviewText(
              selected.category === 'media'
                ? ''
                : '（暂未提取出文本内容，仍可下载原件查看）',
            );
            setPreviewTotalChars(0);
          }
        });
      return () => { cancelled = true; };
    }
    if (TABULAR_ASSETS_ENABLED && selected.category === 'table') {
      setPreviewText('');
      setPreviewTotalChars(0);
      let cancelled = false;
      void management.tablePreview(selected.space, selected.id)
        .then((res) => { if (!cancelled) setTablePreview(res); })
        .catch(() => { if (!cancelled) setTablePreview(null); });
      return () => { cancelled = true; };
    }
    setPreviewText('');
    setPreviewTotalChars(0);
    setTablePreview(null);
  }, [selected, management]);

  const switchSpace = (next: AssetSpace) => {
    setSpace(next);
    setPath([]);
    setSelected(null);
    setSearchHits(null);
    setActiveSearchQuery('');
    setSearchWarnings([]);
    setActiveHitKey(null);
    setNotice(null);
  };

  const exitSearch = () => {
    setSearchQuery('');
    setActiveSearchQuery('');
    setSearchHits(null);
    setSearchWarnings([]);
    setActiveHitKey(null);
  };

  const handleCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await management.createFolder(trimmed, parentId, space);
      setNewFolderName('');
      setShowNewFolder(false);
      showNotice(`已在「${space === 'team' ? '团队共享' : '我的资料'}」创建文件夹「${trimmed}」`);
      await refresh();
    } catch (e) {
      showNotice(cleanErrorMessage(e, '创建文件夹失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setNotice(null);
    const list = [...files];
    let okCount = 0;
    const errors: string[] = [];
    try {
      for (const file of list) {
        try {
          await management.importFile(file, parentId, space);
          okCount += 1;
        } catch (e) {
          errors.push(`${file.name}：${cleanErrorMessage(e, '上传失败')}`);
        }
      }
      if (errors.length === 0) {
        showNotice(`已上传 ${okCount} 个文件`);
      } else if (okCount > 0) {
        showNotice(`已上传 ${okCount} 个文件，${errors.length} 个失败（${errors[0]}）`, 'warn');
      } else {
        showNotice(errors[0] ?? '上传失败', 'error');
      }
      await refresh();
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSearch = async () => {
    const q = searchQuery.trim();
    if (!q) {
      exitSearch();
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await management.searchDetail(q, { space });
      setActiveSearchQuery(q);
      setSearchHits([...res.hits]);
      setSearchMode(res.retrievalMode);
      setSearchWarnings(res.warnings);
      setActiveHitKey(null);
    } catch (e) {
      showNotice(cleanErrorMessage(e, '检索失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSelectSearchHit = async (hit: AssetSearchHitDto) => {
    const key = `${hit.space}:${hit.chunkId}`;
    setActiveHitKey(key);
    try {
      const { entry } = await management.getNode(hit.space, hit.nodeId);
      setSelected(entry);
    } catch (e) {
      showNotice(cleanErrorMessage(e, '无法加载该资料详情'), 'error');
    }
  };

  const handleLocateSearchHit = async (hit: AssetSearchHitDto) => {
    setBusy(true);
    try {
      const { entry, ancestors } = await management.getNode(hit.space, hit.nodeId);
      setSpace(hit.space);
      setPath(ancestors);
      exitSearch();
      const targetParentId = ancestors.at(-1)?.id;
      const list = await management.list(targetParentId, hit.space);
      setRows(list);
      setSelected(list.find((r) => r.id === entry.id) ?? entry);
    } catch (e) {
      showNotice(cleanErrorMessage(e, '定位目录失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenRetrievalConfig = async () => {
    const next = !showRetrievalCfg;
    setShowRetrievalCfg(next);
    if (!next) return;
    try {
      const cfg = await management.getRetrievalConfig();
      setHasExistingRetrievalCfg(Boolean(cfg.embedding?.endpoint || cfg.rerank?.endpoint));
      setEmbProtocol(cfg.embedding?.protocol ?? 'openai-compatible');
      setEmbEndpoint(cfg.embedding?.endpoint ?? '');
      setEmbModel(cfg.embedding?.model ?? '');
      setEmbCredRef(cfg.embedding?.credentialRef ?? '');
      setRerankProtocol(cfg.rerank?.protocol ?? 'cohere-compatible');
      setRerankEndpoint(cfg.rerank?.endpoint ?? '');
      setRerankModel(cfg.rerank?.model ?? '');
      setRerankCredRef(cfg.rerank?.credentialRef ?? '');
    } catch {
      // ignore initial load error
    }
  };

  const persistRetrievalConfig = async () => {
    setBusy(true);
    setConfirmClearCfg(false);
    try {
      const hasEmb = Boolean(embEndpoint.trim());
      const hasRerank = Boolean(rerankEndpoint.trim());
      await management.setRetrievalConfig({
        ...(hasEmb
          ? {
              embedding: {
                protocol: embProtocol,
                endpoint: embEndpoint.trim(),
                ...(embModel.trim() ? { model: embModel.trim() } : {}),
                ...(embCredRef.trim() ? { credentialRef: embCredRef.trim() } : {}),
              },
            }
          : {}),
        ...(hasRerank
          ? {
              rerank: {
                protocol: rerankProtocol,
                endpoint: rerankEndpoint.trim(),
                ...(rerankModel.trim() ? { model: rerankModel.trim() } : {}),
                ...(rerankCredRef.trim() ? { credentialRef: rerankCredRef.trim() } : {}),
              },
            }
          : {}),
      });
      setHasExistingRetrievalCfg(hasEmb || hasRerank);
      showNotice(
        hasEmb || hasRerank
          ? '已保存文档向量与重排检索配置（仅作用于文档类资料）'
          : '已停用向量与重排配置，当前使用关键词检索',
      );
      setShowRetrievalCfg(false);
    } catch (e) {
      showNotice(cleanErrorMessage(e, '保存检索配置失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRetrievalConfig = async () => {
    const emptyAll = !embEndpoint.trim() && !rerankEndpoint.trim();
    if (emptyAll) {
      if (hasExistingRetrievalCfg) {
        setConfirmClearCfg(true);
        return;
      }
      showNotice('请填写 Embedding 或 Rerank 服务地址后再保存（未配置时默认使用关键词检索）', 'warn');
      return;
    }
    await persistRetrievalConfig();
  };

  const handleToggleIndex = async (folder: AssetTreeEntryDto, enabled: boolean, vectorEnabled?: boolean) => {
    setBusy(true);
    try {
      const updated = await management.updateFolderIndex(folder.space, folder.id, {
        enabled,
        ...(vectorEnabled !== undefined ? { vectorEnabled } : {}),
      });
      showNotice(
        enabled
          ? vectorEnabled === true
            ? `已为「${folder.name}」开启知识索引与文档向量召回`
            : `已为「${folder.name}」开启知识索引`
          : `已关闭「${folder.name}」知识索引并清理索引`,
      );
      await refresh(space, parentId, folder.id);
      setSelected(updated);
    } catch (e) {
      showNotice(cleanErrorMessage(e, '更新知识索引开关失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRebuildFolder = async (folder: AssetTreeEntryDto) => {
    setBusy(true);
    try {
      await management.rebuildFolderIndex(folder.space, folder.id);
      showNotice(`已重建「${folder.name}」知识索引`);
      await refresh(space, parentId, folder.id);
    } catch (e) {
      showNotice(cleanErrorMessage(e, '重建索引失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setBusy(true);
    try {
      await management.remove(target.space, target.id);
      setDeleteTarget(null);
      setSelected((prev) => (prev?.id === target.id ? null : prev));
      showNotice(`已删除「${target.name}」`);
      if (searchHits !== null) {
        setSearchHits((cur) => (cur ? cur.filter((h) => h.nodeId !== target.id) : null));
      } else {
        await refresh();
      }
    } catch (e) {
      showNotice(cleanErrorMessage(e, '删除失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyHandle = async (entry: AssetTreeEntryDto) => {
    const handle = `asset:${entry.space}:${entry.id}`;
    try {
      await navigator.clipboard.writeText(handle);
      setCopiedHandle(true);
      setTimeout(() => setCopiedHandle(false), 1600);
    } catch {
      showNotice('当前环境不支持自动复制，请手动选中句柄复制', 'warn');
    }
  };

  const handleRerunOcr = async (entry: AssetTreeEntryDto) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await management.ocrRerun({ space: entry.space, nodeId: entry.id });
      const chars = res.markdown.trim().length;
      showNotice(
        chars > 0
          ? `已完成「${entry.name}」深度版面解析（识别 ${chars.toLocaleString()} 字）`
          : `已完成「${entry.name}」识别（未检出明显文字）`,
      );
      setPreviewText(res.markdown);
      setPreviewTotalChars(res.markdown.length);
      await refresh(space, parentId, entry.id);
      if (res.entry) setSelected(res.entry);
    } catch (e) {
      showNotice(cleanErrorMessage(e, 'OCR 识别失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExportDocx = async (entry: AssetTreeEntryDto) => {
    setBusy(true);
    try {
      await management.ocrExportDocx({ space: entry.space, nodeId: entry.id, title: entry.name });
      showNotice(`已导出 Word 文档`);
    } catch (e) {
      showNotice(cleanErrorMessage(e, '导出 Word 失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const currentSheet = tablePreview?.sheets[activeSheetIdx] ?? tablePreview?.sheets[0];

  return (
    <div className="wd-assets" data-source="workdsh-assets-panel">
      <style>{css}</style>
      <header className="wd-assets-top">
        <div className="wd-assets-tabs" role="tablist" aria-label="资料空间">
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
          <button
            type="button"
            role="tab"
            className="wd-assets-tab"
            data-space="my"
            data-active={space === 'my' ? 'true' : 'false'}
            aria-selected={space === 'my'}
            onClick={() => switchSpace('my')}
          >
            我的资料
          </button>
        </div>

        <div className="wd-assets-search-wrap">
          <input
            className="wd-assets-search"
            placeholder="检索已开启知识索引的内容…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSearch();
              if (e.key === 'Escape' && searchHits !== null) exitSearch();
            }}
          />
          {searchQuery || searchHits !== null ? (
            <button
              type="button"
              className="wd-assets-search-clear"
              aria-label="清空检索"
              title="清空检索"
              onClick={exitSearch}
            >
              ✕
            </button>
          ) : null}
        </div>
        <button type="button" className="wd-assets-btn" onClick={() => void handleSearch()} disabled={busy}>
          检索
        </button>
        <button type="button" className="wd-assets-btn" onClick={() => setShowNewFolder((v) => !v)} disabled={busy}>
          ＋ 新建文件夹
        </button>
        <button type="button" className="wd-assets-btn wd-assets-btn-primary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
          上传文件
        </button>
        <button
          type="button"
          className="wd-assets-btn wd-assets-btn-subtle"
          title="配置可选的文档向量与重排检索服务"
          aria-expanded={showRetrievalCfg}
          onClick={() => void handleOpenRetrievalConfig()}
          disabled={busy}
        >
          ⚙ 高级设置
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

      {showRetrievalCfg ? (
        <div className="wd-assets-notice" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong>向量服务（可选，仅文档类）</strong>
            <select className="wd-assets-select" value={embProtocol} onChange={(e) => setEmbProtocol(e.currentTarget.value as 'openai-compatible' | 'custom')}>
              <option value="openai-compatible">openai-compatible</option>
              <option value="custom">custom</option>
            </select>
            <input className="wd-assets-input" style={{ flex: '1 1 200px', maxWidth: 320 }} placeholder="服务地址，如 http://127.0.0.1:8000/v1" value={embEndpoint} onChange={(e) => setEmbEndpoint(e.currentTarget.value)} />
            <input className="wd-assets-input" style={{ maxWidth: 160 }} placeholder="模型名（如 bge-m3）" value={embModel} onChange={(e) => setEmbModel(e.currentTarget.value)} />
            <input className="wd-assets-input" style={{ maxWidth: 140 }} placeholder="凭据引用（可选）" value={embCredRef} onChange={(e) => setEmbCredRef(e.currentTarget.value)} />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong>重排服务（可选）</strong>
            <select className="wd-assets-select" value={rerankProtocol} onChange={(e) => setRerankProtocol(e.currentTarget.value as 'cohere-compatible' | 'custom')}>
              <option value="cohere-compatible">cohere-compatible</option>
              <option value="custom">custom</option>
            </select>
            <input className="wd-assets-input" style={{ flex: '1 1 200px', maxWidth: 320 }} placeholder="服务地址，如 http://127.0.0.1:8001/v1" value={rerankEndpoint} onChange={(e) => setRerankEndpoint(e.currentTarget.value)} />
            <input className="wd-assets-input" style={{ maxWidth: 160 }} placeholder="模型名（如 bge-reranker）" value={rerankModel} onChange={(e) => setRerankModel(e.currentTarget.value)} />
            <input className="wd-assets-input" style={{ maxWidth: 140 }} placeholder="凭据引用（可选）" value={rerankCredRef} onChange={(e) => setRerankCredRef(e.currentTarget.value)} />
            <button type="button" className="wd-assets-btn wd-assets-btn-primary" onClick={() => void handleSaveRetrievalConfig()} disabled={busy}>
              保存配置
            </button>
            <button type="button" className="wd-assets-btn" onClick={() => setShowRetrievalCfg(false)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      {showNewFolder ? (
        <div className="wd-assets-notice" style={{ justifyContent: 'flex-start', gap: 8 }}>
          <input
            className="wd-assets-input"
            style={{ width: 260 }}
            autoFocus
            placeholder="输入新文件夹名称"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleCreateFolder();
              if (e.key === 'Escape') setShowNewFolder(false);
            }}
          />
          <button type="button" className="wd-assets-btn wd-assets-btn-primary" onClick={() => void handleCreateFolder()} disabled={busy}>
            创建
          </button>
          <button type="button" className="wd-assets-btn" onClick={() => setShowNewFolder(false)}>
            取消
          </button>
        </div>
      ) : null}

      {notice ? (
        <div className="wd-assets-notice" role="status" data-tone={notice.tone}>
          <span>{notice.text}</span>
          <button type="button" className="wd-assets-notice-close" aria-label="关闭提示" onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      ) : null}

      <div className="wd-assets-body">
        <section className="wd-assets-main">
          {searchHits !== null ? (
            <div className="wd-assets-crumb" data-search-banner="true">
              <button type="button" className="wd-assets-btn" onClick={exitSearch}>
                ← 返回目录
              </button>
              <span>
                检索「{activeSearchQuery}」命中 {searchHits.length} 条（{retrievalModeLabel(searchMode)}）
              </span>
              {searchWarnings.length > 0 ? (
                <span className="wd-assets-badge wd-assets-badge-warn" title={searchWarnings.join('；')}>
                  {searchWarnings[0]}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="wd-assets-crumb">
              <button type="button" onClick={() => { setPath([]); setSearchHits(null); }}>
                {space === 'team' ? '团队共享' : '我的资料'}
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
          )}

          <div className="wd-assets-list">
            {searchHits !== null ? (
              searchHits.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                  未检索到匹配内容（请确认目标文件夹已开启「知识索引」）
                </div>
              ) : (
                searchHits.map((hit) => {
                  const key = `${hit.space}:${hit.chunkId}`;
                  return (
                    <div
                      key={key}
                      className="wd-assets-row"
                      data-hit-node={hit.nodeId}
                      data-active={activeHitKey === key ? 'true' : 'false'}
                      onClick={() => void handleSelectSearchHit(hit)}
                    >
                      <div className="wd-assets-row-main">
                        <strong>
                          {hit.documentName}
                          {TABULAR_ASSETS_ENABLED && hit.tableOnlyMetadata ? (
                            <span className="wd-assets-badge wd-assets-badge-warn" style={{ marginLeft: 6 }}>
                              表格摘要（对话中可精确计算）
                            </span>
                          ) : null}
                        </strong>
                        <small>{hit.location ? `${hit.location} · ` : ''}相关度 {hit.score}</small>
                        <div style={{ fontSize: 12, marginTop: 4, color: 'var(--dsw-alias-label-secondary,#4b5563)' }}>{hit.excerpt}</div>
                      </div>
                      <button
                        type="button"
                        className="wd-assets-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleLocateSearchHit(hit);
                        }}
                      >
                        定位目录
                      </button>
                      <button
                        type="button"
                        className="wd-assets-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          management.downloadOriginal(hit.space, hit.nodeId);
                        }}
                      >
                        下载原件
                      </button>
                    </div>
                  );
                })
              )
            ) : rows.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center', color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                {busy
                  ? '正在加载…'
                  : TABULAR_ASSETS_ENABLED
                    ? '当前目录为空，可新建文件夹或上传文档 / 表格 / 图片音视频。'
                    : '当前目录为空，可新建文件夹或上传文档 / 图片音视频。'}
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
                  <span aria-hidden="true">{entryIcon(entry)}</span>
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
                  {(() => {
                    const badge = ocrStatusBadge(entry);
                    return badge ? (
                      <span className={badge.warn ? 'wd-assets-badge wd-assets-badge-warn' : 'wd-assets-badge'}>
                        {badge.label}
                      </span>
                    ) : null;
                  })()}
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
              选中文件或文件夹以查看预览、原件下载或开关「知识索引」。
              <br />
              当前空间：{space === 'team' ? '团队共享（组织提供，跨成员共享）' : '我的资料（成员私有）'}
            </div>
          ) : selected.kind === 'folder' ? (
            <>
              <h3 style={{ margin: 0, fontSize: 15 }}>📁 {selected.name}</h3>
              <div className="wd-assets-index-box">
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={selected.knowledgeIndex?.enabled === true}
                    onChange={(e) => void handleToggleIndex(selected, e.currentTarget.checked)}
                  />
                  启用知识索引（对话自动检索与来源溯源）
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    disabled={busy || selected.knowledgeIndex?.enabled !== true}
                    checked={selected.knowledgeIndex?.vectorEnabled === true}
                    onChange={(e) => void handleToggleIndex(selected, selected.knowledgeIndex?.enabled === true, e.currentTarget.checked)}
                  />
                  启用文档语义检索（需在高级设置配置向量服务）
                </label>
                <div style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)', lineHeight: '18px' }}>
                  {TABULAR_ASSETS_ENABLED
                    ? '开启后即刻生效：目录内文档可直接被对话检索定位并支持序号溯源与全文精读；表格仅收录表头与摘要，数据统计与同比环比会自动走精确表格计算。'
                    : '开启后即刻生效：目录内文档可直接被对话检索定位并支持序号溯源与全文精读。'}
                </div>
                {selected.knowledgeIndex?.enabled ? (
                  <div>
                    <button
                      type="button"
                      className="wd-assets-btn"
                      onClick={() => void handleRebuildFolder(selected)}
                      disabled={busy}
                    >
                      重建索引
                    </button>
                  </div>
                ) : null}
              </div>
              <div style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="wd-assets-btn wd-assets-btn-danger"
                  disabled={busy}
                  onClick={() => setDeleteTarget(selected)}
                >
                  删除文件夹
                </button>
              </div>
            </>
          ) : (
            <>
              <h3 style={{ margin: 0, fontSize: 15 }}>{selected.name}</h3>
              <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary,#4b5563)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span>句柄：<code>asset:{selected.space}:{selected.id}</code></span>
                <button
                  type="button"
                  className="wd-assets-btn"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() => void handleCopyHandle(selected)}
                >
                  {copiedHandle ? '已复制' : '复制句柄'}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="wd-assets-btn wd-assets-btn-primary"
                  onClick={() => management.downloadOriginal(selected.space, selected.id)}
                >
                  下载原件
                </button>
                {isOcrCandidate(selected) ? (
                  <button
                    type="button"
                    className="wd-assets-btn"
                    data-ocr-rerun="true"
                    disabled={busy}
                    onClick={() => void handleRerunOcr(selected)}
                  >
                    {selected.parserEngine === 'paddleocr-vl' || selected.parserEngine === 'hybrid'
                      ? '重新 OCR 识别'
                      : '深度版面解析 (OCR)'}
                  </button>
                ) : null}
                {isOcrCandidate(selected) && previewText.trim().length > 0 ? (
                  <button
                    type="button"
                    className="wd-assets-btn"
                    disabled={busy}
                    onClick={() => void handleExportDocx(selected)}
                  >
                    导出 Word (.docx)
                  </button>
                ) : null}
                <button
                  type="button"
                  className="wd-assets-btn wd-assets-btn-danger"
                  disabled={busy}
                  onClick={() => setDeleteTarget(selected)}
                >
                  删除
                </button>
              </div>
              {selected.ocrStatus === 'pending' ? (
                <div className="wd-assets-badge" style={{ padding: '6px 10px', borderRadius: 8, whiteSpace: 'normal' }}>
                  后台 OCR 识别排队处理中，完成后将自动刷新并进入知识库检索…
                </div>
              ) : selected.ocrStatus === 'no_text' ? (
                <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                  已扫描：未检出明显正文文字（纯图片）。如需强制重跑，可点击上方「深度版面解析 (OCR)」。
                </div>
              ) : null}
              {selected.ingestWarning ? (
                <div className="wd-assets-badge wd-assets-badge-warn" style={{ padding: '6px 10px', borderRadius: 8, whiteSpace: 'normal' }}>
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
              {TABULAR_ASSETS_ENABLED && selected.category === 'table' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary,#4b5563)' }}>
                    在对话中点击输入框左下角「资料」按钮勾选此表格，即可直接做统计、筛选或同比/环比精确计算。
                  </div>
                  {tablePreview && tablePreview.sheets.length > 0 ? (
                    <>
                      {tablePreview.sheets.length > 1 ? (
                        <div className="wd-assets-sheet-tabs" role="tablist" aria-label="工作表">
                          {tablePreview.sheets.map((s, idx) => (
                            <button
                              key={s.name}
                              type="button"
                              role="tab"
                              className="wd-assets-sheet-tab"
                              data-active={idx === activeSheetIdx ? 'true' : 'false'}
                              onClick={() => setActiveSheetIdx(idx)}
                            >
                              {s.name}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {currentSheet ? (
                        <>
                          <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <span>工作表：{currentSheet.name}</span>
                            <span>{currentSheet.rowCount.toLocaleString()} 行 × {currentSheet.colCount} 列</span>
                            {currentSheet.mergedRangeCount > 0 ? <span>合并区 {currentSheet.mergedRangeCount} 处</span> : null}
                            {currentSheet.missingFormulaCacheCount > 0 ? (
                              <span className="wd-assets-badge wd-assets-badge-warn">
                                {currentSheet.missingFormulaCacheCount} 个公式缺少缓存值
                              </span>
                            ) : null}
                          </div>
                          {currentSheet.sampleRows.length > 0 ? (
                            <div className="wd-assets-table-wrap" data-table-preview="true">
                              <table className="wd-assets-table">
                                <thead>
                                  <tr>
                                    <th>#</th>
                                    {currentSheet.colLetters.map((col) => <th key={col}>{col}</th>)}
                                  </tr>
                                </thead>
                                <tbody>
                                  {currentSheet.sampleRows.map((sr) => (
                                    <tr key={sr.row}>
                                      <td>{sr.row}</td>
                                      {sr.values.map((val, cIdx) => (
                                        <td key={cIdx} title={val}>{val}</td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ) : null}
                          {currentSheet.truncatedRows || currentSheet.truncatedCols ? (
                            <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                              仅预览前 {currentSheet.sampleRows.length} 行 × {currentSheet.colLetters.length} 列，完整数据可下载原件或在对话中全量计算。
                            </div>
                          ) : null}
                        </>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}
              {previewText ? (
                <>
                  <pre className="wd-assets-pre">{previewText.slice(0, PREVIEW_CHAR_LIMIT)}</pre>
                  {previewTotalChars > PREVIEW_CHAR_LIMIT ? (
                    <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                      当前展示前 {PREVIEW_CHAR_LIMIT.toLocaleString()} 字（共 {previewTotalChars.toLocaleString()} 字），完整内容请下载原件查看。
                    </div>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </aside>
      </div>

      {deleteTarget ? (
        <div
          className="wd-assets-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认删除"
          onClick={() => { if (!busy) setDeleteTarget(null); }}
        >
          <div className="wd-assets-modal" onClick={(e) => e.stopPropagation()}>
            <h4>{deleteTarget.kind === 'folder' ? '确认删除文件夹' : '确认删除文件'}</h4>
            <p>
              即将从「{deleteTarget.space === 'team' ? '团队共享' : '我的资料'}」永久删除
              <strong>「{deleteTarget.name}」</strong>，删除后无法恢复。
            </p>
            {deleteTarget.kind === 'folder' ? (
              <div className="wd-assets-modal-warn">
                将同时删除该文件夹内的全部子目录、文件及知识索引。
                {deleteTarget.space === 'team' ? '此操作将对组织内所有成员同步生效。' : ''}
              </div>
            ) : deleteTarget.space === 'team' ? (
              <div className="wd-assets-modal-warn">
                该文件位于团队共享空间，删除后其他成员将无法继续访问或检索。
              </div>
            ) : null}
            <div className="wd-assets-modal-foot">
              <button type="button" className="wd-assets-btn" disabled={busy} onClick={() => setDeleteTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="wd-assets-btn wd-assets-btn-danger-solid"
                data-confirm-delete="true"
                disabled={busy}
                onClick={() => void confirmDelete()}
              >
                {busy ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmClearCfg ? (
        <div
          className="wd-assets-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认停用向量与重排配置"
          onClick={() => { if (!busy) setConfirmClearCfg(false); }}
        >
          <div className="wd-assets-modal" onClick={(e) => e.stopPropagation()}>
            <h4>确认清空检索高级配置？</h4>
            <p>
              当前向量与重排服务地址均为空。继续保存将清空组织共享配置，检索将回退至纯关键词模式。
            </p>
            <div className="wd-assets-modal-foot">
              <button type="button" className="wd-assets-btn" disabled={busy} onClick={() => setConfirmClearCfg(false)}>
                取消
              </button>
              <button
                type="button"
                className="wd-assets-btn wd-assets-btn-danger-solid"
                disabled={busy}
                onClick={() => void persistRetrievalConfig()}
              >
                确认清空
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
