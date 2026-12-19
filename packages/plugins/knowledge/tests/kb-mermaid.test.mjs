// Test isolation: this file does not boot the service, but stay consistent with the rest.
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractMermaidBlocks, layerNodes, layoutFlowchart, parseFlowchart } from '../dist/client/mermaid.js';

/**
 * 流程图解析与分层（M2 优化四 / §8 单测）。
 *
 * 解析器是「宁可不出图，也不出错图」的：只认 flowchart/graph 子集，其余一律
 * 返回 null，由组件优雅回退到原始代码块。
 */

test('extractMermaidBlocks 只认 mermaid 围栏，按出现顺序编号', () => {
  const text = [
    '先给结论。',
    '```mermaid',
    'flowchart TD',
    '  A[开始] --> B[结束]',
    '```',
    '中间夹一段普通代码：',
    '```js',
    'console.log(1)',
    '```',
    '```mermaid',
    'flowchart LR',
    '  X[甲] --> Y[乙]',
    '```',
  ].join('\n');
  const blocks = extractMermaidBlocks(text);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].ordinal, 0);
  assert.match(blocks[0].source, /flowchart TD/);
  assert.equal(blocks[1].ordinal, 1);
  assert.match(blocks[1].source, /flowchart LR/);
});

test('extractMermaidBlocks 对未闭合围栏按「到文末」处理', () => {
  const blocks = extractMermaidBlocks('```mermaid\nflowchart TD\n  A[开始] --> B[结束]\n');
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].source, /B\[结束\]/);
});

test('parseFlowchart 解析方向、节点与带标签的边', () => {
  const chart = parseFlowchart([
    'flowchart TD',
    '  A["受理申请"] --> B{材料齐全?}',
    '  B -->|是| C[进入审批]',
    '  B -->|否| D[退回补正]',
    '  C --> E((办结))',
  ].join('\n'));
  assert.ok(chart);
  assert.equal(chart.direction, 'TD');
  assert.deepEqual(chart.nodes.map((node) => node.id), ['A', 'B', 'C', 'D', 'E']);
  assert.equal(chart.nodes.find((node) => node.id === 'A')?.label, '受理申请');
  assert.equal(chart.nodes.find((node) => node.id === 'B')?.shape, 'diamond');
  assert.equal(chart.nodes.find((node) => node.id === 'E')?.shape, 'circle');
  assert.equal(chart.edges.length, 4);
  assert.equal(chart.edges[1].label, '是');
  assert.equal(chart.edges[2].label, '否');
});

test('parseFlowchart 支持链式箭头与 LR 方向', () => {
  const chart = parseFlowchart('graph LR\n  A --> B --> C');
  assert.ok(chart);
  assert.equal(chart.direction, 'LR');
  assert.deepEqual(chart.edges.map((edge) => `${edge.from}->${edge.to}`), ['A->B', 'B->C']);
});

test('parseFlowchart 对其他图表类型返回 null（不猜）', () => {
  assert.equal(parseFlowchart('sequenceDiagram\n  A->>B: 你好'), null);
  assert.equal(parseFlowchart('pie title 占比\n  "甲" : 60'), null);
  assert.equal(parseFlowchart('mindmap\n  root'), null);
});

test('parseFlowchart 对畸形输入返回 null 而不是抛错', () => {
  assert.equal(parseFlowchart(''), null);
  assert.equal(parseFlowchart('flowchart TD\n  -->  -->'), null);
  assert.equal(parseFlowchart('flowchart TD\n  A[开始]'), null, '只有孤立节点不算图');
  assert.equal(parseFlowchart('flowchart TD\n  A --> '), null);
});

test('parseFlowchart 跳过 classDef/style 等样式声明，不影响结构', () => {
  const chart = parseFlowchart([
    'flowchart TD',
    '  classDef warn fill:#fee',
    '  style A fill:#fff',
    '  A[开始] --> B[结束]',
  ].join('\n'));
  assert.ok(chart);
  assert.deepEqual(chart.nodes.map((node) => node.id), ['A', 'B']);
});

test('layerNodes 按最长前驱路径分层，环不会死循环', () => {
  const chart = parseFlowchart([
    'flowchart TD',
    '  A --> B',
    '  B --> C',
    '  A --> C',
    '  C --> A',
  ].join('\n'));
  assert.ok(chart);
  const layers = layerNodes(chart);
  assert.ok(layers.length >= 2, '至少有起点层与后继层');
  const flat = layers.flatMap((layer) => layer.nodes.map((node) => node.id));
  assert.deepEqual([...flat].sort(), ['A', 'B', 'C'], '每个节点恰好出现一次');
});

test('layoutFlowchart 给出不重叠的盒子与正数画布尺寸', () => {
  const chart = parseFlowchart([
    'flowchart TD',
    '  A[开始] --> B{判断}',
    '  B -->|是| C[办结]',
    '  B -->|否| D[退回]',
  ].join('\n'));
  assert.ok(chart);
  const { placed, width, height } = layoutFlowchart(chart);
  assert.equal(placed.length, chart.nodes.length);
  assert.ok(width > 0 && height > 0);
  // 同层节点不重叠：任意两个盒子的矩形不相交。
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      const left = placed[i];
      const right = placed[j];
      const overlap = left.x < right.x + right.width && right.x < left.x + left.width
        && left.y < right.y + right.height && right.y < left.y + left.height;
      assert.equal(overlap, false, `${left.node.id} 与 ${right.node.id} 不应重叠`);
    }
  }
});
