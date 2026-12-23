process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import {
  TurnCitationStore,
  compileCitationStream,
  compileCitationText,
  inspectTurnFromMessages,
} from '../dist/index.js';
import {
  KnowledgeAssistantActions,
  KnowledgeTurnSources,
  composeAnswerWithSources,
  turnSourceView,
} from '../dist/client/KnowledgeTurnSources.js';

const require_ = createRequire(import.meta.url);
const { renderToStaticMarkup } = require_('react-dom/server');
const React = require_('react');

const makeCandidate = (handle, n) => ({
  handle,
  kb_id: 'kb-1',
  collection_id: 'kb-1',
  document_id: `doc-${n}`,
  document_name: `文档${n}.md`,
  chunk_id: `chk-${n}`,
  location: `第 ${n} 段`,
  excerpt: `第 ${n} 条原始依据内容`,
  score: 1 - n * 0.01,
});

async function* streamOf(chunks) {
  for (const chunk of chunks) {
    yield chunk;
  }
}

function collectStreamText(chunks) {
  const deltas = [];
  let blockText = '';
  for (const chunk of chunks) {
    if (chunk.type === 'text-delta') deltas.push(chunk.text);
    if (chunk.type === 'block-end' && chunk.block.type === 'text') blockText = chunk.block.text;
  }
  return { streamed: deltas.join(''), blockText };
}

test('连续两次检索共 16 条，正文只引 3 条时严格重编号为 [1][2][3]，未引用 13 条不占主编号', () => {
  const root = mkdtempSync(join(tmpdir(), 'kb-cit-'));
  try {
    const store = new TurnCitationStore(root);
    store.noteTurn('sess-1', 1);

    const first = store.registerToolCandidates(
      'sess-1',
      'call-1',
      Array.from({ length: 8 }, (_, idx) => {
        const { handle: _h, ...rest } = makeCandidate('', idx + 1);
        return rest;
      }),
      (item) => item.chunk_id,
    );
    const second = store.registerToolCandidates(
      'sess-1',
      'call-2',
      Array.from({ length: 8 }, (_, idx) => {
        const { handle: _h, ...rest } = makeCandidate('', idx + 9);
        return rest;
      }),
      (item) => item.chunk_id,
    );
    assert.equal(first.length, 8);
    assert.equal(second.length, 8);
    assert.equal(first[0].handle, 'r1');
    assert.equal(second[7].handle, 'r16');

    const candidates = store.candidatesForTurn('sess-1', ['call-1', 'call-2']);
    const compiled = compileCitationText('先看 [^r14]，再看 [^r3]，重复 [^r14]，最后 [^r9]。', candidates);
    assert.equal(compiled.text, '先看 [1]，再看 [2]，重复 [1]，最后 [3]。');
    assert.deepEqual(compiled.sources.map((s) => [s.index, s.handle]), [
      [1, 'r14'],
      [2, 'r3'],
      [3, 'r9'],
    ]);
    assert.equal(compiled.unusedCandidates.length, 13);
    assert.deepEqual(compiled.invalidHandles, []);

    const persisted = store.commitTurn('sess-1', 1, compiled);
    // 重启后重新打开 store 读取同一份持久化映射
    const reopened = new TurnCitationStore(root);
    assert.deepEqual(reopened.getTurn('sess-1', 1), persisted);

    // 第二轮重置为 [1]
    store.noteTurn('sess-1', 2);
    const turn2 = store.registerToolCandidates(
      'sess-1',
      'call-3',
      Array.from({ length: 2 }, (_, idx) => {
        const { handle: _h, ...rest } = makeCandidate('', idx + 20);
        return rest;
      }),
      (item) => item.chunk_id,
    );
    const compiled2 = compileCitationText(`第二轮引 [^${turn2[1].handle}]。`, turn2);
    assert.equal(compiled2.text, '第二轮引 [1]。');
    assert.deepEqual(compiled2.sources.map((s) => s.index), [1]);

    // 正文 / turnTail / 复制 / 导出四处 100% 同源
    const snap = {
      sessionId: 'sess-1',
      locations: { getTurn: () => ['n0', 'n1', 'n2'] },
      nodes: {
        get: (key) => ({
          n0: { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'kb_search' }, meta: { version: 2, count: 16, truncated: false, candidates, sources: candidates } } } },
          n1: { kind: 'assistant', data: { blocks: [{ kind: 'text', text: compiled.text }] } },
          n2: { kind: 'turn-tail', location: { turn: 1 }, data: { closing: { finalNode: { messageId: 'm1' } } } },
        })[key],
        values: () => [
          { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'kb_search' }, meta: { version: 2, count: 16, truncated: false, candidates, sources: candidates } } } },
          { kind: 'assistant', data: { blocks: [{ kind: 'text', text: compiled.text }] } },
          { kind: 'turn-tail', location: { turn: 1 }, data: { closing: { finalNode: { messageId: 'm1' } } } },
        ],
      },
    };
    const tailHtml = renderToStaticMarkup(
      React.createElement(KnowledgeTurnSources, {
        turn: { turn: 1 },
        sessionId: 'sess-1',
        compiled: persisted,
        useChat: (sel) => sel(snap),
      }),
    );
    assert.match(tailHtml, /【1】文档14\.md/);
    assert.match(tailHtml, /【2】文档3\.md/);
    assert.match(tailHtml, /【3】文档9\.md/);
    assert.match(tailHtml, /其他参考检索结果（13 条，正文未引用）/);
    // 未引用候选不带【编号】
    assert.doesNotMatch(tailHtml, /【4】/);

    const view = turnSourceView(snap, 1, persisted);
    const composed = composeAnswerWithSources(view);
    assert.equal(
      composed,
      [
        '先看 [1]，再看 [2]，重复 [1]，最后 [3]。',
        '',
        '---',
        '',
        '参考来源',
        '[1] 文档14.md，第 14 段',
        '[2] 文档3.md，第 3 段',
        '[3] 文档9.md，第 9 段',
      ].join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('流式跨分片边界 [^ / r1 / 4] 正确重写，代码块与行内代码忽略，幻觉句柄剔除且不造假', async () => {
  const candidates = [makeCandidate('r14', 14), makeCandidate('r2', 2)];
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '结论[' },
    { type: 'text-delta', index: 0, text: '^r1' },
    { type: 'text-delta', index: 0, text: '4]，幻觉[^r999]，行内`[^r2]`，代码：\n```md\n[^r2]\n```\n正文再引[^r2]。' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'raw' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const emitted = [];
  let committed;
  for await (const chunk of compileCitationStream(streamOf(chunks), candidates, (res) => { committed = res; })) {
    emitted.push(chunk);
  }
  const { streamed, blockText } = collectStreamText(emitted);
  const expected = '结论[1]，幻觉，行内`[^r2]`，代码：\n```md\n[^r2]\n```\n正文再引[2]。';
  assert.equal(streamed, expected);
  assert.equal(blockText, expected);
  assert.deepEqual(committed.sources.map((s) => [s.index, s.handle]), [
    [1, 'r14'],
    [2, 'r2'],
  ]);
  assert.deepEqual(committed.invalidHandles, ['r999']);
  assert.equal(committed.unusedCandidates.length, 0);
});

test('失败重试（error / aborted finish）不提交编译结果、不消耗编号', async () => {
  const candidates = [makeCandidate('r1', 1)];
  let committed = null;
  for await (const _ of compileCitationStream(
    streamOf([
      { type: 'text-delta', index: 0, text: '半截[^r1]' },
      { type: 'finish', reason: { kind: 'error', failure: { message: 'boom', code: 'NET' } } },
    ]),
    candidates,
    (res) => { committed = res; },
  )) {
    // drain
  }
  assert.equal(committed, null);
});

test('inspectTurnFromMessages 只提取最后一个用户消息之后的 toolCallIds', () => {
  const info = inspectTurnFromMessages([
    { role: 'user', source: { kind: 'user' } },
    { role: 'tool', source: { kind: 'tool', callId: 'old-call' } },
    { role: 'user', source: { kind: 'user' } },
    { role: 'tool', source: { kind: 'tool', callId: 'cur-call-1' } },
    { role: 'tool', source: { kind: 'tool', callId: 'cur-call-2' } },
  ]);
  assert.equal(info.inferredTurn, 2);
  assert.deepEqual(info.toolCallIds, ['cur-call-1', 'cur-call-2']);
});

test('历史老会话（无 version: 2）只读安全回放不崩溃', () => {
  const nodes = {
    t0: { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'kb_search' }, meta: { count: 2, truncated: false, numbering: 'turn', sources: [{ index: 3, document_name: '旧.md', chunk_id: 'old-3' }, { index: 1, document_name: '老.md', chunk_id: 'old-1' }] } } } },
    a0: { kind: 'assistant', data: { blocks: [{ kind: 'text', text: '旧正文[1][3]' }] } },
    tail: { kind: 'turn-tail', location: { turn: 1 }, data: { closing: { finalNode: { messageId: 'm-old' } } } },
  };
  const snap = {
    locations: { getTurn: () => ['t0', 'a0', 'tail'] },
    nodes: {
      get: (k) => nodes[k],
      values: () => Object.values(nodes),
    },
  };
  const view = turnSourceView(snap, 1);
  assert.equal(view.mode, 'legacy');
  assert.deepEqual(view.cited.map((s) => s.index), [1, 3]);
  const html = renderToStaticMarkup(
    React.createElement(KnowledgeTurnSources, { turn: { turn: 1 }, useChat: (sel) => sel(snap) }),
  );
  assert.match(html, /【1】老\.md/);
  assert.match(html, /【3】旧\.md/);
  const actionsHtml = renderToStaticMarkup(
    React.createElement(KnowledgeAssistantActions, { messageId: 'm-old', useChat: (sel) => sel(snap) }),
  );
  assert.match(actionsHtml, /data-action="copy-answer-with-sources"/);
});
