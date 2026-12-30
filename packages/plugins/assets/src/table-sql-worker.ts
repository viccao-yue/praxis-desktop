/**
 * Hardened host-side SQLite Worker Thread for `table_exec`.
 *
 * Security invariants:
 * - Runs in a dedicated Worker thread so runaway queries (e.g. recursive CTE bombs)
 *   can be hard-terminated on `timeoutMs` without blocking the Host event loop.
 * - Opens an `:memory:` DatabaseSync connection and ONLY attaches whitelisted
 *   immutable `.sqlite` mirror paths as `file:<path>?mode=ro`.
 * - Enforces `PRAGMA query_only = ON`, `setAuthorizer` strictly allowing only
 *   SELECT / READ / FUNCTION / RECURSIVE (blocking ATTACH, DETACH, PRAGMA, INSERT,
 *   UPDATE, DELETE, DDL, transactions, virtual tables), and `enableLoadExtension(false)`.
 * - Enforces single-statement read-only SQL and explicit `maxRows` cap.
 * - Because this runs in a Worker thread, Node `ExperimentalWarning` never pollutes
 *   the tool's JSON return value or stdout logs.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync, constants as sqliteConstants } from 'node:sqlite';

interface MountSpec {
  readonly alias: string;
  readonly path: string;
}

interface WorkerInit {
  readonly mounts: readonly MountSpec[];
  readonly maxRows: number;
}

interface QueryMessage {
  readonly id: number;
  readonly query: string;
  readonly params?: readonly (string | number | bigint | null | Uint8Array)[];
}

// Node 24 exposes authorizer constants & setAuthorizer; @types/node@22.19.0 lags behind.
const authConstants = sqliteConstants as unknown as {
  SQLITE_OK: number;
  SQLITE_DENY: number;
  SQLITE_SELECT: number;
  SQLITE_READ: number;
  SQLITE_FUNCTION: number;
  SQLITE_RECURSIVE: number;
};

const ALLOWED_ACTIONS = new Set<number>([
  authConstants.SQLITE_SELECT,
  authConstants.SQLITE_READ,
  authConstants.SQLITE_FUNCTION,
  authConstants.SQLITE_RECURSIVE,
]);

/** Strip string literals and SQL comments before checking statement boundaries. */
function checkSingleReadOnlyStatement(sql: string): string {
  const trimmed = sql.trim();
  if (!trimmed) throw new Error('SQL_EMPTY');
  const stripped = trimmed
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""');

  const withoutTrailingSemi = stripped.replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) {
    throw new Error('SQL_MULTIPLE_STATEMENTS_FORBIDDEN');
  }
  if (!/^(?:SELECT|WITH|VALUES)\b/i.test(withoutTrailingSemi.trim())) {
    throw new Error('SQL_READONLY_STATEMENTS_ONLY');
  }
  return trimmed.replace(/;\s*$/, '');
}

const init = workerData as WorkerInit;
const maxRows = Math.max(1, Math.min(20_000, init.maxRows || 5_000));
const db = new DatabaseSync(':memory:');

// Mount ONLY whitelisted immutable read-only SQLite mirrors BEFORE locking down authorizer.
for (const mount of init.mounts) {
  if (!/^t\d+$/.test(mount.alias)) throw new Error(`INVALID_MOUNT_ALIAS:${mount.alias}`);
  const safePath = mount.path.replace(/\\/g, '/').replace(/'/g, "''");
  db.exec(`ATTACH DATABASE 'file:${safePath}?mode=ro' AS ${mount.alias};`);
}
db.exec('PRAGMA query_only = ON;');
if (typeof (db as unknown as { enableLoadExtension?: (v: boolean) => void }).enableLoadExtension === 'function') {
  (db as unknown as { enableLoadExtension: (v: boolean) => void }).enableLoadExtension(false);
}
if (typeof (db as unknown as { setAuthorizer?: (cb: (action: number) => number) => void }).setAuthorizer === 'function') {
  (db as unknown as { setAuthorizer(cb: (action: number) => number): void })
    .setAuthorizer(action => (ALLOWED_ACTIONS.has(action) ? authConstants.SQLITE_OK : authConstants.SQLITE_DENY));
}

parentPort?.on('message', (msg: QueryMessage) => {
  try {
    const cleanSql = checkSingleReadOnlyStatement(msg.query);
    const stmt = db.prepare(cleanSql);
    const rows: Record<string, unknown>[] = [];
    const params = Array.isArray(msg.params) ? msg.params : [];
    const iter = stmt.iterate(...params);
    for (const row of iter) {
      if (rows.length >= maxRows) {
        throw new Error(`SQL_ROW_LIMIT_EXCEEDED:>${maxRows}`);
      }
      // Clone null-prototype SQLite row objects into plain JSON-safe objects.
      const obj: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
        obj[key] = typeof value === 'bigint' ? Number(value) : value;
      }
      rows.push(obj);
    }
    parentPort?.postMessage({ id: msg.id, ok: true, rows });
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error);
    const quotedTableMatch = /no such table:\s*(t\d+\.s\d+)/i.exec(message);
    if (quotedTableMatch) {
      const qualified = quotedTableMatch[1]!;
      const [schema, tbl] = qualified.split('.');
      message += ` (提示：SQLite 库前缀与表名不能合在同一对双引号内，请写 FROM ${qualified} 或 FROM "${schema}"."${tbl}"，不要写 FROM "${qualified}")`;
    }
    parentPort?.postMessage({
      id: msg.id,
      ok: false,
      error: message,
    });
  }
});

parentPort?.on('close', () => {
  try {
    db.close();
  } catch {
    // ignore close errors during teardown
  }
});
