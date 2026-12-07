// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
/**
 * KB document removal (removeDocument) service-level tests: terminal-only
 * deletion with chunk cleanup (proven through the BM25 retrieval surface —
 * the chunks are the index's rebuildable source of truth), library asset
 * preservation, non-terminal refusal, cross-kb / cross-owner / archived
 * rejection and the audit rows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { AccessManager } from '../../access/dist/index.js';
import { AuditJournal } from '../../audit/dist/index.js';
import { LibraryManager } from '../../library/dist/index.js';
import * as Knowledge from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });

/** 共享存储里留了几份原件（M2 起上传不再进资料库）。 */
const originalCount = (root) => {
  try { return readdirSync(join(root, 'knowledge', 'objects')).length; } catch { return 0; }
};


const { baseKey, documentKey, openKnowledgeDomains } = Knowledge;

// Full-stack boot (the kb-service.test.mjs precedent): real Storage + JSON
// backend, real AuditJournal, real AccessManager, real LibraryManager.
const membershipDirectory = new Map([
  ['organization-a', 'owner-a', 'owner'],
  ['organization-a', 'member-a', 'member'],
  ['organization-b', 'owner-b', 'owner'],
].map(([organizationId, principalId, role]) => [
  `${organizationId}:${principalId}`,
  { organizationId, principalId, principalKind: 'human', role, state: 'active', revision: `membership-${principalId}-1` },
]));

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

const withCode = (code) => (error) => error?.code === code;

const configStub = (over = {}) => ({
  embeddingProtocol: { get: () => over.embeddingProtocol ?? 'custom' },
  embeddingEndpoint: { get: () => over.embeddingEndpoint ?? '' },
  embeddingModel: { get: () => over.embeddingModel ?? '' },
  embeddingCredentialRef: { get: () => over.embeddingCredentialRef ?? 'WORKDSH_KB_EMBEDDING_API_KEY' },
  embeddingTimeoutMs: { get: () => over.embeddingTimeoutMs ?? 30000 },
  embeddingAllowSelfSignedTls: { get: () => over.embeddingAllowSelfSignedTls === true },
  rerankEndpoint: { get: () => over.rerankEndpoint ?? '' },
  rerankCredentialRef: { get: () => over.rerankCredentialRef ?? 'WORKDSH_KB_RERANK_API_KEY' },
  rerankTimeoutMs: { get: () => over.rerankTimeoutMs ?? 30000 },
  rerankAllowSelfSignedTls: { get: () => over.rerankAllowSelfSignedTls === true },
});

async function boot(root) {
  const ctx = new Context();
  try {
    ctx.provide('workdshIdentity', identity);
    ctx.provide('tools', { register: () => () => {}, get: () => undefined });
    ctx.provide('connection', { fetch: { register: () => () => {} } });
    ctx.provide('credentials', { resolve: async () => undefined });
    ctx.provide('webServer', { register: () => () => {} });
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

const ruleInput = (overrides = {}) => ({
  formats: ['.md', '.txt'],
  maxBytes: 1024 * 1024,
  dedup: 'sha256',
  metadataRequired: [],
  chunk: { size: 512, overlap: 64, separators: ['\n\n'], strategy: 'recursive', maxChunks: 5000 },
  indexing: { keyword: true, vector: false, wiki: false, graph: false },
  retry: { maxAttempts: 3 },
  ...overrides,
});

/** Poll until the fire-and-forget ingest settles on a terminal status. */
const waitTerminal = async (ctx, who, kbId, documentId) => {
  for (let i = 0; i < 200; i += 1) {
    const doc = await ctx.workdshKnowledge.documentStatus(who, kbId, documentId);
    if (doc.status === 'ready' || doc.status === 'failed') return doc;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('ingest did not settle');
};

test('removeDocument deletes a terminal document with its chunks, keeps the library asset and writes the audit row', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-remove-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '删除库', ruleInput());
    const doc = await ctx.workdshKnowledge.upload(owner, base.id, {
      name: '苹果手册.md', bytes: enc('# 苹果\n\n' + '苹果是水果，苹果很甜。'.repeat(40)), operationId: 'op-remove-1',
    });
    const settled = await waitTerminal(ctx, owner, base.id, doc.id);
    assert.equal(settled.status, 'ready');
    assert.ok(settled.chunkCount >= 1);

    // The chunk data is reachable through the retrieval surface (BM25 source of
    // truth) BEFORE the removal…
    const before = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    assert.ok(before.length >= 1, 'the ingested chunks answer a search before removal');

    // …and the original is on disk under the shared store while the document exists.
    assert.equal(originalCount(root), 1, 'the upload wrote one shared original');
    assert.equal(new TextDecoder().decode((await ctx.workdshKnowledge.downloadOriginal(owner, base.id, doc.id)).bytes).slice(0, 4), '# 苹果');

    await ctx.workdshKnowledge.removeDocument(owner, base.id, doc.id);

    await assert.rejects(ctx.workdshKnowledge.documentStatus(owner, base.id, doc.id), withCode('KB_NOT_FOUND'));
    assert.equal((await ctx.workdshKnowledge.listDocuments(owner, base.id)).length, 0);
    // Chunks gone → the invalidated index rebuilds empty; no stale citation.
    const after = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    assert.deepEqual(after, [], 'no citation may survive the deleted chunks');
    // M2：原件随文档一起回收，共享存储里不留孤儿字节。
    assert.equal(originalCount(root), 0, 'the original is reclaimed with the document');
    await assert.rejects(ctx.workdshKnowledge.downloadOriginal(owner, base.id, doc.id), withCode('KB_NOT_FOUND'));

    // The consumed operationId is not recycled: a replay stays KB_DUPLICATE.
    await assert.rejects(ctx.workdshKnowledge.upload(owner, base.id, {
      name: '苹果手册.md', bytes: enc('# 苹果\n\n' + '苹果是水果，苹果很甜。'.repeat(40)), operationId: 'op-remove-1',
    }), withCode('KB_DUPLICATE'));

    await ctx.workdshAudit.flush();
    const rows = ctx.workdshAudit.snapshot().filter((event) => event.action === 'knowledge.removeDocument');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, 'succeeded');
    assert.equal(rows[0].principalId, 'owner-a');
    assert.equal(rows[0].organizationId, 'organization-a');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('re-uploading the same file after removal succeeds and keeps the uploaded name in the KB', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-remove-reupload-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '重传库', ruleInput());
    const bytes = enc('# 苹果\n\n' + '苹果是水果，苹果很甜。'.repeat(40));
    const first = await ctx.workdshKnowledge.upload(owner, base.id, {
      name: '苹果手册.md', bytes, operationId: 'op-reupload-1',
    });
    await waitTerminal(ctx, owner, base.id, first.id);
    await ctx.workdshKnowledge.removeDocument(owner, base.id, first.id);

    // 2026-10-29 用户反馈「删除后再重新上传又上传不了这一批文档」：删除只清 KB
    // 记录、重传必须在 library 侧避开已存在的同名节点，而不是把
    // library/name-conflict 兜底成 KB_PARSE_FAILED；同时知识库里的文档名仍是用户
    // 上传的原名，不因 library 侧避让而改名为「(2)」。2026-11-06 起级联删除使旧
    // 资产先消失，重传直接用原名落库（不再产生「(2)」副本）。
    const second = await ctx.workdshKnowledge.upload(owner, base.id, {
      name: '苹果手册.md', bytes, operationId: 'op-reupload-2',
    });
    assert.equal(second.name, '苹果手册.md', 'the KB keeps the uploaded name');
    const settled = await waitTerminal(ctx, owner, base.id, second.id);
    assert.equal(settled.status, 'ready');

    // 重传后共享存储里只有一份原件，且知识库里的名字仍是用户上传的原名。
    assert.equal(originalCount(root), 1, 'only the re-uploaded original remains');
    assert.equal((await ctx.workdshKnowledge.downloadOriginal(owner, base.id, second.id)).fileName, '苹果手册.md');
    assert.deepEqual(
      (await ctx.workdshKnowledge.listDocuments(owner, base.id)).map((doc) => doc.name),
      ['苹果手册.md'],
    );
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('removeDocument refuses a non-terminal document with KB_INGEST_ACTIVE and leaves the record intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-remove-busy-'));
  const storageRoot = join(root, 'storage');
  let ctx;
  try {
    // 1) Full boot: a real base to anchor the seeded record.
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '摄取中库', ruleInput());
    await ctx.fiber.dispose();

    // 2) Seed a document stuck mid-pipeline (parsing — the ingest run never
    //    restarts for it on boot, so the state is stable). Written in the shared
    //    store's real on-disk format (`index/documents/<key>.json` → { key, value }).
    const baseRecord = JSON.parse(readFileSync(join(root, 'knowledge', 'index', 'bases.json'), 'utf8'))[baseKey(base.id)];
    assert.ok(baseRecord, 'the base is on disk in the shared store');
    const now = new Date().toISOString();
    mkdirSync(join(root, 'knowledge', 'index', 'documents'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'index', 'documents', 'd-parsing.json'), JSON.stringify({
      key: documentKey('d-parsing'),
      value: {
        id: 'd-parsing', kbId: base.id, assetId: 'standalone:d-parsing', revisionId: 'r1', name: '摄取中.md',
        owner: baseRecord.owner, status: 'parsing', attempts: 1, chunkCount: 0, warnings: [],
        operationId: 'op-parsing', originalSha256: 'f'.repeat(64), originalByteLength: 4,
        createdAt: now, updatedAt: now,
      },
    }), 'utf8');

    // 3) Full boot again: the parsing document cannot be removed…
    ctx = await boot(root);
    await assert.rejects(
      ctx.workdshKnowledge.removeDocument(owner, base.id, 'd-parsing'),
      withCode('KB_INGEST_ACTIVE'),
    );
    // …and the record plus its failed-removal audit row stay.
    const still = await ctx.workdshKnowledge.documentStatus(owner, base.id, 'd-parsing');
    assert.equal(still.status, 'parsing');
    await ctx.workdshAudit.flush();
    const rows = ctx.workdshAudit.snapshot().filter((event) => event.action === 'knowledge.removeDocument');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, 'failed');
    assert.equal(rows[0].code, 'KB_INGEST_ACTIVE');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('removeDocument rejects cross-kb, same-org cross-owner, cross-org and archived contexts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-remove-deny-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const baseA = await ctx.workdshKnowledge.createBase(owner, '库A', ruleInput());
    const doc = await ctx.workdshKnowledge.upload(owner, baseA.id, {
      name: '手册.md', bytes: enc('# 手册\n\n内容。'.repeat(20)), operationId: 'op-deny-1',
    });
    await waitTerminal(ctx, owner, baseA.id, doc.id);
    const baseB = await ctx.workdshKnowledge.createBase(owner, '库B', ruleInput());

    // Cross-kb: the document exists but does not belong to 库B.
    await assert.rejects(
      ctx.workdshKnowledge.removeDocument(owner, baseB.id, doc.id),
      withCode('KB_NOT_FOUND'),
    );
    // Cross-organization: the loud KB_UNAUTHORIZED backstop.
    await assert.rejects(
      ctx.workdshKnowledge.removeDocument(actor('owner-b', 'organization-b'), baseA.id, doc.id),
      withCode('KB_UNAUTHORIZED'),
    );
    // Archived bases are read-only.
    await ctx.workdshKnowledge.archiveBase(owner, baseA.id);
    await assert.rejects(
      ctx.workdshKnowledge.removeDocument(owner, baseA.id, doc.id),
      withCode('KB_NOT_FOUND'),
    );
    // The document itself survived every refused attempt.
    assert.equal((await ctx.workdshKnowledge.documentStatus(owner, baseA.id, doc.id)).status, 'ready');

    // 共享实例（B2-001）：同组织的另一个成员**可以**删除别人的库里的文档。
    const sharedBase = await ctx.workdshKnowledge.createBase(owner, '共享库', ruleInput());
    const sharedDoc = await ctx.workdshKnowledge.upload(owner, sharedBase.id, {
      name: '共享.md', bytes: enc('# 共享\n\n内容。'.repeat(20)), operationId: 'op-deny-2',
    });
    await waitTerminal(ctx, owner, sharedBase.id, sharedDoc.id);
    await ctx.workdshKnowledge.removeDocument(actor('member-a'), sharedBase.id, sharedDoc.id);
    assert.equal((await ctx.workdshKnowledge.listDocuments(owner, sharedBase.id)).length, 0);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});
