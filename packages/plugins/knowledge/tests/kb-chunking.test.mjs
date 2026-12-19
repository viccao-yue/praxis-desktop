// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkMarkdown, detectLanguageRatio, resolveEffectiveBudget, ChunkingService, kbChunkIndexText, validateChunkQuality, KbError } from '../dist/index.js';

const cpLen = (s) => [...s].length;
const cpSlice = (s, start, end) => [...s].slice(start, end).join('');

const actor = { principalId: 'user-a', organizationId: 'org-a', requestId: 'r-a', resolvedBy: 'test' };
const rule = (chunk) => ({
  id: 'r-1', kbId: 'b-1', formats: ['md'], maxBytes: 1048576, dedup: 'sha256', metadataRequired: [],
  chunk: { size: 512, overlap: 0, separators: ['\n\n', '\n', '。'], strategy: 'recursive', maxChunks: 5000, ...chunk },
  indexing: { keyword: true, vector: false, wiki: false, graph: false },
  retry: { maxAttempts: 3 },
});

/** Every chunk must be an exact code point slice with the offset invariant. */
function assertInvariants(markdown, result) {
  for (const chunk of result.chunks) {
    assert.equal(chunk.end - chunk.start, cpLen(chunk.content), 'end - start == code point length of content');
    assert.equal(cpSlice(markdown, chunk.start, chunk.end), chunk.content, 'content is the exact slice');
  }
}

// ── engine: invariants, mixed CJK/Latin, headings, protected regions ────────

test('chunkMarkdown keeps slices exact and headings out of content on a mixed document', () => {
  const md = [
    '# 指南',
    '',
    '第一节内容。'.repeat(40),
    '',
    'English paragraph. '.repeat(20),
    '',
    '```js',
    'const a = 1;',
    '',
    'const b = 2;',
    '```',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
  ].join('\n');
  const result = chunkMarkdown(md, { size: 512, overlap: 80, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  assert.equal(result.chunks.length, 2);
  for (const chunk of result.chunks) {
    assert.ok(!chunk.content.includes('# 指南'), 'the heading line never leaks into content');
    assert.equal(chunk.contextHeader, '# 指南');
  }
  // The fenced block (which contains a blank line) is never split: one chunk holds it whole.
  const withFence = result.chunks.filter((c) => c.content.includes('const a = 1;'));
  assert.equal(withFence.length, 1);
  assert.ok(withFence[0].content.includes('const b = 2;') && withFence[0].content.includes('```'));
});

test('emoji offsets are code point based, not UTF-16 units', () => {
  const md = '😀'.repeat(700) + '\n\n' + '尾'.repeat(100);
  const result = chunkMarkdown(md, { size: 512, overlap: 0, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  assert.equal(result.chunks[0].start, 0);
  assert.equal(result.chunks[0].end, 512, '700 emoji code points split at 512 code points (UTF-16 would say 1024)');
  assert.equal(result.chunks[0].content, '😀'.repeat(512));
});

test('heading breadcrumbs close chunks and compose contextHeader hierarchically', () => {
  const md = ['# 第一章', '', '第一章内容。', '', '## 1.2 节', '', '小节内容。'].join('\n');
  const result = chunkMarkdown(md, { size: 512, overlap: 80, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  const first = result.chunks.find((c) => c.content.includes('第一章内容。'));
  const second = result.chunks.find((c) => c.content.includes('小节内容。'));
  assert.ok(first && second, 'the heading between the two paragraphs forces separate chunks');
  assert.equal(first.contextHeader, '# 第一章');
  assert.equal(second.contextHeader, '# 第一章\n## 1.2 节');
  for (const chunk of result.chunks) assert.ok(!chunk.content.includes('#'), 'no heading line inside content');
});

test('a headings-only document still yields one chunk instead of an empty parse', () => {
  const md = '## 开物 文字识别测试';
  const result = chunkMarkdown(md, { size: 512, overlap: 80, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  assert.equal(result.chunks.length, 1, 'headings are the whole content, not just a breadcrumb');
  assert.equal(result.chunks[0].content, md);
  assert.equal(result.chunks[0].contextHeader, undefined, 'the heading text is content here, not a prefix');
  const quality = validateChunkQuality({ chunks: result.chunks, size: 512, totalCodePoints: result.totalCodePoints });
  assert.equal(quality.failure, undefined, 'validation must not report an empty parse');
});

test('overlap takes the latest semantic boundary of the previous tail and respects the heading boundary', () => {
  const para1 = '甲'.repeat(250) + '。' + '乙'.repeat(49); // 300 cps, sentence end at cp 250
  const md = para1 + '\n\n' + '丙'.repeat(300);
  const result = chunkMarkdown(md, { size: 512, overlap: 80, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  assert.equal(result.chunks.length, 2);
  const second = result.chunks[1];
  // window [300-80, 300) → latest sentence boundary p=251; content carries para1[251..300) before the paragraph break
  assert.equal(second.start, 251);
  assert.ok(second.content.startsWith('乙'), 'the overlap tail precedes the next paragraph');
  assert.ok(second.content.endsWith('丙'.repeat(300)), 'the next paragraph follows');
  // A heading in between suppresses the overlap entirely: para1(300) + \n\n + "# 标题"(4) + \n\n → the 丙 paragraph starts at cp 308.
  const mdHeading = para1 + '\n\n# 标题\n\n' + '丙'.repeat(300);
  const resultHeading = chunkMarkdown(mdHeading, { size: 512, overlap: 80, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(mdHeading, resultHeading);
  const secondHeading = resultHeading.chunks.find((c) => c.content.includes('丙'.repeat(100)));
  assert.equal(secondHeading.start, 308, 'no overlap across a heading: the chunk starts at the paragraph');
  assert.equal(secondHeading.contextHeader, '# 标题');
});

test('protected regions are never cut through; only beyond 7500 runes are they force-split', () => {
  const fence = ['```text', '甲'.repeat(600), '', '乙'.repeat(600), '```'].join('\n');
  const md = fence;
  const result = chunkMarkdown(md, { size: 512, overlap: 0, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  assert.equal(result.chunks.length, 1, 'a 1200-rune fence stays whole as an oversized chunk (≤ 7500)');
  // Inline code and links inside a paragraph are never split either.
  const md2 = '前缀 `code` 中段 [链接](https://example.com/a) 尾段 '.repeat(30);
  const result2 = chunkMarkdown(md2, { size: 64, overlap: 0, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md2, result2);
  for (const chunk of result2.chunks) {
    assert.ok((chunk.content.match(/`/g) ?? []).length % 2 === 0, 'no cut inside inline code');
    assert.ok((chunk.content.match(/\[/g) ?? []).length === (chunk.content.match(/\]\(/g) ?? []).length, 'no cut inside a link');
  }
});

test('a GFM table beyond 7500 runes force-splits at row boundaries and backfills the header via contextHeader', () => {
  const header = '| 列甲 | 列乙 | 列丙 |';
  const separator = '| --- | --- | --- |';
  const rows = Array.from({ length: 400 }, (_, i) => `| ${'甲'.repeat(10)}${i} | 乙乙 | 丙丙 |`);
  const md = [header, separator, ...rows].join('\n');
  assert.ok(cpLen(md) > 7500, 'the fixture table exceeds the absolute ceiling');
  const result = chunkMarkdown(md, { size: 512, overlap: 0, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  assert.ok(result.chunks.length >= 2);
  for (const [index, chunk] of result.chunks.entries()) {
    if (index === 0) {
      assert.ok(chunk.content.includes(header), 'the first table piece opens with the header');
    } else {
      assert.ok(chunk.contextHeader?.includes(header) && chunk.contextHeader?.includes(separator), 'continuation pieces re-carry the header via contextHeader');
      assert.ok(!chunk.content.includes(header), 'the header is not duplicated into content');
    }
  }
});

test('hardSplit reduces separator-exhausted paragraphs at the size budget', () => {
  const md = 'a'.repeat(2000);
  const result = chunkMarkdown(md, { size: 512, overlap: 0, separators: ['\n\n', '\n', '。'], maxChunks: 5000 });
  assertInvariants(md, result);
  assert.equal(result.chunks.length, 4);
  assert.deepEqual(result.chunks.map((c) => c.end - c.start), [512, 512, 512, 464]);
});

// ── token budget / limits ───────────────────────────────────────────────────

test('detectLanguageRatio and resolveEffectiveBudget follow the plan §7.2 table', () => {
  assert.equal(detectLanguageRatio('这是一段中文内容。'), 1.7);
  assert.equal(detectLanguageRatio('plain english text only'), 4.0);
  assert.equal(detectLanguageRatio('Der übermäßige Gebrauch von Umlauten'), 4.5);
  assert.equal(detectLanguageRatio('mixed 中英 content here'), 3.0);
  assert.deepEqual(resolveEffectiveBudget({ size: 512, overlap: 80, tokenLimit: 100 }, '这是一段中文内容。'), { size: 153, overlap: 76 });
  assert.deepEqual(resolveEffectiveBudget({ size: 512, overlap: 80 }, 'x'), { size: 512, overlap: 80 });
});

test('maxChunks fails loud with KB_CHUNK_LIMIT instead of truncating', () => {
  const md = Array.from({ length: 30 }, () => 'x'.repeat(20)).join('\n\n');
  assert.throws(() => chunkMarkdown(md, { size: 8, overlap: 0, separators: ['\n\n', '\n', '。'], maxChunks: 5 }), (error) => error instanceof KbError && error.code === 'KB_CHUNK_LIMIT');
});

// ── validator five rules ────────────────────────────────────────────────────

test('validator: empty output fails, oversized-single warns, fragments warn, tiny docs warn, multi-oversized fails', () => {
  // Rule 1: nothing produced → KB_PARSE_FAILED.
  const empty = validateChunkQuality({ chunks: [], size: 512, totalCodePoints: 0 });
  assert.equal(empty.failure?.code, 'KB_PARSE_FAILED');
  // Rule 2: whole document beyond 2×size in ONE chunk → warning (not failure).
  const single = validateChunkQuality({ chunks: [{ content: '甲'.repeat(2000) }], size: 512, totalCodePoints: 2000 });
  assert.equal(single.failure, undefined);
  assert.ok(single.warnings.some((w) => w.includes('单块')));
  // Rule 3: too many small fragments.
  const fragments = validateChunkQuality({
    chunks: [...Array.from({ length: 10 }, () => ({ content: 'x'.repeat(10) })), { content: 'y'.repeat(100) }, { content: 'z'.repeat(600) }],
    size: 512,
    totalCodePoints: 800,
  });
  assert.equal(fragments.failure, undefined);
  assert.ok(fragments.warnings.some((w) => w.includes('碎块')));
  // Rule 4: everything far below the target.
  const tiny = validateChunkQuality({ chunks: [{ content: 'x'.repeat(100) }], size: 512, totalCodePoints: 100 });
  assert.ok(tiny.warnings.some((w) => w.includes('远小于')));
  // Rule 5: one chunk beyond 2×size among several → KB_PARSE_FAILED.
  const oversized = validateChunkQuality({ chunks: [{ content: 'x'.repeat(100) }, { content: 'y'.repeat(1200) }], size: 512, totalCodePoints: 1300 });
  assert.equal(oversized.failure?.code, 'KB_PARSE_FAILED');
});

// ── ChunkingService.previewConverted (v8: markdown passthrough) ─────────────

/**
 * v8 preview semantics: the manager's `previewDocument` resolves the document's
 * library revision and hands the converted markdown in — the service itself is
 * a pure composition step with NO injected service, so nothing here can touch
 * library storage, the documents/chunks tables or the index.
 */

test('previewConverted returns contract-shaped chunks with kbId/ordinal and stays pure', async () => {
  const md = '# 文档\n\n' + '内容段落。'.repeat(30) + '\n\n' + 'Second part. '.repeat(30);
  const service = new ChunkingService();
  const result = await service.previewConverted(actor, 'b-1', rule({}), { markdown: md, warnings: ['转换提示：字体未知'] });
  assertInvariants(md, { chunks: result.chunks });
  for (const [ordinal, chunk] of result.chunks.entries()) {
    assert.equal(chunk.kbId, 'b-1');
    assert.equal(chunk.ordinal, ordinal);
    assert.equal(chunk.id, undefined, 'no server identity on preview chunks');
    assert.equal(chunk.documentId, undefined);
  }
  assert.ok(result.diagnostics.includes('转换提示：字体未知'), 'content-source warnings surface as diagnostics');
  // Repeated previews are pure: same input yields the same chunks; the caller-supplied
  // warning appears only in the call that carried it.
  const again = await service.previewConverted(actor, 'b-1', rule({}), { markdown: md });
  assert.deepEqual(again.chunks, result.chunks);
  assert.ok(!again.diagnostics.includes('转换提示：字体未知'));
});

test('previewConverted honors temporary chunk-config overrides through the same clamping', async () => {
  const md = '甲'.repeat(600) + '\n\n' + '乙'.repeat(600);
  const service = new ChunkingService();
  const result = await service.previewConverted(actor, 'b-1', rule({ size: 512 }), { markdown: md }, { size: 256 });
  assert.ok(result.chunks.length >= 5, 'the override shrank the budget');
  for (const chunk of result.chunks) assert.ok(cpLen(chunk.content) <= 256);
  // An illegal override is rejected exactly like a rule-side one.
  await assert.rejects(
    service.previewConverted(actor, 'b-1', rule({}), { markdown: md }, { size: 7501 }),
    /chunk\.size/,
  );
});

test('previewConverted honors the token budget, fails loud on validator rejections and aborts', async () => {
  const service = new ChunkingService();
  // tokenLimit converts through the zh ratio with the 0.9 safety factor: 100 × 1.7 × 0.9 ≈ 153
  const zh = '这是中文内容。'.repeat(200);
  const zhResult = await service.previewConverted(actor, 'b-1', rule({ tokenLimit: 100, overlap: 80 }), { markdown: zh });
  for (const chunk of zhResult.chunks) assert.ok(cpLen(chunk.content) <= 153);
  // 多块文档中的超长受保护表格（> 2×size）应在行边界自动切分并补齐表头，不再触发 KB_PARSE_FAILED；
  // 不可拆分的单行超长原子（如超长链接）仍触发 Rule 5 → KB_PARSE_FAILED。
  const tableMd = '| 列甲 | 列乙 |\n| --- | --- |\n' + Array.from({ length: 60 }, () => `| ${'甲'.repeat(10)} | 乙乙 |`).join('\n') + '\n\n' + '段落。';
  const tableResult = await service.previewConverted(actor, 'b-1', rule({}), { markdown: tableMd });
  assert.ok(tableResult.chunks.length >= 2, 'oversized table splits at row boundaries into multiple valid chunks');
  for (const chunk of tableResult.chunks) {
    assert.ok(cpLen(chunk.content) <= 2 * 512, 'every split table chunk stays within 2×size');
  }
  const hugeInlineAtomMd = `[超长链接](https://example.com/${'a'.repeat(1200)})\n\n` + '段落。';
  await assert.rejects(
    service.previewConverted(actor, 'b-1', rule({}), { markdown: hugeInlineAtomMd }),
    (error) => error instanceof KbError && error.code === 'KB_PARSE_FAILED',
  );
  // empty content → validator rule 1 → KB_PARSE_FAILED
  await assert.rejects(
    service.previewConverted(actor, 'b-1', rule({}), { markdown: '' }),
    (error) => error instanceof KbError && error.code === 'KB_PARSE_FAILED',
  );
  // an already-aborted signal fails before any computation
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    service.previewConverted(actor, 'b-1', rule({}), { markdown: 'x' }, undefined, controller.signal),
    (error) => error?.name === 'AbortError',
  );
  // a non-recursive strategy surfaces an honest diagnostic (recursive is the only engine)
  const nonRecursive = await service.previewConverted(actor, 'b-1', rule({ strategy: 'heading' }), { markdown: '段落。' });
  assert.ok(nonRecursive.diagnostics.some((diagnostic) => diagnostic.includes('heading')));
});

test('kbChunkIndexText composes document name, breadcrumb and content per the KB-04 rule', () => {
  assert.equal(kbChunkIndexText('手册.md', { content: '正文', contextHeader: '# 第一章\n## 1.2' }), '手册.md\n# 第一章\n## 1.2\n\n正文');
  assert.equal(kbChunkIndexText('手册.md', { content: '正文' }), '手册.md\n正文');
});
