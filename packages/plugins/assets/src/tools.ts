/**
 * Global model tools for `workdsh-plugin-assets` (Wave 1 + Wave 3):
 *   - `asset_read`: paginated read of derived Markdown documents
 *   - `table_inspect`: inspect lossless sheet metadata, merged ranges, formula warnings, coordinates
 *   - `table_exec`: hardened JS/TS + read-only SQLite execution (supports temp × team mixed joins!)
 *   - `asset_search`: search `knowledgeIndex`-enabled folders in `my`/`team`, returning short B5-003 handles
 *   - `asset_promote`: one-click promote session attachment into `my`/`team` (zero re-upload/re-parse)
 */
import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { readDerivedMarkdownSlice } from 'workdsh-asset-core';
import type { TurnCitationStore } from './citation-compiler.js';
import type { HandleRegistry, ResolvedAssetLocation } from './registry.js';
import type { AssetSpace, UnifiedAssetService } from './storage.js';
import { inspectResolvedTables, runTableExec } from './table-runtime.js';

export const ASSET_TOOL_NAMES = [
  'asset_read',
  'table_inspect',
  'table_exec',
  'asset_search',
  'asset_promote',
] as const;

export function registerAssetTools(
  ctx: Context,
  registry: HandleRegistry,
  cacheRoot: string,
  service?: UnifiedAssetService,
  citationStore?: TurnCitationStore,
): void {
  const resolveMany = async (handles: readonly string[], signal?: AbortSignal): Promise<ResolvedAssetLocation[]> => {
    const resolved: ResolvedAssetLocation[] = [];
    for (const h of handles) {
      const hit = await registry.resolve(h, signal);
      if (!hit) throw new Error(`ASSET_HANDLE_NOT_FOUND:${h}`);
      resolved.push(hit);
    }
    return resolved;
  };

  ctx.tools.register(
    defineTool({
      name: 'asset_read',
      description: '分页读取已解析文档的 Markdown 正文（不会静默截断）。大文档请按 nextOffset 继续翻页读取。支持 sha256:... 会话附件句柄及 asset:my:... / asset:team:... 持久资产句柄。',
      parameters: {
        handle: { type: 'string', required: true, description: '文档句柄（如 sha256:...、asset:team:<id> 或资产 ID）' },
        offset: { type: 'integer', description: '起始字符偏移，默认 0' },
        limit: { type: 'integer', description: '本页读取字符数（1..64000），默认 16000' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
      },
      async execute(args, execCtx): Promise<Record<string, never> | any> {
        const handle = String(args.handle);
        const offset = typeof args.offset === 'number' ? Math.max(0, Math.floor(args.offset)) : 0;
        const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(64_000, Math.floor(args.limit))) : 16_000;
        const loc = await registry.resolve(handle, execCtx.signal);
        if (!loc) return { ok: false, error: `未找到资产句柄：${handle}` };
        if (loc.meta.status !== 'ready') {
          return {
            ok: false,
            handle: loc.handle,
            name: loc.name,
            error: loc.meta.errorMessage ?? '该文件无法解析为文本。',
            warnings: [...loc.meta.warnings],
          };
        }
        if (loc.meta.category !== 'document') {
          return {
            ok: false,
            handle: loc.handle,
            name: loc.name,
            category: loc.meta.category,
            error: loc.meta.category === 'table'
              ? '表格类资产请使用 table_inspect 与 table_exec 读取和计算，勿按纯文本分页截取。'
              : '基础多媒体原件暂不支持文本提取。',
          };
        }
        const slice = await readDerivedMarkdownSlice(loc.cacheRoot, loc.sha256, offset, limit, loc.meta.kind);
        return {
          ok: true,
          handle: loc.handle,
          name: loc.name,
          kind: loc.meta.kind,
          ...(loc.meta.encoding ? { encoding: loc.meta.encoding } : {}),
          warnings: [...loc.meta.warnings],
          ...slice,
        };
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'table_inspect',
      description: '查看一个或多个表格（.csv / .xlsx）的完整工作表列表、行列尺寸、合并单元格范围、公式缺失缓存警告、前 N 行 Excel 坐标样本与 SQLite 只读表名。支持会话临时表 sha256:... 与团队持久表 asset:team:... 混传。',
      parameters: {
        handles: {
          type: 'array',
          required: true,
          items: { type: 'string' },
          description: '表格句柄列表',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
      },
      async execute(args, execCtx): Promise<Record<string, never> | any> {
        const handles = Array.isArray(args.handles) ? args.handles.map(String) : [];
        if (handles.length === 0 || handles.length > 16) {
          return { ok: false, error: 'handles 数量需在 1..16 之间。' };
        }
        const locations = await resolveMany(handles, execCtx.signal);
        return { ok: true, tables: inspectResolvedTables(locations) };
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'table_exec',
      description: '在隔离只读子进程中执行短 JS/TS 计算脚本（禁任意文件系统/网络访问，仅只读暴露传入 handles）。预装：handles、sheet(handleOrAliasOrIndex, sheetNameOrIndex?).rows(range?) / expandMerged(range?)（单页上限 20000 行，超过请显式传 "1:20000"、"20001:40000" 分页读取，绝不静默截断）、parseNum(v)、sql(query, params?)（只读 SQLite，支持 CTE 与 LAG/LEAD 窗口函数，大扁平表优先用 sql）、emitTable(tables)（单次最多 5 次，导出可下载 .xlsx）。支持临时表 × 团队历史持久表联合计算。',
      parameters: {
        handles: {
          type: 'array',
          required: true,
          items: { type: 'string' },
          description: '本次允许只读访问的表格句柄列表',
        },
        code: {
          type: 'string',
          required: true,
          description: 'async 函数体 JS/TS 代码，使用 return 返回计算结果',
        },
        timeoutMs: {
          type: 'integer',
          description: '执行超时毫秒数，默认 10000，上限 30000',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
      },
      async execute(args, execCtx): Promise<Record<string, never> | any> {
        const handles = Array.isArray(args.handles) ? args.handles.map(String) : [];
        if (handles.length === 0 || handles.length > 16) {
          return { ok: false, logs: [], artifacts: [], error: 'handles 数量需在 1..16 之间。', durationMs: 0 };
        }
        const code = String(args.code ?? '');
        if (!code.trim() || code.length > 64_000) {
          return { ok: false, logs: [], artifacts: [], error: 'code 不能为空且不得超过 64000 字符。', durationMs: 0 };
        }
        const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined;
        const locations = await resolveMany(handles, execCtx.signal);
        return runTableExec({
          locations,
          code,
          cacheRoot,
          timeoutMs,
          signal: execCtx.signal,
        });
      },
    }),
  );

  if (service) {
    ctx.tools.register(
      defineTool({
        name: 'asset_search',
        description: '在已开启「知识索引」的资产目录（my / team）内检索（文档类支持 BM25 + 可选向量与 Rerank 混合召回），按原文章篇目聚合返回文档句柄（asset:<space>:<id>）、章节偏移（charOffset）与带短句柄（[^r1]）的定位片段。简单事实可直接引用 [^r1] 作答（落定时自动编译为严格 [1]..[m]）；需要完整条款或前后文请立即调用 asset_read({ handle, offset }) 精读原文。表格条目仅含元信息/表头/样本，精确计算请调 table_inspect / table_exec。',
        parameters: {
          text: { type: 'string', required: true, description: '检索词' },
          space: { type: 'string', enum: ['my', 'team'], description: '可选：限定空间 my 或 team' },
          folder_id: { type: 'string', description: '可选：限定目录 ID' },
          top_k: { type: 'integer', description: '返回条数，1..50，默认 8' },
          metadata: { type: 'object', additionalProperties: true, description: '可选元数据过滤' },
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => {
            const v = value as unknown as {
              query: string;
              count: number;
              retrievalMode?: string;
              warnings?: readonly string[];
              citations: Array<{
                handle: string;
                asset_handle?: string;
                document_id: string;
                document_name: string;
                location?: string;
                char_offset?: number;
                total_chars?: number;
                excerpt: string;
                table_only_metadata?: boolean;
              }>;
            };
            // Group chunk hits by article (篇目) so the model sees document-level structure and can drill down via `asset_read`.
            const groups = new Map<string, typeof v.citations>();
            for (const c of v.citations) {
              const key = c.asset_handle ?? c.document_id;
              let list = groups.get(key);
              if (!list) {
                list = [];
                groups.set(key, list);
              }
              list.push(c);
            }
            const articleBlocks: string[] = [];
            for (const [, list] of groups) {
              const first = list[0]!;
              const assetHandle = first.asset_handle ?? first.document_id;
              const headerMeta = first.table_only_metadata
                ? `handle=${assetHandle} | 表格元信息（数值计算请调用 table_inspect / table_exec）`
                : `handle=${assetHandle}${first.total_chars ? ` | 全文约 ${first.total_chars} 字符` : ''} | 需上下文请调 asset_read({ handle: "${assetHandle}", offset })`;
              const snippetLines = list.map((c) => {
                const loc = c.location ? ` · ${c.location}` : '';
                const off = typeof c.char_offset === 'number' ? ` (offset=${c.char_offset})` : '';
                return `  [^${c.handle}]${loc}${off}\n  ${c.excerpt}`;
              });
              articleBlocks.push(`《${first.document_name}》[${headerMeta}]\n${snippetLines.join('\n\n')}`);
            }
            const warnBanner = v.warnings?.length ? `\n注意：${v.warnings.join('；')}` : '';
            const modeTag = v.retrievalMode ? `（模式：${v.retrievalMode}）` : '';
            return [{
              type: 'text' as const,
              text: `检索「${v.query}」${modeTag}：命中 ${groups.size} 篇资产 / ${v.count} 条定位片段${warnBanner}\n\n${articleBlocks.join('\n\n---\n\n')}`,
            }];
          },
          presentationMeta: (_args, value) => {
            const v = value as { query: string; count: number; citations: unknown[] };
            return {
              version: 2,
              count: v.count,
              truncated: false,
              query: v.query,
              candidates: v.citations,
              sources: v.citations,
            } as any;
          },
        },
        async execute(args, execCtx): Promise<Record<string, never> | any> {
          const searchResult = await service.searchHybrid(
            {
              query: String(args.text),
              space: args.space === 'my' || args.space === 'team' ? (args.space as AssetSpace) : undefined,
              folderId: typeof args.folder_id === 'string' && args.folder_id ? args.folder_id : undefined,
              topK: typeof args.top_k === 'number' ? args.top_k : undefined,
              metadata: args.metadata && typeof args.metadata === 'object'
                ? Object.fromEntries(Object.entries(args.metadata as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
                : undefined,
            },
            execCtx.signal,
          );
          const sessionId = execCtx.agent ? String(execCtx.agent.id) : undefined;
          const toolCallId = (execCtx as { callId?: string }).callId;
          const rawItems = searchResult.hits.map((hit) => ({
            space: hit.space,
            node_id: hit.nodeId,
            asset_handle: hit.handle,
            kb_id: hit.folderId ?? hit.space,
            collection_id: hit.folderId ?? hit.space,
            document_id: hit.nodeId,
            document_name: hit.documentName,
            chunk_id: hit.chunkId,
            ...(hit.location ? { location: hit.location } : {}),
            ...(typeof hit.charOffset === 'number' ? { char_offset: hit.charOffset } : {}),
            ...(typeof hit.totalChars === 'number' ? { total_chars: hit.totalChars } : {}),
            excerpt: hit.excerpt,
            score: hit.score,
            table_only_metadata: hit.tableOnlyMetadata,
          }));
          const registered = sessionId && citationStore
            ? citationStore.registerToolCandidates(sessionId, toolCallId, rawItems, (item) => item.chunk_id)
            : rawItems.map((item, idx) => ({ ...item, handle: `r${idx + 1}` }));
          return {
            query: String(args.text),
            count: registered.length,
            retrievalMode: searchResult.retrievalMode,
            warnings: searchResult.warnings,
            truncated: false,
            citations: registered,
          };
        },
      }),
    );

    ctx.tools.register(
      defineTool({
        name: 'asset_promote',
        description: '将会话临时附件（sha256:...）一键沉淀保存到我的资产（my）或团队共享（team），复用已有 sha256 派生缓存，零重传零重算。',
        parameters: {
          handle: { type: 'string', required: true, description: '会话附件句柄（sha256:...）' },
          space: { type: 'string', required: true, enum: ['my', 'team'], description: '目标空间' },
          parent_id: { type: 'string', description: '可选目标文件夹 ID' },
          name: { type: 'string', description: '可选保存名称（默认沿用原文件名）' },
          description: { type: 'string', description: '可选描述（表格推荐填写）' },
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
        },
        async execute(args, execCtx): Promise<Record<string, never> | any> {
          const handle = String(args.handle);
          const loc = await registry.resolve(handle, execCtx.signal);
          if (!loc) return { ok: false, error: `未找到会话附件：${handle}` };
          const space: AssetSpace = args.space === 'team' ? 'team' : 'my';
          const entry = await service.promoteAttachment(
            { principalId: 'agent', organizationId: 'local' },
            {
              sha256: loc.sha256,
              name: typeof args.name === 'string' && args.name.trim() ? args.name.trim() : loc.name,
              originalPath: loc.originalPath,
              space,
              parentId: typeof args.parent_id === 'string' && args.parent_id ? args.parent_id : undefined,
              description: typeof args.description === 'string' ? args.description : undefined,
            },
          );
          return { ok: true, handle: `asset:${space}:${entry.id}`, entry };
        },
      }),
    );
  }
}
