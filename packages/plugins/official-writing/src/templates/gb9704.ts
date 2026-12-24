import type { DocTemplate } from '../types.js';

/**
 * 模板 1：党政机关公文（GB/T 9704-2012 最正规红头公文）。
 *
 * 条款依据：
 * - §5.1 A4（210mm × 297mm）
 * - §5.2.1 天头 37mm、订口 28mm、版心 156mm × 225mm（下 35mm、右 26mm）
 * - §5.2.2 / §5.2.3 正文三号仿宋_GB2312（16pt），每面 22 行、每行 28 字，固定行距 29pt，首行缩进 2 字
 * - §7.2 版头：密级/紧急程度（黑体三号，可选）、发文机关标志（红头，方正小标宋简体红色居中）、
 *   发文字号（仿宋三号居中；含签发人时居左空一字）、签发人（仿宋三号+楷体三号姓名，可选）、红色分隔线（通栏 #CC0000）
 * - §7.3.1 标题二号方正小标宋简体（22pt）居中
 * - §7.5 页码四号宋体（14pt）半角阿拉伯数字，左右一字线，单页居右、双页居左，距版心下边缘 7mm
 */
export const GB9704_TEMPLATE: DocTemplate = {
  id: 'gb9704',
  name: '党政机关公文（GB/T 9704）',
  description:
    '严格遵循 GB/T 9704-2012 国标红头公文：含电子红头、发文字号、红色分隔线（可选密级与签发人），A4 上37/下35/左28/右26mm、29pt 固定行距、四号宋体一字线外侧页码。',
  allowedBlocks: [
    'security_level',
    'header_org',
    'doc_number',
    'signer',
    'salutation',
    'heading',
    'paragraph',
    'attachment_note',
    'signature',
    'date',
    'contact',
    'cc',
    'appendix_label',
    'appendix_title',
    'table',
  ],
  electronicHeader: {
    orgFont: { eastAsia: '方正小标宋简体', latin: 'Times New Roman', sizePt: 36, bold: false },
    orgColorHex: '#CC0000',
    dividerColorHex: '#CC0000',
    securityFont: { eastAsia: '黑体', latin: 'Times New Roman', sizePt: 16 },
    docNumberFont: { eastAsia: '仿宋_GB2312', latin: 'Times New Roman', sizePt: 16 },
    signerFont: { eastAsia: '楷体_GB2312', latin: 'Times New Roman', sizePt: 16 },
  },
  paper: { widthMm: 210, heightMm: 297 },
  marginMm: { top: 37, right: 26, bottom: 35, left: 28 },
  lineSpacingPt: 29,
  firstLineIndentChars: 2,
  titleBlankLinesBefore: 0,
  fonts: {
    title: { eastAsia: '方正小标宋简体', latin: 'Times New Roman', sizePt: 22 },
    heading1: { eastAsia: '黑体', latin: 'Times New Roman', sizePt: 16 },
    heading2: { eastAsia: '楷体_GB2312', latin: 'Times New Roman', sizePt: 16 },
    heading3: { eastAsia: '仿宋_GB2312', latin: 'Times New Roman', sizePt: 16, bold: false },
    heading4: { eastAsia: '仿宋_GB2312', latin: 'Times New Roman', sizePt: 16, bold: false },
    body: { eastAsia: '仿宋_GB2312', latin: 'Times New Roman', sizePt: 16 },
    appendixLabel: { eastAsia: '黑体', latin: 'Times New Roman', sizePt: 16 },
    appendixTitle: { eastAsia: '方正小标宋简体', latin: 'Times New Roman', sizePt: 22 },
    tableHeader: { eastAsia: '仿宋_GB2312', latin: 'Times New Roman', sizePt: 14, bold: true },
    tableCell: { eastAsia: '仿宋_GB2312', latin: 'Times New Roman', sizePt: 14 },
  },
  signatureRightIndentChars: 4,
  contactAlignment: 'left',
  attachmentNote: {
    blankLinesBefore: 1,
    indentChars: 2,
  },
  ccHangingChars: 3,
  pageNumber: {
    fontEastAsia: '宋体',
    sizePt: 14,
    alignment: 'outside',
    decorator: '一字线',
    distanceFromBodyMm: 7,
  },
  sample: {
    title: '关于 XXX XXX XXX 工作的通知',
    docType: 'notice',
    reserveHeaderSpace: false,
    blocks: [
      { kind: 'security_level', text: '秘密★X年' },
      { kind: 'header_org', text: 'XXXXXX文件' },
      { kind: 'doc_number', text: 'X发〔20XX〕XX号' },
      { kind: 'signer', text: '签发人：XXX' },
      { kind: 'salutation', text: '各有关单位（XXXX）：' },
      {
        kind: 'paragraph',
        text: '为做好 XXXX 相关工作，进一步规范 XXXX、XXXX，切实提升 XXXX 水平，现就有关事项通知如下。',
      },
      { kind: 'heading', level: 1, text: '一、XXXX XXXX（一级标题示例）' },
      {
        kind: 'paragraph',
        text: '各单位要按照 XXXX 要求，认真落实 XXXX、XXXX 和 XXXX 等措施，全面推进 XXXX 各项任务，确保 XXXX 取得实效。',
      },
      { kind: 'heading', level: 1, text: '二、XXXX XXXX（一级标题示例）' },
      {
        kind: 'paragraph',
        text: '请各有关单位于 20XX 年 XX 月 XX 日前，将 XXXX 工作进展及相关材料汇总报送至 XXXX 部门。',
      },
      { kind: 'attachment_note', text: '附件：XXXX 重点任务分工表' },
      { kind: 'signature', text: 'XXXXXX（发文机关名称）' },
      { kind: 'date', text: '20XX年XX月XX日' },
      { kind: 'cc', text: '抄送：XXXX、XXXX、各有关单位。' },
    ],
  },
  draftRecipe: {
    scenario: '正式红头发文、通知、请示、批复等对外行文',
    defaultDocType: 'notice',
    coreElements: [
      '标题（发文机关/事由/文种）',
      '发文机关标志与发文字号（如 粤农农〔2026〕XX号）',
      '主送机关',
      '正文要点（背景依据、具体事项、工作要求）',
      '落款署名与成文日期',
      '可选：密级/紧急程度、签发人、附件说明、抄送',
    ],
    templateOptions: ['启用电子红头（红色发文机关标志 + 发文字号 + 通栏红线）', '关闭套红头留白'],
    attachmentHint: '如当前会话已附带 Word / PDF / Excel / CSV 材料，请先读取或计算核对附件关键内容与数据后再起草，并保留准确出处。',
  },
};
