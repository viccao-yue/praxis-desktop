/**
 * Document-to-Markdown conversion and structural outline builder.
 *
 * All plain-text decoding goes through `./decode.js` (UTF-8 BOM -> UTF-8 strict -> gb18030).
 * All OOXML archive opening goes through `./zip.js` (actual-byte budget + ratio + path guard).
 * Table text extraction is retained ONLY as a legacy/compatibility fallback; structured
 * calculation MUST go through `./tabular.js` + `./cache.js` lossless derivation.
 */
import type { IndexableAssetKind } from './formats.js';
import { decodeTextBytes } from './decode.js';
import { safeZip } from './zip.js';
import { extractTabularText } from './tabular.js';

export interface DocumentLocation {
  readonly kind: 'page' | 'paragraph' | 'slide' | 'heading';
  readonly index: number;
  readonly label: string;
}

export interface OutlineEntry {
  readonly kind: DocumentLocation['kind'];
  readonly label: string;
  readonly offset: number;
  readonly length: number;
}

export interface ConversionResult {
  readonly markdown: string;
  readonly warnings: readonly string[];
  readonly locations: readonly DocumentLocation[];
  readonly encoding?: string;
}

const checkSignal = (signal?: AbortSignal): void => signal?.throwIfAborted();

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const decodeXml = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code] ?? whole;
    const point = code[1]!.toLowerCase() === 'x'
      ? Number.parseInt(code.slice(2), 16)
      : Number.parseInt(code.slice(1), 10);
    return Number.isFinite(point) ? String.fromCodePoint(point) : whole;
  });

const textNodes = (xml: string): string[] =>
  [...xml.matchAll(/<(?:w:t|a:t)(?:\s[^>]*)?>([\s\S]*?)<\/(?:w:t|a:t)>/g)]
    .map(match => decodeXml(match[1] ?? '').trim())
    .filter(Boolean);

function htmlToMarkdown(bytes: Uint8Array): ConversionResult {
  const decoded = decodeTextBytes(bytes, { normalizeNewlines: true, rejectBinary: true });
  const source = decoded.text;
  if (!/<(?:html|head|body|main|article|section|div|p|h[1-6])(?:\s|>)/i.test(source)) {
    throw new Error('library/invalid-html');
  }
  const locations: DocumentLocation[] = [];
  let headingIndex = 0;
  for (const match of source.matchAll(/<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/gi)) {
    const title = decodeXml((match[2] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (title) {
      headingIndex += 1;
      locations.push({ kind: 'paragraph', index: headingIndex, label: `标题 ${headingIndex}：${title}` });
    }
  }
  const safe = source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|main|header|footer|li|tr|h[1-6])>/gi, '\n');
  const blocks = safe
    .replace(/<[^>]+>/g, ' ')
    .split(/\n+/)
    .map(raw => decodeXml(raw).replace(/[\t ]+/g, ' ').trim())
    .filter(Boolean);
  const warnings = ['脚本、样式、SVG 和画布内容不进入检索文本；原始 HTML 仍保留并在隔离预览中打开。'];
  if (decoded.encoding === 'gb18030') {
    warnings.unshift('原文件非 UTF-8 编码，已按 GB18030 自动解码。');
  }
  return { markdown: `${blocks.join('\n\n')}\n`, locations, warnings, encoding: decoded.encoding };
}

async function docxToMarkdown(bytes: Uint8Array, signal?: AbortSignal): Promise<ConversionResult> {
  const zip = await safeZip(bytes, signal);
  const xml = await zip.file('word/document.xml')?.async('text');
  if (!xml) throw new Error('library/invalid-docx');
  checkSignal(signal);
  const blocks: string[] = [];
  const locations: DocumentLocation[] = [];
  let paragraph = 0;
  for (const match of xml.matchAll(/<(w:p|w:tbl)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)) {
    const tag = match[1];
    const body = match[2] ?? '';
    if (tag === 'w:tbl') {
      const rows = [...body.matchAll(/<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g)]
        .map(row =>
          [...(row[1] ?? '').matchAll(/<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g)]
            .map(cell => textNodes(cell[1] ?? '').join('').replace(/\|/g, '\\|')),
        )
        .filter(row => row.length > 0);
      if (rows.length > 0) {
        const width = Math.max(...rows.map(row => row.length));
        const normalized = rows.map(row => [...row, ...Array(Math.max(0, width - row.length)).fill('')]);
        blocks.push([
          `| ${normalized[0]!.join(' | ')} |`,
          `| ${Array(width).fill('---').join(' | ')} |`,
          ...normalized.slice(1).map(row => `| ${row.join(' | ')} |`),
        ].join('\n'));
      }
      continue;
    }
    const text = textNodes(body).join('');
    if (!text) continue;
    paragraph += 1;
    const heading = /<w:pStyle[^>]*w:val="(?:Heading|标题)([1-6])"/i.exec(body)?.[1];
    const list = /<w:numPr(?:\s[^>]*)?>/.test(body);
    blocks.push(heading ? `${'#'.repeat(Number(heading))} ${text}` : list ? `- ${text}` : text);
    locations.push({
      kind: 'paragraph',
      index: paragraph,
      label: heading ? `标题 ${heading} · 段落 ${paragraph}` : `段落 ${paragraph}`,
    });
  }
  return {
    markdown: `${blocks.join('\n\n')}\n`,
    locations,
    warnings: ['图片和复杂嵌入对象未写入检索文本；完整原件已保留。'],
  };
}

async function pptxToMarkdown(bytes: Uint8Array, signal?: AbortSignal): Promise<ConversionResult> {
  const zip = await safeZip(bytes, signal);
  const slides = Object.keys(zip.files)
    .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((left, right) => Number(left.match(/\d+/)?.[0]) - Number(right.match(/\d+/)?.[0]));
  if (slides.length === 0) throw new Error('library/invalid-pptx');
  const sections: string[] = [];
  const locations: DocumentLocation[] = [];
  for (let index = 0; index < slides.length; index += 1) {
    checkSignal(signal);
    const xml = await zip.file(slides[index]!)!.async('text');
    const values = textNodes(xml);
    const notesXml = await zip.file(`ppt/notesSlides/notesSlide${index + 1}.xml`)?.async('text');
    const notes = notesXml ? textNodes(notesXml).filter(value => !/^\d+$/.test(value)) : [];
    const title = values[0] ?? '';
    sections.push(
      `## 第 ${index + 1} 页${title ? `：${title}` : ''}\n\n${values.slice(title ? 1 : 0).join('\n\n')}${
        notes.length ? `\n\n### 备注\n\n${notes.join('\n\n')}` : ''
      }`,
    );
    locations.push({ kind: 'slide', index: index + 1, label: `第 ${index + 1} 页${title ? `：${title}` : ''}` });
  }
  return {
    markdown: `${sections.join('\n\n')}\n`,
    locations,
    warnings: ['图片、图表、动画和空间布局未写入检索文本；完整原件已保留。'],
  };
}

async function pdfToMarkdown(bytes: Uint8Array, signal?: AbortSignal): Promise<ConversionResult> {
  checkSignal(signal);
  if (new TextDecoder('ascii').decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw new Error('library/invalid-pdf');
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // In esbuild-bundled hosts (Web & Desktop), fake worker cannot resolve `./pdf.worker.mjs`
  // relative to `import.meta.url`. Mount the official `globalThis.pdfjsWorker` hook once
  // so esbuild inlines the worker via alias and unbundled Node resolves it from node_modules.
  const globalWithPdfWorker = globalThis as { pdfjsWorker?: { WorkerMessageHandler?: unknown } };
  if (!globalWithPdfWorker.pdfjsWorker?.WorkerMessageHandler) {
    // @ts-expect-error pdfjs-dist ships legacy/build/pdf.worker.mjs without a companion .d.ts
    globalWithPdfWorker.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  }
  let document: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
  try {
    // Pass a defensive copy because pdfjs transfers/detaches the underlying ArrayBuffer,
    // which would otherwise zero out caller `bytes.byteLength`.
    document = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false }).promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message)) throw new Error('library/pdf-encrypted');
    throw new Error('library/invalid-pdf');
  }
  const sections: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      checkSignal(signal);
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items.map(item => ('str' in item ? item.str : '')).filter(Boolean).join(' ');
      sections.push(`## 第 ${pageNumber} 页\n\n${text}`);
    }
    const emptyAll = sections.every(section => !section.replace(/^##[^\n]+/m, '').trim());
    return {
      markdown: `${sections.join('\n\n')}\n`,
      locations: sections.map((_, index) => ({ kind: 'page' as const, index: index + 1, label: `第 ${index + 1} 页` })),
      warnings: emptyAll ? ['文件可能是扫描件，首版未启用 OCR；完整原件已保留。'] : [],
    };
  } finally {
    await document.destroy();
  }
}

export async function convertToMarkdown(
  kind: IndexableAssetKind,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<ConversionResult> {
  checkSignal(signal);
  if (kind === 'markdown' || kind === 'text') {
    const decoded = decodeTextBytes(bytes, { normalizeNewlines: true, rejectBinary: true });
    const warnings = decoded.encoding === 'gb18030'
      ? ['原文件非 UTF-8 编码，已按 GB18030 自动解码。']
      : decoded.encoding === 'utf-16le' || decoded.encoding === 'utf-16be'
        ? [`原文件为 ${decoded.encoding.toUpperCase()} 编码，已自动解码。`]
        : [];
    return { markdown: decoded.text, warnings, locations: [], encoding: decoded.encoding };
  }
  if (kind === 'csv' || kind === 'xlsx') {
    if (kind === 'xlsx') {
      const zip = await safeZip(bytes, signal);
      if (!zip.file('xl/workbook.xml')) throw new Error('library/invalid-xlsx');
    }
    const converted = await extractTabularText(kind, bytes, signal);
    return { ...converted, locations: [] };
  }
  if (kind === 'docx') return docxToMarkdown(bytes, signal);
  if (kind === 'pptx') return pptxToMarkdown(bytes, signal);
  if (kind === 'html') return htmlToMarkdown(bytes);
  return pdfToMarkdown(bytes, signal);
}

/**
 * Build a navigable outline with character offsets into `markdown` for paginated
 * reading via `asset_read(handle, offset, limit)`.
 */
export function buildDocumentOutline(markdown: string): readonly OutlineEntry[] {
  const headings: { label: string; offset: number; kind: DocumentLocation['kind'] }[] = [];
  let offset = 0;
  for (const rawLine of markdown.split('\n')) {
    const match = /^(#{1,3})\s+(.+?)\s*$/.exec(rawLine);
    if (match) {
      const label = match[2]!;
      const kind: DocumentLocation['kind'] = /^第\s*\d+\s*页/.test(label) ? 'page' : 'heading';
      headings.push({ kind, label: label.slice(0, 120), offset });
    }
    offset += rawLine.length + 1;
  }
  if (headings.length === 0) {
    return markdown.length > 0
      ? [{ kind: 'paragraph', label: '正文', offset: 0, length: markdown.length }]
      : [];
  }
  return headings.map((entry, idx) => {
    const nextOffset = idx + 1 < headings.length ? headings[idx + 1]!.offset : markdown.length;
    return {
      kind: entry.kind,
      label: entry.label,
      offset: entry.offset,
      length: Math.max(0, nextOffset - entry.offset),
    };
  });
}
