process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKnowledgeSelectionContext } from '../dist/runtime/context-injection.js';

const knowledge = (titles) => ({
  taskSelection: async () => titles.map((title, index) => ({ title, kbId: `kb-${index + 1}` })),
});

const actor = { principalId: 'p-1', organizationId: 'o-1', requestId: 'r-1' };

test('知识库引用说明切换为句柄式且不含冗长整数求饶文案（B5-003）', async () => {
  const text = await buildKnowledgeSelectionContext(knowledge(['预案库']), actor, 's-1');
  assert.match(text, /引用说明/);
  assert.match(text, /\[\^r1\]/);
  assert.match(text, /\[1\]\.\.\[m\]/);
  assert.match(text, /不要编造不存在的句柄/);
  assert.match(text, /不要在正文末尾另写「信息来源」/);
  assert.doesNotMatch(text, /不要自创编号/);
});

test('没有勾选知识库时不注入任何上下文', async () => {
  assert.equal(await buildKnowledgeSelectionContext(knowledge([]), actor, 's-1'), undefined);
});
