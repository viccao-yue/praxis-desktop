import JSZip from 'jszip';
import type { DocBlock, DocTableData, DocTemplate, FontSpec, OfficialDoc } from '../types.js';
import { resolveTemplate } from '../templates/index.js';

/**
 * 模板驱动的纯函数 OOXML `.docx` 生成器（WPS / Microsoft Office 兼容）。
 *
 * 零外部进程、仅依赖 `jszip`；固定 zip 时间戳保证相同输入生成逐字节一致的 `.docx`。
 * 支持 GB/T 9704 电子红头版头（密级、红头发文机关标志、发文字号、签发人、通栏红色分隔线）
 * 与省动防内部公文（套红头留白、双行标题、行内加粗、联系人居中、分页文后附件表格、抄送悬挂）。
 */

const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FIXED_ZIP_DATE = new Date('1980-01-01T00:00:00.000Z');

const xml = (text: string): string =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** 1 mm = 1440 / 25.4 twips */
const mmToTwips = (mm: number): number => Math.round((mm * 1440) / 25.4);
/** 1 pt = 20 twips */
const ptToTwips = (pt: number): number => Math.round(pt * 20);
/** 字号半磅（w:sz） */
const ptToHalfPoints = (pt: number): number => Math.round(pt * 2);
/** 按字号折算字符数 → twips */
const charsToTwips = (chars: number, sizePt: number): number => Math.round(chars * sizePt * 20);

export interface RenderedDocx {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mimeType: typeof DOCX_MIME_TYPE;
}

/** 文件系统安全的 `.docx` 下载名。 */
export function docxFileName(title: string): string {
  const stem = title
    .replace(/\\r\\n|\\n|\r?\n/g, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 120);
  return `${stem || '公文'}.docx`;
}

interface TextSegment {
  readonly text: string;
  readonly bold: boolean;
}

/** 解析正文中的行内 `**加粗**` 片段（兼容省动防长文总结重点加粗）。 */
export function parseInlineBold(text: string): readonly TextSegment[] {
  const segments: TextSegment[] = [];
  const regex = /\*\*([^*]+)\*\*/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > cursor) {
      segments.push({ text: text.slice(cursor, match.index), bold: false });
    }
    segments.push({ text: match[1]!, bold: true });
    cursor = regex.lastIndex;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), bold: false });
  }
  return segments.length > 0 ? segments : [{ text, bold: false }];
}

function rPrXml(font: FontSpec, extraBold = false, colorHex = '000000'): string {
  const sz = ptToHalfPoints(font.sizePt);
  const boldTag = font.bold || extraBold ? '<w:b/><w:bCs/>' : '';
  const color = colorHex.replace(/^#/, '');
  return `<w:rPr><w:rFonts w:ascii="${xml(font.latin)}" w:hAnsi="${xml(font.latin)}" w:eastAsia="${xml(font.eastAsia)}" w:cs="${xml(font.latin)}"/>${boldTag}<w:color w:val="${xml(color)}"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
}

function runsXml(text: string, font: FontSpec, allowInlineBold: boolean, colorHex = '000000'): string {
  const segments = allowInlineBold ? parseInlineBold(text) : [{ text, bold: false }];
  return segments
    .map((seg) => {
      const content = seg.text
        .split(/\r\n|\r|\n/)
        .map((line) => `<w:t xml:space="preserve">${xml(line)}</w:t>`)
        .join('<w:br/>');
      return `<w:r>${rPrXml(font, seg.bold, colorHex)}${content}</w:r>`;
    })
    .join('');
}

interface ParagraphOptions {
  readonly alignment?: 'left' | 'center' | 'right' | 'both';
  readonly firstLineChars?: number;
  readonly leftChars?: number;
  readonly rightChars?: number;
  readonly hangingChars?: number;
  readonly pageBreakBefore?: boolean;
  readonly lineSpacingPt?: number;
  readonly allowInlineBold?: boolean;
  readonly colorHex?: string;
  readonly bottomBorder?: { readonly colorHex: string; readonly sizeEighthsPt: number };
  readonly spaceAfterPt?: number;
  readonly baseSizePt: number;
}

function paragraphXml(text: string, font: FontSpec, opts: ParagraphOptions): string {
  const pPr: string[] = [];
  if (opts.pageBreakBefore) pPr.push('<w:pageBreakBefore/>');
  if (opts.bottomBorder) {
    const color = opts.bottomBorder.colorHex.replace(/^#/, '');
    pPr.push(`<w:pBdr><w:bottom w:val="single" w:sz="${opts.bottomBorder.sizeEighthsPt}" w:space="6" w:color="${xml(color)}"/></w:pBdr>`);
  }
  if (opts.alignment) pPr.push(`<w:jc w:val="${opts.alignment}"/>`);
  if (opts.lineSpacingPt !== undefined || opts.spaceAfterPt !== undefined) {
    const after = opts.spaceAfterPt !== undefined ? ptToTwips(opts.spaceAfterPt) : 0;
    const lineAttr = opts.lineSpacingPt !== undefined ? ` w:line="${ptToTwips(opts.lineSpacingPt)}" w:lineRule="exact"` : '';
    pPr.push(`<w:spacing w:before="0" w:after="${after}"${lineAttr}/>`);
  }
  const ind: string[] = [];
  if (opts.hangingChars) {
    const left = Math.max(opts.leftChars ?? 0, opts.hangingChars);
    ind.push(
      `w:leftChars="${left * 100}"`,
      `w:left="${charsToTwips(left, opts.baseSizePt)}"`,
      `w:hangingChars="${opts.hangingChars * 100}"`,
      `w:hanging="${charsToTwips(opts.hangingChars, opts.baseSizePt)}"`,
    );
  } else {
    if (opts.leftChars) {
      ind.push(`w:leftChars="${opts.leftChars * 100}"`, `w:left="${charsToTwips(opts.leftChars, opts.baseSizePt)}"`);
    }
    if (opts.firstLineChars) {
      ind.push(
        `w:firstLineChars="${opts.firstLineChars * 100}"`,
        `w:firstLine="${charsToTwips(opts.firstLineChars, opts.baseSizePt)}"`,
      );
    }
  }
  if (opts.rightChars) {
    ind.push(`w:rightChars="${opts.rightChars * 100}"`, `w:right="${charsToTwips(opts.rightChars, opts.baseSizePt)}"`);
  }
  if (ind.length > 0) pPr.push(`<w:ind ${ind.join(' ')}/>`);
  const body = text === '' ? '' : runsXml(text, font, opts.allowInlineBold ?? false, opts.colorHex);
  return `<w:p>${pPr.length > 0 ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${body}</w:p>`;
}

function blankParagraphs(count: number, template: DocTemplate): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(
      paragraphXml('', template.fonts.body, {
        lineSpacingPt: template.lineSpacingPt,
        baseSizePt: template.fonts.body.sizePt,
      }),
    );
  }
  return out;
}

/**
 * GB/T 9704 §7.2.5/7.2.6：有签发人时，发文字号居左空1字、签发人居右空1字同行排布，底部带通栏红色分隔线。
 */
function docNumberWithSignerXml(docNumberText: string, signerText: string, template: DocTemplate): string {
  const header = template.electronicHeader!;
  const contentWidthMm = template.paper.widthMm - template.marginMm.left - template.marginMm.right;
  const totalWidthTwips = mmToTwips(contentWidthMm);
  const half = Math.floor(totalWidthTwips / 2);
  const dividerColor = header.dividerColorHex.replace(/^#/, '');

  const signerMatch = /^(签发人[：:])(.*)$/.exec(signerText.trim());
  const signerRuns = signerMatch
    ? `<w:r>${rPrXml(header.docNumberFont)}<w:t xml:space="preserve">${xml(signerMatch[1]!)}</w:t></w:r>` +
      `<w:r>${rPrXml(header.signerFont)}<w:t xml:space="preserve">${xml(signerMatch[2]!.trim())}</w:t></w:r>`
    : runsXml(signerText, header.signerFont, false);

  const leftP = `<w:p><w:pPr><w:jc w:val="left"/><w:ind w:leftChars="100" w:left="${charsToTwips(1, header.docNumberFont.sizePt)}"/><w:spacing w:before="0" w:after="120" w:line="${ptToTwips(template.lineSpacingPt)}" w:lineRule="exact"/></w:pPr>${runsXml(docNumberText, header.docNumberFont, false)}</w:p>`;
  const rightP = `<w:p><w:pPr><w:jc w:val="right"/><w:ind w:rightChars="100" w:right="${charsToTwips(1, header.docNumberFont.sizePt)}"/><w:spacing w:before="0" w:after="120" w:line="${ptToTwips(template.lineSpacingPt)}" w:lineRule="exact"/></w:pPr>${signerRuns}</w:p>`;

  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${totalWidthTwips}" w:type="dxa"/><w:jc w:val="center"/>` +
    `<w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/>` +
    `<w:bottom w:val="single" w:sz="18" w:space="0" w:color="${xml(dividerColor)}"/></w:tblBorders></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${half}"/><w:gridCol w:w="${totalWidthTwips - half}"/></w:tblGrid>` +
    `<w:tr><w:tc><w:tcPr><w:tcW w:w="${half}" w:type="dxa"/></w:tcPr>${leftP}</w:tc>` +
    `<w:tc><w:tcPr><w:tcW w:w="${totalWidthTwips - half}" w:type="dxa"/></w:tcPr>${rightP}</w:tc></w:tr></w:tbl>`
  );
}

function tableXml(table: DocTableData, template: DocTemplate): string {
  const colCount = Math.max(
    table.headers.length,
    ...table.rows.map((r) => r.length),
    1,
  );
  const contentWidthMm = template.paper.widthMm - template.marginMm.left - template.marginMm.right;
  const totalWidthTwips = mmToTwips(contentWidthMm);
  const colWidthTwips = Math.floor(totalWidthTwips / colCount);
  const tblGrid = Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidthTwips}"/>`).join('');

  const renderRow = (cells: readonly string[], isHeader: boolean): string => {
    const font = isHeader ? template.fonts.tableHeader : template.fonts.tableCell;
    const trPr = isHeader ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
    const tds = Array.from({ length: colCount }, (_, idx) => {
      const value = cells[idx] ?? '';
      const p = paragraphXml(value, font, {
        alignment: 'center',
        lineSpacingPt: Math.min(template.lineSpacingPt, 24),
        baseSizePt: font.sizePt,
      });
      return `<w:tc><w:tcPr><w:tcW w:w="${colWidthTwips}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${p}</w:tc>`;
    }).join('');
    return `<w:tr>${trPr}${tds}</w:tr>`;
  };

  const rows: string[] = [];
  if (table.headers.length > 0) rows.push(renderRow(table.headers, true));
  for (const row of table.rows) rows.push(renderRow(row, false));

  return `<w:tbl><w:tblPr><w:tblW w:w="${totalWidthTwips}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders><w:top w:val="single" w:sz="6" w:space="0" w:color="000000"/><w:left w:val="single" w:sz="6" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="6" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="6" w:space="0" w:color="000000"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tblBorders><w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${tblGrid}</w:tblGrid>${rows.join('')}</w:tbl>`;
}

function footerPageNumberXml(alignment: 'left' | 'right' | 'center', template: DocTemplate): string {
  const pn = template.pageNumber;
  const sz = ptToHalfPoints(pn.sizePt);
  const rPr = `<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${xml(pn.fontEastAsia)}"/><w:color w:val="000000"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
  const dash = pn.decorator === '一字线' ? `<w:r>${rPr}<w:t xml:space="preserve">— </w:t></w:r>` : '';
  const dashAfter = pn.decorator === '一字线' ? `<w:r>${rPr}<w:t xml:space="preserve"> —</w:t></w:r>` : '';
  const ind =
    alignment === 'right'
      ? `<w:ind w:rightChars="100" w:right="${charsToTwips(1, pn.sizePt)}"/>`
      : alignment === 'left'
        ? `<w:ind w:leftChars="100" w:left="${charsToTwips(1, pn.sizePt)}"/>`
        : '';
  const field = `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>1</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="${alignment}"/>${ind}</w:pPr>${dash}${field}${dashAfter}</w:p></w:ftr>`;
}

function emptyFooterXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p/></w:ftr>`;
}

function headingFontOf(template: DocTemplate, level?: 1 | 2 | 3 | 4): FontSpec {
  if (level === 1) return template.fonts.heading1;
  if (level === 2) return template.fonts.heading2;
  if (level === 4) return template.fonts.heading4;
  return template.fonts.heading3;
}

const HEADER_KINDS = new Set<DocBlock['kind']>(['security_level', 'header_org', 'doc_number', 'signer']);

function renderElectronicHeaderXml(doc: OfficialDoc, template: DocTemplate): string[] {
  const header = template.electronicHeader;
  if (!header) return [];

  const securityBlocks = doc.blocks.filter((b) => b.kind === 'security_level' && b.text.trim());
  const orgBlock = doc.blocks.find((b) => b.kind === 'header_org' && b.text.trim());
  const docNumBlock = doc.blocks.find((b) => b.kind === 'doc_number' && b.text.trim());
  const signerBlock = doc.blocks.find((b) => b.kind === 'signer' && b.text.trim());

  if (securityBlocks.length === 0 && !orgBlock && !docNumBlock && !signerBlock) return [];

  const parts: string[] = [];
  for (const sb of securityBlocks) {
    parts.push(
      paragraphXml(sb.text.trim(), header.securityFont, {
        alignment: 'left',
        lineSpacingPt: template.lineSpacingPt,
        baseSizePt: header.securityFont.sizePt,
      }),
    );
  }

  if (orgBlock) {
    const orgLines = orgBlock.text.split(/\\r\\n|\\n|\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (const line of orgLines) {
      parts.push(
        paragraphXml(line, header.orgFont, {
          alignment: 'center',
          colorHex: header.orgColorHex,
          lineSpacingPt: Math.max(header.orgFont.sizePt + 8, 44),
          spaceAfterPt: 8,
          baseSizePt: header.orgFont.sizePt,
        }),
      );
    }
  }

  if (docNumBlock && signerBlock) {
    parts.push(docNumberWithSignerXml(docNumBlock.text.trim(), signerBlock.text.trim(), template));
  } else if (docNumBlock) {
    parts.push(
      paragraphXml(docNumBlock.text.trim(), header.docNumberFont, {
        alignment: 'center',
        lineSpacingPt: template.lineSpacingPt,
        bottomBorder: { colorHex: header.dividerColorHex, sizeEighthsPt: 18 },
        spaceAfterPt: 10,
        baseSizePt: header.docNumberFont.sizePt,
      }),
    );
  } else if (signerBlock) {
    parts.push(
      paragraphXml(signerBlock.text.trim(), header.signerFont, {
        alignment: 'right',
        rightChars: 1,
        lineSpacingPt: template.lineSpacingPt,
        bottomBorder: { colorHex: header.dividerColorHex, sizeEighthsPt: 18 },
        spaceAfterPt: 10,
        baseSizePt: header.signerFont.sizePt,
      }),
    );
  } else if (orgBlock) {
    // 只有红头机关标志、无发文字号时也补通栏红色分隔线
    parts.push(
      paragraphXml('', header.docNumberFont, {
        alignment: 'center',
        lineSpacingPt: 12,
        bottomBorder: { colorHex: header.dividerColorHex, sizeEighthsPt: 18 },
        spaceAfterPt: 10,
        baseSizePt: header.docNumberFont.sizePt,
      }),
    );
  }

  // 红线下空一行接公文标题
  parts.push(...blankParagraphs(1, template));
  return parts;
}

function renderBlocksXml(doc: OfficialDoc, template: DocTemplate): string {
  const parts: string[] = [];
  const baseSizePt = template.fonts.body.sizePt;

  // 1) 版头：电子红头（如 gb9704）或实体红头留白（如 gddf-internal）
  if (template.electronicHeader) {
    parts.push(...renderElectronicHeaderXml(doc, template));
  } else if (doc.reserveHeaderSpace && template.titleBlankLinesBefore > 0) {
    parts.push(...blankParagraphs(template.titleBlankLinesBefore, template));
  }

  // 2) 公文标题（支持 \n 或字面量 \\n 显式双行标题）
  const titleLines = doc.title.split(/\\r\\n|\\n|\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (const line of titleLines.length > 0 ? titleLines : ['公文']) {
    parts.push(
      paragraphXml(line, template.fonts.title, {
        alignment: 'center',
        lineSpacingPt: template.lineSpacingPt,
        baseSizePt: template.fonts.title.sizePt,
      }),
    );
  }
  // 标题下空一行
  parts.push(...blankParagraphs(1, template));

  // 3) 逐块渲染（跳过已于版头渲染的块）
  let prevKind: DocBlock['kind'] | undefined;
  let seenAppendix = false;

  for (const block of doc.blocks) {
    if (HEADER_KINDS.has(block.kind)) continue;

    switch (block.kind) {
      case 'salutation':
        parts.push(
          paragraphXml(block.text, template.fonts.body, {
            alignment: 'left',
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt,
          }),
        );
        break;
      case 'heading':
        parts.push(
          paragraphXml(block.text, headingFontOf(template, block.level), {
            alignment: 'both',
            firstLineChars: template.firstLineIndentChars,
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt,
          }),
        );
        break;
      case 'paragraph':
        parts.push(
          paragraphXml(block.text, template.fonts.body, {
            alignment: 'both',
            firstLineChars: template.firstLineIndentChars,
            lineSpacingPt: template.lineSpacingPt,
            allowInlineBold: true,
            baseSizePt,
          }),
        );
        break;
      case 'attachment_note':
        if (prevKind !== 'attachment_note' && template.attachmentNote.blankLinesBefore > 0) {
          parts.push(...blankParagraphs(template.attachmentNote.blankLinesBefore, template));
        }
        parts.push(
          paragraphXml(block.text, template.fonts.body, {
            alignment: 'left',
            leftChars: template.attachmentNote.indentChars,
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt,
          }),
        );
        break;
      case 'signature': {
        if (prevKind !== 'signature') {
          parts.push(...blankParagraphs(2, template));
        }
        const sigLines = block.text.split(/\\r\\n|\\n|\r?\n/).map((s) => s.trim()).filter(Boolean);
        for (const line of sigLines) {
          parts.push(
            paragraphXml(line, template.fonts.body, {
              alignment: 'right',
              rightChars: template.signatureRightIndentChars,
              lineSpacingPt: template.lineSpacingPt,
              baseSizePt,
            }),
          );
        }
        break;
      }
      case 'date':
        parts.push(
          paragraphXml(block.text, template.fonts.body, {
            alignment: 'right',
            rightChars: template.signatureRightIndentChars,
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt,
          }),
        );
        break;
      case 'contact':
        parts.push(
          paragraphXml(block.text, template.fonts.body, {
            alignment: template.contactAlignment,
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt,
          }),
        );
        break;
      case 'cc':
        if (prevKind !== 'cc') {
          parts.push(...blankParagraphs(1, template));
        }
        parts.push(
          paragraphXml(block.text, template.fonts.body, {
            alignment: 'both',
            hangingChars: template.ccHangingChars,
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt,
          }),
        );
        break;
      case 'appendix_label':
        parts.push(
          paragraphXml(block.text, template.fonts.appendixLabel, {
            alignment: 'left',
            pageBreakBefore: true,
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt,
          }),
        );
        seenAppendix = true;
        break;
      case 'appendix_title':
        parts.push(
          paragraphXml(block.text, template.fonts.appendixTitle, {
            alignment: 'center',
            pageBreakBefore: !seenAppendix && prevKind !== 'appendix_label',
            lineSpacingPt: template.lineSpacingPt,
            baseSizePt: template.fonts.appendixTitle.sizePt,
          }),
        );
        seenAppendix = true;
        break;
      case 'table':
        if (block.table) {
          parts.push(tableXml(block.table, template));
        }
        break;
    }
    prevKind = block.kind;
  }

  return parts.join('');
}

/**
 * 将托管公文对象按其锁定的模板渲染为 `.docx` 字节。
 */
export async function renderOfficialDocx(doc: OfficialDoc, templateOverride?: DocTemplate): Promise<RenderedDocx> {
  const template = templateOverride ?? resolveTemplate(doc.templateId);
  const zip = new JSZip();
  const put = (path: string, content: string) => zip.file(path, content, { date: FIXED_ZIP_DATE });

  const outside = template.pageNumber.alignment === 'outside';
  const omitFirstPage = template.pageNumber.omitFirstPage === true;
  const footerDistMm = Math.max(5, template.marginMm.bottom - template.pageNumber.distanceFromBodyMm - 4);
  const sectPr =
    `<w:sectPr>` +
    `<w:footerReference w:type="default" r:id="rIdFooterOdd"/>` +
    (outside ? `<w:footerReference w:type="even" r:id="rIdFooterEven"/>` : '') +
    (omitFirstPage ? `<w:footerReference w:type="first" r:id="rIdFooterFirst"/>` : '') +
    `<w:pgSz w:w="${mmToTwips(template.paper.widthMm)}" w:h="${mmToTwips(template.paper.heightMm)}"/>` +
    `<w:pgMar w:top="${mmToTwips(template.marginMm.top)}" w:right="${mmToTwips(template.marginMm.right)}" w:bottom="${mmToTwips(template.marginMm.bottom)}" w:left="${mmToTwips(template.marginMm.left)}" w:header="${mmToTwips(15)}" w:footer="${mmToTwips(footerDistMm)}" w:gutter="0"/>` +
    (omitFirstPage ? `<w:titlePg/>` : '') +
    `<w:docGrid w:type="lines" w:linePitch="${ptToTwips(template.lineSpacingPt)}"/>` +
    `</w:sectPr>`;

  const bodyXml = renderBlocksXml(doc, template);
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<w:body>${bodyXml}${sectPr}</w:body></w:document>`;

  const bodyFont = template.fonts.body;
  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults><w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="${xml(bodyFont.latin)}" w:hAnsi="${xml(bodyFont.latin)}" w:eastAsia="${xml(bodyFont.eastAsia)}" w:cs="${xml(bodyFont.latin)}"/>` +
    `<w:color w:val="000000"/><w:sz w:val="${ptToHalfPoints(bodyFont.sizePt)}"/><w:szCs w:val="${ptToHalfPoints(bodyFont.sizePt)}"/>` +
    `</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>` +
    `<w:spacing w:before="0" w:after="0" w:line="${ptToTwips(template.lineSpacingPt)}" w:lineRule="exact"/>` +
    `</w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    `</w:styles>`;

  const settingsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    (outside ? '<w:evenAndOddHeaders/>' : '') +
    `<w:defaultTabStop w:val="420"/>` +
    `</w:settings>`;

  const relsEntries = [
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    `<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>`,
    `<Relationship Id="rIdFooterOdd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`,
  ];
  if (outside) {
    relsEntries.push(
      `<Relationship Id="rIdFooterEven" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/>`,
    );
  }
  if (omitFirstPage) {
    relsEntries.push(
      `<Relationship Id="rIdFooterFirst" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer3.xml"/>`,
    );
  }

  const contentTypeOverrides = [
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`,
    `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>`,
    `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`,
  ];
  if (outside) {
    contentTypeOverrides.push(
      `<Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`,
    );
  }
  if (omitFirstPage) {
    contentTypeOverrides.push(
      `<Override PartName="/word/footer3.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`,
    );
  }

  put(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${contentTypeOverrides.join('')}</Types>`,
  );
  put(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  put('word/document.xml', documentXml);
  put('word/styles.xml', stylesXml);
  put('word/settings.xml', settingsXml);
  put('word/footer1.xml', footerPageNumberXml(outside ? 'right' : 'center', template));
  if (outside) {
    put('word/footer2.xml', footerPageNumberXml('left', template));
  }
  if (omitFirstPage) {
    put('word/footer3.xml', emptyFooterXml());
  }
  put(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relsEntries.join('')}</Relationships>`,
  );

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return {
    bytes,
    fileName: docxFileName(doc.title),
    mimeType: DOCX_MIME_TYPE,
  };
}
