/**
 * Mermaid flowchart parser, layered layout, and .drawio XML exporter.
 *
 * Pure string & geometry processing with zero DOM dependencies so it runs
 * identically in Node (server RT validation & unit tests) and browser (client
 * inline SVG rendering & export).
 */

import { parseMermaid, renderMermaidSVG } from 'beautiful-mermaid';

export interface MermaidBlock {
  readonly source: string;
  readonly ordinal: number;
}

export type MermaidNodeShape =
  | 'box'
  | 'round'
  | 'diamond'
  | 'circle'
  | 'doublecircle'
  | 'cylinder'
  | 'hexagon'
  | 'subroutine'
  | 'trapezoid'
  | 'parallelogram'
  | 'asymmetric';

export interface MermaidNode {
  readonly id: string;
  readonly label: string;
  readonly shape: MermaidNodeShape;
  readonly className?: string;
  readonly fillColor?: string;
  readonly strokeColor?: string;
  readonly fontColor?: string;
}

export interface MermaidEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly kind: 'solid' | 'dotted' | 'thick';
  readonly hasArrowStart?: boolean;
  readonly hasArrowEnd?: boolean;
}

export interface MermaidFlowchart {
  readonly direction: 'TD' | 'LR';
  readonly nodes: readonly MermaidNode[];
  readonly edges: readonly MermaidEdge[];
}

export type ParseFlowchartResult =
  | { readonly ok: true; readonly chart: MermaidFlowchart }
  | { readonly ok: false; readonly error: string; readonly line?: number };

export type ValidateMermaidResult =
  | { readonly ok: true; readonly kind: string }
  | { readonly ok: false; readonly error: string };

const DIAGRAM_KIND_RE = /^(flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram|xychart-beta)\b/i;

/**
 * Validate any supported Mermaid diagram using `beautiful-mermaid` (zero DOM).
 * Guarantees that if validation passes on the server, the client will render it.
 */
export function validateMermaidWithLibrary(source: string): ValidateMermaidResult {
  const trimmed = source.trim();
  if (trimmed === '') {
    return { ok: false, error: 'Mermaid 代码不能为空。' };
  }
  const firstCodeLine = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '' && !l.startsWith('%%'));
  const kindMatch = firstCodeLine ? DIAGRAM_KIND_RE.exec(firstCodeLine) : null;
  const kind = kindMatch ? kindMatch[1]! : 'diagram';
  try {
    const svg = renderMermaidSVG(trimmed);
    if (!svg.includes('<svg')) {
      return { ok: false, error: '图表渲染结果无效，请检查 Mermaid 语法。' };
    }
    return { ok: true, kind };
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

export function extractMermaidBlocks(text: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = [];
  const fence = /```mermaid[ \t]*\r?\n([\s\S]*?)(?:```|$)/gi;
  for (const match of text.matchAll(fence)) {
    const source = (match[1] ?? '').trim();
    if (source !== '') blocks.push({ source, ordinal: blocks.length });
  }
  return blocks;
}

const DIRECTIVE = /^(?:flowchart|graph)(?:\s+(TD|TB|LR|RL|BT))?\s*;?\s*$/i;
const NODE_ID_RE = /^([A-Za-z0-9_][A-Za-z0-9_-]*|[^\x00-\x7f][\w-]*)/;
const SHAPE_DELIMS: readonly { open: string; close: string; shape: MermaidNodeShape }[] = [
  { open: '(((', close: ')))', shape: 'doublecircle' },
  { open: '[[', close: ']]', shape: 'subroutine' },
  { open: '{{', close: '}}', shape: 'hexagon' },
  { open: '([', close: '])', shape: 'round' },
  { open: '[(', close: ')]', shape: 'cylinder' },
  { open: '((', close: '))', shape: 'circle' },
  { open: '[/', close: '\\]', shape: 'trapezoid' },
  { open: '[\\', close: '/]', shape: 'trapezoid' },
  { open: '[/', close: '/]', shape: 'parallelogram' },
  { open: '[\\', close: '\\]', shape: 'parallelogram' },
  { open: '>', close: ']', shape: 'asymmetric' },
  { open: '[', close: ']', shape: 'box' },
  { open: '(', close: ')', shape: 'round' },
  { open: '{', close: '}', shape: 'diamond' },
];

interface ParsedNodeToken {
  readonly id: string;
  readonly label: string;
  readonly shape: MermaidNodeShape;
  readonly className?: string;
}

function parseNodeToken(rawText: string): ParsedNodeToken | null {
  let text = rawText.trim();
  let className: string | undefined;
  const classSuffix = /:::([A-Za-z_][\w-]*)$/.exec(text);
  if (classSuffix !== null) {
    className = classSuffix[1]!;
    text = text.slice(0, classSuffix.index).trim();
  }
  const idMatch = NODE_ID_RE.exec(text);
  if (idMatch === null) return null;
  const id = idMatch[1]!;
  const tail = text.slice(id.length).trim();
  if (tail === '') {
    return {
      id,
      label: id,
      shape: 'box',
      ...(className !== undefined ? { className } : {}),
    };
  }
  for (const spec of SHAPE_DELIMS) {
    if (tail.startsWith(spec.open) && tail.endsWith(spec.close) && tail.length >= spec.open.length + spec.close.length) {
      const inner = tail.slice(spec.open.length, tail.length - spec.close.length);
      return {
        id,
        label: cleanLabel(inner, id),
        shape: spec.shape,
        ...(className !== undefined ? { className } : {}),
      };
    }
  }
  return null;
}

function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote !== null) {
      if (ch === quote && line[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '%' && line[i + 1] === '%') {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseCssStyleProps(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key !== '' && val !== '') out[key] = val;
  }
  return out;
}

function splitAmpersandGroup(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote !== null) {
      if (ch === quote && raw[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '(' || ch === '{') {
      depth += 1;
      continue;
    }
    if ((ch === ']' || ch === ')' || ch === '}') && depth > 0) {
      depth -= 1;
      continue;
    }
    if (depth === 0 && ch === '&') {
      const piece = raw.slice(start, i).trim();
      if (piece !== '') parts.push(piece);
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail !== '') parts.push(tail);
  return parts;
}

function cleanLabel(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback;
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  value = value.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
  return value === '' ? fallback : value;
}

interface EdgeToken {
  readonly nodeText: string;
  readonly arrowKind?: MermaidEdge['kind'];
  readonly edgeLabel?: string;
  readonly hasArrowStart?: boolean;
  readonly hasArrowEnd?: boolean;
}

/**
 * Split a flowchart edge line while respecting bracket/quote depth.
 * Supports `-->`, `<-->`, `-.->`, `==>`, `---|label|`, `-->|label|`, and `-- label -->`.
 */
function tokenizeEdgeLine(line: string): EdgeToken[] | null {
  const tokens: EdgeToken[] = [];
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  let current = '';
  let i = 0;

  const pushArrow = (
    kind: MermaidEdge['kind'],
    label: string | undefined,
    hasArrowStart: boolean,
    hasArrowEnd: boolean,
  ): void => {
    const prev = tokens[tokens.length - 1];
    if (prev !== undefined) {
      tokens[tokens.length - 1] = {
        ...prev,
        arrowKind: kind,
        hasArrowStart,
        hasArrowEnd,
        ...(label !== undefined && label !== '' ? { edgeLabel: label } : {}),
      };
    }
  };

  while (i < line.length) {
    const ch = line[i]!;
    if (inQuote !== null) {
      current += ch;
      if (ch === inQuote && line[i - 1] !== '\\') inQuote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      current += ch;
      i += 1;
      continue;
    }
    if (ch === '[' || ch === '(' || ch === '{') {
      depth += 1;
      current += ch;
      i += 1;
      continue;
    }
    if ((ch === ']' || ch === ')' || ch === '}') && depth > 0) {
      depth -= 1;
      current += ch;
      i += 1;
      continue;
    }

    if (depth === 0) {
      const rest = line.slice(i);

      // Inline edge labels: `<-- text -->`, `-- text -->`, `-. text .->`, `== text ==>`
      const inlineMatch =
        /^(?:(<)?--\s+([^\n]+?)\s+-{2,}>|(<)?-\.\s+([^\n]+?)\s+\.->|(<)?==\s+([^\n]+?)\s+={2,}>)/.exec(rest);
      if (inlineMatch !== null) {
        const nodeText = current.trim();
        if (nodeText === '') return null;
        tokens.push({ nodeText });
        const hasStart = Boolean(inlineMatch[1] ?? inlineMatch[3] ?? inlineMatch[5]);
        const kind: MermaidEdge['kind'] =
          inlineMatch[4] !== undefined ? 'dotted' : inlineMatch[6] !== undefined ? 'thick' : 'solid';
        const label = cleanLabel(inlineMatch[2] ?? inlineMatch[4] ?? inlineMatch[6], '');
        pushArrow(kind, label, hasStart, true);
        current = '';
        i += inlineMatch[0].length;
        continue;
      }

      // Standard arrows, optionally followed by |label|
      const arrowMatch =
        /^(<-{2,}>|<-+\.+->|<={2,}>|-\.->|={2,}>|-{2,}>|---+|-\.-+|==+|--x|--o)(?:\s*\|([^|]*)\|)?/.exec(rest);
      if (arrowMatch !== null) {
        const nodeText = current.trim();
        if (nodeText === '') return null;
        tokens.push({ nodeText });
        const arrow = arrowMatch[1]!;
        const kind: MermaidEdge['kind'] = arrow.includes('-.') || arrow.startsWith('-.') || arrow.includes('.-')
          ? 'dotted'
          : arrow.includes('==')
            ? 'thick'
            : 'solid';
        const hasStart = arrow.startsWith('<');
        const hasEnd = arrow.endsWith('>') || arrow.endsWith('x') || arrow.endsWith('o');
        const label = arrowMatch[2] !== undefined ? cleanLabel(arrowMatch[2], '') : undefined;
        pushArrow(kind, label, hasStart, hasEnd);
        current = '';
        i += arrowMatch[0].length;
        continue;
      }
    }

    current += ch;
    i += 1;
  }

  const tail = current.trim();
  if (tail === '') {
    // Trailing arrow with no target node
    if (tokens.length > 0) return null;
    return tokens;
  }
  tokens.push({ nodeText: tail });
  return tokens;
}

/**
 * Parse a `flowchart` or `graph` diagram and return either the parsed chart or
 * a line-numbered diagnostic message for model self-correction.
 */
export function parseFlowchartWithError(source: string): ParseFlowchartResult {
  const rawLines = source.split(/\r?\n/);
  const lines: { text: string; lineNo: number }[] = [];
  let inDirectiveComment = false;
  for (let i = 0; i < rawLines.length; i += 1) {
    let raw = rawLines[i]!;
    if (inDirectiveComment) {
      const endIdx = raw.indexOf('}%%');
      if (endIdx < 0) continue;
      raw = raw.slice(endIdx + 3);
      inDirectiveComment = false;
    }
    const initIdx = raw.indexOf('%%{');
    if (initIdx >= 0) {
      const endIdx = raw.indexOf('}%%', initIdx + 3);
      if (endIdx >= 0) {
        raw = `${raw.slice(0, initIdx)} ${raw.slice(endIdx + 3)}`;
      } else {
        raw = raw.slice(0, initIdx);
        inDirectiveComment = true;
      }
    }
    const trimmed = stripInlineComment(raw).trim().replace(/;$/, '').trim();
    if (trimmed !== '') {
      lines.push({ text: trimmed, lineNo: i + 1 });
    }
  }
  if (lines.length === 0) {
    return { ok: false, error: 'Mermaid 代码为空，首行需为 flowchart TD 或 flowchart LR。', line: 1 };
  }

  const first = lines[0]!;
  const directive = DIRECTIVE.exec(first.text);
  if (directive === null) {
    return {
      ok: false,
      line: first.lineNo,
      error: `第 ${first.lineNo} 行不支持的图表头 "${first.text}"，请使用 "flowchart TD" 或 "flowchart LR"。`,
    };
  }
  const rawDirection = (directive[1] ?? 'TD').toUpperCase();
  const direction: MermaidFlowchart['direction'] = rawDirection === 'LR' || rawDirection === 'RL' ? 'LR' : 'TD';

  const nodes = new Map<string, MermaidNode>();
  const edges: MermaidEdge[] = [];
  const classDefs = new Map<string, Record<string, string>>();
  const classAssignments = new Map<string, string>();
  const nodeStyles = new Map<string, Record<string, string>>();

  const remember = (parsed: ParsedNodeToken): void => {
    if (parsed.className !== undefined) {
      classAssignments.set(parsed.id, parsed.className);
    }
    const existing = nodes.get(parsed.id);
    if (existing === undefined) {
      nodes.set(parsed.id, { id: parsed.id, label: parsed.label, shape: parsed.shape });
      return;
    }
    nodes.set(parsed.id, {
      ...existing,
      ...(existing.label === parsed.id && parsed.label !== parsed.id ? { label: parsed.label } : {}),
      ...(existing.shape === 'box' && parsed.shape !== 'box' ? { shape: parsed.shape } : {}),
    });
  };

  for (const { text: line, lineNo } of lines.slice(1)) {
    const classDefMatch = /^classDef\s+([A-Za-z0-9_,-]+)\s+(.+)$/i.exec(line);
    if (classDefMatch !== null) {
      const props = parseCssStyleProps(classDefMatch[2]!);
      for (const cls of classDefMatch[1]!.split(',')) {
        const trimmed = cls.trim();
        if (trimmed !== '') classDefs.set(trimmed, props);
      }
      continue;
    }

    const classAssignMatch = /^class\s+([^\s]+)\s+([A-Za-z0-9_-]+)$/i.exec(line);
    if (classAssignMatch !== null) {
      for (const id of classAssignMatch[1]!.split(',')) {
        const trimmed = id.trim();
        if (trimmed !== '') classAssignments.set(trimmed, classAssignMatch[2]!);
      }
      continue;
    }

    const styleMatch = /^style\s+([^\s]+)\s+(.+)$/i.exec(line);
    if (styleMatch !== null) {
      nodeStyles.set(styleMatch[1]!, parseCssStyleProps(styleMatch[2]!));
      continue;
    }

    if (/^(direction|accTitle|accDescr|linkStyle|click|subgraph|end)\b/i.test(line)) {
      continue;
    }

    const tokens = tokenizeEdgeLine(line);
    if (tokens === null || tokens.length === 0) {
      return {
        ok: false,
        line: lineNo,
        error: `第 ${lineNo} 行连线或节点语法有误："${line}"。请检查括号配对或箭头格式（如 A["文本"] --> B{"判断"}）。`,
      };
    }

    let previousIds: string[] | undefined;
    let pendingKind: MermaidEdge['kind'] = 'solid';
    let pendingLabel: string | undefined;
    let pendingArrowStart = false;
    let pendingArrowEnd = true;

    for (const token of tokens) {
      const groupRefs = splitAmpersandGroup(token.nodeText);
      if (groupRefs.length === 0) {
        return {
          ok: false,
          line: lineNo,
          error: `第 ${lineNo} 行无法解析节点 "${token.nodeText}"。节点 ID 需为字母/数字/下划线/中文，标签请放在 ["..."] 中。`,
        };
      }
      const currentIds: string[] = [];
      for (const ref of groupRefs) {
        const parsed = parseNodeToken(ref);
        if (parsed === null) {
          return {
            ok: false,
            line: lineNo,
            error: `第 ${lineNo} 行无法解析节点 "${ref}"。若节点文本含特殊符号，请用双引号包裹，如 A["文本(说明)"]。`,
          };
        }
        remember(parsed);
        currentIds.push(parsed.id);
      }
      if (previousIds !== undefined) {
        for (const from of previousIds) {
          for (const to of currentIds) {
            edges.push({
              from,
              to,
              kind: pendingKind,
              hasArrowStart: pendingArrowStart,
              hasArrowEnd: pendingArrowEnd,
              ...(pendingLabel === undefined || pendingLabel === '' ? {} : { label: pendingLabel }),
            });
          }
        }
      }
      previousIds = currentIds;
      pendingKind = token.arrowKind ?? 'solid';
      pendingLabel = token.edgeLabel;
      pendingArrowStart = token.hasArrowStart ?? false;
      pendingArrowEnd = token.hasArrowEnd ?? true;
    }
  }

  if (nodes.size === 0 || edges.length === 0) {
    return {
      ok: false,
      error: '流程图至少需要 2 个节点和 1 条连线（如 A["开始"] --> B["结束"]）。',
    };
  }

  const styledNodes: MermaidNode[] = [];
  for (const node of nodes.values()) {
    const cls = classAssignments.get(node.id);
    const clsProps = cls !== undefined ? classDefs.get(cls) : undefined;
    const inlineProps = nodeStyles.get(node.id);
    const merged = { ...clsProps, ...inlineProps };
    styledNodes.push({
      ...node,
      ...(cls !== undefined ? { className: cls } : {}),
      ...(merged.fill !== undefined ? { fillColor: merged.fill } : {}),
      ...(merged.stroke !== undefined ? { strokeColor: merged.stroke } : {}),
      ...(merged.color !== undefined ? { fontColor: merged.color } : {}),
    });
  }

  return { ok: true, chart: { direction, nodes: styledNodes, edges } };
}

function mapLibraryShape(shape: string): MermaidNodeShape {
  if (shape === 'diamond') return 'diamond';
  if (shape === 'circle' || shape === 'state-start') return 'circle';
  if (shape === 'doublecircle' || shape === 'state-end') return 'doublecircle';
  if (shape === 'cylinder') return 'cylinder';
  if (shape === 'hexagon') return 'hexagon';
  if (shape === 'subroutine') return 'subroutine';
  if (shape === 'trapezoid' || shape === 'trapezoid-alt') return 'trapezoid';
  if (shape === 'asymmetric') return 'asymmetric';
  if (shape === 'rounded' || shape === 'stadium') return 'round';
  return 'box';
}

export function parseFlowchart(source: string): MermaidFlowchart | null {
  const result = parseFlowchartWithError(source);
  if (result.ok) return result.chart;

  try {
    const graph = parseMermaid(source);
    const direction: MermaidFlowchart['direction'] =
      graph.direction === 'LR' || graph.direction === 'RL' ? 'LR' : 'TD';
    const nodes: MermaidNode[] = [];
    for (const node of graph.nodes.values()) {
      const cls = graph.classAssignments.get(node.id);
      const clsProps = cls !== undefined ? graph.classDefs.get(cls) : undefined;
      const inlineProps = graph.nodeStyles.get(node.id);
      const merged = { ...clsProps, ...inlineProps };
      nodes.push({
        id: node.id,
        label: cleanLabel(node.label, node.id),
        shape: mapLibraryShape(node.shape),
        ...(cls !== undefined ? { className: cls } : {}),
        ...(merged.fill !== undefined ? { fillColor: merged.fill } : {}),
        ...(merged.stroke !== undefined ? { strokeColor: merged.stroke } : {}),
        ...(merged.color !== undefined ? { fontColor: merged.color } : {}),
      });
    }
    const edges: MermaidEdge[] = graph.edges.map((edge) => ({
      from: edge.source,
      to: edge.target,
      kind: edge.style,
      hasArrowStart: edge.hasArrowStart,
      hasArrowEnd: edge.hasArrowEnd,
      ...(edge.label !== undefined && edge.label !== '' ? { label: cleanLabel(edge.label, '') } : {}),
    }));
    if (nodes.length === 0) return null;
    return { direction, nodes, edges };
  } catch {
    return null;
  }
}

export interface MermaidLayer {
  readonly nodes: readonly MermaidNode[];
}

export function layerNodes(chart: MermaidFlowchart): MermaidLayer[] {
  const order = new Map<string, number>(chart.nodes.map((node, index) => [node.id, index]));
  const depth = new Map<string, number>(chart.nodes.map((node) => [node.id, 0]));
  for (let pass = 0; pass < chart.nodes.length; pass += 1) {
    let changed = false;
    for (const edge of chart.edges) {
      const next = (depth.get(edge.from) ?? 0) + 1;
      if (next > (depth.get(edge.to) ?? 0) && next < chart.nodes.length) {
        depth.set(edge.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const layers = new Map<number, MermaidNode[]>();
  for (const node of chart.nodes) {
    const level = depth.get(node.id) ?? 0;
    const bucket = layers.get(level) ?? [];
    bucket.push(node);
    layers.set(level, bucket);
  }
  return [...layers.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, bucket]) => ({
      nodes: bucket.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0)),
    }));
}

export interface Placed {
  readonly node: MermaidNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const MIN_NODE_WIDTH = 156;
const MAX_LINE_CHARS = 18;
const NODE_GAP = 32;
const LAYER_GAP = 46;
const PADDING = 24;

/** Wrap label into balanced lines without ever truncating text. */
export function wrapNodeLabel(label: string, maxPerLine = MAX_LINE_CHARS): string[] {
  const chars = [...label];
  if (chars.length <= maxPerLine) return [label];
  const lines: string[] = [];
  for (let i = 0; i < chars.length; i += maxPerLine) {
    lines.push(chars.slice(i, i + maxPerLine).join(''));
  }
  return lines;
}

function estimateLineWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    width += ch.charCodeAt(0) > 0x7f ? 13 : 7.6;
  }
  return width;
}

function nodeBox(node: MermaidNode): { width: number; height: number } {
  const maxChars = node.shape === 'diamond' ? 13 : MAX_LINE_CHARS;
  const lines = wrapNodeLabel(node.label, maxChars);
  const longest = Math.max(...lines.map(estimateLineWidth), 60);
  if (node.shape === 'diamond') {
    const width = Math.max(180, Math.ceil(longest * 1.45 + 52));
    const height = Math.max(72, lines.length * 18 + 46);
    return { width, height };
  }
  const width = Math.max(MIN_NODE_WIDTH, Math.ceil(longest + 38));
  const height = Math.max(46, lines.length * 18 + 24);
  return { width, height };
}

export function layoutFlowchart(chart: MermaidFlowchart): {
  readonly placed: readonly Placed[];
  readonly width: number;
  readonly height: number;
} {
  const layers = layerNodes(chart);
  const vertical = chart.direction === 'TD';
  const layerSizes = layers.map((layer) => {
    const boxes = layer.nodes.map(nodeBox);
    if (vertical) {
      const span = boxes.reduce((sum, box) => sum + box.width, 0) + Math.max(0, boxes.length - 1) * NODE_GAP;
      const thickness = Math.max(...boxes.map((box) => box.height));
      return { span, thickness, boxes };
    }
    const span = boxes.reduce((sum, box) => sum + box.height, 0) + Math.max(0, boxes.length - 1) * NODE_GAP;
    const thickness = Math.max(...boxes.map((box) => box.width));
    return { span, thickness, boxes };
  });

  const maxSpan = Math.max(...layerSizes.map((item) => item.span));
  const placed: Placed[] = [];
  let cursor = PADDING;

  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i]!;
    const size = layerSizes[i]!;
    let innerCursor = PADDING + (maxSpan - size.span) / 2;
    for (let j = 0; j < layer.nodes.length; j += 1) {
      const node = layer.nodes[j]!;
      const box = size.boxes[j]!;
      if (vertical) {
        placed.push({
          node,
          x: Math.round(innerCursor),
          y: Math.round(cursor + (size.thickness - box.height) / 2),
          width: box.width,
          height: box.height,
        });
        innerCursor += box.width + NODE_GAP;
      } else {
        placed.push({
          node,
          x: Math.round(cursor + (size.thickness - box.width) / 2),
          y: Math.round(innerCursor),
          width: box.width,
          height: box.height,
        });
        innerCursor += box.height + NODE_GAP;
      }
    }
    cursor += size.thickness + LAYER_GAP;
  }

  const totalThickness = cursor - LAYER_GAP + PADDING;
  return {
    placed,
    width: Math.round(vertical ? maxSpan + PADDING * 2 : totalThickness),
    height: Math.round(vertical ? totalThickness : maxSpan + PADDING * 2),
  };
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function baseStyleForShape(shape: MermaidNodeShape): string {
  switch (shape) {
    case 'diamond':
      return 'rhombus;whiteSpace=wrap;html=1;';
    case 'circle':
      return 'ellipse;aspect=fixed;whiteSpace=wrap;html=1;';
    case 'doublecircle':
      return 'ellipse;shape=doubleEllipse;aspect=fixed;whiteSpace=wrap;html=1;';
    case 'cylinder':
      return 'shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=12;';
    case 'hexagon':
      return 'shape=hexagon;perimeter=hexagonPerimeter2;whiteSpace=wrap;html=1;fixedSize=1;';
    case 'subroutine':
      return 'shape=process;whiteSpace=wrap;html=1;backgroundOutline=1;';
    case 'trapezoid':
      return 'shape=trapezoid;perimeter=trapezoidPerimeter;whiteSpace=wrap;html=1;fixedSize=1;';
    case 'parallelogram':
      return 'shape=parallelogram;perimeter=parallelogramPerimeter;whiteSpace=wrap;html=1;fixedSize=1;';
    case 'asymmetric':
      return 'shape=step;perimeter=stepPerimeter;whiteSpace=wrap;html=1;fixedSize=1;';
    case 'round':
      return 'rounded=1;whiteSpace=wrap;html=1;arcSize=50;';
    default:
      return 'rounded=1;whiteSpace=wrap;html=1;arcSize=12;';
  }
}

function defaultColorsForShape(shape: MermaidNodeShape): { fill: string; stroke: string } {
  if (shape === 'diamond') return { fill: '#fff2cc', stroke: '#d6b656' };
  if (shape === 'circle' || shape === 'doublecircle' || shape === 'round') {
    return { fill: '#dae8fc', stroke: '#6c8ebf' };
  }
  return { fill: '#f5f5f5', stroke: '#666666' };
}

function drawioStyleFor(node: MermaidNode): string {
  const defaults = defaultColorsForShape(node.shape);
  const fill = node.fillColor ?? defaults.fill;
  const stroke = node.strokeColor ?? defaults.stroke;
  const font = node.fontColor !== undefined ? `fontColor=${node.fontColor};` : '';
  return `${baseStyleForShape(node.shape)}fillColor=${fill};strokeColor=${stroke};${font}`;
}

/**
 * Export a parsed flowchart to `.drawio` XML for external draw.io editing.
 */
export function exportFlowchartDrawioXml(chart: MermaidFlowchart, title = '流程图'): string {
  const { placed, width, height } = layoutFlowchart(chart);
  const cellIdByNode = new Map<string, string>();
  const cells: string[] = [
    '        <mxCell id="0" />',
    '        <mxCell id="1" parent="0" />',
  ];

  placed.forEach((item, index) => {
    const cellId = `n${index + 2}`;
    cellIdByNode.set(item.node.id, cellId);
    cells.push(
      `        <mxCell id="${cellId}" value="${escapeXml(item.node.label)}" style="${drawioStyleFor(item.node)}" vertex="1" parent="1">`,
      `          <mxGeometry x="${item.x}" y="${item.y}" width="${item.width}" height="${item.height}" as="geometry" />`,
      '        </mxCell>',
    );
  });

  let edgeSeq = placed.length + 2;
  for (const edge of chart.edges) {
    const source = cellIdByNode.get(edge.from);
    const target = cellIdByNode.get(edge.to);
    if (source === undefined || target === undefined) continue;
    const base = 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;';
    const linePart = edge.kind === 'dotted' ? 'dashed=1;' : edge.kind === 'thick' ? 'strokeWidth=2;' : '';
    const arrowPart = `${edge.hasArrowStart ? 'startArrow=classic;startFill=1;' : ''}${edge.hasArrowEnd === false ? 'endArrow=none;' : ''}`;
    const style = `${base}${linePart}${arrowPart}`;
    cells.push(
      `        <mxCell id="e${edgeSeq++}" value="${escapeXml(edge.label ?? '')}" style="${style}" edge="1" parent="1" source="${source}" target="${target}">`,
      '          <mxGeometry relative="1" as="geometry" />',
      '        </mxCell>',
    );
  }

  return [
    '<mxfile host="praxis-kaiwu">',
    `  <diagram id="flowchart" name="${escapeXml(title)}">`,
    `    <mxGraphModel dx="${width}" dy="${height}" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${Math.max(827, width + 40)}" pageHeight="${Math.max(1169, height + 40)}">`,
    '      <root>',
    ...cells,
    '      </root>',
    '    </mxGraphModel>',
    '  </diagram>',
    '</mxfile>',
    '',
  ].join('\n');
}
