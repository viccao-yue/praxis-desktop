import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOfficialDoc } from '../dist/index.js';

test('gb9704 完整版头与正文通过检查（0 error / 0 warn）', () => {
  const report = checkOfficialDoc({
    title: '关于开展年度考核的通知',
    docType: 'notice',
    templateId: 'gb9704',
    version: 1,
    blocks: [
      { id: 'h0', kind: 'security_level', text: '秘密★1年' },
      { id: 'h1', kind: 'header_org', text: '广东省农业农村厅文件' },
      { id: 'h2', kind: 'doc_number', text: '粤农农〔2025〕8号' },
      { id: 'h3', kind: 'signer', text: '签发人：张明' },
      { id: 'b1', kind: 'salutation', text: '各科室：' },
      { id: 'b2', kind: 'heading', level: 1, text: '一、考核范围' },
      { id: 'b3', kind: 'paragraph', text: '全体在编工作人员均应参加年度考核。' },
      { id: 'b4', kind: 'attachment_note', text: '附件：考核评分表' },
      { id: 'b5', kind: 'signature', text: '办公室' },
      { id: 'b6', kind: 'date', text: '2025年12月1日' },
      { id: 'b7', kind: 'cc', text: '抄送：人事处。' },
    ],
  });
  assert.equal(report.summary.errors, 0);
  assert.equal(report.summary.warnings, 0);
});

test('gb9704 缺少可选的密级与签发人仅报 warn 不报 error；省动防模板禁用红头块', () => {
  const gbReport = checkOfficialDoc({
    title: '关于值班的通知',
    docType: 'notice',
    templateId: 'gb9704',
    version: 1,
    blocks: [
      { id: 'h1', kind: 'header_org', text: '省厅文件' },
      { id: 'h2', kind: 'doc_number', text: '粤厅〔2026〕1号' },
      { id: 'b1', kind: 'salutation', text: '各单位：' },
      { id: 'b2', kind: 'paragraph', text: '请做好值班工作。' },
    ],
  });
  assert.equal(gbReport.summary.errors, 0);
  const warnRules = new Set(gbReport.issues.filter((i) => i.severity === 'warn').map((i) => i.rule));
  assert.ok(warnRules.has('DOC-016'), '缺密级 warn');
  assert.ok(warnRules.has('DOC-017'), '缺签发人 warn');

  const gddfReport = checkOfficialDoc({
    title: '关于复评估的函',
    docType: 'letter',
    templateId: 'gddf-internal',
    version: 1,
    blocks: [
      { id: 'h1', kind: 'header_org', text: '不应出现的电子红头' },
      { id: 'b1', kind: 'paragraph', text: '正文内容。' },
    ],
  });
  assert.ok(gddfReport.issues.some((i) => i.rule === 'DOC-008' && i.severity === 'error'));
});

test('精准检出标题句号、半角冒号、非法日期、引用残留与附件位置错误', () => {
  const report = checkOfficialDoc({
    title: '关于开展检查的通知。',
    docType: 'notice',
    templateId: 'gddf-internal',
    version: 1,
    blocks: [
      { id: 'b1', kind: 'salutation', text: '各科室:' },
      { id: 'b2', kind: 'paragraph', text: '按【引用1】文件落实。' },
      { id: 'b3', kind: 'signature', text: '省动防中心' },
      { id: 'b4', kind: 'date', text: '2025-09-05' },
      { id: 'b5', kind: 'attachment_note', text: '附件:名单' },
      { id: 'b6', kind: 'cc', text: '抄送:办公室' },
    ],
  });
  const rules = new Set(report.issues.map((i) => i.rule));
  assert.ok(rules.has('DOC-002'), '标题末尾句号');
  assert.ok(rules.has('DOC-010'), '主送半角冒号');
  assert.ok(rules.has('DOC-007'), '残留【引用N】');
  assert.ok(rules.has('DOC-040'), '日期非中文年月日');
  assert.ok(rules.has('DOC-031'), '附件说明半角冒号');
  assert.ok(rules.has('DOC-032'), '附件说明位于落款之后');
  assert.ok(rules.has('DOC-050'), '抄送半角冒号');
  assert.ok(report.summary.errors >= 7);
});
