import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deriveAndCacheAsset } from 'workdsh-asset-core';
import {
  OcrHistoryStore,
  UnifiedAssetService,
  createOcrGateway,
  projectMessagesImagesForLlm,
} from '../dist/index.js';

function makePng(width, height, seed = 1) {
  const buf = Buffer.alloc(64);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  buf[40] = seed;
  return new Uint8Array(buf);
}

test('projectMessagesImagesForLlm rewrites text-only images and offloads text_dominant images for multimodal models', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'assets-img-proj-'));
  try {
    const docPng = makePng(1200, 1600, 11);
    const photoPng = makePng(1200, 900, 22);

    const docMeta = await deriveAndCacheAsset({
      cacheRoot: cacheDir,
      name: 'red-header.png',
      bytes: docPng,
      ocrFingerprint: 'fp-test',
      ocrRunner: async () => ({
        provider: 'paddleocr-vl',
        markdown: '# 关于印发年度预算的通知\n\n一、请各科室按要求填报经费明细表并加盖单位公章，于周五前统一汇总上报办公室审核归档。',
        pages: [{ pageIndex: 1, markdown: '# 关于印发年度预算的通知', blocks: [{ label: 'doc_title', bbox: [0, 0, 800, 100] }] }],
        visualClass: 'text_dominant',
        extractedChars: 90,
        hasText: true,
        durationMs: 20,
        warnings: [],
        fingerprint: 'fp-test',
      }),
    });

    const photoMeta = await deriveAndCacheAsset({
      cacheRoot: cacheDir,
      name: 'scenery.png',
      bytes: photoPng,
      ocrFingerprint: 'fp-test',
      ocrRunner: async () => ({
        provider: 'paddleocr-vl',
        markdown: '',
        pages: [{ pageIndex: 1, markdown: '', blocks: [{ label: 'image', bbox: [0, 0, 1200, 900] }] }],
        visualClass: 'visual',
        extractedChars: 0,
        hasText: false,
        durationMs: 15,
        warnings: [],
        fingerprint: 'fp-test',
      }),
    });

    const messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '旧轮风景图' },
          { type: 'image', attachment: { attachmentId: `sha256:${photoMeta.sha256}`, name: 'scenery.png', mediaType: 'image/png', bytes: photoPng.byteLength } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '帮我看这两张图' },
          { type: 'image', attachment: { attachmentId: `sha256:${docMeta.sha256}`, name: 'red-header.png', mediaType: 'image/png', bytes: docPng.byteLength } },
          { type: 'image', attachment: { attachmentId: `sha256:${photoMeta.sha256}`, name: 'scenery.png', mediaType: 'image/png', bytes: photoPng.byteLength } },
        ],
      },
    ];

    // 1. Text-only model (e.g. Qwen3.8-27B): ZERO image blocks remain!
    const textOnly = await projectMessagesImagesForLlm({ messages, modelAcceptsImage: false, cacheRoot: cacheDir });
    assert.equal(textOnly.changed, true);
    for (const msg of textOnly.messages) {
      for (const blk of msg.content) {
        assert.notEqual(blk.type, 'image', 'Text-only projection must remove every image block');
      }
    }
    assert.ok(textOnly.messages[1].content[1].text.includes('离线 OCR 识别'));
    assert.ok(textOnly.messages[1].content[2].text.includes('未发现有效文字'));

    // 2. Multimodal model: strips text_dominant doc image, keeps latest visual photo, offloads older visual photo!
    const mm = await projectMessagesImagesForLlm({ messages, modelAcceptsImage: true, cacheRoot: cacheDir });
    assert.equal(mm.changed, true);
    assert.equal(mm.messages[0].content[1].type, 'image');
    assert.equal(mm.messages[0].content[1].offloaded, true, 'Older turn visual photo should be offloaded');
    assert.equal(mm.messages[1].content[1].type, 'text', 'text_dominant image should be stripped to save visual tokens');
    assert.ok(mm.messages[1].content[1].text.includes('asset_inspect_image'));
    assert.equal(mm.messages[1].content[2].type, 'image', 'Latest turn visual photo stays intact');
    assert.equal(mm.messages[1].content[2].offloaded, undefined);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('UnifiedAssetService uploads image non-blocking, runs P2 background OCR into BM25 search, and promotes with zero re-OCR', async () => {
  const root = await mkdtemp(join(tmpdir(), 'assets-kb-ocr-'));
  const myRoot = join(root, 'my');
  const teamRoot = join(root, 'team');
  const privateCache = join(root, 'cache-private');
  const teamCache = join(root, 'cache-team');
  const actor = { principalId: 'alice', organizationId: 'org' };

  let ocrCalls = 0;
  const gateway = createOcrGateway({
    customFingerprint: 'fp-kb',
    customRunner: async (req) => {
      ocrCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      if (req.fileName.includes('empty')) {
        return {
          provider: 'paddleocr-vl',
          markdown: '',
          pages: [{ pageIndex: 1, markdown: '', blocks: [{ label: 'image', bbox: [0, 0, 1000, 800] }] }],
          visualClass: 'visual',
          extractedChars: 0,
          hasText: false,
          durationMs: 25,
          warnings: [],
          fingerprint: 'fp-kb',
        };
      }
      return {
        provider: 'paddleocr-vl',
        markdown: '# 防汛应急响应预案\n\n第一条：当降雨量超过 100 毫米时启动一级应急响应，值班人员 15 分钟内到岗到位。',
        pages: [{ pageIndex: 1, markdown: '# 防汛应急响应预案', blocks: [{ label: 'doc_title', bbox: [0, 0, 800, 90] }] }],
        visualClass: 'text_dominant',
        extractedChars: 55,
        hasText: true,
        durationMs: 25,
        warnings: [],
        fingerprint: 'fp-kb',
      };
    },
  });

  const history = new OcrHistoryStore(myRoot);
  const service = new UnifiedAssetService({
    myRoot,
    teamRoot,
    cacheRoot: privateCache,
    teamCacheRoot: teamCache,
    ocrGateway: gateway,
    ocrHistory: history,
  });

  try {
    const folder = await service.createFolder(actor, 'team', '应急制度', undefined, { enabled: true });
    const policyPng = makePng(1200, 1600, 33);
    const emptyPng = makePng(1200, 900, 44);

    // 1. Instant non-blocking upload returns pending
    const uploaded = await service.uploadFile(actor, 'team', {
      name: '防汛预案截图.png',
      bytes: policyPng,
      parentId: folder.id,
    });
    assert.equal(uploaded.ocrStatus, 'pending');
    assert.equal(uploaded.ingestStatus, 'pending');

    const uploadedEmpty = await service.uploadFile(actor, 'team', {
      name: 'empty-photo.png',
      bytes: emptyPng,
      parentId: folder.id,
    });
    assert.equal(uploadedEmpty.ocrStatus, 'pending');

    // 2. Wait for P2 background OCR to finish
    await service.waitForBackgroundOcr();
    assert.equal(ocrCalls, 2);

    const nodeReady = service.getNode('team', uploaded.id);
    assert.equal(nodeReady?.ocrStatus, 'ready');
    assert.equal(nodeReady?.ingestStatus, 'ready');
    assert.equal(nodeReady?.visualClass, 'text_dominant');

    const nodeEmpty = service.getNode('team', uploadedEmpty.id);
    assert.equal(nodeEmpty?.ocrStatus, 'no_text');
    assert.equal(nodeEmpty?.ingestStatus, 'ready');

    // 3. OCR'd image is searchable in BM25 & readable via readDerivedText!
    const searchRes = await service.searchHybrid({ query: '防汛应急响应 降雨量', space: 'team' });
    assert.equal(searchRes.hits.length, 1);
    assert.equal(searchRes.hits[0].documentName, '防汛预案截图.png');

    const text = await service.readDerivedText('team', uploaded.id);
    assert.ok(text.content.includes('一级应急响应'));

    // 4. Member private history logged both jobs
    const histItems = history.list();
    assert.equal(histItems.length, 2);
    assert.equal(histItems.find((h) => h.fileName === '防汛预案截图.png')?.status, 'ready');
    assert.equal(histItems.find((h) => h.fileName === 'empty-photo.png')?.status, 'no_text');

    // 5. Chat OCR'd image in privateCache promoted to team -> ZERO extra OCR calls!
    const chatPng = makePng(1200, 1600, 55);
    const chatOrigPath = join(root, 'chat-shot.png');
    await writeFile(chatOrigPath, chatPng);
    const chatMeta = await deriveAndCacheAsset({
      cacheRoot: privateCache,
      name: 'chat-shot.png',
      bytes: chatPng,
      ocrFingerprint: 'fp-kb',
      ocrRunner: (req) => gateway.runOcr({ ...req, source: 'chat' }),
    });
    const callsBeforePromote = ocrCalls;
    const promoted = await service.promoteAttachment(actor, {
      sha256: chatMeta.sha256,
      name: 'chat-shot.png',
      originalPath: chatOrigPath,
      space: 'team',
      parentId: folder.id,
    });
    await service.waitForBackgroundOcr();
    assert.equal(ocrCalls, callsBeforePromote, 'Promoting chat-OCRed asset to team must reuse derived cache with ZERO re-OCR');
    const promotedNode = service.getNode('team', promoted.id);
    assert.equal(promotedNode?.ocrStatus, 'ready');
    assert.equal(promotedNode?.ingestStatus, 'ready');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('cordis.patch.yml disables attachment-local cleanly and apply() bridges text-only image admission via resolveModelInfo', async () => {
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const patchPath = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url));
  const patchText = await readFile(patchPath, 'utf8');
  assert.match(patchText, /-\s*id:\s*attachment-local[\s\S]*?disabled:\s*true/);
  assert.match(patchText, /id:\s*workdsh-attachment-local[\s\S]*?name:\s*workdsh-plugin-assets\/attachment/);

  const { Context } = await import('@deepseek-ai/cordis');
  const assetsMod = await import('../dist/index.js');
  const root = await mkdtemp(join(tmpdir(), 'assets-admit-'));
  try {
    const ctx = new Context();
    const tools = { register: () => () => {} };
    ctx.provide('tools', tools);
    const llmService = {
      async resolveModelInfo(provider, model) {
        return { provider, id: model, name: model, inputModalities: ['text'] };
      },
      async *stream(opts) {
        yield { type: 'text-delta', text: JSON.stringify(opts.messages) };
      },
    };
    ctx.provide('llm', llmService);
    const fork = ctx.plugin(assetsMod, {
      assetsCacheRoot: join(root, 'cache'),
      teamAssetsCacheRoot: join(root, 'team-cache'),
      myAssetsRoot: join(root, 'my'),
      teamAssetsRoot: join(root, 'team'),
      ocrRunner: async () => ({
        provider: 'paddleocr-vl',
        markdown: '核准编号：KW-2026-8842',
        pages: [{ pageIndex: 1, markdown: '核准编号：KW-2026-8842', blocks: [] }],
        visualClass: 'text_dominant',
        extractedChars: 17,
        hasText: true,
        durationMs: 10,
        warnings: [],
        fingerprint: 'fp-admit',
      }),
    });
    await new Promise((r) => setTimeout(r, 50));

    const admitted = await ctx.get('llm').resolveModelInfo('openai-3', 'Qwen3.8-27B');
    assert.deepEqual(admitted.inputModalities, ['text', 'image'], 'Configured OCR must admit image uploads on text-only models');

    await fork.dispose();
    const restored = await ctx.get('llm').resolveModelInfo('openai-3', 'Qwen3.8-27B');
    assert.deepEqual(restored.inputModalities, ['text'], 'Disposing assets plugin must restore original resolveModelInfo');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
