// Test isolation: the knowledge store root defaults to DSH_HOME/knowledge; every test
// file gets its own (this file does not boot the service, but stay consistent).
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
  orphanNotice,
  turnSourceView,
} from '../dist/client/KnowledgeTurnSources.js';

/**
 * M2ex-bc：(b) 来源随正文带走、(c) 孤儿引用编号可见。
 *
 * 尾注只由本轮工具 meta 现算（同一份数据、同一套编号、同一套 cited 集合），
 * 所以这里的断言全部打在纯函数上；组件只负责把同一份文本交出去。
 */

const require_ = createRequire(import.meta.url);
const { renderToStaticMarkup } = require_('react-dom/server');
const React = require_('react');
const { KnowledgeAssistantActions, KnowledgeTurnSources } = await import('../dist/client/KnowledgeTurnSources.js');

const source = (index, document_name, extra = {}) => ({ index, document_name, chunk_id: `c${index}`, ...extra });

// ── 尾注文本 ────────────────────────────────────────────────────────────────

test('尾注按编号升序、一行一条，位置用中文逗号连接', () => {
  const appendix = buildCitationAppendix(
    [source(2, '防疫细则.docx'), source(1, '预案.md', { location: '第 3 片段' })],
    [],
  );
  assert.equal(appendix, ['参考来源', '[1] 预案.md，第 3 片段', '[2] 防疫细则.docx'].join('\n'));
});

test('没有位置字段时只写文件名，不留空逗号', () => {
  assert.equal(citationLine(source(4, '预案.md')), '[4] 预案.md');
  assert.equal(citationLine(source(4, '预案.md', { location: '   ' })), '[4] 预案.md');
});

test('位置字段是标题面包屑：剥掉 #、多行拍平成一行（否则尾注会被拆散）', () => {
  assert.equal(flattenLocation('# 第三章 应急响应\n## 3.1 预案启动'), '第三章 应急响应 › 3.1 预案启动');
  assert.equal(flattenLocation('#\n\n'), '');
  assert.equal(flattenLocation(undefined), '');
});

test('零引用零孤儿：不附尾注（导出物就是正文本身）', () => {
  assert.equal(buildCitationAppendix([], []), '');
  const text = '一句没有任何引用的回答。';
  assert.equal(composeAnswerWithSources({ text, cited: [], orphans: [] }), text);
});

test('完整文本 = 正文原文 + 分隔线 + 尾注，正文尾部空白被收掉', () => {
  const text = '结论一[1]。\n\n结论二[1]。\n\n';
  const composed = composeAnswerWithSources({ text, cited: [source(1, '预案.md', { location: '第 3 片段' })], orphans: [] });
  assert.equal(composed, '结论一[1]。\n\n结论二[1]。\n\n---\n\n参考来源\n[1] 预案.md，第 3 片段');
});

test('孤儿编号在尾注里自带一行注（带走之后界面提示就丢了）', () => {
  const appendix = buildCitationAppendix([source(1, '预案.md')], [7, 9]);
  assert.equal(
    appendix,
    ['参考来源', '[1] 预案.md', '', '注：正文中的 [7]、[9] 不存在于本次检索来源。'].join('\n'),
  );
  assert.match(orphanNotice([7]), /\[7\]/);
});

test('只有孤儿、一条来源都没有时，尾注只留那行注', () => {
  assert.equal(buildCitationAppendix([], [7]), '注：正文中的 [7] 不存在于本次检索来源。');
});

test('导出文件名取正文首行：去 Markdown 记号与非法字符、截 40 字，空正文退回「回答」', () => {
  const at = new Date(2026, 11, 9, 15, 30);
  assert.equal(answerExportName('# 预案要点\n正文…', at), '预案要点-20261209-1530.md');
  assert.equal(answerExportName('**结论**：/\\:*?"<>| 汇总', at), '结论： 汇总-20261209-1530.md');
  assert.equal(answerExportName('   \n\n#\n', at), '回答-20261209-1530.md');
  assert.equal(answerExportName(`${'长'.repeat(60)}`, at), `${'长'.repeat(40)}-20261209-1530.md`);
});

// ── 视图投影：孤儿与「本轮检索过没有」 ──────────────────────────────────────

/** 最小快照桩：只实现来源框真正读的两处（locations.getTurn / nodes.get）。 */
function snapshotOf(nodes) {
  const byKey = new Map(nodes.map((node, index) => [`n${index}`, node]));
  return { locations: { getTurn: () => [...byKey.keys()] }, nodes: { get: (key) => byKey.get(key), values: () => byKey.values() } };
}

const toolNode = (name, sources) => ({
  kind: 'tool-call',
  data: { root: { kind: 'tool-result', call: { name }, meta: { count: sources.length, truncated: false, numbering: 'turn', sources } } },
});

const assistantNode = (text) => ({ kind: 'assistant', data: { status: 'settled', blocks: [{ kind: 'text', text }] } });

test('正文引了来源里没有的编号：进 orphans（升序），且不进 cited/other', () => {
  const snapshot = snapshotOf([
    toolNode('kb_search', [source(1, '甲.md'), source(2, '乙.md')]),
    assistantNode('第一点[2]，第二点[1]，凭空一句[9]，再一句[7]。'),
  ]);
  const view = turnSourceView(snapshot, 1);
  assert.deepEqual(view.orphans, [7, 9]);
  assert.deepEqual(view.cited.map((item) => item.index), [2, 1]);
  assert.deepEqual(view.other, []);
  assert.equal(view.searched, true);
});

test('检索过但一条来源都没有：all 为空、orphans 非空、searched 为真（提示卡要靠它）', () => {
  const snapshot = snapshotOf([toolNode('kb_search', []), assistantNode('据库内资料[3]，……')]);
  const view = turnSourceView(snapshot, 1);
  assert.deepEqual(view.all, []);
  assert.deepEqual(view.orphans, [3]);
  assert.equal(view.searched, true);
});

test('没调用过知识库的普通对话：正文里的 [1] 不算孤儿（不做惊扰）', () => {
  const snapshot = snapshotOf([assistantNode('按以下三点[1]：……')]);
  const view = turnSourceView(snapshot, 1);
  assert.equal(view.searched, false);
  assert.deepEqual(view.orphans, [1], '孤儿本身照样算出来，只是不该弹提示');
  assert.deepEqual(view.all, []);
});

test('视图带上正文原文，复制/导出不用再扫一遍快照', () => {
  const snapshot = snapshotOf([toolNode('kb_search', [source(1, '甲.md')]), assistantNode('结论[1]。')]);
  assert.equal(turnSourceView(snapshot, 1).text, '结论[1]。');
});

// ── 正文读取：三种载荷形状 ──────────────────────────────────────────────────
// 这三条是 2026-12-09 真浏览器验收打出来的 bug：真实落定行的正文只在
// `data.finalNode.blocks` 上，只认 `data.blocks` 的实现于是永远读到空串，
// 框里永远显示「N 条参考」而不区分「正文已引用」。

test('正文读取：落定行的正文在 data.finalNode.blocks 上也要读得到', () => {
  const snapshot = snapshotOf([
    toolNode('kb_search', [source(1, '甲.md')]),
    // 流式块空、落定节点带正文——真实快照就是这个形状。
    { kind: 'assistant', data: { status: 'settled', blocks: [], finalNode: { kind: 'assistant', blocks: [{ kind: 'text', text: '结论[1]。' }] } } },
  ]);
  const view = turnSourceView(snapshot, 1);
  assert.equal(view.text, '结论[1]。');
  assert.deepEqual(view.cited.map((item) => item.index), [1], '读到正文之后，引用才算得上对上来源');
});

test('正文读取：两份都有内容时不重复拼接（同一个回答只出现一次）', () => {
  const snapshot = snapshotOf([{
    kind: 'assistant',
    data: {
      status: 'settled',
      blocks: [{ kind: 'text', text: '结论[1]。' }],
      finalNode: { kind: 'assistant', blocks: [{ kind: 'text', text: '结论[1]。' }] },
    },
  }]);
  assert.equal(turnSourceView(snapshot, 1).text, '结论[1]。');
});

test('正文读取：chat 行完全没有正文时退回快照 legacy 投影（只认同轮 assistant）', () => {
  const snapshot = snapshotOf([{ kind: 'assistant', data: { status: 'settled', blocks: [] } }]);
  snapshot.legacy = {
    nodes: [
      { kind: 'assistant', turn: 2, blocks: [{ kind: 'text', text: '别的一轮。' }] },
      { kind: 'assistant', turn: 1, blocks: [{ kind: 'text', text: '结论[1]。' }] },
    ],
  };
  const view = turnSourceView(snapshot, 1);
  assert.equal(view.text, '结论[1]。');
  assert.deepEqual(view.cited.map((item) => item.index), [], '这一轮没有来源，正文的 [1] 就是孤儿');
  assert.deepEqual(view.orphans, [1]);
});

// ── 组件渲染：来源框与「仅提示」卡 ──────────────────────────────────────────

const render = (snapshot) => renderToStaticMarkup(
  React.createElement(KnowledgeTurnSources, { turn: { turn: 1 }, useChat: (selector) => selector(snapshot) }),
);

const renderActions = (snapshot, messageId = 'm1') => renderToStaticMarkup(
  React.createElement(KnowledgeAssistantActions, { messageId, useChat: (selector) => selector(snapshot) }),
);

const tailNode = (messageId, turn = 1) => ({
  kind: 'turn-tail',
  location: { turn },
  data: { closing: { finalNode: { messageId } } },
});

test('有来源时：来源框列出已引用来源（不再在框内重复渲染按钮行）', () => {
  const snap = snapshotOf([
    toolNode('kb_search', [source(1, '预案.md', { location: '第 3 片段' }), source(2, '乙.md')]),
    assistantNode('结论[1]。'),
    tailNode('m1'),
  ]);
  const html = render(snap);
  assert.match(html, /信息来源/);
  assert.match(html, /【1】预案\.md/);
  assert.doesNotMatch(html, /wd-kb-src-actions/, '按钮已移入原生底部操作行');
  assert.doesNotMatch(html, /<p class="wd-kb-src-warn"/, '没有孤儿就不该有提示行');
  const actionsHtml = renderActions(snap, 'm1');
  assert.match(actionsHtml, /data-action="copy-answer-with-sources"/);
  assert.match(actionsHtml, /data-action="export-answer-markdown"/);
});

test('有孤儿时：框里出一条提示，并带上编号', () => {
  const html = render(snapshotOf([
    toolNode('kb_search', [source(1, '预案.md')]),
    assistantNode('结论[1]，另一条[7]。'),
  ]));
  assert.match(html, /data-orphans="7"/);
  assert.match(html, /正文引用了本次检索里不存在的编号 \[7\]/);
});

test('检索过但零来源、正文却标了号：仍渲染一张仅提示的卡，并在操作行给出复制/导出图标', () => {
  const snap = snapshotOf([toolNode('kb_search', []), assistantNode('据库内资料[3]。'), tailNode('m1')]);
  const html = render(snap);
  assert.match(html, /data-orphan-only="true"/);
  assert.match(html, /本次检索没有可列出的来源/);
  assert.match(html, /\[3\]/);
  const actionsHtml = renderActions(snap, 'm1');
  assert.match(actionsHtml, /data-action="copy-answer-with-sources"/);
  assert.match(actionsHtml, /data-action="export-answer-markdown"/);
});

test('没检索过、也没有来源：来源框与底部知识库图标都不渲染（不打扰普通对话）', () => {
  assert.equal(render(snapshotOf([assistantNode('按以下三点[1]：……')])), '');
  assert.equal(render(snapshotOf([toolNode('kb_search', []), assistantNode('没有引用的回答。')])), '');
  assert.equal(renderActions(snapshotOf([assistantNode('普通回答。'), tailNode('m1')]), 'm1'), '');
});

// ── 真实 DSH 0.2.2-rc.5 快照形状回归 ────────────────────────────────────────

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

test('DSH 0.2.2-rc.5 真实快照（assistant-step + ConversationLocation + turn-tail）：底部操作图标与来源框同源渲染', () => {
  const snap = snapshotOf([
    toolNode('kb_search', [source(1, '预案.md', { location: '# 第一章\n## 1.1 总则' }), source(2, '细则.docx')]),
    dshAssistantStepNode('依据预案规定[1]。', 'msg-real-1', 1, 2),
    dshTailNode('msg-real-1', 1, [{ kind: 'text', text: '依据预案规定[1]。' }]),
  ]);
  const tailHtml = render(snap);
  assert.match(tailHtml, /data-source="kb-turn-tail"/);
  assert.match(tailHtml, /正文引用 1 条/);
  assert.match(tailHtml, /【1】预案\.md/);

  const actionsHtml = renderActions(snap, 'msg-real-1');
  assert.match(actionsHtml, /data-action="copy-answer-with-sources"/);
  assert.match(actionsHtml, /data-action="export-answer-markdown"/);
});

test('DSH 0.2.2-rc.5 真实快照：只有 assistant-step（无 turn-tail）或第 0 轮也能反查 turn 与正文', () => {
  const stepOnly = snapshotOf([
    toolNode('kb_ask', [source(1, '甲.md')]),
    dshAssistantStepNode('第零轮回答[1]。', 'msg-zero', 0, 1),
  ]);
  const zeroTailHtml = renderToStaticMarkup(
    React.createElement(KnowledgeTurnSources, { turn: { turn: 0 }, useChat: (selector) => selector(stepOnly) }),
  );
  assert.match(zeroTailHtml, /【1】甲\.md/);
  assert.match(renderActions(stepOnly, 'msg-zero'), /data-action="copy-answer-with-sources"/);
});

test('DSH 0.2.2-rc.5 真实快照：普通对话无来源时，来源框与底部知识库图标均不渲染', () => {
  const normalSnap = snapshotOf([
    dshAssistantStepNode('普通回复内容。', 'msg-normal', 1, 1),
    dshTailNode('msg-normal', 1, [{ kind: 'text', text: '普通回复内容。' }]),
  ]);
  assert.equal(render(normalSnap), '');
  assert.equal(renderActions(normalSnap, 'msg-normal'), '');
});

test('传入 Tooltip 包装器时：保留 data-action 与 aria-label，且不额外输出 title 属性', () => {
  const snap = snapshotOf([
    toolNode('kb_search', [source(1, '预案.md')]),
    dshAssistantStepNode('结论[1]。', 'msg-tip', 1, 2),
    dshTailNode('msg-tip', 1),
  ]);
  const DummyTooltip = ({ label, children }) => React.createElement('span', { 'data-tip': label }, children);
  const html = renderToStaticMarkup(
    React.createElement(KnowledgeAssistantActions, {
      messageId: 'msg-tip',
      useChat: (selector) => selector(snap),
      Tooltip: DummyTooltip,
    }),
  );
  assert.match(html, /data-tip="复制正文 \+ 来源"/);
  assert.match(html, /data-tip="导出 Markdown（含来源）"/);
  assert.match(html, /data-action="copy-answer-with-sources"/);
  assert.doesNotMatch(html, /\btitle=/);
});
