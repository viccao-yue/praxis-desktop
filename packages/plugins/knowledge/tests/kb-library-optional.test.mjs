// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
/**
 * library-optional（用户 2026-11-05 指令）测试：不装 library 插件时 knowledge
 * 完整激活——直传 markdown 落自有存储、摄取/预览/检索照常；attach 登记与
 * 资料库浏览明确拒绝（KB_LIBRARY_REQUIRED）；remote bases.list 附
 * libraryAvailable=false。library 在场行为由既有回归矩阵覆盖（不受影响）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { KnowledgeManager, registerKnowledgeConnection, knowledgeManagementPath } from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


const waitReady = async (kb, actor, baseId, docId, timeoutMs = 15_000) => {
  const started = Date.now();
  for (;;) {
    const document = await kb.documentStatus(actor, baseId, docId);
    if (document.status === 'ready' || document.status === 'failed') return document;
    if (Date.now() - started > timeoutMs) throw new Error(`ingest timeout: ${document.status}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

test('library-optional: 无 library 时激活，markdown 直传落自有存储，attach/浏览拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-libopt-'));
  const ctx = new Context();
  try {
    // 注意：刻意不装 LibraryManager——knowledge 必须独立激活。
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(KnowledgeManager, { storageRoot: join(root, 'knowledge') });
    assert.ok(ctx.workdshKnowledge, 'library 缺失时 knowledge 仍被提供');
    const kb = ctx.workdshKnowledge;
    assert.equal(kb.libraryAvailable, false, '装配期探测 library 缺失');

    const actor = await kb.governance.resolveActor({ sessionId: 'session-x' });
    const base = await kb.createBase(actor, '无资料库建库');
    assert.equal(base.status, 'active');

    // markdown 直传：摄取到 ready，正文真源在本插件存储域。
    const markdown = '# 标题\n\n开物 Praxis 的知识库在无资料库时也能用。\n\n第二段落内容，供分块与检索。';
    const document = await kb.upload(actor, base.id, {
      name: '说明.md',
      bytes: new TextEncoder().encode(markdown),
      mediaType: 'text/markdown',
      operationId: `op-${base.id}`,
      metadata: [],
    });
    const ready = await waitReady(kb, actor, base.id, document.id);
    assert.equal(ready.status, 'ready', `摄取完成（${ready.failure?.message ?? ''}）`);

    // 预览与检索读自有正文。
    const preview = await kb.previewDocument(actor, base.id, document.id);
    assert.ok(preview.chunks.length > 0, '分块预览可用');
    const citations = await kb.search(actor, { kbId: base.id, text: '知识库' });
    assert.ok(citations.length > 0, '检索命中 standalone 文档');

    // 资料库相关功能明确拒绝。
    await assert.rejects(
      () => kb.upload(actor, base.id, {
        name: '登记', bytes: new Uint8Array(0), operationId: `op-attach-${base.id}`,
        metadata: [], attach: { assetId: 'asset-x' },
      }),
      (error) => error.code === 'KB_LIBRARY_REQUIRED',
      'attach 登记拒绝',
    );
    await assert.rejects(() => kb.listLibraryNodes(actor), (error) => error.code === 'KB_LIBRARY_REQUIRED', '资料库浏览拒绝');
    await assert.rejects(
      () => kb.upload(actor, base.id, {
        name: '报告.docx', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
        mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        operationId: `op-docx-${base.id}`, metadata: [],
      }),
      // 断言：扩展名合法但内容坏掉 → 解析失败（而不是格式白名单拒绝）。
      (error) => error.code === 'KB_PARSE_FAILED',
      'docx 直传拒绝（无转换器）',
    );

    // remote：bases.list 附 libraryAvailable=false。
    const routes = new Map();
    ctx.provide('connection', { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path); } } });
    registerKnowledgeConnection(ctx);
    const response = await routes.get(knowledgeManagementPath).fetch(new Request(`http://host${knowledgeManagementPath}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'bases.list', payload: {} }),
    }));
    const body = await response.json();
    assert.equal(body.value.libraryAvailable, false);

    // 删除文档：standalone 正文一并删除（列表清空即验证无残留记录路径）。
    await kb.removeDocument(actor, base.id, document.id);
    const remaining = await kb.listDocuments(actor, base.id);
    assert.equal(remaining.length, 0, '删除后文档清空');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});
