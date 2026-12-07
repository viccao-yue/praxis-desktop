import * as React from 'react';
import { useMemo, useState } from 'react';
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { extractMermaidBlocks, layoutFlowchart, parseFlowchart, type MermaidFlowchart, type Placed } from './mermaid.js';

/**
 * 回答末尾的流程图卡片（M2 优化四）。
 *
 * 落点与「信息来源」框同机制：官方 list Slot `conversation.chat.turnTail`，
 * 一轮回答结束后、操作按钮行之前。**不改官方页面源码**，也不依赖官方渲染器
 * （官方聊天气泡不渲染 ```mermaid）。
 *
 * 三条设计约束：
 * 1. **故障开放**：解析不出图（不支持的语法、被截断的输出）时卡片整段不渲染，
 *    正文里的原始代码块照常可读——绝不出现红字报错框。
 * 2. **自绘 SVG**：不引 mermaid 整包（bundle 里没有代码分割），只画
 *    `flowchart`/`graph` 子集（见 `mermaid.ts`）。
 * 3. **可带走**：放大查看、复制源码、导出 PNG —— 用户要把图贴进公文/汇报里。
 */

/** 文字超宽时截断（节点盒固定宽，长中文标签会溢出）。 */
function fitLabel(label: string): string {
  const max = 20;
  return [...label].length <= max ? label : `${[...label].slice(0, max - 1).join('')}…`;
}

/** 边的端点：从源盒中心到目标盒中心，按方向取边界中点。 */
function edgePath(from: Placed, to: Placed, vertical: boolean): { x1: number; y1: number; x2: number; y2: number } {
  if (vertical) {
    return {
      x1: from.x + from.width / 2,
      y1: from.y + from.height,
      x2: to.x + to.width / 2,
      y2: to.y,
    };
  }
  return {
    x1: from.x + from.width,
    y1: from.y + from.height / 2,
    x2: to.x,
    y2: to.y + to.height / 2,
  };
}

/** 画一张图（纯展示组件，所有交互都在外层卡片里）。 */
function FlowchartSvg({ chart, scale }: { chart: MermaidFlowchart; scale: number }): React.ReactElement {
  const { placed, width, height } = layoutFlowchart(chart);
  const byId = new Map(placed.map((item) => [item.node.id, item]));
  const vertical = chart.direction === 'TD';
  return (
    <svg
      className="wd-kb-mmd-svg"
      viewBox={`0 0 ${width} ${height}`}
      width={Math.round(width * scale)}
      height={Math.round(height * scale)}
      role="img"
      aria-label="流程图"
    >
      <defs>
        <marker id="wd-kb-mmd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--dsw-alias-label-tertiary)" />
        </marker>
      </defs>
      {chart.edges.map((edge, index) => {
        const from = byId.get(edge.from);
        const to = byId.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const points = edgePath(from, to, vertical);
        const midX = (points.x1 + points.x2) / 2;
        const midY = (points.y1 + points.y2) / 2;
        return (
          <g key={`e${index}`}>
            <line
              x1={points.x1}
              y1={points.y1}
              x2={points.x2}
              y2={points.y2}
              stroke="var(--dsw-alias-label-tertiary)"
              strokeWidth={1.2}
              strokeDasharray={edge.kind === 'dotted' ? '4 3' : undefined}
              markerEnd="url(#wd-kb-mmd-arrow)"
            />
            {edge.label === undefined ? null : (
              <text x={midX} y={midY - 4} textAnchor="middle" className="wd-kb-mmd-edge-label">{edge.label}</text>
            )}
          </g>
        );
      })}
      {placed.map((item) => {
        const common = {
          fill: 'var(--dsw-alias-bg-layer-1)',
          stroke: 'var(--dsw-alias-border-l2)',
          strokeWidth: 1.2,
        };
        const centerX = item.x + item.width / 2;
        const centerY = item.y + item.height / 2;
        return (
          <g key={item.node.id}>
            {item.node.shape === 'diamond' ? (
              <polygon
                points={`${centerX},${item.y} ${item.x + item.width},${centerY} ${centerX},${item.y + item.height} ${item.x},${centerY}`}
                {...common}
              />
            ) : item.node.shape === 'circle' ? (
              <ellipse cx={centerX} cy={centerY} rx={item.width / 2} ry={item.height / 2} {...common} />
            ) : (
              <rect
                x={item.x}
                y={item.y}
                width={item.width}
                height={item.height}
                rx={item.node.shape === 'round' ? item.height / 2 : 6}
                {...common}
              />
            )}
            <text x={centerX} y={centerY + 4} textAnchor="middle" className="wd-kb-mmd-label">
              {fitLabel(item.node.label)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export const mermaidCardCss = `
.wd-kb-mmd{margin:10px 0 4px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif}
.wd-kb-mmd-head{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary)}
.wd-kb-mmd-head small{margin-left:auto;font-weight:400;color:var(--dsw-alias-label-tertiary)}
.wd-kb-mmd-body{padding:10px 12px;overflow:auto;max-height:460px;scrollbar-width:thin}
.wd-kb-mmd-svg{display:block}
.wd-kb-mmd-label{font-size:12px;fill:var(--dsw-alias-label-primary)}
.wd-kb-mmd-edge-label{font-size:11px;fill:var(--dsw-alias-label-tertiary)}
.wd-kb-mmd-actions{display:flex;gap:8px;padding:0 12px 10px}
.wd-kb-mmd-actions button{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;padding:2px 8px;border-radius:6px;cursor:pointer}
.wd-kb-mmd-actions button:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-tertiary)}
.wd-kb-mmd-fallback{padding:8px 12px;color:var(--dsw-alias-label-tertiary)}
`;

/** 导出 PNG：把 SVG 串行化后画进 canvas（不依赖任何第三方序列化库）。 */
async function exportPng(svg: SVGSVGElement, name: string): Promise<void> {
  const serialized = new XMLSerializer().serializeToString(svg);
  const image = new Image();
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('流程图导出失败'));
    image.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = svg.width.baseVal.value || 800;
  canvas.height = svg.height.baseVal.value || 400;
  const context = canvas.getContext('2d');
  if (context === null) return;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);
  const link = document.createElement('a');
  link.href = canvas.toDataURL('image/png');
  link.download = `${name}.png`;
  document.body.append(link);
  link.click();
  link.remove();
}

/** 一张流程图卡片：标题 + SVG + 放大/复制/导出。 */
function DiagramCard({ chart, ordinal }: { chart: MermaidFlowchart; ordinal: number }): React.ReactElement {
  const [scale, setScale] = useState(1);
  const [copied, setCopied] = useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const source = `flowchart ${chart.direction}\n`;
  return (
    <section className="wd-kb-mmd" data-source="kb-mermaid-card" data-ordinal={ordinal}>
      <div className="wd-kb-mmd-head">
        <span>流程图</span>
        <small>{chart.nodes.length} 个节点 · {chart.edges.length} 条连线</small>
      </div>
      <div className="wd-kb-mmd-body" ref={rootRef}>
        <FlowchartSvg chart={chart} scale={scale} />
      </div>
      <div className="wd-kb-mmd-actions">
        <button type="button" onClick={() => setScale((value) => (value >= 1.6 ? 1 : 1.6))}>
          {scale >= 1.6 ? '还原大小' : '放大查看'}
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(source).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }).catch(() => undefined);
          }}
        >
          {copied ? '已复制' : '复制源码'}
        </button>
        <button
          type="button"
          onClick={() => {
            const svg = rootRef.current?.querySelector('svg');
            if (svg === null || svg === undefined) return;
            void exportPng(svg, `流程图-${ordinal + 1}`).catch(() => undefined);
          }}
        >
          导出 PNG
        </button>
      </div>
    </section>
  );
}

/** 本轮回答里的流程图：每张能解析出来的图一张卡片；一张都没有就什么都不渲染。 */
export function KnowledgeMermaidTail({ turn, useChat }: PropsRuntime<'conversation.chat.turnTail'>): React.ReactElement | null {
  const charts = useChat((snapshot: ChatSnapshot) => {
    const parts: string[] = [];
    for (const key of snapshot.locations.getTurn(turn.turn)) {
      const node = snapshot.nodes.get(key);
      if (node === undefined || node.kind !== 'assistant') continue;
      const blocks = (node.data as { readonly blocks?: readonly { readonly kind?: string; readonly text?: unknown }[] }).blocks;
      if (!Array.isArray(blocks)) continue;
      for (const block of blocks) if (block?.kind === 'text' && typeof block.text === 'string') parts.push(block.text);
    }
    // 解析结果缓存进快照比较用的数组：内容不变时 useChat 不重渲染。
    return extractMermaidBlocks(parts.join('\n')).map((block) => parseFlowchart(block.source)).filter(
      (chart): chart is MermaidFlowchart => chart !== null,
    );
  }, sameCharts);
  if (charts.length === 0) return null;
  return (
    <>
      <style>{mermaidCardCss}</style>
      {charts.map((chart, index) => <DiagramCard key={index} chart={chart} ordinal={index} />)}
    </>
  );
}

/** 等值比较：节点/边数量与标签都相同就不重渲染。 */
function sameCharts(left: readonly MermaidFlowchart[], right: readonly MermaidFlowchart[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((chart, index) => {
    const other = right[index]!;
    return chart.direction === other.direction
      && chart.nodes.length === other.nodes.length
      && chart.edges.length === other.edges.length
      && chart.nodes.every((node, position) => node.id === other.nodes[position]?.id && node.label === other.nodes[position]?.label);
  });
}
