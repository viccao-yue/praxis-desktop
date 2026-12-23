process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSourceMeta, turnSourceView } from '../dist/client/KnowledgeTurnSources.js';

function snapshotOf(nodes) {
  const byKey = new Map(nodes.map((node, index) => [`n${index}`, node]));
  return {
    locations: { getTurn: () => [...byKey.keys()] },
    nodes: { get: (key) => byKey.get(key) },
  };
}

const toolNodeV2 = (name, candidates) => ({
  kind: 'tool-call',
  data: {
    root: {
      kind: 'tool-result',
      call: { name },
      meta: { version: 2, count: candidates.length, truncated: false, candidates, sources: candidates },
    },
  },
});

const toolNodeLegacy = (name, sources) => ({
  kind: 'tool-call',
  data: {
    root: {
      kind: 'tool-result',
      call: { name },
      meta: { count: sources.length, truncated: false, sources },
    },
  },
});

const assistantNode = (text) => ({ kind: 'assistant', data: { status: 'settled', blocks: [{ kind: 'text', text }] } });

test('readSourceMeta 安全解析 v2 候选与历史 sources，忽略非法形状', () => {
  assert.equal(readSourceMeta({ nope: true }), null);
  const v2 = readSourceMeta({
    version: 2,
    count: 1,
    truncated: false,
    candidates: [{ handle: 'r1', document_name: '甲.md', chunk_id: 'c1', kb_id: 'kb-1', document_id: 'doc-1' }],
    sources: [{ handle: 'r1', document_name: '甲.md', chunk_id: 'c1', kb_id: 'kb-1', document_id: 'doc-1' }],
  });
  assert.equal(v2.version, 2);
  assert.equal(v2.candidates[0].handle, 'r1');
});

test('v2 轮次在有 compiled 记录时直接展示权威 1..m，未引用候选不带主编号', () => {
  const candidates = [
    { handle: 'r1', document_name: '甲.md', chunk_id: 'c1', kb_id: 'kb-1', document_id: 'doc-1', score: 0.9 },
    { handle: 'r2', document_name: '乙.md', chunk_id: 'c2', kb_id: 'kb-1', document_id: 'doc-2', score: 0.8 },
    { handle: 'r3', document_name: '丙.md', chunk_id: 'c3', kb_id: 'kb-1', document_id: 'doc-3', score: 0.7 },
  ];
  const snapshot = snapshotOf([toolNodeV2('kb_search', candidates), assistantNode('第一点[1]，第二点[2]。')]);
  const compiled = {
    version: 2,
    sessionId: 's1',
    turn: 1,
    compiledAt: '2026-12-23T00:00:00.000Z',
    sources: [
      { ...candidates[1], index: 1 },
      { ...candidates[0], index: 2 },
    ],
    unusedCandidates: [candidates[2]],
    invalidHandles: [],
  };
  const view = turnSourceView(snapshot, 1, compiled);
  assert.equal(view.mode, 'compiled');
  assert.deepEqual(view.cited.map((s) => [s.index, s.document_name]), [
    [1, '乙.md'],
    [2, '甲.md'],
  ]);
  assert.deepEqual(view.other.map((s) => [s.index, s.document_name]), [[undefined, '丙.md']]);
});

test('v2 轮次在 compiled 尚未加载时把全部候选放进未编号折叠区', () => {
  const candidates = [
    { handle: 'r1', document_name: '甲.md', chunk_id: 'c1' },
    { handle: 'r2', document_name: '乙.md', chunk_id: 'c2' },
  ];
  const snapshot = snapshotOf([toolNodeV2('kb_search', candidates), assistantNode('回答')]);
  const view = turnSourceView(snapshot, 1);
  assert.equal(view.mode, 'compiled');
  assert.deepEqual(view.cited, []);
  assert.equal(view.other.length, 2);
  assert.ok(view.other.every((item) => item.index === undefined));
});

test('历史老会话（无 version: 2）只读安全回放并按原 index 排序', () => {
  const snapshot = snapshotOf([
    toolNodeLegacy('kb_ask', [
      { index: 3, document_name: '丙.md', chunk_id: 'c3', kb_id: 'kb-9', document_id: 'doc-9' },
      { index: 1, document_name: '甲.md', chunk_id: 'c1', kb_id: 'kb-9', document_id: 'doc-1' },
    ]),
    assistantNode('旧回答[1][3]。'),
  ]);
  const view = turnSourceView(snapshot, 1);
  assert.equal(view.mode, 'legacy');
  assert.deepEqual(view.cited.map((s) => s.index), [1, 3]);
  assert.equal(view.cited[0].kb_id, 'kb-9');
});

test('没有知识库工具结果时给出空视图，忽略非法 meta', () => {
  const empty = turnSourceView(snapshotOf([assistantNode('普通回答[1]。')]), 1);
  assert.equal(empty.searched, false);
  assert.deepEqual(empty.cited, []);
  assert.deepEqual(empty.other, []);

  const malformed = turnSourceView(snapshotOf([
    { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'kb_search' }, meta: { nope: true } } } },
    { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'bash' }, meta: { count: 1, sources: [] } } } },
    toolNodeLegacy('kb_search', [{ index: 1, document_name: '甲.md', chunk_id: 'c1' }]),
    assistantNode('引用[1]。'),
  ]), 1);
  assert.deepEqual(malformed.cited.map((s) => s.index), [1]);
});
