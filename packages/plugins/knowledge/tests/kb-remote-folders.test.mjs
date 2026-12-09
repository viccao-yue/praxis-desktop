// 每个测试文件一个独立存储根。
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { apply as knowledgeApply } from '../dist/index.js';

/**
 * 页面 Remote 的**线格式**契约（M2ex）。
 *
 * 单用户模式起插件（没有治理栈 → 固定页面 actor），抓住
 * `connection.fetch.register` 的 handler 直接打 HTTP 请求，因此这里测的是
 * 浏览器真正会拿到的东西：端点名、字段名、错误码，以及**冲突摘要有没有带出去**
 * ——重名三选一的弹窗全靠 `error.details.conflict`，它一旦在线格式里丢掉，
 * 界面就只能显示一句"失败"，用户没有选择权。
 */

const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });

const configStub = () => ({
  embeddingProtocol: { get: () => 'custom' },
  embeddingEndpoint: { get: () => '' },
  embeddingModel: { get: () => '' },
  embeddingCredentialRef: { get: () => 'WORKDSH_KB_EMBEDDING_API_KEY' },
  embeddingTimeoutMs: { get: () => 30000 },
  embeddingAllowSelfSignedTls: { get: () => false },
  rerankEndpoint: { get: () => '' },
  rerankCredentialRef: { get: () => 'WORKDSH_KB_RERANK_API_KEY' },
  rerankTimeoutMs: { get: () => 30000 },
  rerankAllowSelfSignedTls: { get: () => false },
});

async function boot(root) {
  const ctx = new Context();
  let handler;
  ctx.provide('tools', { register: () => () => {}, get: () => undefined });
  ctx.provide('connection', { fetch: { register: (config) => { handler = config.fetch; return () => {}; } } });
  ctx.provide('credentials', { resolve: async () => undefined });
  ctx.provide('systemPrompt', {});
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
  await ctx.plugin(StorageDomain, { backend: 'json' });
  await knowledgeApply(ctx, { ...configStub(), storageRoot: join(root, 'knowledge') });
  // 单用户模式的页面 actor 是固定锚点，因此这里不需要任何身份 stub。
  return { ctx, handler };
}

const call = async (handler, endpoint, payload = {}) => {
  const response = await handler(new Request('http://127.0.0.1/api/workdsh-knowledge', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }),
  }));
  return { status: response.status, body: await response.json() };
};

const ruleInput = () => ({
  formats: ['.md', '.txt'],
  maxBytes: 1024 * 1024,
  dedup: 'sha256',
  metadataRequired: [],
  chunk: { size: 512, overlap: 64, separators: ['\n\n'], strategy: 'recursive', maxChunks: 5000 },
  indexing: { keyword: true, vector: false, wiki: false, graph: false },
  retry: { maxAttempts: 3 },
});

test('线格式：建立/列出/改名/移动/删除文件夹，且重名冲突把冲突摘要带给页面', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-remote-'));
  let ctx;
  try {
    const booted = await boot(root);
    ctx = booted.ctx;
    const { handler } = booted;

    const created = await call(handler, 'bases.create', { title: '线格式库', rule: ruleInput() });
    assert.equal(created.status, 200);
    const kbId = created.body.value.id;

    const top = await call(handler, 'folders.create', { kb_id: kbId, name: '动物防疫' });
    assert.equal(top.status, 200);
    assert.equal(top.body.value.path, '动物防疫');

    const child = await call(handler, 'folders.create', { kb_id: kbId, name: '2026', parent_id: top.body.value.id });
    assert.equal(child.body.value.path, '动物防疫/2026');

    const listed = await call(handler, 'folders.list', { kb_id: kbId });
    assert.deepEqual(listed.body.value.folders.map((folder) => folder.path), ['动物防疫', '动物防疫/2026']);

    // 重名：400 + KB_NAME_CONFLICT + details.conflict（页面据此弹三选一）。
    const conflict = await call(handler, 'folders.create', { kb_id: kbId, name: '动物防疫' });
    assert.equal(conflict.status, 400);
    assert.equal(conflict.body.error.code, 'KB_NAME_CONFLICT');
    assert.equal(conflict.body.error.details.conflict.existingKind, 'folder');
    assert.equal(conflict.body.error.details.conflict.existingName, '动物防疫');

    // 共存：页面带 on_conflict=suffix 重试。
    const suffixed = await call(handler, 'folders.create', { kb_id: kbId, name: '动物防疫', on_conflict: 'suffix' });
    assert.equal(suffixed.body.value.name, '动物防疫（2）');

    // 上传落在指定文件夹（单文件带 folder_id）。
    const base64 = Buffer.from('# 预案\n\n正文', 'utf8').toString('base64');
    const uploaded = await call(handler, 'documents.upload', {
      kb_id: kbId, name: '预案.md', base64, folder_id: child.body.value.id,
    });
    assert.equal(uploaded.status, 200);
    assert.equal(uploaded.body.value.relativePath, '动物防疫/2026');

    // 非法策略一律 400，不静默按默认处理。
    const bad = await call(handler, 'folders.create', { kb_id: kbId, name: '随便', on_conflict: 'whatever' });
    assert.equal(bad.status, 400);

    // 多选移动：把子目录挪到根（target_folder_id 缺省 = 根目录）。
    const moved = await call(handler, 'entries.move', { kb_id: kbId, folder_ids: [child.body.value.id] });
    assert.equal(moved.status, 200);
    const afterMove = await call(handler, 'folders.list', { kb_id: kbId });
    assert.deepEqual(afterMove.body.value.folders.map((folder) => folder.path).sort(), ['2026', '动物防疫', '动物防疫（2）']);

    // 删除非空文件夹：回传归档篇数。
    const removed = await call(handler, 'folders.remove', { kb_id: kbId, folder_id: child.body.value.id });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.value.archived, 1);

    // 归档文档不在默认列表里，但可列出与恢复。
    const visible = await call(handler, 'documents.list', { kb_id: kbId });
    assert.deepEqual(visible.body.value, []);
    const all = await call(handler, 'documents.list', { kb_id: kbId, include_archived: true });
    assert.equal(all.body.value.length, 1);
    const restored = await call(handler, 'documents.restore', { kb_id: kbId, document_ids: [all.body.value[0].id] });
    assert.equal(restored.body.value.restored, 1);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});
