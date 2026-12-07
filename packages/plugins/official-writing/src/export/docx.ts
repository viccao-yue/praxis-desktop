import JSZip from 'jszip';
import type { OfficeBlockInput, OfficeChart, OfficeDocumentLayout } from 'workdsh-contracts/office';

/**
 * 公公文 `.docx` 生成器：区块 + GB/T 9704 版式 → OOXML 字节。
 *
 * 为什么写作插件自己产 docx，而不是调 office 插件的 `renderDocx`：
 * - `workdsh-plugin-office` 不在本仓库的组合里（`profiles/shared/composition.json`
 *   的 `productBundles` 只有 6 个业务插件），公文写作必须**脱离 office 也能导出**，
 *   否则 Desktop 装完就没有导出按钮。
 * - 导出链路里唯一真正需要 office 的只是「块 → docx」这一段。把它做成纯函数后，
 *   写作插件不再依赖 agent 工具往返（旧实现要经 `content_export` 工具 + bash
 *   交付再读回字节），页面点击导出即可当场拿到字节。
 *
 * 生成逻辑与 office 的 OOXML 生成器同源（同一作者的同一份实现，逐字节对齐）：
 * 页面/页边距/固定行距/首行缩进/页码/页眉页脚、段落缩进与悬挂、run 字体字号与
 * 加粗/斜体/下划线/删除线、表格与列表。**不支持**图片与图表（公文正文不含，
 * 那两条分支需要 exceljs 与媒体部件，留在 office 里）。
 */

const xml = (text: string): string =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** 1 mm = 1440/25.4 twips。 */
const mmToTwips = (mm: number): number => Math.round((mm * 1440) / 25.4);
/** 字号用半磅（`w:sz`）。 */
const ptToHalfPoints = (pt: number): number => Math.round(pt * 2);
/** 按字号折算的字符数 → twips 首行缩进（1 pt = 20 twips）。 */
const charsToTwips = (chars: number, sizePt: number): number => Math.round(chars * sizePt * 20);

const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 渲染入参：标题 + 区块 + 可选版式。与 office `renderDocx` 的语义一一对应。 */
export interface OfficialDocxInput {
  readonly title: string;
  readonly blocks: OfficeBlockInput[];
  readonly layout?: OfficeDocumentLayout;
}

/** 渲染产物。`bytes` 为纯 `.docx`（OOXML zip），`fileName` 已做文件系统安全化。 */
export interface OfficialDocxBytes {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mimeType: typeof DOCX_MIME_TYPE;
}

/** `.docx` 下载文件名（标题 → 文件系统安全名）。与 office 的 `docxFileName` 同规则。 */
export function docxFileName(title: string): string {
  const stem = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 120);
  return `${stem || '公文'}.docx`;
}

/**
 * 区块 + 版式 → `.docx`。
 *
 * 固定 zip 内每个部件的时间戳（1980-01-01），因此同一份冻结内容重试时产出
 * **逐字节相同**的文档——幂等、可对账、可缓存。
 *
 * @param input 标题、区块与可选 GB/T 9704 版式。
 * @returns docx 字节与交付元数据。
 */
export async function renderOfficialDocx(input: OfficialDocxInput): Promise<OfficialDocxBytes> {
  const zip = new JSZip();
  const layout = input.layout;
  const numbers: { abstract: string; num: string }[] = [];
  const listStack: { type: string; start: number; numId: number }[] = [];

  function paragraphXml(block: OfficeBlockInput, firstLine?: { chars: number; twips: number }, charTwips = 240): string {
    const paragraph: string[] = [];
    if (block.type === 'heading') paragraph.push(`<w:pStyle w:val="Heading${block.level ?? 1}"/>`);
    const style = block.style;
    if (style?.alignment) paragraph.push(`<w:jc w:val="${style.alignment === 'justify' ? 'both' : style.alignment}"/>`);
    if (style?.lineHeight) paragraph.push(`<w:spacing w:line="${Math.round(style.lineHeight * 240)}" w:lineRule="auto"/>`);
    const list = block.list;
    if (!list) listStack.length = 0;
    else {
      listStack.length = Math.min(listStack.length, list.depth + 1);
      const previous = listStack[list.depth];
      const start = list.start ?? 1;
      if (!previous || previous.type !== list.type || previous.start !== start) {
        listStack.length = list.depth;
        const numId = numbers.length + 1;
        const levels = Array.from({ length: 6 }, (_, level) =>
          `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${list.type === 'bullet' ? 'bullet' : 'decimal'}"/><w:lvlText w:val="${list.type === 'bullet' ? ['•', '◦', '▪'][level % 3] : `%${level + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${720 * (level + 1)}"/></w:tabs><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
        numbers.push({
          abstract: `<w:abstractNum w:abstractNumId="${numId}"><w:multiLevelType w:val="multilevel"/>${levels}</w:abstractNum>`,
          num: `<w:num w:numId="${numId}"><w:abstractNumId w:val="${numId}"/><w:lvlOverride w:ilvl="${list.depth}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`,
        });
        listStack.push({ type: list.type, start, numId });
      }
      if (!list.continuation) paragraph.push(`<w:numPr><w:ilvl w:val="${list.depth}"/><w:numId w:val="${listStack[list.depth]!.numId}"/></w:numPr>`);
    }
    const left = (list ? 720 * (list.depth + 1) : 0) + (style?.indent ?? 0) * 360 + (style?.indentChars ? Math.round(style.indentChars * charTwips) : 0);
    const hanging = style?.hangingChars ? Math.round(style.hangingChars * charTwips) : 0;
    const indAttrs: string[] = [];
    const bodyLeft = hanging ? Math.max(left, hanging) : left;
    if (bodyLeft) indAttrs.push(`w:left="${bodyLeft}"`);
    if (hanging) indAttrs.push(`w:hanging="${hanging}"`);
    if (list && !list.continuation) indAttrs.push('w:hanging="360"');
    if (firstLine && !hanging && !style?.indentChars) {
      indAttrs.push(`w:firstLineChars="${firstLine.chars * 100}"`, `w:firstLine="${firstLine.twips}"`);
    }
    if (indAttrs.length) paragraph.push(`<w:ind ${indAttrs.join(' ')}/>`);
    const runs = block.runs
      .map((run) => {
        const marks = run.marks
          .map((mark) => ({ bold: '<w:b/>', italic: '<w:i/>', underline: '<w:u w:val="single"/>', strike: '<w:strike/>' })[mark])
          .join('');
        const runStyle = run.style;
        const props = marks
          + (runStyle?.fontFamily ? `<w:rFonts w:ascii="${xml(runStyle.fontFamily)}" w:hAnsi="${xml(runStyle.fontFamily)}" w:eastAsia="${xml(runStyle.fontFamily)}"/>` : '')
          + (runStyle?.fontSize ? `<w:sz w:val="${Math.round(runStyle.fontSize * 2)}"/><w:szCs w:val="${Math.round(runStyle.fontSize * 2)}"/>` : '')
          + (runStyle?.color ? `<w:color w:val="${runStyle.color.slice(1)}"/>` : '')
          + (runStyle?.backgroundColor ? `<w:shd w:val="clear" w:fill="${runStyle.backgroundColor.slice(1)}"/>` : '');
        const text = run.text.split(/\r\n|\r|\n/).map((line) => `<w:t xml:space="preserve">${xml(line)}</w:t>`).join('<w:br/>');
        return `<w:r><w:rPr>${props}</w:rPr>${text}</w:r>`;
      })
      .join('');
    return `<w:p>${paragraph.length ? `<w:pPr>${paragraph.join('')}</w:pPr>` : ''}${runs}</w:p>`;
  }

  function blockXml(block: OfficeBlockInput, firstLine?: { chars: number; twips: number }, charTwips = 240): string {
    if (!block) throw new Error('ow/export-failed: 文档结构不完整，无法导出。');
    if (block.type === 'image' || block.type === 'chart') {
      // 公文导出链不产图片/图表块；静默丢弃会让用户以为内容丢失，因此明确失败。
      throw new Error(`ow/export-failed: 公文导出不支持 ${block.type} 块。`);
    }
    if (block.type !== 'table') return paragraphXml(block, firstLine, charTwips);
    listStack.length = 0;
    const rows = block.table!.rows;
    const grid: ({ cell: (typeof rows)[number]['cells'][number]; origin: boolean } | undefined)[][] = rows.map(() => []);
    rows.forEach((row, y) => {
      let x = 0;
      row.cells.forEach((cell) => {
        while (grid[y]![x]) x += 1;
        for (let dy = 0; dy < cell.rowspan; dy += 1) for (let dx = 0; dx < cell.colspan; dx += 1) grid[y + dy]![x + dx] = { cell, origin: dy === 0 };
        x += cell.colspan;
      });
    });
    const width = grid[0]!.length;
    const widths = Array.from({ length: width }, (_, x) => {
      for (const row of grid) {
        let col = 0;
        while (col < row.length) {
          const slot = row[col]!;
          if (x >= col && x < col + slot.cell.colspan && slot.cell.colwidth?.[x - col]) return slot.cell.colwidth[x - col]! * 15;
          col += slot.cell.colspan;
        }
      }
      return Math.floor(9746 / width);
    });
    const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:color="C7CED8"/>`).join('');
    return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="fixed"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${grid.map((row) => {
      const cells: string[] = [];
      for (let x = 0; x < width;) {
        const { cell, origin } = row[x]!;
        const props = `<w:tcW w:w="${widths.slice(x, x + cell.colspan).reduce((a, b) => a + b, 0)}" w:type="dxa"/>${cell.colspan > 1 ? `<w:gridSpan w:val="${cell.colspan}"/>` : ''}${cell.rowspan > 1 ? `<w:vMerge${origin ? ' w:val="restart"' : ''}/>` : ''}${cell.header ? '<w:shd w:fill="F0F3F8"/>' : ''}`;
        listStack.length = 0;
        cells.push(`<w:tc><w:tcPr>${props}</w:tcPr>${origin ? cell.paragraphs.map((p) => paragraphXml(p)).join('') : '<w:p/>'}</w:tc>`);
        x += cell.colspan;
      }
      return `<w:tr>${row.every((slot) => slot?.cell.header) ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells.join('')}</w:tr>`;
    }).join('')}</w:tbl>`;
  }

  const body = input.blocks.map((block) => {
    // 首行缩进只作用于未显式排版（非居中、无自定义缩进）的普通段落——公文标题居中、
    // 附件说明左空 N 字、抄送悬挂对齐等自带 ind，不再叠加全局首行缩进。
    const firstLine = layout?.firstLineIndentChars != null && block.type === 'paragraph' && !block.list
      && block.style?.alignment !== 'center' && block.style?.indentChars == null && block.style?.hangingChars == null
      ? { chars: layout.firstLineIndentChars, twips: charsToTwips(layout.firstLineIndentChars, layout.defaultFont?.sizePt ?? 12) }
      : undefined;
    return blockXml(block, firstLine, (layout?.defaultFont?.sizePt ?? 12) * 20);
  }).join('');

  // ── 版式部件（OW-01）：页眉页脚、PAGE 域、奇偶页外侧对齐 ──────────────────
  const WNS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const layoutOverrides: string[] = [];
  const layoutRels: string[] = [];
  const outside = layout?.pageNumber?.alignment === 'outside';
  const pageFontRPr = (font: string, sizePt: number) =>
    `<w:rPr><w:rFonts w:ascii="${xml(font)}" w:hAnsi="${xml(font)}" w:eastAsia="${xml(font)}"/><w:sz w:val="${ptToHalfPoints(sizePt)}"/><w:szCs w:val="${ptToHalfPoints(sizePt)}"/></w:rPr>`;
  const textRuns = (part: { text: string; fontEastAsia: string; sizePt: number }) =>
    part.text.split(/\r\n|\r|\n/).map((line) => `<w:r>${pageFontRPr(part.fontEastAsia, part.sizePt)}<w:t xml:space="preserve">${xml(line)}</w:t></w:r>`).join('<w:br/>');
  const pageNumberRuns = (pageNumber: NonNullable<OfficeDocumentLayout['pageNumber']>) => {
    const rPr = pageFontRPr(pageNumber.fontEastAsia, pageNumber.sizePt);
    const field = `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>1</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`;
    return pageNumber.decorator === '一字线'
      ? `<w:r>${rPr}<w:t xml:space="preserve">— </w:t></w:r>${field}<w:r>${rPr}<w:t xml:space="preserve"> —</w:t></w:r>`
      : field;
  };
  if (layout?.header) {
    const part = `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${WNS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${textRuns(layout.header)}</w:p></w:hdr>`;
    zip.file('word/header1.xml', part);
    layoutOverrides.push('<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>');
    layoutRels.push('<Relationship Id="header1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>');
    if (outside) {
      zip.file('word/header2.xml', part);
      layoutOverrides.push('<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>');
      layoutRels.push('<Relationship Id="header2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>');
    }
  }
  if (layout?.footer || layout?.pageNumber) {
    const footer = layout.footer;
    const pageNumber = layout.pageNumber;
    const part = (jc: string) => `<?xml version="1.0" encoding="UTF-8"?><w:ftr ${WNS}><w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr>${footer ? textRuns(footer) : ''}${pageNumber ? pageNumberRuns(pageNumber) : ''}</w:p></w:ftr>`;
    zip.file('word/footer1.xml', part(pageNumber ? (outside ? 'right' : 'center') : 'center'));
    layoutOverrides.push('<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>');
    layoutRels.push('<Relationship Id="footer1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>');
    if (outside) {
      zip.file('word/footer2.xml', part('left'));
      layoutOverrides.push('<Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>');
      layoutRels.push('<Relationship Id="footer2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/>');
    }
  }
  if (outside) {
    zip.file('word/settings.xml', `<?xml version="1.0" encoding="UTF-8"?><w:settings ${WNS}><w:evenAndOddHeaders/></w:settings>`);
    layoutOverrides.push('<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>');
    layoutRels.push('<Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>');
  }

  let sectPr: string;
  if (layout) {
    const refs: string[] = [];
    if (layout.header) refs.push('<w:headerReference w:type="default" r:id="header1"/>');
    if (layout.footer || layout.pageNumber) refs.push('<w:footerReference w:type="default" r:id="footer1"/>');
    if (outside) {
      if (layout.header) refs.push('<w:headerReference w:type="even" r:id="header2"/>');
      if (layout.footer || layout.pageNumber) refs.push('<w:footerReference w:type="even" r:id="footer2"/>');
    }
    const marginAttrs = [
      `w:top="${mmToTwips(layout.marginMm.top)}"`,
      `w:right="${mmToTwips(layout.marginMm.right)}"`,
      `w:bottom="${mmToTwips(layout.marginMm.bottom)}"`,
      `w:left="${mmToTwips(layout.marginMm.left)}"`,
    ];
    if (layout.pageNumber?.distanceFromBodyMm != null) {
      marginAttrs.push(`w:footer="${Math.max(0, mmToTwips(layout.marginMm.bottom - layout.pageNumber.distanceFromBodyMm))}"`);
    }
    marginAttrs.push('w:gutter="0"');
    sectPr = `<w:sectPr>${refs.join('')}<w:pgSz w:w="${mmToTwips(layout.paper.widthMm)}" w:h="${mmToTwips(layout.paper.heightMm)}"/><w:pgMar ${marginAttrs.join(' ')}/>${layout.pageNumber ? '<w:pgNumType w:fmt="decimal"/>' : ''}</w:sectPr>`;
  } else {
    sectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>';
  }

  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${numbers.length ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' : ''}${layoutOverrides.join('')}</Types>`);
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${numbers.length ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' : ''}${layoutRels.join('')}</Relationships>`);
  if (numbers.length) {
    zip.file('word/numbering.xml', `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${numbers.map((n) => n.abstract).join('')}${numbers.map((n) => n.num).join('')}</w:numbering>`);
  }
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><w:body>${body}${sectPr}</w:body></w:document>`);

  const defaultFont = layout?.defaultFont;
  const rprDefault = defaultFont
    ? `<w:rPr><w:rFonts w:ascii="${xml(defaultFont.latin)}" w:hAnsi="${xml(defaultFont.latin)}" w:eastAsia="${xml(defaultFont.eastAsia)}"/><w:sz w:val="${ptToHalfPoints(defaultFont.sizePt)}"/><w:szCs w:val="${ptToHalfPoints(defaultFont.sizePt)}"/></w:rPr>`
    : '<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="等线"/><w:sz w:val="24"/></w:rPr>';
  const pprDefault = layout?.lineSpacingPt != null
    ? `<w:pPr><w:spacing w:before="0" w:after="0" w:line="${Math.round(layout.lineSpacingPt * 20)}" w:lineRule="exact"/></w:pPr>`
    : '<w:pPr><w:spacing w:after="160" w:line="360" w:lineRule="auto"/></w:pPr>';
  zip.file('word/styles.xml', `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault>${rprDefault}</w:rPrDefault><w:pPrDefault>${pprDefault}</w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[1, 2, 3, 4, 5, 6].map((level) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="160"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[40, 32, 28, 26, 24, 24][level - 1]}"/></w:rPr></w:style>`).join('')}</w:styles>`);

  // 固定元数据：同一份冻结语义的重试产出相同字节。
  zip.forEach((_path, entry) => { (entry as { date?: Date }).date = new Date(1980, 0, 1, 0, 0, 0); });
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: DOCX_MIME_TYPE });
  return { bytes, fileName: docxFileName(input.title), mimeType: DOCX_MIME_TYPE };
}

/** 导出工具与页面共用的一份媒体类型常量。 */
export const OFFICIAL_DOCX_MIME_TYPE = DOCX_MIME_TYPE;
