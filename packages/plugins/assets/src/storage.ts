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
  deriveAndCacheAsset,
  normalizeSha256,
  readDerivedMarkdownSlice,
  readDerivedMeta,
  type DerivedAssetMeta,
} from 'workdsh-asset-core';
import {
  assetCategoryOf,
  extensionToKind,
  isSupportedAssetExtension,
  mediaTypeForFile,
  type AssetCategory,
  type AssetKind,
} from 'workdsh-asset-core/formats';
import { Bm25Index, chunkDocumentText } from './bm25.js';
import type { ResolvedAssetLocation } from './registry.js';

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
  readonly metadata?: Readonly<Record<string, string>>;
  readonly tableOnlyMetadata: boolean;
}

export interface AssetSearchHit {
  readonly space: AssetSpace;
  readonly nodeId: string;
  readonly folderId?: string;
  readonly chunkId: string;
  readonly documentName: string;
  readonly location?: string;
  readonly excerpt: string;
  readonly score: number;
  readonly tableOnlyMetadata: boolean;
  readonly sha256?: string;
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
}

/**
 * Unified storage engine implementing B5-001 A-tier semantics across `my` and `team`.
 */
export class UnifiedAssetService {
  readonly myRoot: string;
  readonly teamRoot: string;
  readonly cacheRoot: string;

  constructor(options: UnifiedAssetServiceOptions) {
    this.myRoot = resolve(options.myRoot);
    this.teamRoot = resolve(options.teamRoot);
    this.cacheRoot = resolve(options.cacheRoot);
  }

  spaceRoot(space: AssetSpace): string {
    return space === 'team' ? this.teamRoot : this.myRoot;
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

  private lockFile(space: AssetSpace, name = 'structure'): string {
    return join(this.spaceRoot(space), 'locks', `${name}.lock`);
  }

  private objectPath(space: AssetSpace, sha256: string): string {
    return join(this.spaceRoot(space), 'objects', sha256.slice(0, 2), sha256);
  }

  private chunksFile(space: AssetSpace, nodeId: string): string {
    return join(this.spaceRoot(space), 'chunks', `${nodeId}.json`);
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

  getNode(space: AssetSpace, nodeId: string): AssetNodeRecord | undefined {
    return this.readAllNodes(space).get(nodeId);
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
    // Re-index existing files inside the folder subtree when newly enabled.
    if (result.updated.knowledgeIndex?.enabled && !result.updated.knowledgeIndex.archived) {
      await this.reindexFolderSubtree(space, folderId);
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

    const category = node.category ?? assetCategoryOf(node.name) ?? 'document';
    if (category === 'media') {
      // Media originals are stored/previewed/downloaded only (no ASR/OCR/transcoding).
      return;
    }

    try {
      const objPath = this.objectPath(space, node.sha256);
      let meta = await readDerivedMeta(this.cacheRoot, node.sha256);
      if (!meta && existsSync(objPath)) {
        const bytes = new Uint8Array(await readFile(objPath));
        meta = await deriveAndCacheAsset({
          cacheRoot: this.cacheRoot,
          sha256: node.sha256,
          name: node.name,
          bytes,
        });
      }
      if (!meta || meta.status !== 'ready') {
        await this.patchNode(space, nodeId, {
          ingestStatus: 'failed',
          ingestWarning: meta?.errorMessage ?? '无法提取文本内容，原件已保留。',
        });
        return;
      }

      const metaText = node.metadata
        ? Object.entries(node.metadata).map(([k, v]) => `${k}: ${v}`).join('，')
        : '';
      const chunks: AssetChunkRecord[] = [];

      if (category === 'table' && meta.gridMeta) {
        // B5-001 / B5-002: table RAG strictly indexes metadata/sheet names/headers/description/sample ONLY.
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
      } else if (category === 'document') {
        const full = await readDerivedMarkdownSlice(this.cacheRoot, node.sha256, 0, Math.max(1000, meta.charCount ?? 1_000_000));
        const textChunks = chunkDocumentText(full.content, {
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
            metadata: node.metadata,
            tableOnlyMetadata: false,
          });
        }
      }

      writeAtomicSync(this.chunksFile(space, nodeId), JSON.stringify(chunks, null, 2));
      await this.patchNode(space, nodeId, {
        ingestStatus: 'ready',
        ingestWarning: meta.warnings.length ? meta.warnings.join('；') : undefined,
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
    if (!isSupportedAssetExtension(name)) {
      throw new Error(`ASSET_UNSUPPORTED_FORMAT: 不支持的文件格式（${name}）。`);
    }
    if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new Error(`ASSET_FILE_SIZE: 文件为空或超过 ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MiB 上限。`);
    }

    const category = assetCategoryOf(name) ?? 'document';
    const assetKind = extensionToKind(name) ?? 'text';
    const mediaType = input.mediaType || mediaTypeForFile(name);
    const sha256 = input.sha256 ? normalizeSha256(input.sha256) : createHash('sha256').update(input.bytes).digest('hex');

    // Store verbatim original content-addressed (zero duplicate bytes within space).
    const dest = this.objectPath(space, sha256);
    if (!existsSync(dest)) writeAtomicSync(dest, input.bytes);

    // Derive once into shared sha256 cache (reused across spaces & session attachments).
    let derived: DerivedAssetMeta | undefined = input.skipDeriveIfCached
      ? await readDerivedMeta(this.cacheRoot, sha256)
      : undefined;
    if (!derived) {
      derived = await deriveAndCacheAsset({
        cacheRoot: this.cacheRoot,
        sha256,
        name,
        bytes: input.bytes,
      });
    }

    const { record, nodes, shouldIndex } = await withFileLock(this.lockFile(space), () => {
      const map = this.readAllNodes(space);
      if (input.parentId && (!map.has(input.parentId) || map.get(input.parentId)?.kind !== 'folder')) {
        throw new Error('ASSET_NOT_FOUND: 目标文件夹不存在。');
      }
      const idxScope = this.resolveEffectiveIndexConfig(map, input.parentId);
      if (idxScope) {
        // Required metadata check
        for (const key of idxScope.config.metadataRequired) {
          if (!input.metadata?.[key]?.trim()) {
            throw new Error(`ASSET_METADATA_MISSING: 缺少必填元数据键「${key}」。`);
          }
        }
        // Dedup policy
        if (idxScope.config.dedup === 'sha256') {
          const dup = [...map.values()].find(
            (n) => n.kind === 'file' && n.status !== 'archived' && this.isDescendantOrSelf(map, n.parentId, idxScope.folderId) && n.sha256 === sha256,
          );
          if (dup) throw new Error(`ASSET_DUPLICATE: 目录知识索引已存在相同内容文件「${dup.name}」。`);
        } else if (idxScope.config.dedup === 'name+size') {
          const dup = [...map.values()].find(
            (n) => n.kind === 'file' && n.status !== 'archived' && this.isDescendantOrSelf(map, n.parentId, idxScope.folderId) && n.name === name && n.byteLength === input.bytes.byteLength,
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
        byteLength: input.bytes.byteLength,
        status: 'active',
        ingestStatus: idxScope ? 'pending' : derived?.status === 'ready' ? 'ready' : 'failed',
        ...(derived?.status !== 'ready' && derived?.errorMessage ? { ingestWarning: derived.errorMessage } : {}),
        createdAt: now,
        updatedAt: now,
      };
      map.set(id, rec);
      this.writeAllNodes(space, map);
      return { record: rec, nodes: map, shouldIndex: Boolean(idxScope) };
    });

    if (shouldIndex) {
      await this.indexFileNode(space, record.id);
      const refreshed = this.readAllNodes(space);
      const updated = refreshed.get(record.id) ?? record;
      return this.toTreeEntry(updated, refreshed);
    }
    return this.toTreeEntry(record, nodes);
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
    return withFileLock(this.lockFile(space), () => {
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
      return this.toTreeEntry(updated, nodes);
    });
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
        const cf = this.chunksFile(space, id);
        if (existsSync(cf)) {
          try { unlinkSync(cf); } catch { /* ignore */ }
        }
      }
      this.writeAllNodes(space, nodes);
    });
  }

  async setAssetStatus(space: AssetSpace, nodeIdOrAssetId: string, status: 'active' | 'disabled') {
    return withFileLock(this.lockFile(space), () => {
      const nodes = this.readAllNodes(space);
      const node = nodes.get(nodeIdOrAssetId) ?? [...nodes.values()].find((n) => n.assetId === nodeIdOrAssetId);
      if (!node) throw new Error('ASSET_NOT_FOUND: 资产不存在。');
      const updated = { ...node, status, updatedAt: new Date().toISOString() };
      nodes.set(node.id, updated);
      this.writeAllNodes(space, nodes);
      return this.toTreeEntry(updated, nodes);
    });
  }

  async readOriginalBytes(space: AssetSpace, nodeIdOrAssetId: string): Promise<{ node: AssetNodeRecord; bytes: Uint8Array }> {
    const node = this.getNode(space, nodeIdOrAssetId) ?? this.findNodeByAssetId(space, nodeIdOrAssetId);
    if (!node || node.kind !== 'file') throw new Error('ASSET_NOT_FOUND: 资产不存在。');
    if (node.missingOriginal || !node.sha256) throw new Error('ASSET_ORIGINAL_MISSING: 该资产原件缺失，请重新上传。');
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
    if (!node || node.kind !== 'file' || !node.sha256) throw new Error('ASSET_NOT_FOUND: 资产不存在。');
    const slice = await readDerivedMarkdownSlice(this.cacheRoot, node.sha256, offset, limit);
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
      if (!node || node.kind !== 'file') throw new Error('ASSET_NOT_FOUND: 资产不存在。');
      if (node.revisionId !== input.expectedRevisionId) {
        throw new Error('ASSET_BASE_REVISION_CONFLICT: 资产已有新版本，请刷新后重试。');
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
    await deriveAndCacheAsset({ cacheRoot: this.cacheRoot, sha256, name: updated.name, bytes: input.bytes });
    if (this.resolveEffectiveIndexConfig(nodes, updated.parentId)) {
      await this.indexFileNode(space, updated.id);
    }
    return this.toTreeEntry(updated, nodes);
  }

  async createDraft(space: AssetSpace, assetId: string, baseRevisionId?: string): Promise<AssetDraftRecord> {
    const node = this.getNode(space, assetId) ?? this.findNodeByAssetId(space, assetId);
    if (!node || node.kind !== 'file') throw new Error('ASSET_NOT_FOUND: 资产不存在。');
    const text = node.sha256 ? (await readDerivedMarkdownSlice(this.cacheRoot, node.sha256, 0, 200_000)).content : '';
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

  taskSelection(sessionId: string): Array<{ space: AssetSpace; nodeId: string }> {
    const mySel = readJsonSafe<Record<string, string[]>>(this.selectionsFile('my'), {})[sessionId] ?? [];
    const teamSel = readJsonSafe<Record<string, string[]>>(this.selectionsFile('team'), {})[sessionId] ?? [];
    return [
      ...mySel.map((nodeId) => ({ space: 'my' as const, nodeId })),
      ...teamSel.map((nodeId) => ({ space: 'team' as const, nodeId })),
    ];
  }

  async setTaskSelection(sessionId: string, nodeIds: readonly string[], space?: AssetSpace): Promise<void> {
    if (space) {
      await withFileLock(this.lockFile(space, 'selections'), () => {
        const all = readJsonSafe<Record<string, string[]>>(this.selectionsFile(space), {});
        all[sessionId] = [...new Set(nodeIds)];
        writeAtomicSync(this.selectionsFile(space), JSON.stringify(all, null, 2));
      });
      return;
    }
    // Split automatically across `my` / `team` by node membership.
    const myNodes = this.readAllNodes('my');
    const teamNodes = this.readAllNodes('team');
    const myIds = nodeIds.filter((id) => myNodes.has(id));
    const teamIds = nodeIds.filter((id) => teamNodes.has(id));
    await Promise.all([
      this.setTaskSelection(sessionId, myIds, 'my'),
      this.setTaskSelection(sessionId, teamIds, 'team'),
    ]);
  }

  /**
   * Search indexed chunks across `my` and/or `team` using deterministic Okapi BM25.
   * Table chunks contain metadata/sheet/headers/description/sample ONLY.
   */
  search(input: {
    readonly query: string;
    readonly space?: AssetSpace;
    readonly folderId?: string;
    readonly topK?: number;
    readonly metadata?: Readonly<Record<string, string>>;
  }): AssetSearchHit[] {
    const query = input.query.trim();
    if (!query) return [];
    const spaces: AssetSpace[] = input.space ? [input.space] : ['team', 'my'];
    const limit = Math.max(1, Math.min(50, Math.floor(input.topK ?? 8)));
    const allChunks: Array<AssetChunkRecord & { node?: AssetNodeRecord }> = [];

    for (const sp of spaces) {
      const nodes = this.readAllNodes(sp);
      for (const node of nodes.values()) {
        if (node.kind !== 'file' || node.status !== 'active') continue;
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
          allChunks.push({ ...row, space: sp, node });
        }
      }
    }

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
        ...(row.folderId ? { folderId: row.folderId } : {}),
        chunkId: row.id,
        documentName: row.documentName,
        ...(row.location ? { location: row.location } : {}),
        excerpt: row.content.slice(0, 1200),
        score: Number((h.score / maxScore).toFixed(4)),
        tableOnlyMetadata: row.tableOnlyMetadata === true,
        ...(row.node?.sha256 ? { sha256: row.node.sha256 } : {}),
      };
    });
  }

  /**
   * Resolve persistent handle (`asset:<space>:<nodeId>` or bare `<nodeId>`) for `table_inspect` / `table_exec`.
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
      let meta = await readDerivedMeta(this.cacheRoot, node.sha256);
      const origPath = this.objectPath(sp, node.sha256);
      if (!meta && existsSync(origPath)) {
        meta = await deriveAndCacheAsset({
          cacheRoot: this.cacheRoot,
          sha256: node.sha256,
          name: node.name,
          bytes: new Uint8Array(await readFile(origPath)),
        });
      }
      if (!meta) return undefined;
      return {
        handle: `asset:${sp}:${node.id}`,
        sha256: node.sha256,
        name: node.name,
        ...(existsSync(origPath) ? { originalPath: origPath } : {}),
        meta,
        cacheRoot: this.cacheRoot,
      };
    }
    return undefined;
  }
}
