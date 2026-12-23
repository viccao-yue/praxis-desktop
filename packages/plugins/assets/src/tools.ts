/**
 * Global model tools for Wave 1:
 *   - `asset_read`: paginated read of derived Markdown documents (never silently truncates)
 *   - `table_inspect`: inspect lossless sheet metadata, merged ranges, formula warnings, and coordinates
 *   - `table_exec`: hardened JS/TS + read-only SQLite execution over passed handles only
 */
import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { readDerivedMarkdownSlice } from 'workdsh-asset-core';
import type { HandleRegistry, ResolvedAssetLocation } from './registry.js';
import { inspectResolvedTables, runTableExec } from './table-runtime.js';

export const ASSET_TOOL_NAMES = ['asset_read', 'table_inspect', 'table_exec'] as const;

export function registerAssetTools(
  ctx: Context,
  registry: HandleRegistry,
  cacheRoot: string,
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
      description: '分页读取已解析文档的 Markdown 正文（不会静默截断）。大文档请按 nextOffset 继续翻页读取。',
      parameters: {
        handle: { type: 'string', required: true, description: '文档句柄（如 sha256:... 或资产 ID）' },
        offset: { type: 'integer', description: '起始字符偏移，默认 0' },
        limit: { type: 'integer', description: '本页读取字符数（1..64000），默认 16000' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
        },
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
        const slice = await readDerivedMarkdownSlice(loc.cacheRoot, loc.sha256, offset, limit);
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
      description: '查看一个或多个表格（.csv / .xlsx）的完整工作表列表、行列尺寸、合并单元格范围、公式缺失缓存警告、前 N 行 Excel 坐标样本与 SQLite 只读表名。做同比/环比等计算前必须先调用此工具。',
      parameters: {
        handles: {
          type: 'array',
          required: true,
          items: { type: 'string' },
          description: '表格句柄列表（支持会话临时表与持久资产表混传）',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
        },
        render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
      },
      async execute(args, execCtx): Promise<Record<string, never> | any> {
        const handles = Array.isArray(args.handles) ? args.handles.map(String) : [];
        if (handles.length === 0 || handles.length > 16) {
          return { ok: false, error: 'handles 数量需在 1..16 之间。' };
        }
        const locations = await resolveMany(handles, execCtx.signal);
        return {
          ok: true,
          tables: inspectResolvedTables(locations),
        };
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'table_exec',
      description: '在隔离只读子进程中执行短 JS/TS 计算脚本（禁任意文件系统/网络访问，仅只读暴露传入 handles）。预装：handles、sheet(handleOrAliasOrIndex, sheetNameOrIndex?).rows(range?) / expandMerged(range?)、parseNum(v)、sql(query, params?)（只读 SQLite，支持 CTE 与 LAG/LEAD 窗口函数）、emitTable(tables)（导出可下载 .xlsx）。',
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
        schema: {
          type: 'object',
          additionalProperties: true,
        },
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
}
