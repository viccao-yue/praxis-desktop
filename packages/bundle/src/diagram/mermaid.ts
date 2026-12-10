/**
 * Mermaid flowchart parser, layered layout, and .drawio XML exporter.
 *
 * Pure string & geometry processing with zero DOM dependencies so it runs
 * identically in Node (server RT validation & unit tests) and browser (client
 * inline SVG rendering & export).
 */

import { renderMermaidSVG } from 'beautiful-mermaid';

export interface MermaidBlock {
  readonly source: string;
  readonly ordinal: number;
}

export interface MermaidNode {
  readonly id: string;
  readonly label: string;
  readonly shape: 'box' | 'round' | 'diamond' | 'circle';
}

export interface MermaidEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly kind: 'solid' | 'dotted' | 'thick';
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
const NODE_DEF = /^([A-Za-z_][\w-]*|[^\x00-\x7f][\w-]*)\s*(?:(\[\[|\{\{|\(\[|\(\(|\[|\(|\{)([\s\S]*?)(\]\]|\}\}|\]\)|\)\)|\]|\)|\}))?$/;

function cleanLabel(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback;
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  value = value.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
  return value === '' ? fallback : value;
}

function shapeOf(open: string | undefined, close: string | undefined): MermaidNode['shape'] {
  if (open === '{' || close === '}' || open === '{{' || close === '}}') return 'diamond';
  if (open === '((' || close === '))') return 'circle';
  if (open === '(' || close === ')' || open === '([' || close === '])') return 'round';
  return 'box';
}

interface EdgeToken {
  readonly nodeText: string;
  readonly arrowKind?: MermaidEdge['kind'];
  readonly edgeLabel?: string;
}

/**
 * Split a flowchart edge line while respecting bracket/quote depth.
 * Supports `-->`, `-.->`, `==>`, `---|label|`, `-->|label|`, and `-- label -->`.
 */
function tokenizeEdgeLine(line: string): EdgeToken[] | null {
  const tokens: EdgeToken[] = [];
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  let current = '';
  let i = 0;

  const pushArrow = (kind: MermaidEdge['kind'], label: string | undefined): void => {
    const prev = tokens[tokens.length - 1];
    if (prev !== undefined) {
      tokens[tokens.length - 1] = {
        ...prev,
        arrowKind: kind,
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

      // Inline edge labels: `-- text -->`, `-. text .->`, `== text ==>`
      const inlineMatch =
        /^(?:--\s+([^\n]+?)\s+-{2,}>|-\.\s+([^\n]+?)\s+\.->|==\s+([^\n]+?)\s+={2,}>)/.exec(rest);
      if (inlineMatch !== null) {
        const nodeText = current.trim();
        if (nodeText === '') return null;
        tokens.push({ nodeText });
        const kind: MermaidEdge['kind'] = rest.startsWith('-.')
          ? 'dotted'
          : rest.startsWith('==')
            ? 'thick'
            : 'solid';
        const label = cleanLabel(inlineMatch[1] ?? inlineMatch[2] ?? inlineMatch[3], '');
        pushArrow(kind, label);
        current = '';
        i += inlineMatch[0].length;
        continue;
      }

      // Standard arrows, optionally followed by |label|
      const arrowMatch = /^(-{2,}>|-\.->|==>|---|-\.-|==|--x|--o)(?:\s*\|([^|]*)\|)?/.exec(rest);
      if (arrowMatch !== null) {
        const nodeText = current.trim();
        if (nodeText === '') return null;
        tokens.push({ nodeText });
        const arrow = arrowMatch[1]!;
        const kind: MermaidEdge['kind'] = arrow.startsWith('-.')
          ? 'dotted'
          : arrow.startsWith('==')
            ? 'thick'
            : 'solid';
        const label = arrowMatch[2] !== undefined ? cleanLabel(arrowMatch[2], '') : undefined;
        pushArrow(kind, label);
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
  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmed = rawLines[i]!.trim().replace(/;$/, '').trim();
    if (trimmed !== '' && !trimmed.startsWith('%%')) {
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

  const remember = (id: string, label: string, shape: MermaidNode['shape']): void => {
    const existing = nodes.get(id);
    if (existing === undefined) nodes.set(id, { id, label, shape });
    else if (existing.label === id && label !== id) nodes.set(id, { ...existing, label });
  };

  for (const { text: line, lineNo } of lines.slice(1)) {
    if (/^(classDef|class|style|linkStyle|click|subgraph|end)\b/i.test(line)) {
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

    if (tokens.length === 1) {
      const parsed = NODE_DEF.exec(tokens[0]!.nodeText);
      if (parsed === null) {
        return {
          ok: false,
          line: lineNo,
          error: `第 ${lineNo} 行无法解析节点 "${tokens[0]!.nodeText}"。节点 ID 需为字母/数字/下划线/中文，标签请放在 ["..."] 中。`,
        };
      }
      remember(parsed[1]!, cleanLabel(parsed[3], parsed[1]!), shapeOf(parsed[2], parsed[4]));
      continue;
    }

    let previousId: string | undefined;
    let pendingKind: MermaidEdge['kind'] = 'solid';
    let pendingLabel: string | undefined;

    for (const token of tokens) {
      const parsed = NODE_DEF.exec(token.nodeText);
      if (parsed === null) {
        return {
          ok: false,
          line: lineNo,
          error: `第 ${lineNo} 行无法解析节点 "${token.nodeText}"。若节点文本含特殊符号，请用双引号包裹，如 A["文本(说明)"]。`,
        };
      }
      const id = parsed[1]!;
      remember(id, cleanLabel(parsed[3], id), shapeOf(parsed[2], parsed[4]));
      if (previousId !== undefined) {
        edges.push({
          from: previousId,
          to: id,
          kind: pendingKind,
          ...(pendingLabel === undefined || pendingLabel === '' ? {} : { label: pendingLabel }),
        });
      }
      previousId = id;
      pendingKind = token.arrowKind ?? 'solid';
      pendingLabel = token.edgeLabel;
    }
  }

  if (nodes.size === 0 || edges.length === 0) {
    return {
      ok: false,
      error: '流程图至少需要 2 个节点和 1 条连线（如 A["开始"] --> B["结束"]）。',
    };
  }

  return { ok: true, chart: { direction, nodes: [...nodes.values()], edges } };
}

export function parseFlowchart(source: string): MermaidFlowchart | null {
  const result = parseFlowchartWithError(source);
  return result.ok ? result.chart : null;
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

function drawioStyleFor(shape: MermaidNode['shape']): string {
  if (shape === 'diamond') return 'rhombus;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;';
  if (shape === 'circle') return 'ellipse;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;';
  if (shape === 'round') return 'rounded=1;whiteSpace=wrap;html=1;arcSize=50;fillColor=#dae8fc;strokeColor=#6c8ebf;';
  return 'rounded=1;whiteSpace=wrap;html=1;arcSize=12;fillColor=#f5f5f5;strokeColor=#666666;';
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
      `        <mxCell id="${cellId}" value="${escapeXml(item.node.label)}" style="${drawioStyleFor(item.node.shape)}" vertex="1" parent="1">`,
      `          <mxGeometry x="${item.x}" y="${item.y}" width="${item.width}" height="${item.height}" as="geometry" />`,
      '        </mxCell>',
    );
  });

  let edgeSeq = placed.length + 2;
  for (const edge of chart.edges) {
    const source = cellIdByNode.get(edge.from);
    const target = cellIdByNode.get(edge.to);
    if (source === undefined || target === undefined) continue;
    const style =
      edge.kind === 'dotted'
        ? 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;dashed=1;'
        : edge.kind === 'thick'
          ? 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;strokeWidth=2;'
          : 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;';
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
