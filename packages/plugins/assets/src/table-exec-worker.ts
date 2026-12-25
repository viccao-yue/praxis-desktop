/**
 * Isolated Node child worker for `table_exec`.
 *
 * Launched by the host with:
 *   `node --permission --no-warnings --max-old-space-size=<N> table-exec-worker.mjs`
 *
 * Hardening layers:
 * 1. OS/Node `--permission` flag with ZERO `--allow-fs-read`, `--allow-fs-write`,
 *    `--allow-child-process`, or `--allow-worker` permissions.
 * 2. Stripped `env` and no network globals (`fetch`, `WebSocket`, `EventSource`).
 * 3. User code runs inside a `vm.Context` with no `require`, no `process`,
 *    no `import`, and dynamic `import()` explicitly denied.
 * 4. Only read-only RPC helpers for the passed `handles` are injected:
 *    `handles`, `sheet(...)`, `parseNum(...)`, `sql(...)`, `emitTable(...)`, `console`.
 */
import vm from 'node:vm';
import { format } from 'node:util';

interface InitPayload {
  readonly code: string;
  readonly handles: readonly unknown[];
  readonly maxOutputBytes: number;
}

const NULL_TOKENS = new Set(['', '-', '—', '–', '/', '\\', 'n/a', 'na', 'null', 'none', '无', '暂无', '#n/a']);

function parseNum(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'object' && 'cached' in value) return parseNum((value as { cached?: unknown }).cached);
  if (typeof value !== 'string') return null;
  let text = value.trim().replace(/\u00a0/g, ' ').replace(/\s+/g, '');
  if (NULL_TOKENS.has(text.toLowerCase())) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  let shiftDigits = 0;
  if (text.endsWith('%')) {
    shiftDigits = 2;
    text = text.slice(0, -1);
  } else if (text.endsWith('‰')) {
    shiftDigits = 3;
    text = text.slice(0, -1);
  }
  text = text.replace(/^[¥￥$€£]/, '').replace(/,/g, '');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const parsed = shiftDigits > 0
    ? (/e/i.test(text) ? Number(text) / 10 ** shiftDigits : Number(`${text}e-${shiftDigits}`))
    : Number(text);
  if (!Number.isFinite(parsed)) return null;
  const result = negative ? -parsed : parsed;
  return Object.is(result, -0) ? 0 : result;
}

// Disable network globals and native/builtin module escapes in the worker root realm.
const sendToHost = process.send?.bind(process);
for (const name of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'] as const) {
  try {
    Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
  } catch {
    // ignore if non-configurable
  }
}
for (const prop of ['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen'] as const) {
  try {
    Object.defineProperty(process, prop, { value: undefined, configurable: false, writable: false });
  } catch {
    // ignore if non-configurable
  }
}

let rpcSeq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function rpc(method: string, args: unknown): Promise<unknown> {
  const id = ++rpcSeq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    sendToHost?.({ type: 'rpc', id, method, args });
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

async function execute(init: InitPayload): Promise<void> {
  let logBytes = 0;
  const logs: string[] = [];
  const pushLog = (level: string, parts: unknown[]): void => {
    const line = level === 'log' ? format(...parts) : `[${level}] ${format(...parts)}`;
    logBytes += Buffer.byteLength(line, 'utf8') + 1;
    if (logBytes > init.maxOutputBytes) {
      throw new Error(`OUTPUT_LIMIT_EXCEEDED:>${init.maxOutputBytes}`);
    }
    logs.push(line);
  };

  const frozenHandles = deepFreeze(structuredClone(init.handles)) as readonly {
    handle: string;
    alias: string;
    name: string;
    sheets: readonly {
      index: number;
      name: string;
      rowCount: number;
      colCount: number;
      mergedRanges: readonly string[];
      sqliteTable?: string;
      columns: readonly unknown[];
    }[];
  }[];

  const describeAvailable = (): string =>
    frozenHandles
      .map(
        (h, i) =>
          `${i}:"${h.alias}"(${h.name}, sheets=[${h.sheets.map((s) => `${s.index}:"${s.name}"`).join(', ')}])`,
      )
      .join('; ');

  const resolveSheetRef = (handleOrAliasOrIdx: unknown, sheetNameOrIdx?: unknown) => {
    let targetHandle: (typeof frozenHandles)[number] | undefined = frozenHandles[0];
    let resolvedSheetArg = sheetNameOrIdx;
    if (typeof handleOrAliasOrIdx === 'number') {
      targetHandle = frozenHandles[handleOrAliasOrIdx];
    } else if (typeof handleOrAliasOrIdx === 'string') {
      targetHandle = frozenHandles.find(
        h => h.handle === handleOrAliasOrIdx || h.alias === handleOrAliasOrIdx || h.name === handleOrAliasOrIdx,
      );
      // Convenience shorthand when a single file handle was passed: allow `sheet("工作表名")`,
      // `sheet("t0.s1")`, or `sheet("s1")` directly as the sole argument.
      if (!targetHandle && frozenHandles.length === 1 && sheetNameOrIdx === undefined) {
        const only = frozenHandles[0]!;
        const bySheet = only.sheets.find(
          s =>
            s.name === handleOrAliasOrIdx ||
            s.sqliteTable === handleOrAliasOrIdx ||
            `${only.alias}.s${s.index}` === handleOrAliasOrIdx ||
            `s${s.index}` === handleOrAliasOrIdx,
        );
        if (bySheet) {
          targetHandle = only;
          resolvedSheetArg = bySheet.index;
        }
      }
    }
    if (!targetHandle) {
      throw new Error(
        `HANDLE_NOT_FOUND:${String(handleOrAliasOrIdx)} (available handles: ${describeAvailable()}. Signature is sheet(handleIdxOrAlias, sheetNameOrIdx), e.g. sheet(0, 1) or sheet(0, "表名"))`,
      );
    }
    let sheetMeta: (typeof targetHandle.sheets)[number] | undefined = targetHandle.sheets[0];
    if (typeof resolvedSheetArg === 'number') {
      sheetMeta = targetHandle.sheets[resolvedSheetArg];
    } else if (typeof resolvedSheetArg === 'string') {
      sheetMeta = targetHandle.sheets.find(
        s =>
          s.name === resolvedSheetArg ||
          s.sqliteTable === resolvedSheetArg ||
          `s${s.index}` === resolvedSheetArg,
      );
    }
    if (!sheetMeta) {
      throw new Error(
        `SHEET_NOT_FOUND:${String(resolvedSheetArg)} (sheets of ${targetHandle.alias}(${targetHandle.name}): [${targetHandle.sheets.map((s) => `${s.index}:"${s.name}"`).join(', ')}])`,
      );
    }
    return { targetHandle, sheetMeta };
  };

  const sheetFn = (handleOrAliasOrIdx: unknown = 0, sheetNameOrIdx?: unknown) => {
    const { targetHandle, sheetMeta } = resolveSheetRef(handleOrAliasOrIdx, sheetNameOrIdx);
    return Object.freeze({
      handle: targetHandle.handle,
      alias: targetHandle.alias,
      name: sheetMeta.name,
      index: sheetMeta.index,
      rowCount: sheetMeta.rowCount,
      colCount: sheetMeta.colCount,
      mergedRanges: sheetMeta.mergedRanges,
      columns: sheetMeta.columns,
      sqliteTable: sheetMeta.sqliteTable,
      rows: (range?: string) =>
        rpc('sheetRows', {
          handle: targetHandle.handle,
          sheetIndex: sheetMeta.index,
          range,
          expandMerged: false,
        }),
      expandMerged: (range?: string) =>
        rpc('sheetRows', {
          handle: targetHandle.handle,
          sheetIndex: sheetMeta.index,
          range,
          expandMerged: true,
        }),
    });
  };

  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.handles = frozenHandles;
  sandbox.sheet = sheetFn;
  sandbox.parseNum = parseNum;
  sandbox.sql = (query: string, params?: unknown[]) => rpc('sql', { query, params: params ?? [] });
  sandbox.emitTable = (tables: unknown) => rpc('emitTable', { tables });
  sandbox.console = Object.freeze({
    log: (...args: unknown[]) => pushLog('log', args),
    info: (...args: unknown[]) => pushLog('info', args),
    warn: (...args: unknown[]) => pushLog('warn', args),
    error: (...args: unknown[]) => pushLog('error', args),
  });
  // Explicit deny stubs for ambient globals.
  sandbox.require = undefined;
  sandbox.process = undefined;
  sandbox.fetch = undefined;
  sandbox.WebSocket = undefined;
  sandbox.globalThis = sandbox;

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const wrapped = `(async () => {\n'use strict';\n${init.code}\n})()`;
  const script = new vm.Script(wrapped, {
    filename: 'table-exec-program.js',
    importModuleDynamically: () => {
      throw new Error('IMPORTS_DISABLED_IN_TABLE_EXEC');
    },
  });

  const findThenablePath = (value: unknown, path = 'result', seen = new WeakSet<object>()): string | undefined => {
    if (value === null || typeof value !== 'object') return undefined;
    if (typeof (value as { then?: unknown }).then === 'function') return path;
    if (seen.has(value as object)) return undefined;
    seen.add(value as object);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        const hit = findThenablePath(value[i], `${path}[${i}]`, seen);
        if (hit) return hit;
      }
      return undefined;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const hit = findThenablePath(v, `${path}.${k}`, seen);
      if (hit) return hit;
    }
    return undefined;
  };

  try {
    const result = await script.runInContext(context, { displayErrors: true });
    const thenableAt = findThenablePath(result);
    if (thenableAt) {
      throw new Error(
        `UNRESOLVED_PROMISE_IN_RESULT: ${thenableAt} 是未 await 的 Promise（sql()、sheet().rows()、sheet().expandMerged()、emitTable() 均为异步函数，请加上 await 再返回）。`,
      );
    }
    let serialized: string;
    try {
      serialized = JSON.stringify({ ok: true, result: result === undefined ? null : result, logs });
    } catch {
      serialized = JSON.stringify({ ok: true, result: String(result), logs });
    }
    if (Buffer.byteLength(serialized, 'utf8') > init.maxOutputBytes) {
      sendToHost?.({
        type: 'done',
        ok: false,
        error: `OUTPUT_LIMIT_EXCEEDED:>${init.maxOutputBytes}`,
        logs: logs.slice(0, 20),
      });
      return;
    }
    sendToHost?.({
      type: 'done',
      ok: true,
      result: result === undefined ? null : JSON.parse(JSON.stringify(result)),
      logs,
    });
  } catch (error) {
    sendToHost?.({
      type: 'done',
      ok: false,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      logs,
    });
  }
}

process.on('message', (msg: { type: string; id?: number; ok?: boolean; value?: unknown; error?: string; payload?: InitPayload }) => {
  if (msg.type === 'init' && msg.payload) {
    void execute(msg.payload);
    return;
  }
  if (msg.type === 'rpc-result' && typeof msg.id === 'number') {
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.ok) waiter.resolve(msg.value);
    else waiter.reject(new Error(msg.error ?? 'RPC_FAILED'));
  }
});
