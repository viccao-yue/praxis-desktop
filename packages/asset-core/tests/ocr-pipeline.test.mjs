import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import {
  OCR_PRIORITY_CHAT,
  OCR_PRIORITY_INGEST,
  OCR_PRIORITY_MANUAL,
  PaddleOcrVlProvider,
  PriorityOcrQueue,
  classifyVisualContent,
  copyDerivedCacheEntry,
  deriveAndCacheAsset,
  evaluatePdfPageHealth,
  hasDerivedText,
  markdownToDocxBytes,
  probeImageHeader,
  readDerivedMarkdownFull,
  readDerivedMeta,
  shouldSkipImageOcr,
  summarizePdfHealth,
} from '../dist/index.js';
import { isOcrDerivableExtension, isOcrImageExtension } from '../dist/formats.js';

function makeMinimalPng(width, height) {
  const buf = Buffer.alloc(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  return new Uint8Array(buf);
}

test('formats expose OCR derivability for raster images and PDF only', () => {
  assert.equal(isOcrImageExtension('scan.png'), true);
  assert.equal(isOcrImageExtension('photo.JPG'), true);
  assert.equal(isOcrImageExtension('note.webp'), true);
  assert.equal(isOcrImageExtension('anim.gif'), false);
  assert.equal(isOcrImageExtension('diagram.svg'), false);
  assert.equal(isOcrDerivableExtension('contract.pdf'), true);
  assert.equal(isOcrDerivableExtension('memo.docx'), false);
});

test('image header probe detects dimensions and skips tiny icons', () => {
  const small = makeMinimalPng(48, 48);
  assert.deepEqual(probeImageHeader(small, 'icon.png'), { format: 'png', width: 48, height: 48 });
  assert.equal(shouldSkipImageOcr(small, 'icon.png').skip, true);

  const large = makeMinimalPng(1240, 1754);
  assert.deepEqual(probeImageHeader(large, 'a4.png'), { format: 'png', width: 1240, height: 1754 });
  assert.equal(shouldSkipImageOcr(large, 'a4.png').skip, false);
});

test('PDF page health triage distinguishes healthy, scanned, garbled, and hybrid PDFs', () => {
  assert.equal(evaluatePdfPageHealth('关于开展2026年度政企数字化专项检查的通知。各部门请于本周五前报送书面总结材料，逾期不予受理。', 0).health, 'healthy');
  assert.equal(evaluatePdfPageHealth('', 1).health, 'scanned');
  assert.equal(evaluatePdfPageHealth('第1页', 1).health, 'scanned');
  assert.equal(evaluatePdfPageHealth('\uFFFD\uFFFD\uFFFD\uFFFD\uE001\uE002正常文字仅很少几个字', 0).health, 'garbled');

  const hybrid = summarizePdfHealth([
    { pageNumber: 1, text: 'healthy text...', meaningfulChars: 200, imageOpCount: 0, garbleRatio: 0, health: 'healthy' },
    { pageNumber: 2, text: '', meaningfulChars: 0, imageOpCount: 1, garbleRatio: 0, health: 'scanned' },
  ]);
  assert.equal(hybrid.overall, 'hybrid');
  assert.deepEqual(hybrid.badPages, [2]);
  assert.equal(hybrid.needsOcr, true);
});

test('visual classification separates text_dominant, mixed, and visual images', () => {
  const docClass = classifyVisualContent(
    [{
      pageIndex: 1,
      markdown: '# 关于印发通知\n\n各有关单位：请认真落实以下三十条工作要求并及时反馈执行情况。',
      blocks: [
        { label: 'doc_title', bbox: [10, 10, 500, 60] },
        { label: 'text', bbox: [10, 80, 500, 600] },
        { label: 'seal', bbox: [350, 500, 480, 630] },
      ],
    }],
    '# 关于印发通知\n\n各有关单位：请认真落实以下三十条工作要求并及时反馈执行情况。请务必高度重视并按期提交书面回执。',
  );
  assert.equal(docClass.visualClass, 'text_dominant');
  assert.equal(docClass.hasText, true);

  const mixedClass = classifyVisualContent(
    [{
      pageIndex: 1,
      markdown: '季度趋势图：第一季度增长 12%，第二季度增长 18%。',
      blocks: [
        { label: 'text', bbox: [0, 0, 500, 100] },
        { label: 'chart', bbox: [0, 100, 500, 700] },
      ],
    }],
    '季度趋势图：第一季度增长 12%，第二季度增长 18%。',
  );
  assert.equal(mixedClass.visualClass, 'mixed');
  assert.equal(mixedClass.hasText, true);

  const photoClass = classifyVisualContent(
    [{
      pageIndex: 1,
      markdown: '',
      blocks: [{ label: 'image', bbox: [0, 0, 800, 600] }],
    }],
    '',
  );
  assert.equal(photoClass.visualClass, 'visual');
  assert.equal(photoClass.hasText, false);
});

test('PaddleOcrVlProvider handles healthCheck, layout parsing, and 500 flag fallback', async () => {
  let requests = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ errorCode: 0, errorMsg: 'Healthy' }));
      return;
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const parsed = JSON.parse(raw);
      requests.push(parsed);
      if (parsed.useDocOrientationClassify) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errorCode: 500, errorMsg: 'the input params for model settings are invalid!' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        errorCode: 0,
        errorMsg: 'Success',
        result: {
          layoutParsingResults: [{
            markdown: { text: '# 会议纪要\n\n一、决定全面推行离线文档解析与 OCR 统一管线，提升 27B 模型阅读精度与响应速度。' },
            prunedResult: {
              width: 1200,
              height: 1600,
              parsing_res_list: [
                { block_label: 'doc_title', block_bbox: [100, 50, 900, 130], block_content: '会议纪要' },
                { block_label: 'text', block_bbox: [100, 160, 1100, 420], block_content: '一、决定...' },
              ],
            },
          }],
        },
      }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const provider = new PaddleOcrVlProvider({
      enabled: true,
      provider: 'paddleocr-vl',
      endpoint: `http://127.0.0.1:${port}`,
      maxConcurrency: 2,
      pdfBatchPages: 10,
      timeoutMs: 10_000,
      options: { useSealRecognition: true, useDocOrientationClassify: true },
    });

    const health = await provider.healthCheck();
    assert.equal(health.ok, true);

    const parsed = await provider.parse({
      bytes: makeMinimalPng(1200, 1600),
      fileName: 'minutes.png',
      fileType: 'image',
      sha256: 'a'.repeat(64),
      priority: OCR_PRIORITY_CHAT,
    });
    assert.equal(requests.length, 2, 'Should fall back to minimal payload on HTTP 500');
    assert.equal(parsed.warnings.length, 1);
    assert.equal(parsed.visualClass, 'text_dominant');
    assert.equal(parsed.hasText, true);
    assert.ok(parsed.markdown.includes('会议纪要'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('PriorityOcrQueue preempts P2 with P0 and deduplicates + promotes same sha256', async () => {
  const startedOrder = [];
  const gates = new Map();

  const mockProvider = {
    name: 'mock-ocr',
    fingerprint: 'fp-1',
    async healthCheck() { return { ok: true, latencyMs: 1 }; },
    parse(req) {
      startedOrder.push(req.fileName);
      return new Promise((resolve) => {
        gates.set(req.fileName, () => resolve({
          provider: 'mock-ocr',
          markdown: `OCR:${req.fileName}`,
          pages: [{ pageIndex: 1, markdown: `OCR:${req.fileName}`, blocks: [] }],
          visualClass: 'text_dominant',
          extractedChars: 100,
          hasText: true,
          durationMs: 5,
          warnings: [],
          fingerprint: 'fp-1',
        }));
      });
    },
  };

  const queue = new PriorityOcrQueue({ maxConcurrency: 1, getProvider: () => mockProvider });

  // Job 1 occupies the single running slot
  const p1 = queue.submit({ bytes: new Uint8Array([1]), fileName: 'running-kb.png', fileType: 'image', sha256: '1'.repeat(64), priority: OCR_PRIORITY_INGEST });
  // Job 2 queued as P2
  const p2a = queue.submit({ bytes: new Uint8Array([2]), fileName: 'kb-doc.png', fileType: 'image', sha256: '2'.repeat(64), priority: OCR_PRIORITY_INGEST });
  // Job 3 queued as P1
  const p3 = queue.submit({ bytes: new Uint8Array([3]), fileName: 'manual.png', fileType: 'image', sha256: '3'.repeat(64), priority: OCR_PRIORITY_MANUAL });
  // Same sha256 as Job 2 requested by P0 chat -> must deduplicate AND promote ahead of P1!
  const p2b = queue.submit({ bytes: new Uint8Array([2]), fileName: 'kb-doc.png', fileType: 'image', sha256: '2'.repeat(64), priority: OCR_PRIORITY_CHAT });

  const snap = queue.snapshot();
  assert.equal(snap.running, 1);
  assert.equal(snap.queued, 2);
  assert.equal(snap.byPriority[0], 1, 'kb-doc promoted to P0');
  assert.equal(snap.byPriority[1], 1);
  assert.equal(snap.byPriority[2], 0);

  // Release Job 1 -> next started MUST be kb-doc.png (promoted to P0), then manual.png (P1)
  gates.get('running-kb.png')();
  await p1;
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(startedOrder, ['running-kb.png', 'kb-doc.png']);

  gates.get('kb-doc.png')();
  const [r2a, r2b] = await Promise.all([p2a, p2b]);
  assert.equal(r2a.markdown, 'OCR:kb-doc.png');
  assert.equal(r2b.markdown, 'OCR:kb-doc.png');

  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(startedOrder, ['running-kb.png', 'kb-doc.png', 'manual.png']);
  gates.get('manual.png')();
  await p3;
  assert.equal(queue.snapshot().totalCompleted, 3);
});

test('deriveAndCacheAsset upgrades legacy un-OCRed image cache and copies cache cleanly across roots', async () => {
  const dir1 = await mkdtemp(join(tmpdir(), 'asset-ocr-1-'));
  const dir2 = await mkdtemp(join(tmpdir(), 'asset-ocr-2-'));
  try {
    const png = makeMinimalPng(1200, 1600);
    // Step 1: Without OCR configured -> fail open
    const meta1 = await deriveAndCacheAsset({ cacheRoot: dir1, name: 'notice.png', bytes: png });
    assert.equal(meta1.status, 'ready');
    assert.equal(meta1.ocrStatus, 'not_needed');
    assert.equal(hasDerivedText(meta1), false);

    // Step 2: Deferred OCR (like KB instant upload)
    const metaPending = await deriveAndCacheAsset({ cacheRoot: dir1, name: 'notice.png', bytes: png, deferOcr: true, forceOcr: true });
    assert.equal(metaPending.ocrStatus, 'pending');

    // Step 3: With OCR runner -> auto-upgrades pending cache!
    const meta2 = await deriveAndCacheAsset({
      cacheRoot: dir1,
      name: 'notice.png',
      bytes: png,
      ocrFingerprint: 'fp-paddle',
      ocrRunner: async () => ({
        provider: 'paddleocr-vl',
        markdown: '# 关于安全生产的紧急通知\n\n请各单位立即开展自查自纠并形成书面报告。',
        pages: [{ pageIndex: 1, markdown: '# 关于安全生产的紧急通知', blocks: [{ label: 'doc_title', bbox: [0, 0, 500, 80] }] }],
        visualClass: 'text_dominant',
        extractedChars: 35,
        hasText: true,
        durationMs: 120,
        warnings: [],
        fingerprint: 'fp-paddle',
      }),
    });
    assert.equal(meta2.ocrStatus, 'ready');
    assert.equal(meta2.parserEngine, 'paddleocr-vl');
    assert.equal(meta2.visualClass, 'text_dominant');
    assert.equal(hasDerivedText(meta2), true);
    const full = await readDerivedMarkdownFull(dir1, meta2.sha256, 100_000, 'image');
    assert.ok(full.includes('安全生产'));

    // Step 4: Copy derived cache to team cache root (zero re-OCR on asset_promote!)
    const copied = await copyDerivedCacheEntry({ sourceCacheRoot: dir1, targetCacheRoot: dir2, sha256: meta2.sha256, kind: 'image' });
    assert.equal(copied, true);
    const mirrored = await readDerivedMeta(dir2, meta2.sha256, 'image');
    assert.equal(mirrored?.ocrStatus, 'ready');
    assert.equal(mirrored?.parserEngine, 'paddleocr-vl');
  } finally {
    await rm(dir1, { recursive: true, force: true });
    await rm(dir2, { recursive: true, force: true });
  }
});

test('markdownToDocxBytes produces valid offline OOXML docx archive with headings, lists, and tables', async () => {
  const md = [
    '# 专项工作报告',
    '',
    '这是**加粗内容**与 `代码片段`。',
    '',
    '## 数据汇总',
    '',
    '| 单位 | 完成率 |',
    '| --- | --- |',
    '| 第一处 | 98% |',
    '| 第二处 | 100% |',
    '',
    '- 事项一',
    '1. 落实整改',
  ].join('\n');
  const bytes = await markdownToDocxBytes(md, { title: 'OCR 导出测试' });
  assert.ok(bytes.byteLength > 500);
  const zip = await JSZip.loadAsync(bytes);
  assert.ok(zip.file('word/document.xml'));
  assert.ok(zip.file('word/styles.xml'));
  const docXml = await zip.file('word/document.xml').async('text');
  assert.ok(docXml.includes('专项工作报告'));
  assert.ok(docXml.includes('<w:tbl>'));
  assert.ok(docXml.includes('第一处'));
  assert.ok(docXml.includes('98%'));
});
