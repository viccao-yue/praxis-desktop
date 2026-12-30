/**
 * Content-addressed immutable derived cache keyed by original file `sha256`.
 *
 * Safe across multiple Web member Host processes:
 * - Each artifact is written to a unique same-directory temp file and atomically renamed.
 * - Once published, derived files are strictly immutable and opened read-only by all readers.
 * - Parse / encryption / limit failures fail OPEN: `meta.json` records `status: 'failed'`
 *   with explicit `errorCode` / `errorMessage` / `warnings` so callers preserve the original
 *   file handle without blocking user workflows.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  assetCategoryOf,
  extensionToKind,
  isOcrImageExtension,
  mediaTypeForFile,
  type AssetCategory,
  type AssetKind,
  type IndexableAssetKind,
} from './formats.js';
import { buildDocumentOutline, convertToMarkdown, type DocumentLocation, type OutlineEntry } from './convert.js';
import {
  OCR_PRIORITY_CHAT,
  shouldSkipImageOcr,
  type OcrParserEngine,
  type OcrParseRequest,
  type OcrParseResult,
  type OcrPriority,
  type OcrProgressEvent,
  type OcrRuntimeOptions,
  type OcrStatus,
  type OcrVisualClass,
} from './ocr.js';
import { triageAndExtractPdf } from './pdf-triage.js';
import {
  deriveTabularToDirectory,
  expandMergedCells,
  parseA1Range,
  TABULAR_LIMITS,
  type LosslessCell,
  type TabularGridMeta,
} from './tabular.js';

export const DERIVED_SCHEMA_VERSION = 1;

export interface DerivedAssetMeta {
  readonly schemaVersion: typeof DERIVED_SCHEMA_VERSION;
  readonly sha256: string;
  readonly name: string;
  readonly bytes: number;
  readonly kind: AssetKind | 'unknown';
  readonly category: AssetCategory | 'unknown';
  readonly mediaType: string;
  readonly status: 'ready' | 'failed';
  readonly warnings: readonly string[];
  readonly encoding?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  // Document / OCR fields
  readonly charCount?: number;
  readonly lineCount?: number;
  readonly locations?: readonly DocumentLocation[];
  readonly outline?: readonly OutlineEntry[];
  readonly parserEngine?: OcrParserEngine;
  readonly ocrStatus?: OcrStatus;
  readonly visualClass?: OcrVisualClass;
  readonly pageCount?: number;
  readonly ocrPages?: readonly number[];
  readonly ocrFingerprint?: string;
  readonly ocrDurationMs?: number;
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  // Table fields
  readonly gridMeta?: TabularGridMeta;
  readonly createdAt: string;
}

export function hasDerivedText(meta: DerivedAssetMeta | undefined): boolean {
  if (!meta || meta.status !== 'ready') return false;
  if (meta.category === 'document') return true;
  if (meta.kind === 'image' && meta.ocrStatus === 'ready' && (meta.charCount ?? 0) > 0) return true;
  return false;
}

export function normalizeSha256(digest: string): string {
  const cleaned = digest.startsWith('sha256:') ? digest.slice('sha256:'.length) : digest;
  if (!/^[0-9a-f]{64}$/i.test(cleaned)) {
    throw new Error(`INVALID_SHA256:${digest}`);
  }
  return cleaned.toLowerCase();
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function derivedAssetDir(cacheRoot: string, sha256: string, kind?: AssetKind | 'unknown'): string {
  const hex = normalizeSha256(sha256);
  const bucket = join(cacheRoot, 'derived', hex.slice(0, 2));
  return kind ? join(bucket, `${hex}-${kind}`) : join(bucket, hex);
}

/**
 * Resolve an existing derived directory for `sha256`:
 * - When `kind` is given, check `<sha256>-<kind>` first, then fall back to legacy `<sha256>`
 *   only if its `meta.json` matches `kind`.
 * - When `kind` is omitted, prefer any `status === 'ready'` `<sha256>-<kind>` directory,
 *   then fall back to legacy `<sha256>` or any `<sha256>-*` directory.
 */
function resolveExistingDerivedDir(cacheRoot: string, sha256: string, kind?: AssetKind | 'unknown'): string {
  const hex = normalizeSha256(sha256);
  const bucket = join(cacheRoot, 'derived', hex.slice(0, 2));
  if (kind) {
    const typed = join(bucket, `${hex}-${kind}`);
    if (existsSync(join(typed, 'meta.json')) || existsSync(typed)) return typed;
    const legacy = join(bucket, hex);
    if (existsSync(join(legacy, 'meta.json'))) {
      try {
        const parsed = JSON.parse(readFileSync(join(legacy, 'meta.json'), 'utf8')) as { kind?: string };
        if (parsed?.kind === kind) return legacy;
      } catch {
        // ignore corrupt legacy meta
      }
    }
    return typed;
  }

  // Wildcard lookup when caller only knows sha256 (e.g. `sha256:<hex>` handle)
  if (existsSync(bucket)) {
    try {
      const prefix = `${hex}-`;
      const candidates = readdirSync(bucket).filter((entry) => entry.startsWith(prefix));
      let fallbackDir: string | undefined;
      for (const entry of candidates) {
        const dir = join(bucket, entry);
        const metaPath = join(dir, 'meta.json');
        if (!existsSync(metaPath)) continue;
        if (!fallbackDir) fallbackDir = dir;
        try {
          const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as { status?: string };
          if (parsed?.status === 'ready') return dir;
        } catch {
          // ignore
        }
      }
      if (fallbackDir) return fallbackDir;
    } catch {
      // ignore readdir failure
    }
  }
  return join(bucket, hex);
}

async function atomicWriteText(target: string, content: string, replace = false): Promise<void> {
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  await writeFile(tmp, content, 'utf8');
  try {
    await rename(tmp, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (replace && (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES')) {
      try {
        await rm(target, { force: true });
        await rename(tmp, target);
        return;
      } catch {
        // Fall through to cleanup
      }
    }
    await rm(tmp, { force: true }).catch(() => {});
    if (!replace && (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES')) {
      if (existsSync(target)) return;
    }
    throw err;
  }
}

/**
 * Atomically mirror an existing derived cache directory (e.g. from member private
 * cache to team shared cache during `asset_promote`) to avoid duplicate OCR/parsing.
 */
export async function copyDerivedCacheEntry(params: {
  readonly sourceCacheRoot: string;
  readonly targetCacheRoot: string;
  readonly sha256: string;
  readonly kind?: AssetKind | 'unknown';
}): Promise<boolean> {
  if (params.sourceCacheRoot === params.targetCacheRoot) return true;
  const srcDir = resolveExistingDerivedDir(params.sourceCacheRoot, params.sha256, params.kind);
  const srcMetaPath = join(srcDir, 'meta.json');
  if (!existsSync(srcMetaPath)) return false;
  let meta: DerivedAssetMeta;
  try {
    meta = JSON.parse(await readFile(srcMetaPath, 'utf8')) as DerivedAssetMeta;
  } catch {
    return false;
  }
  const dstDir = derivedAssetDir(params.targetCacheRoot, meta.sha256, meta.kind);
  if (existsSync(join(dstDir, 'meta.json'))) {
    try {
      const existing = JSON.parse(await readFile(join(dstDir, 'meta.json'), 'utf8')) as DerivedAssetMeta;
      if (existing.status === 'ready' && existing.ocrStatus !== 'pending' && existing.ocrStatus !== 'failed') {
        return true;
      }
    } catch {
      // overwrite corrupt target
    }
  }
  await mkdir(dstDir, { recursive: true });
  const copyRecursive = async (from: string, to: string): Promise<void> => {
    const entries = await readdir(from, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.includes('.tmp-')) continue;
      const srcPath = join(from, entry.name);
      const dstPath = join(to, entry.name);
      if (entry.isDirectory()) {
        await mkdir(dstPath, { recursive: true });
        await copyRecursive(srcPath, dstPath);
      } else if (entry.isFile()) {
        const tmp = `${dstPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
        await copyFile(srcPath, tmp);
        try {
          await rename(tmp, dstPath);
        } catch {
          await rm(tmp, { force: true }).catch(() => {});
        }
      }
    }
  };
  await copyRecursive(srcDir, dstDir);
  return existsSync(join(dstDir, 'meta.json'));
}

export async function readDerivedMeta(
  cacheRoot: string,
  sha256: string,
  kind?: AssetKind | 'unknown',
): Promise<DerivedAssetMeta | undefined> {
  const dir = resolveExistingDerivedDir(cacheRoot, sha256, kind);
  const metaPath = join(dir, 'meta.json');
  try {
    const raw = await readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as DerivedAssetMeta;
    if (parsed && parsed.schemaVersion === DERIVED_SCHEMA_VERSION && parsed.sha256) {
      if (kind && parsed.kind !== kind) return undefined;
      return parsed;
    }
    return undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return undefined;
  }
}

function needsOcrCacheUpgrade(
  cached: DerivedAssetMeta,
  params: {
    readonly ocrRunner?: (req: OcrParseRequest) => Promise<OcrParseResult>;
    readonly ocrFingerprint?: string;
    readonly forceOcr?: boolean;
    readonly name: string;
  },
): boolean {
  if (params.forceOcr) return true;
  if (!params.ocrRunner) return false;
  if (cached.kind === 'image' && isOcrImageExtension(params.name)) {
    if (cached.ocrStatus === undefined || cached.ocrStatus === 'pending') return true;
    if (cached.ocrStatus === 'failed' && params.ocrFingerprint && cached.ocrFingerprint !== params.ocrFingerprint) {
      return true;
    }
    return false;
  }
  if (cached.kind === 'pdf') {
    if (cached.ocrStatus === 'pending') return true;
    // Upgrade legacy M7 scanned PDF caches created before OCR support existed.
    if (
      cached.parserEngine === undefined &&
      cached.warnings.some((w) => /扫描件|乱码|未启用 OCR/.test(w))
    ) {
      return true;
    }
    if (cached.ocrStatus === 'failed' && params.ocrFingerprint && cached.ocrFingerprint !== params.ocrFingerprint) {
      return true;
    }
  }
  return false;
}

export async function deriveAndCacheAsset(params: {
  readonly cacheRoot: string;
  readonly sha256?: string;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly signal?: AbortSignal;
  readonly tabularLimits?: Partial<typeof TABULAR_LIMITS>;
  /** Override compile-time tabular gate (strictly for automated tests). */
  readonly enableTabular?: boolean;
  /** Optional offline OCR runner (e.g. PriorityOcrQueue or front-door HTTP proxy client). */
  readonly ocrRunner?: (req: OcrParseRequest) => Promise<OcrParseResult>;
  /** Fingerprint of the active OCR configuration, used to auto-upgrade failed/stale caches. */
  readonly ocrFingerprint?: string;
  /** Priority tier passed to `ocrRunner` (0=chat, 1=manual, 2=KB ingest). */
  readonly ocrPriority?: OcrPriority;
  /** Force OCR re-execution even when native text or cached OCR exists. */
  readonly forceOcr?: boolean;
  /** Per-request PaddleOCR-VL runtime options override. */
  readonly ocrOptions?: Partial<OcrRuntimeOptions>;
  /** Skip calling OCR synchronously and record `ocrStatus: 'pending'` for async background processing. */
  readonly deferOcr?: boolean;
  /** Optional progress callback surfaced to chat waiting indicators / OCR center. */
  readonly onProgress?: (progress: OcrProgressEvent) => void;
}): Promise<DerivedAssetMeta> {
  const { cacheRoot, name, bytes, signal } = params;
  const gate = { enableTabular: params.enableTabular };
  signal?.throwIfAborted();
  const byteLength = bytes.byteLength;
  const hex = normalizeSha256(params.sha256 ?? sha256Hex(bytes));
  const kind = extensionToKind(name, gate);
  const cacheKind: AssetKind | 'unknown' = kind ?? 'unknown';
  const cached = await readDerivedMeta(cacheRoot, hex, cacheKind);
  if (
    cached &&
    cached.kind === cacheKind &&
    cached.status === 'ready' &&
    !needsOcrCacheUpgrade(cached, {
      ocrRunner: params.ocrRunner,
      ocrFingerprint: params.ocrFingerprint,
      forceOcr: params.forceOcr,
      name,
    })
  ) {
    return cached;
  }

  const dir = derivedAssetDir(cacheRoot, hex, cacheKind);
  await mkdir(dir, { recursive: true });
  const category = assetCategoryOf(name, gate);
  const mediaType = mediaTypeForFile(name);
  const createdAt = new Date().toISOString();
  const replace = Boolean(cached || params.forceOcr);

  // Unknown / unsupported extensions: fail open with explicit notice.
  if (!kind || !category) {
    const meta: DerivedAssetMeta = {
      schemaVersion: DERIVED_SCHEMA_VERSION,
      sha256: hex,
      name,
      bytes: byteLength,
      kind: 'unknown',
      category: 'unknown',
      mediaType,
      status: 'failed',
      errorCode: 'asset/unsupported-format',
      errorMessage: `暂不支持自动解析该文件格式（${name}）；原件已完整保留。`,
      warnings: ['原件已保留，可下载或在本地工具中查看。'],
      createdAt,
    };
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
    return meta;
  }

  // Media originals: raster images go through unified OCR pipeline when configured (B7-001).
  if (category === 'media') {
    if (kind === 'image' && isOcrImageExtension(name)) {
      const precheck = shouldSkipImageOcr(bytes, name);
      const dims = {
        ...(typeof precheck.header.width === 'number' ? { imageWidth: precheck.header.width } : {}),
        ...(typeof precheck.header.height === 'number' ? { imageHeight: precheck.header.height } : {}),
      };
      if (precheck.skip && !params.forceOcr) {
        const meta: DerivedAssetMeta = {
          schemaVersion: DERIVED_SCHEMA_VERSION,
          sha256: hex,
          name,
          bytes: byteLength,
          kind,
          category,
          mediaType,
          status: 'ready',
          parserEngine: 'native',
          ocrStatus: 'not_needed',
          visualClass: 'visual',
          ...dims,
          warnings: [precheck.reason ?? '该图片跳过自动 OCR；原件已保留。'],
          createdAt,
        };
        await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
        return meta;
      }

      if (params.deferOcr) {
        const meta: DerivedAssetMeta = {
          schemaVersion: DERIVED_SCHEMA_VERSION,
          sha256: hex,
          name,
          bytes: byteLength,
          kind,
          category,
          mediaType,
          status: 'ready',
          parserEngine: 'native',
          ocrStatus: 'pending',
          visualClass: 'none',
          ...dims,
          warnings: ['图片已保存，正在后台排队进行 OCR 识别。'],
          createdAt,
        };
        await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
        return meta;
      }

      if (params.ocrRunner) {
        try {
          const ocrResult = await params.ocrRunner({
            bytes,
            fileName: name,
            fileType: 'image',
            sha256: hex,
            priority: params.ocrPriority ?? OCR_PRIORITY_CHAT,
            force: params.forceOcr,
            options: params.ocrOptions,
            signal,
            onProgress: params.onProgress,
          });
          const markdown = ocrResult.markdown;
          const outline = buildDocumentOutline(markdown);
          await atomicWriteText(join(dir, 'content.md'), markdown, true);
          await atomicWriteText(join(dir, 'outline.json'), JSON.stringify(outline), true);
          const ocrStatus: OcrStatus = ocrResult.hasText ? 'ready' : 'no_text';
          const meta: DerivedAssetMeta = {
            schemaVersion: DERIVED_SCHEMA_VERSION,
            sha256: hex,
            name,
            bytes: byteLength,
            kind,
            category,
            mediaType,
            status: 'ready',
            warnings: ocrResult.hasText
              ? [...ocrResult.warnings]
              : [...ocrResult.warnings, '图片未识别到有效文字内容（纯视觉图片），完整原件已保留。'],
            charCount: markdown.length,
            lineCount: markdown ? markdown.split('\n').length : 0,
            outline,
            parserEngine: 'paddleocr-vl',
            ocrStatus,
            visualClass: ocrResult.visualClass,
            pageCount: 1,
            ocrPages: [1],
            ocrFingerprint: ocrResult.fingerprint,
            ocrDurationMs: ocrResult.durationMs,
            ...dims,
            createdAt,
          };
          await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), true);
          return meta;
        } catch (error) {
          if (signal?.aborted) throw error;
          const rawMsg = error instanceof Error ? error.message : String(error);
          const meta: DerivedAssetMeta = {
            schemaVersion: DERIVED_SCHEMA_VERSION,
            sha256: hex,
            name,
            bytes: byteLength,
            kind,
            category,
            mediaType,
            status: 'ready',
            parserEngine: 'native',
            ocrStatus: 'failed',
            visualClass: 'none',
            ...(params.ocrFingerprint ? { ocrFingerprint: params.ocrFingerprint } : {}),
            errorCode: 'asset/ocr-failed',
            errorMessage: rawMsg,
            warnings: [`图片 OCR 识别失败（${rawMsg}）；完整原件已保留，未阻塞操作。`],
            ...dims,
            createdAt,
          };
          await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), true);
          return meta;
        }
      }

      // OCR service not configured: fail open cleanly.
      const meta: DerivedAssetMeta = {
        schemaVersion: DERIVED_SCHEMA_VERSION,
        sha256: hex,
        name,
        bytes: byteLength,
        kind,
        category,
        mediaType,
        status: 'ready',
        parserEngine: 'native',
        ocrStatus: 'not_needed',
        visualClass: 'none',
        ...dims,
        warnings: ['尚未配置离线 OCR 服务，图片仅保留原件与预览。'],
        createdAt,
      };
      await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
      return meta;
    }

    const meta: DerivedAssetMeta = {
      schemaVersion: DERIVED_SCHEMA_VERSION,
      sha256: hex,
      name,
      bytes: byteLength,
      kind,
      category,
      mediaType,
      status: 'ready',
      parserEngine: 'native',
      ocrStatus: 'not_needed',
      visualClass: 'none',
      warnings: ['基础多媒体原件：提供原件存储、元信息、预览与下载。'],
      createdAt,
    };
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
    return meta;
  }

  // Table formats: lossless grid + optional immutable read-only `.sqlite` mirror.
  if (category === 'table' && (kind === 'csv' || kind === 'xlsx')) {
    try {
      const gridMeta = await deriveTabularToDirectory({
        kind,
        bytes,
        targetDir: dir,
        limits: params.tabularLimits,
        signal,
      });
      await atomicWriteText(join(dir, 'grid.meta.json'), JSON.stringify(gridMeta));
      const meta: DerivedAssetMeta = {
        schemaVersion: DERIVED_SCHEMA_VERSION,
        sha256: hex,
        name,
        bytes: byteLength,
        kind,
        category,
        mediaType,
        status: 'ready',
        warnings: gridMeta.warnings,
        ...(gridMeta.encoding ? { encoding: gridMeta.encoding } : {}),
        gridMeta,
        createdAt,
      };
      await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta));
      return meta;
    } catch (error) {
      if (signal?.aborted) throw error;
      const rawMsg = error instanceof Error ? error.message : String(error);
      const code = /^[A-Z0-9_]+(?:\/[a-z0-9-]+)?/.exec(rawMsg)?.[0] ?? 'asset/table-parse-failed';
      const meta: DerivedAssetMeta = {
        schemaVersion: DERIVED_SCHEMA_VERSION,
        sha256: hex,
        name,
        bytes: byteLength,
        kind,
        category,
        mediaType,
        status: 'failed',
        errorCode: code,
        errorMessage: rawMsg,
        warnings: [`表格解析失败（${rawMsg}）；原件已完整保留。`],
        createdAt,
      };
      await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta));
      return meta;
    }
  }

  // Document formats: PDF runs per-page health triage -> selective OCR escalation (B7-001).
  if (kind === 'pdf') {
    try {
      const triaged = await triageAndExtractPdf(bytes, signal);
      const shouldOcr = params.forceOcr === true || triaged.needsOcr;

      if (shouldOcr && params.deferOcr) {
        const outline = buildDocumentOutline(triaged.markdown);
        await atomicWriteText(join(dir, 'content.md'), triaged.markdown, true);
        await atomicWriteText(join(dir, 'outline.json'), JSON.stringify(outline), true);
        const meta: DerivedAssetMeta = {
          schemaVersion: DERIVED_SCHEMA_VERSION,
          sha256: hex,
          name,
          bytes: byteLength,
          kind,
          category,
          mediaType,
          status: 'ready',
          warnings: [...triaged.warnings, '已入后台队列等待 OCR 识别。'],
          charCount: triaged.markdown.length,
          lineCount: triaged.markdown.split('\n').length,
          locations: triaged.locations,
          outline,
          parserEngine: 'native',
          ocrStatus: 'pending',
          visualClass: 'none',
          pageCount: triaged.pageCount,
          ocrPages: triaged.badPages,
          createdAt,
        };
        await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), true);
        return meta;
      }

      if (shouldOcr && params.ocrRunner) {
        try {
          const ocrResult = await params.ocrRunner({
            bytes,
            fileName: name,
            fileType: 'pdf',
            sha256: hex,
            priority: params.ocrPriority ?? OCR_PRIORITY_CHAT,
            force: params.forceOcr,
            options: params.ocrOptions,
            signal,
            onProgress: params.onProgress,
          });
          // Merge per page: prefer OCR output for bad/forced pages, fall back to healthy native text
          // if an OCR page came back unexpectedly empty.
          const finalSections: string[] = [];
          const badSet = new Set(triaged.badPages);
          const totalPages = Math.max(triaged.pageCount, ocrResult.pages.length);
          const ocrPagesApplied: number[] = [];
          for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
            const nativePage = triaged.pages[pageNumber - 1];
            const ocrPage = ocrResult.pages[pageNumber - 1];
            const ocrText = ocrPage?.markdown.trim() ?? '';
            const nativeText = nativePage?.text.trim() ?? '';
            const useOcr = params.forceOcr || badSet.has(pageNumber) || !nativePage || nativePage.health !== 'healthy';
            if (useOcr && ocrText) {
              finalSections.push(`## 第 ${pageNumber} 页\n\n${ocrText}`);
              ocrPagesApplied.push(pageNumber);
            } else if (ocrText && triaged.overall !== 'hybrid') {
              finalSections.push(`## 第 ${pageNumber} 页\n\n${ocrText}`);
              ocrPagesApplied.push(pageNumber);
            } else if (nativeText) {
              finalSections.push(`## 第 ${pageNumber} 页\n\n${nativeText}`);
            } else {
              finalSections.push(`## 第 ${pageNumber} 页\n\n${ocrText}`);
              if (ocrText) ocrPagesApplied.push(pageNumber);
            }
          }
          const finalMarkdown = `${finalSections.join('\n\n')}\n`;
          const outline = buildDocumentOutline(finalMarkdown);
          const locations = Array.from({ length: totalPages }, (_, idx) => ({
            kind: 'page' as const,
            index: idx + 1,
            label: `第 ${idx + 1} 页`,
          }));
          await atomicWriteText(join(dir, 'content.md'), finalMarkdown, true);
          await atomicWriteText(join(dir, 'outline.json'), JSON.stringify(outline), true);
          const engine: OcrParserEngine =
            !params.forceOcr && triaged.overall === 'hybrid' && ocrPagesApplied.length < totalPages
              ? 'hybrid'
              : 'paddleocr-vl';
          const meta: DerivedAssetMeta = {
            schemaVersion: DERIVED_SCHEMA_VERSION,
            sha256: hex,
            name,
            bytes: byteLength,
            kind,
            category,
            mediaType,
            status: 'ready',
            warnings: [...ocrResult.warnings],
            charCount: finalMarkdown.length,
            lineCount: finalMarkdown.split('\n').length,
            locations,
            outline,
            parserEngine: engine,
            ocrStatus: ocrResult.hasText || finalMarkdown.trim().length > 0 ? 'ready' : 'no_text',
            visualClass: 'none',
            pageCount: totalPages,
            ocrPages: ocrPagesApplied,
            ocrFingerprint: ocrResult.fingerprint,
            ocrDurationMs: ocrResult.durationMs,
            createdAt,
          };
          await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), true);
          return meta;
        } catch (ocrErr) {
          if (signal?.aborted) throw ocrErr;
          const rawMsg = ocrErr instanceof Error ? ocrErr.message : String(ocrErr);
          const outline = buildDocumentOutline(triaged.markdown);
          await atomicWriteText(join(dir, 'content.md'), triaged.markdown, true);
          await atomicWriteText(join(dir, 'outline.json'), JSON.stringify(outline), true);
          const meta: DerivedAssetMeta = {
            schemaVersion: DERIVED_SCHEMA_VERSION,
            sha256: hex,
            name,
            bytes: byteLength,
            kind,
            category,
            mediaType,
            status: 'ready',
            warnings: [...triaged.warnings, `OCR 识别失败（${rawMsg}）；已回退内置文本并保留原件。`],
            charCount: triaged.markdown.length,
            lineCount: triaged.markdown.split('\n').length,
            locations: triaged.locations,
            outline,
            parserEngine: 'native',
            ocrStatus: 'failed',
            visualClass: 'none',
            pageCount: triaged.pageCount,
            ocrPages: triaged.badPages,
            ...(params.ocrFingerprint ? { ocrFingerprint: params.ocrFingerprint } : {}),
            errorCode: 'asset/ocr-failed',
            errorMessage: rawMsg,
            createdAt,
          };
          await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), true);
          return meta;
        }
      }

      // Healthy PDF or OCR unconfigured -> store native pdfjs extraction.
      const outline = buildDocumentOutline(triaged.markdown);
      await atomicWriteText(join(dir, 'content.md'), triaged.markdown, replace);
      await atomicWriteText(join(dir, 'outline.json'), JSON.stringify(outline), replace);
      const meta: DerivedAssetMeta = {
        schemaVersion: DERIVED_SCHEMA_VERSION,
        sha256: hex,
        name,
        bytes: byteLength,
        kind,
        category,
        mediaType,
        status: 'ready',
        warnings: triaged.warnings,
        charCount: triaged.markdown.length,
        lineCount: triaged.markdown.split('\n').length,
        locations: triaged.locations,
        outline,
        parserEngine: 'native',
        ocrStatus: shouldOcr ? 'failed' : 'not_needed',
        visualClass: 'none',
        pageCount: triaged.pageCount,
        ...(triaged.badPages.length ? { ocrPages: triaged.badPages } : {}),
        createdAt,
      };
      await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
      return meta;
    } catch (error) {
      if (signal?.aborted) throw error;
      const rawMsg = error instanceof Error ? error.message : String(error);
      const code = /^[a-z0-9_/-]+/i.exec(rawMsg)?.[0] ?? 'asset/document-parse-failed';
      const meta: DerivedAssetMeta = {
        schemaVersion: DERIVED_SCHEMA_VERSION,
        sha256: hex,
        name,
        bytes: byteLength,
        kind,
        category,
        mediaType,
        status: 'failed',
        errorCode: code,
        errorMessage: rawMsg,
        warnings: [`文档解析失败（${rawMsg}）；原件已完整保留。`],
        createdAt,
      };
      await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
      return meta;
    }
  }

  // Other document formats: full structured Markdown + outline + anchors (NO silent truncation!).
  try {
    const converted = await convertToMarkdown(kind as IndexableAssetKind, bytes, signal);
    const outline = buildDocumentOutline(converted.markdown);
    await atomicWriteText(join(dir, 'content.md'), converted.markdown, replace);
    await atomicWriteText(join(dir, 'outline.json'), JSON.stringify(outline), replace);
    const meta: DerivedAssetMeta = {
      schemaVersion: DERIVED_SCHEMA_VERSION,
      sha256: hex,
      name,
      bytes: byteLength,
      kind,
      category,
      mediaType,
      status: 'ready',
      warnings: converted.warnings,
      ...(converted.encoding ? { encoding: converted.encoding } : {}),
      charCount: converted.markdown.length,
      lineCount: converted.markdown.split('\n').length,
      locations: converted.locations,
      outline,
      parserEngine: 'native',
      ocrStatus: 'not_needed',
      visualClass: 'none',
      createdAt,
    };
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
    return meta;
  } catch (error) {
    if (signal?.aborted) throw error;
    const rawMsg = error instanceof Error ? error.message : String(error);
    const code = /^[a-z0-9_/-]+/i.exec(rawMsg)?.[0] ?? 'asset/document-parse-failed';
    const meta: DerivedAssetMeta = {
      schemaVersion: DERIVED_SCHEMA_VERSION,
      sha256: hex,
      name,
      bytes: byteLength,
      kind,
      category,
      mediaType,
      status: 'failed',
      errorCode: code,
      errorMessage: rawMsg,
      warnings: [`文档解析失败（${rawMsg}）；原件已完整保留。`],
      createdAt,
    };
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta), replace);
    return meta;
  }
}

export async function readDerivedMarkdownSlice(
  cacheRoot: string,
  sha256: string,
  offset = 0,
  limit = 16_000,
  kind?: AssetKind | 'unknown',
): Promise<{
  readonly totalChars: number;
  readonly offset: number;
  readonly limit: number;
  readonly nextOffset: number | null;
  readonly hasMore: boolean;
  readonly content: string;
}> {
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.min(64_000, Math.floor(limit)));
  const contentPath = join(resolveExistingDerivedDir(cacheRoot, sha256, kind), 'content.md');
  const full = await readFile(contentPath, 'utf8');
  const totalChars = full.length;
  const clampedOffset = Math.min(safeOffset, totalChars);
  const end = Math.min(totalChars, clampedOffset + safeLimit);
  const hasMore = end < totalChars;
  return {
    totalChars,
    offset: clampedOffset,
    limit: safeLimit,
    nextOffset: hasMore ? end : null,
    hasMore,
    content: full.slice(clampedOffset, end),
  };
}

/**
 * Read full derived Markdown without the 64k page cap (for indexing & full-document workflows).
 * Throws explicit `ASSET_DOC_TOO_LARGE` when exceeding `maxChars` — never silently truncates.
 */
export async function readDerivedMarkdownFull(
  cacheRoot: string,
  sha256: string,
  maxChars = 4_000_000,
  kind?: AssetKind | 'unknown',
): Promise<string> {
  const contentPath = join(resolveExistingDerivedDir(cacheRoot, sha256, kind), 'content.md');
  const full = await readFile(contentPath, 'utf8');
  if (full.length > maxChars) {
    throw new Error(`ASSET_DOC_TOO_LARGE:${full.length}>${maxChars}`);
  }
  return full;
}

export async function readTableGridMeta(
  cacheRoot: string,
  sha256: string,
  kind?: AssetKind | 'unknown',
): Promise<TabularGridMeta | undefined> {
  const gridPath = join(resolveExistingDerivedDir(cacheRoot, sha256, kind), 'grid.meta.json');
  try {
    return JSON.parse(await readFile(gridPath, 'utf8')) as TabularGridMeta;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

export function sqliteMirrorPath(
  cacheRoot: string,
  sha256: string,
  gridMeta?: TabularGridMeta,
  kind?: AssetKind | 'unknown',
): string | undefined {
  if (gridMeta && (!gridMeta.sqliteReady || !gridMeta.sqliteFile)) return undefined;
  const resolvedKind = kind ?? gridMeta?.kind;
  const candidate = join(resolveExistingDerivedDir(cacheRoot, sha256, resolvedKind), gridMeta?.sqliteFile ?? 'table.sqlite');
  return existsSync(candidate) ? candidate : undefined;
}

export const TABLE_SLICE_DEFAULT_MAX_ROWS = 20_000;

/**
 * Stream a bounded slice of lossless rows from `sheets/<index>.ndjson`, optionally
 * expanding merged cells. Refuses to silently truncate when the requested span
 * exceeds `maxRows`, throwing `TABLE_SLICE_TOO_LARGE` with explicit pagination guidance.
 */
export async function readTableRowsRange(params: {
  readonly cacheRoot: string;
  readonly sha256: string;
  readonly kind?: AssetKind | 'unknown';
  readonly sheetIndex: number;
  readonly range?: string;
  readonly expandMerged?: boolean;
  readonly maxRows?: number;
}): Promise<{
  readonly sheetName: string;
  readonly startRow: number;
  readonly endRow: number;
  readonly totalRows: number;
  readonly colCount: number;
  readonly hasMore: boolean;
  readonly rows: LosslessCell[][];
}> {
  const grid = await readTableGridMeta(params.cacheRoot, params.sha256, params.kind);
  if (!grid) throw new Error('TABLE_GRID_NOT_FOUND');
  const sheet = grid.sheets[params.sheetIndex];
  if (!sheet) throw new Error(`TABLE_SHEET_NOT_FOUND:${params.sheetIndex}`);
  const maxRows = Math.max(1, Math.min(TABLE_SLICE_DEFAULT_MAX_ROWS, params.maxRows ?? TABLE_SLICE_DEFAULT_MAX_ROWS));
  const bounds = params.range
    ? parseA1Range(params.range, sheet.rowCount, sheet.colCount)
    : { startRow: 1, endRow: sheet.rowCount, startCol: 1, endCol: sheet.colCount };
  const requestedRows = bounds.endRow >= bounds.startRow ? bounds.endRow - bounds.startRow + 1 : 0;
  if (requestedRows > maxRows) {
    throw new Error(
      `TABLE_SLICE_TOO_LARGE: requested ${requestedRows} rows (${bounds.startRow}..${bounds.endRow} of ${sheet.rowCount}) exceeds maxRows=${maxRows}; pass an explicit A1 range like "${bounds.startRow}:${bounds.startRow + maxRows - 1}" and paginate through all ${sheet.rowCount} rows.`,
    );
  }
  const targetEndRow = bounds.endRow;

  // Expand fetch window upward if any merged range starts above startRow and overlaps our slice.
  let fetchStartRow = bounds.startRow;
  if (params.expandMerged && sheet.mergedRanges.length > 0) {
    for (const range of sheet.mergedRanges) {
      try {
        const mb = parseA1Range(range, sheet.rowCount, sheet.colCount);
        if (mb.endRow >= bounds.startRow && mb.startRow <= targetEndRow && mb.startRow < fetchStartRow) {
          fetchStartRow = mb.startRow;
        }
      } catch {
        // Ignore unparseable merge metadata entries.
      }
    }
    // Keep upward expansion bounded so one giant merge cannot blow memory.
    if (bounds.startRow - fetchStartRow > maxRows) fetchStartRow = bounds.startRow;
  }

  const ndjsonPath = join(resolveExistingDerivedDir(params.cacheRoot, params.sha256, params.kind ?? grid.kind), sheet.rowsFile);
  const rawRows: LosslessCell[][] = [];
  const rl = createInterface({
    input: createReadStream(ndjsonPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let currentRow = 0;
  try {
    for await (const line of rl) {
      if (!line) continue;
      currentRow += 1;
      if (currentRow < fetchStartRow) continue;
      if (currentRow > targetEndRow) break;
      const parsed = JSON.parse(line) as LosslessCell[];
      rawRows.push(parsed);
    }
  } finally {
    rl.close();
  }

  const expanded = params.expandMerged && sheet.mergedRanges.length > 0
    ? expandMergedCells(rawRows, sheet.mergedRanges, fetchStartRow, 1)
    : rawRows;
  const trimTop = bounds.startRow - fetchStartRow;
  const rowWindow = trimTop > 0 ? expanded.slice(trimTop) : expanded;
  const sliced = bounds.startCol === 1 && bounds.endCol >= sheet.colCount
    ? rowWindow
    : rowWindow.map(row => row.slice(bounds.startCol - 1, bounds.endCol));

  const endRow = sliced.length > 0 ? bounds.startRow + sliced.length - 1 : bounds.startRow - 1;
  return {
    sheetName: sheet.name,
    startRow: bounds.startRow,
    endRow,
    totalRows: sheet.rowCount,
    colCount: sheet.colCount,
    hasMore: endRow < sheet.rowCount,
    rows: sliced,
  };
}
