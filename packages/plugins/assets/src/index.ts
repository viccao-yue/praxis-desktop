/**
 * `workdsh-plugin-assets` server entry (Wave 1 + Wave 3 unified A-tier).
 *
 * Owns:
 *   - `ctx.workdshAssets`: unified handle registry + `UnifiedAssetService` (`my` + `team` + `knowledgeIndex`)
 *   - `TurnCitationStore` + `'llm/stream'` waterfall compiler (B5-003)
 *   - `asset_read`, `table_inspect`, `table_exec`, `asset_search`, `asset_promote`
 *   - `/api/workdsh-assets` RPC + `/api/workdsh-assets-file` media stream + `/api/workdsh-assets-export`
 *   - `agent/pre-step` automatic attachment derivation injection (idempotent per session+attachmentId)
 */
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-agent';
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type {} from '@deepseek-ai/dsh-llm';
import type { Session } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-tools';
import { readDerivedMarkdownSlice, type DerivedAssetMeta } from 'workdsh-asset-core';
import type { KaiwuAttachmentStore } from './attachment.js';
import {
  compileCitationStream,
  inspectTurnFromMessages,
  TurnCitationStore,
  type CitationStreamChunk,
} from './citation-compiler.js';
import {
  createHandleRegistry,
  resolveAssetsCacheRoot,
  type HandleRegistry,
} from './registry.js';
import { registerAssetsRemote } from './remote.js';
import {
  resolveMyAssetsRoot,
  resolveTeamAssetsRoot,
  UnifiedAssetService,
} from './storage.js';
import { registerAssetTools } from './tools.js';

export * from './bm25.js';
export * from './citation-compiler.js';
export * from './registry.js';
export * from './remote.js';
export * from './retrieval.js';
export * from './storage.js';
export * from './table-runtime.js';
export * from './tools.js';

export const SMALL_DOC_INLINE_CHARS = 24_000;
export const LARGE_DOC_PREVIEW_CHARS = 4_000;

export interface AssetsPluginConfig {
  assetsCacheRoot?: string;
  myAssetsRoot?: string;
  teamAssetsRoot?: string;
  retrieval?: import('./retrieval.js').RetrievalEngineSettings;
}

export interface AssetsContextService extends HandleRegistry {
  readonly service: UnifiedAssetService;
  readonly citationStore: TurnCitationStore;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    workdshAssets: AssetsContextService;
  }
}

export const name = 'workdsh-plugin-assets';
export const inject = ['tools'];

function formatSummaryForModel(
  ref: FileAttachmentRef,
  meta: DerivedAssetMeta,
  inlineContent?: string,
): string {
  const handle = `sha256:${meta.sha256}`;
  const warnText = meta.warnings.length ? `\n提示：${meta.warnings.join('；')}` : '';

  if (meta.status !== 'ready') {
    return `[附件已保留原件：${ref.name} | handle=${handle} | 状态=未自动解析]\n原因：${meta.errorMessage ?? '不支持或文件损坏'}${warnText}\n原件未被阻塞，仍可在原路径访问或提示用户另存受支持格式。`;
  }

  if (meta.category === 'media') {
    return `[多媒体原件：${ref.name} | handle=${handle} | 类型=${meta.mediaType} | 大小=${ref.bytes} bytes]${warnText}`;
  }

  if (meta.category === 'table' && meta.gridMeta) {
    const sheetsSummary = meta.gridMeta.sheets
      .map(s => {
        const flags: string[] = [];
        if (s.mergedRanges.length) flags.push(`合并区 ${s.mergedRanges.length} 处`);
        if (s.formulaCount) flags.push(`公式 ${s.formulaCount} 个${s.missingFormulaCacheCount ? `（缺缓存 ${s.missingFormulaCacheCount} 个）` : ''}`);
        flags.push(s.sqliteTable ? `SQLite表=${s.sqliteTable}` : `非扁平(${s.flatReason ?? 'raw'})`);
        return `  - ${s.name}: ${s.rowCount}行×${s.colCount}列 [${flags.join(', ')}]`;
      })
      .join('\n');
    return `[表格附件已无损派生：${ref.name} | handle=${handle} | SQLite=${meta.gridMeta.sqliteReady ? '就绪' : '按原始网格读取'}]\n工作表：\n${sheetsSummary}${warnText}\n精确统计、筛选、同比/环比请先调用 table_inspect({ handles: ["${handle}"] }) 查看结构与坐标，再用 table_exec 执行计算。严禁凭样本行心算。如需长期留存可调用 asset_promote({ handle: "${handle}", space: "my" | "team" })。`;
  }

  const totalChars = meta.charCount ?? 0;
  if (totalChars <= SMALL_DOC_INLINE_CHARS && inlineContent !== undefined) {
    return `[文档附件已解析：${ref.name} | handle=${handle} | 共 ${totalChars} 字符]${warnText}\n\n${inlineContent}`;
  }
  const outlineLines = (meta.outline ?? [])
    .slice(0, 30)
    .map(entry => `  - ${entry.label} (offset=${entry.offset}, len=${entry.length})`)
    .join('\n');
  return `[大文档附件已解析：${ref.name} | handle=${handle} | 共 ${totalChars} 字符]${warnText}\n目录摘要：\n${outlineLines || '  （无标题目录）'}\n\n前段预览：\n${inlineContent ?? ''}\n\n完整内容请按需调用 asset_read({ handle: "${handle}", offset, limit }) 分页读取（不会静默截断）。`;
}

function collectAlreadyInjectedIds(session: Session | undefined, memSet: Set<string>): void {
  if (!session) return;
  try {
    for (const msg of session.deriveMessages()) {
      const source = (msg as { source?: { kind?: string; attachmentIds?: readonly string[] } }).source;
      if (source?.kind === 'workdsh-assets' && Array.isArray(source.attachmentIds)) {
        for (const id of source.attachmentIds) memSet.add(id);
      }
    }
  } catch {
    // ignore
  }
}

export function apply(ctx: Context, config: AssetsPluginConfig = {}): void {
  const cacheRoot = resolveAssetsCacheRoot(config.assetsCacheRoot);
  const myRoot = resolveMyAssetsRoot(config.myAssetsRoot);
  const teamRoot = resolveTeamAssetsRoot(config.teamAssetsRoot);

  const registry = createHandleRegistry(cacheRoot);
  const resolveCredential = async (credentialRef: string): Promise<string | undefined> => {
    const auth = ctx.get('authorization') as { resolve?: (ref: string) => Promise<string | undefined> } | undefined;
    if (auth && typeof auth.resolve === 'function') {
      return auth.resolve(credentialRef);
    }
    return undefined;
  };
  const service = new UnifiedAssetService({
    myRoot,
    teamRoot,
    cacheRoot,
    retrieval: config.retrieval,
    resolveCredential,
  });
  // Session-scoped compiled citations MUST live in member-private `myRoot`, NEVER shared `teamRoot`.
  const citationStore = new TurnCitationStore(myRoot);

  // Seamless temp × persistent (`asset:my:<id>` / `asset:team:<id>`) joins in `table_exec`!
  ctx.effect(() => registry.registerExternalResolver((handle) => service.resolvePersistentHandle(handle)));

  const provided: AssetsContextService = Object.assign(registry, { service, citationStore });
  ctx.provide('workdshAssets', provided);

  registerAssetTools(ctx, registry, cacheRoot, service, citationStore);

  // Register HTTP bridge once `connection` is present (supports both governed & standalone tests).
  void ctx.plugin({
    name: 'workdsh-assets-remote',
    inject: ['connection'],
    apply(scope: Context) {
      registerAssetsRemote(scope, service, registry, citationStore);
    },
  });

  // B5-003 deterministic citation compiler waterfall on `'llm/stream'`.
  ctx.effect(() => ctx.on('llm/stream' as never, ((options: { sessionId?: string; messages?: readonly unknown[] }, next: () => AsyncIterable<CitationStreamChunk>) => {
    const sessionId = options?.sessionId ? String(options.sessionId) : undefined;
    if (!sessionId) return next();
    const { inferredTurn, toolCallIds } = inspectTurnFromMessages(options.messages ?? []);
    const candidates = citationStore.candidatesForTurn(sessionId, toolCallIds);
    if (candidates.length === 0) return next();
    const turn = citationStore.activeTurnOf(sessionId) || inferredTurn;
    return compileCitationStream(next(), candidates, (compiled) => {
      if (compiled.sources.length > 0 || compiled.invalidHandles.length > 0 || compiled.unusedCandidates.length > 0) {
        citationStore.commitTurn(sessionId, turn, compiled);
      }
    });
  }) as never));

  const injectedBySession = new Map<string, Set<string>>();

  ctx.on('workdsh-assets/derived', ({ ref, meta, hostPath }) => {
    registry.registerOriginal(meta.sha256, {
      name: ref.name,
      ...(hostPath ? { originalPath: hostPath } : {}),
    });
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    const agent = payload.agent as { id?: string; session?: Session };
    const sessionKey = String(agent?.id ?? 'default');
    if (typeof (payload as { turn?: number }).turn === 'number') {
      citationStore.noteTurn(sessionKey, (payload as { turn: number }).turn);
    }

    const decision = await next();
    if (decision.kind !== 'enter') return decision;

    const fileRefs: FileAttachmentRef[] = [];
    for (const message of decision.messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block && typeof block === 'object' && (block as { type?: string }).type === 'file') {
          const att = (block as { attachment?: FileAttachmentRef }).attachment;
          if (att?.attachmentId) fileRefs.push(att);
        }
      }
    }
    const taskSelections = service.taskSelection(sessionKey);
    if (fileRefs.length === 0 && taskSelections.length === 0) return decision;

    let seen = injectedBySession.get(sessionKey);
    if (!seen) {
      seen = new Set<string>();
      injectedBySession.set(sessionKey, seen);
    }
    collectAlreadyInjectedIds(agent?.session, seen);

    const attachments = ctx.get('attachments') as KaiwuAttachmentStore | undefined;
    const notices: string[] = [];
    const newlyInjected: string[] = [];

    for (const ref of fileRefs) {
      const id = String(ref.attachmentId);
      if (seen.has(id)) continue;
      seen.add(id);
      newlyInjected.push(id);

      const hostPath = attachments?.fileHostPath?.(ref);
      const rawHex = id.startsWith('sha256:') ? id.slice('sha256:'.length) : id;
      if (/^[0-9a-f]{64}$/i.test(rawHex)) {
        registry.registerOriginal(rawHex, {
          name: ref.name,
          ...(hostPath ? { originalPath: hostPath } : {}),
        });
      }

      try {
        let meta: DerivedAssetMeta | undefined;
        if (attachments && typeof attachments.ensureDerived === 'function') {
          meta = await attachments.ensureDerived(ref, undefined, payload.signal);
        } else {
          const resolved = await registry.resolve(id, payload.signal);
          meta = resolved?.meta;
        }
        if (!meta) {
          notices.push(`[附件：${ref.name} | handle=${id}] 原件已保留，暂未完成自动解析。`);
          continue;
        }
        let inlineContent: string | undefined;
        if (meta.status === 'ready' && meta.category === 'document') {
          const sliceLen = (meta.charCount ?? 0) <= SMALL_DOC_INLINE_CHARS
            ? SMALL_DOC_INLINE_CHARS
            : LARGE_DOC_PREVIEW_CHARS;
          const slice = await readDerivedMarkdownSlice(cacheRoot, meta.sha256, 0, sliceLen, meta.kind);
          inlineContent = slice.content;
        }
        notices.push(formatSummaryForModel(ref, meta, inlineContent));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notices.push(`[附件：${ref.name} | handle=${id}] 自动解析异常（${message}）；原件已保留，未阻塞发送。`);
      }
    }

    // Inject project/task-selected persistent assets (P1-9) using the same unified derivation contract.
    for (const sel of taskSelections) {
      const selHandle = `asset:${sel.space}:${sel.nodeId}`;
      if (seen.has(selHandle)) continue;
      seen.add(selHandle);
      newlyInjected.push(selHandle);
      try {
        const resolved = await service.resolvePersistentHandle(selHandle);
        if (!resolved) continue;
        let inlineContent: string | undefined;
        if (resolved.meta.status === 'ready' && resolved.meta.category === 'document') {
          const sliceLen = (resolved.meta.charCount ?? 0) <= SMALL_DOC_INLINE_CHARS
            ? SMALL_DOC_INLINE_CHARS
            : LARGE_DOC_PREVIEW_CHARS;
          const slice = await readDerivedMarkdownSlice(resolved.cacheRoot, resolved.sha256, 0, sliceLen, resolved.meta.kind);
          inlineContent = slice.content;
        }
        const fakeRef = {
          attachmentId: selHandle,
          name: resolved.name,
          bytes: resolved.meta.bytes,
          mediaType: resolved.meta.mediaType,
        } as unknown as FileAttachmentRef;
        notices.push(
          formatSummaryForModel(fakeRef, resolved.meta, inlineContent)
            .replaceAll(`sha256:${resolved.meta.sha256}`, selHandle),
        );
      } catch {
        // Fail open: a missing project asset selection never blocks the conversation turn.
      }
    }

    if (notices.length === 0) return decision;

    const synthetic = {
      id: `workdsh-assets-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'user' as const,
      content: [{ type: 'text' as const, text: notices.join('\n\n---\n\n') }],
      source: {
        kind: 'workdsh-assets',
        form: 'notice',
        summary: `已自动解析 ${newlyInjected.length} 个附件`,
        attachmentIds: newlyInjected,
      },
    };
    return {
      ...decision,
      messages: [...decision.messages, synthetic as unknown as (typeof decision.messages)[number]],
    };
  });
}
