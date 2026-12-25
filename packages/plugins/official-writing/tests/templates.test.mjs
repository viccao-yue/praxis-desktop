import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TEMPLATE_ID,
  GB9704_TEMPLATE,
  GDDF_INTERNAL_TEMPLATE,
  buildTemplateSampleDoc,
  buildTemplateDraftPrompt,
  applyDraftText,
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

  // 内置标准样例可直接用于工作台预览，且正文均采用 XXX 占位避免混淆
  const gbSample = buildTemplateSampleDoc(GB9704_TEMPLATE);
  assert.ok(gbSample.blocks.some((b) => b.kind === 'header_org'));
  assert.match(gbSample.title, /XXX/);
  assert.ok(gbSample.blocks.filter((b) => b.kind === 'paragraph').every((b) => b.text.includes('XXXX')));

  const gddfSample = buildTemplateSampleDoc(GDDF_INTERNAL_TEMPLATE);
  assert.equal(gddfSample.reserveHeaderSpace, true);
  assert.ok(gddfSample.blocks.some((b) => b.kind === 'table'));
  assert.match(gddfSample.title, /XXX/);
  assert.ok(gddfSample.blocks.filter((b) => b.kind === 'paragraph').every((b) => b.text.includes('XXXX')));
  assert.doesNotMatch(JSON.stringify(gddfSample), /黄钰|查云峰|刘志成|13822222101|13650968875/);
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
  assert.equal(GDDF_INTERNAL_TEMPLATE.lineSpacingPt, 28);
  assert.equal(GDDF_INTERNAL_TEMPLATE.titleBlankLinesBefore, 4);
  assert.equal(GDDF_INTERNAL_TEMPLATE.contactAlignment, 'center');
  assert.equal(GDDF_INTERNAL_TEMPLATE.attachmentNote.blankLinesBefore, 1);
  assert.equal(GDDF_INTERNAL_TEMPLATE.attachmentNote.indentChars, 2);
  assert.equal(GDDF_INTERNAL_TEMPLATE.ccHangingChars, 3);
  assert.equal(GDDF_INTERNAL_TEMPLATE.fonts.appendixLabel.eastAsia, '黑体');
  assert.equal(GDDF_INTERNAL_TEMPLATE.fonts.appendixTitle.sizePt, 22);
  assert.equal(GDDF_INTERNAL_TEMPLATE.pageNumber.alignment, 'outside');
  assert.equal(GDDF_INTERNAL_TEMPLATE.pageNumber.decorator, '一字线');
  assert.equal(GDDF_INTERNAL_TEMPLATE.pageNumber.omitFirstPage, true);
});

test('buildTemplateDraftPrompt 由模板配方单源生成，覆盖 template_id / 核心要素 / 红头模式 / 附件指引', () => {
  const gbPrompt = buildTemplateDraftPrompt(GB9704_TEMPLATE);
  assert.match(gbPrompt, /template_id: gb9704/);
  assert.match(gbPrompt, /通知（notice）/);
  assert.match(gbPrompt, /电子红头/);
  assert.match(gbPrompt, /Word \/ PDF \/ Excel \/ CSV/);

  const gddfPrompt = buildTemplateDraftPrompt(GDDF_INTERNAL_TEMPLATE);
  assert.match(gddfPrompt, /template_id: gddf-internal/);
  assert.match(gddfPrompt, /函（letter）/);
  assert.match(gddfPrompt, /空 4 行/);
  assert.match(gddfPrompt, /Word \/ PDF \/ Excel \/ CSV/);

  assert.equal(applyDraftText('', gbPrompt, 'append'), gbPrompt);
  assert.equal(applyDraftText('  \n ', gbPrompt, 'append'), gbPrompt);
  assert.equal(
    applyDraftText('我已整理好统计口径：  \n', gbPrompt, 'append'),
    `我已整理好统计口径：\n\n${gbPrompt}`,
  );
  assert.equal(applyDraftText('旧草稿', gddfPrompt, 'replace'), gddfPrompt);
});
