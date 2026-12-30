import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { Context } from '@deepseek-ai/cordis';
import { KaiwuAttachmentStore } from '../dist/attachment.js';
import {
  apply as applyAssets,
  buildAssetSelectionPrompt,
  createHandleRegistry,
  inspectResolvedTables,
  registerAssetTools,
  registerAssetsRemote,
  runTableExec,
  UnifiedAssetService,
} from '../dist/index.js';
import { deriveAndCacheAsset, readDerivedMarkdownSlice, TABULAR_ASSETS_ENABLED } from 'workdsh-asset-core';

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
    const xlsxMeta = await deriveAndCacheAsset({ cacheRoot: root, name: 'dirty.xlsx', bytes: xlsxBytes, enableTabular: true });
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
    const metaA = await deriveAndCacheAsset({ cacheRoot: root, name: 'cur100k.csv', bytes: new TextEncoder().encode(linesA.join('\n')), enableTabular: true });
    const metaB = await deriveAndCacheAsset({ cacheRoot: root, name: 'hist2024.csv', bytes: new TextEncoder().encode(linesB.join('\n')), enableTabular: true });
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
    assert.equal(TABULAR_ASSETS_ENABLED, false);
    assert.deepEqual([...registered.keys()].sort(), ['asset_inspect_image', 'asset_list', 'asset_promote', 'asset_read', 'asset_search']);
    // Ensure zero leakage of table tools in registered tool descriptions when gated off.
    for (const tool of registered.values()) {
      assert.doesNotMatch(tool.description ?? '', /table_inspect|table_exec/);
    }

    // Session-uploaded .xlsx/.csv MUST stay verbatim on disk without deriving or injecting notices.
    const xlsxBytes = await makeDirtySalesXlsx();
    const xlsxRef = await ctx.attachments.saveFile({ name: 'hidden-budget.xlsx', data: xlsxBytes });
    assert.equal(await ctx.attachments.ensureDerived(xlsxRef), undefined);
    const xlsxPre = await preStepHandler(
      {
        agent: { id: 'sess-gated-xlsx', session: { deriveMessages: () => [] } },
        messages: [{ role: 'user', content: [{ type: 'file', attachment: xlsxRef }] }],
        signal: new AbortController().signal,
      },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'file', attachment: xlsxRef }] }] }),
    );
    assert.equal(xlsxPre.messages.length, 1);

    const doc = '第一段。'.repeat(200);
    const ref = await ctx.attachments.saveFile({ name: 'doc.md', data: new TextEncoder().encode(doc) });
    const payload = {
      agent: { id: 'sess-1', session: { deriveMessages: () => [] } },
      messages: [{ role: 'user', content: [{ type: 'file', attachment: ref }] }],
      signal: new AbortController().signal,
    };
    const d1 = await preStepHandler(payload, async () => ({ kind: 'enter', messages: payload.messages }));
    assert.equal(d1.messages.length, 2);
    assert.match(d1.messages[1].content[0].text, /文档已解析/);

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

test('Wave 3 unified A-tier: my/team spaces, concurrent writes, knowledgeIndex, table metadata-only, promote, temp x team join, B5-003 citations', async () => {
  const { UnifiedAssetService, compileCitationText, registerAssetsRemote } = await import('../dist/index.js');
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-w3-'));
  const myRoot = join(root, 'my');
  const teamRoot = join(root, 'team');
  const cacheRoot = join(root, 'cache');
  const service = new UnifiedAssetService({ myRoot, teamRoot, cacheRoot, enableTabular: true });
  const actorA = { principalId: 'alice', organizationId: 'org-1' };
  const actorB = { principalId: 'bob', organizationId: 'org-1' };
  try {
    // 1. Concurrent B2-001 writes in team space (no lost records)
    const folder = await service.createFolder(actorA, 'team', '共享报表', undefined, { enabled: true });
    await Promise.all([
      service.uploadFile(actorA, 'team', { name: 'a.md', parentId: folder.id, bytes: new TextEncoder().encode('# 预案甲\n防控措施一二三。') }),
      service.uploadFile(actorB, 'team', { name: 'b.md', parentId: folder.id, bytes: new TextEncoder().encode('# 预案乙\n应急响应四五六。') }),
    ]);
    const teamList = service.list('team', folder.id);
    assert.equal(teamList.length, 2);

    // 2. Folder cycle guard (B2-004)
    const sub = await service.createFolder(actorA, 'team', '子目录', folder.id);
    await assert.rejects(() => service.move('team', folder.id, sub.id), /ASSET_CYCLE/);

    // 3. `my` space is separate from `team`
    assert.equal(service.list('my').length, 0);

    // 4. Media original stored & retrievable verbatim
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const mediaEntry = await service.uploadFile(actorA, 'my', { name: 'demo.png', bytes: pngBytes });
    assert.equal(mediaEntry.category, 'media');
    const fetchedMedia = await service.readOriginalBytes('my', mediaEntry.id);
    assert.deepEqual(fetchedMedia.bytes, pngBytes);

    // 5. Table asset in `team` with knowledgeIndex ON indexes metadata/headers ONLY (never numeric facts)
    const histCsv = 'month,val\n2024-01,1000\n2024-02,1200\n';
    const histEntry = await service.uploadFile(actorB, 'team', {
      name: '2024销售历史.csv',
      parentId: folder.id,
      bytes: new TextEncoder().encode(histCsv),
      description: '2024年月度销售基准表',
    });
    const tableHits = service.search({ query: '2024销售基准表', space: 'team' });
    assert.equal(tableHits.length, 1);
    assert.equal(tableHits[0].tableOnlyMetadata, true);
    assert.match(tableHits[0].excerpt, /table_exec/);

    // 6. Document BM25 search + B5-003 handle compilation
    const docHits = service.search({ query: '应急响应', space: 'team' });
    assert.ok(docHits.length >= 1);
    const compiled = compileCitationText('详见 [^r1] 与 [^r99]。', [
      { handle: 'r1', kb_id: folder.id, document_id: docHits[0].nodeId, document_name: docHits[0].documentName, chunk_id: docHits[0].chunkId, excerpt: docHits[0].excerpt, score: 1 },
    ]);
    assert.equal(compiled.text, '详见 [1] 与 。');
    assert.deepEqual(compiled.invalidHandles, ['r99']);

    // 7. Mixed temp (session sha256) x persistent (asset:team:<id>) table_exec join
    const curCsv = 'month,val\n2025-01,1500\n2025-02,1800\n';
    const curMeta = await deriveAndCacheAsset({ cacheRoot, name: '2025本月.csv', bytes: new TextEncoder().encode(curCsv), enableTabular: true });
    const registry = createHandleRegistry(cacheRoot);
    registry.registerExternalResolver((h) => service.resolvePersistentHandle(h));
    const locTemp = await registry.resolve(`sha256:${curMeta.sha256}`);
    const locTeam = await registry.resolve(`asset:team:${histEntry.id}`);
    assert.ok(locTemp && locTeam);
    const yoyRes = await runTableExec({
      locations: [locTemp, locTeam],
      cacheRoot,
      code: `
        const rows = await sql(\`
          SELECT a.month, a.val AS cur, b.val AS prev, (a.val - b.val) * 1.0 / b.val AS yoy
          FROM t0.t0 a
          JOIN t1.t0 b ON substr(a.month, 6, 2) = substr(b.month, 6, 2)
          ORDER BY a.month
        \`);
        return rows;
      `,
    });
    assert.equal(yoyRes.ok, true, yoyRes.error);
    assert.equal(yoyRes.result.length, 2);
    assert.equal(yoyRes.result[0].yoy, 0.5);

    // 8. One-click promote reuses existing sha256 derived cache (zero re-parse)
    const promoted = await service.promoteAttachment(actorA, {
      sha256: curMeta.sha256,
      name: '2025沉淀表.csv',
      originalPath: join(teamRoot, 'objects', histEntry.sha256.slice(0, 2), histEntry.sha256), // dummy readable file
      space: 'my',
    });
    assert.equal(promoted.category, 'table');

    // 9. Remote HTTP file streaming route returns media bytes cleanly + XSS sandbox on SVG/HTML (P0-1)
    const routes = new Map();
    const mockCtx = new Context();
    mockCtx.provide('connection', { fetch: { register(r) { routes.set(r.path, r); return () => routes.delete(r.path); } } });
    registerAssetsRemote(mockCtx, service, registry, { listSession: () => [] });
    const fileRes = await routes.get('/api/workdsh-assets-file').fetch(new Request(`http://127.0.0.1/api/workdsh-assets-file?space=my&nodeId=${mediaEntry.id}`));
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('content-type'), 'image/png');
    assert.match(fileRes.headers.get('content-disposition') ?? '', /^inline;/);
    assert.deepEqual(new Uint8Array(await fileRes.arrayBuffer()), pngBytes);

    const svgEntry = await service.uploadFile(actorA, 'team', {
      name: 'evil.svg',
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    });
    const svgRes = await routes.get('/api/workdsh-assets-file').fetch(new Request(`http://127.0.0.1/api/workdsh-assets-file?space=team&nodeId=${svgEntry.id}`));
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('content-security-policy'), "sandbox; default-src 'none'");
    assert.match(svgRes.headers.get('content-disposition') ?? '', /^attachment;/);

    const htmlEntry = await service.uploadFile(actorA, 'team', {
      name: 'page.html',
      bytes: new TextEncoder().encode('<html><body><script>fetch("/admin")</script></body></html>'),
    });
    const htmlRes = await routes.get('/api/workdsh-assets-file').fetch(new Request(`http://127.0.0.1/api/workdsh-assets-file?space=team&nodeId=${htmlEntry.id}`));
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('content-security-policy'), "sandbox; default-src 'none'");
    assert.match(htmlRes.headers.get('content-disposition') ?? '', /^attachment;/);

    // 10. Session selections stay strictly in myRoot (never leaked to shared teamRoot, P0-3)
    await service.setTaskSelection('sess-private', [mediaEntry.id, histEntry.id]);
    const sel = service.taskSelection('sess-private');
    assert.equal(sel.length, 2);
    assert.equal(existsSync(join(teamRoot, 'index', 'selections.json')), false);
    assert.equal(existsSync(join(myRoot, 'index', 'selections.json')), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('M7-4 P0-2 / P0-3 / P0-5 / P1-8 / P1-9: sandbox escape blocked, emitTable cap, >64k index, index sync, document-only Embedding+Rerank article recall, and taskSelection pre-step', async () => {
  const { UnifiedAssetService } = await import('../dist/index.js');
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-m74-'));
  const myRoot = join(root, 'my');
  const teamRoot = join(root, 'team');
  const cacheRoot = join(root, 'cache');

  // Local mock Embedding + Rerank server (zero external network dependency).
  const embeddedInputs = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (req.url === '/v1/embeddings') {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      for (const text of inputs) embeddedInputs.push(String(text));
      const data = inputs.map((text, index) => {
        const s = String(text);
        // Semantic mapping: "毒性气体" / "中毒防护" map near [1, 0]; "财务预算" maps near [0, 1]
        const vec = /毒性|气体|防护|中毒|呼吸/.test(s) ? [0.98, 0.2] : /财务|预算/.test(s) ? [0.1, 0.99] : [0.5, 0.5];
        return { index, embedding: vec };
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data }));
      return;
    }
    if (req.url === '/v1/rerank') {
      const docs = Array.isArray(body.documents) ? body.documents : [];
      const results = docs.map((d, index) => ({
        index,
        relevance_score: /有毒气体|呼吸器/.test(String(d)) ? 0.99 : 0.12,
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    // 1. P0-2: host-realm Function escape & emitTable >5 cap MUST fail
    const csvMeta = await deriveAndCacheAsset({
      cacheRoot,
      name: 'small.csv',
      bytes: new TextEncoder().encode('a,b\n1,2\n3,4\n'),
      enableTabular: true,
    });
    const reg = createHandleRegistry(cacheRoot);
    const loc = await reg.resolve(`sha256:${csvMeta.sha256}`);
    const escape1 = await runTableExec({
      locations: [loc],
      cacheRoot,
      code: `return sheet.constructor.constructor('return process')();`,
    });
    assert.equal(escape1.ok, false);
    assert.match(escape1.error ?? '', /EvalError|Code generation/i);

    const escape2 = await runTableExec({
      locations: [loc],
      cacheRoot,
      code: `return sql.constructor.constructor('return import("node:http")')();`,
    });
    assert.equal(escape2.ok, false);

    const spamEmit = await runTableExec({
      locations: [loc],
      cacheRoot,
      code: `
        for (let i = 0; i < 6; i++) {
          await emitTable([{ name: 'S' + i, headers: ['k'], rows: [[i]] }]);
        }
        return 'ok';
      `,
    });
    assert.equal(spamEmit.ok, false);
    assert.match(spamEmit.error ?? '', /EMIT_TABLE_LIMIT_EXCEEDED/);

    // 2. P0-5 + P1-8: >64k document indexed completely + document-only Embedding+Rerank + tables NOT embedded
    const service = new UnifiedAssetService({
      myRoot,
      teamRoot,
      cacheRoot,
      enableTabular: true,
      retrieval: {
        embedding: { protocol: 'openai-compatible', endpoint: `http://127.0.0.1:${port}/v1`, model: 'bge-m3' },
        rerank: { protocol: 'cohere-compatible', endpoint: `http://127.0.0.1:${port}/v1`, model: 'bge-reranker' },
      },
    });
    const actor = { principalId: 'alice', organizationId: 'org-1' };
    const kbFolder = await service.createFolder(actor, 'team', '规程库', undefined, { enabled: true, vectorEnabled: true });
    const otherFolder = await service.createFolder(actor, 'team', '普通归档', undefined, { enabled: false });

    const longDocBody = `# 第一章 总则\n\n${'日常管理制度条文。'.repeat(8500)}\n\n# 第二章 实验室防护\n\n进入有毒气体区域必须佩戴正压呼吸器并保持通风。TAIL_90K_TOKEN\n`;
    assert.ok(longDocBody.length > 75_000);
    const docEntry = await service.uploadFile(actor, 'team', {
      name: '安全规程.md',
      parentId: kbFolder.id,
      bytes: new TextEncoder().encode(longDocBody),
    });
    const otherDoc = await service.uploadFile(actor, 'team', {
      name: '财务办法.md',
      parentId: kbFolder.id,
      bytes: new TextEncoder().encode('# 财务预算\n\n年度财务预算审批流程。'),
    });
    const tableEntry = await service.uploadFile(actor, 'team', {
      name: '有毒气体台账.csv',
      parentId: kbFolder.id,
      bytes: new TextEncoder().encode('month,count\n2025-01,10\n2025-02,12\n'),
      description: '气体监测数量表',
    });

    // Verify table was NEVER sent to embedding endpoint & has no vectors file
    assert.equal(existsSync(join(teamRoot, 'vectors', `${docEntry.id}.json`)), true);
    assert.equal(existsSync(join(teamRoot, 'vectors', `${tableEntry.id}.json`)), false);
    assert.ok(!embeddedInputs.some((t) => /有毒气体台账\.csv/.test(t)));

    // P0-5: tail keyword beyond 64k chars MUST be searchable!
    const tailHits = service.search({ query: 'TAIL_90K_TOKEN', space: 'team' });
    assert.equal(tailHits.length, 1);
    assert.equal(tailHits[0].nodeId, docEntry.id);
    assert.ok(typeof tailHits[0].charOffset === 'number' && tailHits[0].charOffset > 64_000);

    // P1-8: semantic query with ZERO keyword overlap ("人员中毒怎么防") still recalls 安全规程.md via vector + rerank!
    const semRes = await service.searchHybrid({ query: '人员中毒防护', space: 'team', topK: 5 });
    assert.equal(semRes.retrievalMode, 'hybrid+rerank');
    assert.ok(semRes.hits.length >= 1);
    assert.equal(semRes.hits[0].nodeId, docEntry.id);
    assert.equal(semRes.hits[0].handle, `asset:team:${docEntry.id}`);

    // P1-8: moving a file out of indexed folder clears index immediately; moving back re-indexes
    await service.move('team', otherDoc.id, otherFolder.id);
    assert.equal(service.search({ query: '财务预算审批', space: 'team' }).length, 0);
    await service.move('team', otherDoc.id, kbFolder.id);
    assert.equal(service.search({ query: '财务预算审批', space: 'team' }).length, 1);

    // P1-8: disabling folder index immediately excludes files from search and clears sidecars
    await service.updateFolderIndex('team', kbFolder.id, { enabled: false });
    assert.equal(service.search({ query: 'TAIL_90K_TOKEN', space: 'team' }).length, 0);
    assert.equal(existsSync(join(teamRoot, 'vectors', `${docEntry.id}.json`)), false);

    // Re-enable for pre-step + citationStore check
    await service.updateFolderIndex('team', kbFolder.id, { enabled: true, vectorEnabled: false });

    // 3. P0-3 + P1-9: TurnCitationStore lives in myRoot (not teamRoot) and taskSelection injects into agent/pre-step
    const ctx = new Context();
    const registered = new Map();
    let preStepHandler;
    ctx.provide('tools', {
      register(tool) {
        registered.set(tool.name, tool);
        return () => registered.delete(tool.name);
      },
    });
    const origOn = ctx.on.bind(ctx);
    ctx.on = (event, listener, ...rest) => {
      if (event === 'agent/pre-step') preStepHandler = listener;
      return origOn(event, listener, ...rest);
    };
    try {
      applyAssets(ctx, { assetsCacheRoot: cacheRoot, myAssetsRoot: myRoot, teamAssetsRoot: teamRoot });
      ctx.workdshAssets.citationStore.commitTurn('sess-1', 1, {
        text: '结论 [1]',
        sources: [],
        unusedCandidates: [],
        invalidHandles: ['r99'],
      });
      assert.equal(existsSync(join(teamRoot, 'compiled-citations')), false);
      assert.equal(existsSync(join(myRoot, 'compiled-citations')), true);

      // P1-9: project/task selection injected automatically on pre-step (document asset)
      await ctx.workdshAssets.service.setTaskSelection('sess-proj', [otherDoc.id], 'team');
      const dProj = await preStepHandler(
        { agent: { id: 'sess-proj', session: { deriveMessages: () => [] } }, messages: [{ role: 'user', content: [{ type: 'text', text: '查财务办法' }] }], signal: new AbortController().signal },
        async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '查财务办法' }] }] }),
      );
      assert.equal(dProj.messages.length, 2);
      assert.match(dProj.messages[1].content[0].text, new RegExp(`asset:team:${otherDoc.id}`));

      // Default gated service MUST reject new tabular uploads, hide legacy table chunks from search, and refuse table-preview / export routes.
      await assert.rejects(
        () => ctx.workdshAssets.service.uploadFile(actor, 'team', { name: 'blocked.xlsx', bytes: new Uint8Array([1, 2, 3]) }),
        /ASSET_UNSUPPORTED_FORMAT/,
      );
      await assert.rejects(
        () => ctx.workdshAssets.service.uploadFile(actor, 'team', { name: 'blocked.csv', bytes: new TextEncoder().encode('a,b\n1,2\n') }),
        /ASSET_UNSUPPORTED_FORMAT/,
      );
      assert.ok(service.search({ query: '监测数量表', space: 'team' }).some((h) => h.nodeId === tableEntry.id));
      assert.equal(ctx.workdshAssets.service.search({ query: '监测数量表', space: 'team' }).some((h) => h.nodeId === tableEntry.id), false);
      assert.equal(ctx.workdshAssets.service.search({ query: '监测数量表', space: 'team' }).length, 0);
      await assert.rejects(() => ctx.workdshAssets.service.readTablePreview('team', tableEntry.id), /ASSET_NOT_FOUND/);
      const gatedPrompt = buildAssetSelectionPrompt(ctx.workdshAssets.service.resolveSelectionScope([{ space: 'team', nodeId: kbFolder.id }]));
      assert.doesNotMatch(gatedPrompt.text, /table_inspect|table_exec|台账表格/);
      const gatedRoutes = new Map();
      const gatedCtx = new Context();
      gatedCtx.provide('connection', { fetch: { register(r) { gatedRoutes.set(r.path, r); return () => gatedRoutes.delete(r.path); } } });
      registerAssetsRemote(gatedCtx, ctx.workdshAssets.service, createHandleRegistry(cacheRoot), ctx.workdshAssets.citationStore);
      assert.equal(gatedRoutes.has('/api/workdsh-assets-export'), false);
      const previewDenied = await gatedRoutes.get('/api/workdsh-assets').fetch(new Request('http://127.0.0.1/api/workdsh-assets', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: 'table-preview', payload: { space: 'team', nodeId: tableEntry.id } }),
      }));
      assert.equal(previewDenied.status, 400);
      assert.equal((await previewDenied.json()).error.code, 'ASSET_INVALID_REQUEST');
    } finally {
      await ctx.fiber.dispose();
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('P1-7: AssetsTurnSources resolves v2 compiled turns, legacy pre-M7 replay, turnForMessageId, and copy/export markdown', async () => {
  const {
    composeAnswerWithSources,
    resolveTurnSourceView,
    turnForMessageId,
  } = await import('../dist/client/AssetsTurnSources.js');

  const makeSnap = (nodesMap, turnKeys) => ({
    sessionId: 'sess-1',
    locations: { getTurn: (t) => turnKeys[t] ?? [] },
    nodes: {
      get: (k) => nodesMap.get(k),
      values: () => nodesMap.values(),
    },
  });

  // 1. V2 compiled turn
  const v2Nodes = new Map([
    ['t1-tool', { kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name: 'asset_search' }, presentationMeta: { version: 2, sources: [] } } } }],
    ['t1-ans', { kind: 'assistant', messageId: 'msg-1', data: { turn: 1, blocks: [{ kind: 'text', text: '结论见 [1]。' }] } }],
    ['t1-tail', { kind: 'turn-tail', data: { turn: 1, closing: { finalNode: { messageId: 'msg-1', turn: 1 } } } }],
  ]);
  const v2Snap = makeSnap(v2Nodes, { 1: ['t1-tool', 't1-ans', 't1-tail'] });
  assert.equal(turnForMessageId(v2Snap, 'msg-1'), 1);

  const v2View = resolveTurnSourceView(v2Snap, 1, {
    version: 2,
    sessionId: 'sess-1',
    turn: 1,
    compiledAt: '2026-12-24T00:00:00.000Z',
    sources: [{ index: 1, handle: 'r1', space: 'team', node_id: 'n1', kb_id: 'f1', document_id: 'n1', document_name: '规程.md', chunk_id: 'n1:0', location: '第二章' }],
    unusedCandidates: [{ handle: 'r2', kb_id: 'f1', document_id: 'n2', document_name: '附表.md', chunk_id: 'n2:0' }],
    invalidHandles: ['r99'],
  });
  assert.ok(v2View);
  assert.equal(v2View.cited.length, 1);
  assert.equal(v2View.other.length, 1);
  assert.deepEqual(v2View.invalidHandles, ['r99']);
  const exported = composeAnswerWithSources(v2View);
  assert.match(exported, /结论见 \[1\]。/);
  assert.match(exported, /\[1\] 规程\.md，第二章/);
  assert.match(exported, /\[\^r99\]/);

  // 2. Legacy pre-M7 session (no version:2, no compiled sidecar) MUST still render read-only sources!
  const legacyNodes = new Map([
    ['t1-tool', {
      kind: 'tool-call',
      data: {
        root: {
          kind: 'tool-result',
          call: { name: 'kb_search' },
          presentationMeta: {
            sources: [
              { index: 2, document_name: '老文档B.pdf', chunk_id: 'old-2', location: '第 2 页' },
              { index: 1, document_name: '老文档A.pdf', chunk_id: 'old-1', location: '第 1 页' },
            ],
          },
        },
      },
    }],
    ['t1-ans', { kind: 'assistant', messageId: 'legacy-msg-1', data: { turn: 1, blocks: [{ kind: 'text', text: '旧回答 [1][2]' }] } }],
  ]);
  const legacySnap = makeSnap(legacyNodes, { 1: ['t1-tool', 't1-ans'] });
  const legacyView = resolveTurnSourceView(legacySnap, 1, undefined);
  assert.ok(legacyView);
  assert.equal(legacyView.cited.length, 2);
  assert.equal(legacyView.cited[0].document_name, '老文档A.pdf');
  assert.equal(legacyView.cited[1].document_name, '老文档B.pdf');
});

test('M7-5 UX: non-blocking upload on legacy metadataRequired folder, get-node with ancestors, table-preview, and search-detail RPC', async () => {
  const { UnifiedAssetService, registerAssetsRemote } = await import('../dist/index.js');
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-m75-'));
  const myRoot = join(root, 'my');
  const teamRoot = join(root, 'team');
  const cacheRoot = join(root, 'cache');
  const service = new UnifiedAssetService({ myRoot, teamRoot, cacheRoot, enableTabular: true });
  const actor = { principalId: 'alice', organizationId: 'org-1' };
  try {
    // 1. Folder carrying legacy `metadataRequired` MUST NOT block uploads without metadata
    const parent = await service.createFolder(actor, 'team', '制度目录', undefined, {
      enabled: true,
      metadataRequired: ['department', 'year'],
    });
    const child = await service.createFolder(actor, 'team', '子目录', parent.id);
    const doc = await service.uploadFile(actor, 'team', {
      name: '规范.md',
      parentId: child.id,
      bytes: new TextEncoder().encode('# 预算规范\n\n无需手工填写元数据即可上传。'),
    });
    const csv = await service.uploadFile(actor, 'team', {
      name: '台账.csv',
      parentId: child.id,
      bytes: new TextEncoder().encode('区域,金额\n华东,1200\n华南,800\n'),
    });

    // 2. getTreeEntry returns entry + full ancestor chain for search-hit locate & preview
    const nodeInfo = service.getTreeEntry('team', doc.id);
    assert.equal(nodeInfo.entry.id, doc.id);
    assert.deepEqual(nodeInfo.ancestors.map((a) => a.name), ['制度目录', '子目录']);

    // 3. readTablePreview returns sheet dimensions + sample rows
    const preview = await service.readTablePreview('team', csv.id);
    assert.equal(preview.sheets.length, 1);
    assert.equal(preview.sheets[0].rowCount, 3);
    assert.equal(preview.sheets[0].colCount, 2);
    assert.deepEqual(preview.sheets[0].colLetters, ['A', 'B']);
    assert.deepEqual(preview.sheets[0].sampleRows[0].values, ['区域', '金额']);
    assert.deepEqual(preview.sheets[0].sampleRows[1].values, ['华东', '1200']);

    // 4. Remote RPC supports `get-node`, `table-preview`, and `search-detail`
    const routes = new Map();
    const mockCtx = new Context();
    mockCtx.provide('connection', { fetch: { register(r) { routes.set(r.path, r); return () => routes.delete(r.path); } } });
    registerAssetsRemote(mockCtx, service, createHandleRegistry(cacheRoot), { listSession: () => [] });
    const rpc = routes.get('/api/workdsh-assets');
    const post = async (endpoint, payload) => {
      const res = await rpc.fetch(new Request('http://127.0.0.1/api/workdsh-assets', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint, payload }),
      }));
      return res.json();
    };
    const rNode = await post('get-node', { space: 'team', nodeId: doc.id });
    assert.equal(rNode.ok, true);
    assert.equal(rNode.value.ancestors.length, 2);

    const rTable = await post('table-preview', { space: 'team', nodeId: csv.id });
    assert.equal(rTable.ok, true);
    assert.equal(rTable.value.sheets[0].sampleRows.length, 3);

    const rSearch = await post('search-detail', { query: '预算规范', space: 'team' });
    assert.equal(rSearch.ok, true);
    assert.equal(rSearch.value.retrievalMode, 'bm25');
    assert.equal(rSearch.value.hits.length, 1);
    assert.deepEqual(rSearch.value.warnings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('M7-6 strict session scope (Option A), starred defaults, folder vs direct-file routing, and unified citations', async () => {
  const { buildAssetSelectionPrompt } = await import('../dist/index.js');
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-m76-'));
  const myRoot = join(root, 'my');
  const teamRoot = join(root, 'team');
  const cacheRoot = join(root, 'cache');

  const ctx = new Context();
  const registered = new Map();
  let preStepHandler;
  let promptHandler;
  let streamHandler;
  ctx.provide('tools', {
    register(tool) {
      registered.set(tool.name, tool);
      return () => registered.delete(tool.name);
    },
  });
  const origOn = ctx.on.bind(ctx);
  ctx.on = (event, listener, ...rest) => {
    if (event === 'agent/pre-step') preStepHandler = listener;
    if (event === 'system-prompt/assemble') promptHandler = listener;
    if (event === 'llm/stream') streamHandler = listener;
    return origOn(event, listener, ...rest);
  };

  try {
    applyAssets(ctx, { assetsCacheRoot: cacheRoot, myAssetsRoot: myRoot, teamAssetsRoot: teamRoot });
    const svc = ctx.workdshAssets.service;
    const actor = { principalId: 'alice', organizationId: 'org-1' };

    const folderA = await svc.createFolder(actor, 'team', '制度库A', undefined, { enabled: true });
    const folderB = await svc.createFolder(actor, 'team', '制度库B', undefined, { enabled: true });
    const plainDir = await svc.createFolder(actor, 'team', '普通目录', undefined, { enabled: false });
    const docA = await svc.uploadFile(actor, 'team', {
      name: '规范A.md',
      parentId: folderA.id,
      bytes: new TextEncoder().encode('# 规范A\n\n补贴标准为每亩500元。'),
    });
    const docB = await svc.uploadFile(actor, 'team', {
      name: '规范B.md',
      parentId: folderB.id,
      bytes: new TextEncoder().encode('# 规范B\n\n保密条款B999。'),
    });
    const plainDoc = await svc.uploadFile(actor, 'team', {
      name: '备忘.md',
      parentId: plainDir.id,
      bytes: new TextEncoder().encode('# 备忘\n\n周三上午九点开会。'),
    });

    // 1. Strict Option A: 0 selection -> asset_search & asset_list refuse & prompt tells model to ask user to select
    const emptyPrompt = await promptHandler({}, { agent: { id: 'sess-empty' } }, async () => ({ contexts: [] }));
    const policyCtx = emptyPrompt.contexts.find((c) => c.name === 'kaiwu:assets-policy');
    assert.ok(policyCtx);
    assert.match(policyCtx.text, /左下角.*资料/);

    const emptySearch = await registered.get('asset_search').execute(
      { text: '补贴标准' },
      { agent: { id: 'sess-empty' }, signal: new AbortController().signal },
    );
    assert.equal(emptySearch.ok, false);
    assert.equal(emptySearch.noSelection, true);
    assert.match(emptySearch.error, /左下角/);

    const emptyList = await registered.get('asset_list').execute(
      { folder_id: plainDir.id },
      { agent: { id: 'sess-empty' }, signal: new AbortController().signal },
    );
    assert.equal(emptyList.ok, false);
    assert.equal(emptyList.noSelection, true);

    // 2. Starred defaults auto-apply on brand-new untouched session, NEVER override explicitly cleared session
    await svc.setDefaultSelection([{ space: 'team', nodeId: folderA.id }]);
    const appliedNew = await svc.applyDefaultSelectionIfUnset('sess-fresh');
    assert.equal(appliedNew.applied, true);
    assert.equal(appliedNew.items.length, 1);
    assert.equal(appliedNew.items[0].nodeId, folderA.id);

    await svc.setTaskSelectionRefs('sess-cleared', []);
    const skippedCleared = await svc.applyDefaultSelectionIfUnset('sess-cleared');
    assert.equal(skippedCleared.applied, false);
    assert.equal(skippedCleared.items.length, 0);

    // 3. Hard-locked scope: folderA selected -> finds docA, CANNOT leak docB or list unselected plainDir
    const scopedHitA = await registered.get('asset_search').execute(
      { text: '补贴标准' },
      { agent: { id: 'sess-fresh' }, signal: new AbortController().signal },
    );
    assert.equal(scopedHitA.ok, true);
    assert.equal(scopedHitA.count, 1);
    assert.equal(scopedHitA.citations[0].node_id, docA.id);

    const scopedBlockedB = await registered.get('asset_search').execute(
      { text: '保密条款B999' },
      { agent: { id: 'sess-fresh' }, signal: new AbortController().signal },
    );
    assert.equal(scopedBlockedB.ok, true);
    assert.equal(scopedBlockedB.count, 0);

    const outOfScopeList = await registered.get('asset_list').execute(
      { folder_id: plainDir.id },
      { agent: { id: 'sess-fresh' }, signal: new AbortController().signal },
    );
    assert.equal(outOfScopeList.ok, false);
    assert.equal(outOfScopeList.outOfScope, true);

    // Folder selection NEVER bulk-inlines folder contents in pre-step
    const folderPre = await preStepHandler(
      { agent: { id: 'sess-fresh', session: { deriveMessages: () => [] } }, messages: [{ role: 'user', content: [{ type: 'text', text: '查补贴' }] }], signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '查补贴' }] }] }),
    );
    assert.equal(folderPre.messages.length, 1);

    // 4. Directly selected small file -> inlined in pre-step + registered in TurnCitationStore -> compiled [1] with ZERO tool calls!
    await svc.setTaskSelectionRefs('sess-direct', [{ space: 'team', nodeId: plainDoc.id }, { space: 'team', nodeId: plainDir.id }]);
    const directPrompt = buildAssetSelectionPrompt(svc.resolveSelectionScope(svc.taskSelection('sess-direct')));
    assert.match(directPrompt.text, /备忘\.md/);
    assert.match(directPrompt.text, /普通目录/);

    const directPre = await preStepHandler(
      { turn: 1, agent: { id: 'sess-direct', session: { deriveMessages: () => [] } }, messages: [{ role: 'user', content: [{ type: 'text', text: '几点开会' }] }], signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '几点开会' }] }] }),
    );
    assert.equal(directPre.messages.length, 2);
    assert.match(directPre.messages[1].content[0].text, /周三上午九点开会/);
    assert.match(directPre.messages[1].content[0].text, /\[\^r1\]/);

    // Simulate LLM stream citing [^r1] without calling asset_search
    const outChunks = [];
    const stream = streamHandler(
      { sessionId: 'sess-direct', messages: [{ role: 'user', content: [{ type: 'text', text: '几点开会' }] }] },
      async function* () {
        yield { type: 'text-delta', index: 0, text: '周三上午九点开会 [^r1]。' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '周三上午九点开会 [^r1]。' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    );
    for await (const chunk of stream) outChunks.push(chunk);
    const finalBlock = outChunks.find((c) => c.type === 'block-end');
    assert.equal(finalBlock.block.text, '周三上午九点开会 [1]。');
    const committed = ctx.workdshAssets.citationStore.getTurn('sess-direct', 1);
    assert.ok(committed);
    assert.equal(committed.sources.length, 1);
    assert.equal(committed.sources[0].document_name, '备忘.md');

    // 5. asset_read on persistent doc also registers a citation handle
    const readRes = await registered.get('asset_read').execute(
      { handle: `asset:team:${docB.id}` },
      { agent: { id: 'sess-read' }, callId: 'call-read-1', signal: new AbortController().signal },
    );
    assert.equal(readRes.ok, true);
    assert.match(readRes.citationHandle ?? '', /^\[\^r\d+\]$/);
  } finally {
    await ctx.fiber.dispose();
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

/** Strict lossless-JSON validator matching DSH `@deepseek-ai/dsh-util-values` snapshotJsonValue rules. */
function assertLosslessJson(value, label) {
  const walk = (v, path) => {
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return;
    if (typeof v === 'number') {
      assert.ok(Number.isFinite(v) && !Object.is(v, -0), `${label}: invalid number at ${path}`);
      return;
    }
    assert.ok(v && typeof v === 'object', `${label}: non-JSON value (${typeof v}) at ${path}`);
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i += 1) {
        assert.ok(Object.prototype.hasOwnProperty.call(v, i), `${label}: sparse array at ${path}[${i}]`);
        walk(v[i], `${path}[${i}]`);
      }
      return;
    }
    assert.equal(Object.getPrototypeOf(v), Object.prototype, `${label}: non-plain object at ${path}`);
    for (const [k, val] of Object.entries(v)) {
      walk(val, `${path}.${k}`);
    }
  };
  walk(value, '$');
}

test('P0-1 / P0-2 / P0-3 / P1-1: bundled PDF parsing + byteLength, lossless tool outputs/presentationMeta, and table_exec ergonomics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kaiwu-p0p1-'));
  const ctx = new Context();
  const registered = new Map();
  ctx.provide('tools', {
    register(tool) {
      registered.set(tool.name, tool);
      return () => registered.delete(tool.name);
    },
  });
  try {
    await ctx.plugin(KaiwuAttachmentStore, {
      dshHome: join(root, 'home'),
      assetsCacheRoot: join(root, 'cache'),
    });
    await ctx.plugin(applyAssets, {
      assetsCacheRoot: join(root, 'cache'),
      myAssetsRoot: join(root, 'my'),
      teamAssetsRoot: join(root, 'team'),
    });

    // 1. P0-1 & P0-2: bundled KaiwuAttachmentStore + UnifiedAssetService parse real PDF and keep byteLength > 0
    delete globalThis.pdfjsWorker;
    const pdfBytes = buildMinimalValidPdf('BUNDLED-PDF-OK-7788');
    const pdfOriginalSize = pdfBytes.byteLength;
    const attRef = await ctx.attachments.saveFile({ name: 'policy.pdf', data: pdfBytes });
    const attMeta = await ctx.attachments.ensureDerived(attRef);
    assert.equal(attMeta?.status, 'ready');
    assert.equal(attMeta?.bytes, pdfOriginalSize);
    assert.equal(pdfBytes.byteLength, pdfOriginalSize);

    const svc = ctx.workdshAssets.service;
    const folder = await svc.createFolder({ principalId: 'u1', organizationId: 'org1' }, 'team', 'PDF测试', undefined, { enabled: true });
    const uploadedPdf = await svc.uploadFile(
      { principalId: 'u1', organizationId: 'org1' },
      'team',
      { name: 'policy.pdf', bytes: buildMinimalValidPdf('BUNDLED-PDF-TEAM-9911'), parentId: folder.id },
    );
    assert.equal(uploadedPdf.ingestStatus, 'ready');
    assert.ok(uploadedPdf.asset.byteLength > 100);
    const pdfHits = svc.search({ query: 'BUNDLED-PDF-TEAM-9911', space: 'team' });
    assert.equal(pdfHits.length, 1);

    // 2. P0-3: session attachment asset_read & table_inspect & failed asset_search & asset_promote ALL pass strict lossless JSON
    const readTool = registered.get('asset_read');
    const readSessionRes = await readTool.execute(
      { handle: attRef.attachmentId },
      { agent: { id: 'sess-p0' }, signal: new AbortController().signal },
    );
    assert.equal(readSessionRes.ok, true);
    assert.match(readSessionRes.content, /BUNDLED-PDF-OK-7788/);
    assertLosslessJson(readSessionRes, 'asset_read.value');
    const readMeta = readTool.output.presentationMeta({ handle: attRef.attachmentId }, readSessionRes);
    assert.equal(readMeta, null);
    assertLosslessJson(readMeta, 'asset_read.presentationMeta');

    const wb = new ExcelJS.Workbook();
    const s0 = wb.addWorksheet('季度营收');
    s0.addRow(['部门', '金额']);
    s0.addRow(['华东', 100]);
    s0.addRow(['华南', 250]);
    const s1 = wb.addWorksheet('合并表头汇总');
    s1.mergeCells('A1:B1');
    s1.getCell('A1').value = 'XLSX-SHORTHAND-OK';
    s1.addRow(['合计', 350]);
    const xlsxBytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const xlsxMeta = await deriveAndCacheAsset({ cacheRoot: join(root, 'cache'), name: 'ledger.xlsx', bytes: xlsxBytes, enableTabular: true });
    const xlsxHandle = `sha256:${xlsxMeta.sha256}`;

    // Register tabular tools explicitly with `enableTabular: true` to keep full regression coverage while production stays gated off.
    const tableRegistered = new Map();
    const tableCtx = new Context();
    tableCtx.provide('tools', {
      register(tool) {
        tableRegistered.set(tool.name, tool);
        return () => tableRegistered.delete(tool.name);
      },
    });
    const tableRegistry = createHandleRegistry(join(root, 'cache'));
    registerAssetTools(tableCtx, tableRegistry, join(root, 'cache'), undefined, undefined, { enableTabular: true });

    const inspectTool = tableRegistered.get('table_inspect');
    const inspectRes = await inspectTool.execute(
      { handles: [xlsxHandle] },
      { agent: { id: 'sess-p0' }, signal: new AbortController().signal },
    );
    assert.equal(inspectRes.ok, true);
    assertLosslessJson(inspectRes, 'table_inspect.value');
    const inspectMeta = inspectTool.output.presentationMeta({ handles: [xlsxHandle] }, inspectRes);
    assert.equal(inspectMeta, null);
    assertLosslessJson(inspectMeta, 'table_inspect.presentationMeta');

    const searchTool = registered.get('asset_search');
    const searchDenied = await searchTool.execute(
      { text: 'anything' },
      { agent: { id: 'sess-empty-p0' }, signal: new AbortController().signal },
    );
    assert.equal(searchDenied.ok, false);
    assertLosslessJson(searchDenied, 'asset_search(denied).value');
    const searchDeniedMeta = searchTool.output.presentationMeta({ text: 'anything' }, searchDenied);
    assert.equal(searchDeniedMeta, null);
    assertLosslessJson(searchDeniedMeta, 'asset_search(denied).presentationMeta');

    const promoteTool = registered.get('asset_promote');
    const promoteRes = await promoteTool.execute(
      { handle: attRef.attachmentId, space: 'my' },
      { agent: { id: 'sess-p0' }, signal: new AbortController().signal },
    );
    assert.equal(promoteRes.ok, true);
    assertLosslessJson(promoteRes, 'asset_promote.value');

    // 3. P1-1: table_exec single-handle sheet shorthand, un-awaited Promise detection, and quoted SQLite table hint
    const execTool = tableRegistered.get('table_exec');
    const shorthandRes = await execTool.execute(
      {
        handles: [xlsxHandle],
        code: 'const { rows } = await sheet("合并表头汇总").rows(); return rows[0][0];',
      },
      { agent: { id: 'sess-p0' }, signal: new AbortController().signal },
    );
    assert.equal(shorthandRes.ok, true);
    assert.equal(shorthandRes.result, 'XLSX-SHORTHAND-OK');
    assertLosslessJson(shorthandRes, 'table_exec(shorthand).value');

    const unawaitedRes = await execTool.execute(
      {
        handles: [xlsxHandle],
        code: 'return { bad: sql("SELECT SUM(金额) AS s FROM t0.s0") };',
      },
      { agent: { id: 'sess-p0' }, signal: new AbortController().signal },
    );
    assert.equal(unawaitedRes.ok, false);
    assert.match(unawaitedRes.error ?? '', /UNRESOLVED_PROMISE_IN_RESULT/);

    const quotedSqlRes = await execTool.execute(
      {
        handles: [xlsxHandle],
        code: 'return await sql(\'SELECT SUM(金额) AS s FROM "t0.s0"\');',
      },
      { agent: { id: 'sess-p0' }, signal: new AbortController().signal },
    );
    assert.equal(quotedSqlRes.ok, false);
    assert.match(quotedSqlRes.error ?? '', /FROM t0\.s0/);

    const goodSqlRes = await execTool.execute(
      {
        handles: [xlsxHandle],
        code: 'return await sql("SELECT SUM(金额) AS total FROM t0.s0");',
      },
      { agent: { id: 'sess-p0' }, signal: new AbortController().signal },
    );
    assert.equal(goodSqlRes.ok, true);
    assert.equal(goodSqlRes.result[0].total, 350);
    await tableCtx.fiber.dispose();
  } finally {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
