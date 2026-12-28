/**
 * Global model tools for `workdsh-plugin-assets` (M7-6 strict session scope + unified citations):
 *   - `asset_read`: paginated read of derived Markdown documents (registers B5-003 handle for persistent assets)
 *   - `asset_list`: browse files inside a selected folder (for unindexed or large selected directories)
 *   - `table_inspect`: inspect lossless sheet metadata, merged ranges, formula warnings, coordinates
 *   - `table_exec`: hardened JS/TS + read-only SQLite execution (supports temp × team mixed joins!)
 *   - `asset_search`: strict session-scoped search (`knowledgeIndex` dirs inside current selection; 0 selection -> refuse & guide user to select!)
 *   - `asset_promote`: one-click promote session attachment into `my`/`team` (zero re-upload/re-parse)
 */
import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hasDerivedText, readDerivedMarkdownSlice } from 'workdsh-asset-core';
import { TABULAR_ASSETS_ENABLED } from 'workdsh-asset-core/formats';
import type { TurnCitationStore } from './citation-compiler.js';
import type { HandleRegistry, ResolvedAssetLocation } from './registry.js';
import type { AssetSpace, UnifiedAssetService } from './storage.js';
import { inspectResolvedTables, runTableExec } from './table-runtime.js';

export const ASSET_TOOL_NAMES = TABULAR_ASSETS_ENABLED
  ? (['asset_read', 'asset_inspect_image', 'asset_list', 'table_inspect', 'table_exec', 'asset_search', 'asset_promote'] as const)
  : (['asset_read', 'asset_inspect_image', 'asset_list', 'asset_search', 'asset_promote'] as const);

const NO_SELECTION_GUIDANCE =
  '当前对话未勾选任何资料空间的文件夹或文件。严禁猜测或越权检索未勾选的资料；你必须明确告知用户：当前会话尚未启用资料范围，请先点击输入框左下角的「资料」按钮，勾选需要使用的文件夹或文件（也可点亮右侧星标设为新会话默认），然后再继续提问。';

function parsePersistentHandle(handle: string): { space: AssetSpace; nodeId: string } | undefined {
  if (handle.startsWith('asset:team:')) return { space: 'team', nodeId: handle.slice('asset:team:'.length) };
  if (handle.startsWith('asset:my:')) return { space: 'my', nodeId: handle.slice('asset:my:'.length) };
  return undefined;
}

/**
 * Normalize any tool return value or `presentationMeta` into strictly lossless JSON
 * accepted by DSH `snapshotJsonValue`: plain objects/arrays only, zero `undefined`
 * entries, finite numbers only, and no `-0`.
 */
function toLosslessJson<T>(value: T): T {
  const seen = new WeakSet<object>();
  const clean = (v: unknown): unknown => {
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return null;
      return Object.is(v, -0) ? 0 : v;
    }
    if (Array.isArray(v)) {
      if (seen.has(v)) return null;
      seen.add(v);
      const out = v.map((item) => (item === undefined ? null : clean(item)));
      seen.delete(v);
      return out;
    }
    if (v && typeof v === 'object') {
      if (seen.has(v)) return null;
      seen.add(v);
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
        out[k] = clean(val);
      }
      seen.delete(v);
      return out;
    }
    return null;
  };
  return clean(value) as T;
}

export function registerAssetTools(
  ctx: Context,
  registry: HandleRegistry,
  cacheRoot: string,
  service?: UnifiedAssetService,
  citationStore?: TurnCitationStore,
  options?: { readonly enableTabular?: boolean },
): void {
  const enableTabular = options?.enableTabular ?? service?.enableTabular ?? TABULAR_ASSETS_ENABLED;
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
      description: '分页读取已解析文档的 Markdown 正文（不会静默截断）。大文档请按 nextOffset 继续翻页读取。支持 sha256:... 会话附件句柄及 asset:team:... / asset:my:... 持久资料句柄；读取持久文档时自动分配短引用句柄（[^rN]）。',
      parameters: {
        handle: { type: 'string', required: true, description: '文档句柄（如 sha256:...、asset:team:<id> 或资料 ID）' },
        offset: { type: 'integer', description: '起始字符偏移，默认 0' },
        limit: { type: 'integer', description: '本页读取字符数（1..64000），默认 16000' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
        presentationMeta: (_args, value) => {
          const v = value as { citation?: unknown } | undefined;
          if (!v?.citation) return null as any;
          return toLosslessJson({ version: 2, count: 1, truncated: false, candidates: [v.citation], sources: [v.citation] }) as any;
        },
      },
      async execute(args, execCtx): Promise<Record<string, never> | any> {
        const handle = String(args.handle);
        const offset = typeof args.offset === 'number' ? Math.max(0, Math.floor(args.offset)) : 0;
        const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(64_000, Math.floor(args.limit))) : 16_000;
        const loc = await registry.resolve(handle, execCtx.signal);
        if (!loc) return { ok: false, error: `未找到资料句柄：${handle}` };
        if (loc.meta.status !== 'ready') {
          return {
            ok: false,
            handle: loc.handle,
            name: loc.name,
            error: loc.meta.errorMessage ?? '该文件无法解析为文本。',
            warnings: [...loc.meta.warnings],
          };
        }
        if (!hasDerivedText(loc.meta)) {
          return {
            ok: false,
            handle: loc.handle,
            name: loc.name,
            category: loc.meta.category,
            ocrStatus: loc.meta.ocrStatus ?? 'not_needed',
            error: loc.meta.category === 'table' && enableTabular
              ? '表格类资料请使用 table_inspect 与 table_exec 读取和计算，勿按纯文本分页截取。'
              : loc.meta.kind === 'image' && loc.meta.ocrStatus === 'no_text'
                ? '该图片经离线 OCR 检测未包含有效文字内容（纯视觉图片），无法按文本分页读取。'
                : '该文件类型暂不支持文本提取或尚未完成 OCR 识别。',
          };
        }
        const slice = await readDerivedMarkdownSlice(loc.cacheRoot, loc.sha256, offset, limit, loc.meta.kind);
        const persistent = parsePersistentHandle(loc.handle);
        const sessionId = execCtx.agent ? String(execCtx.agent.id) : undefined;
        const toolCallId = (execCtx as { callId?: string }).callId;
        let citation: Record<string, unknown> | undefined;
        let citationHandle: string | undefined;
        if (persistent && sessionId && citationStore) {
          const end = slice.offset + slice.content.length;
          const [reg] = citationStore.registerToolCandidates(
            sessionId,
            toolCallId,
            [{
              space: persistent.space,
              node_id: persistent.nodeId,
              asset_handle: loc.handle,
              kb_id: persistent.space,
              document_id: persistent.nodeId,
              document_name: loc.name,
              chunk_id: `read:${persistent.space}:${persistent.nodeId}:${slice.offset}`,
              location: `正文第 ${slice.offset + 1}–${Math.max(slice.offset + 1, end)} 字`,
              char_offset: slice.offset,
              total_chars: slice.totalChars,
              excerpt: slice.content.slice(0, 320),
              score: 1,
            }],
            (item) => item.chunk_id,
          );
          if (reg) {
            citation = reg as unknown as Record<string, unknown>;
            citationHandle = `[^${reg.handle}]`;
          }
        }
        return toLosslessJson({
          ok: true,
          handle: loc.handle,
          name: loc.name,
          kind: loc.meta.kind,
          ...(loc.meta.parserEngine ? { parserEngine: loc.meta.parserEngine } : {}),
          ...(loc.meta.ocrStatus ? { ocrStatus: loc.meta.ocrStatus } : {}),
          ...(loc.meta.encoding ? { encoding: loc.meta.encoding } : {}),
          ...(citationHandle ? { citationHandle, citation } : {}),
          warnings: [...loc.meta.warnings],
          ...slice,
        });
      },
    }),
  );

  // Escape-hatch tool for multimodal models when a text-dominant image was stripped of raw
  // pixels by B7-002 and the model explicitly needs to inspect visual details (stamp color,
  // handwritten signatures, diagram layout).
  ctx.tools.register(
    defineTool({
      name: 'asset_inspect_image',
      description: '查看图片附件或资料图片的元信息、版面分类与 OCR 识别摘要；仅当需要核查印章颜色、手写体、排版/图表细节时调用。不要对已提供完整文字的图片重复调用。',
      parameters: {
        handle: { type: 'string', required: true, description: '图片句柄（如 sha256:...、asset:team:<id> 或 asset:my:<id>）' },
        reason: { type: 'string', description: '可选：需要核查的具体视觉细节（如印章颜色、签名、图表趋势）' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
      },
      async execute(args, execCtx): Promise<Record<string, never> | any> {
        const handle = String(args.handle ?? '').trim();
        const loc = await registry.resolve(handle, execCtx.signal);
        if (!loc) return { ok: false, error: `未找到图片句柄：${handle}` };
        if (loc.meta.kind !== 'image') {
          return { ok: false, handle: loc.handle, name: loc.name, error: '该句柄不是图片文件，请使用 asset_read 读取文档内容。' };
        }
        let preview = '';
        if (hasDerivedText(loc.meta)) {
          const slice = await readDerivedMarkdownSlice(loc.cacheRoot, loc.sha256, 0, 4_000, 'image').catch(() => undefined);
          preview = slice?.content ?? '';
        }
        return toLosslessJson({
          ok: true,
          handle: loc.handle,
          name: loc.name,
          mediaType: loc.meta.mediaType,
          bytes: loc.meta.bytes,
          ...(typeof loc.meta.imageWidth === 'number' ? { width: loc.meta.imageWidth } : {}),
          ...(typeof loc.meta.imageHeight === 'number' ? { height: loc.meta.imageHeight } : {}),
          ocrStatus: loc.meta.ocrStatus ?? 'not_needed',
          visualClass: loc.meta.visualClass ?? 'none',
          extractedChars: loc.meta.charCount ?? 0,
          warnings: [...loc.meta.warnings],
          ...(preview ? { ocrPreview: preview } : {}),
          note: '若当前主模型为纯文本模式，系统仅能提供以上 OCR 识别结果与元信息，无法直接展示原图像素。',
        });
      },
    }),
  );

  if (enableTabular) {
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
          presentationMeta: (_args, value) => {
            const v = value as { citations?: unknown[] } | undefined;
            if (!v?.citations?.length) return null as any;
            return toLosslessJson({ version: 2, count: v.citations.length, truncated: false, candidates: v.citations, sources: v.citations }) as any;
          },
        },
        async execute(args, execCtx): Promise<Record<string, never> | any> {
          const handles = Array.isArray(args.handles) ? args.handles.map(String) : [];
          if (handles.length === 0 || handles.length > 16) {
            return { ok: false, error: 'handles 数量需在 1..16 之间。' };
          }
          const locations = await resolveMany(handles, execCtx.signal);
          const inspected = inspectResolvedTables(locations);
          const sessionId = execCtx.agent ? String(execCtx.agent.id) : undefined;
          const toolCallId = (execCtx as { callId?: string }).callId;
          const rawCitations = [];
          for (const entry of inspected) {
            const persistent = parsePersistentHandle(entry.handle);
            if (!persistent) continue;
            rawCitations.push({
              space: persistent.space,
              node_id: persistent.nodeId,
              asset_handle: entry.handle,
              kb_id: persistent.space,
              document_id: persistent.nodeId,
              document_name: entry.name,
              chunk_id: `table:${persistent.space}:${persistent.nodeId}`,
              location: entry.sheets.length ? `工作表：${entry.sheets.map((s) => s.name).join('、')}` : '表格原件',
              excerpt: entry.sheets.map((s) => `${s.name}(${s.rowCount}行×${s.colCount}列)`).join('；'),
              score: 1,
              table_only_metadata: true,
            });
          }
          const registered = sessionId && citationStore && rawCitations.length > 0
            ? citationStore.registerToolCandidates(sessionId, toolCallId, rawCitations, (item) => item.chunk_id)
            : [];
          const handleByAsset = new Map(registered.map((c) => [c.asset_handle, `[^${c.handle}]`]));
          return toLosslessJson({
            ok: true,
            tables: inspected.map((t) => ({
              ...t,
              ...(handleByAsset.has(t.handle) ? { citationHandle: handleByAsset.get(t.handle) } : {}),
            })),
            ...(registered.length > 0 ? { citations: registered } : {}),
          });
        },
      }),
    );

    ctx.tools.register(
      defineTool({
        name: 'table_exec',
        description: '在隔离只读子进程中执行短 async JS/TS 计算脚本（禁任意文件系统/网络访问，仅只读暴露传入 handles）。重要：sql()、sheet().rows()、sheet().expandMerged()、emitTable() 均为异步函数，必须使用 await！预装 API：① const rows = await sql("SELECT SUM(列名) AS total FROM t0.s0", params?) — 只读 SQLite，返回对象数组，支持 CTE 与 LAG/LEAD；表名必须写 FROM t0.s0 或 FROM "t0"."s0"，严禁写成 FROM "t0.s0"（大扁平表优先用 sql）；② const { rows } = await sheet(handleIdxOrAlias, sheetNameOrIdx?).rows(range?) 或 expandMerged(range?) — 第 1 参数为文件索引/别名/句柄（默认 0/"t0"），第 2 参数为工作表名或索引（默认 0；仅传 1 个文件时也支持 sheet("工作表名") 简写），返回 { sheetName, startRow, endRow, totalRows, colCount, hasMore, rows }，其中 rows 为二维数组且第 1 行在 rows[0]，单页上限 20000 行（超限传 "1:20000" 分页）；③ parseNum(cell) — 兼容数字、千分位、百分号与公式对象；④ await emitTable(tables) — 单次最多 5 次导出 .xlsx；⑤ handles — 元信息数组。支持临时表 × 团队历史持久表联合计算。',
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
          return toLosslessJson(await runTableExec({
            locations,
            code,
            cacheRoot,
            timeoutMs,
            signal: execCtx.signal,
          }));
        },
      }),
    );
  }

  if (service) {
    ctx.tools.register(
      defineTool({
        name: 'asset_list',
        description: '列出当前会话已勾选的某个文件夹下的子目录与文件清单（含文件类型与句柄 asset:<space>:<id>），用于浏览未开启知识索引或文件数较多的已选目录。严禁浏览未勾选目录。',
        parameters: {
          folder_id: { type: 'string', required: true, description: '目标文件夹 ID（必须在当前会话已勾选范围内）' },
          space: { type: 'string', enum: ['team', 'my'], description: '可选：空间 team 或 my，省略时自动定位' },
          recursive: { type: 'boolean', description: '是否递归列出子目录文件，默认 true' },
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
        },
        async execute(args, execCtx): Promise<Record<string, never> | any> {
          const folderId = String(args.folder_id ?? '').trim();
          if (!folderId) return { ok: false, error: 'folder_id 不能为空。' };
          const sessionId = execCtx.agent ? String(execCtx.agent.id) : undefined;
          let targetSpace: AssetSpace | undefined = args.space === 'my' || args.space === 'team' ? args.space : undefined;
          if (!targetSpace) {
            if (service.getNode('team', folderId)) targetSpace = 'team';
            else if (service.getNode('my', folderId)) targetSpace = 'my';
          }
          if (!targetSpace) return { ok: false, error: `未找到文件夹：${folderId}` };

          if (sessionId) {
            const selection = service.taskSelection(sessionId);
            if (selection.length === 0) {
              return { ok: false, noSelection: true, error: NO_SELECTION_GUIDANCE };
            }
            const scope = service.resolveSelectionScope(selection);
            if (!scope.allowedFolderKeys.has(`${targetSpace}:${folderId}`)) {
              return {
                ok: false,
                outOfScope: true,
                error: '该文件夹不在当前会话已勾选的资料范围内。请告知用户在输入框左下角「资料」弹窗中先勾选该文件夹。',
              };
            }
          }

          const recursive = args.recursive !== false;
          const { folder, items } = service.listFolderChildren(targetSpace, folderId, recursive);
          return toLosslessJson({
            ok: true,
            space: targetSpace,
            folder: { id: folder.id, name: folder.name, folderPath: folder.folderPath },
            total: items.length,
            items: items.slice(0, 200).map((it) => ({
              id: it.id,
              handle: `asset:${it.space}:${it.id}`,
              kind: it.kind,
              name: it.name,
              folderPath: it.folderPath,
              ...(it.category ? { category: it.category } : {}),
              ...('asset' in it && it.asset?.byteLength !== undefined ? { byteLength: it.asset.byteLength } : {}),
            })),
            truncated: items.length > 200,
          });
        },
      }),
    );

    ctx.tools.register(
      defineTool({
        name: 'asset_search',
        description: enableTabular
          ? '严格在当前会话已勾选的资料范围内检索（文档类支持 BM25 + 可选向量与 Rerank 混合召回），按原文章篇目聚合返回文档句柄（asset:<space>:<id>）、章节偏移（charOffset）与带短句柄（[^r1]）的定位片段。若当前会话未勾选任何资料，工具会拒绝检索并要求你告知用户先点击输入框左下角「资料」按钮勾选。简单事实可直接引用 [^r1] 作答（落定时自动编译为严格 [1]..[m]）；需要完整条款请调 asset_read({ handle, offset })；表格精确计算请调 table_inspect / table_exec。'
          : '严格在当前会话已勾选的资料范围内检索（文档类支持 BM25 + 可选向量与 Rerank 混合召回），按原文章篇目聚合返回文档句柄（asset:<space>:<id>）、章节偏移（charOffset）与带短句柄（[^r1]）的定位片段。若当前会话未勾选任何资料，工具会拒绝检索并要求你告知用户先点击输入框左下角「资料」按钮勾选。简单事实可直接引用 [^r1] 作答（落定时自动编译为严格 [1]..[m]）；需要完整条款请调 asset_read({ handle, offset })。',
        parameters: {
          text: { type: 'string', required: true, description: '检索词' },
          space: { type: 'string', enum: ['team', 'my'], description: '可选：限定空间 team 或 my' },
          folder_id: { type: 'string', description: '可选：限定目录 ID（须在当前已勾选范围内）' },
          top_k: { type: 'integer', description: '返回条数，1..50，默认 8' },
          metadata: { type: 'object', additionalProperties: true, description: '可选元数据过滤' },
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => {
            const v = value as unknown as {
              ok?: boolean;
              noSelection?: boolean;
              outOfScope?: boolean;
              error?: string;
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
            if (v.ok === false && v.error) {
              return [{ type: 'text' as const, text: v.error }];
            }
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
              const headerMeta = enableTabular && first.table_only_metadata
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
            if (v.count === 0) {
              return [{
                type: 'text' as const,
                text: `在当前会话已勾选的资料范围内检索「${v.query}」${modeTag}：未命中任何索引片段${warnBanner}。若目标目录未开启知识索引，请使用 asset_list / asset_read 查看目录文件，或明确告知用户未在已勾选资料中找到相关依据。`,
              }];
            }
            return [{
              type: 'text' as const,
              text: `在当前已勾选范围内检索「${v.query}」${modeTag}：命中 ${groups.size} 篇资料 / ${v.count} 条定位片段${warnBanner}\n\n${articleBlocks.join('\n\n---\n\n')}`,
            }];
          },
          presentationMeta: (_args, value) => {
            const v = value as { ok?: boolean; query: string; count: number; citations: unknown[] };
            if (v.ok === false) return null as any;
            return toLosslessJson({
              version: 2,
              count: v.count,
              truncated: false,
              query: v.query,
              candidates: v.citations,
              sources: v.citations,
            }) as any;
          },
        },
        async execute(args, execCtx): Promise<Record<string, never> | any> {
          const query = String(args.text);
          const sessionId = execCtx.agent ? String(execCtx.agent.id) : undefined;
          const folderId = typeof args.folder_id === 'string' && args.folder_id ? args.folder_id : undefined;
          const requestedSpace = args.space === 'my' || args.space === 'team' ? (args.space as AssetSpace) : undefined;

          let allowedNodeKeys: ReadonlySet<string> | undefined;
          if (sessionId) {
            // Strict session isolation (Option A): 0 selection refuses search and guides user to check assets!
            const selection = service.taskSelection(sessionId);
            if (selection.length === 0) {
              return {
                ok: false,
                noSelection: true,
                query,
                count: 0,
                truncated: false,
                citations: [],
                error: NO_SELECTION_GUIDANCE,
              };
            }
            const scope = service.resolveSelectionScope(selection);
            if (folderId) {
              const folderInScope = requestedSpace
                ? scope.allowedFolderKeys.has(`${requestedSpace}:${folderId}`)
                : scope.allowedFolderKeys.has(`team:${folderId}`) || scope.allowedFolderKeys.has(`my:${folderId}`);
              if (!folderInScope) {
                return {
                  ok: false,
                  outOfScope: true,
                  query,
                  count: 0,
                  truncated: false,
                  citations: [],
                  error: '指定目录不在当前会话已勾选的资料范围内。请告知用户在输入框左下角「资料」弹窗中勾选该目录后再检索。',
                };
              }
            }
            allowedNodeKeys = scope.allowedKeys;
          }

          const searchResult = await service.searchHybrid(
            {
              query,
              space: requestedSpace,
              folderId,
              topK: typeof args.top_k === 'number' ? args.top_k : undefined,
              metadata: args.metadata && typeof args.metadata === 'object'
                ? Object.fromEntries(Object.entries(args.metadata as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
                : undefined,
              allowedNodeKeys,
            },
            execCtx.signal,
          );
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
          return toLosslessJson({
            ok: true,
            query,
            count: registered.length,
            retrievalMode: searchResult.retrievalMode,
            warnings: searchResult.warnings,
            truncated: false,
            citations: registered,
          });
        },
      }),
    );

    ctx.tools.register(
      defineTool({
        name: 'asset_promote',
        description: '将会话临时附件（sha256:...）一键沉淀保存到团队共享（team）或我的资料（my），复用已有 sha256 派生缓存，零重传零重算。',
        parameters: {
          handle: { type: 'string', required: true, description: '会话附件句柄（sha256:...）' },
          space: { type: 'string', required: true, enum: ['team', 'my'], description: '目标空间' },
          parent_id: { type: 'string', description: '可选目标文件夹 ID' },
          name: { type: 'string', description: '可选保存名称（默认沿用原文件名）' },
          description: { type: 'string', description: enableTabular ? '可选描述（表格推荐填写）' : '可选描述' },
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
          return toLosslessJson({ ok: true, handle: `asset:${space}:${entry.id}`, entry });
        },
      }),
    );
  }
}
