import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { OfficialDocStore, renderOfficialDocx, docxFileName, parseInlineBold } from '../dist/index.js';

test('docxFileName 清理非法文件名字符与换行（含字面量 \\n）', () => {
  assert.equal(docxFileName('2025年工作总结\n暨2026年计划'), '2025年工作总结暨2026年计划.docx');
  assert.equal(docxFileName('关于加强推进\\n重点工作的通知'), '关于加强推进重点工作的通知.docx');
  assert.equal(docxFileName('a/b:c*d?'), 'a_b_c_d_.docx');
  assert.equal(docxFileName(''), '公文.docx');
});

test('parseInlineBold 正确切分正文重点加粗片段', () => {
  const segs = parseInlineBold('实现**区域性重大动物疫情零发生**，总体平稳。');
  assert.deepEqual(segs, [
    { text: '实现', bold: false },
    { text: '区域性重大动物疫情零发生', bold: true },
    { text: '，总体平稳。', bold: false },
  ]);
});

test('省动防模板生成确定性 OOXML，含红头空行、行内加粗、联系人居中、分页附件表格与抄送悬挂', async () => {
  const store = new OfficialDocStore();
  const doc = store.create({
    title: '关于开展无规定动物疫病小区复评估工作的函',
    docType: 'letter',
    templateId: 'gddf-internal',
    reserveHeaderSpace: true,
    blocks: [
      { kind: 'salutation', text: '广州市动物卫生监督所：' },
      { kind: 'paragraph', text: '根据省农业农村厅有关安排，实现**区域性重大动物疫情零发生**，请协助做好相关准备工作。' },
      { kind: 'attachment_note', text: '附件：现场评估专家组人员名单' },
      { kind: 'signature', text: '广东省动物疫病预防控制中心\n（广东省动物卫生检疫所）' },
      { kind: 'date', text: '2025年9月5日' },
      { kind: 'contact', text: '（联系人：黄钰，联系电话：13822222101）' },
      { kind: 'appendix_label', text: '附件' },
      { kind: 'appendix_title', text: '现场评估专家组人员名单' },
      {
        kind: 'table',
        text: '',
        table: {
          headers: ['考核组', '姓名', '单位'],
          rows: [['组长', '查云峰', '广东省动物疫病预防控制中心']],
        },
      },
      { kind: 'cc', text: '抄送：省农科院动物卫生研究所、汕尾市动物卫生监督所。' },
    ],
  });

  const first = await renderOfficialDocx(doc);
  const second = await renderOfficialDocx(doc);
  assert.equal(first.fileName, '关于开展无规定动物疫病小区复评估工作的函.docx');
  assert.deepEqual(first.bytes, second.bytes, '相同内容两次导出必须逐字节幂等');

  const zip = await JSZip.loadAsync(first.bytes);
  const docXml = await zip.file('word/document.xml').async('string');
  const stylesXml = await zip.file('word/styles.xml').async('string');
  const relsXml = await zip.file('word/_rels/document.xml.rels').async('string');
  const contentTypesXml = await zip.file('[Content_Types].xml').async('string');
  const footerOdd = await zip.file('word/footer1.xml').async('string');
  const footerEven = await zip.file('word/footer2.xml').async('string');
  const footerFirst = await zip.file('word/footer3.xml').async('string');

  // 28pt 固定行距 = 560 twips（正文段落、样式默认与文档网格一致）
  assert.match(docXml, /w:line="560" w:lineRule="exact"/);
  assert.match(docXml, /w:linePitch="560"/);
  assert.match(stylesXml, /w:line="560" w:lineRule="exact"/);
  // 页边距 上30/右27/下25/左29mm
  assert.match(docXml, /w:top="1701" w:right="1531" w:bottom="1417" w:left="1644"/);
  // 标题二号小标宋 (22pt = 44 half-points)
  assert.match(docXml, /w:eastAsia="方正小标宋简体"/);
  assert.match(docXml, /w:sz w:val="44"/);
  // 行内加粗
  assert.match(docXml, /<w:b\/><w:bCs\/>[\s\S]*?区域性重大动物疫情零发生/);
  // 联系人居中
  assert.match(docXml, /<w:jc w:val="center"\/>[\s\S]*?联系人：黄钰/);
  // 文后附件分页 + 表格
  assert.match(docXml, /<w:pageBreakBefore\/>[\s\S]*?附件/);
  assert.match(docXml, /<w:tbl>[\s\S]*?查云峰[\s\S]*?<\/w:tbl>/);
  // 抄送悬挂 3 字符
  assert.match(docXml, /w:hangingChars="300"/);
  // 首页不同（第 1 页无页码）+ 第 2 页起奇右偶左一字线页码
  assert.match(docXml, /<w:footerReference w:type="first" r:id="rIdFooterFirst"\/>/);
  assert.match(docXml, /<w:titlePg\/>/);
  assert.match(relsXml, /Id="rIdFooterFirst"[^>]*Target="footer3\.xml"/);
  assert.match(contentTypesXml, /PartName="\/word\/footer3\.xml"/);
  assert.doesNotMatch(footerFirst, /PAGE/, '首页页脚不得包含页码域');
  assert.match(footerOdd, /w:jc w:val="right"/);
  assert.match(footerEven, /w:jc w:val="left"/);
  assert.match(footerOdd, /— /);
  assert.match(footerEven, /— /);
});

test('gb9704 模板支持完整电子红头（密级、红头机关、发文字号、签发人、红线）与一字线页码', async () => {
  const store = new OfficialDocStore();
  const doc = store.create({
    title: '关于加强值班工作的通知',
    docType: 'notice',
    templateId: 'gb9704',
    blocks: [
      { kind: 'security_level', text: '秘密★3年' },
      { kind: 'header_org', text: '广东省农业农村厅文件' },
      { kind: 'doc_number', text: '粤农农〔2026〕12号' },
      { kind: 'signer', text: '签发人：张明' },
      { kind: 'salutation', text: '各部门：' },
      { kind: 'paragraph', text: '现就做好值班工作通知如下。' },
    ],
  });
  const rendered = await renderOfficialDocx(doc);
  const zip = await JSZip.loadAsync(rendered.bytes);
  const docXml = await zip.file('word/document.xml').async('string');
  const footerOdd = await zip.file('word/footer1.xml').async('string');

  assert.match(docXml, /w:line="580" w:lineRule="exact"/);
  assert.match(docXml, /w:color w:val="CC0000"[\s\S]*?广东省农业农村厅文件/);
  assert.match(docXml, /w:color="CC0000"/, '包含通栏红色分隔线');
  assert.match(docXml, /粤农农〔2026〕12号/);
  assert.match(docXml, /张明/);
  assert.match(docXml, /秘密★3年/);
  assert.match(footerOdd, /— /);
  assert.doesNotMatch(docXml, /<w:titlePg\/>/, 'gb9704 模板不启用首页隐藏页码');
  assert.equal(zip.file('word/footer3.xml'), null);
});
