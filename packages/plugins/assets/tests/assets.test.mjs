import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { Context } from '@deepseek-ai/cordis';
import { KaiwuAttachmentStore } from '../dist/attachment.js';
import {
  apply as applyAssets,
  createHandleRegistry,
  inspectResolvedTables,
  runTableExec,
} from '../dist/index.js';
import { deriveAndCacheAsset, readDerivedMarkdownSlice } from 'workdsh-asset-core';

async function makeDirtySalesXlsx() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('销售表');
  ws.addRow(['2025年销售统计表', null, null, null]);
  ws.mergeCells('A1:D1');
  ws.addRow(['区域', '月份', '金额', '环比']);
  ws.addRow(['华东', '2025-01', '1,000', '-']);
  ws.addRow([null, '2025-02', '1,250', '25%']);
  ws.addRow(['合计', null, { formula: 'SUM(C3:C4)' }, null]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

test('KaiwuAttachmentStore preserves verbatim bytes, caches sha256 derivation, and fails open', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-att-'));
  const ctx = new Context();
  try {
    await ctx.plugin(KaiwuAttachmentStore, {
      dshHome: join(root, 'home'),
      assetsCacheRoot: join(root, 'cache'),
    });
    const raw = new TextEncoder().encode('# Hello\nworld\n');
    const ref = await ctx.attachments.saveFile({ name: 'note.md', data: raw });
    const hostPath = ctx.attachments.fileHostPath(ref);
    assert.ok(hostPath);
    assert.deepEqual(new Uint8Array(await readFile(hostPath)), raw);

    const meta = await ctx.attachments.ensureDerived(ref);
    assert.equal(meta?.status, 'ready');
    assert.equal(meta?.category, 'document');

    // Unsupported file MUST save cleanly and fail open.
    const xlsBytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0x01, 0x02]);
    const xlsRef = await ctx.attachments.saveFile({ name: 'old.xls', data: xlsBytes });
    const xlsMeta = await ctx.attachments.ensureDerived(xlsRef);
    assert.equal(xlsMeta?.status, 'failed');
    assert.equal(xlsMeta?.errorCode, 'asset/unsupported-format');
    assert.deepEqual(new Uint8Array(await readFile(ctx.attachments.fileHostPath(xlsRef))), xlsBytes);
  } finally {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('table_inspect + table_exec compute dirty xlsx, 100k CSV YoY/MoM, multi-table joins, and emitTable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-texec-'));
  try {
    // 1. Dirty xlsx
    const xlsxBytes = await makeDirtySalesXlsx();
    const xlsxMeta = await deriveAndCacheAsset({ cacheRoot: root, name: 'dirty.xlsx', bytes: xlsxBytes });
    const registry = createHandleRegistry(root);
    const locXlsx = await registry.resolve(`sha256:${xlsxMeta.sha256}`);
    assert.ok(locXlsx);
    const inspected = inspectResolvedTables([locXlsx]);
    assert.equal(inspected[0].sheets[0].mergedRanges.length, 1);
    assert.equal(inspected[0].sheets[0].missingFormulaCacheCount, 1);
    assert.equal(inspected[0].sheets[0].flatEligible, false);

    const dirtyRes = await runTableExec({
      locations: [locXlsx],
      cacheRoot: root,
      code: `
        const data = await sheet(0, 0).expandMerged('A3:D5');
        const jan = parseNum(data.rows[0][2]);
        const feb = parseNum(data.rows[1][2]);
        const pct = parseNum(data.rows[1][3]);
        const mom = (feb - jan) / jan;
        const sumOk = (jan + feb) === 2250;
        const artifact = await emitTable([{ name: 'Result', headers: ['jan', 'feb', 'mom'], rows: [[jan, feb, mom]] }]);
        return { jan, feb, pct, mom, sumOk, artifactBytes: artifact.bytes };
      `,
    });
    assert.equal(dirtyRes.ok, true, dirtyRes.error);
    assert.equal(dirtyRes.result.jan, 1000);
    assert.equal(dirtyRes.result.feb, 1250);
    assert.equal(dirtyRes.result.pct, 0.25);
    assert.equal(dirtyRes.result.mom, 0.25);
    assert.equal(dirtyRes.result.sumOk, true);
    assert.ok(dirtyRes.result.artifactBytes > 100);
    assert.equal(dirtyRes.artifacts.length, 1);
    // Ensure ExperimentalWarning does not pollute logs or return.
    assert.ok(!dirtyRes.logs.some(l => /ExperimentalWarning/.test(l)));

    // 2. Two CSV tables: 100k current + historical for multi-handle YoY join
    const linesA = ['month,val'];
    for (let i = 0; i < 100_000; i += 1) {
      linesA.push(`2025-${String((i % 12) + 1).padStart(2, '0')},10`);
    }
    const linesB = ['month,val'];
    for (let m = 1; m <= 12; m += 1) {
      linesB.push(`2024-${String(m).padStart(2, '0')},8000`);
    }
    const metaA = await deriveAndCacheAsset({ cacheRoot: root, name: 'cur100k.csv', bytes: new TextEncoder().encode(linesA.join('\n')) });
    const metaB = await deriveAndCacheAsset({ cacheRoot: root, name: 'hist2024.csv', bytes: new TextEncoder().encode(linesB.join('\n')) });
    const locA = await registry.resolve(`sha256:${metaA.sha256}`);
    const locB = await registry.resolve(`sha256:${metaB.sha256}`);

    const joinRes = await runTableExec({
      locations: [locA, locB],
      cacheRoot: root,
      code: `
        const rows = await sql(\`
          WITH cur AS (SELECT month, SUM(val) AS c FROM t0.t0 GROUP BY month),
               prev AS (SELECT month, SUM(val) AS p FROM t1.t0 GROUP BY month)
          SELECT cur.month, cur.c, prev.p,
                 LAG(cur.c) OVER (ORDER BY cur.month) AS prev_m
          FROM cur
          LEFT JOIN prev ON substr(cur.month, 6, 2) = substr(prev.month, 6, 2)
          ORDER BY cur.month
        \`);
        const total = await sql('SELECT COUNT(*) AS n FROM t0.t0');
        return { count: total[0].n, months: rows.length, jan: rows[0] };
      `,
    });
    assert.equal(joinRes.ok, true, joinRes.error);
    assert.equal(joinRes.result.count, 100_000);
    assert.equal(joinRes.result.months, 12);
    assert.equal(joinRes.result.jan.p, 8000);
    assert.equal(joinRes.result.jan.prev_m, null);

    // 3. Concurrent read-only table_exec against same SQLite mirror
    const [c1, c2] = await Promise.all([
      runTableExec({ locations: [locA], cacheRoot: root, code: `return (await sql('SELECT COUNT(*) AS n FROM t0.t0'))[0].n;` }),
      runTableExec({ locations: [locA], cacheRoot: root, code: `return (await sql('SELECT SUM(val) AS s FROM t0.t0'))[0].s;` }),
    ]);
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);
    assert.equal(c1.result, 100_000);
    assert.equal(c2.result, 1_000_000);

    // 4. Security guardrails
    const badSqls = [
      "INSERT INTO t0.t0 (_row_num, month, val) VALUES (999999, 'x', 1)",
      "CREATE TABLE evil(x INT)",
      "ATTACH DATABASE ':memory:' AS evil",
      "PRAGMA query_only = OFF",
      "SELECT 1; SELECT 2",
    ];
    for (const q of badSqls) {
      const res = await runTableExec({ locations: [locA], cacheRoot: root, code: `return await sql(${JSON.stringify(q)});` });
      assert.equal(res.ok, false, `expected SQL rejected: ${q}`);
    }

    const fsTry = await runTableExec({ locations: [locA], cacheRoot: root, code: `const m = await import('node:fs'); return m.readdirSync('.');` });
    assert.equal(fsTry.ok, false);

    const netTry = await runTableExec({ locations: [locA], cacheRoot: root, code: `return typeof fetch === 'undefined' && typeof process === 'undefined' && typeof require === 'undefined';` });
    assert.equal(netTry.ok, true, netTry.error);
    assert.equal(netTry.result, true);

    const codegenTry = await runTableExec({ locations: [locA], cacheRoot: root, code: `return Function('return process')();` });
    assert.equal(codegenTry.ok, false);

    // 5. Hard timeout kill (JS loop + runaway recursive SQL)
    const loopRes = await runTableExec({ locations: [locA], cacheRoot: root, timeoutMs: 300, code: `while (true) {}` });
    assert.equal(loopRes.ok, false);
    assert.equal(loopRes.timedOut, true);

    const outRes = await runTableExec({ locations: [locA], cacheRoot: root, maxOutputBytes: 2048, code: `return 'x'.repeat(5000);` });
    assert.equal(outRes.ok, false);
    assert.match(outRes.error ?? '', /OUTPUT_LIMIT_EXCEEDED/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('assets plugin registers asset_read, table_inspect, table_exec and deduplicates pre-step injections', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-plugin-'));
  const ctx = new Context();
  const registered = new Map();
  let preStepHandler;
  ctx.provide('tools', {
    register(tool) {
      registered.set(tool.name, tool);
      return () => registered.delete(tool.name);
    },
  });
  ctx.on('agent/pre-step', (payload, next) => next());
  const origOn = ctx.on.bind(ctx);
  ctx.on = (event, listener, ...rest) => {
    if (event === 'agent/pre-step') preStepHandler = listener;
    return origOn(event, listener, ...rest);
  };
  try {
    await ctx.plugin(KaiwuAttachmentStore, { dshHome: join(root, 'home'), assetsCacheRoot: join(root, 'cache') });
    applyAssets(ctx, { assetsCacheRoot: join(root, 'cache') });
    assert.deepEqual([...registered.keys()].sort(), ['asset_read', 'table_exec', 'table_inspect']);

    const doc = '第一段。'.repeat(200);
    const ref = await ctx.attachments.saveFile({ name: 'doc.md', data: new TextEncoder().encode(doc) });
    const payload = {
      agent: { id: 'sess-1', session: { deriveMessages: () => [] } },
      messages: [{ role: 'user', content: [{ type: 'file', attachment: ref }] }],
      signal: new AbortController().signal,
    };
    const d1 = await preStepHandler(payload, async () => ({ kind: 'enter', messages: payload.messages }));
    assert.equal(d1.messages.length, 2);
    assert.match(d1.messages[1].content[0].text, /文档附件已解析/);

    // Second turn with same attachment ref MUST NOT re-inject.
    const d2 = await preStepHandler(payload, async () => ({ kind: 'enter', messages: payload.messages }));
    assert.equal(d2.messages.length, 1);

    // Paginated read via tool returns full text.
    const slice = await registered.get('asset_read').execute({ handle: String(ref.attachmentId), offset: 0, limit: 100 }, { signal: new AbortController().signal });
    assert.equal(slice.ok, true);
    assert.equal(slice.hasMore, true);
    const rest = await registered.get('asset_read').execute({ handle: String(ref.attachmentId), offset: slice.nextOffset, limit: 10000 }, { signal: new AbortController().signal });
    assert.equal(rest.hasMore, false);
    assert.equal(slice.content + rest.content, doc);
    assert.ok(readDerivedMarkdownSlice);
  } finally {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
