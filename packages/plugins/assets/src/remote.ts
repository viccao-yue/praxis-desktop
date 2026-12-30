/**
 * Unified HTTP Bridge for `workdsh-plugin-assets`:
 *   - `POST /api/workdsh-assets`: `{ endpoint, payload }` -> `{ ok, value | error }`
 *   - `GET  /api/workdsh-assets-file?space=<my|team>&nodeId=<id>[&download=1]`:
 *       browser-native preview/download stream for documents, tables, images, audio, and video
 *   - `GET  /api/workdsh-assets-export?name=<file>`:
 *       download `.xlsx` artifacts produced by `table_exec`'s `emitTable(...)`
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import {
  OCR_PRIORITY_MANUAL,
  copyDerivedCacheEntry,
  deriveAndCacheAsset,
  hasDerivedText,
  markdownToDocxBytes,
  readDerivedMarkdownFull,
  readDerivedMeta,
  sha256Hex,
  type OcrRuntimeOptions,
} from 'workdsh-asset-core';
import { isOcrDerivableExtension, mediaTypeForFile } from 'workdsh-asset-core/formats';
import { resolveExportsDir, type HandleRegistry } from './registry.js';
import type { TurnCitationStore } from './citation-compiler.js';
import type { OcrGateway } from './ocr-client.js';
import { ocrStatusToHistoryStatus, type OcrHistorySource, type OcrHistoryStore } from './ocr-history.js';
import type { AssetActor, AssetSpace, UnifiedAssetService } from './storage.js';

export const ASSETS_API_PATH = '/api/workdsh-assets';
export const ASSETS_FILE_PATH = '/api/workdsh-assets-file';
export const ASSETS_EXPORT_PATH = '/api/workdsh-assets-export';

interface ConnectionHandleLike {
  fetch: {
    register(route: {
      path: string;
      methods: string[];
      requestBody?: 'buffered' | 'none';
      fetch: (request: Request) => Promise<Response> | Response;
    }): () => void;
  };
}

interface IdentityServiceLike {
  resolve(input?: unknown, signal?: AbortSignal): Promise<{ principalId: string; organizationId: string }>;
}

const ok = <T>(value: T) => ({ ok: true as const, value });
const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message, details: {} } });
const asSpace = (value: unknown): AssetSpace => (value === 'team' ? 'team' : 'my');
const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

async function resolveActor(ctx: Context, signal?: AbortSignal): Promise<AssetActor> {
  const identity = ctx.get('workdshIdentity') as IdentityServiceLike | undefined;
  if (identity && typeof identity.resolve === 'function') {
    try {
      const resolved = await identity.resolve(undefined, signal);
      return { principalId: resolved.principalId, organizationId: resolved.organizationId };
    } catch {
      // Single-user / test fallback
    }
  }
  return { principalId: 'local', organizationId: 'local' };
}

function errorCodeOf(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  const colon = msg.indexOf(':');
  return colon > 0 && /^ASSET_[A-Z_]+$/.test(msg.slice(0, colon)) ? msg.slice(0, colon) : 'ASSET_INTERNAL';
}

export function registerAssetsRemote(
  ctx: Context,
  service: UnifiedAssetService,
  registry: HandleRegistry,
  citationStore: TurnCitationStore,
  ocrGateway?: OcrGateway,
  ocrHistory?: OcrHistoryStore,
): void {
  const connection = ctx.get('connection') as ConnectionHandleLike | undefined;
  if (!connection?.fetch?.register) return;

  const unregisterRpc = connection.fetch.register({
    path: ASSETS_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = asRecord(await request.json());
        const endpoint = String(body.endpoint ?? '');
        const payload = asRecord(body.payload);
        const actor = await resolveActor(ctx, request.signal);
        const space = asSpace(payload.space);

        if (endpoint === 'space') {
          return Response.json(ok({
            myRoot: service.myRoot,
            teamRoot: service.teamRoot,
            cacheRoot: service.cacheRoot,
            principalId: actor.principalId,
            organizationId: actor.organizationId,
          }));
        }

        if (endpoint === 'list') {
          const parentId = typeof payload.parentId === 'string' && payload.parentId ? payload.parentId : undefined;
          return Response.json(ok(service.list(space, parentId)));
        }

        if (endpoint === 'list-all') {
          return Response.json(ok(service.listAllEntries(space)));
        }

        if (endpoint === 'get-node' && typeof payload.nodeId === 'string') {
          return Response.json(ok(service.getTreeEntry(space, payload.nodeId)));
        }

        if (service.enableTabular && endpoint === 'table-preview' && typeof payload.nodeId === 'string') {
          return Response.json(ok(await service.readTablePreview(space, payload.nodeId)));
        }

        if (endpoint === 'create-folder' && typeof payload.name === 'string') {
          const parentId = typeof payload.parentId === 'string' && payload.parentId ? payload.parentId : undefined;
          const knowledgeIndex = payload.knowledgeIndex ? asRecord(payload.knowledgeIndex) : undefined;
          return Response.json(ok(await service.createFolder(actor, space, payload.name, parentId, knowledgeIndex)));
        }

        if (endpoint === 'update-folder-index' && typeof payload.folderId === 'string') {
          const patch = asRecord(payload.knowledgeIndex ?? payload.patch);
          return Response.json(ok(await service.updateFolderIndex(space, payload.folderId, patch)));
        }

        if ((endpoint === 'upload' || endpoint === 'import') && typeof payload.name === 'string' && typeof payload.base64 === 'string') {
          const bytes = new Uint8Array(Buffer.from(payload.base64, 'base64'));
          const parentId = typeof payload.parentId === 'string' && payload.parentId ? payload.parentId : undefined;
          const metadata = payload.metadata && typeof payload.metadata === 'object'
            ? Object.fromEntries(Object.entries(payload.metadata as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
            : undefined;
          return Response.json(ok(await service.uploadFile(actor, space, {
            name: payload.name,
            bytes,
            parentId,
            mediaType: typeof payload.mediaType === 'string' ? payload.mediaType : undefined,
            metadata,
            description: typeof payload.description === 'string' ? payload.description : undefined,
          })));
        }

        if (endpoint === 'promote-attachment' && typeof payload.handle === 'string') {
          const loc = await registry.resolve(payload.handle, request.signal);
          if (!loc) return Response.json(fail('ASSET_NOT_FOUND', '未找到可沉淀的会话附件。'), { status: 404 });
          const parentId = typeof payload.parentId === 'string' && payload.parentId ? payload.parentId : undefined;
          const metadata = payload.metadata && typeof payload.metadata === 'object'
            ? Object.fromEntries(Object.entries(payload.metadata as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
            : undefined;
          return Response.json(ok(await service.promoteAttachment(actor, {
            sha256: loc.sha256,
            name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : loc.name,
            originalPath: loc.originalPath,
            space,
            parentId,
            metadata,
            description: typeof payload.description === 'string' ? payload.description : undefined,
          })));
        }

        if (endpoint === 'rename' && typeof payload.nodeId === 'string' && typeof payload.name === 'string') {
          return Response.json(ok(await service.rename(space, payload.nodeId, payload.name)));
        }

        if (endpoint === 'move' && typeof payload.nodeId === 'string') {
          const parentId = typeof payload.parentId === 'string' && payload.parentId ? payload.parentId : undefined;
          return Response.json(ok(await service.move(space, payload.nodeId, parentId)));
        }

        if (endpoint === 'remove' && typeof payload.nodeId === 'string') {
          await service.remove(space, payload.nodeId);
          return Response.json(ok({ removed: true }));
        }

        if (endpoint === 'set-asset-status' && typeof payload.assetId === 'string' && (payload.status === 'active' || payload.status === 'disabled')) {
          return Response.json(ok(await service.setAssetStatus(space, payload.assetId, payload.status)));
        }

        if (endpoint === 'search' && typeof payload.query === 'string') {
          const filterSpace = payload.space === 'my' || payload.space === 'team' ? payload.space : undefined;
          const folderId = typeof payload.folderId === 'string' && payload.folderId ? payload.folderId : undefined;
          const topK = typeof payload.topK === 'number' ? payload.topK : undefined;
          const metadata = payload.metadata && typeof payload.metadata === 'object'
            ? Object.fromEntries(Object.entries(payload.metadata as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
            : undefined;
          const res = await service.searchHybrid({ query: payload.query, space: filterSpace, folderId, topK, metadata }, request.signal);
          return Response.json(ok(res.hits));
        }

        if (endpoint === 'search-detail' && typeof payload.query === 'string') {
          const filterSpace = payload.space === 'my' || payload.space === 'team' ? payload.space : undefined;
          const folderId = typeof payload.folderId === 'string' && payload.folderId ? payload.folderId : undefined;
          const topK = typeof payload.topK === 'number' ? payload.topK : undefined;
          const metadata = payload.metadata && typeof payload.metadata === 'object'
            ? Object.fromEntries(Object.entries(payload.metadata as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
            : undefined;
          const res = await service.searchHybrid({ query: payload.query, space: filterSpace, folderId, topK, metadata }, request.signal);
          return Response.json(ok(res));
        }

        if (endpoint === 'get-retrieval-config') {
          return Response.json(ok(service.getRetrievalConfig()));
        }

        if (endpoint === 'set-retrieval-config') {
          const next = await service.setRetrievalConfig({
            ...(payload.embedding && typeof payload.embedding === 'object' ? { embedding: payload.embedding as any } : {}),
            ...(payload.rerank && typeof payload.rerank === 'object' ? { rerank: payload.rerank as any } : {}),
            ...(typeof payload.rrfK === 'number' ? { rrfK: payload.rrfK } : {}),
          });
          return Response.json(ok(next));
        }

        if (endpoint === 'rebuild-folder-index' && typeof payload.folderId === 'string') {
          await service.reindexFolderSubtree(space, payload.folderId);
          return Response.json(ok({ rebuilt: true }));
        }

        if (endpoint === 'read-text' && typeof payload.assetId === 'string') {
          const offset = typeof payload.offset === 'number' ? payload.offset : 0;
          const limit = typeof payload.limit === 'number' ? payload.limit : 64_000;
          const res = await service.readDerivedText(space, payload.assetId, offset, limit);
          return Response.json(ok({ content: res.content, totalChars: res.totalChars, hasMore: res.hasMore, nextOffset: res.nextOffset }));
        }

        if (endpoint === 'read-original' && typeof payload.assetId === 'string') {
          const sp: AssetSpace = payload.space === 'team'
            ? 'team'
            : service.getNode('my', payload.assetId) || service.findNodeByAssetId('my', payload.assetId)
              ? 'my'
              : 'team';
          const { node, bytes } = await service.readOriginalBytes(sp, payload.assetId);
          return Response.json(ok({
            name: node.name,
            mediaType: node.mediaType ?? mediaTypeForFile(node.name),
            base64: Buffer.from(bytes).toString('base64'),
          }));
        }

        if (endpoint === 'original-file-path' && typeof payload.assetId === 'string') {
          const sp: AssetSpace = payload.space === 'team'
            ? 'team'
            : service.originalFilePath('my', payload.assetId)
              ? 'my'
              : 'team';
          const filePath = service.originalFilePath(sp, payload.assetId);
          if (!filePath) return Response.json(fail('ASSET_ORIGINAL_MISSING', '原件不存在。'), { status: 404 });
          return Response.json(ok({ path: filePath }));
        }

        if (endpoint === 'save-original-revision' && typeof payload.assetId === 'string' && typeof payload.expectedRevisionId === 'string' && typeof payload.base64 === 'string') {
          const bytes = new Uint8Array(Buffer.from(payload.base64, 'base64'));
          return Response.json(ok(await service.saveOriginalRevision(space, {
            assetId: payload.assetId,
            expectedRevisionId: payload.expectedRevisionId,
            bytes,
          })));
        }

        if (endpoint === 'create-draft' && typeof payload.assetId === 'string') {
          return Response.json(ok(await service.createDraft(space, payload.assetId, typeof payload.baseRevisionId === 'string' ? payload.baseRevisionId : undefined)));
        }

        if (endpoint === 'update-draft' && typeof payload.draftId === 'string' && typeof payload.content === 'string' && typeof payload.expectedRevision === 'string') {
          return Response.json(ok(await service.updateDraft(space, payload.draftId, payload.content, payload.expectedRevision)));
        }

        if (endpoint === 'publish-draft' && typeof payload.draftId === 'string' && typeof payload.expectedRevision === 'string') {
          return Response.json(ok(await service.publishDraft(space, payload.draftId, payload.expectedRevision)));
        }

        if (endpoint === 'task-selection' && typeof payload.sessionId === 'string') {
          return Response.json(ok(service.taskSelection(payload.sessionId)));
        }

        if (endpoint === 'task-selection-detail' && typeof payload.sessionId === 'string') {
          return Response.json(ok({
            explicit: service.hasExplicitTaskSelection(payload.sessionId),
            items: service.taskSelectionDetails(payload.sessionId),
          }));
        }

        if (endpoint === 'set-task-selection' && typeof payload.sessionId === 'string') {
          if (Array.isArray(payload.refs)) {
            const items = await service.setTaskSelectionRefs(payload.sessionId, payload.refs as any);
            return Response.json(ok(items));
          }
          if (Array.isArray(payload.nodeIds)) {
            const nodeIds = payload.nodeIds.map(String);
            const filterSpace = payload.space === 'my' || payload.space === 'team' ? payload.space : undefined;
            await service.setTaskSelection(payload.sessionId, nodeIds, filterSpace);
            return Response.json(ok(service.taskSelectionDetails(payload.sessionId)));
          }
        }

        if (endpoint === 'default-selection') {
          return Response.json(ok(service.getDefaultSelectionDetails()));
        }

        if (endpoint === 'set-default-selection' && Array.isArray(payload.refs)) {
          return Response.json(ok(await service.setDefaultSelection(payload.refs as any)));
        }

        if (endpoint === 'apply-defaults-if-unset' && typeof payload.sessionId === 'string') {
          return Response.json(ok(await service.applyDefaultSelectionIfUnset(payload.sessionId)));
        }

        if (endpoint === 'citations.listSession' && typeof payload.session_id === 'string' && payload.session_id.trim()) {
          return Response.json(ok({ turns: citationStore.listSession(payload.session_id) }));
        }

        // =====================================================================
        // M9 OCR Center & Active Progress endpoints (B7-002 / B7-003)
        // =====================================================================
        if (endpoint === 'ocr-status') {
          const status = ocrGateway ? await ocrGateway.getStatus(payload.refresh === true) : null;
          const sessionId = typeof payload.sessionId === 'string' && payload.sessionId ? payload.sessionId : undefined;
          return Response.json(ok({
            status,
            activeJobs: ocrGateway ? ocrGateway.listActiveJobs(sessionId) : [],
          }));
        }

        if (endpoint === 'ocr-active') {
          const sessionId = typeof payload.sessionId === 'string' && payload.sessionId ? payload.sessionId : undefined;
          return Response.json(ok({
            activeJobs: ocrGateway ? ocrGateway.listActiveJobs(sessionId) : [],
          }));
        }

        if (endpoint === 'ocr-history') {
          const source = payload.source === 'chat' || payload.source === 'assets' || payload.source === 'standalone'
            ? (payload.source as OcrHistorySource)
            : undefined;
          const status = typeof payload.status === 'string' && ['queued', 'running', 'ready', 'no_text', 'failed'].includes(payload.status)
            ? (payload.status as any)
            : undefined;
          const query = typeof payload.query === 'string' ? payload.query : undefined;
          const limit = typeof payload.limit === 'number' ? payload.limit : 200;
          return Response.json(ok({
            items: ocrHistory ? ocrHistory.list({ source, status, query, limit }) : [],
          }));
        }

        if (endpoint === 'ocr-history-detail' && typeof payload.historyId === 'string') {
          const item = ocrHistory?.get(payload.historyId);
          if (!item) return Response.json(fail('ASSET_NOT_FOUND', '未找到该 OCR 识别记录。'), { status: 404 });
          const meta = await readDerivedMeta(item.cacheRoot, item.sha256, item.kind);
          let markdown = '';
          if (meta && hasDerivedText(meta)) {
            markdown = await readDerivedMarkdownFull(item.cacheRoot, item.sha256, 4_000_000, item.kind).catch(() => '');
          }
          const hasOriginal = Boolean(
            (item.originalPath && existsSync(item.originalPath)) ||
            (item.space && item.nodeId && service.originalFilePath(item.space, item.nodeId)),
          );
          return Response.json(ok({ item, meta, markdown, hasOriginal }));
        }

        if (endpoint === 'ocr-standalone' && typeof payload.name === 'string' && typeof payload.base64 === 'string') {
          if (!ocrGateway || !ocrHistory) {
            return Response.json(fail('ASSET_OCR_UNAVAILABLE', '离线 OCR 服务未初始化。'), { status: 503 });
          }
          const gwStatus = await ocrGateway.getStatus(true);
          if (!gwStatus.configured) {
            return Response.json(fail('ASSET_OCR_UNAVAILABLE', '组织尚未在管理后台配置离线 OCR 服务，请联系管理员在「组织管理 → 文档解析 / OCR」中填写服务地址。'), { status: 503 });
          }
          const fileName = payload.name.trim();
          if (!isOcrDerivableExtension(fileName)) {
            return Response.json(fail('ASSET_OCR_UNSUPPORTED', `暂不支持独立 OCR 的文件类型（${fileName}），请上传 PDF 或 PNG/JPG/WebP 图片。`), { status: 400 });
          }
          const bytes = new Uint8Array(Buffer.from(payload.base64, 'base64'));
          if (bytes.byteLength === 0) {
            return Response.json(fail('ASSET_FILE_SIZE', '上传文件为空。'), { status: 400 });
          }
          const hex = sha256Hex(bytes);
          const kind: 'pdf' | 'image' = /\.pdf$/i.test(fileName) ? 'pdf' : 'image';
          const origPath = ocrHistory.storeStandaloneOriginal(hex, bytes);
          const opts = payload.options && typeof payload.options === 'object'
            ? (payload.options as Partial<OcrRuntimeOptions>)
            : undefined;
          const entry = ocrHistory.record({
            sha256: hex,
            kind,
            fileName,
            mediaType: mediaTypeForFile(fileName),
            bytes: bytes.byteLength,
            source: 'standalone',
            trigger: 'manual',
            originalPath: origPath,
            cacheRoot: service.cacheRoot,
            status: 'running',
            extractedChars: 0,
            options: opts,
          });
          try {
            const meta = await deriveAndCacheAsset({
              cacheRoot: service.cacheRoot,
              sha256: hex,
              name: fileName,
              bytes,
              signal: request.signal,
              forceOcr: true,
              ocrOptions: opts,
              ocrFingerprint: gwStatus.fingerprint,
              ocrPriority: OCR_PRIORITY_MANUAL,
              ocrRunner: (req) => ocrGateway.runOcr({ ...req, source: 'standalone' }),
            });
            const updated = ocrHistory.update(entry.id, {
              status: ocrStatusToHistoryStatus(meta.ocrStatus),
              visualClass: meta.visualClass,
              parserEngine: meta.parserEngine,
              pageCount: meta.pageCount,
              extractedChars: meta.charCount ?? 0,
              durationMs: meta.ocrDurationMs,
              errorMessage: meta.errorMessage,
              warnings: meta.warnings,
            }) ?? entry;
            const markdown = hasDerivedText(meta)
              ? await readDerivedMarkdownFull(service.cacheRoot, hex, 4_000_000, kind).catch(() => '')
              : '';
            return Response.json(ok({ item: updated, meta, markdown }));
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ocrHistory.update(entry.id, { status: 'failed', errorMessage: msg });
            return Response.json(fail('ASSET_OCR_FAILED', msg), { status: 502 });
          }
        }

        if (endpoint === 'ocr-rerun') {
          const opts = payload.options && typeof payload.options === 'object'
            ? (payload.options as Partial<OcrRuntimeOptions>)
            : undefined;
          if (typeof payload.nodeId === 'string' && payload.nodeId) {
            const res = await service.rerunAssetOcr(space, payload.nodeId, opts, request.signal);
            const markdown = hasDerivedText(res.meta)
              ? await readDerivedMarkdownFull(service.cacheRootFor(space), res.meta.sha256, 4_000_000, res.meta.kind).catch(() => '')
              : '';
            return Response.json(ok({ ...res, markdown }));
          }
          if (typeof payload.historyId === 'string' && ocrHistory && ocrGateway) {
            const item = ocrHistory.get(payload.historyId);
            if (!item) return Response.json(fail('ASSET_NOT_FOUND', '未找到 OCR 历史记录。'), { status: 404 });
            if (item.space && item.nodeId) {
              const res = await service.rerunAssetOcr(item.space, item.nodeId, opts, request.signal);
              const markdown = hasDerivedText(res.meta)
                ? await readDerivedMarkdownFull(service.cacheRootFor(item.space), res.meta.sha256, 4_000_000, res.meta.kind).catch(() => '')
                : '';
              return Response.json(ok({ item: ocrHistory.get(res.historyId ?? item.id) ?? item, meta: res.meta, markdown }));
            }
            if (!item.originalPath || !existsSync(item.originalPath)) {
              return Response.json(fail('ASSET_ORIGINAL_MISSING', '原件文件不存在，无法重新识别。'), { status: 404 });
            }
            const gwStatus = await ocrGateway.getStatus(true);
            if (!gwStatus.configured) {
              return Response.json(fail('ASSET_OCR_UNAVAILABLE', '组织尚未配置离线 OCR 服务。'), { status: 503 });
            }
            const bytes = new Uint8Array(await readFile(item.originalPath));
            ocrHistory.update(item.id, { status: 'running', options: opts });
            try {
              const meta = await deriveAndCacheAsset({
                cacheRoot: item.cacheRoot,
                sha256: item.sha256,
                name: item.fileName,
                bytes,
                signal: request.signal,
                forceOcr: true,
                ocrOptions: opts,
                ocrFingerprint: gwStatus.fingerprint,
                ocrPriority: OCR_PRIORITY_MANUAL,
                ocrRunner: (req) => ocrGateway.runOcr({ ...req, source: item.source }),
              });
              const updated = ocrHistory.update(item.id, {
                trigger: 'rerun',
                status: ocrStatusToHistoryStatus(meta.ocrStatus),
                visualClass: meta.visualClass,
                parserEngine: meta.parserEngine,
                pageCount: meta.pageCount,
                extractedChars: meta.charCount ?? 0,
                durationMs: meta.ocrDurationMs,
                errorMessage: meta.errorMessage,
                warnings: meta.warnings,
              }) ?? item;
              const markdown = hasDerivedText(meta)
                ? await readDerivedMarkdownFull(item.cacheRoot, item.sha256, 4_000_000, item.kind).catch(() => '')
                : '';
              return Response.json(ok({ item: updated, meta, markdown }));
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              ocrHistory.update(item.id, { status: 'failed', errorMessage: msg });
              return Response.json(fail('ASSET_OCR_FAILED', msg), { status: 502 });
            }
          }
          return Response.json(fail('ASSET_INVALID_REQUEST', '缺少 nodeId 或 historyId。'), { status: 400 });
        }

        if (endpoint === 'ocr-promote' && typeof payload.historyId === 'string') {
          const item = ocrHistory?.get(payload.historyId);
          if (!item) return Response.json(fail('ASSET_NOT_FOUND', '未找到该 OCR 识别记录。'), { status: 404 });
          const origPath = item.originalPath && existsSync(item.originalPath)
            ? item.originalPath
            : item.space && item.nodeId
              ? service.originalFilePath(item.space, item.nodeId)
              : undefined;
          if (!origPath || !existsSync(origPath)) {
            return Response.json(fail('ASSET_ORIGINAL_MISSING', '原件不可访问，无法沉淀到资料与知识库。'), { status: 404 });
          }
          const targetCache = service.cacheRootFor(space);
          if (item.cacheRoot !== targetCache) {
            await copyDerivedCacheEntry({
              sourceCacheRoot: item.cacheRoot,
              targetCacheRoot: targetCache,
              sha256: item.sha256,
              kind: item.kind,
            }).catch(() => {});
          }
          const parentId = typeof payload.parentId === 'string' && payload.parentId ? payload.parentId : undefined;
          const promoted = await service.promoteAttachment(actor, {
            sha256: item.sha256,
            name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : item.fileName,
            originalPath: origPath,
            space,
            parentId,
          });
          ocrHistory?.update(item.id, {
            space,
            nodeId: promoted.id,
            assetHandle: `asset:${space}:${promoted.id}`,
          });
          return Response.json(ok(promoted));
        }

        if (endpoint === 'ocr-delete-history' && typeof payload.historyId === 'string') {
          return Response.json(ok({ removed: ocrHistory ? ocrHistory.remove(payload.historyId) : false }));
        }

        if (endpoint === 'ocr-export-docx') {
          let title = 'OCR识别结果';
          let markdown = '';
          if (typeof payload.historyId === 'string' && ocrHistory) {
            const item = ocrHistory.get(payload.historyId);
            if (!item) return Response.json(fail('ASSET_NOT_FOUND', '未找到 OCR 历史记录。'), { status: 404 });
            title = item.fileName.replace(/\.[^.]+$/, '');
            markdown = await readDerivedMarkdownFull(item.cacheRoot, item.sha256, 4_000_000, item.kind).catch(() => '');
          } else if (typeof payload.nodeId === 'string') {
            const res = await service.readDerivedText(space, payload.nodeId, 0, 64_000);
            title = res.node.name.replace(/\.[^.]+$/, '');
            markdown = await readDerivedMarkdownFull(service.cacheRootFor(space), res.node.sha256!, 4_000_000, res.node.assetKind).catch(() => res.content);
          } else if (typeof payload.markdown === 'string') {
            markdown = payload.markdown;
            if (typeof payload.title === 'string' && payload.title.trim()) title = payload.title.trim();
          }
          const bytes = await markdownToDocxBytes(markdown, { title });
          return Response.json(ok({
            fileName: `${title}.docx`,
            mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            base64: Buffer.from(bytes).toString('base64'),
          }));
        }

        return Response.json(fail('ASSET_INVALID_REQUEST', `未知资料接口：${endpoint}`), { status: 400 });
      } catch (error) {
        const code = errorCodeOf(error);
        const status = code === 'ASSET_NOT_FOUND' || code === 'ASSET_ORIGINAL_MISSING'
          ? 404
          : code === 'ASSET_BASE_REVISION_CONFLICT' || code === 'ASSET_REVISION_CONFLICT' || code === 'ASSET_NAME_CONFLICT' || code === 'ASSET_DUPLICATE'
            ? 409
            : code === 'ASSET_INTERNAL'
              ? 500
              : 400;
        return Response.json(fail(code, error instanceof Error ? error.message : String(error)), { status });
      }
    },
  });

  // Stream originals for native browser media preview (<img> / <audio> / <video>) & direct download.
  const unregisterFile = connection.fetch.register({
    path: ASSETS_FILE_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url, 'http://127.0.0.1');
        const ocrId = url.searchParams.get('ocrId') ?? '';
        const space = asSpace(url.searchParams.get('space'));
        const nodeId = url.searchParams.get('nodeId') ?? '';
        const download = url.searchParams.get('download') === '1';

        let fileName: string;
        let contentType: string;
        let bytes: Uint8Array;
        if (ocrId && ocrHistory) {
          const item = ocrHistory.get(ocrId);
          if (!item) return new Response('OCR entry not found', { status: 404 });
          if (item.originalPath && existsSync(item.originalPath)) {
            bytes = new Uint8Array(await readFile(item.originalPath));
            fileName = item.fileName;
            contentType = item.mediaType || mediaTypeForFile(item.fileName);
          } else if (item.space && item.nodeId) {
            const loaded = await service.readOriginalBytes(item.space, item.nodeId);
            bytes = loaded.bytes;
            fileName = loaded.node.name;
            contentType = loaded.node.mediaType ?? mediaTypeForFile(loaded.node.name);
          } else {
            return new Response('OCR original missing', { status: 404 });
          }
        } else {
          if (!nodeId) return new Response('missing nodeId', { status: 400 });
          const loaded = await service.readOriginalBytes(space, nodeId);
          bytes = loaded.bytes;
          fileName = loaded.node.name;
          contentType = loaded.node.mediaType ?? mediaTypeForFile(loaded.node.name);
        }
        const encoded = encodeURIComponent(fileName);
        const isActiveContent = /^text\/html\b|^image\/svg\+xml\b|^application\/xhtml\+xml\b/i.test(contentType)
          || /\.(?:html?|xhtml|svg)$/i.test(fileName);
        const disposition = download || isActiveContent ? 'attachment' : 'inline';
        const csp = isActiveContent
          ? "sandbox; default-src 'none'"
          : "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
        return new Response(Buffer.from(bytes), {
          status: 200,
          headers: {
            'content-type': contentType,
            'content-length': String(bytes.byteLength),
            'content-disposition': `${disposition}; filename*=UTF-8''${encoded}`,
            'x-content-type-options': 'nosniff',
            'content-security-policy': csp,
          },
        });
      } catch (error) {
        return new Response(error instanceof Error ? error.message : 'Not found', { status: 404 });
      }
    },
  });

  // Download generated `.xlsx` artifacts emitted by `table_exec` (registered only when tabular assets are enabled).
  const unregisterExport = service.enableTabular
    ? connection.fetch.register({
        path: ASSETS_EXPORT_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (request) => {
          const url = new URL(request.url, 'http://127.0.0.1');
          const rawName = url.searchParams.get('name') ?? '';
          const safe = basename(rawName);
          if (!safe || safe !== rawName || !safe.endsWith('.xlsx')) {
            return new Response('invalid export name', { status: 400 });
          }
          const target = join(resolveExportsDir(service.cacheRoot), safe);
          if (!existsSync(target)) return new Response('export not found', { status: 404 });
          const bytes = await readFile(target);
          return new Response(bytes, {
            status: 200,
            headers: {
              'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'content-length': String(bytes.byteLength),
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safe)}`,
              'x-content-type-options': 'nosniff',
              'content-security-policy': "sandbox; default-src 'none'",
            },
          });
        },
      })
    : undefined;

  ctx.effect(() => () => {
    unregisterRpc();
    unregisterFile();
    unregisterExport?.();
  }, 'workdsh.assets.remote');
}
