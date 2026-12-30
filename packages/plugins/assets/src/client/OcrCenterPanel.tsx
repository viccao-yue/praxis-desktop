/**
 * Member-private OCR Recognition Center panel (`workdsh-ocr-center`, parked under sidebar 「更多」).
 *
 * Implements B7-003:
 *  - Member-isolated OCR history list with filters, search, and live queue polling
 *  - Direct drag-and-drop / file picker standalone OCR upload (PDF / PNG / JPG / WebP)
 *  - Side-by-side detail viewer: original image/PDF on left, Markdown (rendered / raw) on right
 *  - One-click copy, `.md` download, pure offline `.docx` download, parameter re-run, and
 *    zero-reOCR promotion into 「资料与知识库」 (`team` / `my`)
 */
import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ocrFileUrl,
  type AssetSpace,
  type AssetsClient,
  type OcrActiveJobDto,
  type OcrHistoryEntryDto,
  type OcrRuntimeOptionsDto,
  type OcrStatusDto,
} from './management.js';

const css = `
.wd-ocr{display:flex;flex-direction:column;height:100%;width:100%;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827);font:13px/20px "PingFang SC","Microsoft YaHei",sans-serif;overflow:hidden}
.wd-ocr-top{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);flex-wrap:wrap}
.wd-ocr-title{font-size:15px;font-weight:600;margin:0;white-space:nowrap}
.wd-ocr-pill{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);color:var(--dsw-alias-label-secondary,#4b5563);white-space:nowrap}
.wd-ocr-pill[data-tone="ok"]{border-color:color-mix(in srgb,#10b981 45%,transparent);background:color-mix(in srgb,#10b981 12%,transparent);color:color-mix(in srgb,#10b981 85%,var(--dsw-alias-label-primary,#047857))}
.wd-ocr-pill[data-tone="warn"]{border-color:color-mix(in srgb,#f59e0b 45%,transparent);background:color-mix(in srgb,#f59e0b 14%,transparent);color:color-mix(in srgb,#f59e0b 88%,var(--dsw-alias-label-primary,#b45309))}
.wd-ocr-pill[data-tone="err"]{border-color:color-mix(in srgb,#ef4444 45%,transparent);background:color-mix(in srgb,#ef4444 12%,transparent);color:color-mix(in srgb,#ef4444 85%,var(--dsw-alias-label-primary,#b91c1c))}
.wd-ocr-pill[data-tone="busy"]{border-color:color-mix(in srgb,#3b82f6 45%,transparent);background:color-mix(in srgb,#3b82f6 12%,transparent);color:color-mix(in srgb,#3b82f6 88%,var(--dsw-alias-label-primary,#1d4ed8))}
.wd-ocr-input,.wd-ocr-select{padding:5px 9px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 5%,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111827);font:inherit;font-size:12px}
.wd-ocr-btn{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827);padding:5px 11px;border-radius:8px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.wd-ocr-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.wd-ocr-btn:disabled{opacity:.5;cursor:not-allowed}
.wd-ocr-btn-primary{background:var(--dsw-alias-label-primary,#111827);color:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-label-primary,#111827)}
.wd-ocr-btn-primary:hover:not(:disabled){background:var(--dsw-alias-label-primary,#111827);opacity:.88}
.wd-ocr-btn-danger{border-color:color-mix(in srgb,#dc2626 42%,var(--dsw-alias-border-l2,#d1d5db));color:color-mix(in srgb,#ef4444 82%,var(--dsw-alias-label-primary,#b91c1c))}
.wd-ocr-notice{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 16px;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:color-mix(in srgb,#3b82f6 8%,var(--dsw-alias-bg-layer-1,#fff))}
.wd-ocr-notice[data-tone="error"]{background:color-mix(in srgb,#dc2626 12%,var(--dsw-alias-bg-layer-1,#fff));color:color-mix(in srgb,#ef4444 85%,var(--dsw-alias-label-primary,#991b1b))}
.wd-ocr-drop{margin:10px 16px 0;padding:12px 16px;border:1.5px dashed var(--dsw-alias-border-l2,#cbd5e1);border-radius:10px;display:flex;align-items:center;justify-content:space-between;gap:12px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 2.5%,var(--dsw-alias-bg-layer-1,#fff));transition:border-color .15s,background .15s}
.wd-ocr-drop[data-drag="true"]{border-color:#3b82f6;background:color-mix(in srgb,#3b82f6 10%,var(--dsw-alias-bg-layer-1,#fff))}
.wd-ocr-body{flex:1 1 auto;display:grid;grid-template-columns:minmax(270px,34%) minmax(0,1fr);min-height:0;overflow:hidden;margin-top:8px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-ocr-list{overflow:auto;padding:8px 10px;border-right:1px solid var(--dsw-alias-border-l2,#e5e7eb);display:flex;flex-direction:column;gap:4px}
.wd-ocr-row{display:flex;flex-direction:column;gap:4px;padding:9px 10px;border-radius:8px;border:1px solid transparent;cursor:pointer}
.wd-ocr-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.08))}
.wd-ocr-row[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));border-color:var(--dsw-alias-border-l2,#cbd5e1)}
.wd-ocr-row-head{display:flex;align-items:center;gap:6px;min-width:0}
.wd-ocr-row-name{flex:1 1 auto;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-ocr-row-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-ocr-detail{display:flex;flex-direction:column;min-height:0;overflow:hidden}
.wd-ocr-detail-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-ocr-options{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,#f1f5f9);font-size:12px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 3%,var(--dsw-alias-bg-layer-1,#fff))}
.wd-ocr-split{flex:1 1 auto;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);min-height:0;overflow:hidden}
.wd-ocr-pane{display:flex;flex-direction:column;min-height:0;overflow:hidden}
.wd-ocr-pane:first-child{border-right:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-ocr-pane-head{display:flex;align-items:center;justify-content:space-between;padding:6px 12px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#4b5563);border-bottom:1px solid var(--dsw-alias-border-l1,#f1f5f9)}
.wd-ocr-pane-body{flex:1 1 auto;overflow:auto;padding:12px}
.wd-ocr-img{max-width:100%;height:auto;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);display:block;margin:0 auto}
.wd-ocr-pdf{width:100%;height:100%;min-height:420px;border:0;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f8fafc)}
.wd-ocr-pre{margin:0;white-space:pre-wrap;word-break:break-word;font:12.5px/20px ui-monospace,Consolas,"PingFang SC",monospace;color:var(--dsw-alias-label-primary,#111827)}
.wd-ocr-rendered{font:13.5px/22px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary,#111827)}
.wd-ocr-rendered h1,.wd-ocr-rendered h2,.wd-ocr-rendered h3{margin:10px 0 6px;line-height:1.4}
.wd-ocr-rendered p{margin:0 0 8px}
.wd-ocr-rendered table{border-collapse:collapse;width:100%;margin:8px 0;font-size:12px}
.wd-ocr-rendered th,.wd-ocr-rendered td{border:1px solid var(--dsw-alias-border-l2,#d1d5db);padding:4px 8px;text-align:left}
.wd-ocr-rendered th{background:color-mix(in srgb,var(--dsw-alias-label-primary,#111827) 6%,transparent)}
@media(max-width:960px){.wd-ocr-body{grid-template-columns:1fr}.wd-ocr-split{grid-template-columns:1fr}}
`;

function sourceLabel(src: OcrHistoryEntryDto['source']): string {
  if (src === 'chat') return '对话上传';
  if (src === 'assets') return '资料与知识库';
  return '直接识别';
}

function triggerLabel(t: OcrHistoryEntryDto['trigger']): string {
  if (t === 'auto-scanned') return '自动·扫描件';
  if (t === 'auto-image') return '自动·图文';
  if (t === 'rerun') return '参数重跑';
  return '手动解析';
}

function statusMeta(status: OcrHistoryEntryDto['status']): { label: string; tone: 'ok' | 'warn' | 'err' | 'busy' } {
  if (status === 'ready') return { label: '已完成', tone: 'ok' };
  if (status === 'no_text') return { label: '无文字', tone: 'warn' };
  if (status === 'failed') return { label: '失败', tone: 'err' };
  if (status === 'queued') return { label: '排队中', tone: 'busy' };
  return { label: '识别中', tone: 'busy' };
}

function visualClassLabel(vc?: OcrHistoryEntryDto['visualClass']): string | null {
  if (vc === 'text_dominant') return '文档/文字图';
  if (vc === 'mixed') return '图文混合';
  if (vc === 'visual') return '纯视觉图片';
  return null;
}

/** Lightweight safe Markdown block renderer (headings, pipe tables, lists, paragraphs). */
function SimpleMarkdownView({ markdown }: { readonly markdown: string }): React.ReactElement {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const nodes: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) { i += 1; continue; }
    if (trimmed.includes('|') && i + 1 < lines.length && /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(lines[i + 1]!.trim())) {
      const parseRow = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const header = parseRow(trimmed);
      const bodyRows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        bodyRows.push(parseRow(lines[i]!));
        i += 1;
      }
      nodes.push(
        <table key={`t-${i}`}>
          <thead><tr>{header.map((c, ci) => <th key={ci}>{c}</th>)}</tr></thead>
          <tbody>
            {bodyRows.map((row, ri) => (
              <tr key={ri}>{header.map((_, ci) => <td key={ci}>{row[ci] ?? ''}</td>)}</tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    const h = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (h) {
      const level = h[1]!.length;
      if (level === 1) nodes.push(<h1 key={`h-${i}`} style={{ fontSize: 16 }}>{h[2]}</h1>);
      else if (level === 2) nodes.push(<h2 key={`h-${i}`} style={{ fontSize: 14.5 }}>{h[2]}</h2>);
      else nodes.push(<h3 key={`h-${i}`} style={{ fontSize: 13.5 }}>{h[2]}</h3>);
      i += 1;
      continue;
    }
    nodes.push(<p key={`p-${i}`}>{trimmed}</p>);
    i += 1;
  }
  if (nodes.length === 0) {
    return <div style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>（无识别文本内容）</div>;
  }
  return <div className="wd-ocr-rendered">{nodes}</div>;
}

export interface OcrCenterPanelProps {
  readonly management: AssetsClient;
}

export function OcrCenterPanel({ management }: OcrCenterPanelProps): React.ReactElement {
  const [status, setStatus] = useState<OcrStatusDto | null>(null);
  const [activeJobs, setActiveJobs] = useState<readonly OcrActiveJobDto[]>([]);
  const [items, setItems] = useState<readonly OcrHistoryEntryDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ item: OcrHistoryEntryDto; markdown: string; hasOriginal: boolean } | null>(null);

  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [showRerunOpts, setShowRerunOpts] = useState(false);
  const [optSeal, setOptSeal] = useState(true);
  const [optChart, setOptChart] = useState(true);
  const [optImgBlock, setOptImgBlock] = useState(false);
  const [promoteSpace, setPromoteSpace] = useState<AssetSpace>('team');

  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadList = useCallback(async (forceRefresh = false) => {
    try {
      const [st, hist] = await Promise.all([
        management.ocrStatus(undefined, forceRefresh),
        management.ocrHistory({
          ...(sourceFilter ? { source: sourceFilter as 'chat' | 'assets' | 'standalone' } : {}),
          ...(statusFilter ? { status: statusFilter } : {}),
          ...(query.trim() ? { query: query.trim() } : {}),
        }),
      ]);
      setStatus(st.status);
      setActiveJobs(st.activeJobs);
      setItems(hist.items);
      setSelectedId((prev) => {
        if (prev && hist.items.some((x) => x.id === prev)) return prev;
        return hist.items[0]?.id ?? null;
      });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '加载 OCR 历史失败', tone: 'error' });
    }
  }, [management, sourceFilter, statusFilter, query]);

  const loadDetail = useCallback(async (historyId: string | null) => {
    if (!historyId) {
      setDetail(null);
      return;
    }
    try {
      const d = await management.ocrHistoryDetail(historyId);
      setDetail({ item: d.item, markdown: d.markdown, hasOriginal: d.hasOriginal });
    } catch {
      setDetail(null);
    }
  }, [management]);

  useEffect(() => {
    void loadList(true);
  }, [loadList]);

  useEffect(() => {
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  // Poll quietly while there are queued/running items so status updates live.
  useEffect(() => {
    const hasPending = activeJobs.length > 0 || items.some((x) => x.status === 'queued' || x.status === 'running');
    if (!hasPending) return;
    const timer = setInterval(() => {
      void loadList(false);
      if (selectedId) void loadDetail(selectedId);
    }, 2000);
    return () => clearInterval(timer);
  }, [activeJobs.length, items, selectedId, loadList, loadDetail]);

  const handleStandaloneFiles = async (files: FileList | File[]) => {
    const list = [...files];
    if (list.length === 0) return;
    setBusy(true);
    setNotice(null);
    try {
      let lastId: string | null = null;
      for (const file of list) {
        setNotice({ text: `正在 OCR 识别「${file.name}」…`, tone: 'info' });
        const res = await management.ocrStandalone(file, {
          useSealRecognition: optSeal,
          useChartRecognition: optChart,
          useOcrForImageBlock: optImgBlock,
        });
        lastId = res.item.id;
      }
      await loadList(false);
      if (lastId) {
        setSelectedId(lastId);
        await loadDetail(lastId);
      }
      setNotice({ text: `已完成 ${list.length} 个文件的离线 OCR 识别`, tone: 'info' });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '独立 OCR 识别失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!detail?.markdown) return;
    try {
      await navigator.clipboard.writeText(detail.markdown);
      setNotice({ text: '已复制识别正文到剪贴板', tone: 'info' });
    } catch {
      setNotice({ text: '复制失败，请手动选中文本复制', tone: 'error' });
    }
  };

  const handleDownloadMd = () => {
    if (!detail) return;
    const blob = new Blob([detail.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.item.fileName.replace(/\.[^.]+$/, '')}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
  };

  const handleDownloadDocx = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await management.ocrExportDocx({ historyId: detail.item.id });
      setNotice({ text: '已导出 Word (.docx) 文档', tone: 'info' });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '导出 Word 失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleRerun = async () => {
    if (!detail) return;
    setBusy(true);
    setNotice({ text: `正在使用新参数重新识别「${detail.item.fileName}」…`, tone: 'info' });
    try {
      const opts: OcrRuntimeOptionsDto = {
        useSealRecognition: optSeal,
        useChartRecognition: optChart,
        useOcrForImageBlock: optImgBlock,
      };
      await management.ocrRerun({ historyId: detail.item.id, options: opts });
      await loadList(false);
      await loadDetail(detail.item.id);
      setShowRerunOpts(false);
      setNotice({ text: '重新识别完成', tone: 'info' });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '重新识别失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handlePromote = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await management.ocrPromote(detail.item.id, promoteSpace);
      await loadList(false);
      await loadDetail(detail.item.id);
      setNotice({
        text: `已沉淀至「${promoteSpace === 'team' ? '团队共享' : '我的资料'}」（零重复 OCR）`,
        tone: 'info',
      });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '沉淀入库失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await management.ocrDeleteHistory(detail.item.id);
      setSelectedId(null);
      setDetail(null);
      await loadList(false);
      setNotice({ text: '已删除该条识别记录（不影响已入库资料）', tone: 'info' });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '删除失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const q = status?.queue;

  return (
    <div
      className="wd-ocr"
      data-ocr-center="true"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files?.length) void handleStandaloneFiles(e.dataTransfer.files);
      }}
    >
      <style>{css}</style>
      <header className="wd-ocr-top">
        <h2 className="wd-ocr-title">OCR 识别</h2>
        {status?.configured ? (
          <span className="wd-ocr-pill" data-tone="ok" data-ocr-service-state="ready">
            离线 OCR 已启用 · 运行 {q?.running ?? 0}/{q?.maxConcurrency ?? 2} · 排队 {q?.queued ?? 0}
          </span>
        ) : (
          <span className="wd-ocr-pill" data-tone="warn" data-ocr-service-state="unconfigured">
            未配置离线 OCR 服务（请管理员在「组织管理 → 文档解析 / OCR」配置）
          </span>
        )}
        <input
          className="wd-ocr-input"
          placeholder="搜索文件名…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 170 }}
        />
        <select className="wd-ocr-select" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} aria-label="来源筛选">
          <option value="">全部来源</option>
          <option value="chat">对话上传</option>
          <option value="assets">资料与知识库</option>
          <option value="standalone">直接识别</option>
        </select>
        <select className="wd-ocr-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="状态筛选">
          <option value="">全部状态</option>
          <option value="ready">已完成</option>
          <option value="no_text">无文字</option>
          <option value="running">识别中</option>
          <option value="queued">排队中</option>
          <option value="failed">失败</option>
        </select>
        <div style={{ flex: 1 }} />
        <input
          ref={fileInputRef}
          type="file"
          hidden
          multiple
          accept=".pdf,.png,.jpg,.jpeg,.webp"
          onChange={(e) => {
            if (e.target.files?.length) void handleStandaloneFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="wd-ocr-btn wd-ocr-btn-primary"
          disabled={busy || !status?.configured}
          onClick={() => fileInputRef.current?.click()}
        >
          {busy ? '识别中…' : '上传识别'}
        </button>
        <button type="button" className="wd-ocr-btn" disabled={busy} onClick={() => void loadList(true)}>
          刷新
        </button>
      </header>

      {notice ? (
        <div className="wd-ocr-notice" data-tone={notice.tone} role="status">
          <span>{notice.text}</span>
          <button type="button" className="wd-ocr-btn" style={{ padding: '1px 7px' }} onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      ) : null}

      <div className="wd-ocr-drop" data-drag={dragging ? 'true' : 'false'}>
        <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary,#4b5563)' }}>
          将扫描 PDF 或图片（PNG / JPG / WebP）拖拽到此处直接离线 OCR 识别并导出 Markdown / Word；本页仅展示你个人的识别历史。
        </span>
        {activeJobs.length > 0 ? (
          <span className="wd-ocr-pill" data-tone="busy">
            进行中：{activeJobs[0]!.message}
          </span>
        ) : null}
      </div>

      <div className="wd-ocr-body">
        <aside className="wd-ocr-list" aria-label="OCR 识别历史">
          {items.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontSize: 12 }}>
              暂无 OCR 识别记录。在对话粘贴截图、上传扫描 PDF，或直接拖入上方区域即可开始。
            </div>
          ) : (
            items.map((item) => {
              const st = statusMeta(item.status);
              return (
                <div
                  key={item.id}
                  className="wd-ocr-row"
                  data-ocr-item={item.id}
                  data-active={selectedId === item.id ? 'true' : 'false'}
                  onClick={() => setSelectedId(item.id)}
                >
                  <div className="wd-ocr-row-head">
                    <span aria-hidden="true">{item.kind === 'pdf' ? '📄' : '🖼️'}</span>
                    <span className="wd-ocr-row-name" title={item.fileName}>{item.fileName}</span>
                    <span className="wd-ocr-pill" data-tone={st.tone}>{st.label}</span>
                  </div>
                  <div className="wd-ocr-row-meta">
                    <span>{sourceLabel(item.source)}</span>
                    <span>·</span>
                    <span>{triggerLabel(item.trigger)}</span>
                    {item.extractedChars > 0 ? <><span>·</span><span>{item.extractedChars.toLocaleString()} 字</span></> : null}
                    {typeof item.durationMs === 'number' ? <><span>·</span><span>{(item.durationMs / 1000).toFixed(1)}s</span></> : null}
                    <span>·</span>
                    <span>{new Date(item.updatedAt).toLocaleString('zh-CN')}</span>
                  </div>
                </div>
              );
            })
          )}
        </aside>

        <section className="wd-ocr-detail">
          {!detail ? (
            <div style={{ padding: 36, textAlign: 'center', color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontSize: 13 }}>
              选择左侧一条识别记录，即可左右对照查看原件与结构化 Markdown，支持复制、导出 Word 与一键沉淀入库。
            </div>
          ) : (
            <>
              <div className="wd-ocr-detail-bar">
                <strong style={{ fontSize: 14, marginRight: 4 }}>{detail.item.fileName}</strong>
                <span className="wd-ocr-pill" data-tone={statusMeta(detail.item.status).tone}>
                  {statusMeta(detail.item.status).label}
                </span>
                {visualClassLabel(detail.item.visualClass) ? (
                  <span className="wd-ocr-pill">{visualClassLabel(detail.item.visualClass)}</span>
                ) : null}
                {typeof detail.item.pageCount === 'number' ? (
                  <span className="wd-ocr-pill">{detail.item.pageCount} 页</span>
                ) : null}
                <div style={{ flex: 1 }} />
                <button type="button" className="wd-ocr-btn" disabled={!detail.markdown} onClick={() => void handleCopy()}>
                  复制正文
                </button>
                <button type="button" className="wd-ocr-btn" disabled={!detail.markdown} onClick={handleDownloadMd}>
                  导出 .md
                </button>
                <button type="button" className="wd-ocr-btn" disabled={busy || !detail.markdown} onClick={() => void handleDownloadDocx()}>
                  导出 Word (.docx)
                </button>
                <button type="button" className="wd-ocr-btn" disabled={busy || !status?.configured} onClick={() => setShowRerunOpts((v) => !v)}>
                  重新识别
                </button>
                {detail.hasOriginal ? (
                  <>
                    <select
                      className="wd-ocr-select"
                      value={promoteSpace}
                      onChange={(e) => setPromoteSpace(e.target.value as AssetSpace)}
                      aria-label="沉淀目标空间"
                    >
                      <option value="team">团队共享</option>
                      <option value="my">我的资料</option>
                    </select>
                    <button type="button" className="wd-ocr-btn wd-ocr-btn-primary" disabled={busy} onClick={() => void handlePromote()}>
                      沉淀到资料库
                    </button>
                  </>
                ) : null}
                <button type="button" className="wd-ocr-btn wd-ocr-btn-danger" disabled={busy} onClick={() => void handleDelete()}>
                  删除记录
                </button>
              </div>

              {showRerunOpts ? (
                <div className="wd-ocr-options">
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <input type="checkbox" checked={optSeal} onChange={(e) => setOptSeal(e.target.checked)} />
                    印章识别
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <input type="checkbox" checked={optChart} onChange={(e) => setOptChart(e.target.checked)} />
                    图表识别
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <input type="checkbox" checked={optImgBlock} onChange={(e) => setOptImgBlock(e.target.checked)} />
                    内嵌图片文字识别
                  </label>
                  <button type="button" className="wd-ocr-btn wd-ocr-btn-primary" disabled={busy} onClick={() => void handleRerun()}>
                    开始重新识别
                  </button>
                  <button type="button" className="wd-ocr-btn" onClick={() => setShowRerunOpts(false)}>
                    取消
                  </button>
                </div>
              ) : null}

              {detail.item.errorMessage ? (
                <div className="wd-ocr-notice" data-tone="error">
                  <span>失败原因：{detail.item.errorMessage}</span>
                </div>
              ) : null}

              <div className="wd-ocr-split">
                <div className="wd-ocr-pane">
                  <div className="wd-ocr-pane-head">
                    <span>原件预览</span>
                    {detail.hasOriginal ? (
                      <a
                        href={ocrFileUrl(detail.item.id, true)}
                        style={{ color: 'inherit', textDecoration: 'underline' }}
                      >
                        下载原件
                      </a>
                    ) : null}
                  </div>
                  <div className="wd-ocr-pane-body">
                    {!detail.hasOriginal ? (
                      <div style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontSize: 12 }}>
                        原件文件暂不可访问（仍可查看和导出下方已识别正文）。
                      </div>
                    ) : detail.item.kind === 'image' ? (
                      <img className="wd-ocr-img" src={ocrFileUrl(detail.item.id)} alt={detail.item.fileName} />
                    ) : (
                      <iframe
                        className="wd-ocr-pdf"
                        title={detail.item.fileName}
                        src={ocrFileUrl(detail.item.id)}
                      />
                    )}
                  </div>
                </div>

                <div className="wd-ocr-pane">
                  <div className="wd-ocr-pane-head">
                    <span>识别结果（{detail.item.extractedChars.toLocaleString()} 字）</span>
                    <div style={{ display: 'inline-flex', gap: 4 }}>
                      <button
                        type="button"
                        className="wd-ocr-btn"
                        style={{ padding: '1px 7px', fontWeight: viewMode === 'rendered' ? 600 : 400 }}
                        onClick={() => setViewMode('rendered')}
                      >
                        阅读视图
                      </button>
                      <button
                        type="button"
                        className="wd-ocr-btn"
                        style={{ padding: '1px 7px', fontWeight: viewMode === 'raw' ? 600 : 400 }}
                        onClick={() => setViewMode('raw')}
                      >
                        Markdown 源码
                      </button>
                    </div>
                  </div>
                  <div className="wd-ocr-pane-body">
                    {viewMode === 'raw' ? (
                      <pre className="wd-ocr-pre">{detail.markdown || '（无识别文本内容）'}</pre>
                    ) : (
                      <SimpleMarkdownView markdown={detail.markdown} />
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
