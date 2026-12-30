import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, constants as sqliteConstants } from 'node:sqlite';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {
  ALL_ASSET_EXTENSIONS,
  DEFAULT_INGEST_FORMATS,
  INDEXABLE_EXTENSIONS,
  TABULAR_ASSETS_ENABLED,
  buildUploadAccept,
  cellAddress,
  checkArchiveBudget,
  convertToMarkdown,
  decodeTextBytes,
  deriveAndCacheAsset,
  expandMergedCells,
  isSupportedAssetExtension,
  mediaTypeForFile,
  parseA1Range,
  parseNum,
  readDerivedMarkdownFull,
  readDerivedMarkdownSlice,
  readDerivedMeta,
  readTableRowsRange,
  safeZip,
  sqliteMirrorPath,
  writeWorksheetTables,
} from '../dist/index.js';

/** Encode a JS string as GBK bytes using a known mapping for Chinese test fixtures. */
function gbkBytesForTitleAndBody() {
  // GBK bytes for: "# 标题\n这是GBK中文测试内容\n"
  return new Uint8Array([
    0x23, 0x20, 0xb1, 0xea, 0xcc, 0xe2, 0x0a,
    0xd5, 0xe2, 0xca, 0xc7, 0x47, 0x42, 0x4b, 0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0xc4, 0xda, 0xc8, 0xdd, 0x0a,
  ]);
}

async function makeZip(files) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) {
    zip.file(name, content);
  }
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
}

test('single format registry exposes unified documents, media, MIME, accept strings, and enforces compile-time tabular gate', () => {
  assert.equal(TABULAR_ASSETS_ENABLED, false);
  assert.ok(INDEXABLE_EXTENSIONS.includes('.md'));
  assert.ok(INDEXABLE_EXTENSIONS.includes('.markdown'));
  assert.equal(INDEXABLE_EXTENSIONS.includes('.csv'), false);
  assert.equal(INDEXABLE_EXTENSIONS.includes('.xlsx'), false);
  assert.deepEqual(DEFAULT_INGEST_FORMATS, INDEXABLE_EXTENSIONS);
  assert.ok(ALL_ASSET_EXTENSIONS.includes('.png'));
  assert.ok(ALL_ASSET_EXTENSIONS.includes('.mp3'));
  assert.ok(ALL_ASSET_EXTENSIONS.includes('.mp4'));
  assert.equal(ALL_ASSET_EXTENSIONS.includes('.csv'), false);
  assert.equal(ALL_ASSET_EXTENSIONS.includes('.xlsx'), false);
  assert.equal(isSupportedAssetExtension('report.xlsx'), false);
  assert.equal(isSupportedAssetExtension('report.csv'), false);
  assert.equal(isSupportedAssetExtension('report.xlsx', { enableTabular: true }), true);
  assert.equal(isSupportedAssetExtension('report.csv', { enableTabular: true }), true);
  // MIME lookup still works for downloading legacy originals.
  assert.equal(mediaTypeForFile('report.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(mediaTypeForFile('notes.markdown'), 'text/markdown; charset=utf-8');
  assert.equal(mediaTypeForFile('song.mp3'), 'audio/mpeg');

  // Default accept omits tabular formats cleanly when gated off.
  const defaultAccept = buildUploadAccept(['document', 'table']);
  assert.doesNotMatch(defaultAccept, /\.csv/);
  assert.doesNotMatch(defaultAccept, /\.xlsx/);
  assert.match(defaultAccept, /\.markdown/);
  assert.doesNotMatch(defaultAccept, /\.mp4/);
  assert.match(buildUploadAccept(), /\.mp4/);

  // Explicit enableTabular: true preserves full tabular registry for future rollout.
  const enabledAccept = buildUploadAccept(['document', 'table'], { enableTabular: true });
  assert.match(enabledAccept, /\.csv/);
  assert.match(enabledAccept, /\.xlsx/);
});

test('unified text decoder handles UTF-8 BOM, UTF-16LE, strict UTF-8, GBK/GB18030, and rejects binary', async () => {
  const gbk = gbkBytesForTitleAndBody();
  const decoded = decodeTextBytes(gbk, { normalizeNewlines: true });
  assert.equal(decoded.encoding, 'gb18030');
  assert.match(decoded.text, /# 标题/);
  assert.match(decoded.text, /这是GBK中文测试内容/);

  const converted = await convertToMarkdown('markdown', gbk);
  assert.match(converted.markdown, /这是GBK中文测试内容/);
  assert.ok(converted.warnings.some(w => /GB18030/.test(w)));

  const utf8Bom = new Uint8Array(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('你好\r\n世界', 'utf8')]));
  const bomDecoded = decodeTextBytes(utf8Bom, { normalizeNewlines: true });
  assert.equal(bomDecoded.encoding, 'utf-8-bom');
  assert.equal(bomDecoded.text, '你好\n世界');

  const utf16 = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('表格,数值', 'utf16le')]));
  assert.equal(decodeTextBytes(utf16).encoding, 'utf-16le');

  assert.throws(() => decodeTextBytes(new Uint8Array([0x41, 0x00, 0x42]), { rejectBinary: true }), /library\/invalid-text/);
});

test('safeZip and checkArchiveBudget reject zip bombs, ratio bombs, path traversal, and invalid files', async () => {
  const okZip = await makeZip({ 'a.xml': 'a'.repeat(100_000), 'b.xml': 'b'.repeat(100_000) });
  assert.equal((await checkArchiveBudget(okZip)).expandedBytes, 200_000);
  await assert.rejects(checkArchiveBudget(okZip, { entryBytes: 50_000 }), /ARCHIVE_SINGLE_ENTRY_LIMIT/);
  await assert.rejects(checkArchiveBudget(okZip, { entryBytes: 150_000, expandedBytes: 150_000 }), /ARCHIVE_EXPANDED_LIMIT/);
  await assert.rejects(checkArchiveBudget(okZip, { entries: 1 }), /ARCHIVE_ENTRY_LIMIT/);
  await assert.rejects(checkArchiveBudget(okZip, { inputBytes: 1 }), /ARCHIVE_INPUT_LIMIT/);

  const ratioBomb = await makeZip({ 'huge.xml': '0'.repeat(2 * 1024 * 1024) });
  await assert.rejects(safeZip(ratioBomb), /library\/archive-limit/);

  const traversal = await makeZip({ '../evil.xml': 'x' });
  await assert.rejects(safeZip(traversal), /library\/archive-path/);
  await assert.rejects(checkArchiveBudget(new Uint8Array([1, 2, 3])), /ARCHIVE_INVALID/);
});

test('parseNum, cellAddress, parseA1Range, and expandMergedCells handle enterprise dirty spreadsheets', () => {
  assert.equal(parseNum('1,234.56'), 1234.56);
  assert.equal(parseNum('12.3%'), 0.123);
  assert.equal(parseNum('¥1,200'), 1200);
  assert.equal(parseNum('(500.5)'), -500.5);
  assert.equal(parseNum('-'), null);
  assert.equal(parseNum('—'), null);
  assert.equal(parseNum('/'), null);
  assert.equal(parseNum('N/A'), null);
  assert.equal(parseNum(''), null);
  assert.equal(cellAddress(1, 1), 'A1');
  assert.equal(cellAddress(12, 27), 'AA12');
  assert.deepEqual(parseA1Range('B2:D5', 100, 20), { startRow: 2, endRow: 5, startCol: 2, endCol: 4 });

  const expanded = expandMergedCells(
    [
      ['华东', '1月', 100],
      [null, '2月', 120],
      ['华南', '1月', 80],
    ],
    ['A1:A2'],
    1,
    1,
  );
  assert.equal(expanded[1][0], '华东');
  assert.equal(expanded[2][0], '华南');
});

test('dirty xlsx with merged multi-row headers, subtotal rows, percentage strings, and missing formula cache derives losslessly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asset-core-xlsx-'));
  try {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('销售明细');
    ws.addRow(['2025年销售报表（单位：万元）', null, null, null]);
    ws.mergeCells('A1:D1');
    ws.addRow(['大区', '期间', '销售额', '占比']);
    ws.addRow(['华东', '2025-01', '1,200', '40%']);
    ws.addRow([null, '2025-02', '1,800', '60%']);
    ws.mergeCells('A3:A4');
    ws.addRow(['合计', null, { formula: 'SUM(C3:C4)' }, '100%']); // missing cached value!
    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());

    const meta = await deriveAndCacheAsset({ cacheRoot: root, name: 'dirty-sales.xlsx', bytes, enableTabular: true });
    assert.equal(meta.status, 'ready');
    assert.equal(meta.category, 'table');
    assert.ok(meta.gridMeta);
    const sheet = meta.gridMeta.sheets[0];
    assert.equal(sheet.name, '销售明细');
    assert.equal(sheet.rowCount, 5);
    assert.ok(sheet.mergedRanges.includes('A1:D1'));
    assert.ok(sheet.mergedRanges.includes('A3:A4'));
    assert.equal(sheet.formulaCount, 1);
    assert.equal(sheet.missingFormulaCacheCount, 1);
    assert.equal(sheet.flatEligible, false);
    assert.equal(sheet.flatReason, 'contains_merged_cells');
    assert.ok(meta.warnings.some(w => /缺少缓存计算值/.test(w)));

    // Subtotal row MUST NOT be dropped, and merged region A3:A4 expands cleanly on partial reads.
    const partial = await readTableRowsRange({
      cacheRoot: root,
      sha256: meta.sha256,
      sheetIndex: 0,
      range: 'A4:D5',
      expandMerged: true,
    });
    assert.equal(partial.rows[0][0], '华东');
    assert.equal(partial.rows[1][0], '合计');
    assert.equal(parseNum(partial.rows[0][2]), 1800);
    assert.equal(parseNum(partial.rows[0][3]), 0.6);
    assert.deepEqual(partial.rows[1][2], { formula: 'SUM(C3:C4)', missingCache: true });

    // Idempotent cache hit returns same object.
    const cached = await readDerivedMeta(root, meta.sha256);
    assert.equal(cached?.sha256, meta.sha256);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('100,000-row CSV derives without truncation into immutable read-only SQLite supporting LAG/LEAD and blocks writes/ATTACH', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asset-core-csv100k-'));
  try {
    const lines = ['month,region,amount'];
    for (let i = 0; i < 100_000; i += 1) {
      const m = `${2024 + Math.floor((i % 24) / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
      const region = Math.floor(i / 24) % 2 === 0 ? 'East' : 'West';
      lines.push(`${m},${region},${10 + (i % 7)}`);
    }
    const bytes = new TextEncoder().encode(lines.join('\n'));
    const meta = await deriveAndCacheAsset({ cacheRoot: root, name: 'sales-100k.csv', bytes, enableTabular: true });
    assert.equal(meta.status, 'ready');
    assert.equal(meta.gridMeta?.sheets[0].rowCount, 100_001);
    assert.equal(meta.gridMeta?.sqliteReady, true);

    const dbPath = sqliteMirrorPath(root, meta.sha256, meta.gridMeta);
    assert.ok(dbPath);

    // Concurrent read-only connections must succeed without locking.
    let hasAuthorizer = false;
    const openRo = () => {
      const db = new DatabaseSync(':memory:');
      const safePath = dbPath.replace(/\\/g, '/').replace(/'/g, "''");
      db.exec(`ATTACH DATABASE 'file:${safePath}?mode=ro' AS t0;`);
      db.exec('PRAGMA query_only = ON;');
      if (typeof db.setAuthorizer === 'function') {
        hasAuthorizer = true;
        const allowed = new Set([
          sqliteConstants.SQLITE_SELECT,
          sqliteConstants.SQLITE_READ,
          sqliteConstants.SQLITE_FUNCTION,
          sqliteConstants.SQLITE_RECURSIVE,
        ]);
        db.setAuthorizer(action => (allowed.has(action) ? sqliteConstants.SQLITE_OK : sqliteConstants.SQLITE_DENY));
      }
      return db;
    };

    const [a, b] = [openRo(), openRo()];
    try {
      const totalA = a.prepare('SELECT COUNT(*) AS n, SUM(amount) AS s FROM t0.t0').get();
      const totalB = b.prepare('SELECT COUNT(*) AS n, SUM(amount) AS s FROM t0.t0').get();
      assert.equal(totalA.n, 100_000);
      assert.equal(totalB.n, 100_000);
      assert.equal(totalA.s, totalB.s);

      // CTE + LAG/LEAD YoY/MoM calculation
      const monthly = a.prepare(`
        WITH m AS (
          SELECT month, SUM(amount) AS rev FROM t0.t0 WHERE region = 'East' GROUP BY month
        )
        SELECT month, rev,
               LAG(rev, 1) OVER (ORDER BY month) AS prev_month,
               LAG(rev, 12) OVER (ORDER BY month) AS prev_year
        FROM m ORDER BY month
      `).all();
      assert.equal(monthly.length, 24);
      assert.equal(monthly[0].prev_month, null);
      assert.ok(monthly[1].prev_month !== null);
      assert.ok(monthly[12].prev_year !== null);

      // Security: writes MUST be blocked (and ATTACH MUST be blocked when Node exposes setAuthorizer).
      assert.throws(() => a.exec("INSERT INTO t0.t0 (_row_num, month, region, amount) VALUES (999999, 'x', 'y', 1)"), /not authorized|readonly/i);
      if (hasAuthorizer) {
        assert.throws(() => a.exec(`ATTACH DATABASE ':memory:' AS evil`), /not authorized/i);
      }
    } finally {
      a.close();
      b.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('derived cache paginates large docs, fails open on unsupported/corrupt files, and enforces explicit limits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asset-core-cache-'));
  try {
    const doc = `# 章节一\n\n${'内容段落。'.repeat(2000)}\n\n# 章节二\n\n结尾。`;
    const meta = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'long.md',
      bytes: new TextEncoder().encode(doc),
    });
    assert.equal(meta.status, 'ready');
    assert.equal(meta.outline?.length, 2);

    const p1 = await readDerivedMarkdownSlice(root, meta.sha256, 0, 5000);
    assert.equal(p1.hasMore, true);
    const p2 = await readDerivedMarkdownSlice(root, meta.sha256, p1.nextOffset, 10000);
    assert.equal(p2.hasMore, false);
    assert.equal(p1.content + p2.content, doc);

    // Unsupported format fails open cleanly.
    const unsupported = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'legacy.xls',
      bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
    });
    assert.equal(unsupported.status, 'failed');
    assert.equal(unsupported.errorCode, 'asset/unsupported-format');

    // Gated tabular formats fail open as unsupported when compile-time gate is off.
    const gatedCsv = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'gated.csv',
      bytes: new TextEncoder().encode('a,b\n1,2\n'),
    });
    assert.equal(gatedCsv.status, 'failed');
    assert.equal(gatedCsv.errorCode, 'asset/unsupported-format');
    assert.equal(gatedCsv.gridMeta, undefined);

    // Explicit row limit rejects rather than silently truncating.
    const csv = 'a,b\n' + '1,2\n'.repeat(20);
    const limited = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'overlimit.csv',
      bytes: new TextEncoder().encode(csv),
      tabularLimits: { maxRows: 10 },
      enableTabular: true,
    });
    assert.equal(limited.status, 'failed');
    assert.match(limited.errorCode ?? '', /ASSET_LIMIT_EXCEEDED/);

    // Media original stores metadata without parsing.
    const png = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'photo.png',
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    assert.equal(png.status, 'ready');
    assert.equal(png.category, 'media');

    // Bounded XLSX writer round-trips.
    const outXlsx = await writeWorksheetTables([{ name: 'Summary', headers: ['k', 'v'], rows: [['a', 1], ['b', 2]] }]);
    assert.ok(outXlsx.byteLength > 100);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('P0-5 / P0-6 / P1-10: full markdown read >64k, no silent row truncation, and sha256+kind cache isolation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asset-core-m74-'));
  try {
    // 1. P0-5: document >64k chars reads completely via readDerivedMarkdownFull (not truncated at 64k)
    const longDoc = `${'甲'.repeat(80_000)}TAIL_MARKER_999`;
    const docMeta = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'policy.md',
      bytes: new TextEncoder().encode(longDoc),
    });
    const full = await readDerivedMarkdownFull(root, docMeta.sha256, 4_000_000, docMeta.kind);
    assert.equal(full.length, longDoc.length);
    assert.ok(full.endsWith('TAIL_MARKER_999'));
    await assert.rejects(
      () => readDerivedMarkdownFull(root, docMeta.sha256, 10_000, docMeta.kind),
      /ASSET_DOC_TOO_LARGE/,
    );

    // 2. P0-6: readTableRowsRange refuses silent truncation when requested span > maxRows
    const rowsCsv = ['a,b', ...Array.from({ length: 120 }, (_, i) => `${i + 1},10`)].join('\n');
    const tblMeta = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'rows.csv',
      bytes: new TextEncoder().encode(rowsCsv),
      enableTabular: true,
    });
    await assert.rejects(
      () => readTableRowsRange({ cacheRoot: root, sha256: tblMeta.sha256, kind: 'csv', sheetIndex: 0, maxRows: 50 }),
      /TABLE_SLICE_TOO_LARGE/,
    );
    const page1 = await readTableRowsRange({
      cacheRoot: root,
      sha256: tblMeta.sha256,
      kind: 'csv',
      sheetIndex: 0,
      range: '1:50',
      maxRows: 50,
    });
    assert.equal(page1.rows.length, 50);
    assert.equal(page1.hasMore, true);

    // 3. P1-10: identical bytes uploaded first as unsupported `.bin` then as `.csv` and `.txt` do not poison each other
    const sharedBytes = new TextEncoder().encode('k,v\nA,1\nB,2\n');
    const binMeta = await deriveAndCacheAsset({ cacheRoot: root, name: 'raw.bin', bytes: sharedBytes });
    assert.equal(binMeta.status, 'failed');
    assert.equal(binMeta.kind, 'unknown');

    const csvMeta = await deriveAndCacheAsset({ cacheRoot: root, name: 'data.csv', bytes: sharedBytes, enableTabular: true });
    assert.equal(csvMeta.status, 'ready');
    assert.equal(csvMeta.kind, 'csv');
    assert.equal(csvMeta.category, 'table');

    const txtMeta = await deriveAndCacheAsset({ cacheRoot: root, name: 'notes.txt', bytes: sharedBytes });
    assert.equal(txtMeta.status, 'ready');
    assert.equal(txtMeta.kind, 'text');
    assert.equal(txtMeta.category, 'document');
    assert.equal(await readDerivedMarkdownFull(root, txtMeta.sha256, 100_000, 'text'), 'k,v\nA,1\nB,2\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function buildMinimalValidPdf(text) {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body, 'ascii');
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, 'ascii'));
}

test('P0-1 / P0-2: PDF mounts globalThis.pdfjsWorker and preserves caller bytes & meta.bytes > 0', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-pdf-'));
  try {
    const pdfBytes = buildMinimalValidPdf('VERIFY-PDF-CORE-2026');
    const originalLen = pdfBytes.byteLength;
    assert.ok(originalLen > 100);

    const meta = await deriveAndCacheAsset({
      cacheRoot: root,
      name: 'sample.pdf',
      bytes: pdfBytes,
    });
    assert.equal(meta.status, 'ready');
    assert.equal(meta.kind, 'pdf');
    assert.equal(meta.category, 'document');
    // Caller buffer MUST NOT be detached/zeroed by pdfjs transfer
    assert.equal(pdfBytes.byteLength, originalLen);
    assert.equal(meta.bytes, originalLen);
    assert.ok(globalThis.pdfjsWorker?.WorkerMessageHandler);

    const persisted = await readDerivedMeta(root, meta.sha256, 'pdf');
    assert.equal(persisted?.bytes, originalLen);
    const full = await readDerivedMarkdownFull(root, meta.sha256, 100_000, 'pdf');
    assert.match(full, /VERIFY-PDF-CORE-2026/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
