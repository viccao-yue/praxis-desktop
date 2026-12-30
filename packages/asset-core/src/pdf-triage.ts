/**
 * Fast per-page PDF health triage and embedded text extraction via `pdfjs-dist`.
 *
 * Classifies each page into `healthy`, `scanned`, or `garbled` so healthy digital
 * PDFs stay instant (CPU-only, <100 ms) while scanned pages, stamped appendix pages,
 * or broken-CMap PDFs automatically escalate to the offline OCR pipeline (B7-001).
 */
import type { DocumentLocation } from './convert.js';

export type PdfPageHealth = 'healthy' | 'scanned' | 'garbled';
export type PdfOverallHealth = 'healthy' | 'scanned' | 'hybrid' | 'garbled';

export interface PdfPageTriage {
  readonly pageNumber: number;
  readonly text: string;
  readonly meaningfulChars: number;
  readonly imageOpCount: number;
  readonly garbleRatio: number;
  readonly health: PdfPageHealth;
}

export interface PdfTriageResult {
  readonly pageCount: number;
  readonly pages: readonly PdfPageTriage[];
  readonly overall: PdfOverallHealth;
  readonly badPages: readonly number[];
  readonly needsOcr: boolean;
  readonly markdown: string;
  readonly locations: readonly DocumentLocation[];
  readonly warnings: readonly string[];
}

export const PDF_TRIAGE_MIN_CHARS = 40;
export const PDF_TRIAGE_MAX_GARBLE_RATIO = 0.15;

const checkSignal = (signal?: AbortSignal): void => signal?.throwIfAborted();

/**
 * Evaluate text health for a single extracted PDF page.
 * Exported separately so unit tests can lock edge-case thresholds directly.
 */
export function evaluatePdfPageHealth(
  rawText: string,
  imageOpCount: number,
): {
  readonly meaningfulChars: number;
  readonly garbleRatio: number;
  readonly health: PdfPageHealth;
} {
  const stripped = rawText.replace(/\s+/g, '');
  const totalNonWs = stripped.length;
  if (totalNonWs === 0) {
    return {
      meaningfulChars: 0,
      garbleRatio: 0,
      health: 'scanned',
    };
  }
  let garbled = 0;
  let meaningful = 0;
  for (let i = 0; i < totalNonWs; i += 1) {
    const code = stripped.charCodeAt(i);
    // U+FFFD replacement char, Private Use Area (broken ToUnicode CMap), or C0/C1 control chars.
    const isGarbled =
      code === 0xfffd ||
      (code >= 0xe000 && code <= 0xf8ff) ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f);
    if (isGarbled) {
      garbled += 1;
    } else {
      meaningful += 1;
    }
  }
  const garbleRatio = garbled / totalNonWs;
  if (totalNonWs >= 10 && garbleRatio > PDF_TRIAGE_MAX_GARBLE_RATIO) {
    return { meaningfulChars: meaningful, garbleRatio, health: 'garbled' };
  }
  if (meaningful < PDF_TRIAGE_MIN_CHARS && imageOpCount > 0) {
    return { meaningfulChars: meaningful, garbleRatio, health: 'scanned' };
  }
  return { meaningfulChars: meaningful, garbleRatio, health: 'healthy' };
}

/**
 * Summarize page-level health into overall PDF triage status.
 */
export function summarizePdfHealth(pages: readonly PdfPageTriage[]): {
  readonly overall: PdfOverallHealth;
  readonly badPages: readonly number[];
  readonly needsOcr: boolean;
} {
  if (pages.length === 0) {
    return { overall: 'scanned', badPages: [], needsOcr: true };
  }
  const badPages = pages.filter((p) => p.health !== 'healthy').map((p) => p.pageNumber);
  if (badPages.length === 0) {
    return { overall: 'healthy', badPages: [], needsOcr: false };
  }
  if (badPages.length === pages.length) {
    const garbledCount = pages.filter((p) => p.health === 'garbled').length;
    return {
      overall: garbledCount >= Math.ceil(pages.length / 2) ? 'garbled' : 'scanned',
      badPages,
      needsOcr: true,
    };
  }
  return { overall: 'hybrid', badPages, needsOcr: true };
}

/**
 * Inspect every page of a PDF with `pdfjs-dist` to extract embedded text and
 * determine whether OCR escalation is required.
 */
export async function triageAndExtractPdf(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<PdfTriageResult> {
  checkSignal(signal);
  if (new TextDecoder('ascii').decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw new Error('library/invalid-pdf');
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const globalWithPdfWorker = globalThis as { pdfjsWorker?: { WorkerMessageHandler?: unknown } };
  if (!globalWithPdfWorker.pdfjsWorker?.WorkerMessageHandler) {
    // @ts-expect-error pdfjs-dist ships legacy/build/pdf.worker.mjs without a companion .d.ts
    globalWithPdfWorker.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  }
  const ops = (pdfjs as { OPS?: Record<string, number> }).OPS ?? {};
  const imageOpCodes = new Set<number>(
    [
      ops.paintImageXObject,
      ops.paintInlineImageXObject,
      ops.paintImageXObjectRepeat,
      ops.paintImageMaskXObject,
      ops.paintJpegXObject,
    ].filter((code): code is number => typeof code === 'number'),
  );

  let document: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
  try {
    document = await pdfjs.getDocument({
      data: bytes.slice(),
      useWorkerFetch: false,
      isEvalSupported: false,
    }).promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message)) throw new Error('library/pdf-encrypted');
    throw new Error('library/invalid-pdf');
  }

  const pages: PdfPageTriage[] = [];
  const sections: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      checkSignal(signal);
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .filter(Boolean)
        .join(' ');
      let imageOpCount = 0;
      if (imageOpCodes.size > 0) {
        try {
          const opList = await page.getOperatorList();
          const fnArray = opList?.fnArray ?? [];
          for (let i = 0; i < fnArray.length; i += 1) {
            if (imageOpCodes.has(fnArray[i]!)) imageOpCount += 1;
          }
        } catch {
          // Operator list inspection is best-effort; never fail text extraction on it.
        }
      }
      const evaluated = evaluatePdfPageHealth(text, imageOpCount);
      pages.push({
        pageNumber,
        text,
        meaningfulChars: evaluated.meaningfulChars,
        imageOpCount,
        garbleRatio: evaluated.garbleRatio,
        health: evaluated.health,
      });
      sections.push(`## 第 ${pageNumber} 页\n\n${text}`);
    }

    const summary = summarizePdfHealth(pages);
    const warnings: string[] = [];
    if (summary.overall === 'scanned') {
      warnings.push('检测到扫描件 PDF（内置文本层为空或极少）；若已配置 OCR 服务将自动识别，完整原件已保留。');
    } else if (summary.overall === 'garbled') {
      warnings.push('检测到 PDF 字体编码损坏/乱码；若已配置 OCR 服务将自动识别，完整原件已保留。');
    } else if (summary.overall === 'hybrid') {
      warnings.push(`检测到第 ${summary.badPages.slice(0, 10).join('、')}${summary.badPages.length > 10 ? ' 等' : ''} 页疑似扫描/乱码页；若已配置 OCR 服务将自动补全识别。`);
    }

    return {
      pageCount: pages.length,
      pages,
      overall: summary.overall,
      badPages: summary.badPages,
      needsOcr: summary.needsOcr,
      markdown: `${sections.join('\n\n')}\n`,
      locations: pages.map((p) => ({ kind: 'page' as const, index: p.pageNumber, label: `第 ${p.pageNumber} 页` })),
      warnings,
    };
  } finally {
    await document.destroy();
  }
}
