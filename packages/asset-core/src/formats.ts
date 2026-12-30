/**
 * Browser-safe single source of truth for all supported asset formats, MIME types,
 * categories, and upload `accept` strings across the entire repository.
 *
 * ZERO Node built-in imports are allowed in this file so client bundles can import
 * `workdsh-asset-core/formats` directly.
 */

export type AssetCategory = 'document' | 'table' | 'media';

/**
 * Compile-time single source of truth gating all tabular asset capabilities
 * (`.csv` / `.xlsx` upload, auto-derivation, table preview, `table_inspect` & `table_exec`).
 *
 * Flip to `true` and rebuild to release tabular/Excel capabilities.
 * Intentionally NOT exposed via user settings, profile config, URL params, or env vars.
 */
export const TABULAR_ASSETS_ENABLED: boolean = false;

export interface FormatGateOptions {
  /** Override compile-time gate (intended strictly for automated tests and offline migration). */
  readonly enableTabular?: boolean;
}

export type AssetKind =
  | 'markdown'
  | 'text'
  | 'html'
  | 'pdf'
  | 'docx'
  | 'pptx'
  | 'csv'
  | 'xlsx'
  | 'image'
  | 'audio'
  | 'video';

/** Formats that support text/table extraction and optional knowledge indexing. */
export type IndexableAssetKind = Exclude<AssetKind, 'image' | 'audio' | 'video'>;

/** Tabular formats routed through lossless grid + JS/SQLite derivation. */
export type TableAssetKind = 'csv' | 'xlsx';

export interface AssetFormatSpec {
  readonly ext: string;
  readonly kind: AssetKind;
  readonly category: AssetCategory;
  readonly mediaType: string;
  readonly parseable: boolean;
  /** Whether raster/scanned content can be converted to Markdown via the unified OCR pipeline. */
  readonly ocrDerivable?: boolean;
  readonly label: string;
}

/** Complete format registry including compile-time gated tabular formats. */
export const ALL_ASSET_FORMAT_REGISTRY: readonly AssetFormatSpec[] = Object.freeze([
  // Document formats
  { ext: '.md', kind: 'markdown', category: 'document', mediaType: 'text/markdown; charset=utf-8', parseable: true, label: 'Markdown' },
  { ext: '.markdown', kind: 'markdown', category: 'document', mediaType: 'text/markdown; charset=utf-8', parseable: true, label: 'Markdown' },
  { ext: '.txt', kind: 'text', category: 'document', mediaType: 'text/plain; charset=utf-8', parseable: true, label: 'TXT' },
  { ext: '.html', kind: 'html', category: 'document', mediaType: 'text/html; charset=utf-8', parseable: true, label: 'HTML' },
  { ext: '.htm', kind: 'html', category: 'document', mediaType: 'text/html; charset=utf-8', parseable: true, label: 'HTML' },
  { ext: '.pdf', kind: 'pdf', category: 'document', mediaType: 'application/pdf', parseable: true, ocrDerivable: true, label: 'PDF' },
  { ext: '.docx', kind: 'docx', category: 'document', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', parseable: true, label: 'Word' },
  { ext: '.pptx', kind: 'pptx', category: 'document', mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', parseable: true, label: 'PowerPoint' },

  // Tabular formats (gated by `TABULAR_ASSETS_ENABLED`)
  { ext: '.csv', kind: 'csv', category: 'table', mediaType: 'text/csv; charset=utf-8', parseable: true, label: 'CSV' },
  { ext: '.xlsx', kind: 'xlsx', category: 'table', mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', parseable: true, label: 'Excel' },

  // Media originals: raster images are OCR-derivable via the unified pipeline (B7-001);
  // animated GIF, SVG, audio, and video remain non-OCR originals.
  { ext: '.png', kind: 'image', category: 'media', mediaType: 'image/png', parseable: false, ocrDerivable: true, label: 'PNG' },
  { ext: '.jpg', kind: 'image', category: 'media', mediaType: 'image/jpeg', parseable: false, ocrDerivable: true, label: 'JPEG' },
  { ext: '.jpeg', kind: 'image', category: 'media', mediaType: 'image/jpeg', parseable: false, ocrDerivable: true, label: 'JPEG' },
  { ext: '.webp', kind: 'image', category: 'media', mediaType: 'image/webp', parseable: false, ocrDerivable: true, label: 'WebP' },
  { ext: '.gif', kind: 'image', category: 'media', mediaType: 'image/gif', parseable: false, label: 'GIF' },
  { ext: '.svg', kind: 'image', category: 'media', mediaType: 'image/svg+xml', parseable: false, label: 'SVG' },
  { ext: '.mp3', kind: 'audio', category: 'media', mediaType: 'audio/mpeg', parseable: false, label: 'MP3' },
  { ext: '.wav', kind: 'audio', category: 'media', mediaType: 'audio/wav', parseable: false, label: 'WAV' },
  { ext: '.m4a', kind: 'audio', category: 'media', mediaType: 'audio/mp4', parseable: false, label: 'M4A' },
  { ext: '.ogg', kind: 'audio', category: 'media', mediaType: 'audio/ogg', parseable: false, label: 'OGG' },
  { ext: '.flac', kind: 'audio', category: 'media', mediaType: 'audio/flac', parseable: false, label: 'FLAC' },
  { ext: '.mp4', kind: 'video', category: 'media', mediaType: 'video/mp4', parseable: false, label: 'MP4' },
  { ext: '.webm', kind: 'video', category: 'media', mediaType: 'video/webm', parseable: false, label: 'WebM' },
  { ext: '.mov', kind: 'video', category: 'media', mediaType: 'video/quicktime', parseable: false, label: 'MOV' },
]);

/** Active format registry exposed to product surfaces (respects `TABULAR_ASSETS_ENABLED`). */
export const ASSET_FORMAT_REGISTRY: readonly AssetFormatSpec[] = Object.freeze(
  TABULAR_ASSETS_ENABLED
    ? [...ALL_ASSET_FORMAT_REGISTRY]
    : ALL_ASSET_FORMAT_REGISTRY.filter(spec => spec.category !== 'table'),
);

const ALL_BY_EXT: ReadonlyMap<string, AssetFormatSpec> = new Map(ALL_ASSET_FORMAT_REGISTRY.map(spec => [spec.ext, spec]));

export const DEFAULT_MEDIA_TYPES: Readonly<Record<AssetKind, string>> = Object.freeze({
  markdown: 'text/markdown',
  text: 'text/plain',
  html: 'text/html',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  image: 'image/png',
  audio: 'audio/mpeg',
  video: 'video/mp4',
});

export const DOCUMENT_EXTENSIONS: readonly string[] = Object.freeze(
  ASSET_FORMAT_REGISTRY.filter(spec => spec.category === 'document').map(spec => spec.ext),
);

export const TABLE_EXTENSIONS: readonly string[] = Object.freeze(
  ASSET_FORMAT_REGISTRY.filter(spec => spec.category === 'table').map(spec => spec.ext),
);

export const MEDIA_EXTENSIONS: readonly string[] = Object.freeze(
  ASSET_FORMAT_REGISTRY.filter(spec => spec.category === 'media').map(spec => spec.ext),
);

export const OCR_IMAGE_EXTENSIONS: readonly string[] = Object.freeze(
  ASSET_FORMAT_REGISTRY.filter(spec => spec.kind === 'image' && spec.ocrDerivable === true).map(spec => spec.ext),
);

export const INDEXABLE_EXTENSIONS: readonly string[] = Object.freeze(
  ASSET_FORMAT_REGISTRY.filter(spec => spec.parseable).map(spec => spec.ext),
);

export const ALL_ASSET_EXTENSIONS: readonly string[] = Object.freeze(
  ASSET_FORMAT_REGISTRY.map(spec => spec.ext),
);

/** Default ingest rule format whitelist for knowledge-indexed collections. */
export const DEFAULT_INGEST_FORMATS: readonly string[] = INDEXABLE_EXTENSIONS;

/** Map of dotted lowercase extension to `IndexableAssetKind` (for legacy library/knowledge admission). */
export const INDEXABLE_EXTENSION_KINDS: Readonly<Record<string, IndexableAssetKind>> = Object.freeze(
  Object.fromEntries(
    ASSET_FORMAT_REGISTRY.filter(spec => spec.parseable).map(spec => [spec.ext, spec.kind as IndexableAssetKind]),
  ),
);

/** Extract dotted lowercase extension from a filename or raw extension (browser-safe). */
export function extensionOf(fileNameOrExt: string): string {
  const trimmed = fileNameOrExt.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('.') && !trimmed.slice(1).includes('.') && !/[\\/]/.test(trimmed)) {
    return trimmed;
  }
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

export function extensionToSpec(fileNameOrExt: string, options?: FormatGateOptions): AssetFormatSpec | undefined {
  const spec = ALL_BY_EXT.get(extensionOf(fileNameOrExt));
  if (!spec) return undefined;
  const allowTabular = options?.enableTabular ?? TABULAR_ASSETS_ENABLED;
  if (spec.category === 'table' && !allowTabular) return undefined;
  return spec;
}

export function extensionToKind(fileNameOrExt: string, options?: FormatGateOptions): AssetKind | undefined {
  return extensionToSpec(fileNameOrExt, options)?.kind;
}

export function extensionToIndexableKind(fileNameOrExt: string, options?: FormatGateOptions): IndexableAssetKind | undefined {
  const spec = extensionToSpec(fileNameOrExt, options);
  return spec?.parseable ? (spec.kind as IndexableAssetKind) : undefined;
}

export function assetCategoryOf(fileNameOrExt: string, options?: FormatGateOptions): AssetCategory | undefined {
  return extensionToSpec(fileNameOrExt, options)?.category;
}

export function isSupportedAssetExtension(fileNameOrExt: string, options?: FormatGateOptions): boolean {
  return extensionToSpec(fileNameOrExt, options) !== undefined;
}

export function isIndexableExtension(fileNameOrExt: string, options?: FormatGateOptions): boolean {
  return extensionToSpec(fileNameOrExt, options)?.parseable === true;
}

export function isTabularExtension(fileNameOrExt: string, options?: FormatGateOptions): boolean {
  return extensionToSpec(fileNameOrExt, options)?.category === 'table';
}

export function isOcrImageExtension(fileNameOrExt: string): boolean {
  const spec = extensionToSpec(fileNameOrExt);
  return spec?.kind === 'image' && spec.ocrDerivable === true;
}

export function isOcrDerivableExtension(fileNameOrExt: string): boolean {
  return extensionToSpec(fileNameOrExt)?.ocrDerivable === true;
}

export function mediaTypeForFile(fileName: string): string {
  return ALL_BY_EXT.get(extensionOf(fileName))?.mediaType ?? 'application/octet-stream';
}

export function kindToMediaType(kind: AssetKind): string {
  return DEFAULT_MEDIA_TYPES[kind] ?? 'application/octet-stream';
}

/** Generate HTML `<input type="file" accept="...">` string from the single registry. */
export function buildUploadAccept(
  categories: readonly AssetCategory[] = ['document', 'table', 'media'],
  options?: FormatGateOptions,
): string {
  const allowed = new Set(categories);
  const allowTabular = options?.enableTabular ?? TABULAR_ASSETS_ENABLED;
  return ALL_ASSET_FORMAT_REGISTRY
    .filter(spec => allowed.has(spec.category) && (allowTabular || spec.category !== 'table'))
    .map(spec => spec.ext)
    .join(',');
}

/** Generate human-readable extension list for error messages and UI hints. */
export function formatListLabel(
  categories: readonly AssetCategory[] = ['document', 'table'],
  options?: FormatGateOptions,
): string {
  const allowed = new Set(categories);
  const allowTabular = options?.enableTabular ?? TABULAR_ASSETS_ENABLED;
  return ALL_ASSET_FORMAT_REGISTRY
    .filter(spec => allowed.has(spec.category) && (allowTabular || spec.category !== 'table'))
    .map(spec => spec.ext)
    .join(' / ');
}

export function assetKindLabel(kind: AssetKind): string {
  const labels: Record<AssetKind, string> = {
    markdown: 'Markdown',
    text: 'TXT',
    html: 'HTML',
    pdf: 'PDF',
    docx: 'Word',
    pptx: 'PowerPoint',
    csv: 'CSV',
    xlsx: 'Excel',
    image: '图片',
    audio: '音频',
    video: '视频',
  };
  return labels[kind] ?? kind;
}

/** Formats whose raw files are plain text and decoded via UTF-8 BOM → UTF-8 strict → gb18030. */
export const TEXT_DECODABLE_KINDS: ReadonlySet<AssetKind> = new Set<AssetKind>(['markdown', 'text', 'html', 'csv']);
