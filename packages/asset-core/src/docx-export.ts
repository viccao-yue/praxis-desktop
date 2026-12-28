/**
 * Pure zero-dependency Markdown -> Word (`.docx`) OOXML exporter built on `jszip`.
 *
 * Used by the OCR Center panel so users can export any OCR Markdown result directly
 * to an editable `.docx` document completely offline, without depending on PaddleOCR's
 * server-side `outputFormats: ["docx"]` (which requires optional Python packages not
 * present in offline containers).
 */
import JSZip from 'jszip';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function inlineRunsXml(raw: string): string {
  // Support **bold** and `code` cleanly without breaking CJK text.
  const tokens: { text: string; bold?: boolean; code?: boolean }[] = [];
  const regex = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    if (match.index > last) {
      tokens.push({ text: raw.slice(last, match.index) });
    }
    if (match[2] !== undefined) {
      tokens.push({ text: match[2], bold: true });
    } else if (match[3] !== undefined) {
      tokens.push({ text: match[3], code: true });
    }
    last = match.index + match[0].length;
  }
  if (last < raw.length) {
    tokens.push({ text: raw.slice(last) });
  }
  if (tokens.length === 0) return '<w:r><w:t xml:space="preserve"></w:t></w:r>';
  return tokens
    .map((tok) => {
      const rPrParts: string[] = [];
      if (tok.bold) rPrParts.push('<w:b/>');
      if (tok.code) {
        rPrParts.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Microsoft YaHei"/>');
      }
      const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
      return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(tok.text)}</w:t></w:r>`;
    })
    .join('');
}

function paragraphXml(text: string, options?: { style?: string; indentLeft?: number; bold?: boolean; sizeHalfPt?: number }): string {
  const pPr: string[] = [];
  if (options?.style) pPr.push(`<w:pStyle w:val="${options.style}"/>`);
  if (options?.indentLeft) pPr.push(`<w:ind w:left="${options.indentLeft}"/>`);
  const pPrXml = pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : '';
  if (options?.bold || options?.sizeHalfPt) {
    const rPr: string[] = [];
    if (options.bold) rPr.push('<w:b/>');
    if (options.sizeHalfPt) rPr.push(`<w:sz w:val="${options.sizeHalfPt}"/><w:szCs w:val="${options.sizeHalfPt}"/>`);
    return `<w:p>${pPrXml}<w:r><w:rPr>${rPr.join('')}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  }
  return `<w:p>${pPrXml}${inlineRunsXml(text)}</w:p>`;
}

function tableXml(rows: readonly (readonly string[])[]): string {
  const colCount = Math.max(1, ...rows.map((r) => r.length));
  const tblPr = [
    '<w:tblPr>',
    '<w:tblW w:w="9000" w:type="dxa"/>',
    '<w:tblBorders>',
    '<w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>',
    '<w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>',
    '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>',
    '<w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>',
    '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/>',
    '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/>',
    '</w:tblBorders>',
    '</w:tblPr>',
  ].join('');

  const trXml = rows
    .map((row, rowIdx) => {
      const cells = Array.from({ length: colCount }, (_, colIdx) => {
        const val = row[colIdx] ?? '';
        const shd = rowIdx === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F4F8"/>' : '';
        const content = rowIdx === 0
          ? paragraphXml(val, { bold: true })
          : paragraphXml(val);
        return `<w:tc><w:tcPr>${shd}<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr>${content}</w:tc>`;
      }).join('');
      return `<w:tr>${cells}</w:tr>`;
    })
    .join('');

  return `<w:tbl>${tblPr}${trXml}</w:tbl>`;
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.replace(/\\\|/g, '|').trim());
}

function isTableSeparatorLine(line: string): boolean {
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(line.trim());
}

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="120" w:line="320" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:spacing w:before="240" w:after="140"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:spacing w:before="200" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:pPr><w:spacing w:before="160" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>
  </w:style>
</w:styles>`;

/**
 * Convert structured Markdown (headings, paragraphs, lists, blockquotes, pipe tables)
 * into a self-contained OOXML `.docx` byte buffer.
 */
export async function markdownToDocxBytes(
  markdown: string,
  options?: { readonly title?: string },
): Promise<Uint8Array> {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const bodyBlocks: string[] = [];

  if (options?.title?.trim()) {
    bodyBlocks.push(paragraphXml(options.title.trim(), { style: 'Heading1' }));
  }

  let i = 0;
  let inCodeFence = false;
  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      i += 1;
      continue;
    }
    if (inCodeFence) {
      bodyBlocks.push(paragraphXml(raw, { indentLeft: 360 }));
      i += 1;
      continue;
    }
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Markdown pipe table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!)) {
      const tableRows: string[][] = [parseTableRow(trimmed)];
      i += 2;
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        tableRows.push(parseTableRow(lines[i]!));
        i += 1;
      }
      bodyBlocks.push(tableXml(tableRows));
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1]!.length);
      bodyBlocks.push(paragraphXml(headingMatch[2]!, { style: `Heading${level}` }));
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      bodyBlocks.push(paragraphXml(trimmed.replace(/^>\s?/, ''), { indentLeft: 420 }));
      i += 1;
      continue;
    }

    // Bullet / ordered list
    const bulletMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      bodyBlocks.push(paragraphXml(`• ${bulletMatch[1]!}`, { indentLeft: 360 }));
      i += 1;
      continue;
    }
    const orderedMatch = /^(\d+[.)])\s+(.+)$/.exec(trimmed);
    if (orderedMatch) {
      bodyBlocks.push(paragraphXml(`${orderedMatch[1]!} ${orderedMatch[2]!}`, { indentLeft: 360 }));
      i += 1;
      continue;
    }

    bodyBlocks.push(paragraphXml(trimmed));
    i += 1;
  }

  if (bodyBlocks.length === 0) {
    bodyBlocks.push(paragraphXml(''));
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyBlocks.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES_XML);
  zip.file('_rels/.rels', ROOT_RELS_XML);
  zip.file('word/_rels/document.xml.rels', DOC_RELS_XML);
  zip.file('word/styles.xml', STYLES_XML);
  zip.file('word/document.xml', documentXml);

  const buf = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return buf;
}
