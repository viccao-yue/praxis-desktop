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
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  assetCategoryOf,
  extensionToKind,
  mediaTypeForFile,
  type AssetCategory,
  type AssetKind,
  type IndexableAssetKind,
} from './formats.js';
import { buildDocumentOutline, convertToMarkdown, type DocumentLocation, type OutlineEntry } from './convert.js';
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
  // Document fields
  readonly charCount?: number;
  readonly lineCount?: number;
  readonly locations?: readonly DocumentLocation[];
  readonly outline?: readonly OutlineEntry[];
  // Table fields
  readonly gridMeta?: TabularGridMeta;
  readonly createdAt: string;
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

async function atomicWriteText(target: string, content: string): Promise<void> {
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  await writeFile(tmp, content, 'utf8');
  try {
    await rename(tmp, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    await rm(tmp, { force: true }).catch(() => {});
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
      if (existsSync(target)) return;
    }
    throw err;
  }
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

export async function deriveAndCacheAsset(params: {
  readonly cacheRoot: string;
  readonly sha256?: string;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly signal?: AbortSignal;
  readonly tabularLimits?: Partial<typeof TABULAR_LIMITS>;
  /** Override compile-time tabular gate (strictly for automated tests). */
  readonly enableTabular?: boolean;
}): Promise<DerivedAssetMeta> {
  const { cacheRoot, name, bytes, signal } = params;
  const gate = { enableTabular: params.enableTabular };
  signal?.throwIfAborted();
  const byteLength = bytes.byteLength;
  const hex = normalizeSha256(params.sha256 ?? sha256Hex(bytes));
  const kind = extensionToKind(name, gate);
  const cacheKind: AssetKind | 'unknown' = kind ?? 'unknown';
  const cached = await readDerivedMeta(cacheRoot, hex, cacheKind);
  if (cached && cached.kind === cacheKind && cached.status === 'ready') return cached;

  const dir = derivedAssetDir(cacheRoot, hex, cacheKind);
  await mkdir(dir, { recursive: true });
  const category = assetCategoryOf(name, gate);
  const mediaType = mediaTypeForFile(name);
  const createdAt = new Date().toISOString();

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
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta));
    return meta;
  }

  // Basic media originals: metadata only, no transcoding/ASR/OCR.
  if (category === 'media') {
    const meta: DerivedAssetMeta = {
      schemaVersion: DERIVED_SCHEMA_VERSION,
      sha256: hex,
      name,
      bytes: byteLength,
      kind,
      category,
      mediaType,
      status: 'ready',
      warnings: ['基础多媒体原件：首期仅提供存储、元信息、预览与下载，不做转码、语音转写或 OCR。'],
      createdAt,
    };
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta));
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

  // Document formats: full structured Markdown + outline + anchors (NO silent truncation!).
  try {
    const converted = await convertToMarkdown(kind as IndexableAssetKind, bytes, signal);
    const outline = buildDocumentOutline(converted.markdown);
    await atomicWriteText(join(dir, 'content.md'), converted.markdown);
    await atomicWriteText(join(dir, 'outline.json'), JSON.stringify(outline));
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
      createdAt,
    };
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta));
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
    await atomicWriteText(join(dir, 'meta.json'), JSON.stringify(meta));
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
