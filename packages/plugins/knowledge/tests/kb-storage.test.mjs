// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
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
import {
  baseKey,
  chunkKey,
  documentKey,
  ingestRuleRecordSchema,
  kbChunkRecordSchema,
  kbDocumentRecordSchema,
  kbSessionRecordSchema,
  kbVectorRecordSchema,
  knowledgeBaseRecordSchema,
  openKnowledgeDomains,
  ruleKey,
  sessionKey,
  vectorKey,
} from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


const ts = '2026-10-17T00:00:00.000Z';
const owner = { organizationId: 'org-a', ownerPrincipalId: 'user-a', scope: 'personal' };

const baseRecord = { id: 'b-1', title: '产品资料库', description: '', owner, ingestRuleId: 'r-1', folderId: 'folder-1', status: 'active', createdAt: ts, updatedAt: ts };
const ruleRecord = {
  id: 'r-1', kbId: 'b-1', formats: ['.md', '.pdf'], maxBytes: 10485760, dedup: 'sha256', metadataRequired: [],
  chunk: { size: 512, overlap: 64, separators: ['\n\n'], strategy: 'auto', maxChunks: 5000 },
  indexing: { keyword: true, vector: false, wiki: false, graph: false },
  retry: { maxAttempts: 3 },
};
const sessionRecord = { id: 's-1', kbId: 'b-1', organizationId: 'org-a', principalId: 'user-a', title: '问答会话', createdAt: ts, lastMessageAt: ts };
const documentRecord = { id: 'd-1', kbId: 'b-1', assetId: 'a-1', revisionId: 'v-1', name: '手册.md', owner, status: 'pending', attempts: 0, chunkCount: 0, warnings: [], operationId: 'op-1', createdAt: ts, updatedAt: ts };
const chunkRecord = { id: 'c-1', documentId: 'd-1', kbId: 'b-1', ordinal: 0, content: '第一段', start: 0, end: 3 };
const vectorRecord = { chunkId: 'c-1', documentId: 'd-1', kbId: 'b-1', dims: 4, modelFingerprint: 'embed-v1', vector: [0.1, 0.2, 0.3, 0.4], createdAt: ts };

async function boot(storageRoot) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root: storageRoot });
  await ctx.plugin(StorageDomain, { backend: 'json' });
  return ctx;
}

// KB-02 (issue-003): the two storage domains with their real Storage + JSON
// backend stack. The plugin seam `openKnowledgeDomains` registers both close()
// handles through ctx.effect, so disposing the fiber closes them and the data
// must persist for a fresh open (uninstall keeps user data).
test('the two knowledge storage domains roundtrip all tables and persist across an effect-owned close', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-storage-'));
  const storageRoot = join(root, 'storage');
  try {
    const first = await boot(storageRoot);
    const { bases, docs } = await openKnowledgeDomains(first);
    await bases.table('bases').put(baseKey(baseRecord.id), baseRecord);
    await bases.table('rules').put(ruleKey(ruleRecord.id), ruleRecord);
    await bases.table('sessions').put(sessionKey(sessionRecord.id), sessionRecord);
    await docs.table('documents').put(documentKey(documentRecord.id), documentRecord);
    await docs.table('chunks').put(chunkKey(chunkRecord.id), chunkRecord);
    await docs.table('vectors').put(vectorKey(vectorRecord.chunkId), vectorRecord);
    assert.deepEqual(bases.table('bases').get(baseKey('b-1')), baseRecord);
    assert.deepEqual(bases.table('rules').get(ruleKey('r-1')), ruleRecord);
    assert.deepEqual(bases.table('sessions').get(sessionKey('s-1')), sessionRecord);
    assert.deepEqual(docs.table('documents').get(documentKey('d-1')), documentRecord);
    assert.deepEqual(docs.table('chunks').get(chunkKey('c-1')), chunkRecord);
    assert.deepEqual(docs.table('vectors').get(vectorKey('c-1')), vectorRecord);
    // dispose → the effect-owned close() handlers run; no explicit close here.
    await first.fiber.dispose();

    const second = await boot(storageRoot);
    const { bases: bases2, docs: docs2 } = await openKnowledgeDomains(second);
    assert.deepEqual(bases2.table('bases').get(baseKey('b-1')), baseRecord, 'bases (single layout) persist across restart');
    assert.deepEqual(bases2.table('rules').get(ruleKey('r-1')), ruleRecord);
    assert.deepEqual(bases2.table('sessions').get(sessionKey('s-1')), sessionRecord);
    assert.deepEqual(docs2.table('documents').get(documentKey('d-1')), documentRecord, 'documents (per-record layout) persist across restart');
    assert.deepEqual(docs2.table('chunks').get(chunkKey('c-1')), chunkRecord);
    assert.deepEqual(docs2.table('vectors').get(vectorKey('c-1')), vectorRecord);
    await second.fiber.dispose();
  } finally { await cleanup(root); }
});

test('record schemas reject malformed records and the 0.1 indexing flags stay frozen', () => {
  assert.equal(knowledgeBaseRecordSchema.safeParse({ id: 'b-1' }).success, false, 'partial base records are rejected');
  assert.equal(knowledgeBaseRecordSchema.safeParse({ ...baseRecord, status: 'deleted' }).success, false);
  assert.equal(kbSessionRecordSchema.safeParse({ ...sessionRecord, title: '' }).success, false);
  assert.equal(kbDocumentRecordSchema.safeParse({ ...documentRecord, status: 'bogus' }).success, false);
  assert.equal(kbChunkRecordSchema.safeParse({ ...chunkRecord, ordinal: -1 }).success, false);
  assert.equal(kbVectorRecordSchema.safeParse({ ...vectorRecord, dims: 0 }).success, false);
  assert.equal(kbVectorRecordSchema.safeParse({ ...vectorRecord, vector: [0.1, 0.2, 0.3] }).success, false, 'vector length must equal dims');
  // chunk config contract invariants: 7500 absolute size ceiling, overlap ≤ size/2
  assert.equal(ingestRuleRecordSchema.safeParse({ ...ruleRecord, chunk: { ...ruleRecord.chunk, size: 7500, overlap: 3750 } }).success, true, 'the exact ceiling stays valid');
  assert.equal(ingestRuleRecordSchema.safeParse({ ...ruleRecord, chunk: { ...ruleRecord.chunk, size: 7501 } }).success, false, 'size above the 7500 ceiling is rejected');
  assert.equal(ingestRuleRecordSchema.safeParse({ ...ruleRecord, chunk: { ...ruleRecord.chunk, overlap: 257 } }).success, false, 'overlap beyond size/2 is rejected (the service clamps before persisting)');
  // indexing strategy surface for 0.1: keyword always on, wiki/graph locked off
  assert.equal(ingestRuleRecordSchema.safeParse({ ...ruleRecord, indexing: { keyword: true, vector: true, wiki: false, graph: false } }).success, true, 'vector may be enabled by configuration');
  assert.equal(ingestRuleRecordSchema.safeParse({ ...ruleRecord, indexing: { keyword: false, vector: false, wiki: false, graph: false } }).success, false, 'keyword cannot be disabled');
  assert.equal(ingestRuleRecordSchema.safeParse({ ...ruleRecord, indexing: { keyword: true, vector: false, wiki: true, graph: false } }).success, false);
  assert.equal(ingestRuleRecordSchema.safeParse({ ...ruleRecord, indexing: { keyword: true, vector: false, wiki: false, graph: true } }).success, false);
});

test('key builders coerce every component into the path-safe charset', () => {
  for (const key of [baseKey('a/b c'), ruleKey('x y z'), sessionKey('s?1'), documentKey('d:1'), chunkKey('c#1'), vectorKey('v 1')]) {
    assert.match(key, /^[a-zA-Z0-9_-]+$/);
  }
  assert.equal(chunkKey('a/b c'), 'a-b-c');
});

// KB-03 P0 (issue-004): the domain handles are owned by the KnowledgeManager
// service. A second open WITHOUT a close must fail loud at the facility —
// silently sharing one open domain would give the plugin two live handles.
test('a second open without a close fails loud with the facility already-open error (P0)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-open-'));
  try {
    const ctx = await boot(join(root, 'storage'));
    await openKnowledgeDomains(ctx);
    await assert.rejects(openKnowledgeDomains(ctx), (error) => {
      assert.equal(error?.name, 'DomainError');
      assert.equal(error?.code, 'already-open');
      return true;
    });
    await ctx.fiber.dispose();
  } finally { await cleanup(root); }
});

// Invariant 1: the stored owner replicates the governance assertResourceOwner
// semantics locally (ADR-0019) — project ⇔ projectId, enforced at the
// persistence boundary.
test('stored owners enforce the governance project ⇔ projectId pairing', () => {
  const projectOwner = { ...owner, scope: 'project' };
  assert.equal(knowledgeBaseRecordSchema.safeParse({ ...baseRecord, owner: projectOwner }).success, false, 'project scope without projectId is rejected');
  assert.equal(
    knowledgeBaseRecordSchema.safeParse({ ...baseRecord, owner: { ...projectOwner, projectId: 'p-1' } }).success,
    true,
    'project scope with projectId is accepted',
  );
  assert.equal(
    knowledgeBaseRecordSchema.safeParse({ ...baseRecord, owner: { ...owner, projectId: 'p-1' } }).success,
    false,
    'projectId on a non-project scope is rejected',
  );
  assert.equal(knowledgeBaseRecordSchema.safeParse(baseRecord).success, true, 'personal owner without projectId stays valid');
});

// Invariant 2: a key component that sanitizes to nothing (only illegal
// characters) must not collapse every such key into one bucket — the fallback
// derives a stable, legal, distinct key.
test('key builders fall back to a stable legal key when sanitization would empty them', () => {
  for (const hostile of ['###', '!!!', '---', '']) {
    assert.match(baseKey(hostile), /^k-[0-9a-f]{8}$/, `hostile key ${JSON.stringify(hostile)} falls back`);
  }
  assert.notEqual(baseKey('###'), baseKey('!!!'), 'distinct hostile inputs stay distinct');
  assert.equal(baseKey('###'), baseKey('###'), 'the fallback is stable for the same input');
});

// Invariant 3: stored failure codes are narrowed to the frozen 13-code
// KbErrorCode union — an unknown code fails the record, not the transport.
test('stored failure codes must be members of the KbErrorCode union', () => {
  assert.equal(
    kbDocumentRecordSchema.safeParse({ ...documentRecord, failure: { code: 'KB_PARSE_FAILED', message: 'x' } }).success,
    true,
    'a union member is accepted',
  );
  assert.equal(
    kbDocumentRecordSchema.safeParse({ ...documentRecord, failure: { code: 'TOTALLY_UNKNOWN', message: 'x' } }).success,
    false,
    'an unknown code is rejected',
  );
});
