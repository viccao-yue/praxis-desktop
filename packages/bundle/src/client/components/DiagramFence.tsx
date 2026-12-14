import * as React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Context } from '@deepseek-ai/cordis';
import { renderMermaidSVG } from 'beautiful-mermaid';
import { exportMermaidDrawioXml } from '../../diagram/drawio.js';
import type { DiagramRecord } from '../../diagram/runtime.js';

export interface FenceLayerProps {
  readonly lang?: string;
  readonly code: string;
  readonly streaming?: boolean;
  readonly children?: React.ReactNode;
}

const diagramCache = new Map<string, DiagramRecord>();

function detectDarkMode(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  const attrTheme = (root.getAttribute('data-theme') ?? document.body?.getAttribute('data-theme') ?? '').toLowerCase();
  if (attrTheme.includes('dark')) return true;
  if (attrTheme.includes('light')) return false;
  if (root.classList.contains('dark')) return true;
  const bg = getComputedStyle(document.body).backgroundColor;
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
  if (match) {
    const lum = (Number(match[1]) * 299 + Number(match[2]) * 587 + Number(match[3]) * 114) / 1000;
    return lum < 128;
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

function parseSvgSize(svgMarkup: string): { width: number; height: number } {
  const vb = /viewBox="0\s+0\s+([\d.]+)\s+([\d.]+)"/i.exec(svgMarkup);
  if (vb) {
    const w = Number(vb[1]);
    const h = Number(vb[2]);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  const wMatch = /\bwidth="([\d.]+)"/i.exec(svgMarkup);
  const hMatch = /\bheight="([\d.]+)"/i.exec(svgMarkup);
  const width = wMatch ? Number(wMatch[1]) : 600;
  const height = hMatch ? Number(hMatch[1]) : 400;
  return { width: width > 0 ? width : 600, height: height > 0 ? height : 400 };
}

const KIND_LABELS: Readonly<Record<string, string>> = {
  flowchart: '流程图',
  graph: '流程图',
  sequenceDiagram: '时序图',
  stateDiagram: '状态图',
  'stateDiagram-v2': '状态图',
  classDiagram: '类图',
  erDiagram: 'ER 图',
  'xychart-beta': '统计图表',
};

const mermaidCardCss = `
.wd-kb-mmd{margin:12px 0;border:1px solid rgba(220,38,38,0.34);border-radius:14px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 3px 12px rgba(185,28,28,0.10)}
.wd-kb-mmd-head{display:flex;align-items:center;gap:8px;padding:9px 14px;border-bottom:1px solid rgba(220,38,38,0.24);background:rgba(220,38,38,0.10);font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.wd-kb-mmd-badge{font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;background:rgba(220,38,38,0.20);color:#ef4444}
.wd-kb-mmd-head small{margin-left:auto;font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary)}
.wd-kb-mmd-viewport{position:relative;width:100%;height:420px;overflow:hidden;cursor:grab;user-select:none;touch-action:none;background:radial-gradient(circle at 1px 1px, rgba(220,38,38,0.15) 1px, transparent 0) 0 0 / 18px 18px}
.wd-kb-mmd-viewport[data-dragging="true"]{cursor:grabbing}
.wd-kb-mmd-viewport[data-fullscreen="true"]{height:100%;flex:1 1 auto;min-height:0}
.wd-kb-mmd-stage{position:absolute;top:0;left:0;transform-origin:0 0;will-change:transform}
.wd-kb-mmd-stage svg{display:block;border-radius:10px}
.wd-kb-mmd-stage svg path,.wd-kb-mmd-stage svg line,.wd-kb-mmd-stage svg polyline,.wd-kb-mmd-stage svg rect,.wd-kb-mmd-stage svg polygon,.wd-kb-mmd-stage svg circle,.wd-kb-mmd-stage svg ellipse{stroke-width:2.2px !important;stroke-linecap:round;stroke-linejoin:round}
.wd-kb-mmd-stage svg rect{rx:10px;ry:10px}
.wd-kb-mmd-stage svg text{font-weight:500}
.wd-kb-mmd-hint{position:absolute;right:10px;bottom:8px;padding:2px 9px;border-radius:999px;background:rgba(127,29,29,0.75);color:#fef2f2;font-size:11px;pointer-events:none}
.wd-kb-mmd-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px 14px;border-top:1px solid rgba(220,38,38,0.24);background:rgba(220,38,38,0.06)}
.wd-kb-mmd-btn{border:1px solid transparent;font:inherit;font-size:12px;font-weight:600;padding:4px 11px;border-radius:8px;cursor:pointer;transition:filter 0.15s,transform 0.1s}
.wd-kb-mmd-btn:hover{filter:brightness(1.12)}
.wd-kb-mmd-btn:active{transform:translateY(1px)}
.wd-kb-mmd-btn-view{background:rgba(249,115,22,0.16);border-color:rgba(251,146,60,0.48);color:#fb923c}
.wd-kb-mmd-btn-copy{background:rgba(168,85,247,0.16);border-color:rgba(192,132,252,0.48);color:#c084fc}
.wd-kb-mmd-btn-png{background:rgba(220,38,38,0.20);border-color:rgba(248,113,113,0.55);color:#f87171}
.wd-kb-mmd-btn-svg{background:rgba(16,185,129,0.18);border-color:rgba(52,211,153,0.50);color:#34d399}
.wd-kb-mmd-btn-drawio{background:rgba(245,158,11,0.20);border-color:rgba(251,191,36,0.55);color:#fbbf24}
.wd-kb-mmd-btn-close{background:rgba(239,68,68,0.22);border-color:rgba(248,113,113,0.65);color:#fca5a5}
.wd-kb-mmd-zoom{margin-left:auto;font-size:11px;font-weight:600;color:var(--dsw-alias-label-tertiary)}
.wd-kb-mmd-loading{padding:16px 14px;color:var(--dsw-alias-label-tertiary)}
.wd-kb-mmd-modal{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(10,6,6,0.78);backdrop-filter:blur(4px);font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif}
.wd-kb-mmd-modal-panel{width:100%;height:100%;display:flex;flex-direction:column;border:1px solid rgba(220,38,38,0.45);border-radius:16px;background:var(--dsw-alias-bg-layer-1, #1b1112);overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.55)}
`;

function triggerDownload(href: string, filename: string): void {
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

function downloadText(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  triggerDownload(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportPng(svgMarkup: string, width: number, height: number, name: string, darkBg: string): Promise<void> {
  const image = new Image();
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('图表导出失败'));
    image.src = url;
  });
  const canvas = document.createElement('canvas');
  const scale = 2;
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext('2d');
  if (context === null) return;
  context.fillStyle = darkBg;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  context.drawImage(image, 0, 0, width, height);
  triggerDownload(canvas.toDataURL('image/png'), `${name}.png`);
}

function InteractiveViewport({
  svgMarkup,
  width,
  height,
  fullscreen,
  fitTrigger,
  onScaleChange,
}: {
  svgMarkup: string;
  width: number;
  height: number;
  fullscreen?: boolean;
  fitTrigger: number;
  onScaleChange: (scale: number) => void;
}): React.ReactElement {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [transform, setTransform] = useState<{ scale: number; tx: number; ty: number }>({ scale: 1, tx: 16, ty: 16 });
  const dragOrigin = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);

  const fitToViewport = (): void => {
    const vp = viewportRef.current;
    if (vp === null) return;
    const rect = vp.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pad = fullscreen ? 48 : 24;
    const maxInitial = fullscreen ? 2.0 : 1.25;
    const fitScale = Math.max(0.25, Math.min(maxInitial, (rect.width - pad) / width, (rect.height - pad) / height));
    const tx = Math.round((rect.width - width * fitScale) / 2);
    const ty = Math.round((rect.height - height * fitScale) / 2);
    const next = { scale: Number(fitScale.toFixed(3)), tx, ty };
    setTransform(next);
    onScaleChange(next.scale);
  };

  useEffect(() => {
    fitToViewport();
  }, [width, height, fitTrigger]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (vp === null) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      const rect = vp.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.12 : 0.89;
      setTransform((prev) => {
        const nextScale = Math.max(0.2, Math.min(4.0, Number((prev.scale * factor).toFixed(3))));
        const ratio = nextScale / prev.scale;
        onScaleChange(nextScale);
        return {
          scale: nextScale,
          tx: cursorX - (cursorX - prev.tx) * ratio,
          ty: cursorY - (cursorY - prev.ty) * ratio,
        };
      });
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      vp.removeEventListener('wheel', onWheel);
    };
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    dragOrigin.current = { x: event.clientX, y: event.clientY, tx: transform.tx, ty: transform.ty };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const origin = dragOrigin.current;
    if (origin === null) return;
    setTransform((prev) => ({
      ...prev,
      tx: origin.tx + (event.clientX - origin.x),
      ty: origin.ty + (event.clientY - origin.y),
    }));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragOrigin.current === null) return;
    dragOrigin.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      ref={viewportRef}
      className="wd-kb-mmd-viewport"
      data-dragging={dragging ? 'true' : 'false'}
      data-fullscreen={fullscreen ? 'true' : 'false'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div
        className="wd-kb-mmd-stage"
        style={{ transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})` }}
        dangerouslySetInnerHTML={{ __html: svgMarkup }}
      />
      <span className="wd-kb-mmd-hint">滚轮缩放 · 按住拖动画布</span>
    </div>
  );
}

function DiagramCard({
  svgMarkup,
  source,
  title,
  kind,
  diagramId,
  themeBg,
}: {
  svgMarkup: string;
  source: string;
  title: string;
  kind?: string;
  diagramId?: string;
  themeBg: string;
}): React.ReactElement {
  const { width, height } = useMemo(() => parseSvgSize(svgMarkup), [svgMarkup]);
  const [modalOpen, setModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inlineScale, setInlineScale] = useState(1);
  const [modalScale, setModalScale] = useState(1);
  const [inlineFitTick, setInlineFitTick] = useState(0);
  const [modalFitTick, setModalFitTick] = useState(0);
  const safeName = title.replace(/[\\/:*?"<>|]/g, '_') || '图表';
  const kindLabel = (kind && KIND_LABELS[kind]) || '图表';

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen]);

  const renderToolbar = (fullscreen: boolean): React.ReactElement => (
    <div className="wd-kb-mmd-toolbar">
      {fullscreen ? (
        <button
          type="button"
          className="wd-kb-mmd-btn wd-kb-mmd-btn-close"
          onClick={() => setModalOpen(false)}
        >
          关闭全屏 (ESC)
        </button>
      ) : (
        <button
          type="button"
          className="wd-kb-mmd-btn wd-kb-mmd-btn-view"
          onClick={() => setModalOpen(true)}
        >
          全屏查看
        </button>
      )}
      <button
        type="button"
        className="wd-kb-mmd-btn wd-kb-mmd-btn-view"
        onClick={() => (fullscreen ? setModalFitTick((n) => n + 1) : setInlineFitTick((n) => n + 1))}
      >
        适应居中
      </button>
      <button
        type="button"
        className="wd-kb-mmd-btn wd-kb-mmd-btn-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(source).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }).catch(() => undefined);
        }}
      >
        {copied ? '已复制' : '复制代码'}
      </button>
      <button
        type="button"
        className="wd-kb-mmd-btn wd-kb-mmd-btn-png"
        onClick={() => {
          void exportPng(svgMarkup, width, height, safeName, themeBg).catch(() => undefined);
        }}
      >
        导出图片
      </button>
      <button
        type="button"
        className="wd-kb-mmd-btn wd-kb-mmd-btn-svg"
        onClick={() => {
          downloadText(svgMarkup, `${safeName}.svg`, 'image/svg+xml;charset=utf-8');
        }}
      >
        导出矢量图
      </button>
      <button
        type="button"
        className="wd-kb-mmd-btn wd-kb-mmd-btn-drawio"
        onClick={() => {
          downloadText(exportMermaidDrawioXml(source, title), `${safeName}.drawio`, 'application/xml;charset=utf-8');
        }}
      >
        导出DrawIO版图
      </button>
      <span className="wd-kb-mmd-zoom">{Math.round((fullscreen ? modalScale : inlineScale) * 100)}%</span>
    </div>
  );

  return (
    <>
      <section
        className="wd-kb-mmd"
        data-source="kb-mermaid-card"
        {...(diagramId ? { 'data-diagram-id': diagramId } : {})}
      >
        <style>{mermaidCardCss}</style>
        <div className="wd-kb-mmd-head">
          <span>{title}</span>
          <span className="wd-kb-mmd-badge">{kindLabel}</span>
          <small>{Math.round(width)} × {Math.round(height)}</small>
        </div>
        <InteractiveViewport
          svgMarkup={svgMarkup}
          width={width}
          height={height}
          fitTrigger={inlineFitTick}
          onScaleChange={setInlineScale}
        />
        {renderToolbar(false)}
      </section>
      {modalOpen && typeof document !== 'undefined'
        ? createPortal(
          <div
            className="wd-kb-mmd-modal"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(event) => {
              if (event.target === event.currentTarget) setModalOpen(false);
            }}
          >
            <style>{mermaidCardCss}</style>
            <div className="wd-kb-mmd-modal-panel">
              <div className="wd-kb-mmd-head">
                <span>{title}</span>
                <span className="wd-kb-mmd-badge">{kindLabel}</span>
                <small>{Math.round(width)} × {Math.round(height)}</small>
              </div>
              <InteractiveViewport
                svgMarkup={svgMarkup}
                width={width}
                height={height}
                fullscreen
                fitTrigger={modalFitTick}
                onScaleChange={setModalScale}
              />
              {renderToolbar(true)}
            </div>
          </div>,
          document.body,
        )
        : null}
    </>
  );
}

const GOV_WARM_RED_DARK = {
  bg: '#1B1112',
  fg: '#FFF7F5',
  surface: '#3B181B',
  border: '#F87171',
  line: '#FB7185',
  accent: '#FBBF24',
  muted: '#FDBA74',
} as const;

const GOV_WARM_RED_LIGHT = {
  bg: '#FFFBF7',
  fg: '#1F120E',
  surface: '#FFEBE6',
  border: '#C81E1E',
  line: '#B91C1C',
  accent: '#DC2626',
  muted: '#7C2D12',
} as const;

function renderWithTheme(source: string): { svg: string; bg: string } | null {
  try {
    const dark = detectDarkMode();
    const theme = dark ? GOV_WARM_RED_DARK : GOV_WARM_RED_LIGHT;
    const rawSvg = renderMermaidSVG(source, {
      ...theme,
      padding: 30,
      font: '"PingFang SC", "Microsoft YaHei", sans-serif',
    });
    if (!rawSvg.includes('<svg')) return null;
    const styleBlock = '<style>path,line,polyline,rect,polygon,circle,ellipse{stroke-width:2.2px;stroke-linecap:round;stroke-linejoin:round}rect{rx:10px;ry:10px}text{font-weight:500}</style>';
    const svg = rawSvg.replace(/(<svg[^>]*>)/, `$1${styleBlock}`);
    return { svg, bg: theme.bg };
  } catch {
    return null;
  }
}

export function MermaidRefFenceLayer({ code, streaming, children }: FenceLayerProps): React.ReactNode {
  const id = code.trim();
  const [record, setRecord] = useState<DiagramRecord | undefined>(() => (id ? diagramCache.get(id) : undefined));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!id || streaming) return;

    let cancelled = false;
    void fetch('/api/workdsh-diagram', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'diagram.get', payload: { id } }),
    })
      .then((res) => res.json() as Promise<{ ok?: boolean; value?: DiagramRecord }>)
      .then((data) => {
        if (cancelled) return;
        if (data?.ok && data.value) {
          diagramCache.set(id, data.value);
          setRecord(data.value);
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [id, streaming]);

  const rendered = useMemo(() => (record ? renderWithTheme(record.source) : null), [record?.source]);

  if (record !== undefined && rendered !== null) {
    return (
      <DiagramCard
        svgMarkup={rendered.svg}
        source={record.source}
        title={record.title}
        kind={record.kind}
        diagramId={record.id}
        themeBg={rendered.bg}
      />
    );
  }
  if (streaming || (!failed && id !== '')) {
    return (
      <section className="wd-kb-mmd" data-source="kb-mermaid-card" data-state="loading">
        <style>{mermaidCardCss}</style>
        <div className="wd-kb-mmd-head"><span>图表</span></div>
        <div className="wd-kb-mmd-loading">正在渲染图表…</div>
      </section>
    );
  }
  return <>{children}</>;
}

function detectInlineDiagramKind(source: string): string | undefined {
  const firstCodeLine = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '' && !line.startsWith('%%'));
  if (!firstCodeLine) return undefined;
  const match = /^(flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram|xychart-beta)\b/i.exec(firstCodeLine);
  if (!match) return undefined;
  const raw = match[1]!;
  return Object.keys(KIND_LABELS).find((key) => key.toLowerCase() === raw.toLowerCase()) ?? raw;
}

export function MermaidFenceLayer({ code, streaming, children }: FenceLayerProps): React.ReactNode {
  const trimmed = code.trim();
  const rendered = useMemo(() => (streaming ? null : renderWithTheme(trimmed)), [streaming, trimmed]);
  const kind = useMemo(() => (streaming ? undefined : detectInlineDiagramKind(trimmed)), [streaming, trimmed]);
  if (streaming || rendered === null) return <>{children}</>;
  const label = (kind && KIND_LABELS[kind]) || '图表';
  return <DiagramCard svgMarkup={rendered.svg} source={trimmed} title={label} kind={kind} themeBg={rendered.bg} />;
}

export function installDiagramFence(ctx: Context): void {
  const slots = ctx.slots as unknown as {
    inject(name: string, factory: () => () => void): () => void;
    register(options: Record<string, unknown>, component: unknown): () => void;
  };
  slots.inject('conversation.chat.markdown.fence', () => slots.register({
    name: 'conversation.chat.markdown.fence',
    key: 'mermaid-ref',
    id: 'workdsh-bundle/fence/mermaid-ref',
  }, MermaidRefFenceLayer));
  slots.inject('conversation.chat.markdown.fence', () => slots.register({
    name: 'conversation.chat.markdown.fence',
    key: 'mermaid',
    id: 'workdsh-bundle/fence/mermaid',
  }, MermaidFenceLayer));
}
