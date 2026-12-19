import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  DOC_TOOL_NAMES,
  OfficialDocStore,
  handleOfficialDocRequest,
  parseTextToDocDraft,
  renderDocReadText,
  renderDocReceiptText,
} from '../dist/index.js';

test('全局工具仅保留 3 个轻 RT 工具（doc_create/doc_edit/doc_read），且创建公文必须指定有效模板', () => {
  assert.deepEqual([...DOC_TOOL_NAMES], ['doc_create', 'doc_edit', 'doc_read']);
  const store = new OfficialDocStore();
  assert.throws(
    () => store.create({ title: '测试', templateId: '', blocks: [{ kind: 'paragraph', text: '正文' }] }),
    /必须指定有效的公文模板/,
  );
  assert.throws(
    () => store.create({ title: '测试', templateId: 'unknown', blocks: [{ kind: 'paragraph', text: '正文' }] }),
    /必须指定有效的公文模板/,
  );
});

test('回执与 doc_read 三档渲染文本均包含 block_id 及按需正文', () => {
  const store = new OfficialDocStore();
  const doc = store.create({
    title: '关于防汛值班的通知',
    docType: 'notice',
    templateId: 'gddf-internal',
    blocks: [
      { kind: 'salutation', text: '各科室：' },
      { kind: 'paragraph', text: '第一段完整正文内容，包含详细部署要求。' },
      { kind: 'paragraph', text: '第二段完整正文内容，包含值班纪律说明。' },
    ],
  });
  const [b0, b1, b2] = doc.blocks;

  // doc_create / doc_edit 回执附带 block_id 索引
  const receipt = renderDocReceiptText('已创建公文', doc);
  assert.ok(receipt.includes(b0.id));
  assert.ok(receipt.includes(b1.id));
  assert.ok(receipt.includes('```doc-ref'));

  // outline 模式：有全部 block_id 与规范报告，不灌整段完整正文标签
  const outlineText = renderDocReadText(doc, 'outline');
  assert.ok(outlineText.includes('块目录索引'));
  assert.ok(outlineText.includes(b1.id));
  assert.ok(outlineText.includes('规范检查问题'));

  // blocks 模式：只回指定块完整内容
  const blocksText = renderDocReadText(doc, 'blocks', [b2]);
  assert.ok(blocksText.includes(b2.id));
  assert.ok(blocksText.includes('第二段完整正文内容'));
  assert.ok(!blocksText.includes('第一段完整正文内容'));

  // full 模式：回传全部块完整内容与 block_id
  const fullText = renderDocReadText(doc, 'full');
  assert.ok(fullText.includes(b0.id));
  assert.ok(fullText.includes('第一段完整正文内容'));
  assert.ok(fullText.includes('第二段完整正文内容'));
});

test('OfficialDocStore 支持创建、片段编辑、持久化重读、检查与删除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ow-rt-test-'));
  const file = join(dir, 'docs.json');
  try {
    const store1 = new OfficialDocStore(file);
    const created = store1.create({
      title: '关于值班的通知。',
      docType: 'notice',
      templateId: 'gddf-internal',
      blocks: [
        { kind: 'salutation', text: '各科室：' },
        { kind: 'paragraph', text: '第一段内容。' },
      ],
    });
    assert.equal(created.version, 1);
    assert.equal(created.reserveHeaderSpace, true);
    assert.equal(created.checkReport.summary.errors, 1, '标题句号被当场检出');

    const pId = created.blocks[1].id;
    const edited = store1.edit({
      docId: created.id,
      title: '关于值班的通知',
      ops: [
        { op: 'replace', blockId: pId, block: { kind: 'paragraph', text: '修正后的第一段内容。' } },
        { op: 'insert_after', afterBlockId: pId, blocks: [{ kind: 'date', text: '2025年9月5日' }] },
      ],
    });
    assert.equal(edited.version, 2);
    assert.equal(edited.blocks.length, 3);
    assert.equal(edited.blocks[1].id, pId, 'replace 保持 blockId 稳定');
    assert.equal(edited.checkReport.summary.errors, 0, '修缮后 error 清零');

    // 从磁盘重读
    const store2 = new OfficialDocStore(file);
    const reloaded = store2.get(created.id);
    assert.equal(reloaded?.version, 2);
    assert.equal(reloaded?.blocks[1].text, '修正后的第一段内容。');

    assert.equal(store2.delete(created.id), true);
    assert.equal(store2.get(created.id), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('页面桥支持 templates.list / docs.export / docs.importDocx 往返', async () => {
  const store = new OfficialDocStore();
  const doc = store.create({
    title: '2025年全省工作总结',
    docType: 'summary',
    templateId: 'gddf-internal',
    reserveHeaderSpace: false,
    blocks: [
      { kind: 'heading', level: 1, text: '一、主要成效' },
      { kind: 'paragraph', text: '各项工作稳步推进。' },
    ],
  });

  const tplRes = await handleOfficialDocRequest(store, 'templates.list', {});
  const tplJson = await tplRes.json();
  assert.equal(tplJson.ok, true);
  assert.equal(tplJson.value.length, 2);

  const exportRes = await handleOfficialDocRequest(store, 'docs.export', { id: doc.id });
  const exportJson = await exportRes.json();
  assert.equal(exportJson.ok, true);
  assert.equal(exportJson.value.fileName, '2025年全省工作总结.docx');
  assert.ok(exportJson.value.base64.length > 100);

  // 把刚导出的 .docx 再导入回来，验证 converters 往返可用
  const importRes = await handleOfficialDocRequest(store, 'docs.importDocx', {
    fileName: exportJson.value.fileName,
    base64: exportJson.value.base64,
    templateId: 'gb9704',
  });
  const importJson = await importRes.json();
  assert.equal(importJson.ok, true);
  assert.equal(importJson.value.templateId, 'gb9704');
  assert.ok(importJson.value.blocks.length >= 2);
});

test('parseTextToDocDraft 能正确识别标题、主送、各级标题、附件与落款', () => {
  const parsed = parseTextToDocDraft(
    [
      '关于开展评估的函',
      '广州市动监所：',
      '一、工作安排',
      '（一）时间节点',
      '正文内容。',
      '附件：专家名单',
      '2025年9月5日',
      '（联系人：张三，联系电话：13800000000）',
      '抄送：办公室。',
    ].join('\n'),
  );
  assert.equal(parsed.title, '关于开展评估的函');
  assert.deepEqual(
    parsed.blocks.map((b) => b.kind),
    ['salutation', 'heading', 'heading', 'paragraph', 'attachment_note', 'date', 'contact', 'cc'],
  );
  assert.equal(parsed.blocks[1].level, 1);
  assert.equal(parsed.blocks[2].level, 2);
});
