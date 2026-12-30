/**
 * Unified A-tier Asset Space Storage & Service (B5-001).
 *
 * Two orthogonal dimensions:
 *   1. Space ownership:
 *      - `my`   (`<DSH_HOME>/assets/`): member private files, media, drafts/revisions, deliverables
 *      - `team` (`<WORKDSH_ASSETS_SHARED_ROOT>` or `<DSH_HOME>/assets-team/`): org-shared with
 *               cross-process lockfile + atomic replace (B2-001) & first-class folders (B2-004).
 *   2. Knowledge Index (`knowledgeIndex`):
 *      - Orthogonal opt-in toggle on any folder/collection.
 *      - Documents indexed via derived Markdown chunks + Okapi BM25.
 *      - Tables indexed by metadata/sheet names/headers/description/sample ONLY; numeric calculation
 *        always routes through `table_inspect` / `table_exec`.
 *
 * Single format truth from `workdsh-asset-core/formats`.
 * Zero duplication with legacy `library` / `knowledge` stores.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  OCR_PRIORITY_INGEST,
  OCR_PRIORITY_MANUAL,
  cellAddress,
  copyDerivedCacheEntry,
  deriveAndCacheAsset,
  hasDerivedText,
  normalizeSha256,
  readDerivedMarkdownFull,
  readDerivedMarkdownSlice,
  readDerivedMeta,
  readTableGridMeta,
  type DerivedAssetMeta,
  type LosslessCell,
  type OcrParserEngine,
  type OcrRuntimeOptions,
  type OcrStatus,
  type OcrVisualClass,
} from 'workdsh-asset-core';
import {
  TABULAR_ASSETS_ENABLED,
  assetCategoryOf,
  extensionToKind,
  isOcrDerivableExtension,
  isOcrImageExtension,
  isSupportedAssetExtension,
  isTabularExtension,
  mediaTypeForFile,
  type AssetCategory,
  type AssetKind,
} from 'workdsh-asset-core/formats';
import { Bm25Index, chunkDocumentText } from './bm25.js';
import type { OcrGateway } from './ocr-client.js';
import { ocrStatusToHistoryStatus, type OcrHistoryStore } from './ocr-history.js';
import type { ResolvedAssetLocation } from './registry.js';
import {
  EmbeddingClient,
  RerankClient,
  dotProduct,
  embeddingModelFingerprint,
  l2Norm,
  l2Normalize,
  resolveEmbeddingConfig,
  resolveRerankConfig,
  rrfFuse,
  type CredentialResolver,
  type ResolvedEmbeddingConfig,
  type ResolvedRerankConfig,
  type RetrievalEngineSettings,
} from './retrieval.js';

export type AssetSpace = 'my' | 'team';

export interface AssetGrant {
  readonly principalId: string;
  readonly role: 'reader' | 'editor' | 'manager';
  readonly grantedAt: string;
}

export interface KnowledgeIndexConfig {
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

export interface AssetNodeRecord {
  readonly id: string;
  readonly space: AssetSpace;
  readonly kind: 'folder' | 'file';
  readonly name: string;
  readonly parentId?: string;
  readonly ownerPrincipalId: string;
  readonly organizationId: string;
  /** Reserved resource-level grant slot (B5-001). */
  readonly grants?: readonly AssetGrant[];
  /** Orthogonal RAG switch on folders/collections. */
  readonly knowledgeIndex?: KnowledgeIndexConfig;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly description?: string;
  readonly sha256?: string;
  readonly assetId?: string;
  readonly revisionId?: string;
  readonly revisionNumber?: number;
  readonly mediaType?: string;
  readonly assetKind?: AssetKind;
  readonly category?: AssetCategory;
  readonly byteLength?: number;
  readonly status: 'active' | 'disabled' | 'archived';
  readonly ingestStatus?: 'none' | 'pending' | 'ready' | 'failed';
  readonly ingestWarning?: string;
  readonly ocrStatus?: OcrStatus;
  readonly parserEngine?: OcrParserEngine;
  readonly visualClass?: OcrVisualClass;
  readonly pageCount?: number;
  readonly extractedChars?: number;
  readonly missingOriginal?: boolean;
  readonly vectorGeneration?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AssetChunkRecord {
  readonly id: string;
  readonly nodeId: string;
  readonly space: AssetSpace;
  readonly folderId?: string;
  readonly documentName: string;
  readonly ordinal: number;
  readonly location?: string;
  readonly content: string;
  readonly charOffset?: number;
  readonly charLength?: number;
  readonly totalChars?: number;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly tableOnlyMetadata: boolean;
}

export interface AssetVectorRecord {
  readonly chunkId: string;
  readonly nodeId: string;
  readonly dims: number;
  readonly modelFingerprint: string;
  readonly vector: readonly number[];
  readonly createdAt: string;
}

export interface AssetSearchHit {
  readonly space: AssetSpace;
  readonly nodeId: string;
  readonly handle: string;
  readonly folderId?: string;
  readonly chunkId: string;
  readonly documentName: string;
  readonly location?: string;
  readonly excerpt: string;
  readonly charOffset?: number;
  readonly charLength?: number;
  readonly totalChars?: number;
  readonly score: number;
  readonly tableOnlyMetadata: boolean;
  readonly sha256?: string;
  readonly retrievalMode?: 'bm25' | 'hybrid' | 'hybrid+rerank';
}

export interface AssetSearchResult {
  readonly hits: readonly AssetSearchHit[];
  readonly retrievalMode: 'bm25' | 'hybrid' | 'hybrid+rerank';
  readonly warnings: readonly string[];
}

export interface AssetSelectionRef {
  readonly space: AssetSpace;
  readonly nodeId: string;
}

export interface AssetSelectionDetail extends AssetSelectionRef {
  readonly kind: 'folder' | 'asset';
  readonly name: string;
  readonly folderPath: string;
  readonly category?: AssetCategory;
  readonly knowledgeIndexEnabled?: boolean;
  readonly fileCount?: number;
  readonly tableCount?: number;
}

export interface ResolvedSelectionScope {
  readonly refs: readonly AssetSelectionRef[];
  readonly allowedKeys: ReadonlySet<string>;
  readonly allowedFolderKeys: ReadonlySet<string>;
  readonly directFiles: readonly { readonly space: AssetSpace; readonly node: AssetNodeRecord; readonly folderPath: string }[];
  readonly folders: readonly {
    readonly space: AssetSpace;
    readonly node: AssetNodeRecord;
    readonly folderPath: string;
    readonly indexed: boolean;
    readonly descendantFiles: readonly { readonly node: AssetNodeRecord; readonly relativePath: string }[];
  }[];
}

export interface AssetActor {
  readonly principalId: string;
  readonly organizationId: string;
}

export interface AssetDraftRecord {
  readonly id: string;
  readonly space: AssetSpace;
  readonly nodeId: string;
  readonly assetId: string;
  readonly baseRevisionId: string;
  readonly revision: string;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const DEFAULT_KNOWLEDGE_INDEX_CONFIG: KnowledgeIndexConfig = Object.freeze({
  enabled: false,
  metadataRequired: [],
  metadataKeys: [],
  dedup: 'sha256',
  chunkSize: 512,
  chunkOverlap: 80,
  maxChunks: 5000,
  vectorEnabled: false,
  archived: false,
});

const STALE_LOCK_MS = 10_000;
const HEARTBEAT_MS = 2_000;
const LOCK_TIMEOUT_MS = 15_000;
const MAX_UPLOAD_BYTES = 128 * 1024 * 1024;
const TRANSIENT_RENAME = new Set(['EPERM', 'EACCES', 'EBUSY']);

function pauseSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameRetrySync(from: string, to: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!TRANSIENT_RENAME.has(code) || attempt >= 10) throw error;
      pauseSync(attempt * 5);
    }
  }
}

function writeAtomicSync(filePath: string, content: string | Uint8Array): void {
  mkdirSync(join(filePath, '..'), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, content);
  renameRetrySync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** Cross-process lockfile (B2-001) with stale recovery and heartbeat refresh. */
async function withFileLock<T>(lockPath: string, fn: () => Promise<T> | T): Promise<T> {
  mkdirSync(join(lockPath, '..'), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  const nonce = `${process.pid}-${randomUUID()}`;
  while (true) {
    try {
      writeFileSync(lockPath, nonce, { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`ASSET_LOCK_TIMEOUT: could not acquire lock ${lockPath}`);
      }
      await new Promise((r) => setTimeout(r, 8 + Math.floor(Math.random() * 12)));
    }
  }
  const timer = setInterval(() => {
    try {
      const now = new Date();
      utimesSync(lockPath, now, now);
    } catch {
      // ignore
    }
  }, HEARTBEAT_MS);
  timer.unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..' || /[\\/]/.test(cleaned)) {
    throw new Error('ASSET_INVALID_NAME: 文件或文件夹名称不合法。');
  }
  if (cleaned.length > 256) {
    throw new Error('ASSET_INVALID_NAME: 名称长度超过 256 字符。');
  }
  return cleaned;
}

export function resolveMyAssetsRoot(configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return resolve(explicit);
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return resolve(join(dshHome, 'assets'));
}

export function resolveTeamAssetsRoot(configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return resolve(explicit);
  const envRoot = process.env.WORKDSH_ASSETS_SHARED_ROOT?.trim();
  if (envRoot) return resolve(envRoot);
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return resolve(join(dshHome, 'assets-team'));
}

function normalizeKnowledgeConfig(input?: Partial<KnowledgeIndexConfig>): KnowledgeIndexConfig {
  const base = DEFAULT_KNOWLEDGE_INDEX_CONFIG;
  return {
    enabled: input?.enabled === true,
    metadataRequired: Array.isArray(input?.metadataRequired)
      ? [...new Set(input.metadataRequired.map((s) => String(s).trim()).filter(Boolean))]
      : [],
    metadataKeys: Array.isArray(input?.metadataKeys)
      ? [...new Set(input.metadataKeys.map((s) => String(s).trim()).filter(Boolean))]
      : [],
    dedup: input?.dedup === 'name+size' || input?.dedup === 'none' ? input.dedup : base.dedup,
    chunkSize: Math.max(64, Math.min(7500, Math.floor(input?.chunkSize ?? base.chunkSize))),
    chunkOverlap: Math.max(0, Math.floor(input?.chunkOverlap ?? base.chunkOverlap)),
    maxChunks: Math.max(1, Math.min(20_000, Math.floor(input?.maxChunks ?? base.maxChunks))),
    vectorEnabled: input?.vectorEnabled === true,
    archived: input?.archived === true,
  };
}

export interface UnifiedAssetServiceOptions {
  readonly myRoot: string;
  readonly teamRoot: string;
  readonly cacheRoot: string;
  /** Optional separate shared derived cache root for `team` assets (B7-003). */
  readonly teamCacheRoot?: string;
  readonly retrieval?: RetrievalEngineSettings;
  readonly resolveCredential?: CredentialResolver;
  /** Optional offline OCR gateway (front-door proxy on Web, in-process queue on Desktop). */
  readonly ocrGateway?: OcrGateway;
  /** Optional member-private OCR history store. */
  readonly ocrHistory?: OcrHistoryStore;
  /** Override compile-time tabular gate (strictly for automated tests). */
  readonly enableTabular?: boolean;
}

/**
 * Unified storage engine implementing B5-001 A-tier semantics across `my` and `team`,
 * plus B7-001/B7-002 async P2 background OCR and private/team derived cache separation.
 */
export class UnifiedAssetService {
  readonly myRoot: string;
  readonly teamRoot: string;
  readonly cacheRoot: string;
  readonly teamCacheRoot: string;
  readonly enableTabular: boolean;
  private readonly defaultRetrieval?: RetrievalEngineSettings;
  private readonly embeddingClient: EmbeddingClient;
  private readonly rerankClient: RerankClient;
  private readonly ocrGateway?: OcrGateway;
  private readonly ocrHistory?: OcrHistoryStore;
  private readonly backgroundOcrJobs = new Set<Promise<void>>();

  constructor(options: UnifiedAssetServiceOptions) {
    this.myRoot = resolve(options.myRoot);
    this.teamRoot = resolve(options.teamRoot);
    this.cacheRoot = resolve(options.cacheRoot);
    this.teamCacheRoot = resolve(options.teamCacheRoot ?? options.cacheRoot);
    this.enableTabular = options.enableTabular ?? TABULAR_ASSETS_ENABLED;
    this.defaultRetrieval = options.retrieval;
    this.embeddingClient = new EmbeddingClient(options.resolveCredential);
    this.rerankClient = new RerankClient(options.resolveCredential);
    this.ocrGateway = options.ocrGateway;
    this.ocrHistory = options.ocrHistory;
  }

  spaceRoot(space: AssetSpace): string {
    return space === 'team' ? this.teamRoot : this.myRoot;
  }

  cacheRootFor(space: AssetSpace): string {
    return space === 'team' ? this.teamCacheRoot : this.cacheRoot;
  }

  /** Wait until all currently scheduled background P2 OCR jobs finish (useful for tests). */
  async waitForBackgroundOcr(): Promise<void> {
    while (this.backgroundOcrJobs.size > 0) {
      await Promise.allSettled([...this.backgroundOcrJobs]);
    }
  }

  private nodesFile(space: AssetSpace): string {
    return join(this.spaceRoot(space), 'index', 'nodes.json');
  }

  private draftsFile(space: AssetSpace): string {
    return join(this.spaceRoot(space), 'index', 'drafts.json');
  }

  private selectionsFile(space: AssetSpace): string {
    return join(this.spaceRoot(space), 'index', 'selections.json');
  }

  private defaultSelectionsFile(): string {
    return join(this.myRoot, 'index', 'default-selections.json');
  }

  private retrievalConfigFile(): string {
    return join(this.teamRoot, 'index', 'retrieval-config.json');
  }

  private lockFile(space: AssetSpace, name = 'structure'): string {
    return join(this.spaceRoot(space), 'locks', `${name}.lock`);
  }

  private objectPath(space: AssetSpace, sha256: string): string {
    return join(this.spaceRoot(space), 'objects', sha256.slice(0, 2), sha256);
  }

  private chunksFile(space: AssetSpace, nodeId: string): string {
    return join(this.spaceRoot(space), 'chunks', `${nodeId}.json`);
  }

  private vectorsFile(space: AssetSpace, nodeId: string): string {
    return join(this.spaceRoot(space), 'vectors', `${nodeId}.json`);
  }

  getRetrievalConfig(): RetrievalEngineSettings {
    const persisted = readJsonSafe<RetrievalEngineSettings | undefined>(this.retrievalConfigFile(), undefined);
    return persisted ?? this.defaultRetrieval ?? {};
  }

  async setRetrievalConfig(settings: RetrievalEngineSettings): Promise<RetrievalEngineSettings> {
    const normalized: RetrievalEngineSettings = {
      ...(settings.embedding ? { embedding: resolveEmbeddingConfig(settings.embedding) } : {}),
      ...(settings.rerank ? { rerank: resolveRerankConfig(settings.rerank) } : {}),
      ...(typeof settings.rrfK === 'number' && Number.isInteger(settings.rrfK) && settings.rrfK > 0
        ? { rrfK: settings.rrfK }
        : {}),
    };
    await withFileLock(this.lockFile('team', 'retrieval-config'), () => {
      writeAtomicSync(this.retrievalConfigFile(), JSON.stringify(normalized, null, 2));
    });
    return normalized;
  }

  private resolvedRetrievalConfigs(): {
    embedding?: ResolvedEmbeddingConfig;
    rerank?: ResolvedRerankConfig;
    rrfK: number;
  } {
    const cfg = this.getRetrievalConfig();
    let embedding: ResolvedEmbeddingConfig | undefined;
    let rerank: ResolvedRerankConfig | undefined;
    if (cfg.embedding?.endpoint) {
      try { embedding = resolveEmbeddingConfig(cfg.embedding); } catch { /* ignore invalid persisted config */ }
    }
    if (cfg.rerank?.endpoint) {
      try { rerank = resolveRerankConfig(cfg.rerank); } catch { /* ignore invalid persisted config */ }
    }
    return { embedding, rerank, rrfK: cfg.rrfK ?? 60 };
  }

  private readAllNodes(space: AssetSpace): Map<string, AssetNodeRecord> {
    const obj = readJsonSafe<Record<string, AssetNodeRecord>>(this.nodesFile(space), {});
    const map = new Map<string, AssetNodeRecord>();
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object' && v.id) map.set(k, v);
    }
    return map;
  }

  private writeAllNodes(space: AssetSpace, map: Map<string, AssetNodeRecord>): void {
    writeAtomicSync(this.nodesFile(space), JSON.stringify(Object.fromEntries(map.entries()), null, 2));
  }

  private storeObjectBytes(space: AssetSpace, bytes: Uint8Array): string {
    const sha = createHash('sha256').update(bytes).digest('hex');
    const dest = this.objectPath(space, sha);
    if (!existsSync(dest)) {
      writeAtomicSync(dest, bytes);
    }
    return sha;
  }

  /** Effective inherited `knowledgeIndex` config for a folder or file (nearest ancestor). */
  private resolveEffectiveIndexConfig(
    nodes: Map<string, AssetNodeRecord>,
    folderOrFileId: string | undefined,
  ): { folderId: string; config: KnowledgeIndexConfig } | undefined {
    let cursor = folderOrFileId;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const node = nodes.get(cursor);
      if (!node) break;
      if (node.kind === 'folder' && node.knowledgeIndex?.enabled && !node.knowledgeIndex.archived) {
        return { folderId: node.id, config: node.knowledgeIndex };
      }
      cursor = node.parentId;
    }
    return undefined;
  }

  private buildFolderPath(nodes: Map<string, AssetNodeRecord>, parentId?: string): string {
    const parts: string[] = [];
    let cursor = parentId;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const node = nodes.get(cursor);
      if (!node) break;
      parts.unshift(node.name);
      cursor = node.parentId;
    }
    return parts.join('/');
  }

  /** Compute compatible tree entry format for both new UI and migrated downstream callers. */
  toTreeEntry(node: AssetNodeRecord, nodes: Map<string, AssetNodeRecord>) {
    const folderPath = this.buildFolderPath(nodes, node.parentId);
    const base = {
      id: node.id,
      space: node.space,
      spaceId: node.space,
      kind: node.kind === 'folder' ? 'folder' as const : 'asset' as const,
      nodeKind: node.kind,
      name: node.name,
      parentId: node.parentId,
      folderPath,
      status: node.status,
      grants: node.grants ?? [],
      knowledgeIndex: node.knowledgeIndex,
      metadata: node.metadata,
      description: node.description,
      ingestStatus: node.ingestStatus,
      ingestWarning: node.ingestWarning,
      ocrStatus: node.ocrStatus,
      parserEngine: node.parserEngine,
      visualClass: node.visualClass,
      pageCount: node.pageCount,
      extractedChars: node.extractedChars,
      missingOriginal: node.missingOriginal === true,
      vectorGeneration: node.vectorGeneration,
      sha256: node.sha256,
      category: node.category,
      mediaType: node.mediaType,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
    if (node.kind === 'folder') return base;
    return {
      ...base,
      assetId: node.assetId ?? node.id,
      asset: {
        id: node.assetId ?? node.id,
        name: node.name,
        kind: node.assetKind ?? 'text',
        category: node.category ?? 'document',
        mediaType: node.mediaType ?? mediaTypeForFile(node.name),
        byteLength: node.byteLength ?? 0,
        status: node.status === 'disabled' ? 'disabled' : 'active',
        sha256: node.sha256,
      },
      revision: {
        id: node.revisionId ?? 'r1',
        assetId: node.assetId ?? node.id,
        number: node.revisionNumber ?? 1,
        createdAt: node.updatedAt,
      },
    };
  }

  list(space: AssetSpace, parentId?: string) {
    const nodes = this.readAllNodes(space);
    const rows = [...nodes.values()]
      .filter((n) => (n.parentId ?? undefined) === (parentId || undefined) && n.status !== 'archived')
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN');
      });
    return rows.map((row) => this.toTreeEntry(row, nodes));
  }

  listAllEntries(space: AssetSpace) {
    const nodes = this.readAllNodes(space);
    const rows = [...nodes.values()]
      .filter((n) => n.status !== 'archived')
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN');
      });
    return rows.map((row) => this.toTreeEntry(row, nodes));
  }

  listFolderChildren(space: AssetSpace, folderId: string, recursive = false) {
    const nodes = this.readAllNodes(space);
    const folder = nodes.get(folderId);
    if (!folder || folder.kind !== 'folder' || folder.status === 'archived') {
      throw new Error('ASSET_NOT_FOUND: 文件夹不存在。');
    }
    const items = [...nodes.values()]
      .filter((n) => {
        if (n.id === folderId || n.status === 'archived') return false;
        if (!recursive) return n.parentId === folderId;
        return this.isDescendantOrSelf(nodes, n.parentId, folderId);
      })
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN');
      });
    return {
      folder: this.toTreeEntry(folder, nodes),
      items: items.map((row) => this.toTreeEntry(row, nodes)),
    };
  }

  getNode(space: AssetSpace, nodeId: string): AssetNodeRecord | undefined {
    return this.readAllNodes(space).get(nodeId);
  }

  getTreeEntry(space: AssetSpace, nodeId: string) {
    const nodes = this.readAllNodes(space);
    const node = nodes.get(nodeId);
    if (!node || node.status === 'archived') {
      throw new Error('ASSET_NOT_FOUND: 资料或文件夹不存在。');
    }
    const ancestors: ReturnType<UnifiedAssetService['toTreeEntry']>[] = [];
    let cursor = node.parentId;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const parent = nodes.get(cursor);
      if (!parent || parent.status === 'archived') break;
      ancestors.unshift(this.toTreeEntry(parent, nodes));
      cursor = parent.parentId;
    }
    return {
      entry: this.toTreeEntry(node, nodes),
      ancestors,
    };
  }

  async readTablePreview(space: AssetSpace, nodeIdOrAssetId: string) {
    if (!this.enableTabular) {
      throw new Error('ASSET_NOT_FOUND: 资料预览不可用。');
    }
    const node = this.getNode(space, nodeIdOrAssetId) ?? this.findNodeByAssetId(space, nodeIdOrAssetId);
    if (!node || node.kind !== 'file' || !node.sha256) {
      throw new Error('ASSET_NOT_FOUND: 表格资料不存在。');
    }
    const expectedKind = node.assetKind ?? extensionToKind(node.name, { enableTabular: true });
    const cacheRoot = this.cacheRootFor(space);
    let grid = await readTableGridMeta(cacheRoot, node.sha256, expectedKind);
    if (!grid) {
      const origPath = this.objectPath(space, node.sha256);
      if (existsSync(origPath)) {
        const meta = await deriveAndCacheAsset({
          cacheRoot,
          sha256: node.sha256,
          name: node.name,
          bytes: new Uint8Array(await readFile(origPath)),
          enableTabular: true,
        });
        grid = meta.gridMeta;
      }
    }
    if (!grid) {
      throw new Error('ASSET_NOT_FOUND: 暂未生成表格结构预览。');
    }
    const formatCell = (cell: LosslessCell | undefined): string => {
      if (cell === null || cell === undefined) return '';
      if (typeof cell === 'object') {
        if ('formula' in cell) {
          if (cell.cached !== undefined && cell.cached !== null) return String(cell.cached);
          return `=${cell.formula}`;
        }
        if ('error' in cell) return cell.error;
        return '';
      }
      return String(cell);
    };
    const maxPreviewCols = 12;
    const maxPreviewRows = 10;
    return {
      sqliteReady: grid.sqliteReady,
      warnings: grid.warnings,
      sheets: grid.sheets.map((sheet) => {
        const displayCols = Math.min(sheet.colCount, maxPreviewCols);
        const colLetters: string[] = [];
        for (let c = 1; c <= displayCols; c += 1) {
          colLetters.push(cellAddress(1, c).replace(/\d+$/, ''));
        }
        const sampleRows = sheet.sampleRows.slice(0, maxPreviewRows).map((sr) => ({
          row: sr.row,
          values: colLetters.map((_, idx) => formatCell(sr.cells[cellAddress(sr.row, idx + 1)])),
        }));
        return {
          name: sheet.name,
          rowCount: sheet.rowCount,
          colCount: sheet.colCount,
          mergedRangeCount: sheet.mergedRanges.length,
          formulaCount: sheet.formulaCount,
          missingFormulaCacheCount: sheet.missingFormulaCacheCount,
          colLetters,
          sampleRows,
          truncatedCols: sheet.colCount > maxPreviewCols,
          truncatedRows: sheet.rowCount > sampleRows.length,
        };
      }),
    };
  }

  findNodeByAssetId(space: AssetSpace, assetId: string): AssetNodeRecord | undefined {
    for (const node of this.readAllNodes(space).values()) {
      if (node.kind === 'file' && (node.assetId === assetId || node.id === assetId)) return node;
    }
    return undefined;
  }

  async createFolder(
    actor: AssetActor,
    space: AssetSpace,
    rawName: string,
    parentId?: string,
    knowledgeIndex?: Partial<KnowledgeIndexConfig>,
  ) {
    const name = sanitizeName(rawName);
    return withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      if (parentId && (!nodes.has(parentId) || nodes.get(parentId)?.kind !== 'folder')) {
        throw new Error('ASSET_NOT_FOUND: 父文件夹不存在。');
      }
      const dup = [...nodes.values()].some(
        (n) => (n.parentId ?? undefined) === (parentId || undefined) && n.name === name && n.status !== 'archived',
      );
      if (dup) throw new Error('ASSET_NAME_CONFLICT: 同级目录已存在同名项目。');
      const now = new Date().toISOString();
      const id = `fld-${randomUUID().slice(0, 12)}`;
      const record: AssetNodeRecord = {
        id,
        space,
        kind: 'folder',
        name,
        ...(parentId ? { parentId } : {}),
        ownerPrincipalId: actor.principalId,
        organizationId: actor.organizationId,
        grants: [],
        ...(knowledgeIndex ? { knowledgeIndex: normalizeKnowledgeConfig(knowledgeIndex) } : {}),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      nodes.set(id, record);
      this.writeAllNodes(space, nodes);
      return this.toTreeEntry(record, nodes);
    });
  }

  async updateFolderIndex(
    space: AssetSpace,
    folderId: string,
    patch: Partial<KnowledgeIndexConfig>,
  ) {
    const result = await withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      const folder = nodes.get(folderId);
      if (!folder || folder.kind !== 'folder') throw new Error('ASSET_NOT_FOUND: 文件夹不存在。');
      const merged = normalizeKnowledgeConfig({ ...(folder.knowledgeIndex ?? DEFAULT_KNOWLEDGE_INDEX_CONFIG), ...patch });
      const updated: AssetNodeRecord = {
        ...folder,
        knowledgeIndex: merged,
        status: merged.archived ? 'archived' : 'active',
        updatedAt: new Date().toISOString(),
      };
      nodes.set(folderId, updated);
      this.writeAllNodes(space, nodes);
      return { updated, nodes };
    });
    // Sync subtree index state immediately on toggle / archive.
    if (result.updated.knowledgeIndex?.enabled && !result.updated.knowledgeIndex.archived) {
      await this.reindexFolderSubtree(space, folderId);
    } else {
      await this.clearUnindexedSubtree(space, folderId);
    }
    return this.toTreeEntry(result.updated, result.nodes);
  }

  private isDescendantOrSelf(nodes: Map<string, AssetNodeRecord>, candidateId: string | undefined, ancestorId: string): boolean {
    let cursor = candidateId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      if (cursor === ancestorId) return true;
      seen.add(cursor);
      cursor = nodes.get(cursor)?.parentId;
    }
    return false;
  }

  private async clearFileIndex(space: AssetSpace, nodeId: string): Promise<void> {
    const cf = this.chunksFile(space, nodeId);
    if (existsSync(cf)) {
      try { unlinkSync(cf); } catch { /* ignore */ }
    }
    const vf = this.vectorsFile(space, nodeId);
    if (existsSync(vf)) {
      try { unlinkSync(vf); } catch { /* ignore */ }
    }
    await this.patchNode(space, nodeId, {
      ingestStatus: 'none',
      ingestWarning: undefined,
      vectorGeneration: undefined,
    });
  }

  private async clearUnindexedSubtree(space: AssetSpace, folderId: string): Promise<void> {
    const nodes = this.readAllNodes(space);
    for (const node of nodes.values()) {
      if (node.kind !== 'file') continue;
      if (!this.isDescendantOrSelf(nodes, node.parentId, folderId)) continue;
      if (!this.resolveEffectiveIndexConfig(nodes, node.parentId)) {
        await this.clearFileIndex(space, node.id);
      }
    }
  }

  async reindexFolderSubtree(space: AssetSpace, folderId: string): Promise<void> {
    const nodes = this.readAllNodes(space);
    for (const node of nodes.values()) {
      if (node.kind !== 'file' || !node.sha256 || node.status !== 'active') continue;
      if (!this.isDescendantOrSelf(nodes, node.parentId, folderId)) continue;
      await this.indexFileNode(space, node.id);
    }
  }

  private async indexFileNode(space: AssetSpace, nodeId: string): Promise<void> {
    const nodes = this.readAllNodes(space);
    const node = nodes.get(nodeId);
    if (!node || node.kind !== 'file' || !node.sha256) return;
    const idxScope = this.resolveEffectiveIndexConfig(nodes, node.parentId);
    if (!idxScope) return;

    const category = node.category ?? assetCategoryOf(node.name, { enableTabular: true }) ?? 'document';
    const isOcrImage = category === 'media' && isOcrImageExtension(node.name);
    if (category === 'media' && !isOcrImage) {
      // Non-OCR media originals (audio/video/svg/gif) are stored/previewed/downloaded only.
      return;
    }
    if (category === 'table' && !this.enableTabular) {
      return;
    }

    try {
      const cacheRoot = this.cacheRootFor(space);
      const objPath = this.objectPath(space, node.sha256);
      const expectedKind = node.assetKind ?? extensionToKind(node.name, { enableTabular: this.enableTabular });
      let meta = await readDerivedMeta(cacheRoot, node.sha256, expectedKind);
      if (!meta && existsSync(objPath)) {
        const bytes = new Uint8Array(await readFile(objPath));
        meta = await deriveAndCacheAsset({
          cacheRoot,
          sha256: node.sha256,
          name: node.name,
          bytes,
          enableTabular: this.enableTabular,
        });
      }
      if (!meta || meta.status !== 'ready') {
        await this.patchNode(space, nodeId, {
          ingestStatus: 'failed',
          ingestWarning: meta?.errorMessage ?? '无法提取文本内容，原件已保留。',
        });
        return;
      }

      if (isOcrImage && !hasDerivedText(meta)) {
        // Pure visual image with no text (or OCR pending/unconfigured): never pollute search chunks.
        await this.patchNode(space, nodeId, {
          ingestStatus: meta.ocrStatus === 'pending' ? 'pending' : 'ready',
          ocrStatus: meta.ocrStatus,
          parserEngine: meta.parserEngine,
          visualClass: meta.visualClass,
          extractedChars: meta.charCount ?? 0,
          ingestWarning: meta.warnings.length ? meta.warnings.join('；') : undefined,
        });
        return;
      }

      const metaText = node.metadata
        ? Object.entries(node.metadata).map(([k, v]) => `${k}: ${v}`).join('，')
        : '';
      const chunks: AssetChunkRecord[] = [];
      let vectorGeneration: string | undefined;
      const extraWarnings: string[] = [...meta.warnings];

      if (category === 'table' && meta.gridMeta) {
        // B5-001 / B5-002: tables NEVER build vectors — metadata/sheet/headers/description BM25 ONLY.
        const staleVec = this.vectorsFile(space, nodeId);
        if (existsSync(staleVec)) {
          try { unlinkSync(staleVec); } catch { /* ignore */ }
        }
        const lines = [
          `表格文件：${node.name}`,
          ...(node.description ? [`描述：${node.description}`] : []),
          ...(metaText ? [`元数据：${metaText}`] : []),
          ...meta.gridMeta.sheets.map((s) => {
            const firstRow = s.sampleRows?.[0];
            const header = firstRow
              ? Object.values(firstRow.cells)
                  .map((c) => {
                    if (c === null || c === undefined) return '';
                    if (typeof c === 'object') {
                      if ('formula' in c) return String(c.cached ?? c.formula);
                      if ('error' in c) return c.error;
                      return '';
                    }
                    return String(c);
                  })
                  .filter(Boolean)
                  .join(' | ')
              : '';
            return `工作表「${s.name}」：${s.rowCount}行×${s.colCount}列${s.mergedRanges.length ? `，合并区 ${s.mergedRanges.length} 处` : ''}${header ? `，表头/首行样本：${header}` : ''}`;
          }),
          '注：本条目仅索引表元信息与样本，精确计算/统计/同比环比请调用 table_inspect 与 table_exec。',
        ];
        chunks.push({
          id: `${nodeId}:0`,
          nodeId,
          space,
          folderId: node.parentId,
          documentName: node.name,
          ordinal: 0,
          location: '表格元信息',
          content: lines.join('\n'),
          metadata: node.metadata,
          tableOnlyMetadata: true,
        });
      } else if (category === 'document' || (isOcrImage && hasDerivedText(meta))) {
        // P0-5: read full derived Markdown (never truncated at 64k!) — includes OCR'd images (B7-002)
        const fullText = await readDerivedMarkdownFull(cacheRoot, node.sha256, 4_000_000, expectedKind);
        const textChunks = chunkDocumentText(fullText, {
          chunkSize: idxScope.config.chunkSize,
          chunkOverlap: idxScope.config.chunkOverlap,
          maxChunks: idxScope.config.maxChunks,
        });
        for (const c of textChunks) {
          chunks.push({
            id: `${nodeId}:${c.ordinal}`,
            nodeId,
            space,
            folderId: node.parentId,
            documentName: node.name,
            ordinal: c.ordinal,
            ...(c.location ? { location: c.location } : {}),
            content: c.content,
            charOffset: c.charOffset,
            charLength: c.charLength,
            totalChars: fullText.length,
            metadata: node.metadata,
            tableOnlyMetadata: false,
          });
        }

        // Document-only optional Embedding indexing (B5-001)
        const { embedding } = this.resolvedRetrievalConfigs();
        if (idxScope.config.vectorEnabled && embedding && chunks.length > 0) {
          try {
            const inputs = chunks.map((c) => `${c.documentName}${c.location ? ` · ${c.location}` : ''}\n${c.content}`);
            const rawVectors = await this.embeddingClient.embed(embedding, inputs);
            const fingerprint = embeddingModelFingerprint(embedding);
            const now = new Date().toISOString();
            const vecRecords: AssetVectorRecord[] = chunks.map((c, idx) => {
              const norm = l2Normalize(rawVectors[idx]!);
              return {
                chunkId: c.id,
                nodeId,
                dims: norm.length,
                modelFingerprint: fingerprint,
                vector: norm,
                createdAt: now,
              };
            });
            writeAtomicSync(this.vectorsFile(space, nodeId), JSON.stringify(vecRecords));
            vectorGeneration = fingerprint;
          } catch (vecErr) {
            extraWarnings.push(`向量索引生成失败（已保留 BM25 索引）：${vecErr instanceof Error ? vecErr.message : String(vecErr)}`);
          }
        } else if (!idxScope.config.vectorEnabled) {
          const staleVec = this.vectorsFile(space, nodeId);
          if (existsSync(staleVec)) {
            try { unlinkSync(staleVec); } catch { /* ignore */ }
          }
        }
      }

      writeAtomicSync(this.chunksFile(space, nodeId), JSON.stringify(chunks, null, 2));
      await this.patchNode(space, nodeId, {
        ingestStatus: 'ready',
        ingestWarning: extraWarnings.length ? extraWarnings.join('；') : undefined,
        ...(meta.ocrStatus ? { ocrStatus: meta.ocrStatus } : {}),
        ...(meta.parserEngine ? { parserEngine: meta.parserEngine } : {}),
        ...(meta.visualClass ? { visualClass: meta.visualClass } : {}),
        ...(typeof meta.pageCount === 'number' ? { pageCount: meta.pageCount } : {}),
        ...(typeof meta.charCount === 'number' ? { extractedChars: meta.charCount } : {}),
        vectorGeneration,
      });
    } catch (error) {
      await this.patchNode(space, nodeId, {
        ingestStatus: 'failed',
        ingestWarning: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async patchNode(space: AssetSpace, nodeId: string, patch: Partial<AssetNodeRecord>): Promise<void> {
    await withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      const current = nodes.get(nodeId);
      if (!current) return;
      nodes.set(nodeId, { ...current, ...patch, updatedAt: new Date().toISOString() });
      this.writeAllNodes(space, nodes);
    });
  }

  async uploadFile(
    actor: AssetActor,
    space: AssetSpace,
    input: {
      readonly name: string;
      readonly bytes: Uint8Array;
      readonly parentId?: string;
      readonly mediaType?: string;
      readonly metadata?: Readonly<Record<string, string>>;
      readonly description?: string;
      readonly sha256?: string;
      readonly skipDeriveIfCached?: boolean;
    },
  ) {
    const name = sanitizeName(input.name);
    const gate = { enableTabular: this.enableTabular };
    if (!isSupportedAssetExtension(name, gate)) {
      throw new Error(`ASSET_UNSUPPORTED_FORMAT: 不支持的文件格式（${name}）。`);
    }
    const byteLength = input.bytes.byteLength;
    if (byteLength === 0 || byteLength > MAX_UPLOAD_BYTES) {
      throw new Error(`ASSET_FILE_SIZE: 文件为空或超过 ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MiB 上限。`);
    }

    const category = assetCategoryOf(name, gate) ?? 'document';
    const assetKind = extensionToKind(name, gate) ?? 'text';
    const mediaType = input.mediaType || mediaTypeForFile(name);
    const sha256 = input.sha256 ? normalizeSha256(input.sha256) : createHash('sha256').update(input.bytes).digest('hex');

    // Store verbatim original content-addressed (zero duplicate bytes within space).
    const dest = this.objectPath(space, sha256);
    if (!existsSync(dest)) writeAtomicSync(dest, input.bytes);

    const cacheRoot = this.cacheRootFor(space);
    // Derive once into space-appropriate sha256+kind cache.
    // For OCR-derivable files (images & scanned PDFs) when OCR is enabled, run fast non-blocking
    // triage (`deferOcr: true`) so upload returns immediately and schedules P2 background OCR (B7-002 2A).
    const ocrConfigured = this.ocrGateway ? await this.ocrGateway.isConfigured() : false;
    const canDeferOcr = ocrConfigured && isOcrDerivableExtension(name);
    let derived: DerivedAssetMeta | undefined = input.skipDeriveIfCached
      ? await readDerivedMeta(cacheRoot, sha256, assetKind)
      : undefined;
    if (!derived) {
      derived = await deriveAndCacheAsset({
        cacheRoot,
        sha256,
        name,
        bytes: input.bytes,
        enableTabular: this.enableTabular,
        deferOcr: canDeferOcr,
      });
    }
    const needsBackgroundOcr = ocrConfigured && derived?.ocrStatus === 'pending';

    const { record, nodes, shouldIndex } = await withFileLock(this.lockFile(space), () => {
      const map = this.readAllNodes(space);
      if (input.parentId && (!map.has(input.parentId) || map.get(input.parentId)?.kind !== 'folder')) {
        throw new Error('ASSET_NOT_FOUND: 目标文件夹不存在。');
      }
      const idxScope = this.resolveEffectiveIndexConfig(map, input.parentId);
      if (idxScope) {
        // UX-1: `metadataRequired` is preserved on folder configs for M6 migration compatibility,
        // but uploads never hard-block users for omitted manual metadata.
        // Dedup policy
        if (idxScope.config.dedup === 'sha256') {
          const dup = [...map.values()].find(
            (n) => n.kind === 'file' && n.status !== 'archived' && this.isDescendantOrSelf(map, n.parentId, idxScope.folderId) && n.sha256 === sha256,
          );
          if (dup) throw new Error(`ASSET_DUPLICATE: 目录知识索引已存在相同内容文件「${dup.name}」。`);
        } else if (idxScope.config.dedup === 'name+size') {
          const dup = [...map.values()].find(
            (n) => n.kind === 'file' && n.status !== 'archived' && this.isDescendantOrSelf(map, n.parentId, idxScope.folderId) && n.name === name && n.byteLength === byteLength,
          );
          if (dup) throw new Error(`ASSET_DUPLICATE: 目录知识索引已存在同名同大小文件「${dup.name}」。`);
        }
      }
      const siblingDup = [...map.values()].find(
        (n) => (n.parentId ?? undefined) === (input.parentId || undefined) && n.name === name && n.status !== 'archived',
      );
      if (siblingDup) {
        throw new Error(`ASSET_NAME_CONFLICT: 同级目录已存在同名文件「${name}」。`);
      }

      const now = new Date().toISOString();
      const id = `ast-${randomUUID().slice(0, 12)}`;
      const rec: AssetNodeRecord = {
        id,
        space,
        kind: 'file',
        name,
        ...(input.parentId ? { parentId: input.parentId } : {}),
        ownerPrincipalId: actor.principalId,
        organizationId: actor.organizationId,
        grants: [],
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...(input.description ? { description: input.description } : {}),
        sha256,
        assetId: id,
        revisionId: `rev-${randomUUID().slice(0, 8)}`,
        revisionNumber: 1,
        mediaType,
        assetKind,
        category,
        byteLength,
        status: 'active',
        ingestStatus: needsBackgroundOcr || idxScope ? 'pending' : derived?.status === 'ready' ? 'ready' : 'failed',
        ...(derived?.ocrStatus ? { ocrStatus: derived.ocrStatus } : {}),
        ...(derived?.parserEngine ? { parserEngine: derived.parserEngine } : {}),
        ...(derived?.visualClass ? { visualClass: derived.visualClass } : {}),
        ...(typeof derived?.pageCount === 'number' ? { pageCount: derived.pageCount } : {}),
        ...(typeof derived?.charCount === 'number' ? { extractedChars: derived.charCount } : {}),
        ...(derived?.status !== 'ready' && derived?.errorMessage ? { ingestWarning: derived.errorMessage } : {}),
        createdAt: now,
        updatedAt: now,
      };
      map.set(id, rec);
      this.writeAllNodes(space, map);
      return { record: rec, nodes: map, shouldIndex: Boolean(idxScope) };
    });

    if (needsBackgroundOcr) {
      this.scheduleBackgroundOcr(space, record, input.bytes, shouldIndex);
      return this.toTreeEntry(record, nodes);
    }

    if (shouldIndex) {
      await this.indexFileNode(space, record.id);
      const refreshed = this.readAllNodes(space);
      const updated = refreshed.get(record.id) ?? record;
      return this.toTreeEntry(updated, refreshed);
    }
    return this.toTreeEntry(record, nodes);
  }

  /** Schedule P2 low-priority background OCR for a newly uploaded KB image / scanned PDF (B7-002 2A). */
  private scheduleBackgroundOcr(
    space: AssetSpace,
    record: AssetNodeRecord,
    bytes: Uint8Array,
    shouldIndex: boolean,
  ): void {
    const gateway = this.ocrGateway;
    if (!gateway || !record.sha256) return;
    const cacheRoot = this.cacheRootFor(space);
    const kind = record.assetKind === 'pdf' ? 'pdf' : 'image';
    const historyEntry = this.ocrHistory?.record({
      sha256: record.sha256,
      kind,
      fileName: record.name,
      mediaType: record.mediaType ?? mediaTypeForFile(record.name),
      bytes: record.byteLength ?? bytes.byteLength,
      source: 'assets',
      trigger: kind === 'image' ? 'auto-image' : 'auto-scanned',
      space,
      nodeId: record.id,
      assetHandle: `asset:${space}:${record.id}`,
      cacheRoot,
      status: 'queued',
      extractedChars: 0,
    });

    const job = (async () => {
      try {
        const status = await gateway.getStatus();
        if (!status.configured) return;
        if (historyEntry) this.ocrHistory?.update(historyEntry.id, { status: 'running' });
        const meta = await deriveAndCacheAsset({
          cacheRoot,
          sha256: record.sha256,
          name: record.name,
          bytes,
          enableTabular: this.enableTabular,
          ocrFingerprint: status.fingerprint,
          ocrPriority: OCR_PRIORITY_INGEST,
          ocrRunner: (req) => gateway.runOcr({ ...req, source: 'assets' }),
        });
        await this.patchNode(space, record.id, {
          ocrStatus: meta.ocrStatus,
          parserEngine: meta.parserEngine,
          visualClass: meta.visualClass,
          ...(typeof meta.pageCount === 'number' ? { pageCount: meta.pageCount } : {}),
          ...(typeof meta.charCount === 'number' ? { extractedChars: meta.charCount } : {}),
          ingestStatus: shouldIndex && hasDerivedText(meta) ? 'pending' : 'ready',
          ingestWarning: meta.warnings.length ? meta.warnings.join('；') : undefined,
        });
        if (historyEntry) {
          this.ocrHistory?.update(historyEntry.id, {
            status: ocrStatusToHistoryStatus(meta.ocrStatus),
            visualClass: meta.visualClass,
            parserEngine: meta.parserEngine,
            pageCount: meta.pageCount,
            extractedChars: meta.charCount ?? 0,
            durationMs: meta.ocrDurationMs,
            errorMessage: meta.errorMessage,
            warnings: meta.warnings,
          });
        }
        if (shouldIndex && hasDerivedText(meta)) {
          await this.indexFileNode(space, record.id);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        await this.patchNode(space, record.id, {
          ingestStatus: 'ready',
          ocrStatus: 'failed',
          ingestWarning: `后台 OCR 失败（${msg}）；原件已保留。`,
        });
        if (historyEntry) {
          this.ocrHistory?.update(historyEntry.id, { status: 'failed', errorMessage: msg });
        }
      }
    })();

    this.backgroundOcrJobs.add(job);
    void job.finally(() => {
      this.backgroundOcrJobs.delete(job);
    });
  }

  /** Manually trigger P1 force OCR ("深度版面解析") on an existing asset node and re-index if applicable. */
  async rerunAssetOcr(
    space: AssetSpace,
    nodeId: string,
    options?: Partial<OcrRuntimeOptions>,
    signal?: AbortSignal,
  ) {
    const gateway = this.ocrGateway;
    if (!gateway) throw new Error('ASSET_OCR_UNAVAILABLE: 离线 OCR 服务未配置。');
    const status = await gateway.getStatus(true);
    if (!status.configured) throw new Error('ASSET_OCR_UNAVAILABLE: 组织尚未在管理后台配置离线 OCR 服务。');

    const { node, bytes } = await this.readOriginalBytes(space, nodeId);
    if (!node.sha256 || !isOcrDerivableExtension(node.name)) {
      throw new Error('ASSET_OCR_UNSUPPORTED: 仅支持对 PDF 与光栅图片执行深度版面解析（OCR）。');
    }
    const cacheRoot = this.cacheRootFor(space);
    const kind = node.assetKind === 'pdf' ? 'pdf' : 'image';
    const historyEntry = this.ocrHistory?.record({
      sha256: node.sha256,
      kind,
      fileName: node.name,
      mediaType: node.mediaType ?? mediaTypeForFile(node.name),
      bytes: bytes.byteLength,
      source: 'assets',
      trigger: 'manual',
      space,
      nodeId: node.id,
      assetHandle: `asset:${space}:${node.id}`,
      cacheRoot,
      status: 'running',
      extractedChars: 0,
      options,
    });

    try {
      const meta = await deriveAndCacheAsset({
        cacheRoot,
        sha256: node.sha256,
        name: node.name,
        bytes,
        signal,
        enableTabular: this.enableTabular,
        forceOcr: true,
        ocrOptions: options,
        ocrFingerprint: status.fingerprint,
        ocrPriority: OCR_PRIORITY_MANUAL,
        ocrRunner: (req) => gateway.runOcr({ ...req, source: 'assets' }),
      });
      await this.patchNode(space, node.id, {
        ocrStatus: meta.ocrStatus,
        parserEngine: meta.parserEngine,
        visualClass: meta.visualClass,
        ...(typeof meta.pageCount === 'number' ? { pageCount: meta.pageCount } : {}),
        ...(typeof meta.charCount === 'number' ? { extractedChars: meta.charCount } : {}),
        ingestStatus: 'ready',
        ingestWarning: meta.warnings.length ? meta.warnings.join('；') : undefined,
      });
      const latestNodes = this.readAllNodes(space);
      if (this.resolveEffectiveIndexConfig(latestNodes, node.parentId) && hasDerivedText(meta)) {
        await this.indexFileNode(space, node.id);
      }
      if (historyEntry) {
        this.ocrHistory?.update(historyEntry.id, {
          status: ocrStatusToHistoryStatus(meta.ocrStatus),
          visualClass: meta.visualClass,
          parserEngine: meta.parserEngine,
          pageCount: meta.pageCount,
          extractedChars: meta.charCount ?? 0,
          durationMs: meta.ocrDurationMs,
          errorMessage: meta.errorMessage,
          warnings: meta.warnings,
        });
      }
      const refreshed = this.readAllNodes(space);
      return {
        entry: this.toTreeEntry(refreshed.get(node.id) ?? node, refreshed),
        meta,
        historyId: historyEntry?.id,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (historyEntry) this.ocrHistory?.update(historyEntry.id, { status: 'failed', errorMessage: msg });
      throw error;
    }
  }

  /**
   * One-click promote session attachment into `my` or `team` reusing the existing `sha256` derived cache!
   * Zero re-upload, zero re-parse.
   */
  async promoteAttachment(
    actor: AssetActor,
    input: {
      readonly sha256: string;
      readonly name: string;
      readonly originalPath?: string;
      readonly space: AssetSpace;
      readonly parentId?: string;
      readonly metadata?: Readonly<Record<string, string>>;
      readonly description?: string;
    },
  ) {
    const hex = normalizeSha256(input.sha256);
    if (!input.originalPath || !existsSync(input.originalPath)) {
      throw new Error('ASSET_ORIGINAL_MISSING: 会话附件原件不可访问，无法沉淀入库。');
    }
    const bytes = new Uint8Array(await readFile(input.originalPath));
    // Mirror member-private derived/OCR cache atomically into target space cache so
    // promoting a chat-OCR'd file into `team` needs ZERO re-OCR (B7-003).
    const targetCacheRoot = this.cacheRootFor(input.space);
    if (targetCacheRoot !== this.cacheRoot) {
      await copyDerivedCacheEntry({
        sourceCacheRoot: this.cacheRoot,
        targetCacheRoot,
        sha256: hex,
        kind: extensionToKind(input.name, { enableTabular: this.enableTabular }),
      }).catch(() => {});
    }
    return this.uploadFile(actor, input.space, {
      name: input.name,
      bytes,
      sha256: hex,
      parentId: input.parentId,
      metadata: input.metadata,
      description: input.description,
      skipDeriveIfCached: true,
    });
  }

  async rename(space: AssetSpace, nodeId: string, rawName: string) {
    const name = sanitizeName(rawName);
    return withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      const node = nodes.get(nodeId);
      if (!node) throw new Error('ASSET_NOT_FOUND: 节点不存在。');
      const dup = [...nodes.values()].some(
        (n) => n.id !== nodeId && (n.parentId ?? undefined) === (node.parentId ?? undefined) && n.name === name && n.status !== 'archived',
      );
      if (dup) throw new Error('ASSET_NAME_CONFLICT: 同级目录已存在同名项目。');
      const updated = { ...node, name, updatedAt: new Date().toISOString() };
      nodes.set(nodeId, updated);
      this.writeAllNodes(space, nodes);
      return this.toTreeEntry(updated, nodes);
    });
  }

  async move(space: AssetSpace, nodeId: string, parentId?: string) {
    const moved = await withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      const node = nodes.get(nodeId);
      if (!node) throw new Error('ASSET_NOT_FOUND: 节点不存在。');
      if (parentId) {
        const target = nodes.get(parentId);
        if (!target || target.kind !== 'folder') throw new Error('ASSET_NOT_FOUND: 目标文件夹不存在。');
        if (node.kind === 'folder' && this.isDescendantOrSelf(nodes, parentId, nodeId)) {
          throw new Error('ASSET_CYCLE: 文件夹不能移动到自己的子目录。');
        }
      }
      const dup = [...nodes.values()].some(
        (n) => n.id !== nodeId && (n.parentId ?? undefined) === (parentId || undefined) && n.name === node.name && n.status !== 'archived',
      );
      if (dup) throw new Error('ASSET_NAME_CONFLICT: 目标目录已存在同名项目。');
      const updated = { ...node, parentId: parentId || undefined, updatedAt: new Date().toISOString() };
      nodes.set(nodeId, updated);
      this.writeAllNodes(space, nodes);
      return { updated, nodes };
    });

    // Synchronize knowledge index membership for moved file or subtree.
    const latestNodes = this.readAllNodes(space);
    const affectedFiles = moved.updated.kind === 'file'
      ? [moved.updated]
      : [...latestNodes.values()].filter((n) => n.kind === 'file' && this.isDescendantOrSelf(latestNodes, n.parentId, moved.updated.id));
    for (const file of affectedFiles) {
      if (this.resolveEffectiveIndexConfig(latestNodes, file.parentId)) {
        await this.indexFileNode(space, file.id);
      } else {
        await this.clearFileIndex(space, file.id);
      }
    }
    const refreshed = this.readAllNodes(space);
    return this.toTreeEntry(refreshed.get(nodeId) ?? moved.updated, refreshed);
  }

  async remove(space: AssetSpace, nodeId: string): Promise<void> {
    await withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      const target = nodes.get(nodeId);
      if (!target) return;
      const toDelete = new Set<string>([nodeId]);
      if (target.kind === 'folder') {
        let changed = true;
        while (changed) {
          changed = false;
          for (const n of nodes.values()) {
            if (!toDelete.has(n.id) && n.parentId && toDelete.has(n.parentId)) {
              toDelete.add(n.id);
              changed = true;
            }
          }
        }
      }
      for (const id of toDelete) {
        nodes.delete(id);
        for (const sidecar of [this.chunksFile(space, id), this.vectorsFile(space, id)]) {
          if (existsSync(sidecar)) {
            try { unlinkSync(sidecar); } catch { /* ignore */ }
          }
        }
      }
      this.writeAllNodes(space, nodes);
    });
  }

  async setAssetStatus(space: AssetSpace, nodeIdOrAssetId: string, status: 'active' | 'disabled') {
    return withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      const node = nodes.get(nodeIdOrAssetId) ?? [...nodes.values()].find((n) => n.assetId === nodeIdOrAssetId);
      if (!node) throw new Error('ASSET_NOT_FOUND: 资料不存在。');
      const updated = { ...node, status, updatedAt: new Date().toISOString() };
      nodes.set(node.id, updated);
      this.writeAllNodes(space, nodes);
      return this.toTreeEntry(updated, nodes);
    });
  }

  async readOriginalBytes(space: AssetSpace, nodeIdOrAssetId: string): Promise<{ node: AssetNodeRecord; bytes: Uint8Array }> {
    const node = this.getNode(space, nodeIdOrAssetId) ?? this.findNodeByAssetId(space, nodeIdOrAssetId);
    if (!node || node.kind !== 'file') throw new Error('ASSET_NOT_FOUND: 资料不存在。');
    if (node.missingOriginal || !node.sha256) throw new Error('ASSET_ORIGINAL_MISSING: 该资料原件缺失，请重新上传。');
    const path = this.objectPath(space, node.sha256);
    if (!existsSync(path)) throw new Error('ASSET_ORIGINAL_MISSING: 原件文件不在存储目录中。');
    return { node, bytes: new Uint8Array(await readFile(path)) };
  }

  originalFilePath(space: AssetSpace, nodeIdOrAssetId: string): string | undefined {
    const node = this.getNode(space, nodeIdOrAssetId) ?? this.findNodeByAssetId(space, nodeIdOrAssetId);
    if (!node || !node.sha256) return undefined;
    const path = this.objectPath(space, node.sha256);
    return existsSync(path) ? path : undefined;
  }

  async readDerivedText(space: AssetSpace, nodeIdOrAssetId: string, offset = 0, limit = 64_000) {
    const node = this.getNode(space, nodeIdOrAssetId) ?? this.findNodeByAssetId(space, nodeIdOrAssetId);
    if (!node || node.kind !== 'file' || !node.sha256) throw new Error('ASSET_NOT_FOUND: 资料不存在。');
    const slice = await readDerivedMarkdownSlice(this.cacheRootFor(space), node.sha256, offset, limit, node.assetKind);
    return { node, ...slice };
  }

  async saveOriginalRevision(
    space: AssetSpace,
    input: { readonly assetId: string; readonly expectedRevisionId: string; readonly bytes: Uint8Array },
  ) {
    if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new Error('ASSET_FILE_SIZE: 文件为空或超限。');
    }
    const sha256 = this.storeObjectBytes(space, input.bytes);
    const { updated, nodes } = await withFileLock(this.lockFile(space), () => {
      const map = this.readAllNodes(space);
      const node = map.get(input.assetId) ?? [...map.values()].find((n) => n.assetId === input.assetId);
      if (!node || node.kind !== 'file') throw new Error('ASSET_NOT_FOUND: 资料不存在。');
      if (node.revisionId !== input.expectedRevisionId) {
        throw new Error('ASSET_BASE_REVISION_CONFLICT: 资料已有新版本，请刷新后重试。');
      }
      const nextRev = {
        ...node,
        sha256,
        byteLength: input.bytes.byteLength,
        revisionId: `rev-${randomUUID().slice(0, 8)}`,
        revisionNumber: (node.revisionNumber ?? 1) + 1,
        missingOriginal: false,
        updatedAt: new Date().toISOString(),
      };
      map.set(node.id, nextRev);
      this.writeAllNodes(space, map);
      return { updated: nextRev, nodes: map };
    });
    await deriveAndCacheAsset({ cacheRoot: this.cacheRootFor(space), sha256, name: updated.name, bytes: input.bytes });
    if (this.resolveEffectiveIndexConfig(nodes, updated.parentId)) {
      await this.indexFileNode(space, updated.id);
    }
    return this.toTreeEntry(updated, nodes);
  }

  async createDraft(space: AssetSpace, assetId: string, baseRevisionId?: string): Promise<AssetDraftRecord> {
    const node = this.getNode(space, assetId) ?? this.findNodeByAssetId(space, assetId);
    if (!node || node.kind !== 'file') throw new Error('ASSET_NOT_FOUND: 资料不存在。');
    const text = node.sha256
      ? await readDerivedMarkdownFull(this.cacheRootFor(space), node.sha256, 2_000_000, node.assetKind).catch(() => '')
      : '';
    return withFileLock(this.lockFile(space, 'drafts'), () => {
      const drafts = readJsonSafe<Record<string, AssetDraftRecord>>(this.draftsFile(space), {});
      const now = new Date().toISOString();
      const draft: AssetDraftRecord = {
        id: `drf-${randomUUID().slice(0, 12)}`,
        space,
        nodeId: node.id,
        assetId: node.assetId ?? node.id,
        baseRevisionId: baseRevisionId ?? node.revisionId ?? 'r1',
        revision: `dr-${randomUUID().slice(0, 8)}`,
        content: text,
        createdAt: now,
        updatedAt: now,
      };
      drafts[draft.id] = draft;
      writeAtomicSync(this.draftsFile(space), JSON.stringify(drafts, null, 2));
      return draft;
    });
  }

  async updateDraft(space: AssetSpace, draftId: string, content: string, expectedRevision: string): Promise<AssetDraftRecord> {
    return withFileLock(this.lockFile(space, 'drafts'), () => {
      const drafts = readJsonSafe<Record<string, AssetDraftRecord>>(this.draftsFile(space), {});
      const current = drafts[draftId];
      if (!current) throw new Error('ASSET_NOT_FOUND: 草稿不存在。');
      if (current.revision !== expectedRevision) throw new Error('ASSET_REVISION_CONFLICT: 草稿已被更新。');
      const next: AssetDraftRecord = {
        ...current,
        content,
        revision: `dr-${randomUUID().slice(0, 8)}`,
        updatedAt: new Date().toISOString(),
      };
      drafts[draftId] = next;
      writeAtomicSync(this.draftsFile(space), JSON.stringify(drafts, null, 2));
      return next;
    });
  }

  async publishDraft(space: AssetSpace, draftId: string, expectedRevision: string) {
    const draft = readJsonSafe<Record<string, AssetDraftRecord>>(this.draftsFile(space), {})[draftId];
    if (!draft) throw new Error('ASSET_NOT_FOUND: 草稿不存在。');
    if (draft.revision !== expectedRevision) throw new Error('ASSET_REVISION_CONFLICT: 草稿已被更新。');
    const bytes = new TextEncoder().encode(draft.content);
    return this.saveOriginalRevision(space, {
      assetId: draft.assetId,
      expectedRevisionId: draft.baseRevisionId,
      bytes,
    });
  }

  private normalizeSelectionEntries(
    rawItems: readonly (AssetSelectionRef | string)[],
  ): AssetSelectionRef[] {
    const myNodes = this.readAllNodes('my');
    const teamNodes = this.readAllNodes('team');
    const seen = new Set<string>();
    const out: AssetSelectionRef[] = [];
    for (const item of rawItems) {
      let sp: AssetSpace;
      let nodeId: string;
      if (typeof item === 'string') {
        if (item.startsWith('asset:team:')) {
          sp = 'team';
          nodeId = item.slice('asset:team:'.length);
        } else if (item.startsWith('asset:my:')) {
          sp = 'my';
          nodeId = item.slice('asset:my:'.length);
        } else if (teamNodes.has(item)) {
          sp = 'team';
          nodeId = item;
        } else if (myNodes.has(item)) {
          sp = 'my';
          nodeId = item;
        } else {
          sp = 'my';
          nodeId = item;
        }
      } else if (item && (item.space === 'my' || item.space === 'team') && typeof item.nodeId === 'string' && item.nodeId) {
        sp = item.space;
        nodeId = item.nodeId;
      } else {
        continue;
      }
      const key = `${sp}:${nodeId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ space: sp, nodeId });
    }
    return out;
  }

  private resolveSelectionDetails(refs: readonly AssetSelectionRef[]): AssetSelectionDetail[] {
    const bySpace: Record<AssetSpace, Map<string, AssetNodeRecord>> = {
      team: this.readAllNodes('team'),
      my: this.readAllNodes('my'),
    };
    const out: AssetSelectionDetail[] = [];
    const seen = new Set<string>();
    for (const ref of refs) {
      const key = `${ref.space}:${ref.nodeId}`;
      if (seen.has(key)) continue;
      const nodes = bySpace[ref.space];
      const node = nodes.get(ref.nodeId);
      if (!node || node.status === 'archived') continue;
      seen.add(key);
      const folderPath = this.buildFolderPath(nodes, node.parentId);
      if (node.kind === 'folder') {
        let fileCount = 0;
        let tableCount = 0;
        for (const candidate of nodes.values()) {
          if (candidate.kind !== 'file' || candidate.status !== 'active') continue;
          if (!this.isDescendantOrSelf(nodes, candidate.parentId, node.id)) continue;
          fileCount += 1;
          if (candidate.category === 'table') tableCount += 1;
        }
        const indexed = Boolean(this.resolveEffectiveIndexConfig(nodes, node.id));
        out.push({
          space: ref.space,
          nodeId: node.id,
          kind: 'folder',
          name: node.name,
          folderPath,
          knowledgeIndexEnabled: indexed,
          fileCount,
          tableCount,
        });
      } else {
        out.push({
          space: ref.space,
          nodeId: node.id,
          kind: 'asset',
          name: node.name,
          folderPath,
          category: node.category ?? assetCategoryOf(node.name) ?? 'document',
        });
      }
    }
    return out;
  }

  hasExplicitTaskSelection(sessionId: string): boolean {
    const all = readJsonSafe<Record<string, unknown>>(this.selectionsFile('my'), {});
    return Object.prototype.hasOwnProperty.call(all, sessionId);
  }

  taskSelection(sessionId: string): AssetSelectionRef[] {
    const raw = readJsonSafe<Record<string, Array<AssetSelectionRef | string>>>(
      this.selectionsFile('my'),
      {},
    )[sessionId] ?? [];
    const seen = new Set<string>();
    const out: AssetSelectionRef[] = [];
    for (const item of raw) {
      const entry = typeof item === 'string'
        ? { space: 'my' as const, nodeId: item }
        : item && (item.space === 'my' || item.space === 'team') && typeof item.nodeId === 'string'
          ? { space: item.space, nodeId: item.nodeId }
          : undefined;
      if (!entry) continue;
      const key = `${entry.space}:${entry.nodeId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
    return out;
  }

  taskSelectionDetails(sessionId: string): AssetSelectionDetail[] {
    return this.resolveSelectionDetails(this.taskSelection(sessionId));
  }

  getDefaultSelection(): AssetSelectionRef[] {
    const raw = readJsonSafe<Array<AssetSelectionRef | string>>(this.defaultSelectionsFile(), []);
    if (!Array.isArray(raw)) return [];
    return this.normalizeSelectionEntries(raw);
  }

  getDefaultSelectionDetails(): AssetSelectionDetail[] {
    return this.resolveSelectionDetails(this.getDefaultSelection());
  }

  async setDefaultSelection(refs: readonly (AssetSelectionRef | string)[]): Promise<AssetSelectionDetail[]> {
    const normalized = this.normalizeSelectionEntries(refs);
    await withFileLock(this.lockFile('my', 'default-selections'), () => {
      writeAtomicSync(this.defaultSelectionsFile(), JSON.stringify(normalized, null, 2));
    });
    return this.resolveSelectionDetails(normalized);
  }

  async applyDefaultSelectionIfUnset(sessionId: string): Promise<{ applied: boolean; items: AssetSelectionDetail[] }> {
    let applied = false;
    await withFileLock(this.lockFile('my', 'selections'), () => {
      const all = readJsonSafe<Record<string, Array<AssetSelectionRef | string>>>(
        this.selectionsFile('my'),
        {},
      );
      if (Object.prototype.hasOwnProperty.call(all, sessionId)) return;
      const defaults = this.getDefaultSelection();
      if (defaults.length === 0) return;
      // Only carry over live (non-deleted/non-archived) default entries.
      const liveDefaults = this.resolveSelectionDetails(defaults).map(({ space, nodeId }) => ({ space, nodeId }));
      if (liveDefaults.length === 0) return;
      all[sessionId] = liveDefaults;
      writeAtomicSync(this.selectionsFile('my'), JSON.stringify(all, null, 2));
      applied = true;
    });
    return { applied, items: this.taskSelectionDetails(sessionId) };
  }

  async setTaskSelectionRefs(
    sessionId: string,
    refs: readonly (AssetSelectionRef | string)[],
  ): Promise<AssetSelectionDetail[]> {
    const normalized = this.normalizeSelectionEntries(refs);
    await withFileLock(this.lockFile('my', 'selections'), () => {
      const all = readJsonSafe<Record<string, Array<AssetSelectionRef | string>>>(
        this.selectionsFile('my'),
        {},
      );
      all[sessionId] = normalized;
      writeAtomicSync(this.selectionsFile('my'), JSON.stringify(all, null, 2));
    });
    return this.resolveSelectionDetails(normalized);
  }

  async setTaskSelection(sessionId: string, nodeIds: readonly string[], space?: AssetSpace): Promise<void> {
    // Session selections are strictly member-private: persist exclusively under `myRoot`.
    await withFileLock(this.lockFile('my', 'selections'), () => {
      const all = readJsonSafe<Record<string, Array<AssetSelectionRef | string>>>(
        this.selectionsFile('my'),
        {},
      );
      if (space) {
        const preserved = this.taskSelection(sessionId).filter((entry) => entry.space !== space);
        const nextForSpace = [...new Set(nodeIds)].map((nodeId) => ({ space, nodeId }));
        all[sessionId] = [...preserved, ...nextForSpace];
      } else {
        all[sessionId] = this.normalizeSelectionEntries(nodeIds);
      }
      writeAtomicSync(this.selectionsFile('my'), JSON.stringify(all, null, 2));
    });
  }

  /**
   * Expand session selection refs into concrete hard-enforced scope sets:
   * - `allowedKeys`: every selected file + every active file inside any selected folder subtree
   * - `allowedFolderKeys`: every selected folder + every descendant folder
   * - `directFiles`: ONLY files explicitly selected (never expanded from folders)
   * - `folders`: selected folders with their indexing status & descendant file listings
   */
  resolveSelectionScope(refs: readonly AssetSelectionRef[]): ResolvedSelectionScope {
    const bySpace: Record<AssetSpace, Map<string, AssetNodeRecord>> = {
      team: this.readAllNodes('team'),
      my: this.readAllNodes('my'),
    };
    const allowedKeys = new Set<string>();
    const allowedFolderKeys = new Set<string>();
    const directFiles: Array<{ space: AssetSpace; node: AssetNodeRecord; folderPath: string }> = [];
    const directFileKeys = new Set<string>();
    const folders: Array<{
      space: AssetSpace;
      node: AssetNodeRecord;
      folderPath: string;
      indexed: boolean;
      descendantFiles: Array<{ node: AssetNodeRecord; relativePath: string }>;
    }> = [];
    const seenFolders = new Set<string>();

    for (const ref of refs) {
      const nodes = bySpace[ref.space];
      const node = nodes.get(ref.nodeId);
      if (!node || node.status === 'archived') continue;
      const key = `${ref.space}:${node.id}`;
      if (node.kind === 'file') {
        if (node.status !== 'active') continue;
        allowedKeys.add(key);
        if (!directFileKeys.has(key)) {
          directFileKeys.add(key);
          directFiles.push({
            space: ref.space,
            node,
            folderPath: this.buildFolderPath(nodes, node.parentId),
          });
        }
      } else if (node.kind === 'folder') {
        if (seenFolders.has(key)) continue;
        seenFolders.add(key);
        allowedFolderKeys.add(key);
        const folderPath = this.buildFolderPath(nodes, node.parentId);
        const folderFullPath = folderPath ? `${folderPath}/${node.name}` : node.name;
        const indexed = Boolean(this.resolveEffectiveIndexConfig(nodes, node.id));
        const descendantFiles: Array<{ node: AssetNodeRecord; relativePath: string }> = [];
        for (const candidate of nodes.values()) {
          if (candidate.status === 'archived') continue;
          if (candidate.kind === 'folder' && this.isDescendantOrSelf(nodes, candidate.id, node.id)) {
            allowedFolderKeys.add(`${ref.space}:${candidate.id}`);
          } else if (candidate.kind === 'file' && candidate.status === 'active' && this.isDescendantOrSelf(nodes, candidate.parentId, node.id)) {
            allowedKeys.add(`${ref.space}:${candidate.id}`);
            const cPath = this.buildFolderPath(nodes, candidate.parentId);
            const relDir = cPath.startsWith(folderFullPath) ? cPath.slice(folderFullPath.length).replace(/^\/+/, '') : '';
            descendantFiles.push({
              node: candidate,
              relativePath: relDir ? `${relDir}/${candidate.name}` : candidate.name,
            });
          }
        }
        descendantFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'zh-CN'));
        folders.push({
          space: ref.space,
          node,
          folderPath,
          indexed,
          descendantFiles,
        });
      }
    }

    return { refs, allowedKeys, allowedFolderKeys, directFiles, folders };
  }

  private collectIndexedCandidates(input: {
    readonly space?: AssetSpace;
    readonly folderId?: string;
    readonly metadata?: Readonly<Record<string, string>>;
    readonly allowedNodeKeys?: ReadonlySet<string>;
  }): Array<AssetChunkRecord & { node: AssetNodeRecord; indexConfig: KnowledgeIndexConfig }> {
    const spaces: AssetSpace[] = input.space ? [input.space] : ['team', 'my'];
    const allChunks: Array<AssetChunkRecord & { node: AssetNodeRecord; indexConfig: KnowledgeIndexConfig }> = [];

    for (const sp of spaces) {
      const nodes = this.readAllNodes(sp);
      for (const node of nodes.values()) {
        if (node.kind !== 'file' || node.status !== 'active') continue;
        if (!this.enableTabular && (node.category === 'table' || isTabularExtension(node.name, { enableTabular: true }))) continue;
        if (input.allowedNodeKeys && !input.allowedNodeKeys.has(`${sp}:${node.id}`)) continue;
        // Real-time check: disabled/archived folders or files moved out of indexed folders are excluded immediately.
        const idxScope = this.resolveEffectiveIndexConfig(nodes, node.parentId);
        if (!idxScope) continue;
        if (input.folderId && !this.isDescendantOrSelf(nodes, node.parentId, input.folderId)) continue;
        if (input.metadata) {
          let match = true;
          for (const [k, v] of Object.entries(input.metadata)) {
            if (node.metadata?.[k] !== v) { match = false; break; }
          }
          if (!match) continue;
        }
        const cf = this.chunksFile(sp, node.id);
        if (!existsSync(cf)) continue;
        const rows = readJsonSafe<AssetChunkRecord[]>(cf, []);
        for (const row of rows) {
          if (!this.enableTabular && row.tableOnlyMetadata) continue;
          allChunks.push({ ...row, space: sp, node, indexConfig: idxScope.config });
        }
      }
    }
    return allChunks;
  }

  /**
   * Synchronous Okapi BM25 search across currently-enabled `knowledgeIndex` folders.
   * Table chunks contain metadata/sheet/headers/description/sample ONLY.
   */
  search(input: {
    readonly query: string;
    readonly space?: AssetSpace;
    readonly folderId?: string;
    readonly topK?: number;
    readonly metadata?: Readonly<Record<string, string>>;
    readonly allowedNodeKeys?: ReadonlySet<string>;
  }): AssetSearchHit[] {
    const query = input.query.trim();
    if (!query) return [];
    const limit = Math.max(1, Math.min(50, Math.floor(input.topK ?? 8)));
    const allChunks = this.collectIndexedCandidates(input);
    if (allChunks.length === 0) return [];

    const byId = new Map(allChunks.map((c) => [`${c.space}:${c.id}`, c]));
    const idx = Bm25Index.build(
      allChunks.map((c) => ({
        chunkId: `${c.space}:${c.id}`,
        indexText: `${c.documentName} ${c.location ?? ''} ${Object.values(c.metadata ?? {}).join(' ')} ${c.content}`,
      })),
    );
    const hits = idx.search(query, limit);
    const maxScore = hits[0]?.score || 1;
    return hits.map((h) => {
      const row = byId.get(h.chunkId)!;
      return {
        space: row.space,
        nodeId: row.nodeId,
        handle: `asset:${row.space}:${row.nodeId}`,
        ...(row.folderId ? { folderId: row.folderId } : {}),
        chunkId: row.id,
        documentName: row.documentName,
        ...(row.location ? { location: row.location } : {}),
        excerpt: row.content.slice(0, 1200),
        ...(typeof row.charOffset === 'number' ? { charOffset: row.charOffset } : {}),
        ...(typeof row.charLength === 'number' ? { charLength: row.charLength } : {}),
        ...(typeof row.totalChars === 'number' ? { totalChars: row.totalChars } : {}),
        score: Number((h.score / maxScore).toFixed(4)),
        tableOnlyMetadata: row.tableOnlyMetadata === true,
        ...(row.node.sha256 ? { sha256: row.node.sha256 } : {}),
        retrievalMode: 'bm25',
      };
    });
  }

  /**
   * Hybrid retrieval (B5-001):
   * - BM25 across all eligible chunks (documents + table metadata)
   * - Optional Embedding vector recall strictly for `category === 'document'` chunks (RRF fusion)
   * - Optional Rerank over fused candidates
   * - Never embeds tables/media; surfaces explicit generation mismatch warnings without mixing vectors.
   */
  async searchHybrid(
    input: {
      readonly query: string;
      readonly space?: AssetSpace;
      readonly folderId?: string;
      readonly topK?: number;
      readonly metadata?: Readonly<Record<string, string>>;
      readonly allowedNodeKeys?: ReadonlySet<string>;
    },
    signal?: AbortSignal,
  ): Promise<AssetSearchResult> {
    const query = input.query.trim();
    if (!query) return { hits: [], retrievalMode: 'bm25', warnings: [] };
    const limit = Math.max(1, Math.min(50, Math.floor(input.topK ?? 8)));
    const allChunks = this.collectIndexedCandidates(input);
    if (allChunks.length === 0) return { hits: [], retrievalMode: 'bm25', warnings: [] };

    const warnings: string[] = [];
    const byId = new Map(allChunks.map((c) => [`${c.space}:${c.id}`, c]));
    const idx = Bm25Index.build(
      allChunks.map((c) => ({
        chunkId: `${c.space}:${c.id}`,
        indexText: `${c.documentName} ${c.location ?? ''} ${Object.values(c.metadata ?? {}).join(' ')} ${c.content}`,
      })),
    );
    const poolSize = Math.min(allChunks.length, Math.max(limit * 4, 32));
    const bm25Hits = idx.search(query, poolSize);
    const bm25Order = bm25Hits.map((h) => h.chunkId);
    const bm25ScoreMap = new Map(bm25Hits.map((h) => [h.chunkId, h.score]));

    const { embedding, rerank, rrfK } = this.resolvedRetrievalConfigs();
    let retrievalMode: 'bm25' | 'hybrid' | 'hybrid+rerank' = 'bm25';
    let vectorOrder: string[] = [];

    // Document-only vector recall (tables and media NEVER participate in vector scoring).
    if (embedding) {
      const docNodeKeys = new Set<string>();
      const docVectors = new Map<string, AssetVectorRecord>();
      const expectedFp = embeddingModelFingerprint(embedding);
      let mismatchedNodeCount = 0;

      for (const chunk of allChunks) {
        if (chunk.tableOnlyMetadata || (chunk.node.category !== 'document' && chunk.node.assetKind !== 'image')) continue;
        const nodeKey = `${chunk.space}:${chunk.nodeId}`;
        if (docNodeKeys.has(nodeKey)) continue;
        docNodeKeys.add(nodeKey);
        const vf = this.vectorsFile(chunk.space, chunk.nodeId);
        if (!existsSync(vf)) continue;
        const records = readJsonSafe<AssetVectorRecord[]>(vf, []);
        let nodeMismatch = false;
        for (const rec of records) {
          if (!rec || !Array.isArray(rec.vector) || rec.vector.length === 0) continue;
          if (rec.modelFingerprint !== expectedFp) {
            nodeMismatch = true;
            continue;
          }
          const cid = `${chunk.space}:${rec.chunkId}`;
          if (byId.has(cid)) docVectors.set(cid, rec);
        }
        if (nodeMismatch) mismatchedNodeCount += 1;
      }

      if (mismatchedNodeCount > 0) {
        warnings.push(`有 ${mismatchedNodeCount} 篇文档的向量代际与当前 Embedding 模型不匹配，已跳过其旧向量（请重建目录索引）。`);
      }

      if (docVectors.size > 0) {
        try {
          const [rawQueryVec] = await this.embeddingClient.embed(embedding, [query], signal);
          if (rawQueryVec && l2Norm(rawQueryVec) > 0) {
            const qNorm = l2Normalize(rawQueryVec);
            const scored: Array<{ chunkId: string; score: number }> = [];
            for (const [cid, rec] of docVectors.entries()) {
              if (rec.dims !== qNorm.length) continue;
              const sim = dotProduct(qNorm, rec.vector);
              if (Number.isFinite(sim)) scored.push({ chunkId: cid, score: sim });
            }
            scored.sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : 1));
            vectorOrder = scored.slice(0, poolSize).map((s) => s.chunkId);
            if (vectorOrder.length > 0) retrievalMode = 'hybrid';
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') throw err;
          warnings.push(`向量检索暂不可用，已回退纯 BM25：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    let rankedIds: Array<{ chunkId: string; score: number }>;
    if (vectorOrder.length > 0) {
      const fused = rrfFuse([bm25Order, vectorOrder], rrfK);
      rankedIds = [...fused.entries()]
        .map(([chunkId, score]) => ({ chunkId, score }))
        .sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : 1));
    } else {
      rankedIds = bm25Hits;
    }

    // Optional Rerank over fused top candidates
    if (rerank && rankedIds.length > 1) {
      const rerankPool = rankedIds.slice(0, Math.min(rankedIds.length, Math.max(limit * 3, 24)));
      const docs = rerankPool.map((item) => {
        const row = byId.get(item.chunkId)!;
        return `${row.documentName}${row.location ? ` · ${row.location}` : ''}\n${row.content}`;
      });
      try {
        const scores = await this.rerankClient.rerank(rerank, query, docs, limit, signal);
        rankedIds = rerankPool
          .map((item, i) => ({ chunkId: item.chunkId, score: scores[i] ?? 0 }))
          .sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : 1));
        retrievalMode = retrievalMode === 'hybrid' ? 'hybrid+rerank' : 'hybrid+rerank';
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        warnings.push(`Rerank 暂不可用，已保留原排序：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const top = rankedIds.slice(0, limit);
    const maxScore = top.reduce((m, item) => Math.max(m, Math.abs(item.score)), 0) || 1;
    const hits: AssetSearchHit[] = top.map((h) => {
      const row = byId.get(h.chunkId)!;
      const normalizedScore = retrievalMode === 'bm25'
        ? (bm25ScoreMap.get(h.chunkId) ?? h.score) / maxScore
        : h.score / maxScore;
      return {
        space: row.space,
        nodeId: row.nodeId,
        handle: `asset:${row.space}:${row.nodeId}`,
        ...(row.folderId ? { folderId: row.folderId } : {}),
        chunkId: row.id,
        documentName: row.documentName,
        ...(row.location ? { location: row.location } : {}),
        excerpt: row.content.slice(0, 1200),
        ...(typeof row.charOffset === 'number' ? { charOffset: row.charOffset } : {}),
        ...(typeof row.charLength === 'number' ? { charLength: row.charLength } : {}),
        ...(typeof row.totalChars === 'number' ? { totalChars: row.totalChars } : {}),
        score: Number(normalizedScore.toFixed(4)),
        tableOnlyMetadata: row.tableOnlyMetadata === true,
        ...(row.node.sha256 ? { sha256: row.node.sha256 } : {}),
        retrievalMode,
      };
    });
    return { hits, retrievalMode, warnings };
  }

  /**
   * Resolve persistent handle (`asset:<space>:<nodeId>` or bare `<nodeId>`) for `table_inspect` / `table_exec` / `asset_read`.
   */
  async resolvePersistentHandle(handle: string): Promise<ResolvedAssetLocation | undefined> {
    let space: AssetSpace | undefined;
    let id = handle;
    if (handle.startsWith('asset:team:')) {
      space = 'team';
      id = handle.slice('asset:team:'.length);
    } else if (handle.startsWith('asset:my:')) {
      space = 'my';
      id = handle.slice('asset:my:'.length);
    } else if (handle.startsWith('sha256:')) {
      return undefined;
    }

    const candidates: AssetSpace[] = space ? [space] : ['team', 'my'];
    for (const sp of candidates) {
      const node = this.getNode(sp, id) ?? this.findNodeByAssetId(sp, id);
      if (!node || node.kind !== 'file' || !node.sha256) continue;
      if (!this.enableTabular && (node.category === 'table' || isTabularExtension(node.name, { enableTabular: true }))) continue;
      const cacheRoot = this.cacheRootFor(sp);
      const expectedKind = node.assetKind ?? extensionToKind(node.name, { enableTabular: this.enableTabular });
      let meta = await readDerivedMeta(cacheRoot, node.sha256, expectedKind);
      const origPath = this.objectPath(sp, node.sha256);
      if (!meta && existsSync(origPath)) {
        meta = await deriveAndCacheAsset({
          cacheRoot,
          sha256: node.sha256,
          name: node.name,
          bytes: new Uint8Array(await readFile(origPath)),
          enableTabular: this.enableTabular,
        });
      }
      if (!meta) return undefined;
      return {
        handle: `asset:${sp}:${node.id}`,
        sha256: node.sha256,
        name: node.name,
        ...(existsSync(origPath) ? { originalPath: origPath } : {}),
        meta,
        cacheRoot,
      };
    }
    return undefined;
  }
}
