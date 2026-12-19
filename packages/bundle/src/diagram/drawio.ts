/**
 * Multi-diagram Mermaid to editable `.drawio` (`<mxfile>`) exporter.
 *
 * Renders Mermaid source in an isolated light-mode palette via `beautiful-mermaid`
 * (zero DOM dependencies) and converts the semantic SVG tree into native
 * DrawIO vertices, containers, UML/ER compartments, and routed connectors across
 * all supported diagram families (`flowchart`, `stateDiagram`, `sequenceDiagram`,
 * `classDiagram`, `erDiagram`, `xychart-beta`).
 */

import { renderMermaidSVG } from 'beautiful-mermaid';
import { exportFlowchartDrawioXml, parseFlowchart } from './mermaid.js';

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface SvgNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: SvgNode[];
  readonly text: string;
}

const DRAWIO_LIGHT_THEME = {
  bg: '#FFFFFF',
  fg: '#1F2328',
  line: '#475569',
  accent: '#2563EB',
  muted: '#64748B',
  surface: '#F8FAFC',
  border: '#94A3B8',
  padding: 30,
  font: '"PingFang SC", "Microsoft YaHei", sans-serif',
} as const;

const CSS_VAR_COLORS: Readonly<Record<string, string>> = {
  'var(--bg)': '#FFFFFF',
  'var(--fg)': '#1F2328',
  'var(--line)': '#475569',
  'var(--accent)': '#2563EB',
  'var(--muted)': '#64748B',
  'var(--surface)': '#F8FAFC',
  'var(--border)': '#94A3B8',
  'var(--_text)': '#1F2328',
  'var(--_text-sec)': '#334155',
  'var(--_text-muted)': '#64748B',
  'var(--_text-faint)': '#94A3B8',
  'var(--_line)': '#475569',
  'var(--_arrow)': '#2563EB',
  'var(--_node-fill)': '#F8FAFC',
  'var(--_node-stroke)': '#94A3B8',
  'var(--_group-fill)': '#FFFFFF',
  'var(--_group-hdr)': '#F1F5F9',
  'var(--_inner-stroke)': '#E2E8F0',
  'var(--_key-badge)': '#E2E8F0',
};

const NAMED_COLORS: Readonly<Record<string, string>> = {
  white: '#ffffff',
  black: '#1f2328',
  red: '#dc2626',
  blue: '#2563eb',
  green: '#16a34a',
  yellow: '#eab308',
  orange: '#ea580c',
  purple: '#7c3aed',
  gray: '#64748b',
  grey: '#64748b',
};

const XYCHART_PALETTE: readonly { readonly stroke: string; readonly fill: string }[] = [
  { stroke: '#2563EB', fill: '#DBEAFE' },
  { stroke: '#0F766E', fill: '#CCFBF1' },
  { stroke: '#D97706', fill: '#FEF3C7' },
  { stroke: '#7C3AED', fill: '#EDE9FE' },
  { stroke: '#DC2626', fill: '#FEE2E2' },
  { stroke: '#059669', fill: '#D1FAE5' },
];

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&');
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function normalizeColor(raw: string | undefined, fallback: string, allowNone = false): string {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (trimmed === '') return fallback;
  const lower = trimmed.toLowerCase();
  if (lower === 'none' || lower === 'transparent') return allowNone ? 'none' : fallback;
  const cssVar = CSS_VAR_COLORS[trimmed];
  if (cssVar !== undefined) return cssVar;
  if (trimmed.startsWith('var(') || trimmed.startsWith('color-mix(')) return fallback;
  const named = NAMED_COLORS[lower];
  if (named !== undefined) return named;
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) return trimmed.slice(0, 7);
  if (/^rgba?\(/i.test(trimmed)) return trimmed;
  return fallback;
}

function parseSvgAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of rawAttrs.matchAll(attrRe)) {
    const key = match[1]!;
    const val = match[2] ?? match[3] ?? '';
    attrs[key] = decodeXmlEntities(val);
  }
  return attrs;
}

function parseSvgElementTree(svg: string): SvgNode | null {
  const cleaned = svg
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '');

  const stack: { tag: string; attrs: Record<string, string>; children: SvgNode[]; text: string }[] = [];
  let root: SvgNode | null = null;
  const tokenRe = /<\/?([A-Za-z_:][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\s*(\/?)>|([^<]+)/g;

  for (const match of cleaned.matchAll(tokenRe)) {
    const rawText = match[4];
    if (rawText !== undefined) {
      const top = stack[stack.length - 1];
      if (top !== undefined) {
        top.text += decodeXmlEntities(rawText);
      }
      continue;
    }

    const full = match[0];
    const tag = match[1]!.toLowerCase();
    const rawAttrs = match[2] ?? '';
    const selfClosing = match[3] === '/';

    if (full.startsWith('</')) {
      while (stack.length > 0) {
        const closed = stack.pop()!;
        const node: SvgNode = {
          tag: closed.tag,
          attrs: closed.attrs,
          children: closed.children,
          text: closed.text.trim(),
        };
        const parent = stack[stack.length - 1];
        if (parent !== undefined) parent.children.push(node);
        else root = node;
        if (closed.tag === tag) break;
      }
      continue;
    }

    const entry = {
      tag,
      attrs: parseSvgAttributes(rawAttrs),
      children: [] as SvgNode[],
      text: '',
    };
    if (selfClosing) {
      const node: SvgNode = { tag: entry.tag, attrs: entry.attrs, children: [], text: '' };
      const parent = stack[stack.length - 1];
      if (parent !== undefined) parent.children.push(node);
      else root = node;
    } else {
      stack.push(entry);
    }
  }

  return root;
}

function classList(node: SvgNode): string[] {
  return (node.attrs.class ?? '').split(/\s+/).filter(Boolean);
}

function hasClass(node: SvgNode, cls: string): boolean {
  return classList(node).includes(cls);
}

function findAll(root: SvgNode, predicate: (node: SvgNode) => boolean): SvgNode[] {
  const out: SvgNode[] = [];
  const visit = (node: SvgNode): void => {
    if (predicate(node)) out.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return out;
}

function directChildren(node: SvgNode, tag?: string): SvgNode[] {
  return tag === undefined
    ? node.children
    : node.children.filter((child) => child.tag === tag);
}

function numAttr(node: SvgNode, key: string, fallback = 0): number {
  const raw = node.attrs[key];
  if (raw === undefined) return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function roundNum(value: number): number {
  return Math.round(value * 10) / 10;
}

function parsePoints(raw: string | undefined): Point[] {
  if (raw === undefined || raw.trim() === '') return [];
  const nums = raw.trim().match(/-?\d+(?:\.\d+)?/g);
  if (nums === null || nums.length < 2) return [];
  const pts: Point[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ x: Number.parseFloat(nums[i]!), y: Number.parseFloat(nums[i + 1]!) });
  }
  return pts;
}

function bboxFromPoints(points: readonly Point[]): Box {
  if (points.length === 0) return { x: 0, y: 0, width: 80, height: 40 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return {
    x: roundNum(minX),
    y: roundNum(minY),
    width: roundNum(Math.max(4, maxX - minX)),
    height: roundNum(Math.max(4, maxY - minY)),
  };
}

function samplePathPoints(d: string): Point[] {
  const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g);
  if (tokens === null) return [];
  const pts: Point[] = [];
  let idx = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;

  const nextNum = (): number => Number.parseFloat(tokens[idx++] ?? '0');

  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (/^[A-Za-z]$/.test(tok)) {
      cmd = tok;
      idx += 1;
      if (cmd === 'Z' || cmd === 'z') continue;
    }
    if (cmd === 'M' || cmd === 'L' || cmd === 'T') {
      cx = nextNum();
      cy = nextNum();
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'm' || cmd === 'l' || cmd === 't') {
      cx += nextNum();
      cy += nextNum();
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'H') {
      cx = nextNum();
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'h') {
      cx += nextNum();
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'V') {
      cy = nextNum();
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'v') {
      cy += nextNum();
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'Q' || cmd === 'S') {
      const qx = nextNum();
      const qy = nextNum();
      const ex = nextNum();
      const ey = nextNum();
      pts.push({ x: roundNum((cx + qx) / 2), y: roundNum((cy + qy) / 2) });
      cx = ex;
      cy = ey;
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'C') {
      const x0 = cx;
      const y0 = cy;
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const x3 = nextNum();
      const y3 = nextNum();
      for (const t of [0.33, 0.67, 1]) {
        const mt = 1 - t;
        const px = mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
        const py = mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
        pts.push({ x: roundNum(px), y: roundNum(py) });
      }
      cx = x3;
      cy = y3;
    } else if (cmd === 'c') {
      const dx1 = nextNum();
      const dy1 = nextNum();
      const dx2 = nextNum();
      const dy2 = nextNum();
      const dx3 = nextNum();
      const dy3 = nextNum();
      pts.push({ x: cx + dx1, y: cy + dy1 }, { x: cx + dx2, y: cy + dy2 });
      cx += dx3;
      cy += dy3;
      pts.push({ x: cx, y: cy });
    } else if (cmd === 'A' || cmd === 'a') {
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      const nx = nextNum();
      const ny = nextNum();
      cx = cmd === 'A' ? nx : cx + nx;
      cy = cmd === 'A' ? ny : cy + ny;
      pts.push({ x: cx, y: cy });
    } else {
      idx += 1;
    }
  }
  return pts;
}

function bboxFromSvgElement(el: SvgNode): Box | null {
  if (el.tag === 'rect') {
    return {
      x: roundNum(numAttr(el, 'x')),
      y: roundNum(numAttr(el, 'y')),
      width: roundNum(numAttr(el, 'width')),
      height: roundNum(numAttr(el, 'height')),
    };
  }
  if (el.tag === 'circle') {
    const cx = numAttr(el, 'cx');
    const cy = numAttr(el, 'cy');
    const r = numAttr(el, 'r');
    return { x: roundNum(cx - r), y: roundNum(cy - r), width: roundNum(r * 2), height: roundNum(r * 2) };
  }
  if (el.tag === 'ellipse') {
    const cx = numAttr(el, 'cx');
    const cy = numAttr(el, 'cy');
    const rx = numAttr(el, 'rx');
    const ry = numAttr(el, 'ry');
    return { x: roundNum(cx - rx), y: roundNum(cy - ry), width: roundNum(rx * 2), height: roundNum(ry * 2) };
  }
  if (el.tag === 'polygon' || el.tag === 'polyline') {
    return bboxFromPoints(parsePoints(el.attrs.points));
  }
  if (el.tag === 'path' && el.attrs.d !== undefined) {
    return bboxFromPoints(samplePathPoints(el.attrs.d));
  }
  if (el.tag === 'line') {
    const x1 = numAttr(el, 'x1');
    const y1 = numAttr(el, 'y1');
    const x2 = numAttr(el, 'x2');
    const y2 = numAttr(el, 'y2');
    return {
      x: roundNum(Math.min(x1, x2)),
      y: roundNum(Math.min(y1, y2)),
      width: roundNum(Math.abs(x2 - x1)),
      height: roundNum(Math.abs(y2 - y1)),
    };
  }
  return null;
}

function unionBoxes(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  return {
    x: roundNum(minX),
    y: roundNum(minY),
    width: roundNum(Math.max(4, maxX - minX)),
    height: roundNum(Math.max(4, maxY - minY)),
  };
}

function extractTextContent(textNode: SvgNode): string {
  const tspans = findAll(textNode, (n) => n.tag === 'tspan');
  if (tspans.length === 0) return textNode.text;
  const multiline = tspans.slice(1).some((ts) => ts.attrs.x !== undefined || ts.attrs.dy !== undefined && numAttr(ts, 'dy') > 8);
  return tspans.map((ts) => ts.text).join(multiline ? '\n' : '');
}

function estimateTextWidth(text: string, fontSize = 12): number {
  let maxW = 24;
  for (const line of text.split('\n')) {
    let w = 8;
    for (const ch of line) {
      w += ch.charCodeAt(0) > 0x7f ? fontSize : fontSize * 0.6;
    }
    if (w > maxW) maxW = w;
  }
  return Math.ceil(maxW);
}

class DrawioBuilder {
  private seq = 2;
  private readonly cells: string[] = [
    '        <mxCell id="0" />',
    '        <mxCell id="1" parent="0" />',
  ];

  allocId(prefix = 'c'): string {
    return `${prefix}${this.seq++}`;
  }

  addVertex(box: Box, value: string, style: string, parent = '1', explicitId?: string): string {
    const id = explicitId ?? this.allocId('v');
    this.cells.push(
      `        <mxCell id="${id}" value="${escapeXml(value)}" style="${style}" vertex="1" parent="${parent}">`,
      `          <mxGeometry x="${roundNum(box.x)}" y="${roundNum(box.y)}" width="${roundNum(Math.max(4, box.width))}" height="${roundNum(Math.max(4, box.height))}" as="geometry" />`,
      '        </mxCell>',
    );
    return id;
  }

  addEdge(options: {
    readonly value?: string;
    readonly style: string;
    readonly sourceId?: string;
    readonly targetId?: string;
    readonly points?: readonly Point[];
    readonly parent?: string;
  }): string {
    const id = this.allocId('e');
    const parent = options.parent ?? '1';
    const srcAttr = options.sourceId !== undefined ? ` source="${options.sourceId}"` : '';
    const tgtAttr = options.targetId !== undefined ? ` target="${options.targetId}"` : '';
    const pts = options.points ?? [];
    const interior = pts.length > 2 ? pts.slice(1, -1) : [];
    const needStartPt = options.sourceId === undefined && pts.length > 0;
    const needEndPt = options.targetId === undefined && pts.length > 0;

    this.cells.push(
      `        <mxCell id="${id}" value="${escapeXml(options.value ?? '')}" style="${options.style}" edge="1" parent="${parent}"${srcAttr}${tgtAttr}>`,
    );
    if (!needStartPt && !needEndPt && interior.length === 0) {
      this.cells.push('          <mxGeometry relative="1" as="geometry" />');
    } else {
      this.cells.push('          <mxGeometry relative="1" as="geometry">');
      if (needStartPt) {
        const first = pts[0]!;
        this.cells.push(`            <mxPoint x="${roundNum(first.x)}" y="${roundNum(first.y)}" as="sourcePoint" />`);
      }
      if (needEndPt) {
        const last = pts[pts.length - 1]!;
        this.cells.push(`            <mxPoint x="${roundNum(last.x)}" y="${roundNum(last.y)}" as="targetPoint" />`);
      }
      if (interior.length > 0) {
        this.cells.push('            <Array as="points">');
        for (const pt of interior) {
          this.cells.push(`              <mxPoint x="${roundNum(pt.x)}" y="${roundNum(pt.y)}" />`);
        }
        this.cells.push('            </Array>');
      }
      this.cells.push('          </mxGeometry>');
    }
    this.cells.push('        </mxCell>');
    return id;
  }

  addTextBox(textNode: SvgNode, overrideText?: string): void {
    const value = (overrideText ?? extractTextContent(textNode)).trim();
    if (value === '') return;
    const fontSize = numAttr(textNode, 'font-size', 12);
    const fontWeight = numAttr(textNode, 'font-weight', 400);
    const fill = normalizeColor(textNode.attrs.fill, '#334155');
    const anchor = textNode.attrs['text-anchor'] ?? 'start';
    const x = numAttr(textNode, 'x');
    const y = numAttr(textNode, 'y');
    const lineCount = value.split('\n').length;
    const width = estimateTextWidth(value, fontSize) + 12;
    const height = Math.max(18, Math.ceil(lineCount * fontSize * 1.45));
    const rotateMatch = /rotate\(\s*(-?\d+(?:\.\d+)?)/.exec(textNode.attrs.transform ?? '');

    let boxX = x;
    let align = 'left';
    if (rotateMatch !== null || anchor === 'middle') {
      boxX = x - width / 2;
      align = 'center';
    } else if (anchor === 'end') {
      boxX = x - width;
      align = 'right';
    }
    const boxY = y - height / 2;
    const boldPart = fontWeight >= 600 ? 'fontStyle=1;' : '';
    const italicPart = textNode.attrs['font-style'] === 'italic' ? 'fontStyle=2;' : '';
    const rotPart = rotateMatch !== null ? `rotation=${rotateMatch[1]};` : '';
    this.addVertex(
      { x: boxX, y: boxY, width, height },
      value,
      `text;html=1;strokeColor=none;fillColor=none;align=${align};verticalAlign=middle;whiteSpace=wrap;rounded=0;fontSize=${fontSize};fontColor=${fill};${boldPart}${italicPart}${rotPart}`,
    );
  }

  build(width: number, height: number, title: string, diagramId = 'diagram'): string {
    const safeW = Math.max(400, Math.ceil(width));
    const safeH = Math.max(300, Math.ceil(height));
    return [
      '<mxfile host="praxis-kaiwu">',
      `  <diagram id="${escapeXml(diagramId)}" name="${escapeXml(title)}">`,
      `    <mxGraphModel dx="${safeW}" dy="${safeH}" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${Math.max(827, safeW + 40)}" pageHeight="${Math.max(1169, safeH + 40)}" background="#ffffff">`,
      '      <root>',
      ...this.cells,
      '      </root>',
      '    </mxGraphModel>',
      '  </diagram>',
      '</mxfile>',
      '',
    ].join('\n');
  }
}

function flowchartStyleForShape(shape: string | undefined): string {
  switch (shape) {
    case 'diamond':
      return 'rhombus;whiteSpace=wrap;html=1;';
    case 'circle':
    case 'state-start':
      return 'ellipse;aspect=fixed;whiteSpace=wrap;html=1;';
    case 'doublecircle':
    case 'state-end':
      return 'ellipse;shape=doubleEllipse;aspect=fixed;whiteSpace=wrap;html=1;';
    case 'stadium':
      return 'rounded=1;whiteSpace=wrap;html=1;arcSize=50;';
    case 'rounded':
      return 'rounded=1;whiteSpace=wrap;html=1;arcSize=16;';
    case 'cylinder':
      return 'shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=12;';
    case 'hexagon':
      return 'shape=hexagon;perimeter=hexagonPerimeter2;whiteSpace=wrap;html=1;fixedSize=1;';
    case 'subroutine':
      return 'shape=process;whiteSpace=wrap;html=1;backgroundOutline=1;';
    case 'trapezoid':
      return 'shape=trapezoid;perimeter=trapezoidPerimeter;whiteSpace=wrap;html=1;fixedSize=1;';
    case 'trapezoid-alt':
      return 'shape=trapezoid;perimeter=trapezoidPerimeter;whiteSpace=wrap;html=1;fixedSize=1;flipV=1;';
    case 'parallelogram':
      return 'shape=parallelogram;perimeter=parallelogramPerimeter;whiteSpace=wrap;html=1;fixedSize=1;';
    case 'asymmetric':
      return 'shape=step;perimeter=stepPerimeter;whiteSpace=wrap;html=1;fixedSize=1;';
    default:
      return 'rounded=0;whiteSpace=wrap;html=1;';
  }
}

function convertFlowchartOrStateSvg(root: SvgNode, builder: DrawioBuilder): void {
  const emitSubgraph = (group: SvgNode): void => {
    const rects = directChildren(group, 'rect');
    const outer = rects[0] ? bboxFromSvgElement(rects[0]) : null;
    if (outer !== null) {
      const hdrHeight = rects[1] ? numAttr(rects[1], 'height', 28) : 28;
      const stroke = normalizeColor(rects[0]?.attrs.stroke, '#94A3B8');
      const fill = normalizeColor(rects[0]?.attrs.fill, '#FFFFFF');
      const hdrFill = normalizeColor(rects[1]?.attrs.fill, '#F1F5F9');
      const label = group.attrs['data-label'] ?? group.attrs['data-id'] ?? '';
      builder.addVertex(
        outer,
        label,
        `swimlane;startSize=${hdrHeight};rounded=1;arcSize=4;whiteSpace=wrap;html=1;collapsible=0;fillColor=${hdrFill};swimlaneFillColor=${fill};strokeColor=${stroke};fontColor=#334155;fontStyle=1;`,
      );
    }
    for (const child of group.children) {
      if (child.tag === 'g' && hasClass(child, 'subgraph')) emitSubgraph(child);
    }
  };

  for (const child of root.children) {
    if (child.tag === 'g' && hasClass(child, 'subgraph')) emitSubgraph(child);
  }

  const nodeCellById = new Map<string, string>();
  for (const nodeEl of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'node'))) {
    const id = nodeEl.attrs['data-id'] ?? '';
    const shape = nodeEl.attrs['data-shape'];
    const geomBoxes = nodeEl.children
      .filter((c) => c.tag !== 'text')
      .map(bboxFromSvgElement)
      .filter((b): b is Box => b !== null);
    const box = unionBoxes(geomBoxes);
    if (box === null) continue;

    const primaryShapeEl = nodeEl.children.find((c) => c.tag !== 'text');
    const textEl = directChildren(nodeEl, 'text')[0];
    const isStateStartOrEnd = shape === 'state-start' || shape === 'state-end';
    const fill = normalizeColor(
      primaryShapeEl?.attrs.fill,
      isStateStartOrEnd ? '#1F2328' : '#F8FAFC',
    );
    const stroke = normalizeColor(
      primaryShapeEl?.attrs.stroke,
      isStateStartOrEnd ? '#1F2328' : '#94A3B8',
    );
    const fontColor = normalizeColor(textEl?.attrs.fill, '#1F2328');
    const label = textEl ? extractTextContent(textEl) : (nodeEl.attrs['data-label'] ?? id);
    const cellId = builder.addVertex(
      box,
      isStateStartOrEnd ? '' : label,
      `${flowchartStyleForShape(shape)}fillColor=${fill};strokeColor=${stroke};fontColor=${fontColor};`,
    );
    if (id !== '' && !nodeCellById.has(id)) {
      nodeCellById.set(id, cellId);
    }
  }

  const labeledEdges = new Set<string>();
  for (const edgeEl of findAll(root, (n) => n.tag === 'polyline' && hasClass(n, 'edge'))) {
    const fromId = edgeEl.attrs['data-from'] ?? '';
    const toId = edgeEl.attrs['data-to'] ?? '';
    const label = edgeEl.attrs['data-label'] ?? '';
    const styleKind = edgeEl.attrs['data-style'] ?? 'solid';
    const hasStart = edgeEl.attrs['data-arrow-start'] === 'true';
    const hasEnd = edgeEl.attrs['data-arrow-end'] !== 'false';
    const stroke = normalizeColor(edgeEl.attrs.stroke, '#475569');
    const pts = parsePoints(edgeEl.attrs.points);

    if (label !== '') labeledEdges.add(`${fromId}::${toId}::${label}`);

    const linePart =
      styleKind === 'dotted'
        ? 'dashed=1;'
        : styleKind === 'thick'
          ? 'strokeWidth=2;'
          : '';
    const arrowPart = `${hasStart ? 'startArrow=classic;startFill=1;' : ''}${hasEnd ? 'endArrow=classic;endFill=1;' : 'endArrow=none;'}`;
    builder.addEdge({
      value: label,
      sourceId: nodeCellById.get(fromId),
      targetId: nodeCellById.get(toId),
      points: pts,
      style: `edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;strokeColor=${stroke};fontColor=#334155;labelBackgroundColor=#ffffff;${linePart}${arrowPart}`,
    });
  }

  for (const lblGroup of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'edge-label'))) {
    const key = `${lblGroup.attrs['data-from'] ?? ''}::${lblGroup.attrs['data-to'] ?? ''}::${lblGroup.attrs['data-label'] ?? ''}`;
    if (labeledEdges.has(key)) continue;
    const rectEl = directChildren(lblGroup, 'rect')[0];
    const textEl = directChildren(lblGroup, 'text')[0];
    const box = rectEl ? bboxFromSvgElement(rectEl) : null;
    if (box !== null) {
      builder.addVertex(
        box,
        textEl ? extractTextContent(textEl) : (lblGroup.attrs['data-label'] ?? ''),
        'rounded=1;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#e2e8f0;fontColor=#475569;fontSize=11;',
      );
    }
  }
}

function convertSequenceSvg(root: SvgNode, builder: DrawioBuilder): void {
  for (const blockEl of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'block'))) {
    const rects = directChildren(blockEl, 'rect');
    const outer = rects[0] ? bboxFromSvgElement(rects[0]) : null;
    const blockType = blockEl.attrs['data-type'] ?? '';
    const blockLabel = blockEl.attrs['data-label'] ?? '';
    const caption = blockLabel !== '' ? `${blockType} [${blockLabel}]` : blockType;
    if (outer !== null) {
      builder.addVertex(
        outer,
        caption,
        'rounded=0;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#94A3B8;align=left;verticalAlign=top;spacingLeft=8;spacingTop=4;fontColor=#334155;fontStyle=1;fontSize=11;',
      );
    }
    for (const lineEl of directChildren(blockEl, 'line')) {
      const x1 = numAttr(lineEl, 'x1');
      const y1 = numAttr(lineEl, 'y1');
      const x2 = numAttr(lineEl, 'x2');
      const y2 = numAttr(lineEl, 'y2');
      builder.addEdge({
        points: [{ x: x1, y: y1 }, { x: x2, y: y2 }],
        style: 'endArrow=none;dashed=1;html=1;strokeColor=#64748B;',
      });
    }
    const textos = directChildren(blockEl, 'text');
    for (const txt of textos.slice(1)) {
      builder.addTextBox(txt);
    }
  }

  for (const lifeline of findAll(root, (n) => n.tag === 'line' && hasClass(n, 'lifeline'))) {
    builder.addEdge({
      points: [
        { x: numAttr(lifeline, 'x1'), y: numAttr(lifeline, 'y1') },
        { x: numAttr(lifeline, 'x2'), y: numAttr(lifeline, 'y2') },
      ],
      style: 'endArrow=none;dashed=1;html=1;strokeColor=#64748B;',
    });
  }

  for (const act of findAll(root, (n) => n.tag === 'rect' && hasClass(n, 'activation'))) {
    const box = bboxFromSvgElement(act);
    if (box !== null) {
      builder.addVertex(box, '', 'rounded=0;whiteSpace=wrap;html=1;fillColor=#F1F5F9;strokeColor=#94A3B8;');
    }
  }

  for (const actorEl of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'actor'))) {
    const label = actorEl.attrs['data-label'] ?? actorEl.attrs['data-id'] ?? '';
    const kind = actorEl.attrs['data-type'] ?? 'participant';
    const rect = directChildren(actorEl, 'rect')[0];
    if (kind === 'participant' && rect !== undefined) {
      const box = bboxFromSvgElement(rect);
      if (box !== null) {
        builder.addVertex(
          box,
          label,
          'rounded=1;arcSize=12;whiteSpace=wrap;html=1;fillColor=#F8FAFC;strokeColor=#94A3B8;fontColor=#1F2328;fontStyle=1;',
        );
      }
    } else {
      const iconG = directChildren(actorEl, 'g')[0];
      const trMatch = /translate\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)(?:\s*scale\(\s*(\d+(?:\.\d+)?))?/.exec(
        iconG?.attrs.transform ?? '',
      );
      const tx = trMatch ? Number.parseFloat(trMatch[1]!) : 40;
      const ty = trMatch ? Number.parseFloat(trMatch[2]!) : 24;
      const scale = trMatch && trMatch[3] ? Number.parseFloat(trMatch[3]) : 1.5;
      const iconSize = 24 * scale;
      builder.addVertex(
        { x: roundNum(tx), y: roundNum(ty), width: roundNum(iconSize), height: roundNum(iconSize * 1.15) },
        label,
        'shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0;fillColor=#F8FAFC;strokeColor=#475569;fontColor=#1F2328;fontStyle=1;',
      );
    }
  }

  for (const msg of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'message'))) {
    const label = msg.attrs['data-label'] ?? '';
    const dashed = msg.attrs['data-line-style'] === 'dashed';
    const openHead = msg.attrs['data-arrow-head'] === 'open';
    const isSelf = msg.attrs['data-self'] === 'true';
    const lineEl = directChildren(msg, 'line')[0];
    const polyEl = directChildren(msg, 'polyline')[0];
    const pts = lineEl
      ? [
          { x: numAttr(lineEl, 'x1'), y: numAttr(lineEl, 'y1') },
          { x: numAttr(lineEl, 'x2'), y: numAttr(lineEl, 'y2') },
        ]
      : polyEl
        ? parsePoints(polyEl.attrs.points)
        : [];
    if (pts.length >= 2) {
      builder.addEdge({
        value: label,
        points: pts,
        style: `html=1;strokeColor=#475569;fontColor=#334155;${isSelf ? 'align=left;spacingLeft=6;' : 'verticalAlign=bottom;labelBackgroundColor=#ffffff;'}${dashed ? 'dashed=1;' : ''}${openHead ? 'endArrow=open;endFill=0;' : 'endArrow=classic;endFill=1;'}`,
      });
    }
  }

  for (const noteEl of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'note'))) {
    const poly = directChildren(noteEl, 'polygon')[0];
    const box = poly ? bboxFromSvgElement(poly) : null;
    const label = directChildren(noteEl, 'text').map(extractTextContent).join('\n');
    if (box !== null) {
      builder.addVertex(
        box,
        label,
        'shape=note;whiteSpace=wrap;html=1;backgroundOutline=1;size=10;fillColor=#FFFBEB;strokeColor=#D97706;fontColor=#334155;fontSize=11;',
      );
    }
  }
}

function classArrowStyle(relType: string, markerAt: string): string {
  const isDashed = relType === 'realization' || relType === 'dependency';
  let arrow = 'open';
  let fill = '0';
  let size = '10';
  if (relType === 'inheritance' || relType === 'realization') {
    arrow = 'block';
    fill = '0';
  } else if (relType === 'composition') {
    arrow = 'diamondThin';
    fill = '1';
    size = '12';
  } else if (relType === 'aggregation') {
    arrow = 'diamondThin';
    fill = '0';
    size = '12';
  }
  const dashPart = isDashed ? 'dashed=1;' : '';
  const markerPart =
    markerAt === 'from'
      ? `startArrow=${arrow};startFill=${fill};startSize=${size};endArrow=none;`
      : `endArrow=${arrow};endFill=${fill};endSize=${size};`;
  return `edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;strokeColor=#475569;fontColor=#334155;labelBackgroundColor=#ffffff;${dashPart}${markerPart}`;
}

function convertClassSvg(root: SvgNode, builder: DrawioBuilder): void {
  const classCellById = new Map<string, string>();
  const relLabels = new Set<string>();

  for (const clsNode of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'class-node'))) {
    const id = clsNode.attrs['data-id'] ?? '';
    const title = clsNode.attrs['data-label'] ?? id;
    const annotation = clsNode.attrs['data-annotation'];
    const rects = directChildren(clsNode, 'rect');
    const outer = rects[0] ? bboxFromSvgElement(rects[0]) : null;
    if (outer === null) continue;
    const hdrHeight = rects[1] ? numAttr(rects[1], 'height', 32) : 32;
    const headerLabel = annotation ? `«${annotation}»\n${title}` : title;

    const dividers = directChildren(clsNode, 'line')
      .map((l) => numAttr(l, 'y1'))
      .sort((a, b) => a - b);
    const secondDividerY = dividers[1] ?? outer.y + hdrHeight + 4;
    const memberTexts = directChildren(clsNode, 'text').filter((t) => numAttr(t, 'y') > outer.y + hdrHeight);
    const attrs = memberTexts.filter((t) => numAttr(t, 'y') < secondDividerY).map(extractTextContent);
    const methods = memberTexts.filter((t) => numAttr(t, 'y') >= secondDividerY).map(extractTextContent);

    const parentId = builder.addVertex(
      outer,
      headerLabel,
      `swimlane;fontStyle=1;align=center;verticalAlign=top;childLayout=stackLayout;horizontal=1;startSize=${roundNum(hdrHeight)};horizontalStack=0;resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=0;marginBottom=0;fillColor=#F1F5F9;swimlaneFillColor=#FFFFFF;strokeColor=#94A3B8;fontColor=#1F2328;whiteSpace=wrap;html=1;`,
    );
    if (id !== '') classCellById.set(id, parentId);

    const bodyHeight = Math.max(16, outer.height - hdrHeight);
    const attrRatio = attrs.length + methods.length > 0 ? attrs.length / (attrs.length + methods.length) : 0.5;
    const attrH = roundNum(attrs.length > 0 && methods.length > 0 ? Math.max(20, (bodyHeight - 8) * attrRatio) : attrs.length > 0 ? bodyHeight : 8);
    const methodH = roundNum(Math.max(16, bodyHeight - attrH - 8));

    if (attrs.length > 0) {
      builder.addVertex(
        { x: 0, y: hdrHeight, width: outer.width, height: attrH },
        attrs.join('\n'),
        'text;strokeColor=none;fillColor=none;align=left;verticalAlign=top;spacingLeft=6;spacingRight=4;spacingTop=2;overflow=hidden;rotatable=0;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;whiteSpace=wrap;html=1;fontColor=#334155;fontSize=11;',
        parentId,
      );
    }
    builder.addVertex(
      { x: 0, y: hdrHeight + (attrs.length > 0 ? attrH : 0), width: outer.width, height: 8 },
      '',
      'line;strokeWidth=1;fillColor=none;align=left;verticalAlign=middle;spacingTop=-1;spacingLeft=3;spacingRight=3;rotatable=0;labelPosition=right;points=[];portConstraint=eastwest;strokeColor=#CBD5E1;',
      parentId,
    );
    if (methods.length > 0) {
      builder.addVertex(
        { x: 0, y: hdrHeight + attrH + 8, width: outer.width, height: methodH },
        methods.join('\n'),
        'text;strokeColor=none;fillColor=none;align=left;verticalAlign=top;spacingLeft=6;spacingRight=4;spacingTop=2;overflow=hidden;rotatable=0;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;whiteSpace=wrap;html=1;fontColor=#334155;fontSize=11;',
        parentId,
      );
    }
  }

  for (const rel of findAll(root, (n) => n.tag === 'polyline' && hasClass(n, 'class-relationship'))) {
    const label = rel.attrs['data-label'] ?? '';
    if (label !== '') relLabels.add(label);
    const fromId = rel.attrs['data-from'] ?? '';
    const toId = rel.attrs['data-to'] ?? '';
    const relType = rel.attrs['data-type'] ?? 'association';
    const markerAt = rel.attrs['data-marker-at'] ?? 'to';
    builder.addEdge({
      value: label,
      sourceId: classCellById.get(fromId),
      targetId: classCellById.get(toId),
      points: parsePoints(rel.attrs.points),
      style: classArrowStyle(relType, markerAt),
    });
  }

  for (const txt of directChildren(root, 'text')) {
    const val = extractTextContent(txt).trim();
    if (val !== '' && !relLabels.has(val)) {
      builder.addTextBox(txt, val);
    }
  }
}

function erArrowName(cardinality: string | undefined): string {
  if (cardinality === 'one') return 'ERmandOne';
  if (cardinality === 'zero-one') return 'ERzeroToOne';
  if (cardinality === 'many') return 'ERoneToMany';
  if (cardinality === 'zero-many') return 'ERzeroToMany';
  return 'ERmandOne';
}

function extractEntityRowTexts(entityEl: SvgNode, headerBottom: number): string[] {
  const rowMap = new Map<number, { parts: string[]; comment?: string }>();
  const collect = (node: SvgNode, inheritedComment?: string): void => {
    const ownTitle = directChildren(node, 'title')[0]?.text.trim();
    const comment = ownTitle || inheritedComment;
    if (node.tag === 'text') {
      const y = Math.round(numAttr(node, 'y'));
      if (y <= headerBottom) return;
      const val = extractTextContent(node).trim();
      if (val === '') return;
      const entry = rowMap.get(y) ?? { parts: [] };
      entry.parts.push(val);
      if (comment && !entry.comment) entry.comment = comment;
      rowMap.set(y, entry);
      return;
    }
    for (const child of node.children) collect(child, comment);
  };
  for (const child of entityEl.children) collect(child);

  return [...rowMap.entries()]
    .sort(([yA], [yB]) => yA - yB)
    .map(([, row]) => {
      const text = row.parts.join('  ');
      return row.comment ? `${text} (${row.comment})` : text;
    });
}

function convertErSvg(root: SvgNode, builder: DrawioBuilder): void {
  const entityCellById = new Map<string, string>();
  for (const entityEl of findAll(root, (n) => n.tag === 'g' && hasClass(n, 'entity'))) {
    const id = entityEl.attrs['data-id'] ?? '';
    const label = entityEl.attrs['data-label'] ?? id;
    const rects = directChildren(entityEl, 'rect');
    const outer = rects[0] ? bboxFromSvgElement(rects[0]) : null;
    if (outer === null) continue;
    const hdrHeight = rects[1] ? numAttr(rects[1], 'height', 34) : 34;

    const parentId = builder.addVertex(
      outer,
      label,
      `swimlane;fontStyle=1;align=center;verticalAlign=top;childLayout=stackLayout;horizontal=1;startSize=${roundNum(hdrHeight)};horizontalStack=0;resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=0;marginBottom=0;fillColor=#F1F5F9;swimlaneFillColor=#FFFFFF;strokeColor=#94A3B8;fontColor=#1F2328;whiteSpace=wrap;html=1;`,
    );
    if (id !== '') entityCellById.set(id, parentId);

    const rows = extractEntityRowTexts(entityEl, outer.y + hdrHeight);
    if (rows.length > 0) {
      builder.addVertex(
        { x: 0, y: hdrHeight, width: outer.width, height: Math.max(24, outer.height - hdrHeight) },
        rows.join('\n'),
        'text;strokeColor=none;fillColor=none;align=left;verticalAlign=top;spacingLeft=8;spacingRight=6;spacingTop=4;overflow=hidden;rotatable=0;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;whiteSpace=wrap;html=1;fontColor=#334155;fontSize=11;',
        parentId,
      );
    }
  }

  for (const rel of findAll(root, (n) => n.tag === 'polyline' && hasClass(n, 'er-relationship'))) {
    const e1 = rel.attrs['data-entity1'] ?? '';
    const e2 = rel.attrs['data-entity2'] ?? '';
    const c1 = erArrowName(rel.attrs['data-cardinality1']);
    const c2 = erArrowName(rel.attrs['data-cardinality2']);
    const identifying = rel.attrs['data-identifying'] !== 'false';
    const label = rel.attrs['data-label'] ?? '';
    builder.addEdge({
      value: label,
      sourceId: entityCellById.get(e1),
      targetId: entityCellById.get(e2),
      points: parsePoints(rel.attrs.points),
      style: `edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;strokeColor=#475569;fontColor=#334155;labelBackgroundColor=#ffffff;startArrow=${c1};startFill=0;startSize=10;endArrow=${c2};endFill=0;endSize=10;${identifying ? '' : 'dashed=1;'}`,
    });
  }
}

function xyColorFromClasses(node: SvgNode): { stroke: string; fill: string } {
  for (const cls of classList(node)) {
    const match = /^xychart-color-(\d+)$/.exec(cls);
    if (match !== null) {
      const idx = Number.parseInt(match[1]!, 10) % XYCHART_PALETTE.length;
      return XYCHART_PALETTE[idx]!;
    }
  }
  return XYCHART_PALETTE[0]!;
}

function convertXyChartSvg(root: SvgNode, builder: DrawioBuilder): void {
  for (const node of findAll(root, (n) => !hasClass(n, 'xychart-grid') && !hasClass(n, 'xychart-line-shadow'))) {
    if (node.tag === 'path' && hasClass(node, 'xychart-bar') && node.attrs.d !== undefined) {
      const box = bboxFromSvgElement(node);
      const colors = xyColorFromClasses(node);
      if (box !== null) {
        const val = node.attrs['data-value'] ?? '';
        builder.addVertex(
          box,
          val,
          `rounded=1;arcSize=8;whiteSpace=wrap;html=1;fillColor=${colors.fill};strokeColor=${colors.stroke};fontColor=${colors.stroke};fontSize=10;fontStyle=1;`,
        );
      }
      continue;
    }

    if (node.tag === 'rect' && hasClass(node, 'xychart-bar')) {
      const box = bboxFromSvgElement(node);
      const colors = xyColorFromClasses(node);
      if (box !== null) {
        builder.addVertex(
          box,
          '',
          `rounded=1;arcSize=20;whiteSpace=wrap;html=1;fillColor=${colors.fill};strokeColor=${colors.stroke};`,
        );
      }
      continue;
    }

    if (node.tag === 'path' && hasClass(node, 'xychart-line') && node.attrs.d !== undefined) {
      const pts = samplePathPoints(node.attrs.d);
      const colors = xyColorFromClasses(node);
      if (pts.length >= 2) {
        builder.addEdge({
          points: pts,
          style: `endArrow=none;html=1;curved=1;strokeWidth=2.5;strokeColor=${colors.stroke};`,
        });
      }
      continue;
    }

    if (node.tag === 'line' && hasClass(node, 'xychart-legend-line')) {
      const colors = xyColorFromClasses(node);
      builder.addEdge({
        points: [
          { x: numAttr(node, 'x1'), y: numAttr(node, 'y1') },
          { x: numAttr(node, 'x2'), y: numAttr(node, 'y2') },
        ],
        style: `endArrow=none;html=1;strokeWidth=2.5;strokeColor=${colors.stroke};`,
      });
      continue;
    }

    if (node.tag === 'circle' && hasClass(node, 'xychart-dot')) {
      const box = bboxFromSvgElement(node);
      const colors = xyColorFromClasses(node);
      if (box !== null) {
        builder.addVertex(
          box,
          '',
          `ellipse;aspect=fixed;whiteSpace=wrap;html=1;fillColor=${colors.stroke};strokeColor=#FFFFFF;`,
        );
      }
      continue;
    }

    if (node.tag === 'text') {
      builder.addTextBox(node);
    }
  }
}

function convertGenericSvg(root: SvgNode, builder: DrawioBuilder): void {
  for (const node of findAll(root, (n) => n.tag !== 'svg' && n.tag !== 'g')) {
    if (node.tag === 'rect' || node.tag === 'circle' || node.tag === 'ellipse' || node.tag === 'polygon') {
      const box = bboxFromSvgElement(node);
      if (box !== null) {
        const fill = normalizeColor(node.attrs.fill, '#F8FAFC', true);
        const stroke = normalizeColor(node.attrs.stroke, '#94A3B8', true);
        const base = node.tag === 'circle' || node.tag === 'ellipse' ? 'ellipse;' : 'rounded=1;';
        builder.addVertex(box, '', `${base}whiteSpace=wrap;html=1;fillColor=${fill};strokeColor=${stroke};`);
      }
    } else if (node.tag === 'line' || node.tag === 'polyline') {
      const pts = node.tag === 'line'
        ? [{ x: numAttr(node, 'x1'), y: numAttr(node, 'y1') }, { x: numAttr(node, 'x2'), y: numAttr(node, 'y2') }]
        : parsePoints(node.attrs.points);
      if (pts.length >= 2) {
        const stroke = normalizeColor(node.attrs.stroke, '#475569');
        builder.addEdge({ points: pts, style: `endArrow=none;html=1;strokeColor=${stroke};` });
      }
    } else if (node.tag === 'text') {
      builder.addTextBox(node);
    }
  }
}

function svgDimensions(root: SvgNode): { width: number; height: number } {
  const w = numAttr(root, 'width');
  const h = numAttr(root, 'height');
  if (w > 0 && h > 0) return { width: w, height: h };
  const vb = root.attrs.viewBox?.trim().split(/[\s,]+/);
  if (vb !== undefined && vb.length === 4) {
    return {
      width: Number.parseFloat(vb[2]!) || 800,
      height: Number.parseFloat(vb[3]!) || 600,
    };
  }
  return { width: 800, height: 600 };
}

/**
 * Convert any valid Mermaid diagram (flowchart, stateDiagram, sequenceDiagram,
 * classDiagram, erDiagram, xychart-beta) into an editable `.drawio` XML document.
 * Always renders in light colors to prevent dark-mode export artifacts.
 */
export function exportMermaidDrawioXml(source: string, title = '图表'): string {
  try {
    const svg = renderMermaidSVG(source, DRAWIO_LIGHT_THEME);
    const root = parseSvgElementTree(svg);
    if (root !== null) {
      const builder = new DrawioBuilder();
      const { width, height } = svgDimensions(root);

      const isXYChart =
        root.attrs['data-xychart-colors'] !== undefined ||
        findAll(root, (n) => hasClass(n, 'xychart-bar') || hasClass(n, 'xychart-line') || hasClass(n, 'xychart-title')).length > 0;
      const isSequence =
        findAll(root, (n) => hasClass(n, 'lifeline') || hasClass(n, 'actor') || hasClass(n, 'message')).length > 0;
      const isClass =
        findAll(root, (n) => hasClass(n, 'class-node') || hasClass(n, 'class-relationship')).length > 0;
      const isER =
        findAll(root, (n) => hasClass(n, 'entity') || hasClass(n, 'er-relationship')).length > 0;
      const isFlowOrState =
        findAll(root, (n) => hasClass(n, 'node') || hasClass(n, 'subgraph') || hasClass(n, 'edge')).length > 0;

      if (isXYChart) convertXyChartSvg(root, builder);
      else if (isSequence) convertSequenceSvg(root, builder);
      else if (isClass) convertClassSvg(root, builder);
      else if (isER) convertErSvg(root, builder);
      else if (isFlowOrState) convertFlowchartOrStateSvg(root, builder);
      else convertGenericSvg(root, builder);

      const kindId = isXYChart
        ? 'xychart'
        : isSequence
          ? 'sequence'
          : isClass
            ? 'class'
            : isER
              ? 'er'
              : 'flowchart';
      return builder.build(width, height, title, kindId);
    }
  } catch {
    // Fall through to layered flowchart fallback when library SVG fails.
  }

  const fallback = parseFlowchart(source);
  if (fallback !== null) {
    return exportFlowchartDrawioXml(fallback, title);
  }

  const empty = new DrawioBuilder();
  empty.addVertex(
    { x: 40, y: 40, width: 320, height: 80 },
    title,
    'rounded=1;whiteSpace=wrap;html=1;fillColor=#F8FAFC;strokeColor=#94A3B8;fontColor=#1F2328;',
  );
  return empty.build(420, 180, title);
}
