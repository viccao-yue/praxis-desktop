/**
 * Host controller for `table_inspect` and `table_exec`.
 *
 * Manages the hardened `node --permission --no-warnings --max-old-space-size=<N>`
 * JS child process and the lazy short-lived SQLite read-only Worker Thread.
 * Enforces `timeoutMs`, `maxOldGenerationSizeMb`, `maxOutputBytes`, and kills both
 * workers cleanly on timeout/abort/completion.
 */
import { fork } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import {
  cellAddress,
  readTableRowsRange,
  sqliteMirrorPath,
  writeWorksheetTables,
  type ExportTableInput,
} from 'workdsh-asset-core';
import { resolveExportsDir, type ResolvedAssetLocation } from './registry.js';

export const TABLE_EXEC_DEFAULTS = Object.freeze({
  timeoutMs: 10_000,
  maxTimeoutMs: 30_000,
  maxOldGenerationSizeMb: 128,
  maxOutputBytes: 256 * 1024,
  maxSqlRows: 5_000,
  maxEmitTables: 5,
  exportMaxAgeMs: 24 * 60 * 60 * 1000,
  exportMaxTotalBytes: 128 * 1024 * 1024,
});

async function pruneExportsDir(exportsDir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(exportsDir);
  } catch {
    return;
  }
  const now = Date.now();
  const entries: { path: string; size: number; mtimeMs: number }[] = [];
  for (const name of names) {
    if (!name.endsWith('.xlsx')) continue;
    const full = join(exportsDir, name);
    try {
      const st = await stat(full);
      if (now - st.mtimeMs > TABLE_EXEC_DEFAULTS.exportMaxAgeMs) {
        await rm(full, { force: true }).catch(() => {});
      } else {
        entries.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // ignore races
    }
  }
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let total = entries.reduce((sum, e) => sum + e.size, 0);
  for (const entry of entries) {
    if (total <= TABLE_EXEC_DEFAULTS.exportMaxTotalBytes) break;
    await rm(entry.path, { force: true }).catch(() => {});
    total -= entry.size;
  }
}

export interface TableInspectEntry {
  readonly handle: string;
  readonly alias: string;
  readonly name: string;
  readonly status: 'ready' | 'failed';
  readonly kind: string;
  readonly sqliteReady: boolean;
  readonly warnings: readonly string[];
  readonly errorMessage?: string;
  readonly sheets: readonly {
    readonly index: number;
    readonly name: string;
    readonly rowCount: number;
    readonly colCount: number;
    readonly mergedRanges: readonly string[];
    readonly formulaCount: number;
    readonly missingFormulaCacheCount: number;
    readonly flatEligible: boolean;
    readonly flatReason?: string;
    readonly sqliteQualifiedTable?: string;
    readonly columns: readonly unknown[];
    readonly sampleGrid: readonly string[];
  }[];
}

export interface TableExecResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly logs: readonly string[];
  readonly artifacts: readonly { artifactId: string; name: string; bytes: number; path: string }[];
  readonly error?: string;
  readonly timedOut?: boolean;
  readonly durationMs: number;
}

export function inspectResolvedTables(locations: readonly ResolvedAssetLocation[]): TableInspectEntry[] {
  return locations.map((loc, idx) => {
    const alias = `t${idx}`;
    const grid = loc.meta.gridMeta;
    if (loc.meta.status !== 'ready' || !grid) {
      return {
        handle: loc.handle,
        alias,
        name: loc.name,
        status: 'failed',
        kind: loc.meta.kind,
        sqliteReady: false,
        warnings: loc.meta.warnings,
        ...(loc.meta.errorMessage ? { errorMessage: loc.meta.errorMessage } : {}),
        sheets: [],
      };
    }
    return {
      handle: loc.handle,
      alias,
      name: loc.name,
      status: 'ready',
      kind: grid.kind,
      sqliteReady: grid.sqliteReady,
      warnings: grid.warnings,
      sheets: grid.sheets.map(sheet => ({
        index: sheet.index,
        name: sheet.name,
        rowCount: sheet.rowCount,
        colCount: sheet.colCount,
        mergedRanges: sheet.mergedRanges,
        formulaCount: sheet.formulaCount,
        missingFormulaCacheCount: sheet.missingFormulaCacheCount,
        flatEligible: sheet.flatEligible,
        ...(sheet.flatReason ? { flatReason: sheet.flatReason } : {}),
        ...(sheet.sqliteTable ? { sqliteQualifiedTable: `${alias}.${sheet.sqliteTable}` } : {}),
        columns: sheet.columns,
        sampleGrid: sheet.sampleRows.map(sample => {
          const pairs = Object.entries(sample.cells)
            .slice(0, 16)
            .map(([addr, val]) => `${addr}=${JSON.stringify(val)}`);
          return `R${sample.row} (${cellAddress(sample.row, 1)}..): ${pairs.join(' ')}`;
        }),
      })),
    };
  });
}

function maybeStripTypes(code: string): string {
  try {
    return typeof stripTypeScriptTypes === 'function' ? stripTypeScriptTypes(code, { mode: 'strip' }) : code;
  } catch {
    return code;
  }
}

export async function runTableExec(params: {
  readonly locations: readonly ResolvedAssetLocation[];
  readonly code: string;
  readonly cacheRoot: string;
  readonly timeoutMs?: number;
  readonly maxOldGenerationSizeMb?: number;
  readonly maxOutputBytes?: number;
  readonly maxSqlRows?: number;
  readonly signal?: AbortSignal;
}): Promise<TableExecResult> {
  const startedAt = Date.now();
  const timeoutMs = Math.max(200, Math.min(TABLE_EXEC_DEFAULTS.maxTimeoutMs, params.timeoutMs ?? TABLE_EXEC_DEFAULTS.timeoutMs));
  const heapMb = Math.max(64, Math.min(256, params.maxOldGenerationSizeMb ?? TABLE_EXEC_DEFAULTS.maxOldGenerationSizeMb));
  const maxOutputBytes = Math.max(1024, Math.min(1024 * 1024, params.maxOutputBytes ?? TABLE_EXEC_DEFAULTS.maxOutputBytes));
  const maxSqlRows = params.maxSqlRows ?? TABLE_EXEC_DEFAULTS.maxSqlRows;

  const baseDir = dirname(fileURLToPath(import.meta.url));
  const execWorkerPath = join(baseDir, 'table-exec-worker.mjs');
  const sqlWorkerPath = join(baseDir, 'table-sql-worker.mjs');

  const mounts: { alias: string; path: string }[] = [];
  const handleByKey = new Map<string, ResolvedAssetLocation>();
  const handleDescriptors = params.locations.map((loc, idx) => {
    const alias = `t${idx}`;
    handleByKey.set(loc.handle, loc);
    handleByKey.set(alias, loc);
    const dbPath = loc.meta.gridMeta ? sqliteMirrorPath(loc.cacheRoot, loc.sha256, loc.meta.gridMeta, loc.meta.kind) : undefined;
    if (dbPath) mounts.push({ alias, path: dbPath });
    return {
      handle: loc.handle,
      alias,
      name: loc.name,
      sheets: (loc.meta.gridMeta?.sheets ?? []).map(sheet => ({
        index: sheet.index,
        name: sheet.name,
        rowCount: sheet.rowCount,
        colCount: sheet.colCount,
        mergedRanges: sheet.mergedRanges,
        sqliteTable: sheet.sqliteTable ? `${alias}.${sheet.sqliteTable}` : undefined,
        columns: sheet.columns,
      })),
    };
  });

  const artifacts: { artifactId: string; name: string; bytes: number; path: string }[] = [];
  let sqlWorker: Worker | undefined;
  let sqlSeq = 0;
  const sqlPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  const ensureSqlWorker = (): Worker => {
    if (sqlWorker) return sqlWorker;
    const worker = new Worker(sqlWorkerPath, {
      workerData: { mounts, maxRows: maxSqlRows },
      execArgv: ['--no-warnings'],
    });
    worker.on('message', (msg: { id: number; ok: boolean; rows?: unknown[]; error?: string }) => {
      const waiter = sqlPending.get(msg.id);
      if (!waiter) return;
      sqlPending.delete(msg.id);
      if (msg.ok) waiter.resolve(msg.rows ?? []);
      else waiter.reject(new Error(msg.error ?? 'SQL_FAILED'));
    });
    worker.on('error', err => {
      for (const [, waiter] of sqlPending) waiter.reject(err);
      sqlPending.clear();
    });
    worker.on('exit', () => {
      for (const [, waiter] of sqlPending) waiter.reject(new Error('SQL_WORKER_EXITED'));
      sqlPending.clear();
    });
    sqlWorker = worker;
    return worker;
  };

  const runSqlRpc = (query: string, sqlParams: readonly unknown[]): Promise<unknown> => {
    if (mounts.length === 0) {
      return Promise.reject(new Error('NO_SQLITE_MIRROR_AVAILABLE:use sheet().rows() / expandMerged() instead'));
    }
    const worker = ensureSqlWorker();
    const id = ++sqlSeq;
    return new Promise((resolve, reject) => {
      sqlPending.set(id, { resolve, reject });
      worker.postMessage({ id, query, params: sqlParams });
    });
  };

  const env: NodeJS.ProcessEnv = {};
  if (process.versions.electron) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }

  const child = fork(execWorkerPath, [], {
    execArgv: [
      '--permission',
      '--disallow-code-generation-from-strings',
      '--no-warnings',
      `--max-old-space-size=${heapMb}`,
    ],
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });

  let stderrBuf = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
  });

  const cleanup = async (): Promise<void> => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGKILL');
    }
    if (sqlWorker) {
      const w = sqlWorker;
      sqlWorker = undefined;
      await w.terminate().catch(() => {});
    }
  };

  const compiledCode = maybeStripTypes(params.code);

  try {
    return await new Promise<TableExecResult>(resolve => {
      let settled = false;
      const finish = (outcome: TableExecResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onAbort);
        void cleanup().finally(() => resolve(outcome));
      };

      const timer = setTimeout(() => {
        finish({
          ok: false,
          logs: [],
          artifacts,
          timedOut: true,
          error: `TABLE_EXEC_TIMEOUT:>${timeoutMs}ms`,
          durationMs: Date.now() - startedAt,
        });
      }, timeoutMs);

      const onAbort = (): void => {
        finish({
          ok: false,
          logs: [],
          artifacts,
          error: 'TABLE_EXEC_ABORTED',
          durationMs: Date.now() - startedAt,
        });
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });
      if (params.signal?.aborted) {
        onAbort();
        return;
      }

      child.on('message', async (msg: {
        type: string;
        id?: number;
        method?: string;
        args?: Record<string, unknown>;
        ok?: boolean;
        result?: unknown;
        logs?: string[];
        error?: string;
      }) => {
        if (msg.type === 'done') {
          finish({
            ok: Boolean(msg.ok),
            ...(msg.ok ? { result: msg.result } : { error: msg.error ?? 'TABLE_EXEC_FAILED' }),
            logs: Array.isArray(msg.logs) ? msg.logs : [],
            artifacts,
            durationMs: Date.now() - startedAt,
          });
          return;
        }
        if (msg.type === 'rpc' && typeof msg.id === 'number') {
          try {
            let value: unknown;
            if (msg.method === 'sheetRows') {
              const loc = handleByKey.get(String(msg.args?.handle ?? ''));
              if (!loc) throw new Error('HANDLE_NOT_IN_WHITELIST');
              value = await readTableRowsRange({
                cacheRoot: loc.cacheRoot,
                sha256: loc.sha256,
                kind: loc.meta.kind,
                sheetIndex: Number(msg.args?.sheetIndex ?? 0),
                range: typeof msg.args?.range === 'string' ? msg.args.range : undefined,
                expandMerged: Boolean(msg.args?.expandMerged),
              });
            } else if (msg.method === 'sql') {
              value = await runSqlRpc(
                String(msg.args?.query ?? ''),
                Array.isArray(msg.args?.params) ? msg.args.params : [],
              );
            } else if (msg.method === 'emitTable') {
              if (artifacts.length >= TABLE_EXEC_DEFAULTS.maxEmitTables) {
                throw new Error(`EMIT_TABLE_LIMIT_EXCEEDED:>${TABLE_EXEC_DEFAULTS.maxEmitTables}`);
              }
              const tables = msg.args?.tables as readonly ExportTableInput[];
              const bytes = await writeWorksheetTables(tables, params.signal);
              const artifactId = randomUUID();
              const exportsDir = resolveExportsDir(params.cacheRoot);
              await mkdir(exportsDir, { recursive: true });
              const fileName = `${artifactId}.xlsx`;
              const outPath = join(exportsDir, fileName);
              await writeFile(outPath, bytes);
              void pruneExportsDir(exportsDir).catch(() => {});
              const entry = { artifactId, name: fileName, bytes: bytes.byteLength, path: outPath };
              artifacts.push(entry);
              value = entry;
            } else {
              throw new Error(`UNKNOWN_RPC_METHOD:${String(msg.method)}`);
            }
            if (child.connected) child.send({ type: 'rpc-result', id: msg.id, ok: true, value });
          } catch (error) {
            if (child.connected) {
              child.send({
                type: 'rpc-result',
                id: msg.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
      });

      child.on('error', err => {
        finish({
          ok: false,
          logs: [],
          artifacts,
          error: `TABLE_EXEC_SPAWN_ERROR:${err.message}`,
          durationMs: Date.now() - startedAt,
        });
      });

      child.on('exit', code => {
        if (!settled) {
          finish({
            ok: false,
            logs: [],
            artifacts,
            error: `TABLE_EXEC_WORKER_EXIT:${code}${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`,
            durationMs: Date.now() - startedAt,
          });
        }
      });

      child.send({
        type: 'init',
        payload: {
          code: compiledCode,
          handles: handleDescriptors,
          maxOutputBytes,
        },
      });
    });
  } finally {
    await cleanup();
  }
}
