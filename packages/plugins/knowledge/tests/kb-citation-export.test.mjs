process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  answerExportName,
  buildCitationAppendix,
  citationLine,
  composeAnswerWithSources,
  flattenLocation,
  invalidHandleNotice,
  turnSourceView,
} from '../dist/client/KnowledgeTurnSources.js';

const require_ = createRequire(import.meta.url);
const { renderToStaticMarkup } = require_('react-dom/server');
const React = require_('react');
const { KnowledgeAssistantActions, KnowledgeTurnSources } = await import('../dist/client/KnowledgeTurnSources.js');

const source = (index, document_name, extra = {}) => ({ index, document_name, chunk_id: `c${index}`, ...extra });

test('尾注按编号升序、一行一条，位置用中文逗号连接', () => {
  const appendix = buildCitationAppendix([
    source(2, '防疫细则.docx'),
    source(1, '预案.md', { location: '第 3 片段' }),
  ]);
  assert.equal(appendix, ['参考来源', '[1] 预案.md，第 3 片段', '[2] 防疫细则.docx'].join('\n'));
});

test('没有位置字段时只写文件名，不留空逗号', () => {
  assert.equal(citationLine(source(4, '预案.md')), '[4] 预案.md');
  assert.equal(citationLine(source(4, '预案.md', { location: '   ' })), '[4] 预案.md');
});

test('位置字段是标题面包屑：剥掉 #、多行拍平成一行', () => {
  assert.equal(flattenLocation('# 第三章 应急响应\n## 3.1 预案启动'), '第三章 应急响应 › 3.1 预案启动');
  assert.equal(flattenLocation('#\n\n'), '');
  assert.equal(flattenLocation(undefined), '');
});

test('零引用零无效句柄：不附尾注', () => {
  assert.equal(buildCitationAppendix([], []), '');
  const text = '一句没有任何引用的回答。';
  assert.equal(composeAnswerWithSources({ text, cited: [], invalidHandles: [] }), text);
});

test('完整文本 = 正文原文 + 分隔线 + 尾注，无效句柄显性说明且不造假', () => {
  const text = '结论一[1]。\n\n';
  const composed = composeAnswerWithSources({
    text,
    cited: [source(1, '预案.md', { location: '第 3 片段' })],
    invalidHandles: ['r99'],
  });
  assert.equal(
    composed,
    '结论一[1]。\n\n---\n\n参考来源\n[1] 预案.md，第 3 片段\n\n注：已移除不存在的引用句柄：[^r99]，未伪造来源条目。',
  );
  assert.match(invalidHandleNotice(['r99']), /\[\^r99\]/);
});

test('导出文件名取正文首行：去 Markdown 记号与非法字符、截 40 字', () => {
  const at = new Date(2026, 11, 9, 15, 30);
  assert.equal(answerExportName('# 预案要点\n正文…', at), '预案要点-20261209-1530.md');
  assert.equal(answerExportName('**结论**：/\\:*?"<>| 汇总', at), '结论： 汇总-20261209-1530.md');
  assert.equal(answerExportName('   \n\n#\n', at), '回答-20261209-1530.md');
  assert.equal(answerExportName(`${'长'.repeat(60)}`, at), `${'长'.repeat(40)}-20261209-1530.md`);
});

function snapshotOf(nodes) {
  const byKey = new Map(nodes.map((node, index) => [`n${index}`, node]));
  return { locations: { getTurn: () => [...byKey.keys()] }, nodes: { get: (key) => byKey.get(key), values: () => byKey.values() } };
}

const dshTailNode = (messageId, turn = 1, closingBlocks = undefined) => ({
  kind: 'turn-tail',
  location: { kind: 'turn', turn: { turn } },
  data: {
    turn,
    seq: 100,
    time: 1700000000000,
    closing: {
      status: 'settled',
      turn,
      step: 2,
      blocks: closingBlocks ?? [],
      finalNode: { kind: 'assistant', messageId, turn, step: 2, blocks: closingBlocks ?? [] },
    },
  },
});

const dshAssistantStepNode = (text, messageId, turn = 1, step = 2) => ({
  kind: 'assistant-step',
  location: { kind: 'step', turn: { turn }, step: { turn, step } },
  data: {
    status: 'settled',
    turn,
    step,
    blocks: [{ kind: 'text', text }],
    finalNode: { kind: 'assistant', messageId, turn, step, blocks: [{ kind: 'text', text }] },
  },
});

test('DSH 0.2.2-rc.5 真实快照 + compiled 权威记录：来源框与底部按钮同源渲染，无效句柄显性告警', () => {
  const snap = snapshotOf([
    dshAssistantStepNode('依据预案规定[1]。', 'msg-real-1', 1, 2),
    dshTailNode('msg-real-1', 1, [{ kind: 'text', text: '依据预案规定[1]。' }]),
  ]);
  const compiled = {
    version: 2,
    sessionId: 'sess-1',
    turn: 1,
    compiledAt: '2026-12-23T00:00:00.000Z',
    sources: [source(1, '预案.md', { handle: 'r2', location: '# 第一章\n## 1.1 总则' })],
    unusedCandidates: [{ handle: 'r1', document_name: '细则.docx', chunk_id: 'c-unused' }],
    invalidHandles: ['r999'],
  };
  const tailHtml = renderToStaticMarkup(
    React.createElement(KnowledgeTurnSources, {
      turn: { turn: 1 },
      sessionId: 'sess-1',
      compiled,
      useChat: (sel) => sel(snap),
    }),
  );
  assert.match(tailHtml, /data-source="kb-turn-tail"/);
  assert.match(tailHtml, /正文引用 1 条 · 另有 1 条未引用/);
  assert.match(tailHtml, /【1】预案\.md/);
  assert.match(tailHtml, /data-invalid-handles="r999"/);
  assert.doesNotMatch(tailHtml, /【2】/);

  const view = turnSourceView(snap, 1, compiled);
  assert.equal(view.text, '依据预案规定[1]。');
  assert.deepEqual(view.invalidHandles, ['r999']);

  const actionsHtml = renderToStaticMarkup(
    React.createElement(KnowledgeAssistantActions, {
      messageId: 'msg-real-1',
      sessionId: 'sess-1',
      useChat: (sel) => sel(snap),
    }),
  );
  // 无 toolNode/compiled 时普通对话不显示按钮
  assert.equal(actionsHtml, '');
});

test('传入 Tooltip 包装器时：保留 data-action 与 aria-label，不额外输出 title', () => {
  const snap = snapshotOf([
    { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'kb_search' }, meta: { count: 1, truncated: false, sources: [source(1, '预案.md')] } } } },
    dshAssistantStepNode('结论[1]。', 'msg-tip', 1, 2),
    dshTailNode('msg-tip', 1),
  ]);
  const DummyTooltip = ({ label, children }) => React.createElement('span', { 'data-tip': label }, children);
  const html = renderToStaticMarkup(
    React.createElement(KnowledgeAssistantActions, {
      messageId: 'msg-tip',
      useChat: (sel) => sel(snap),
      Tooltip: DummyTooltip,
    }),
  );
  assert.match(html, /data-tip="复制正文 \+ 来源"/);
  assert.match(html, /data-tip="导出 Markdown（含来源）"/);
  assert.doesNotMatch(html, /\btitle=/);
});
