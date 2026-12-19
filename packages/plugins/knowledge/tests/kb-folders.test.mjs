// 每个测试文件一个独立存储根（DSH_HOME 默认根是按进程隔离的）。
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { AccessManager } from '../../access/dist/index.js';
import { AuditJournal } from '../../audit/dist/index.js';
import { LibraryManager } from '../../library/dist/index.js';
import * as Knowledge from '../dist/index.js';

/**
 * 文件夹实体化（M2ex / B2-004）的服务端契约。
 *
 * 这一组守的是「路径是投影」：改名与移动只改 folder 行，子树里的文档一条不动，
 * 但每个文档 DTO 上的 `relativePath` 必须立刻跟着变；空文件夹必须存在；
 * 非空删除必须归档而不是物理删除；迁移必须幂等。
 */

const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });

const membershipDirectory = new Map([
  ['organization-a:owner-a', { organizationId: 'organization-a', principalId: 'owner-a', principalKind: 'human', role: 'owner', state: 'active', revision: 'membership-owner-a-1' }],
  ['organization-a:member-a', { organizationId: 'organization-a', principalId: 'member-a', principalKind: 'human', role: 'member', state: 'active', revision: 'membership-member-a-1' }],
]);

const identity = {
  id: 'test-identity',
  async resolve() { throw new Error('not used by this Host-side service test'); },
  profile() { throw new Error('not used by this Host-side service test'); },
  async authenticate() { throw new Error('not used by this Host-side service test'); },
  membership(organizationId, principalId) { return membershipDirectory.get(`${organizationId}:${principalId}`); },
};

const actor = (principalId, organizationId = 'organization-a') => ({
  principalId, organizationId, requestId: `request-${principalId}-${organizationId}`, resolvedBy: 'test-identity',
});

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
  try {
    ctx.provide('workdshIdentity', identity);
    ctx.provide('tools', { register: () => () => {}, get: () => undefined });
    ctx.provide('connection', { fetch: { register: () => () => {} } });
    ctx.provide('credentials', { resolve: async () => undefined });
    ctx.provide('systemPrompt', {});
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(AuditJournal);
    await ctx.plugin(AccessManager);
    await ctx.plugin(LibraryManager, { root: join(root, 'library') });
    await Knowledge.apply(ctx, { ...configStub(), storageRoot: join(root, 'knowledge') });
    return ctx;
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

const enc = (text) => new TextEncoder().encode(text);

const ruleInput = () => ({
  formats: ['.md', '.txt'],
  maxBytes: 1024 * 1024,
  dedup: 'sha256',
  metadataRequired: [],
  chunk: { size: 512, overlap: 64, separators: ['\n\n'], strategy: 'recursive', maxChunks: 5000 },
  indexing: { keyword: true, vector: false, wiki: false, graph: false },
  retry: { maxAttempts: 3 },
});

const upload = (ctx, who, baseId, name, content, operationId, extra = {}) => ctx.workdshKnowledge.upload(
  who, baseId, { name, bytes: enc(content), operationId, ...extra },
);

/** 存储里直接种一条「迁移前」的文档记录（有 relativePath、没有 folderId）。 */
const seedLegacyDocument = (root, kbId, owner, id, relativePath) => {
  const directory = join(root, 'knowledge', 'index', 'documents');
  mkdirSync(directory, { recursive: true });
  const now = new Date().toISOString();
  const value = {
    id, kbId, assetId: `standalone:${id}`, revisionId: 'r1', name: `${id}.md`,
    relativePath, owner, status: 'ready', attempts: 1, chunkCount: 0, warnings: [],
    operationId: `op-${id}`, createdAt: now, updatedAt: now,
  };
  writeFileSync(join(directory, `${id}.json`), JSON.stringify({ key: id, value }));
};

test('新建文件夹：空文件夹存在、层级投影正确、同级重名走冲突', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-folders-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '目录库', ruleInput());

    const top = await kb.createFolder(owner, base.id, { name: '动物防疫' });
    assert.equal(top.path, '动物防疫');
    assert.equal(top.depth, 1);
    const child = await kb.createFolder(owner, base.id, { name: '2026', parentId: top.id });
    assert.equal(child.path, '动物防疫/2026');
    assert.equal(child.depth, 2);

    // 空文件夹必须留在列表里——这正是 chip 版做不到的那件事。
    const listed = await kb.listFolders(owner, base.id);
    assert.deepEqual(listed.map((folder) => folder.path), ['动物防疫', '动物防疫/2026']);

    // 同级重名：不带策略即冲突，并回传冲突摘要给页面弹三选一。
    await assert.rejects(kb.createFolder(owner, base.id, { name: '动物防疫' }), (error) => {
      assert.equal(error.code, 'KB_NAME_CONFLICT');
      assert.equal(error.details.conflict.existingKind, 'folder');
      return true;
    });
    // 共存：加序号。
    const suffixed = await kb.createFolder(owner, base.id, { name: '动物防疫', onConflict: 'suffix' });
    assert.equal(suffixed.name, '动物防疫（2）');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('改名与移动只改 folder 行：文档 id 不变、relativePath 立刻跟着变', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-rename-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '改名库', ruleInput());
    const folder = await kb.createFolder(owner, base.id, { name: '旧名字' });
    const nested = await kb.createFolder(owner, base.id, { name: '子目录', parentId: folder.id });
    const doc = await upload(ctx, owner, base.id, '预案.md', '# 预案', 'op-1', { folderId: nested.id });
    assert.equal(doc.relativePath, '旧名字/子目录');
    assert.equal(doc.folderId, nested.id);

    const renamed = await kb.renameFolder(owner, base.id, folder.id, '新名字');
    assert.equal(renamed.path, '新名字');
    const afterRename = (await kb.listDocuments(owner, base.id)).find((item) => item.id === doc.id);
    assert.equal(afterRename.id, doc.id, '文档 id 不变');
    assert.equal(afterRename.relativePath, '新名字/子目录', '路径是投影，跟着改名走');

    // 移动文件夹到根：`targetFolderId` 缺省即根目录。
    const root_ = await kb.moveFolder(owner, base.id, folder.id, undefined);
    assert.equal(root_.path, '新名字');

    // 移到自己后代 → 明确拒绝，绝不产生环。
    await assert.rejects(kb.moveFolder(owner, base.id, folder.id, nested.id), (error) => error.code === 'KB_FOLDER_CYCLE');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('多选移动：文档与文件夹混选，冲突不带策略整批失败、带 suffix 则加序号', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-move-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '移动库', ruleInput());
    const inbox = await kb.createFolder(owner, base.id, { name: '收件箱' });
    const target = await kb.createFolder(owner, base.id, { name: '目标' });
    const outside = await upload(ctx, owner, base.id, '自由.md', '# 自由', 'op-1');
    const inside = await upload(ctx, owner, base.id, '同名.md', '# 目标里已有', 'op-2', { folderId: target.id });
    const moving = await upload(ctx, owner, base.id, '同名.md', '# 要搬的', 'op-3', { folderId: inbox.id });

    // 目标里已经有同名文档：不带策略 → 整批失败，且**没有任何一项移动**。
    await assert.rejects(
      kb.moveEntries(owner, base.id, { documentIds: [outside.id, moving.id], targetFolderId: target.id }),
      (error) => error.code === 'KB_NAME_CONFLICT',
    );
    assert.equal((await kb.documentStatus(owner, base.id, outside.id)).folderId, undefined, '整批失败时一项都不移');

    // 共存：新来的加序号，根目录那篇同时搬进去。
    await kb.moveEntries(owner, base.id, {
      documentIds: [outside.id, moving.id], targetFolderId: target.id, onConflict: 'suffix',
    });
    const listed = await kb.listDocuments(owner, base.id);
    const names = listed.map((item) => `${item.relativePath ?? ''}|${item.name}`).sort();
    assert.deepEqual(names, ['目标|同名.md', '目标|同名（2）.md', '目标|自由.md']);
    assert.equal(listed.find((item) => item.id === inside.id).name, '同名.md', '已有的那篇保持原名');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('删除文件夹：空目录直接删、非空把文档归档（不是物理删除）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-delfolder-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '删除库', ruleInput());
    const empty = await kb.createFolder(owner, base.id, { name: '空的' });
    await kb.deleteFolder(owner, base.id, empty.id);
    assert.deepEqual(await kb.listFolders(owner, base.id), []);

    const full = await kb.createFolder(owner, base.id, { name: '有货的' });
    const child = await kb.createFolder(owner, base.id, { name: '子目录', parentId: full.id });
    const doc = await upload(ctx, owner, base.id, '资料.md', '# 资料', 'op-1', { folderId: child.id });
    const archived = await kb.deleteFolder(owner, base.id, full.id);
    assert.equal(archived, 1, '整棵子树里的文档一并归档');
    assert.deepEqual(await kb.listFolders(owner, base.id), [], '子树里的 folder 行全部消失');
    assert.deepEqual(await kb.listDocuments(owner, base.id), [], '归档文档不在默认列表里');
    const all = await kb.listDocuments(owner, base.id, { includeArchived: true });
    const survivor = all.find((item) => item.id === doc.id);
    assert.ok(survivor.archivedAt !== undefined, '文档只是归档');
    // 归档文档不能变成悬空引用：folder 行没了，它应当被挪到被删文件夹的父级（这里是根目录），
    // 否则「显示已归档」里永远看不到它（真浏览器验收踩到过）。
    assert.equal(survivor.folderId, undefined, '归档后归到父级（根目录），不指向已删除的文件夹');
    assert.equal(survivor.relativePath, undefined);
    // 归档不动原件：还能下载回来。
    const original = await kb.downloadOriginal(owner, base.id, doc.id);
    assert.equal(new TextDecoder().decode(original.bytes), '# 资料');
    // 恢复后重新出现在列表里。
    await kb.restoreDocuments(owner, base.id, [doc.id]);
    assert.equal((await kb.listDocuments(owner, base.id)).length, 1);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('上传落到当前路径：folderId 与 relativePath 都归一到文件夹实体', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-uploadfolder-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '上传库', ruleInput());
    const folder = await kb.createFolder(owner, base.id, { name: '当前路径' });

    const single = await upload(ctx, owner, base.id, '直传.md', '# 直传', 'op-1', { folderId: folder.id });
    assert.equal(single.relativePath, '当前路径');

    // 文件夹上传：相对路径逐段落成实体（缺失的层级自动建）。
    const nested = await upload(ctx, owner, base.id, '批量.md', '# 批量', 'op-2', { relativePath: '当前路径/2026/附件' });
    assert.equal(nested.relativePath, '当前路径/2026/附件');
    const folders = await kb.listFolders(owner, base.id);
    assert.deepEqual(folders.map((item) => item.path).sort(), ['当前路径', '当前路径/2026', '当前路径/2026/附件']);

    // 同一父目录下同名 → 冲突（跨目录同名不算）。
    await assert.rejects(upload(ctx, owner, base.id, '直传.md', '# 另一份', 'op-3', { folderId: folder.id }), (error) => error.code === 'KB_NAME_CONFLICT');
    const elsewhere = await upload(ctx, owner, base.id, '直传.md', '# 另一份', 'op-4', { relativePath: '当前路径/2026' });
    assert.equal(elsewhere.relativePath, '当前路径/2026');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('迁移：legacy relativePath 物化成 folder 链，第二遍零写入', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-migrate-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '迁移库', ruleInput());
    const ownerRecord = (await kb.getBase(owner, base.id)).owner;
    await ctx.fiber.dispose();
    ctx = undefined;

    // 直接种两条 M2 格式的历史记录（只有 relativePath）。
    seedLegacyDocument(root, base.id, ownerRecord, 'legacy-1', '动物防疫/2026');
    seedLegacyDocument(root, base.id, ownerRecord, 'legacy-2', '动物防疫/2026');

    ctx = await boot(root);
    const folders = await ctx.workdshKnowledge.listFolders(owner, base.id);
    assert.deepEqual(folders.map((item) => item.path).sort(), ['动物防疫', '动物防疫/2026']);
    const documents = await ctx.workdshKnowledge.listDocuments(owner, base.id);
    assert.equal(documents.length, 2);
    for (const document of documents) {
      assert.equal(document.relativePath, '动物防疫/2026');
      assert.ok(document.folderId !== undefined, 'folderId 已回填');
    }

    // 第二遍迁移零写入：记下文档文件与 folders 目录的字节，重开一次再比。
    const foldersDirectory = join(root, 'knowledge', 'index', 'folders');
    const documentsDirectory = join(root, 'knowledge', 'index', 'documents');
    const snapshot = () => {
      const entries = {};
      for (const name of readdirSync(foldersDirectory).sort()) {
        entries[`folder:${name}`] = readFileSync(join(foldersDirectory, name), 'utf8');
      }
      for (const id of ['legacy-1', 'legacy-2']) {
        entries[`doc:${id}`] = readFileSync(join(documentsDirectory, `${id}.json`), 'utf8');
      }
      return entries;
    };
    const before = snapshot();
    await ctx.fiber.dispose();
    ctx = await boot(root);
    assert.deepEqual(snapshot(), before, '迁移必须幂等：第二遍不产生任何写入');
    assert.equal((await ctx.workdshKnowledge.listFolders(owner, base.id)).length, 2);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

/**
 * 跨进程：A 成员改名，B 成员同时往该文件夹上传。
 *
 * 这是「文件夹实体化」相对「改路径字符串」的全部价值所在：上传方写的是 folderId，
 * 改名只改 folder 行，所以**旧路径不可能复活**，文档也不可能丢。用独立进程而不是
 * 同一进程里的两个 Promise，才是 Web 上真实的形态（一成员一 Host）。
 */
const uploadWorker = String.raw`
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { AccessManager } from ${JSON.stringify(new URL('../../access/dist/index.js', import.meta.url).href)};
import { AuditJournal } from ${JSON.stringify(new URL('../../audit/dist/index.js', import.meta.url).href)};
import { LibraryManager } from ${JSON.stringify(new URL('../../library/dist/index.js', import.meta.url).href)};
import * as Knowledge from ${JSON.stringify(new URL('../dist/index.js', import.meta.url).href)};

const root = process.env.KB_ROOT;
const baseId = process.env.KB_BASE;
const folderId = process.env.KB_FOLDER;
const identity = {
  id: 'worker-identity',
  async resolve() { throw new Error('unused'); },
  profile() { throw new Error('unused'); },
  async authenticate() { throw new Error('unused'); },
  membership(organizationId, principalId) {
    return principalId === 'owner-a'
      ? { organizationId, principalId, principalKind: 'human', role: 'owner', state: 'active', revision: 'm-1' }
      : undefined;
  },
};
const config = () => ({
  embeddingProtocol: { get: () => 'custom' }, embeddingEndpoint: { get: () => '' },
  embeddingModel: { get: () => '' }, embeddingCredentialRef: { get: () => 'k' },
  embeddingTimeoutMs: { get: () => 30000 }, embeddingAllowSelfSignedTls: { get: () => false },
  rerankEndpoint: { get: () => '' }, rerankCredentialRef: { get: () => 'k' },
  rerankTimeoutMs: { get: () => 30000 }, rerankAllowSelfSignedTls: { get: () => false },
});
const ctx = new Context();
ctx.provide('workdshIdentity', identity);
ctx.provide('tools', { register: () => () => {}, get: () => undefined });
ctx.provide('connection', { fetch: { register: () => () => {} } });
ctx.provide('credentials', { resolve: async () => undefined });
ctx.provide('systemPrompt', {});
await ctx.plugin(Storage);
await ctx.plugin(JsonStorage, { root: root + '/storage' });
await ctx.plugin(StorageDomain, { backend: 'json' });
await ctx.plugin(AuditJournal);
await ctx.plugin(AccessManager);
await ctx.plugin(LibraryManager, { root: root + '/library' });
await Knowledge.apply(ctx, { ...config(), storageRoot: root + '/knowledge' });
const actor = { principalId: 'owner-a', organizationId: 'organization-a', requestId: 'worker', resolvedBy: 'test-identity' };
for (let index = 0; index < 6; index += 1) {
  await ctx.workdshKnowledge.upload(actor, baseId, {
    name: 'w' + index + '.md',
    bytes: new TextEncoder().encode('# w' + index),
    operationId: 'wop-' + index,
    folderId,
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
}
await ctx.fiber.dispose();
process.exit(0);
`;

test('跨进程：A 改名文件夹的同时 B 往里上传 → 文档跟新名走，旧路径不复活', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-rename-race-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '并发改名库', ruleInput());
    const folder = await kb.createFolder(owner, base.id, { name: '旧名字' });

    const child = spawn(process.execPath, ['--input-type=module', '-e', uploadWorker], {
      env: { ...process.env, KB_ROOT: root, KB_BASE: base.id, KB_FOLDER: folder.id },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    const exited = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`upload worker exited ${code}: ${stderr}`))));
    });

    // 与上传并发地改名：谁先谁后都不该让文档落回旧路径。
    await new Promise((resolve) => setTimeout(resolve, 40));
    await kb.renameFolder(owner, base.id, folder.id, '新名字');
    await exited;

    const folders = await kb.listFolders(owner, base.id);
    assert.deepEqual(folders.map((item) => item.path), ['新名字'], '只应剩下改名后的那一个文件夹');
    const documents = await kb.listDocuments(owner, base.id);
    assert.equal(documents.length, 6, '六次上传全部落盘，一篇都不能丢');
    for (const document of documents) {
      assert.equal(document.relativePath, '新名字', `文档 ${document.name} 的路径跟新名走`);
      assert.equal(document.folderId, folder.id, '归属仍是同一个文件夹');
    }
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});
