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
import { mediaTypeForFile } from 'workdsh-asset-core/formats';
import { resolveExportsDir, type HandleRegistry } from './registry.js';
import type { TurnCitationStore } from './citation-compiler.js';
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
        const space = asSpace(url.searchParams.get('space'));
        const nodeId = url.searchParams.get('nodeId') ?? '';
        const download = url.searchParams.get('download') === '1';
        if (!nodeId) return new Response('missing nodeId', { status: 400 });
        const { node, bytes } = await service.readOriginalBytes(space, nodeId);
        const contentType = node.mediaType ?? mediaTypeForFile(node.name);
        const encoded = encodeURIComponent(node.name);
        const isActiveContent = /^text\/html\b|^image\/svg\+xml\b|^application\/xhtml\+xml\b/i.test(contentType)
          || /\.(?:html?|xhtml|svg)$/i.test(node.name);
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
