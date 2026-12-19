// Test isolation: the knowledge store root defaults to DSH_HOME/knowledge; every test
// file gets its own (this file does not boot the service, but stay consistent).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { citedIndices, splitSources, turnSourceView } from '../dist/client/KnowledgeTurnSources.js';

/**
 * 来源框与正文 `[n]` 的对齐（M2 优化三 / §8 单测）。
 *
 * 这三条纯函数是「正文引 [1][2]、底部却堆 8 条」这个老问题的全部修法：
 * `citedIndices` 只认正文实际出现的编号，`splitSources` 把其余折进折叠区，
 * `turnSourceView` 把「来源」与「正文」两路数据合起来算一次。
 */

test('citedIndices 只收正文实际出现的 [n]，按出现顺序去重', () => {
  assert.deepEqual(citedIndices('结论一[2]，结论二[1]，再补一句[2]。'), [2, 1]);
  assert.deepEqual(citedIndices('并列引用[1][3]与[3][4]'), [1, 3, 4]);
  assert.deepEqual(citedIndices('没有任何引用的一段话。'), []);
});

test('citedIndices 不会被 Markdown 链接、代码块或其他方括号误触发', () => {
  // 链接文本里是文字不是数字；[n] 形式以外一律不认。
  assert.deepEqual(citedIndices('见 [文档](https://example.com/1) 与 [abc] 与 []'), []);
  // 数字但不在方括号里（如「第1条」）不算引用。
  assert.deepEqual(citedIndices('第1条、第2款都没有方括号'), []);
  // 0 与超长数字不认；1–999 认。
  assert.deepEqual(citedIndices('[0][1000][7]'), [7]);
});

test('splitSources 按正文顺序给出已引用，其余进折叠区', () => {
  const sources = [
    { index: 1, document_name: '甲.md', chunk_id: 'c1' },
    { index: 2, document_name: '乙.md', chunk_id: 'c2' },
    { index: 3, document_name: '丙.md', chunk_id: 'c3' },
  ];
  const { cited, other } = splitSources(sources, [3, 1]);
  assert.deepEqual(cited.map((source) => source.index), [3, 1], '顺序跟随正文，而不是来源编号');
  assert.deepEqual(other.map((source) => source.index), [2]);
});

test('splitSources 丢弃正文引了但来源里没有的编号（不凭空造条目）', () => {
  const sources = [{ index: 1, document_name: '甲.md', chunk_id: 'c1' }];
  const { cited, other } = splitSources(sources, [1, 7]);
  assert.deepEqual(cited.map((source) => source.index), [1]);
  assert.deepEqual(other, []);
});

test('splitSources 在没有正文引用时把全部来源归入折叠区', () => {
  const sources = [
    { index: 1, document_name: '甲.md', chunk_id: 'c1' },
    { index: 2, document_name: '乙.md', chunk_id: 'c2' },
  ];
  const { cited, other } = splitSources(sources, []);
  assert.deepEqual(cited, []);
  assert.deepEqual(other.map((source) => source.index), [1, 2]);
});

/** 最小快照桩：只实现来源框真正读的两处（locations.getTurn / nodes.get）。 */
function snapshotOf(nodes) {
  const byKey = new Map(nodes.map((node, index) => [`n${index}`, node]));
  return {
    locations: { getTurn: () => [...byKey.keys()] },
    nodes: { get: (key) => byKey.get(key) },
  };
}

const toolNode = (name, sources) => ({
  kind: 'tool-call',
  data: {
    root: {
      kind: 'tool-result',
      call: { name },
      meta: { count: sources.length, truncated: false, numbering: 'turn', sources },
    },
  },
});

const assistantNode = (text) => ({ kind: 'assistant', data: { status: 'settled', blocks: [{ kind: 'text', text }] } });

test('turnSourceView 把正文引用与来源拼起来：先已引用，后折叠', () => {
  const snapshot = snapshotOf([
    toolNode('kb_search', [
      { index: 1, document_name: '甲.md', chunk_id: 'c1', kb_id: 'kb-1', document_id: 'doc-1' },
      { index: 2, document_name: '乙.md', chunk_id: 'c2', kb_id: 'kb-1', document_id: 'doc-2' },
      { index: 3, document_name: '丙.md', chunk_id: 'c3', kb_id: 'kb-1', document_id: 'doc-3' },
    ]),
    assistantNode('第一点[2]，第二点[1]。'),
  ]);
  const view = turnSourceView(snapshot, 1);
  assert.deepEqual(view.all.map((source) => source.index), [1, 2, 3]);
  assert.deepEqual(view.cited.map((source) => source.index), [2, 1], '顺序跟随正文');
  assert.deepEqual(view.other.map((source) => source.index), [3]);
});

test('turnSourceView 保留 kb_id/document_id，页面才能直连原件', () => {
  const snapshot = snapshotOf([
    toolNode('kb_ask', [
      { index: 1, document_name: '甲.md', chunk_id: 'c1', kb_id: 'kb-9', document_id: 'doc-9' },
    ]),
    assistantNode('只有一句[1]。'),
  ]);
  const view = turnSourceView(snapshot, 1);
  assert.equal(view.cited[0].kb_id, 'kb-9');
  assert.equal(view.cited[0].document_id, 'doc-9');
});

test('turnSourceView 在没有任何知识库工具结果时给出空视图', () => {
  const snapshot = snapshotOf([assistantNode('普通回答，没有检索[1]。')]);
  const view = turnSourceView(snapshot, 1);
  assert.deepEqual(view.all, []);
  assert.deepEqual(view.cited, []);
  assert.deepEqual(view.other, []);
});

test('turnSourceView 忽略形状不符的工具 meta，不把来源框打崩', () => {
  const snapshot = snapshotOf([
    { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'kb_search' }, meta: { nope: true } } } },
    { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'bash' }, meta: { count: 1, sources: [] } } } },
    toolNode('kb_search', [{ index: 1, document_name: '甲.md', chunk_id: 'c1' }]),
    assistantNode('引用[1]。'),
  ]);
  const view = turnSourceView(snapshot, 1);
  assert.deepEqual(view.all.map((source) => source.index), [1]);
  assert.deepEqual(view.cited.map((source) => source.index), [1]);
});
