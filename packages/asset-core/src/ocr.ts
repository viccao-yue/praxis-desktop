/**
 * Unified offline OCR provider abstraction, PaddleOCR-VL adapter, raster image
 * header pre-filter, layout-based visual classification, and 3-tier priority queue.
 *
 * Implements B7-001 (PaddleOCR-VL deep integration & visual classification) and
 * B7-003 (cross-member priority queue: P0 chat > P1 manual > P2 KB ingest, with
 * same-sha256 in-flight deduplication and dynamic priority promotion).
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

export type OcrPriority = 0 | 1 | 2;
export const OCR_PRIORITY_CHAT: OcrPriority = 0;
export const OCR_PRIORITY_MANUAL: OcrPriority = 1;
export const OCR_PRIORITY_INGEST: OcrPriority = 2;

export type OcrVisualClass = 'text_dominant' | 'mixed' | 'visual' | 'none';
export type OcrStatus = 'not_needed' | 'pending' | 'ready' | 'no_text' | 'failed';
export type OcrParserEngine = 'native' | 'paddleocr-vl' | 'hybrid';

export interface OcrRuntimeOptions {
  readonly useLayoutDetection?: boolean;
  readonly useSealRecognition?: boolean;
  readonly useChartRecognition?: boolean;
  readonly useOcrForImageBlock?: boolean;
  readonly mergeTables?: boolean;
  readonly relevelTitles?: boolean;
  readonly restructurePages?: boolean;
  readonly prettifyMarkdown?: boolean;
  /** Disabled by default: offline containers without preprocessor return HTTP 500 if true. */
  readonly useDocOrientationClassify?: boolean;
  /** Disabled by default: offline containers without preprocessor return HTTP 500 if true. */
  readonly useDocUnwarping?: boolean;
}

export interface OcrConfig {
  readonly enabled: boolean;
  readonly provider: 'paddleocr-vl';
  readonly endpoint: string;
  readonly credentialRef?: string;
  readonly token?: string;
  readonly maxConcurrency: number;
  readonly pdfBatchPages: number;
  readonly timeoutMs: number;
  readonly allowSelfSignedTls?: boolean;
  readonly options: OcrRuntimeOptions;
}

export interface OcrProgressEvent {
  readonly phase: 'queued' | 'running' | 'done' | 'failed';
  readonly priority: OcrPriority;
  readonly queuePosition: number;
  readonly queueTotal: number;
  readonly runningCount: number;
  readonly pageCount?: number;
  readonly completedPages?: number;
  readonly message: string;
}

export interface OcrLayoutBlock {
  readonly label: string;
  readonly bbox?: readonly number[];
  readonly contentLength?: number;
}

export interface OcrPageResult {
  readonly pageIndex: number;
  readonly markdown: string;
  readonly width?: number;
  readonly height?: number;
  readonly blocks: readonly OcrLayoutBlock[];
}

export interface OcrParseRequest {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly fileType: 'pdf' | 'image';
  readonly sha256: string;
  readonly priority: OcrPriority;
  readonly force?: boolean;
  readonly options?: Partial<OcrRuntimeOptions>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: OcrProgressEvent) => void;
}

export interface OcrParseResult {
  readonly provider: string;
  readonly markdown: string;
  readonly pages: readonly OcrPageResult[];
  readonly visualClass: OcrVisualClass;
  readonly extractedChars: number;
  readonly hasText: boolean;
  readonly durationMs: number;
  readonly warnings: readonly string[];
  readonly fingerprint: string;
}

export interface OcrHealthCheckResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly statusCode?: number;
  readonly error?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface OcrProvider {
  readonly name: string;
  readonly fingerprint: string;
  healthCheck(signal?: AbortSignal): Promise<OcrHealthCheckResult>;
  parse(request: OcrParseRequest): Promise<OcrParseResult>;
}

export const DEFAULT_OCR_RUNTIME_OPTIONS: Readonly<Required<OcrRuntimeOptions>> = Object.freeze({
  useLayoutDetection: true,
  useSealRecognition: true,
  useChartRecognition: true,
  useOcrForImageBlock: false,
  mergeTables: true,
  relevelTitles: true,
  restructurePages: true,
  prettifyMarkdown: true,
  useDocOrientationClassify: false,
  useDocUnwarping: false,
});

export const DEFAULT_OCR_MAX_CONCURRENCY = 2;
export const DEFAULT_OCR_PDF_BATCH_PAGES = 10;
export const DEFAULT_OCR_TIMEOUT_MS = 180_000;
export const IMAGE_OCR_MIN_EDGE_PX = 120;
export const IMAGE_OCR_TEXT_THRESHOLD = 20;
export const IMAGE_OCR_DOMINANT_CHARS = 80;

const MAX_OCR_RESPONSE_BYTES = 128 * 1024 * 1024;

export function normalizeOcrRuntimeOptions(
  input?: Partial<OcrRuntimeOptions>,
): Required<OcrRuntimeOptions> {
  return {
    useLayoutDetection: input?.useLayoutDetection ?? DEFAULT_OCR_RUNTIME_OPTIONS.useLayoutDetection,
    useSealRecognition: input?.useSealRecognition ?? DEFAULT_OCR_RUNTIME_OPTIONS.useSealRecognition,
    useChartRecognition: input?.useChartRecognition ?? DEFAULT_OCR_RUNTIME_OPTIONS.useChartRecognition,
    useOcrForImageBlock: input?.useOcrForImageBlock ?? DEFAULT_OCR_RUNTIME_OPTIONS.useOcrForImageBlock,
    mergeTables: input?.mergeTables ?? DEFAULT_OCR_RUNTIME_OPTIONS.mergeTables,
    relevelTitles: input?.relevelTitles ?? DEFAULT_OCR_RUNTIME_OPTIONS.relevelTitles,
    restructurePages: input?.restructurePages ?? DEFAULT_OCR_RUNTIME_OPTIONS.restructurePages,
    prettifyMarkdown: input?.prettifyMarkdown ?? DEFAULT_OCR_RUNTIME_OPTIONS.prettifyMarkdown,
    useDocOrientationClassify: input?.useDocOrientationClassify === true,
    useDocUnwarping: input?.useDocUnwarping === true,
  };
}

export function ocrConfigFingerprint(
  config: Pick<OcrConfig, 'provider' | 'endpoint' | 'options'>,
  override?: Partial<OcrRuntimeOptions>,
): string {
  const merged = normalizeOcrRuntimeOptions({ ...config.options, ...override });
  const key = [
    config.provider,
    config.endpoint.trim().replace(/\/+$/, ''),
    merged.useLayoutDetection ? '1' : '0',
    merged.useSealRecognition ? '1' : '0',
    merged.useChartRecognition ? '1' : '0',
    merged.useOcrForImageBlock ? '1' : '0',
    merged.mergeTables ? '1' : '0',
    merged.relevelTitles ? '1' : '0',
    merged.restructurePages ? '1' : '0',
    merged.useDocOrientationClassify ? '1' : '0',
    merged.useDocUnwarping ? '1' : '0',
  ].join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

// ============================================================================
// Pure-byte raster header probe (zero native dependency)
// ============================================================================

export interface ImageHeaderInfo {
  readonly format: 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | 'unknown';
  readonly width?: number;
  readonly height?: number;
  readonly animated?: boolean;
}

export function probeImageHeader(bytes: Uint8Array, fileName = ''): ImageHeaderInfo {
  if (bytes.byteLength >= 24 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { format: 'png', width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }

  // GIF87a / GIF89a
  if (bytes.byteLength >= 10 &&
      bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    // Count Graphic Control Extensions (0x21 0xF9 0x04) to detect animated GIFs.
    let frames = 0;
    for (let i = 10; i < Math.min(bytes.byteLength - 3, 262_144); i += 1) {
      if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
        frames += 1;
        if (frames >= 2) break;
      }
    }
    return { format: 'gif', width, height, animated: frames >= 2 };
  }

  // JPEG SOF markers
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.byteLength) break;
      const marker = bytes[offset]!;
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (offset + 2 > bytes.byteLength) break;
      const segLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (segLen < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= bytes.byteLength) {
        const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
        const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        return { format: 'jpeg', width, height };
      }
      offset += segLen;
    }
    return { format: 'jpeg' };
  }

  // RIFF....WEBP
  if (bytes.byteLength >= 30 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (chunk === 'VP8 ' && bytes.byteLength >= 30) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return { format: 'webp', width, height };
    }
    if (chunk === 'VP8L' && bytes.byteLength >= 25) {
      const b0 = bytes[21]!, b1 = bytes[22]!, b2 = bytes[23]!, b3 = bytes[24]!;
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { format: 'webp', width, height };
    }
    if (chunk === 'VP8X' && bytes.byteLength >= 30) {
      const flags = bytes[20]!;
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return { format: 'webp', width, height, animated: (flags & 0x02) !== 0 };
    }
    return { format: 'webp' };
  }

  if (/\.svg$/i.test(fileName)) {
    return { format: 'svg' };
  }
  return { format: 'unknown' };
}

export function shouldSkipImageOcr(
  bytes: Uint8Array,
  fileName: string,
): { readonly skip: boolean; readonly reason?: string; readonly header: ImageHeaderInfo } {
  const header = probeImageHeader(bytes, fileName);
  if (header.format === 'svg') {
    return { skip: true, reason: 'SVG 矢量图跳过光栅 OCR', header };
  }
  if (header.animated) {
    return { skip: true, reason: '动态图片跳过自动 OCR', header };
  }
  if (
    typeof header.width === 'number' &&
    typeof header.height === 'number' &&
    header.width > 0 &&
    header.height > 0 &&
    header.width < IMAGE_OCR_MIN_EDGE_PX &&
    header.height < IMAGE_OCR_MIN_EDGE_PX
  ) {
    return {
      skip: true,
      reason: `极小图标（${header.width}×${header.height}px）跳过自动 OCR`,
      header,
    };
  }
  return { skip: false, header };
}

// ============================================================================
// Visual classification from PaddleOCR-VL layout results
// ============================================================================

const VISUAL_BLOCK_LABELS = new Set(['image', 'figure', 'chart', 'photo', 'picture']);
const TEXT_BLOCK_LABELS = new Set([
  'text',
  'doc_title',
  'paragraph_title',
  'title',
  'table',
  'formula',
  'display_formula',
  'inline_formula',
  'seal',
  'abstract',
  'content',
  'reference',
  'algorithm',
  'caption',
  'figure_title',
  'table_title',
  'chart_title',
  'list',
  'footnote',
  'header',
  'footer',
  'ocr',
]);

function bboxArea(bbox?: readonly number[]): number {
  if (!bbox || bbox.length < 4) return 0;
  const w = Math.max(0, (bbox[2] ?? 0) - (bbox[0] ?? 0));
  const h = Math.max(0, (bbox[3] ?? 0) - (bbox[1] ?? 0));
  return w * h;
}

export function stripMarkdownImageLinks(markdown: string): string {
  return markdown
    .replace(/<div[^>]*>\s*<img\b[^>]*>\s*<\/div>/gi, '')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function countMeaningfulOcrChars(markdown: string): number {
  return stripMarkdownImageLinks(markdown)
    .replace(/[#>*`|~_\-\[\]()]/g, '')
    .replace(/\s+/g, '')
    .length;
}

/**
 * Classify an OCR'd image into `text_dominant`, `mixed`, or `visual` using real
 * PaddleOCR-VL layout blocks + extracted text length.
 */
export function classifyVisualContent(
  pages: readonly OcrPageResult[],
  markdown: string,
): {
  readonly visualClass: OcrVisualClass;
  readonly extractedChars: number;
  readonly hasText: boolean;
} {
  const extractedChars = countMeaningfulOcrChars(markdown);
  const hasText = extractedChars >= IMAGE_OCR_TEXT_THRESHOLD;

  let textArea = 0;
  let visualArea = 0;
  let textBlocks = 0;
  let visualBlocks = 0;
  let hasStructuredDocBlock = false;

  for (const page of pages) {
    for (const block of page.blocks) {
      const label = block.label.toLowerCase();
      const area = bboxArea(block.bbox) || 1;
      if (VISUAL_BLOCK_LABELS.has(label)) {
        visualBlocks += 1;
        visualArea += area;
      } else if (TEXT_BLOCK_LABELS.has(label)) {
        textBlocks += 1;
        textArea += area;
        if (label === 'table' || label === 'seal' || label === 'formula' || label === 'doc_title') {
          hasStructuredDocBlock = true;
        }
      }
    }
  }

  if (extractedChars < IMAGE_OCR_TEXT_THRESHOLD && !hasStructuredDocBlock) {
    return { visualClass: 'visual', extractedChars, hasText };
  }

  const totalArea = textArea + visualArea;
  const visualShare = totalArea > 0 ? visualArea / totalArea : 0;

  if (visualBlocks > 0 && visualShare >= 0.35 && extractedChars < 600) {
    return { visualClass: 'mixed', extractedChars, hasText: true };
  }
  if (visualBlocks > 0 && visualShare >= 0.55) {
    return { visualClass: 'mixed', extractedChars, hasText: true };
  }
  if (extractedChars >= IMAGE_OCR_DOMINANT_CHARS || hasStructuredDocBlock || textBlocks > visualBlocks) {
    return { visualClass: 'text_dominant', extractedChars, hasText: true };
  }
  return { visualClass: visualBlocks > 0 ? 'mixed' : 'text_dominant', extractedChars, hasText };
}

// ============================================================================
// HTTP helper (Node http/https with AbortSignal, timeout & optional TLS relax)
// ============================================================================

async function httpJsonRequest(params: {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly allowSelfSignedTls?: boolean;
  readonly signal?: AbortSignal;
}): Promise<{ readonly statusCode: number; readonly body: string }> {
  params.signal?.throwIfAborted();
  const parsed = new URL(params.url);
  const isHttps = parsed.protocol === 'https:';
  const transport = isHttps ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (params.signal && onAbort) params.signal.removeEventListener('abort', onAbort);
      fn();
    };

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: params.method,
        headers: {
          ...(params.body !== undefined
            ? {
                'content-type': 'application/json; charset=utf-8',
                'content-length': Buffer.byteLength(params.body, 'utf8'),
              }
            : {}),
          ...params.headers,
        },
        ...(isHttps && params.allowSelfSignedTls ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_OCR_RESPONSE_BYTES) {
            req.destroy(new Error(`OCR_RESPONSE_TOO_LARGE:${total}`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish(() =>
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        });
        res.on('error', (err) => finish(() => reject(err)));
      },
    );

    req.on('error', (err) => finish(() => reject(err)));

    const timer = setTimeout(() => {
      req.destroy(new Error(`OCR_TIMEOUT:${params.timeoutMs}ms`));
    }, params.timeoutMs);

    const onAbort = (): void => {
      req.destroy(params.signal?.reason instanceof Error ? params.signal.reason : new Error('OCR_ABORTED'));
    };
    if (params.signal) {
      if (params.signal.aborted) {
        onAbort();
        return;
      }
      params.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (params.body !== undefined) {
      req.write(params.body);
    }
    req.end();
  });
}

// ============================================================================
// PaddleOCR-VL Offline Provider (`/layout-parsing` + `/health`)
// ============================================================================

interface RawPaddleLayoutPage {
  readonly markdown?: { readonly text?: string; readonly images?: Record<string, string> };
  readonly prunedResult?: {
    readonly width?: number;
    readonly height?: number;
    readonly page_count?: number;
    readonly layout_det_res?: {
      readonly boxes?: readonly { readonly label?: string; readonly coordinate?: readonly number[] }[];
    };
    readonly parsing_res_list?: readonly {
      readonly block_label?: string;
      readonly block_content?: string;
      readonly block_bbox?: readonly number[];
    }[];
  };
}

interface RawPaddleResponse {
  readonly errorCode?: number;
  readonly errorMsg?: string;
  readonly result?: {
    readonly layoutParsingResults?: readonly RawPaddleLayoutPage[];
    readonly dataInfo?: Record<string, unknown>;
  };
}

function extractBlocksFromPaddlePage(page: RawPaddleLayoutPage): OcrLayoutBlock[] {
  const blocks: OcrLayoutBlock[] = [];
  const parsedList = page.prunedResult?.parsing_res_list;
  if (Array.isArray(parsedList) && parsedList.length > 0) {
    for (const item of parsedList) {
      if (!item || typeof item.block_label !== 'string') continue;
      blocks.push({
        label: item.block_label,
        ...(Array.isArray(item.block_bbox) ? { bbox: item.block_bbox } : {}),
        ...(typeof item.block_content === 'string' ? { contentLength: item.block_content.length } : {}),
      });
    }
    return blocks;
  }
  const boxes = page.prunedResult?.layout_det_res?.boxes;
  if (Array.isArray(boxes)) {
    for (const b of boxes) {
      if (!b || typeof b.label !== 'string') continue;
      blocks.push({
        label: b.label,
        ...(Array.isArray(b.coordinate) ? { bbox: b.coordinate } : {}),
      });
    }
  }
  return blocks;
}

export class PaddleOcrVlProvider implements OcrProvider {
  readonly name = 'paddleocr-vl';
  readonly config: OcrConfig;
  readonly fingerprint: string;

  constructor(config: OcrConfig) {
    this.config = {
      ...config,
      endpoint: config.endpoint.trim().replace(/\/+$/, ''),
      options: normalizeOcrRuntimeOptions(config.options),
    };
    this.fingerprint = ocrConfigFingerprint(this.config);
  }

  private authHeaders(): Record<string, string> {
    if (!this.config.token) return {};
    return { authorization: `Bearer ${this.config.token}` };
  }

  async healthCheck(signal?: AbortSignal): Promise<OcrHealthCheckResult> {
    const started = Date.now();
    try {
      const res = await httpJsonRequest({
        url: `${this.config.endpoint}/health`,
        method: 'GET',
        headers: this.authHeaders(),
        timeoutMs: Math.min(this.config.timeoutMs, 10_000),
        allowSelfSignedTls: this.config.allowSelfSignedTls,
        signal,
      });
      const latencyMs = Date.now() - started;
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return { ok: false, latencyMs, statusCode: res.statusCode, error: `HTTP ${res.statusCode}: ${res.body.slice(0, 200)}` };
      }
      let details: Record<string, unknown> | undefined;
      try {
        details = JSON.parse(res.body) as Record<string, unknown>;
      } catch {
        details = { raw: res.body.slice(0, 200) };
      }
      if (details && typeof details.errorCode === 'number' && details.errorCode !== 0) {
        return {
          ok: false,
          latencyMs,
          statusCode: res.statusCode,
          error: String(details.errorMsg ?? `errorCode=${details.errorCode}`),
          details,
        };
      }
      return { ok: true, latencyMs, statusCode: res.statusCode, details };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private buildPayload(
    bytes: Uint8Array,
    fileType: 'pdf' | 'image',
    opts: Required<OcrRuntimeOptions>,
    minimal: boolean,
  ): Record<string, unknown> {
    const base: Record<string, unknown> = {
      file: Buffer.from(bytes).toString('base64'),
      fileType: fileType === 'pdf' ? 0 : 1,
      visualize: false,
    };
    if (minimal) return base;
    return {
      ...base,
      useLayoutDetection: opts.useLayoutDetection,
      useSealRecognition: opts.useSealRecognition,
      useChartRecognition: opts.useChartRecognition,
      useOcrForImageBlock: opts.useOcrForImageBlock,
      prettifyMarkdown: opts.prettifyMarkdown,
      mergeTables: opts.mergeTables,
      relevelTitles: opts.relevelTitles,
      restructurePages: fileType === 'pdf' ? opts.restructurePages : false,
      // Only include preprocessor flags when explicitly opted in (containers without
      // preprocessor return HTTP 500 when either flag is passed).
      ...(opts.useDocOrientationClassify ? { useDocOrientationClassify: true } : {}),
      ...(opts.useDocUnwarping ? { useDocUnwarping: true } : {}),
    };
  }

  async parse(request: OcrParseRequest): Promise<OcrParseResult> {
    const started = Date.now();
    const mergedOpts = normalizeOcrRuntimeOptions({ ...this.config.options, ...request.options });
    const warnings: string[] = [];
    const callApi = async (minimal: boolean) => {
      const payload = JSON.stringify(this.buildPayload(request.bytes, request.fileType, mergedOpts, minimal));
      return httpJsonRequest({
        url: `${this.config.endpoint}/layout-parsing`,
        method: 'POST',
        headers: this.authHeaders(),
        body: payload,
        timeoutMs: this.config.timeoutMs,
        allowSelfSignedTls: this.config.allowSelfSignedTls,
        signal: request.signal,
      });
    };

    let res = await callApi(false);
    // Automatic graceful fallback when a container rejects optional flags (e.g. preprocessor disabled).
    if (res.statusCode >= 400 && /model settings|invalid|422|500/i.test(`${res.statusCode} ${res.body}`)) {
      warnings.push('OCR 服务端不支持部分扩展开关，已自动降级为基础版面解析参数重试。');
      res = await callApi(true);
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`OCR_HTTP_${res.statusCode}:${res.body.slice(0, 300)}`);
    }

    let parsed: RawPaddleResponse;
    try {
      parsed = JSON.parse(res.body) as RawPaddleResponse;
    } catch {
      throw new Error(`OCR_INVALID_JSON:${res.body.slice(0, 200)}`);
    }
    if (typeof parsed.errorCode === 'number' && parsed.errorCode !== 0) {
      throw new Error(`OCR_PROVIDER_ERROR:${parsed.errorCode}:${parsed.errorMsg ?? ''}`);
    }

    const rawPages = parsed.result?.layoutParsingResults ?? [];
    const pages: OcrPageResult[] = rawPages.map((p, idx) => {
      const cleanText = stripMarkdownImageLinks(String(p.markdown?.text ?? ''));
      return {
        pageIndex: idx + 1,
        markdown: cleanText,
        ...(typeof p.prunedResult?.width === 'number' ? { width: p.prunedResult.width } : {}),
        ...(typeof p.prunedResult?.height === 'number' ? { height: p.prunedResult.height } : {}),
        blocks: extractBlocksFromPaddlePage(p),
      };
    });

    const markdown =
      request.fileType === 'pdf'
        ? pages.map((p) => `## 第 ${p.pageIndex} 页\n\n${p.markdown}`).join('\n\n') + (pages.length ? '\n' : '')
        : pages.map((p) => p.markdown).filter(Boolean).join('\n\n') + (pages.some((p) => p.markdown) ? '\n' : '');

    const classified =
      request.fileType === 'image'
        ? classifyVisualContent(pages, markdown)
        : {
            visualClass: 'none' as const,
            extractedChars: countMeaningfulOcrChars(markdown),
            hasText: countMeaningfulOcrChars(markdown) >= IMAGE_OCR_TEXT_THRESHOLD,
          };

    return {
      provider: this.name,
      markdown,
      pages,
      visualClass: classified.visualClass,
      extractedChars: classified.extractedChars,
      hasText: classified.hasText,
      durationMs: Date.now() - started,
      warnings,
      fingerprint: ocrConfigFingerprint(this.config, request.options),
    };
  }
}

// ============================================================================
// Three-tier Priority OCR Queue with in-flight sha256 dedup & dynamic promotion
// ============================================================================

interface QueueWaiter {
  readonly resolve: (value: OcrParseResult) => void;
  readonly reject: (reason: unknown) => void;
  readonly onProgress?: (progress: OcrProgressEvent) => void;
  readonly cleanupAbort?: () => void;
}

interface QueuedJob {
  readonly dedupKey: string;
  readonly request: OcrParseRequest;
  priority: OcrPriority;
  readonly enqueuedAt: number;
  readonly seq: number;
  state: 'queued' | 'running' | 'settled';
  readonly controller: AbortController;
  readonly waiters: Set<QueueWaiter>;
}

export interface PriorityOcrQueueSnapshot {
  readonly running: number;
  readonly queued: number;
  readonly byPriority: { readonly 0: number; readonly 1: number; readonly 2: number };
  readonly maxConcurrency: number;
  readonly totalCompleted: number;
  readonly totalFailed: number;
}

export class PriorityOcrQueue {
  private maxConcurrency: number;
  private readonly maxQueueSize: number;
  private providerGetter: () => OcrProvider | undefined;
  private readonly pending: QueuedJob[] = [];
  private readonly running = new Set<QueuedJob>();
  private readonly byKey = new Map<string, QueuedJob>();
  private seq = 0;
  private totalCompleted = 0;
  private totalFailed = 0;

  constructor(options: {
    readonly maxConcurrency?: number;
    readonly maxQueueSize?: number;
    readonly getProvider: () => OcrProvider | undefined;
  }) {
    this.maxConcurrency = Math.max(1, Math.min(16, Math.floor(options.maxConcurrency ?? DEFAULT_OCR_MAX_CONCURRENCY)));
    this.maxQueueSize = Math.max(10, Math.floor(options.maxQueueSize ?? 500));
    this.providerGetter = options.getProvider;
  }

  setMaxConcurrency(next: number): void {
    this.maxConcurrency = Math.max(1, Math.min(16, Math.floor(next)));
    this.pump();
  }

  setProviderGetter(getter: () => OcrProvider | undefined): void {
    this.providerGetter = getter;
  }

  snapshot(): PriorityOcrQueueSnapshot {
    const byPriority = { 0: 0, 1: 0, 2: 0 };
    for (const job of this.pending) {
      byPriority[job.priority] += 1;
    }
    return {
      running: this.running.size,
      queued: this.pending.length,
      byPriority,
      maxConcurrency: this.maxConcurrency,
      totalCompleted: this.totalCompleted,
      totalFailed: this.totalFailed,
    };
  }

  private sortPending(): void {
    this.pending.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.seq - b.seq));
  }

  private emitQueuePositions(): void {
    const queueTotal = this.pending.length;
    const runningCount = this.running.size;
    for (let i = 0; i < this.pending.length; i += 1) {
      const job = this.pending[i]!;
      const evt: OcrProgressEvent = {
        phase: 'queued',
        priority: job.priority,
        queuePosition: i + 1,
        queueTotal,
        runningCount,
        message: `排队等待 OCR 识别（第 ${i + 1}/${queueTotal} 位）…`,
      };
      for (const w of job.waiters) {
        try { w.onProgress?.(evt); } catch { /* ignore */ }
      }
    }
  }

  submit(request: OcrParseRequest): Promise<OcrParseResult> {
    if (request.signal?.aborted) {
      return Promise.reject(request.signal.reason ?? new Error('OCR_ABORTED'));
    }
    const provider = this.providerGetter();
    if (!provider) {
      return Promise.reject(new Error('OCR_NOT_CONFIGURED'));
    }

    const optKey = request.options ? JSON.stringify(request.options) : '';
    const dedupKey = `${request.sha256}:${request.fileType}:${request.force ? 'f' : 'a'}:${optKey}`;
    const existing = this.byKey.get(dedupKey);

    if (existing && existing.state !== 'settled') {
      // Dynamic priority promotion: e.g. a P0 chat request arriving for a P2 queued KB job
      // immediately promotes that job to the front of the queue!
      if (request.priority < existing.priority && existing.state === 'queued') {
        existing.priority = request.priority;
        this.sortPending();
        this.emitQueuePositions();
      }
      return this.attachWaiter(existing, request);
    }

    if (this.pending.length >= this.maxQueueSize) {
      return Promise.reject(new Error(`OCR_QUEUE_FULL:${this.maxQueueSize}`));
    }

    this.seq += 1;
    const job: QueuedJob = {
      dedupKey,
      request,
      priority: request.priority,
      enqueuedAt: Date.now(),
      seq: this.seq,
      state: 'queued',
      controller: new AbortController(),
      waiters: new Set(),
    };
    this.byKey.set(dedupKey, job);
    this.pending.push(job);
    this.sortPending();

    const promise = this.attachWaiter(job, request);
    this.pump();
    return promise;
  }

  private attachWaiter(job: QueuedJob, request: OcrParseRequest): Promise<OcrParseResult> {
    return new Promise<OcrParseResult>((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const waiter: QueueWaiter = {
        resolve,
        reject,
        onProgress: request.onProgress,
        cleanupAbort: () => {
          if (request.signal && onAbort) {
            request.signal.removeEventListener('abort', onAbort);
          }
        },
      };
      onAbort = () => {
        if (!job.waiters.delete(waiter)) return;
        waiter.cleanupAbort?.();
        reject(request.signal?.reason instanceof Error ? request.signal.reason : new Error('OCR_ABORTED'));
        // Only abort the shared upstream job once ALL waiters have cancelled.
        if (job.waiters.size === 0 && job.state !== 'settled') {
          this.cancelJob(job);
        }
      };
      if (request.signal) {
        if (request.signal.aborted) {
          reject(request.signal.reason instanceof Error ? request.signal.reason : new Error('OCR_ABORTED'));
          return;
        }
        request.signal.addEventListener('abort', onAbort, { once: true });
      }
      job.waiters.add(waiter);

      if (job.state === 'running') {
        try {
          request.onProgress?.({
            phase: 'running',
            priority: job.priority,
            queuePosition: 0,
            queueTotal: this.pending.length,
            runningCount: this.running.size,
            message: `正在进行 OCR 版面识别（${job.request.fileName}）…`,
          });
        } catch {
          // ignore
        }
      } else if (job.state === 'queued') {
        const pos = this.pending.indexOf(job) + 1;
        if (pos > 0) {
          try {
            request.onProgress?.({
              phase: 'queued',
              priority: job.priority,
              queuePosition: pos,
              queueTotal: this.pending.length,
              runningCount: this.running.size,
              message: `排队等待 OCR 识别（第 ${pos}/${this.pending.length} 位）…`,
            });
          } catch {
            // ignore
          }
        }
      }
    });
  }

  private cancelJob(job: QueuedJob): void {
    const idx = this.pending.indexOf(job);
    if (idx >= 0) {
      this.pending.splice(idx, 1);
      job.state = 'settled';
      this.byKey.delete(job.dedupKey);
      this.emitQueuePositions();
      return;
    }
    job.controller.abort(new Error('OCR_ABORTED'));
  }

  private pump(): void {
    while (this.running.size < this.maxConcurrency && this.pending.length > 0) {
      const next = this.pending.shift()!;
      if (next.waiters.size === 0) {
        next.state = 'settled';
        this.byKey.delete(next.dedupKey);
        continue;
      }
      void this.runJob(next);
    }
    this.emitQueuePositions();
  }

  private async runJob(job: QueuedJob): Promise<void> {
    job.state = 'running';
    this.running.add(job);
    const startEvt: OcrProgressEvent = {
      phase: 'running',
      priority: job.priority,
      queuePosition: 0,
      queueTotal: this.pending.length,
      runningCount: this.running.size,
      message: `正在进行 OCR 版面识别（${job.request.fileName}）…`,
    };
    for (const w of job.waiters) {
      try { w.onProgress?.(startEvt); } catch { /* ignore */ }
    }

    try {
      const provider = this.providerGetter();
      if (!provider) throw new Error('OCR_NOT_CONFIGURED');
      const result = await provider.parse({
        ...job.request,
        signal: job.controller.signal,
      });
      this.totalCompleted += 1;
      job.state = 'settled';
      const doneEvt: OcrProgressEvent = {
        phase: 'done',
        priority: job.priority,
        queuePosition: 0,
        queueTotal: this.pending.length,
        runningCount: Math.max(0, this.running.size - 1),
        pageCount: result.pages.length,
        completedPages: result.pages.length,
        message: 'OCR 识别完成',
      };
      for (const w of job.waiters) {
        w.cleanupAbort?.();
        try { w.onProgress?.(doneEvt); } catch { /* ignore */ }
        w.resolve(result);
      }
      job.waiters.clear();
    } catch (error) {
      this.totalFailed += 1;
      job.state = 'settled';
      const failEvt: OcrProgressEvent = {
        phase: 'failed',
        priority: job.priority,
        queuePosition: 0,
        queueTotal: this.pending.length,
        runningCount: Math.max(0, this.running.size - 1),
        message: `OCR 识别失败：${error instanceof Error ? error.message : String(error)}`,
      };
      for (const w of job.waiters) {
        w.cleanupAbort?.();
        try { w.onProgress?.(failEvt); } catch { /* ignore */ }
        w.reject(error);
      }
      job.waiters.clear();
    } finally {
      this.running.delete(job);
      this.byKey.delete(job.dedupKey);
      this.pump();
    }
  }
}
