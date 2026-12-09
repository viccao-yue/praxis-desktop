// Test isolation: the knowledge store root defaults to DSH_HOME/knowledge; every test
// file gets its own (this file does not boot the service, but stay consistent).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKnowledgeSelectionContext } from '../dist/runtime/context-injection.js';

/**
 * 引用纪律是 prompt 里的一段文本，没有类型能保证它不被后来的人改掉：模型会
 * 「为了好看」给没有依据的话也编号，最终表现就是正文里出现对不上来源的 [n]。
 * 这里把第 4 条钉死在断言上——改文案可以，别把它删了。
 */

const knowledge = (titles) => ({
  taskSelection: async () => titles.map((title, index) => ({ title, kbId: `kb-${index + 1}` })),
});

const actor = { principalId: 'p-1', organizationId: 'o-1', requestId: 'r-1' };

test('知识库引用纪律包含第 4 条「宁可少编号，也不要凑编号」', async () => {
  const text = await buildKnowledgeSelectionContext(knowledge(['预案库']), actor, 's-1');
  assert.match(text, /引用纪律/);
  assert.ok(text.includes('4. 检索结果为空、或只覆盖问题的一部分时，不要为此编号'), '第 4 条纪律缺失');
  assert.ok(text.includes('宁可少编号，也不要凑编号'), '第 4 条的反凑号措辞缺失');
  // 前三条必须还在（第 4 条是追加，不是替换）。
  assert.match(text, /1\. 正文标注/);
  assert.match(text, /2\. 不要在正文末尾另写「信息来源」/);
  assert.match(text, /3\. 只有确实没有使用知识库内容时/);
});

test('没有勾选知识库时不注入任何上下文', async () => {
  assert.equal(await buildKnowledgeSelectionContext(knowledge([]), actor, 's-1'), undefined);
});
