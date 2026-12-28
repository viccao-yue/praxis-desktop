/**
 * Unified Assets browser RPC client (`/api/workdsh-assets`).
 */
export type AssetSpace = 'my' | 'team';

export interface KnowledgeIndexConfigDto {
  readonly enabled: boolean;
  readonly metadataRequired: readonly string[];
  readonly metadataKeys: readonly string[];
  readonly dedup: 'sha256' | 'name+size' | 'none';
  readonly chunkSize: number;
  readonly chunkOverlap: number;
  readonly maxChunks: number;
  readonly vectorEnabled: boolean;
  readonly archived: boolean;
}

export interface AssetTreeEntryDto {
  readonly id: string;
  readonly space: AssetSpace;
  readonly spaceId: string;
  readonly kind: 'folder' | 'asset';
  readonly assetId?: string;
  readonly name: string;
  readonly parentId?: string;
  readonly folderPath?: string;
  readonly status: 'active' | 'disabled' | 'archived';
  readonly knowledgeIndex?: KnowledgeIndexConfigDto;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly description?: string;
  readonly ingestStatus?: 'none' | 'pending' | 'ready' | 'failed';
  readonly ingestWarning?: string;
  readonly ocrStatus?: 'not_needed' | 'pending' | 'ready' | 'no_text' | 'failed';
  readonly parserEngine?: 'native' | 'paddleocr-vl' | 'hybrid';
  readonly visualClass?: 'text_dominant' | 'mixed' | 'visual' | 'none';
  readonly pageCount?: number;
  readonly extractedChars?: number;
  readonly missingOriginal?: boolean;
  readonly vectorGeneration?: string;
  readonly sha256?: string;
  readonly category?: 'document' | 'table' | 'media';
  readonly mediaType?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly asset?: {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly category: 'document' | 'table' | 'media';
    readonly mediaType: string;
    readonly byteLength: number;
    readonly status: 'active' | 'disabled';
    readonly sha256?: string;
  };
  readonly revision?: {
    readonly id: string;
    readonly assetId: string;
    readonly number: number;
    readonly createdAt: string;
  };
}

export interface AssetSearchHitDto {
  readonly space: AssetSpace;
  readonly nodeId: string;
  readonly handle?: string;
  readonly folderId?: string;
  readonly chunkId: string;
  readonly documentName: string;
  readonly location?: string;
  readonly charOffset?: number;
  readonly totalChars?: number;
  readonly excerpt: string;
  readonly score: number;
  readonly tableOnlyMetadata: boolean;
  readonly sha256?: string;
  readonly retrievalMode?: 'bm25' | 'hybrid' | 'hybrid+rerank';
}

export interface AssetSearchResultDto {
  readonly hits: readonly AssetSearchHitDto[];
  readonly retrievalMode: 'bm25' | 'hybrid' | 'hybrid+rerank';
  readonly warnings: readonly string[];
}

export interface TablePreviewSheetDto {
  readonly name: string;
  readonly rowCount: number;
  readonly colCount: number;
  readonly mergedRangeCount: number;
  readonly formulaCount: number;
  readonly missingFormulaCacheCount: number;
  readonly colLetters: readonly string[];
  readonly sampleRows: readonly { readonly row: number; readonly values: readonly string[] }[];
  readonly truncatedCols: boolean;
  readonly truncatedRows: boolean;
}

export interface TablePreviewDto {
  readonly sqliteReady: boolean;
  readonly warnings: readonly string[];
  readonly sheets: readonly TablePreviewSheetDto[];
}

export interface AssetSelectionRefDto {
  readonly space: AssetSpace;
  readonly nodeId: string;
}

export interface AssetSelectionDetailDto extends AssetSelectionRefDto {
  readonly kind: 'folder' | 'asset';
  readonly name: string;
  readonly folderPath: string;
  readonly category?: 'document' | 'table' | 'media';
  readonly knowledgeIndexEnabled?: boolean;
  readonly fileCount?: number;
  readonly tableCount?: number;
}

export interface RetrievalConfigDto {
  readonly embedding?: {
    readonly protocol: 'custom' | 'openai-compatible';
    readonly endpoint: string;
    readonly model?: string;
    readonly credentialRef?: string;
    readonly timeoutMs?: number;
    readonly allowSelfSignedTls?: boolean;
  };
  readonly rerank?: {
    readonly protocol?: 'custom' | 'cohere-compatible';
    readonly endpoint: string;
    readonly model?: string;
    readonly credentialRef?: string;
    readonly timeoutMs?: number;
    readonly allowSelfSignedTls?: boolean;
  };
  readonly rrfK?: number;
}

export interface CompiledTurnCitationsDto {
  readonly version: 2;
  readonly sessionId: string;
  readonly turn: number;
  readonly compiledAt: string;
  readonly sources: readonly {
    readonly index: number;
    readonly handle: string;
    readonly space?: AssetSpace;
    readonly node_id?: string;
    readonly kb_id: string;
    readonly document_id: string;
    readonly document_name: string;
    readonly chunk_id: string;
    readonly location?: string;
    readonly excerpt?: string;
    readonly table_only_metadata?: boolean;
  }[];
  readonly unusedCandidates: readonly {
    readonly handle: string;
    readonly space?: AssetSpace;
    readonly node_id?: string;
    readonly kb_id: string;
    readonly document_id: string;
    readonly document_name: string;
    readonly chunk_id: string;
    readonly location?: string;
    readonly excerpt?: string;
    readonly table_only_metadata?: boolean;
  }[];
  readonly invalidHandles: readonly string[];
}

export interface OcrRuntimeOptionsDto {
  readonly useSealRecognition?: boolean;
  readonly useChartRecognition?: boolean;
  readonly useOcrForImageBlock?: boolean;
  readonly mergeTables?: boolean;
  readonly relevelTitles?: boolean;
}

export interface OcrHistoryEntryDto {
  readonly id: string;
  readonly sha256: string;
  readonly kind: 'pdf' | 'image';
  readonly fileName: string;
  readonly mediaType: string;
  readonly bytes: number;
  readonly source: 'chat' | 'assets' | 'standalone';
  readonly trigger: 'auto-scanned' | 'auto-image' | 'manual' | 'rerun';
  readonly space?: AssetSpace;
  readonly nodeId?: string;
  readonly assetHandle?: string;
  readonly status: 'queued' | 'running' | 'ready' | 'no_text' | 'failed';
  readonly visualClass?: 'text_dominant' | 'mixed' | 'visual' | 'none';
  readonly parserEngine?: 'native' | 'paddleocr-vl' | 'hybrid';
  readonly pageCount?: number;
  readonly extractedChars: number;
  readonly durationMs?: number;
  readonly errorMessage?: string;
  readonly warnings?: readonly string[];
  readonly options?: OcrRuntimeOptionsDto;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OcrActiveJobDto {
  readonly id: string;
  readonly sha256: string;
  readonly fileName: string;
  readonly source: 'chat' | 'assets' | 'standalone';
  readonly sessionId?: string;
  readonly priority: 0 | 1 | 2;
  readonly phase: 'queued' | 'running' | 'parsing';
  readonly queuePosition: number;
  readonly queueTotal: number;
  readonly message: string;
  readonly startedAt: number;
  readonly updatedAt: number;
}

export interface OcrStatusDto {
  readonly mode: 'proxy' | 'local' | 'unconfigured';
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly provider: string;
  readonly fingerprint: string;
  readonly options: OcrRuntimeOptionsDto;
  readonly queue: {
    readonly running: number;
    readonly queued: number;
    readonly byPriority: { readonly 0: number; readonly 1: number; readonly 2: number };
    readonly maxConcurrency: number;
    readonly totalCompleted: number;
    readonly totalFailed: number;
  };
}

export const ASSETS_API_PATH = '/api/workdsh-assets';
export const ASSETS_FILE_PATH = '/api/workdsh-assets-file';
export const ASSETS_EXPORT_PATH = '/api/workdsh-assets-export';

export function assetFileUrl(space: AssetSpace, nodeId: string, download = false): string {
  const qs = new URLSearchParams({ space, nodeId, ...(download ? { download: '1' } : {}) });
  return `${ASSETS_FILE_PATH}?${qs.toString()}`;
}

export function ocrFileUrl(historyId: string, download = false): string {
  const qs = new URLSearchParams({ ocrId: historyId, ...(download ? { download: '1' } : {}) });
  return `${ASSETS_FILE_PATH}?${qs.toString()}`;
}

async function invoke<T>(endpoint: string, payload: unknown, signal?: AbortSignal, timeoutMs = 60_000): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(ASSETS_API_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const json = (await res.json().catch(() => undefined)) as {
    ok?: boolean;
    value?: T;
    error?: { code?: string; message?: string };
  } | undefined;
  if (!res.ok || !json?.ok) {
    const err = new Error(json?.error?.message ?? `资料请求失败（HTTP ${res.status}）`) as Error & { code?: string };
    err.code = json?.error?.code;
    throw err;
  }
  return json.value as T;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function createAssetsClient(_ctx?: unknown, lifetime?: AbortSignal) {
  return {
    space: () => invoke<{ myRoot: string; teamRoot: string; cacheRoot: string; principalId: string; organizationId: string }>('space', {}, lifetime),
    list: (parentId?: string, space: AssetSpace = 'team') =>
      invoke<AssetTreeEntryDto[]>('list', { space, parentId }, lifetime),
    listAll: (space: AssetSpace = 'team') =>
      invoke<AssetTreeEntryDto[]>('list-all', { space }, lifetime),
    getNode: (space: AssetSpace, nodeId: string) =>
      invoke<{ entry: AssetTreeEntryDto; ancestors: AssetTreeEntryDto[] }>('get-node', { space, nodeId }, lifetime),
    tablePreview: (space: AssetSpace, nodeId: string) =>
      invoke<TablePreviewDto>('table-preview', { space, nodeId }, lifetime),
    createFolder: (name: string, parentId?: string, space: AssetSpace = 'my', knowledgeIndex?: Partial<KnowledgeIndexConfigDto>) =>
      invoke<AssetTreeEntryDto>('create-folder', { space, name, parentId, knowledgeIndex }, lifetime),
    updateFolderIndex: (space: AssetSpace, folderId: string, knowledgeIndex: Partial<KnowledgeIndexConfigDto>) =>
      invoke<AssetTreeEntryDto>('update-folder-index', { space, folderId, knowledgeIndex }, lifetime),
    importFile: async (file: File, parentId?: string, space: AssetSpace = 'my', metadata?: Record<string, string>, description?: string) => {
      const base64 = await fileToBase64(file);
      return invoke<AssetTreeEntryDto>('upload', {
        space,
        name: file.name,
        mediaType: file.type || undefined,
        base64,
        parentId,
        metadata,
        description,
      }, lifetime);
    },
    promoteAttachment: (handle: string, space: AssetSpace, parentId?: string, name?: string, description?: string) =>
      invoke<AssetTreeEntryDto>('promote-attachment', { handle, space, parentId, name, description }, lifetime),
    rename: (space: AssetSpace, nodeId: string, name: string) =>
      invoke<AssetTreeEntryDto>('rename', { space, nodeId, name }, lifetime),
    move: (space: AssetSpace, nodeId: string, parentId?: string) =>
      invoke<AssetTreeEntryDto>('move', { space, nodeId, parentId }, lifetime),
    remove: (space: AssetSpace, nodeId: string) =>
      invoke<{ removed: true }>('remove', { space, nodeId }, lifetime),
    setAssetStatus: (space: AssetSpace, assetId: string, status: 'active' | 'disabled') =>
      invoke<AssetTreeEntryDto>('set-asset-status', { space, assetId, status }, lifetime),
    search: (query: string, opts?: { space?: AssetSpace; folderId?: string; topK?: number; metadata?: Record<string, string> }) =>
      invoke<AssetSearchHitDto[]>('search', { query, ...opts }, lifetime),
    searchDetail: (query: string, opts?: { space?: AssetSpace; folderId?: string; topK?: number; metadata?: Record<string, string> }) =>
      invoke<AssetSearchResultDto>('search-detail', { query, ...opts }, lifetime),
    getRetrievalConfig: () => invoke<RetrievalConfigDto>('get-retrieval-config', {}, lifetime),
    setRetrievalConfig: (config: RetrievalConfigDto) => invoke<RetrievalConfigDto>('set-retrieval-config', config, lifetime),
    rebuildFolderIndex: (space: AssetSpace, folderId: string) =>
      invoke<{ rebuilt: true }>('rebuild-folder-index', { space, folderId }, lifetime),
    readText: (assetId: string, _revisionId?: string, space: AssetSpace = 'my') =>
      invoke<{ content: string; totalChars: number; hasMore: boolean; nextOffset: number }>('read-text', { space, assetId }, lifetime),
    readOriginal: async (assetId: string, _revisionId?: string, signal?: AbortSignal, space?: AssetSpace): Promise<Uint8Array> => {
      const res = await invoke<{ base64: string }>('read-original', { assetId, ...(space ? { space } : {}) }, signal ?? lifetime);
      return base64ToBytes(res.base64);
    },
    saveOriginalRevision: async (
      input: { assetId: string; expectedRevisionId: string; operationId?: string; bytes: Uint8Array },
      signal?: AbortSignal,
      space: AssetSpace = 'my',
    ) => invoke<AssetTreeEntryDto>('save-original-revision', {
      space,
      assetId: input.assetId,
      expectedRevisionId: input.expectedRevisionId,
      base64: bytesToBase64(input.bytes),
    }, signal ?? lifetime),
    createDraft: (space: AssetSpace, assetId: string, baseRevisionId?: string) =>
      invoke<{ id: string; revision: string; content: string }>('create-draft', { space, assetId, baseRevisionId }, lifetime),
    updateDraft: (space: AssetSpace, draftId: string, content: string, expectedRevision: string) =>
      invoke<{ id: string; revision: string; content: string }>('update-draft', { space, draftId, content, expectedRevision }, lifetime),
    publishDraft: (space: AssetSpace, draftId: string, expectedRevision: string) =>
      invoke<AssetTreeEntryDto>('publish-draft', { space, draftId, expectedRevision }, lifetime),
    taskSelection: (sessionId: string) =>
      invoke<AssetSelectionRefDto[]>('task-selection', { sessionId }, lifetime),
    taskSelectionDetail: (sessionId: string) =>
      invoke<{ explicit: boolean; items: AssetSelectionDetailDto[] }>('task-selection-detail', { sessionId }, lifetime),
    setTaskSelection: (sessionId: string, nodeIds: readonly string[], space?: AssetSpace) =>
      invoke<AssetSelectionDetailDto[]>('set-task-selection', { sessionId, nodeIds, space }, lifetime),
    setTaskSelectionRefs: (sessionId: string, refs: readonly AssetSelectionRefDto[]) =>
      invoke<AssetSelectionDetailDto[]>('set-task-selection', { sessionId, refs }, lifetime),
    defaultSelection: () =>
      invoke<AssetSelectionDetailDto[]>('default-selection', {}, lifetime),
    setDefaultSelection: (refs: readonly AssetSelectionRefDto[]) =>
      invoke<AssetSelectionDetailDto[]>('set-default-selection', { refs }, lifetime),
    applyDefaultsIfUnset: (sessionId: string) =>
      invoke<{ applied: boolean; items: AssetSelectionDetailDto[] }>('apply-defaults-if-unset', { sessionId }, lifetime),
    listTurnCitations: (sessionId: string) =>
      invoke<{ turns: readonly CompiledTurnCitationsDto[] }>('citations.listSession', { session_id: sessionId }, lifetime),
    downloadOriginal: (space: AssetSpace, nodeId: string) => {
      const a = document.createElement('a');
      a.href = assetFileUrl(space, nodeId, true);
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    ocrStatus: (sessionId?: string, refresh = false) =>
      invoke<{ status: OcrStatusDto | null; activeJobs: readonly OcrActiveJobDto[] }>('ocr-status', { sessionId, refresh }, lifetime),
    ocrActive: (sessionId?: string) =>
      invoke<{ activeJobs: readonly OcrActiveJobDto[] }>('ocr-active', { sessionId }, lifetime),
    ocrHistory: (filter?: { source?: 'chat' | 'assets' | 'standalone'; status?: string; query?: string; limit?: number }) =>
      invoke<{ items: readonly OcrHistoryEntryDto[] }>('ocr-history', filter ?? {}, lifetime),
    ocrHistoryDetail: (historyId: string) =>
      invoke<{ item: OcrHistoryEntryDto; markdown: string; hasOriginal: boolean; meta?: Record<string, unknown> }>('ocr-history-detail', { historyId }, lifetime),
    ocrStandalone: async (file: File, options?: OcrRuntimeOptionsDto) => {
      const base64 = await fileToBase64(file);
      return invoke<{ item: OcrHistoryEntryDto; markdown: string }>('ocr-standalone', {
        name: file.name,
        base64,
        options,
      }, lifetime, 300_000);
    },
    ocrRerun: (params: { historyId?: string; space?: AssetSpace; nodeId?: string; options?: OcrRuntimeOptionsDto }) =>
      invoke<{ item?: OcrHistoryEntryDto; entry?: AssetTreeEntryDto; markdown: string }>('ocr-rerun', params, lifetime, 300_000),
    ocrPromote: (historyId: string, space: AssetSpace, parentId?: string, name?: string) =>
      invoke<AssetTreeEntryDto>('ocr-promote', { historyId, space, parentId, name }, lifetime),
    ocrDeleteHistory: (historyId: string) =>
      invoke<{ removed: boolean }>('ocr-delete-history', { historyId }, lifetime),
    ocrExportDocx: async (params: { historyId?: string; space?: AssetSpace; nodeId?: string; markdown?: string; title?: string }) => {
      const res = await invoke<{ fileName: string; mediaType: string; base64: string }>('ocr-export-docx', params, lifetime);
      const bytes = base64ToBytes(res.base64);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: res.mediaType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
      return res;
    },
  };
}

export type AssetsClient = ReturnType<typeof createAssetsClient>;
