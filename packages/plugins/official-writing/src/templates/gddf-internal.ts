import type { DocTemplate } from '../types.js';

/**
 * 模板 2：内部公文（省动防）。
 *
 * 依据广东省动物疫病预防控制中心《发文：排版→打印→盖章→扫描》实操规范与两份真实样文提取：
 * - 无电子红头（使用实体红头纸打印，发文类标题前空 4 行留白；总结/计划类可关闭留白）
 * - 页边距：上 30mm / 下 25mm / 左 29mm / 右 27mm
 * - 全文固定行距：28pt
 * - 公文标题：方正小标宋简体二号（22pt）居中，支持双行主副标题
 * - 一级标题：黑体三号（16pt）；二级标题：楷体_GB2312 三号（16pt）；正文：仿宋_GB2312 三号（16pt）
 * - 附件说明：正文下空 1 行，左空 2 字符，三号仿宋_GB2312
 * - 联系人：置于落款下方居中
 * - 文后附件：另起一页，“附件”二字黑体三号顶格，附件标题同公文标题（小标宋二号居中），表格内容同正文
 * - 抄送：置于页末，无缩进，多行悬挂缩进 3 字符对齐冒号后
 * - 页码：首页无页码，多页从第 2 页起显示（页码为 2），页脚外侧（双左单右），宋体四号（14pt）带左右一字线
 */
export const GDDF_INTERNAL_TEMPLATE: DocTemplate = {
  id: 'gddf-internal',
  name: '内部公文（省动防）',
  description:
    '省动防机关日常发文与汇报规范：无电子红头（发文类标题前空4行套实体红头纸），上30/下25/左29/右27mm、28pt 固定行距、联系人居中、文后附件分页+表格、抄送对齐冒号、首页无页码（第2页起一字线外侧页码）。',
  allowedBlocks: [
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
  paper: { widthMm: 210, heightMm: 297 },
  marginMm: { top: 30, right: 27, bottom: 25, left: 29 },
  lineSpacingPt: 28,
  firstLineIndentChars: 2,
  titleBlankLinesBefore: 4,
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
  contactAlignment: 'center',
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
    omitFirstPage: true,
  },
  sample: {
    title: '关于开展 XXX XXX 工作的函',
    docType: 'letter',
    reserveHeaderSpace: true,
    blocks: [
      { kind: 'salutation', text: 'XXXX（主送机关）：' },
      {
        kind: 'paragraph',
        text: '根据 XXXX 有关安排，拟于 20XX 年 XX 月 XX 日—XX 日开展 XXXX 相关工作。XXXX XXXX XXXX，XXXX XXXX XXXX，请协助配合并做好相关准备工作。',
      },
      { kind: 'heading', level: 1, text: '一、XXXX XXXX（一级标题示例）' },
      {
        kind: 'paragraph',
        text: 'XXXX XXXX XXXX，XXXX XXXX XXXX。请有关单位围绕 XXXX、XXXX 等重点内容提前梳理相关材料。',
      },
      { kind: 'attachment_note', text: '附件：XXXX 相关人员名单' },
      { kind: 'signature', text: 'XXXXXX（单位名称）\n（XXXXXX）' },
      { kind: 'date', text: '20XX年XX月XX日' },
      { kind: 'contact', text: '（联系人：XXX，联系电话：138XXXXXXXX）' },
      { kind: 'appendix_label', text: '附件' },
      { kind: 'appendix_title', text: 'XXXX 相关人员名单' },
      {
        kind: 'table',
        text: '',
        table: {
          headers: ['序号', '姓名', '单位', '职务/职称', '联系电话'],
          rows: [
            ['1', 'XXX', 'XXXXXX', 'XXXX', '138XXXXXXXX'],
            ['2', 'XXX', 'XXXXXX', 'XXXX', '138XXXXXXXX'],
            ['3', 'XXX', 'XXXXXX', 'XXXX', '138XXXXXXXX'],
          ],
        },
      },
      { kind: 'cc', text: '抄送：XXXX、XXXX、XXXX。' },
    ],
  },
  draftRecipe: {
    scenario: '省动防日常函件、通知、汇报、复评估安排（套实体红头纸）',
    defaultDocType: 'letter',
    coreElements: [
      '标题（支持双行主副标题）',
      '主送机关',
      '正文要点（事由依据、时间地点、配合事项）',
      '落款署名与成文日期',
      '联系人与联系电话（落款下居中）',
      '可选：附件说明、文后分页附件与表格、抄送',
    ],
    templateOptions: ['无电子红头（默认开启套实体红头纸留白，标题前空 4 行；总结/计划类可声明关闭留白）'],
    attachmentHint: '如当前会话已附带 Word / PDF / Excel / CSV 材料，请先读取或计算核对附件关键内容与名单/数据后再起草，文后附件表格与正文保持一致。',
  },
};
