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
import { KbError, baseKey, openKnowledgeStore, ruleKey } from '../dist/index.js';
import {
  ABSOLUTE_CHUNK_SIZE_CEILING,
  DEFAULT_CHUNK_OVERLAP,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_MAX_CHUNKS,
  DEFAULT_SEPARATORS,
  IngestRuleService,
  defaultIngestRuleInput,
  normalizeChunkConfig,
  normalizeIngestRuleInput,
  planRetry,
} from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


const ts = '2026-10-19T00:00:00.000Z';
const actor = { principalId: 'user-a', organizationId: 'org-a', requestId: 'r-a', resolvedBy: 'test' };

class FakeAccess {
  constructor() {
    this.calls = [];
    this.queue = [];
  }

  async authorize(request) {
    this.calls.push(request);
    return this.queue.length > 0 ? this.queue.shift() : { effect: 'allow', code: 'test-allow' };
  }
}

class FakeAudit {
  constructor() {
    this.events = [];
  }

  async append(event) {
    this.events.push(event);
  }
}

async function boot(storageRoot) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root: storageRoot });
  await ctx.plugin(StorageDomain, { backend: 'json' });
  return ctx;
}

/** Real storage tables + fake governance services; the base b-1 belongs to org-a. */
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-rule-'));
  const ctx = await boot(join(root, 'storage'));
  const store = openKnowledgeStore(join(root, 'knowledge'), () => {});
  const basesTable = store.bases;
  const rulesTable = store.rules;
  await basesTable.put(baseKey('b-1'), {
    id: 'b-1', title: '产品资料库', owner: { organizationId: 'org-a', ownerPrincipalId: 'user-a', scope: 'personal' },
    ingestRuleId: 'r-seed', folderId: 'f-1', status: 'active', createdAt: ts, updatedAt: ts,
  });
  await basesTable.put(baseKey('b-cross'), {
    id: 'b-cross', title: '他组织库', owner: { organizationId: 'org-b', ownerPrincipalId: 'user-b', scope: 'personal' },
    ingestRuleId: 'r-cross', folderId: 'f-cross', status: 'active', createdAt: ts, updatedAt: ts,
  });
  const access = new FakeAccess();
  const audit = new FakeAudit();
  const service = new IngestRuleService({ bases: basesTable, rules: rulesTable, access, audit, now: () => 0 });
  return { root, ctx, rulesTable, access, audit, service };
}

// ── normalization: defaults, clamping, ceiling ──────────────────────────────

test('normalizeChunkConfig applies WeKnora defaults and the overlap clamp', () => {
  assert.deepEqual(normalizeChunkConfig(undefined), {
    size: DEFAULT_CHUNK_SIZE,
    overlap: DEFAULT_CHUNK_OVERLAP,
    separators: [...DEFAULT_SEPARATORS],
    strategy: 'recursive',
    maxChunks: DEFAULT_MAX_CHUNKS,
  });
  assert.equal(normalizeChunkConfig({ size: 100, overlap: 80 }).overlap, 50, 'overlap beyond size/2 is clamped');
  assert.equal(normalizeChunkConfig({ size: 100, overlap: 49 }).overlap, 49, 'overlap within size/2 is kept');
  assert.equal(normalizeChunkConfig({ size: ABSOLUTE_CHUNK_SIZE_CEILING, overlap: 3750 }).overlap, 3750, 'the exact ceiling stays valid');
  assert.equal(normalizeChunkConfig({ tokenLimit: 100 }).tokenLimit, 100);
  assert.equal(normalizeIngestRuleInput(undefined).maxBytes, 50 * 1024 * 1024);
  assert.deepEqual(defaultIngestRuleInput().formats, ['.md', '.markdown', '.txt', '.html', '.htm', '.pdf', '.docx', '.pptx', '.csv', '.xlsx']);
});

test('normalizeChunkConfig rejects sizes beyond 7500 and malformed separators', () => {
  assert.throws(() => normalizeChunkConfig({ size: ABSOLUTE_CHUNK_SIZE_CEILING + 1 }), /chunk\.size/);
  assert.throws(() => normalizeChunkConfig({ separators: [] }), /separators/);
  assert.throws(() => normalizeChunkConfig({ separators: ['\n', ''] }), /separators/);
  assert.throws(() => normalizeChunkConfig({ overlap: -1 }), /chunk\.overlap/);
});

test('rule validation failures are KbError carrying the offending field', () => {
  const cases = [
    [() => normalizeChunkConfig({ size: ABSOLUTE_CHUNK_SIZE_CEILING + 1 }), 'KB_PARSE_FAILED', 'chunk.size'],
    [() => normalizeChunkConfig({ separators: [] }), 'KB_PARSE_FAILED', 'chunk.separators'],
    [() => normalizeChunkConfig({ overlap: -1 }), 'KB_PARSE_FAILED', 'chunk.overlap'],
    [() => normalizeChunkConfig({ strategy: 'unknown' }), 'KB_PARSE_FAILED', 'chunk.strategy'],
    [() => normalizeChunkConfig({ maxChunks: 0 }), 'KB_PARSE_FAILED', 'chunk.maxChunks'],
    [() => normalizeIngestRuleInput({ formats: [] }), 'KB_FORMAT_REJECTED', 'formats'],
    [() => normalizeIngestRuleInput({ dedup: 'md5' }), 'KB_PARSE_FAILED', 'dedup'],
    [() => normalizeIngestRuleInput({ retry: { maxAttempts: 0 } }), 'KB_PARSE_FAILED', 'retry.maxAttempts'],
    [() => normalizeIngestRuleInput({ indexing: { keyword: false, vector: false, wiki: false, graph: false } }), 'KB_PARSE_FAILED', 'indexing.keyword'],
    [() => normalizeIngestRuleInput({ indexing: { keyword: true, vector: false, wiki: true, graph: false } }), 'KB_PARSE_FAILED', 'indexing.wiki'],
    [() => normalizeIngestRuleInput({ indexing: { keyword: true, vector: false, wiki: false, graph: true } }), 'KB_PARSE_FAILED', 'indexing.graph'],
  ];
  for (const [run, code, field] of cases) {
    assert.throws(run, (error) => error instanceof KbError && error.code === code && error.details.field === field, `expected ${code} / ${field}`);
  }
});

test('normalizeIngestRuleInput accepts every declared strategy and dedup mode', () => {
  for (const strategy of ['auto', 'heading', 'heuristic', 'recursive', 'legacy']) {
    assert.equal(normalizeChunkConfig({ strategy }).strategy, strategy);
  }
  for (const dedup of ['sha256', 'name+size', 'none']) {
    assert.equal(normalizeIngestRuleInput({ dedup }).dedup, dedup);
  }
  assert.deepEqual(normalizeIngestRuleInput({ indexing: { keyword: true, vector: true, wiki: false, graph: false } }).indexing, { keyword: true, vector: true, wiki: false, graph: false });
});

test('returned rules and normalized configs are copies, not storage/caller references', async () => {
  // A caller cannot mutate the caller-owned input back into the normalized config.
  const parentChild = { parentSize: 4096, childSize: 384 };
  const normalized = normalizeChunkConfig({ parentChild });
  parentChild.parentSize = 1;
  assert.equal(normalized.parentChild.parentSize, 4096);

  // A returned rule cannot mutate the persisted record; a re-read sees the stored value.
  const { root, ctx, service } = await setup();
  try {
    const record = await service.createForBase('b-1', { chunk: { size: 256 } });
    const rule = await service.getRule(actor, record.id);
    rule.chunk.size = 7500;
    rule.chunk.separators.push('!!!');
    rule.indexing.vector = true;
    rule.retry.maxAttempts = 99;
    const reread = await service.getRule(actor, record.id);
    assert.equal(reread.chunk.size, 256, 'mutating the returned rule does not reach the stored record');
    assert.deepEqual([...reread.chunk.separators], [...DEFAULT_SEPARATORS]);
    assert.equal(reread.indexing.vector, false);
    assert.equal(reread.retry.maxAttempts, 3);
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── rule CRUD over real storage tables ──────────────────────────────────────

test('createForBase normalizes the input, binds the server-generated id to the base and persists it', async () => {
  const { root, ctx, rulesTable, service } = await setup();
  try {
    const record = await service.createForBase('b-1', { chunk: { size: 256 } });
    assert.ok(record.id.length > 0);
    assert.equal(record.kbId, 'b-1');
    assert.equal(record.chunk.size, 256);
    assert.equal(record.chunk.overlap, DEFAULT_CHUNK_OVERLAP, 'unspecified fields take defaults');
    assert.deepEqual(rulesTable.get(ruleKey(record.id)), record, 'the record is stored under its key');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('getRule authorizes read and audits the outcome', async () => {
  const { root, ctx, access, audit, service } = await setup();
  try {
    const record = await service.createForBase('b-1', undefined);
    const rule = await service.getRule(actor, record.id);
    assert.equal(rule.id, record.id);
    assert.equal(rule.kbId, 'b-1');
    assert.equal(access.calls.at(-1).action, 'read');
    assert.equal(access.calls.at(-1).resource.id, record.id);
    assert.equal(audit.events.at(-1).action, 'knowledge.getRule');
    assert.equal(audit.events.at(-1).outcome, 'succeeded');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('getRule returns KB_NOT_FOUND and audits denied without reaching authorization', async () => {
  const { root, ctx, access, audit, service } = await setup();
  try {
    await assert.rejects(
      service.getRule(actor, 'missing'),
      (error) => error instanceof KbError && error.code === 'KB_NOT_FOUND',
    );
    assert.equal(access.calls.length, 0);
    assert.equal(audit.events.at(-1).outcome, 'denied');
    assert.equal(audit.events.at(-1).code, 'KB_NOT_FOUND');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('cross-organization access is default-denied, audited and precedes authorization', async () => {
  const { root, ctx, access, audit, service } = await setup();
  try {
    const crossActor = { ...actor, organizationId: 'org-b' };
    const seeded = await service.createForBase('b-1', undefined);
    // org-b actor against an org-a rule
    await assert.rejects(
      service.getRule(crossActor, seeded.id),
      (error) => error instanceof KbError && error.code === 'KB_UNAUTHORIZED',
    );
    assert.equal(audit.events.at(-1).outcome, 'denied', 'the structural org rejection leaves an audit row');
    assert.equal(audit.events.at(-1).code, 'KB_UNAUTHORIZED');
    assert.equal(audit.events.at(-1).action, 'knowledge.getRule');
    // org-a actor against a rule whose base belongs to org-b
    const crossRecord = await service.createForBase('b-cross', undefined);
    await assert.rejects(
      service.getRule(actor, crossRecord.id),
      (error) => error instanceof KbError && error.code === 'KB_UNAUTHORIZED' && error.details.requiredOrganizationId === 'org-b',
    );
    assert.equal(audit.events.at(-1).outcome, 'denied');
    assert.equal(audit.events.at(-1).code, 'KB_UNAUTHORIZED');
    assert.equal(access.calls.length, 0, 'the structural org check precedes access authorization');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('updateRule requires manage, keeps server-side id/kbId and drops omitted optional fields', async () => {
  const { root, ctx, access, audit, service } = await setup();
  try {
    const record = await service.createForBase('b-1', { namePattern: '^手册', chunk: { size: 256 } });
    const updated = await service.updateRule(actor, record.id, { formats: ['md'], chunk: { size: 1024, overlap: 100 } });
    assert.equal(updated.id, record.id, 'the server keeps the original id');
    assert.equal(updated.kbId, 'b-1', 'the server keeps the original kbId — callers cannot re-parent a rule');
    assert.equal(updated.chunk.size, 1024);
    assert.equal(updated.chunk.overlap, 100);
    assert.deepEqual([...updated.formats], ['.md']);
    assert.equal(updated.namePattern, undefined, 'an omitted optional field is dropped, not leaked from the old rule');
    assert.equal(access.calls.at(-1).action, 'manage', 'updateRule is the manage-gated mutation');
    assert.equal(audit.events.at(-1).outcome, 'succeeded');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('updateRule surfaces the access denial as KB_UNAUTHORIZED with an audit trail', async () => {
  const { root, ctx, access, audit, service } = await setup();
  try {
    const record = await service.createForBase('b-1', undefined);
    access.queue.push({ effect: 'deny', code: 'org/policy-manage' });
    await assert.rejects(
      service.updateRule(actor, record.id, {}),
      (error) => error instanceof KbError && error.code === 'KB_UNAUTHORIZED' && error.details.reason === 'org/policy-manage',
    );
    assert.equal(audit.events.at(-1).outcome, 'denied');
    assert.equal(audit.events.at(-1).code, 'org/policy-manage');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── retry decision semantics ────────────────────────────────────

test('planRetry requeues a failed document within budget and refuses beyond it', () => {
  assert.equal(planRetry({ status: 'failed', attempts: 0 }, 3).action, 'requeue');
  assert.equal(planRetry({ status: 'failed', attempts: 2 }, 3).action, 'requeue');
  const exhausted = planRetry({ status: 'failed', attempts: 3 }, 3);
  assert.equal(exhausted.action, 'exhausted');
  assert.ok(exhausted.warning.includes('3'), 'the warning names the budget');
  assert.equal(planRetry({ status: 'pending', attempts: 0 }, 3).action, 'invalid-state');
  assert.equal(planRetry({ status: 'parsing', attempts: 1 }, 3).action, 'invalid-state');
  assert.equal(planRetry({ status: 'indexing', attempts: 1 }, 3).action, 'invalid-state');
  // a READY document is the explicit rebuild entry —
  // requeued regardless of the failure budget (generation migration).
  assert.equal(planRetry({ status: 'ready', attempts: 1 }, 3).action, 'requeue');
  assert.equal(planRetry({ status: 'ready', attempts: 9 }, 3).action, 'requeue', 'the rebuild is not throttled by the failure budget');
});
