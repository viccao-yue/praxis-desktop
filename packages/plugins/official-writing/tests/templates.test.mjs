import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TEMPLATE_ID,
  GB9704_TEMPLATE,
  GDDF_INTERNAL_TEMPLATE,
  buildTemplateSampleDoc,
  findTemplate,
  listTemplateSummaries,
  listTemplates,
  resolveTemplate,
} from '../dist/index.js';

test('模板注册表包含 gb9704 与 gddf-internal 两套特异性模板及内置样例', () => {
  const all = listTemplates();
  assert.equal(all.length, 2);
  assert.equal(DEFAULT_TEMPLATE_ID, 'gb9704');
  assert.equal(findTemplate('gb9704'), GB9704_TEMPLATE);
  assert.equal(findTemplate('gddf-internal'), GDDF_INTERNAL_TEMPLATE);
  assert.equal(findTemplate('non-existent'), undefined);
  assert.equal(resolveTemplate('non-existent'), GB9704_TEMPLATE);

  const summaries = listTemplateSummaries();
  const gbSummary = summaries.find((s) => s.id === 'gb9704');
  const gddfSummary = summaries.find((s) => s.id === 'gddf-internal');
  assert.equal(gbSummary?.supportsElectronicHeader, true);
  assert.equal(gbSummary?.defaultReserveHeaderSpace, false);
  assert.equal(gddfSummary?.supportsElectronicHeader, false);
  assert.equal(gddfSummary?.defaultReserveHeaderSpace, true);

  // 模板特异性：gb9704 允许电子红头块，gddf-internal 禁止
  assert.ok(GB9704_TEMPLATE.allowedBlocks.includes('header_org'));
  assert.ok(GB9704_TEMPLATE.allowedBlocks.includes('security_level'));
  assert.ok(GB9704_TEMPLATE.allowedBlocks.includes('signer'));
  assert.ok(!GDDF_INTERNAL_TEMPLATE.allowedBlocks.includes('header_org'));
  assert.ok(!GDDF_INTERNAL_TEMPLATE.allowedBlocks.includes('doc_number'));

  // 内置标准样例可直接用于工作台预览
  const gbSample = buildTemplateSampleDoc(GB9704_TEMPLATE);
  assert.ok(gbSample.blocks.some((b) => b.kind === 'header_org'));
  const gddfSample = buildTemplateSampleDoc(GDDF_INTERNAL_TEMPLATE);
  assert.equal(gddfSample.reserveHeaderSpace, true);
  assert.ok(gddfSample.blocks.some((b) => b.kind === 'table'));
});

test('gb9704 模板严格对齐国标几何与字体字号', () => {
  assert.deepEqual(GB9704_TEMPLATE.paper, { widthMm: 210, heightMm: 297 });
  assert.deepEqual(GB9704_TEMPLATE.marginMm, { top: 37, right: 26, bottom: 35, left: 28 });
  assert.equal(GB9704_TEMPLATE.lineSpacingPt, 29);
  assert.equal(GB9704_TEMPLATE.fonts.title.eastAsia, '方正小标宋简体');
  assert.equal(GB9704_TEMPLATE.fonts.title.sizePt, 22);
  assert.equal(GB9704_TEMPLATE.fonts.body.eastAsia, '仿宋_GB2312');
  assert.equal(GB9704_TEMPLATE.fonts.body.sizePt, 16);
  assert.equal(GB9704_TEMPLATE.pageNumber.decorator, '一字线');
});

test('gddf-internal 模板对齐省动防发文规范与实战样文', () => {
  assert.deepEqual(GDDF_INTERNAL_TEMPLATE.marginMm, { top: 30, right: 27, bottom: 25, left: 29 });
  assert.equal(GDDF_INTERNAL_TEMPLATE.lineSpacingPt, 30);
  assert.equal(GDDF_INTERNAL_TEMPLATE.titleBlankLinesBefore, 4);
  assert.equal(GDDF_INTERNAL_TEMPLATE.contactAlignment, 'center');
  assert.equal(GDDF_INTERNAL_TEMPLATE.attachmentNote.blankLinesBefore, 1);
  assert.equal(GDDF_INTERNAL_TEMPLATE.attachmentNote.indentChars, 2);
  assert.equal(GDDF_INTERNAL_TEMPLATE.ccHangingChars, 3);
  assert.equal(GDDF_INTERNAL_TEMPLATE.fonts.appendixLabel.eastAsia, '黑体');
  assert.equal(GDDF_INTERNAL_TEMPLATE.fonts.appendixTitle.sizePt, 22);
  assert.equal(GDDF_INTERNAL_TEMPLATE.pageNumber.alignment, 'outside');
});
