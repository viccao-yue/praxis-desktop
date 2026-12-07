/**
 * 回答里 ```mermaid 流程图块的提取与解析（M2 优化四）。
 *
 * 为什么自己解析而不是引 `mermaid`：本插件的客户端产物是一个 Loader bundle，
 * 没有动态 import 可用的代码分割；把整包 mermaid（数 MB）塞进去会让每一次
 * 打开知识库都为一张可能不存在的图付代价。这里只认最常见的 `flowchart` /
 * `graph` 子集——方向、节点（方框/圆角/判断菱形）、带标签的箭头；**其余语法一律
 * 返回 `null`**，由调用方优雅回退（正文里的原始代码块照常显示，不出现红字报错）。
 *
 * 复杂度换来的稳定性：解析只做字符串处理、没有任何 DOM 依赖，因此可以在 Node 里
 * 直接单测（见 `tests/kb-mermaid.test.mjs`）。
 */

/** 一段 mermaid 代码块（未解析的源码 + 它在正文里的出现序号）。 */
export interface MermaidBlock {
  readonly source: string;
  readonly ordinal: number;
}

/** 解析出来的一个节点。 */
export interface MermaidNode {
  readonly id: string;
  readonly label: string;
  /** box=方框，round=圆角，diamond=判断菱形，circle=圆形。 */
  readonly shape: 'box' | 'round' | 'diamond' | 'circle';
}

/** 解析出来的一条边。 */
export interface MermaidEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  /** 虚线/粗线仍画实线，但保留类型以便将来区分线型。 */
  readonly kind: 'solid' | 'dotted' | 'thick';
}

export interface MermaidFlowchart {
  readonly direction: 'TD' | 'LR';
  readonly nodes: readonly MermaidNode[];
  readonly edges: readonly MermaidEdge[];
}

/**
 * 抽出正文里所有 ```mermaid 代码块。
 *
 * 只认带 `mermaid` 语言标记的围栏；未闭合的围栏按「到文末为止」处理（模型输出
 * 被截断时仍然能画出前半张图，好过整张丢掉）。
 *
 * @param text 回答正文。
 * @returns 代码块列表，按出现顺序编号；没有则空数组。
 */
export function extractMermaidBlocks(text: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = [];
  const fence = /```mermaid[ \t]*\r?\n([\s\S]*?)(?:```|$)/gi;
  for (const match of text.matchAll(fence)) {
    const source = (match[1] ?? '').trim();
    if (source !== '') blocks.push({ source, ordinal: blocks.length });
  }
  return blocks;
}

const DIRECTIVE = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)?\s*$/i;

/** Mermaid 的边语法：实线/虚线/粗线箭头，以及无箭头的连线。 */
const ARROW = /(-{2,}>|-\.->|==>|---|-\.-|==-|--x|--o)/;

/** 节点声明：`A["文本"]` / `B{判断}` / `C(圆角)` / `D((圆))` / 裸 id。 */
const NODE_DEF = /^([A-Za-z_][\w-]*|[^\x00-\x7f][\w-]*)\s*(?:(\[\[|\{\{|\(\(|\[|\(|\{)([\s\S]*?)(\]\]|\}\}|\)\)|\]|\)|\}))?$/;

/** 去掉节点文本两侧的引号与 <br>；不解释 mermaid 的富文本语法。 */
function cleanLabel(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback;
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  value = value.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
  return value === '' ? fallback : value;
}

/** 形状判定：按开闭符号决定渲染样式。 */
function shapeOf(open: string | undefined, close: string | undefined): MermaidNode['shape'] {
  if (open === '{' || close === '}') return 'diamond';
  if (open === '((' || close === '))') return 'circle';
  if (open === '(' || close === ')') return 'round';
  return 'box';
}

/**
 * 解析一张 `flowchart`/`graph` 图。
 *
 * 支持：方向（TD/TB/LR/RL/BT）、节点四种形状、链式箭头 `A --> B --> C`、
 * 带标签箭头 `A -->|是| B`、以及 `A["文本"]` 形式的显式标签。
 * 不支持（返回 `null`，由调用方回退）：其他图表类型、子图、样式/class 声明、
 * 用 `;` 写在同一行的多条独立语句之外的花哨写法。**宁可不出图，也不出错图。**
 *
 * @param source 代码块源码。
 * @returns 解析结果，或 `null`（语法不支持/不合法）。
 */
export function parseFlowchart(source: string): MermaidFlowchart | null {
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('%%'));
  if (lines.length === 0) return null;
  const directive = DIRECTIVE.exec(lines[0] ?? '');
  if (directive === null) return null;
  const rawDirection = (directive[1] ?? 'TD').toUpperCase();
  const direction: MermaidFlowchart['direction'] = rawDirection === 'LR' || rawDirection === 'RL' ? 'LR' : 'TD';

  const nodes = new Map<string, MermaidNode>();
  const edges: MermaidEdge[] = [];

  const remember = (id: string, label: string, shape: MermaidNode['shape']): void => {
    const existing = nodes.get(id);
    // 后出现的声明只补标签，不改已经确定的形状（同 id 在两处出现是常见写法）。
    if (existing === undefined) nodes.set(id, { id, label, shape });
    else if (existing.label === id && label !== id) nodes.set(id, { ...existing, label });
  };

  for (const line of lines.slice(1)) {
    // 样式/交互声明不属于图形结构，跳过而不是判定为非法。
    if (/^(classDef|class|style|linkStyle|click|subgraph|end)\b/.test(line)) {
      if (line === 'end') continue;
      continue;
    }
    const segments = line.split(ARROW);
    if (segments.length === 1) {
      // 单节点声明行（`A["孤立节点"]`）。
      const parsed = NODE_DEF.exec(line);
      if (parsed === null) return null;
      remember(parsed[1]!, cleanLabel(parsed[3], parsed[1]!), shapeOf(parsed[2], parsed[4]));
      continue;
    }
    let pendingLabel: string | undefined;
    let previousId: string | undefined;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = (segments[index] ?? '').trim();
      if (index % 2 === 1) {
        const arrow = segment;
        const kind: MermaidEdge['kind'] = arrow.startsWith('-.') ? 'dotted' : arrow.startsWith('==') ? 'thick' : 'solid';
        pendingLabel = undefined;
        // 边标签在下一段的 `|...|` 前缀里。
        const next = (segments[index + 1] ?? '').trim();
        const labelled = /^\|([^|]*)\|/.exec(next);
        if (labelled !== null) {
          pendingLabel = cleanLabel(labelled[1], '');
          segments[index + 1] = next.slice(labelled[0].length).trim();
        }
        void kind;
        continue;
      }
      if (segment === '') return null;
      const parsed = NODE_DEF.exec(segment);
      if (parsed === null) return null;
      const id = parsed[1]!;
      remember(id, cleanLabel(parsed[3], id), shapeOf(parsed[2], parsed[4]));
      if (previousId !== undefined) {
        edges.push({
          from: previousId,
          to: id,
          kind: /-\.-/.test((segments[index - 1] ?? '').trim()) ? 'dotted' : (segments[index - 1] ?? '').trim().startsWith('==') ? 'thick' : 'solid',
          ...(pendingLabel === undefined || pendingLabel === '' ? {} : { label: pendingLabel }),
        });
      }
      previousId = id;
      pendingLabel = undefined;
    }
  }
  if (nodes.size === 0) return null;
  // 没有任何边的单节点图没有信息量，按「没有图」处理（回退到原始代码块）。
  if (edges.length === 0) return null;
  return { direction, nodes: [...nodes.values()], edges };
}

/** 一层里的节点（分层布局用）。 */
export interface MermaidLayer {
  readonly nodes: readonly MermaidNode[];
}

/**
 * 分层：按最长前驱路径把节点分到列/行。
 *
 * 只用于画图，不追求 mermaid 的交叉最小化——目标是「一眼看清走向」。
 * 环形（A→B→A）会被截断在最深一层，不会死循环。
 *
 * @param chart 解析结果。
 * @returns 每层的节点；层内保持声明顺序。
 */
export function layerNodes(chart: MermaidFlowchart): MermaidLayer[] {
  const order = new Map<string, number>(chart.nodes.map((node, index) => [node.id, index]));
  const depth = new Map<string, number>(chart.nodes.map((node) => [node.id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of chart.edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge.to);
    outgoing.set(edge.from, list);
  }
  // 松弛 |V| 次：足以收敛任何无环图，环在这里被硬性截断。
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
    .map(([, bucket]) => ({ nodes: bucket.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0)) }));
}

/** 一个已经排好位置的节点盒子（SVG 用户单位）。 */
export interface Placed {
  readonly node: MermaidNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 节点盒子的排版常量（SVG 用户单位，渲染时整体缩放）。 */
const NODE_WIDTH = 168;
const NODE_HEIGHT = 44;
const NODE_GAP = 26;
const LAYER_GAP = 34;
const PADDING = 16;
const DIAMOND_HEIGHT = 54;

function nodeBox(node: MermaidNode): { width: number; height: number } {
  return { width: NODE_WIDTH, height: node.shape === 'diamond' ? DIAMOND_HEIGHT : NODE_HEIGHT };
}

/**
 * 布局：按层排布，层内居中。
 *
 * `direction: 'TD'` 层沿 Y 轴堆叠、层内沿 X 轴排开；`'LR'` 反过来。坐标是 SVG
 * 用户单位，外层用 `viewBox` 自适应容器宽度，因此不需要测量 DOM——这也是它能在
 * Node 单测里断言「盒子不重叠」的原因。
 *
 * @param chart 解析结果。
 * @returns 每个节点的位置与整体画布尺寸。
 */
export function layoutFlowchart(chart: MermaidFlowchart): { placed: Placed[]; width: number; height: number } {
  const layers = layerNodes(chart);
  const vertical = chart.direction === 'TD';
  const widest = layers.reduce((max, layer) => Math.max(max, layer.nodes.length), 1);
  const placed: Placed[] = [];

  let mainOffset = PADDING;
  for (const layer of layers) {
    const crossExtent = vertical
      ? widest * (NODE_WIDTH + NODE_GAP) - NODE_GAP
      : widest * (NODE_HEIGHT + NODE_GAP) - NODE_GAP;
    const crossTotal = layer.nodes.reduce(
      (sum, node, index) => sum + (vertical ? nodeBox(node).width : nodeBox(node).height) + (index === 0 ? 0 : NODE_GAP),
      0,
    );
    let crossOffset = PADDING + Math.max(0, (crossExtent - crossTotal) / 2);
    let layerThickness = 0;
    for (const node of layer.nodes) {
      layerThickness = Math.max(layerThickness, vertical ? nodeBox(node).height : nodeBox(node).width);
    }
    for (const node of layer.nodes) {
      const size = nodeBox(node);
      if (vertical) {
        placed.push({ node, x: crossOffset, y: mainOffset, width: size.width, height: size.height });
        crossOffset += size.width + NODE_GAP;
      } else {
        placed.push({ node, x: mainOffset, y: crossOffset, width: size.width, height: size.height });
        crossOffset += size.height + NODE_GAP;
      }
    }
    mainOffset += layerThickness + LAYER_GAP;
  }

  const layerCount = Math.max(1, layers.length);
  const width = vertical
    ? PADDING * 2 + widest * (NODE_WIDTH + NODE_GAP) - NODE_GAP
    : PADDING * 2 + layerCount * (NODE_WIDTH + LAYER_GAP) - LAYER_GAP;
  const height = vertical
    ? PADDING * 2 + layerCount * (NODE_HEIGHT + LAYER_GAP) - LAYER_GAP
    : PADDING * 2 + widest * (NODE_HEIGHT + NODE_GAP) - NODE_GAP;
  return {
    placed,
    width: Math.max(width, 260),
    height: Math.max(height, 120),
  };
}
