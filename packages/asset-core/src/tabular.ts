/**
 * Unified tabular utilities, lossless grid derivation, SQLite mirror builder,
 * legacy bounded extraction (compatibility only), and primitive-only XLSX writer.
 *
 * Key B5-002 guarantees:
 * - Lossless derivation preserves ALL sheets, dimensions, merged ranges, formula
 *   expressions & missing-cache markers, raw cell values, and Excel coordinates.
 * - No header guessing and no total-row deletion during ingestion.
 * - Hard explicit limits (`ASSET_LIMIT_EXCEEDED`); NEVER silently truncates data
 *   for calculation.
 * - Flat CSV/sheets are materialized into immutable read-only `.sqlite` mirrors
 *   via Node built-in `node:sqlite` (temp file + atomic rename, DELETE journal mode).
 */
import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { decodeTextBytes, type TextEncoding } from './decode.js';
import { compatibleXlsxBytes } from './xlsx-namespace.js';
import { checkTabularArchiveBudget } from './zip.js';

export type CsvDelimiter = ',' | ';' | '\t';
export interface CsvLimits {
  readonly rows: number;
  readonly columns: number;
  readonly cells: number;
}
export interface CsvTable {
  header: string[];
  rows: string[][];
  columns: number;
  delimiter: CsvDelimiter;
  truncatedRows: boolean;
  truncatedColumns: boolean;
}

/** Legacy display/preview limits (for preview & legacy markdown extraction ONLY). */
export const csvLimits: CsvLimits = Object.freeze({ rows: 1500, columns: 120, cells: 24000 });
const DELIMITERS: CsvDelimiter[] = [',', ';', '\t'];

/** Hard explicit bounds for lossless tabular calculation derivation. */
export const TABULAR_LIMITS = Object.freeze({
  maxInputBytes: 50 * 1024 * 1024,
  maxExpandedBytes: 100 * 1024 * 1024,
  maxEntryBytes: 32 * 1024 * 1024,
  maxEntries: 5_000,
  maxRows: 250_000,
  maxColumns: 512,
  maxXlsxCells: 2_000_000,
  sampleRows: 20,
});

export type LosslessCell =
  | null
  | string
  | number
  | boolean
  | { readonly formula: string; readonly cached?: string | number | boolean | null; readonly missingCache?: true }
  | { readonly error: string };

export interface SheetColumnInfo {
  readonly index: number;
  readonly letter: string;
  readonly headerCandidate: string;
  readonly sqlName: string;
  readonly inferredType: 'integer' | 'real' | 'text' | 'mixed' | 'empty';
  readonly samples: readonly string[];
}

export interface SheetGridMeta {
  readonly index: number;
  readonly name: string;
  readonly rowCount: number;
  readonly colCount: number;
  readonly mergedRanges: readonly string[];
  readonly formulaCount: number;
  readonly missingFormulaCacheCount: number;
  readonly sampleRows: readonly { readonly row: number; readonly cells: Readonly<Record<string, LosslessCell>> }[];
  readonly columns: readonly SheetColumnInfo[];
  readonly flatEligible: boolean;
  readonly flatReason?: string;
  readonly sqliteTable?: string;
  readonly rowsFile: string;
}

export interface TabularGridMeta {
  readonly schemaVersion: 1;
  readonly kind: 'csv' | 'xlsx';
  readonly encoding?: TextEncoding;
  readonly delimiter?: CsvDelimiter;
  readonly sheetCount: number;
  readonly sheets: readonly SheetGridMeta[];
  readonly warnings: readonly string[];
  readonly sqliteReady: boolean;
  readonly sqliteFile?: string;
}

export interface ExportTableInput {
  readonly name: string;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly (string | number | boolean | null)[])[];
}

/** Convert 1-based column index (1 -> A, 27 -> AA). */
export function colIndexToLetters(col1Based: number): string {
  let n = col1Based;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || 'A';
}

/** Convert Excel column letters (A -> 1, AA -> 27). */
export function lettersToColIndex(letters: string): number {
  const upper = letters.toUpperCase();
  let result = 0;
  for (let i = 0; i < upper.length; i += 1) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) throw new Error(`INVALID_COLUMN_REF:${letters}`);
    result = result * 26 + (code - 64);
  }
  return result;
}

export function cellAddress(row1Based: number, col1Based: number): string {
  return `${colIndexToLetters(col1Based)}${row1Based}`;
}

export interface ParsedA1Range {
  readonly startRow: number;
  readonly endRow: number;
  readonly startCol: number;
  readonly endCol: number;
}

/** Parse A1-style range (`A1:H20`, `B2`, `1:50`, `A:D`) into 1-based inclusive bounds. */
export function parseA1Range(
  range: string,
  maxRow: number,
  maxCol: number,
): ParsedA1Range {
  const raw = range.trim().replace(/\$/g, '');
  if (!raw) return { startRow: 1, endRow: maxRow, startCol: 1, endCol: maxCol };
  const rowOnly = /^(\d+):(\d+)$/.exec(raw);
  if (rowOnly) {
    const startRow = Math.max(1, Number(rowOnly[1]));
    const endRow = Math.min(maxRow, Number(rowOnly[2]));
    return { startRow, endRow, startCol: 1, endCol: maxCol };
  }
  const colOnly = /^([A-Za-z]+):([A-Za-z]+)$/.exec(raw);
  if (colOnly) {
    const startCol = Math.max(1, lettersToColIndex(colOnly[1]!));
    const endCol = Math.min(maxCol, lettersToColIndex(colOnly[2]!));
    return { startRow: 1, endRow: maxRow, startCol, endCol };
  }
  const rect = /^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/.exec(raw);
  if (!rect) throw new Error(`INVALID_A1_RANGE:${range}`);
  const c1 = lettersToColIndex(rect[1]!);
  const r1 = Number(rect[2]);
  const c2 = rect[3] ? lettersToColIndex(rect[3]) : c1;
  const r2 = rect[4] ? Number(rect[4]) : r1;
  return {
    startRow: Math.max(1, Math.min(r1, r2)),
    endRow: Math.min(maxRow, Math.max(r1, r2)),
    startCol: Math.max(1, Math.min(c1, c2)),
    endCol: Math.min(maxCol, Math.max(c1, c2)),
  };
}

const NULL_TOKENS = new Set(['', '-', '—', '–', '/', '\\', 'n/a', 'na', 'null', 'none', '无', '暂无', '#n/a']);

/**
 * Robust numeric parser for real-world Chinese/enterprise spreadsheet values.
 * Handles thousands separators, currency prefixes (`¥`, `￥`, `$`, `€`), percentages
 * (`12.3%` -> `0.123`), permille (`12.3‰` -> `0.0123`), accounting negatives (`(1,234.5)`),
 * and placeholder dashes (`-`, `/`, `—`, `N/A`) -> `null`.
 */
export function parseNum(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'object') {
    if ('cached' in value) return parseNum((value as { cached?: unknown }).cached);
    return null;
  }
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
  text = text.replace(/^[¥￥$€£]/, '');
  text = text.replace(/,/g, '');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const parsed = shiftDigits > 0
    ? (/e/i.test(text) ? Number(text) / 10 ** shiftDigits : Number(`${text}e-${shiftDigits}`))
    : Number(text);
  if (!Number.isFinite(parsed)) return null;
  const result = negative ? -parsed : parsed;
  return Object.is(result, -0) ? 0 : result;
}

/**
 * Fill merged cell values downward/rightward in a 2D slice using the sheet's
 * original Excel `mergedRanges` (e.g. `["A1:C1", "A2:A5"]`).
 */
export function expandMergedCells(
  rows: readonly (readonly LosslessCell[])[],
  mergedRanges: readonly string[],
  startRow1Based = 1,
  startCol1Based = 1,
): LosslessCell[][] {
  const out = rows.map(row => [...row]);
  if (out.length === 0 || mergedRanges.length === 0) return out;
  const endRow = startRow1Based + out.length - 1;
  const maxWidth = Math.max(0, ...out.map(r => r.length));
  const endCol = startCol1Based + maxWidth - 1;

  for (const range of mergedRanges) {
    let bounds: ParsedA1Range;
    try {
      bounds = parseA1Range(range, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
    } catch {
      continue;
    }
    if (bounds.endRow < startRow1Based || bounds.startRow > endRow) continue;
    if (bounds.endCol < startCol1Based || bounds.startCol > endCol) continue;
    const anchorRowIdx = bounds.startRow - startRow1Based;
    const anchorColIdx = bounds.startCol - startCol1Based;
    if (anchorRowIdx < 0 || anchorColIdx < 0) continue;
    const anchorValue = out[anchorRowIdx]?.[anchorColIdx] ?? null;
    for (let r = Math.max(bounds.startRow, startRow1Based); r <= Math.min(bounds.endRow, endRow); r += 1) {
      const targetRow = out[r - startRow1Based]!;
      for (let c = Math.max(bounds.startCol, startCol1Based); c <= Math.min(bounds.endCol, endCol); c += 1) {
        const ci = c - startCol1Based;
        while (targetRow.length <= ci) targetRow.push(null);
        if (targetRow[ci] === null || targetRow[ci] === undefined || targetRow[ci] === '') {
          targetRow[ci] = anchorValue;
        }
      }
    }
  }
  return out;
}

function sanitizeSqlIdentifier(raw: string, index: number, used: Set<string>): string {
  const base = raw
    .trim()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["'`\0;]/g, '')
    .trim()
    .slice(0, 48);
  let candidate = base || `col_${index + 1}`;
  if (/^\d/.test(candidate)) candidate = `c_${candidate}`;
  let unique = candidate;
  let suffix = 2;
  while (used.has(unique.toLowerCase())) {
    unique = `${candidate}_${suffix}`;
    suffix += 1;
  }
  used.add(unique.toLowerCase());
  return unique;
}

function strictNumberOrNull(raw: LosslessCell): { kind: 'int' | 'real' | 'text' | 'null'; value: string | number | null } {
  if (raw === null || raw === undefined) return { kind: 'null', value: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { kind: 'null', value: null };
    return { kind: Number.isInteger(raw) ? 'int' : 'real', value: raw };
  }
  if (typeof raw === 'boolean') return { kind: 'int', value: raw ? 1 : 0 };
  if (typeof raw === 'object') {
    if ('error' in raw) return { kind: 'text', value: raw.error };
    if ('cached' in raw) return strictNumberOrNull(raw.cached ?? null);
    return { kind: 'null', value: null };
  }
  const trimmed = raw.trim();
  if (trimmed === '') return { kind: 'null', value: null };
  // Preserve leading-zero identifiers like "00123" as text.
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed) && trimmed.replace(/[^0-9]/g, '').length <= 15) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) {
      return { kind: trimmed.includes('.') ? 'real' : 'int', value: n };
    }
  }
  return { kind: 'text', value: raw };
}

function cellToSampleText(cell: LosslessCell): string {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'object') {
    if ('error' in cell) return cell.error;
    if ('cached' in cell && cell.cached !== undefined && cell.cached !== null) return String(cell.cached);
    if ('formula' in cell) return `=${cell.formula}`;
    return '';
  }
  return String(cell);
}

function inferColumnType(samples: { ints: number; reals: number; texts: number }): SheetColumnInfo['inferredType'] {
  const total = samples.ints + samples.reals + samples.texts;
  if (total === 0) return 'empty';
  if (samples.texts === 0 && samples.reals === 0) return 'integer';
  if (samples.texts === 0) return 'real';
  if (samples.ints === 0 && samples.reals === 0) return 'text';
  return 'mixed';
}

function evaluateFlatEligibility(
  rowCount: number,
  colCount: number,
  mergedRanges: readonly string[],
  headerRow: readonly LosslessCell[],
): { flatEligible: boolean; flatReason?: string } {
  if (mergedRanges.length > 0) return { flatEligible: false, flatReason: 'contains_merged_cells' };
  if (rowCount < 2 || colCount < 1) return { flatEligible: false, flatReason: 'insufficient_rows' };
  let nonEmptyHeaders = 0;
  for (let c = 0; c < colCount; c += 1) {
    const v = headerRow[c];
    if (typeof v === 'string' && v.trim().length > 0) nonEmptyHeaders += 1;
  }
  if (nonEmptyHeaders < Math.max(1, Math.ceil(colCount * 0.5))) {
    return { flatEligible: false, flatReason: 'first_row_not_header_like' };
  }
  return { flatEligible: true };
}

function toLosslessXlsxCell(cell: ExcelJS.Cell): { cell: LosslessCell; isFormula: boolean; missingCache: boolean } {
  const v = cell.value;
  if (v === null || v === undefined) return { cell: null, isFormula: false, missingCache: false };
  if (typeof v === 'string' || typeof v === 'boolean') return { cell: v, isFormula: false, missingCache: false };
  if (typeof v === 'number') {
    return { cell: Number.isFinite(v) ? v : null, isFormula: false, missingCache: false };
  }
  if (v instanceof Date) {
    return { cell: Number.isFinite(v.getTime()) ? v.toISOString() : null, isFormula: false, missingCache: false };
  }
  if (typeof v === 'object') {
    if ('formula' in v || 'sharedFormula' in v) {
      const formulaObj = v as { formula?: string; sharedFormula?: string; result?: unknown };
      const expr = formulaObj.formula ?? (formulaObj.sharedFormula ? `shared:${formulaObj.sharedFormula}` : '');
      const hasResult = 'result' in formulaObj && formulaObj.result !== undefined;
      if (!hasResult) {
        return { cell: { formula: expr, missingCache: true }, isFormula: true, missingCache: true };
      }
      const r = formulaObj.result;
      if (r === null) return { cell: { formula: expr, cached: null }, isFormula: true, missingCache: false };
      if (typeof r === 'string' || typeof r === 'boolean') {
        return { cell: { formula: expr, cached: r }, isFormula: true, missingCache: false };
      }
      if (typeof r === 'number' && Number.isFinite(r)) {
        return { cell: { formula: expr, cached: r }, isFormula: true, missingCache: false };
      }
      if (r instanceof Date && Number.isFinite(r.getTime())) {
        return { cell: { formula: expr, cached: r.toISOString() }, isFormula: true, missingCache: false };
      }
      if (typeof r === 'object' && r !== null && 'error' in r) {
        return { cell: { formula: expr, cached: String((r as { error: unknown }).error) }, isFormula: true, missingCache: false };
      }
      return { cell: { formula: expr, missingCache: true }, isFormula: true, missingCache: true };
    }
    if ('error' in v) {
      return { cell: { error: String((v as { error: unknown }).error) }, isFormula: false, missingCache: false };
    }
    if ('richText' in v && Array.isArray((v as { richText: unknown }).richText)) {
      const text = (v as { richText: { text?: string }[] }).richText.map(part => part.text ?? '').join('');
      return { cell: text, isFormula: false, missingCache: false };
    }
    if ('hyperlink' in v && typeof (v as { text?: unknown }).text === 'string') {
      return { cell: (v as { text: string }).text, isFormula: false, missingCache: false };
    }
    if ('text' in v && typeof (v as { text?: unknown }).text === 'string') {
      return { cell: (v as { text: string }).text, isFormula: false, missingCache: false };
    }
  }
  return { cell: String(v), isFormula: false, missingCache: false };
}

function buildSampleRowDict(row1Based: number, cells: readonly LosslessCell[]): { row: number; cells: Record<string, LosslessCell> } {
  const dict: Record<string, LosslessCell> = {};
  for (let c = 0; c < Math.min(cells.length, 40); c += 1) {
    dict[cellAddress(row1Based, c + 1)] = cells[c] ?? null;
  }
  return { row: row1Based, cells: dict };
}

async function writeLine(stream: ReturnType<typeof createWriteStream>, line: string): Promise<void> {
  if (!stream.write(line)) await once(stream, 'drain');
}

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

async function atomicRename(tmp: string, target: string): Promise<void> {
  try {
    await rename(tmp, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
      // Immutable content-addressed cache: another process already published it.
      await rm(tmp, { force: true }).catch(() => {});
      return;
    }
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Derive a tabular file (`.csv` or `.xlsx`) into lossless NDJSON row files,
 * `grid.meta.json`, and an immutable read-only `table.sqlite` mirror (for flat sheets).
 */
export async function deriveTabularToDirectory(params: {
  readonly kind: 'csv' | 'xlsx';
  readonly bytes: Uint8Array;
  readonly targetDir: string;
  readonly limits?: Partial<typeof TABULAR_LIMITS>;
  readonly signal?: AbortSignal;
}): Promise<TabularGridMeta> {
  const { kind, bytes, targetDir, signal } = params;
  const limits = { ...TABULAR_LIMITS, ...params.limits };
  signal?.throwIfAborted();
  if (bytes.byteLength > limits.maxInputBytes) {
    throw new Error(`ASSET_LIMIT_EXCEEDED:input_bytes:${bytes.byteLength}>${limits.maxInputBytes}`);
  }
  const sheetsDir = join(targetDir, 'sheets');
  await mkdir(sheetsDir, { recursive: true });
  const warnings: string[] = [];
  const nonce = `${process.pid}-${randomBytes(6).toString('hex')}`;

  if (kind === 'csv') {
    const decoded = decodeTextBytes(bytes, { rejectBinary: true, errorCode: 'library/invalid-csv' });
    if (decoded.encoding === 'gb18030') {
      warnings.push('原 CSV 非 UTF-8 编码，已按 GB18030 自动解码。');
    }
    const rowsFile = 'sheets/0.ndjson';
    const tmpNdjson = join(targetDir, `.rows-0-${nonce}.tmp`);
    const finalNdjson = join(targetDir, rowsFile);
    const out = createWriteStream(tmpNdjson, { encoding: 'utf8' });

    let delimiter: CsvDelimiter = ',';
    let rowCount = 0;
    let colCount = 0;
    let headerRow: string[] = [];
    const sampleRows: { row: number; cells: Record<string, LosslessCell> }[] = [];
    const typeCounts: { ints: number; reals: number; texts: number }[] = [];
    const sampleVals: string[][] = [];
    let parseErr: Error | undefined;
    const pendingWrites: string[] = [];

    const flushBatch = async (): Promise<void> => {
      if (pendingWrites.length === 0) return;
      const chunk = pendingWrites.join('');
      pendingWrites.length = 0;
      await writeLine(out, chunk);
    };

    try {
      await new Promise<void>((resolve, reject) => {
        Papa.parse<string[]>(decoded.text, {
          delimiter: '',
          delimitersToGuess: DELIMITERS,
          skipEmptyLines: 'greedy',
          step(results, parser) {
            if (signal?.aborted) {
              parseErr = signal.reason instanceof Error ? signal.reason : new Error('AbortError');
              parser.abort();
              return;
            }
            if (rowCount === 0) {
              delimiter = results.meta.delimiter === ';' || results.meta.delimiter === '\t'
                ? results.meta.delimiter
                : ',';
            }
            const row = results.data;
            rowCount += 1;
            if (rowCount > limits.maxRows) {
              parseErr = new Error(`ASSET_LIMIT_EXCEEDED:rows:${rowCount}>${limits.maxRows}`);
              parser.abort();
              return;
            }
            if (row.length > limits.maxColumns) {
              parseErr = new Error(`ASSET_LIMIT_EXCEEDED:columns:${row.length}>${limits.maxColumns}`);
              parser.abort();
              return;
            }
            if (row.length > colCount) colCount = row.length;
            if (rowCount === 1) headerRow = [...row];
            if (rowCount <= limits.sampleRows) {
              sampleRows.push(buildSampleRowDict(rowCount, row));
            }
            if (rowCount > 1) {
              for (let c = 0; c < row.length; c += 1) {
                if (!typeCounts[c]) typeCounts[c] = { ints: 0, reals: 0, texts: 0 };
                if (!sampleVals[c]) sampleVals[c] = [];
                const classified = strictNumberOrNull(row[c] ?? null);
                if (classified.kind === 'int') typeCounts[c]!.ints += 1;
                else if (classified.kind === 'real') typeCounts[c]!.reals += 1;
                else if (classified.kind === 'text') typeCounts[c]!.texts += 1;
                if (sampleVals[c]!.length < 3 && row[c] !== '' && row[c] !== undefined) {
                  sampleVals[c]!.push(String(row[c]).slice(0, 48));
                }
              }
            }
            pendingWrites.push(`${JSON.stringify(row)}\n`);
            if (pendingWrites.length >= 2000) {
              const chunk = pendingWrites.join('');
              pendingWrites.length = 0;
              out.write(chunk);
            }
          },
          complete() {
            if (parseErr) reject(parseErr);
            else resolve();
          },
          error(error: Error) {
            reject(error);
          },
        });
      });
      await flushBatch();
      await new Promise<void>((resolve, reject) => {
        out.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      out.destroy();
      await rm(tmpNdjson, { force: true }).catch(() => {});
      throw err;
    }

    await atomicRename(tmpNdjson, finalNdjson);

    const used = new Set<string>();
    const columns: SheetColumnInfo[] = Array.from({ length: colCount }, (_, idx) => {
      const candidate = headerRow[idx] ?? '';
      return {
        index: idx + 1,
        letter: colIndexToLetters(idx + 1),
        headerCandidate: candidate,
        sqlName: sanitizeSqlIdentifier(candidate, idx, used),
        inferredType: inferColumnType(typeCounts[idx] ?? { ints: 0, reals: 0, texts: 0 }),
        samples: sampleVals[idx] ?? [],
      };
    });

    const flat = evaluateFlatEligibility(rowCount, colCount, [], headerRow);
    let sqliteReady = false;
    let sqliteFile: string | undefined;
    let sqliteTable: string | undefined;

    if (flat.flatEligible) {
      sqliteTable = 't0';
      sqliteFile = 'table.sqlite';
      const tmpDb = join(targetDir, `.table-${nonce}.sqlite.tmp`);
      const finalDb = join(targetDir, sqliteFile);
      await writeSqliteMirrorFromCsv({
        dbPath: tmpDb,
        tableName: sqliteTable,
        sheetName: 'csv',
        columns,
        csvText: decoded.text,
        delimiter,
        signal,
      });
      await atomicRename(tmpDb, finalDb);
      sqliteReady = true;
    }

    const meta: TabularGridMeta = {
      schemaVersion: 1,
      kind: 'csv',
      encoding: decoded.encoding,
      delimiter,
      sheetCount: 1,
      sheets: [
        {
          index: 0,
          name: 'csv',
          rowCount,
          colCount,
          mergedRanges: [],
          formulaCount: 0,
          missingFormulaCacheCount: 0,
          sampleRows,
          columns,
          flatEligible: flat.flatEligible,
          ...(flat.flatReason ? { flatReason: flat.flatReason } : {}),
          ...(sqliteTable ? { sqliteTable } : {}),
          rowsFile,
        },
      ],
      warnings,
      sqliteReady,
      ...(sqliteFile ? { sqliteFile } : {}),
    };
    return meta;
  }

  // XLSX path: verify actual inflated archive budget before ExcelJS loads the zip.
  await checkTabularArchiveBudget(
    bytes,
    {
      inputBytes: limits.maxInputBytes,
      expandedBytes: limits.maxExpandedBytes,
      entryBytes: limits.maxEntryBytes,
      entries: limits.maxEntries,
    },
    signal,
  );
  signal?.throwIfAborted();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await compatibleXlsxBytes(bytes, signal) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  signal?.throwIfAborted();

  let totalCells = 0;
  const sheetMetas: SheetGridMeta[] = [];
  const sqliteSheets: { tableName: string; sheetName: string; columns: SheetColumnInfo[]; rows: LosslessCell[][] }[] = [];

  for (let sIdx = 0; sIdx < workbook.worksheets.length; sIdx += 1) {
    signal?.throwIfAborted();
    const sheet = workbook.worksheets[sIdx]!;
    const rowCount = sheet.rowCount;
    const colCount = sheet.columnCount;
    if (rowCount > limits.maxRows) {
      throw new Error(`ASSET_LIMIT_EXCEEDED:rows:${sheet.name}:${rowCount}>${limits.maxRows}`);
    }
    if (colCount > limits.maxColumns) {
      throw new Error(`ASSET_LIMIT_EXCEEDED:columns:${sheet.name}:${colCount}>${limits.maxColumns}`);
    }
    totalCells += rowCount * colCount;
    if (totalCells > limits.maxXlsxCells) {
      throw new Error(`ASSET_LIMIT_EXCEEDED:cells:${totalCells}>${limits.maxXlsxCells}`);
    }

    const mergedRanges: string[] = Array.isArray((sheet.model as { merges?: string[] } | undefined)?.merges)
      ? [...(sheet.model as { merges: string[] }).merges]
      : [];

    const rowsFile = `sheets/${sIdx}.ndjson`;
    const tmpNdjson = join(targetDir, `.rows-${sIdx}-${nonce}.tmp`);
    const finalNdjson = join(targetDir, rowsFile);
    const out = createWriteStream(tmpNdjson, { encoding: 'utf8' });

    let formulaCount = 0;
    let missingFormulaCacheCount = 0;
    let headerRow: LosslessCell[] = [];
    const sampleRows: { row: number; cells: Record<string, LosslessCell> }[] = [];
    const typeCounts: { ints: number; reals: number; texts: number }[] = [];
    const sampleVals: string[][] = [];
    const allRowsForSqlite: LosslessCell[][] = [];
    const flatPreviewEligible = mergedRanges.length === 0 && rowCount >= 2 && colCount >= 1;

    try {
      for (let r = 1; r <= rowCount; r += 1) {
        signal?.throwIfAborted();
        const rowValues: LosslessCell[] = Array.from({ length: colCount }, (_, c) => {
          const converted = toLosslessXlsxCell(sheet.getCell(r, c + 1));
          if (converted.isFormula) formulaCount += 1;
          if (converted.missingCache) missingFormulaCacheCount += 1;
          return converted.cell;
        });
        if (r === 1) headerRow = rowValues;
        if (r <= limits.sampleRows) {
          sampleRows.push(buildSampleRowDict(r, rowValues));
        }
        if (r > 1) {
          for (let c = 0; c < colCount; c += 1) {
            if (!typeCounts[c]) typeCounts[c] = { ints: 0, reals: 0, texts: 0 };
            if (!sampleVals[c]) sampleVals[c] = [];
            const classified = strictNumberOrNull(rowValues[c] ?? null);
            if (classified.kind === 'int') typeCounts[c]!.ints += 1;
            else if (classified.kind === 'real') typeCounts[c]!.reals += 1;
            else if (classified.kind === 'text') typeCounts[c]!.texts += 1;
            if (sampleVals[c]!.length < 3) {
              const txt = cellToSampleText(rowValues[c] ?? null);
              if (txt) sampleVals[c]!.push(txt.slice(0, 48));
            }
          }
          if (flatPreviewEligible) allRowsForSqlite.push(rowValues);
        }
        await writeLine(out, `${JSON.stringify(rowValues)}\n`);
      }
      await new Promise<void>((resolve, reject) => {
        out.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      out.destroy();
      await rm(tmpNdjson, { force: true }).catch(() => {});
      throw err;
    }

    await atomicRename(tmpNdjson, finalNdjson);

    const used = new Set<string>();
    const columns: SheetColumnInfo[] = Array.from({ length: colCount }, (_, idx) => {
      const candidate = cellToSampleText(headerRow[idx] ?? null);
      return {
        index: idx + 1,
        letter: colIndexToLetters(idx + 1),
        headerCandidate: candidate,
        sqlName: sanitizeSqlIdentifier(candidate, idx, used),
        inferredType: inferColumnType(typeCounts[idx] ?? { ints: 0, reals: 0, texts: 0 }),
        samples: sampleVals[idx] ?? [],
      };
    });

    const flat = evaluateFlatEligibility(rowCount, colCount, mergedRanges, headerRow);
    const sqliteTable = flat.flatEligible ? `s${sIdx}` : undefined;
    if (flat.flatEligible && sqliteTable) {
      sqliteSheets.push({
        tableName: sqliteTable,
        sheetName: sheet.name,
        columns,
        rows: allRowsForSqlite,
      });
    }

    if (missingFormulaCacheCount > 0) {
      warnings.push(
        `工作表「${sheet.name}」有 ${missingFormulaCacheCount} 个公式单元格缺少缓存计算值（当前运行环境不执行 LibreOffice 公式重算）。`,
      );
    }

    sheetMetas.push({
      index: sIdx,
      name: sheet.name,
      rowCount,
      colCount,
      mergedRanges,
      formulaCount,
      missingFormulaCacheCount,
      sampleRows,
      columns,
      flatEligible: flat.flatEligible,
      ...(flat.flatReason ? { flatReason: flat.flatReason } : {}),
      ...(sqliteTable ? { sqliteTable } : {}),
      rowsFile,
    });
  }

  let sqliteReady = false;
  let sqliteFile: string | undefined;
  if (sqliteSheets.length > 0) {
    sqliteFile = 'table.sqlite';
    const tmpDb = join(targetDir, `.table-${nonce}.sqlite.tmp`);
    const finalDb = join(targetDir, sqliteFile);
    await writeSqliteMirrorFromSheets({ dbPath: tmpDb, sheets: sqliteSheets, signal });
    await atomicRename(tmpDb, finalDb);
    sqliteReady = true;
  }

  if (warnings.length === 0 && sheetMetas.some(s => s.formulaCount > 0)) {
    warnings.push('公式不重新计算，仅保留原始公式与文件内已缓存计算值。');
  }

  return {
    schemaVersion: 1,
    kind: 'xlsx',
    sheetCount: sheetMetas.length,
    sheets: sheetMetas,
    warnings,
    sqliteReady,
    ...(sqliteFile ? { sqliteFile } : {}),
  };
}

async function writeSqliteMirrorFromCsv(params: {
  readonly dbPath: string;
  readonly tableName: string;
  readonly sheetName: string;
  readonly columns: readonly SheetColumnInfo[];
  readonly csvText: string;
  readonly delimiter: CsvDelimiter;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  await mkdir(dirname(params.dbPath), { recursive: true });
  const db = new DatabaseSync(params.dbPath);
  try {
    db.exec('PRAGMA journal_mode = DELETE;');
    db.exec('CREATE TABLE _asset_meta (table_name TEXT PRIMARY KEY, sheet_name TEXT, columns_json TEXT);');
    const colDefs = params.columns
      .map(col => `${quoteIdent(col.sqlName)} ${col.inferredType === 'integer' || col.inferredType === 'real' ? 'REAL' : 'TEXT'}`)
      .join(', ');
    db.exec(`CREATE TABLE ${quoteIdent(params.tableName)} (_row_num INTEGER PRIMARY KEY, ${colDefs});`);
    db.prepare('INSERT INTO _asset_meta (table_name, sheet_name, columns_json) VALUES (?, ?, ?)')
      .run(params.tableName, params.sheetName, JSON.stringify(params.columns));

    const placeholders = params.columns.map(() => '?').join(', ');
    const insert = db.prepare(
      `INSERT INTO ${quoteIdent(params.tableName)} (_row_num, ${params.columns.map(c => quoteIdent(c.sqlName)).join(', ')}) VALUES (?, ${placeholders})`,
    );

    const numColFlags = params.columns.map(c => c.inferredType === 'integer' || c.inferredType === 'real');
    let rowIdx = 0;
    db.exec('BEGIN TRANSACTION;');
    let inTx = true;
    try {
      Papa.parse<string[]>(params.csvText, {
        delimiter: params.delimiter,
        skipEmptyLines: 'greedy',
        step(results, parser) {
          if (params.signal?.aborted) {
            parser.abort();
            return;
          }
          rowIdx += 1;
          if (rowIdx === 1) return; // header row
          const row = results.data;
          const values: (string | number | null)[] = [rowIdx];
          for (let c = 0; c < params.columns.length; c += 1) {
            const raw = row[c] ?? null;
            if (numColFlags[c]) {
              const classified = strictNumberOrNull(raw);
              values.push(classified.kind === 'null' ? null : classified.value);
            } else {
              values.push(raw === '' ? null : raw);
            }
          }
          insert.run(...values);
          if (rowIdx % 2000 === 0) {
            db.exec('COMMIT; BEGIN TRANSACTION;');
          }
        },
      });
      params.signal?.throwIfAborted();
      db.exec('COMMIT;');
      inTx = false;
    } catch (err) {
      if (inTx) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore rollback error */ }
      }
      throw err;
    }
  } finally {
    db.close();
  }
}

async function writeSqliteMirrorFromSheets(params: {
  readonly dbPath: string;
  readonly sheets: readonly {
    tableName: string;
    sheetName: string;
    columns: readonly SheetColumnInfo[];
    rows: readonly (readonly LosslessCell[])[];
  }[];
  readonly signal?: AbortSignal;
}): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  await mkdir(dirname(params.dbPath), { recursive: true });
  const db = new DatabaseSync(params.dbPath);
  try {
    db.exec('PRAGMA journal_mode = DELETE;');
    db.exec('CREATE TABLE _asset_meta (table_name TEXT PRIMARY KEY, sheet_name TEXT, columns_json TEXT);');
    for (const sheet of params.sheets) {
      params.signal?.throwIfAborted();
      const colDefs = sheet.columns
        .map(col => `${quoteIdent(col.sqlName)} ${col.inferredType === 'integer' || col.inferredType === 'real' ? 'REAL' : 'TEXT'}`)
        .join(', ');
      db.exec(`CREATE TABLE ${quoteIdent(sheet.tableName)} (_row_num INTEGER PRIMARY KEY, ${colDefs});`);
      db.prepare('INSERT INTO _asset_meta (table_name, sheet_name, columns_json) VALUES (?, ?, ?)')
        .run(sheet.tableName, sheet.sheetName, JSON.stringify(sheet.columns));
      const placeholders = sheet.columns.map(() => '?').join(', ');
      const insert = db.prepare(
        `INSERT INTO ${quoteIdent(sheet.tableName)} (_row_num, ${sheet.columns.map(c => quoteIdent(c.sqlName)).join(', ')}) VALUES (?, ${placeholders})`,
      );
      const numColFlags = sheet.columns.map(c => c.inferredType === 'integer' || c.inferredType === 'real');
      db.exec('BEGIN TRANSACTION;');
      try {
        for (let r = 0; r < sheet.rows.length; r += 1) {
          params.signal?.throwIfAborted();
          const row = sheet.rows[r]!;
          const values: (string | number | null)[] = [r + 2];
          for (let c = 0; c < sheet.columns.length; c += 1) {
            const raw = row[c] ?? null;
            const classified = strictNumberOrNull(raw);
            if (numColFlags[c]) {
              values.push(classified.kind === 'null' ? null : classified.value);
            } else {
              values.push(raw === null ? null : cellToSampleText(raw));
            }
          }
          insert.run(...values);
          if ((r + 1) % 2000 === 0) db.exec('COMMIT; BEGIN TRANSACTION;');
        }
        db.exec('COMMIT;');
      } catch (err) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw err;
      }
    }
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Legacy / compatibility helpers retained from `workdsh-tabular`
// ---------------------------------------------------------------------------

export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: TextEncoding; binary: boolean } {
  return decodeTextBytes(bytes, { allowLossy: false });
}

export function parseCsv(text: string, limits: CsvLimits = csvLimits): CsvTable {
  const result = Papa.parse<string[]>(text, {
    delimiter: '',
    delimitersToGuess: DELIMITERS,
    skipEmptyLines: 'greedy',
    preview: limits.rows + 1,
  });
  const delimiter: CsvDelimiter = result.meta.delimiter === ';' || result.meta.delimiter === '\t'
    ? result.meta.delimiter
    : ',';
  let rawWidth = 0;
  for (const row of result.data) if (row.length > rawWidth) rawWidth = row.length;
  const columns = Math.min(rawWidth, limits.columns);
  const capacity = Math.max(1, Math.floor(limits.cells / Math.max(columns, 1)));
  const shown = result.data.slice(0, Math.min(limits.rows, capacity));
  const clip = (row: string[]): string[] => (row.length > columns ? row.slice(0, columns) : row);
  return {
    header: clip(shown[0] ?? []),
    rows: shown.slice(1).map(clip),
    columns,
    delimiter,
    truncatedRows: result.data.length > shown.length,
    truncatedColumns: rawWidth > limits.columns,
  };
}

/** Bounded primitive-only workbook export used by `emitTable()` and `quality-analysis`. */
export async function writeWorksheetTables(tables: readonly ExportTableInput[], signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  if (!Array.isArray(tables) || tables.length < 1 || tables.length > 20) {
    throw new Error('WORKBOOK_EXPORT_TABLES_INVALID');
  }
  let cells = 0;
  let inputBytes = 0;
  const names = new Set<string>();
  const validText = (value: unknown): value is string =>
    typeof value === 'string'
    && value.length <= 32767
    && [...value].every(c => {
      const n = c.codePointAt(0)!;
      return n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff);
    });
  for (const table of tables) {
    signal?.throwIfAborted();
    if (
      !table
      || typeof table !== 'object'
      || Object.keys(table).sort().join(',') !== 'headers,name,rows'
      || typeof table.name !== 'string'
      || !table.name.trim()
      || table.name.length > 31
      || /[\\/:*?\[\]]/.test(table.name)
      || table.name.startsWith("'")
      || table.name.endsWith("'")
      || !validText(table.name)
      || names.has(table.name.toLowerCase())
      || !Array.isArray(table.headers)
      || table.headers.length < 1
      || table.headers.length > 120
      || table.headers.some((v: unknown) => !validText(v))
      || !Array.isArray(table.rows)
      || table.rows.length > 10000
    ) {
      throw new Error('WORKBOOK_EXPORT_TABLE_INVALID');
    }
    names.add(table.name.toLowerCase());
    inputBytes += Buffer.byteLength(table.name) + table.headers.reduce((n: number, v: string) => n + Buffer.byteLength(v), 0);
    cells += (table.rows.length + 1) * table.headers.length;
    if (cells > 200000) throw new Error('WORKBOOK_EXPORT_CELL_LIMIT');
    for (const row of table.rows) {
      signal?.throwIfAborted();
      if (
        !Array.isArray(row)
        || row.length !== table.headers.length
        || row.some(v => !(v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || validText(v)))
      ) {
        throw new Error('WORKBOOK_EXPORT_VALUE_INVALID');
      }
      inputBytes += row.reduce((n, v) => n + (typeof v === 'string' ? Buffer.byteLength(v) : 8), 0);
      if (inputBytes > 8 * 1024 * 1024) throw new Error('WORKBOOK_EXPORT_INPUT_BYTE_LIMIT');
    }
  }
  const workbook = new ExcelJS.Workbook();
  for (const table of tables) {
    signal?.throwIfAborted();
    const sheet = workbook.addWorksheet(table.name);
    sheet.addRow([...table.headers]);
    for (const row of table.rows) {
      signal?.throwIfAborted();
      sheet.addRow([...row]);
    }
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
  }
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
  signal?.throwIfAborted();
  if (bytes.length > 8 * 1024 * 1024) throw new Error('WORKBOOK_EXPORT_BYTE_LIMIT');
  return bytes;
}

const escapeMd = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '&#124;')
    .replace(/\r?\n/g, '<br>');

const tableMarkdown = (rows: readonly (readonly unknown[])[]): string => {
  if (!rows.length) return '';
  const width = Math.max(1, ...rows.map(row => row.length));
  const lines = rows.map(row => `| ${Array.from({ length: width }, (_, i) => escapeMd(row[i])).join(' | ')} |`);
  lines.splice(1, 0, `| ${Array(width).fill('---').join(' | ')} |`);
  return lines.join('\n');
};

/**
 * Legacy bounded Markdown preview extractor. DO NOT use for numeric calculation!
 * Prefer `deriveTabularToDirectory` + `table_inspect` / `table_exec`.
 */
export async function extractTabularText(
  kind: 'csv' | 'xlsx',
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<{ markdown: string; warnings: readonly string[] }> {
  signal?.throwIfAborted();
  if (kind === 'csv') {
    const decoded = decodeTextBytes(bytes, { rejectBinary: true, errorCode: 'library/invalid-csv' });
    const table = parseCsv(decoded.text);
    const warnings: string[] = [];
    if (decoded.encoding === 'gb18030') warnings.push('原 CSV 非 UTF-8 编码，已按 GB18030 自动解码。');
    if (table.truncatedRows || table.truncatedColumns) {
      warnings.push('CSV 检索摘要仅包含前缀：最多 1500 行、120 列、24000 单元格；精确计算请使用 table_inspect / table_exec 读取完整数据。');
    }
    return { markdown: `${tableMarkdown(table.header.length ? [table.header, ...table.rows] : [])}\n`, warnings };
  }
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await compatibleXlsxBytes(bytes, signal) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  signal?.throwIfAborted();
  const sections: string[] = [];
  const warnings = ['公式不重新计算，仅提取已有缓存结果；精确计算请使用 table_inspect / table_exec。'];
  let cells = 0;
  let sheetCount = 0;
  let truncated = false;
  workbook.eachSheet(sheet => {
    signal?.throwIfAborted();
    if (++sheetCount > 20 || cells >= csvLimits.cells) {
      truncated = true;
      return;
    }
    const width = Math.min(csvLimits.columns, sheet.columnCount);
    const count = Math.min(csvLimits.rows, sheet.rowCount, Math.floor((csvLimits.cells - cells) / Math.max(1, width)));
    if (width < sheet.columnCount || count < sheet.rowCount) truncated = true;
    const rows: string[][] = [];
    for (let r = 1; r <= count; r += 1) {
      signal?.throwIfAborted();
      const row: string[] = [];
      for (let c = 1; c <= width; c += 1) {
        row.push(sheet.getCell(r, c).text);
        cells += 1;
      }
      rows.push(row);
    }
    sections.push(`## ${escapeMd(sheet.name)}\n\n${tableMarkdown(rows)}`);
  });
  if (truncated) warnings.push('XLSX 检索摘要仅包含前缀：最多 20 个工作表、每表 1500 行/120 列、总计 24000 单元格；完整原件已保留。');
  return { markdown: `${sections.join('\n\n')}\n`, warnings };
}

/** Structured reader preserved for `workdsh-plugin-quality-analysis`. */
export async function readWorksheetTable(
  bytes: Uint8Array,
  options: {
    worksheet?: string;
    headerRow?: number;
    limits?: { rows?: number; columns?: number; cells?: number };
    archiveLimits?: { inputBytes?: number; expandedBytes?: number; entryBytes?: number; entries?: number };
  } = {},
  signal?: AbortSignal,
): Promise<
  | { status: 'worksheet_required'; worksheets: string[] }
  | {
      status: 'ready';
      worksheets: string[];
      worksheet: string;
      headerRow: number;
      headers: string[];
      rows: (string | number | boolean | null)[][];
      valuePolicy: 'native-primitives-dates-iso-formulas-rejected';
    }
> {
  signal?.throwIfAborted();
  await checkTabularArchiveBudget(bytes, options.archiveLimits, signal);
  const headerRow = options.headerRow ?? 1;
  if (!Number.isInteger(headerRow) || headerRow < 1) throw new Error('INVALID_HEADER_ROW');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await compatibleXlsxBytes(bytes, signal) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  signal?.throwIfAborted();
  const worksheets = workbook.worksheets.map(sheet => sheet.name);
  if (!options.worksheet && worksheets.length !== 1) return { status: 'worksheet_required', worksheets };
  const sheet = workbook.getWorksheet(options.worksheet ?? worksheets[0]);
  if (!sheet) throw new Error('WORKSHEET_NOT_FOUND');
  if (headerRow > sheet.rowCount) throw new Error('INVALID_HEADER_ROW');
  const limits = { rows: 10000, columns: 50, cells: 500000, ...options.limits };
  for (const limit of Object.values(limits)) if (!Number.isInteger(limit) || limit < 1) throw new Error('INVALID_TABLE_LIMIT');
  const width = sheet.columnCount;
  const count = sheet.rowCount - headerRow;
  if (width > limits.columns || count > limits.rows || (count + 1) * width > limits.cells) {
    throw new Error('DATASET_LIMIT');
  }
  const value = (cell: ExcelJS.Cell): string | number | boolean | null => {
    if (cell.isMerged) throw new Error('WORKSHEET_MERGED_CELLS');
    const v = cell.value;
    if (v === null || v === undefined) return null;
    if (typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (v instanceof Date && Number.isFinite(v.getTime())) return v.toISOString();
    if (typeof v === 'object') {
      if ('formula' in v || 'sharedFormula' in v) throw new Error('WORKSHEET_FORMULA_REQUIRES_EVALUATION');
      if ('error' in v) throw new Error('WORKSHEET_ERROR_VALUE');
      if ('richText' in v && Array.isArray((v as { richText: unknown }).richText)) {
        return (v as { richText: { text?: string }[] }).richText.map(part => part.text ?? '').join('');
      }
      if ('hyperlink' in v && typeof (v as { text?: unknown }).text === 'string') {
        return (v as { text: string }).text;
      }
    }
    throw new Error('WORKSHEET_VALUE_UNSUPPORTED');
  };
  const readRow = (r: number): (string | number | boolean | null)[] =>
    Array.from({ length: width }, (_, c) => value(sheet.getCell(r, c + 1)));
  const headers = readRow(headerRow).map(v => String(v ?? ''));
  const rows: (string | number | boolean | null)[][] = [];
  for (let r = headerRow + 1; r <= sheet.rowCount; r += 1) {
    signal?.throwIfAborted();
    rows.push(readRow(r));
  }
  return {
    status: 'ready',
    worksheets,
    worksheet: sheet.name,
    headerRow,
    headers,
    rows,
    valuePolicy: 'native-primitives-dates-iso-formulas-rejected',
  };
}
