// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { AccessManager } from '../../access/dist/index.js';
import { AuditJournal } from '../../audit/dist/index.js';
import { LibraryManager } from '../../library/dist/index.js';
import * as Knowledge from '../dist/index.js';
import { Bm25Index, tokenize } from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


const { baseKey, chunkKey, documentKey, openKnowledgeDomains } = Knowledge;

// Full-stack boot identical to kb-service.test.mjs (real Storage + JSON backend,
// real AuditJournal/AccessManager/LibraryManager, official apply() composition).
const membershipDirectory = new Map([
  ['organization-a', 'owner-a', 'owner'],
  ['organization-a', 'member-a', 'member'],
].map(([organizationId, principalId, role]) => [
  `${organizationId}:${principalId}`,
  { organizationId, principalId, principalKind: 'human', role, state: 'active', revision: `membership-${principalId}-1` },
]));

const identity = {
  id: 'test-identity',
  async resolve() { throw new Error('not used'); },
  profile() { throw new Error('not used'); },
  // KB-07 MCP registration probes this capability at boot (ADR-0034); never
  // invoked by these retrieval tests.
  async authenticate() { throw new Error('not used'); },
  membership(organizationId, principalId) { return membershipDirectory.get(`${organizationId}:${principalId}`); },
};

const actor = (principalId, organizationId = 'organization-a', sessionId) => ({
  principalId, organizationId, requestId: `request-${principalId}-${organizationId}`, resolvedBy: 'test-identity',
  ...(sessionId === undefined ? {} : { sessionId }),
});

const withCode = (code) => (error) => error?.code === code;

/** Live-settings stub shaped like the KB-06 Volatile config object (all ten declared fields). */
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

async function boot(root, config = configStub()) {
  const ctx = new Context();
  try {
    ctx.provide('workdshIdentity', identity);
    // KB-06 integration-scope carriers (see kb-service.test.mjs): inert stubs
    // that keep the composition scopes resolvable for service-level tests.
    ctx.provide('tools', { register: () => () => {}, get: () => undefined });
    ctx.provide('connection', { fetch: { register: () => () => {} } });
    ctx.provide('credentials', { resolve: async () => undefined });
    // KB-07 MCP scope carrier: the external `/knowledge/mcp` endpoint registers
    // on the official webServer seam; service-level tests never invoke it.
    ctx.provide('webServer', { register: () => () => {} });
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(AuditJournal);
    await ctx.plugin(AccessManager);
    await ctx.plugin(LibraryManager, { root: join(root, 'library') });
    await Knowledge.apply(ctx, { ...config, storageRoot: join(root, 'knowledge') });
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
  chunk: { size: 512, overlap: 0, separators: ['\n\n'], strategy: 'recursive', maxChunks: 5000 },
  indexing: { keyword: true, vector: false, wiki: false, graph: false },
  retry: { maxAttempts: 3 },
  ...overrides,
});

const vectorRule = (chunkOverrides = {}) => ruleInput({
  chunk: { size: 512, overlap: 0, separators: ['\n\n'], strategy: 'recursive', maxChunks: 5000, ...chunkOverrides },
  indexing: { keyword: true, vector: true, wiki: false, graph: false },
});

const upload = (ctx, who, kbId, name, content, operationId, extra = {}) => ctx.workdshKnowledge.upload(
  who, kbId, { name, bytes: enc(content), operationId, ...extra },
);

/** The ingest run is fire-and-forget: poll until the document reaches a terminal state. */
async function waitDocument(ctx, who, kbId, documentId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const doc = await ctx.workdshKnowledge.documentStatus(who, kbId, documentId);
    if (doc.status === 'ready' || doc.status === 'failed') return doc;
    if (Date.now() > deadline) throw new Error(`document ${documentId} stuck at ${doc.status}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// ── mock retrieval engines ────────────────────────────────────────────────────

// Deterministic multi-hot vectors over a fixed keyword vocabulary, dim 4 —
// a text containing 苹果 lights bit 0, 香蕉 bit 1, 樱桃 bit 2, 橙子 bit 3.
const KEYWORDS = ['苹果', '香蕉', '樱桃', '橙子'];
const vectorFor = (text) => {
  const vector = [0, 0, 0, 0];
  KEYWORDS.forEach((keyword, index) => { if (text.includes(keyword)) vector[index] = 1; });
  return vector;
};

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

/**
 * Embedding mock serving BOTH protocols on one server. `vectorize` overrides the
 * default keyword multi-hot mapping (used to simulate an engine whose output
 * length drifts between the ingest and the query calls).
 */
async function startEmbeddingServer(vectorize = vectorFor) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      const inputs = Array.isArray(payload.input) ? payload.input : [];
      res.setHeader('content-type', 'application/json');
      if (req.url === '/embed') {
        res.end(JSON.stringify({ embeddings: inputs.map((text) => vectorize(text)) }));
      } else if (req.url === '/embeddings') {
        res.end(JSON.stringify({ data: inputs.map((text, index) => ({ index, embedding: vectorize(text) })) }));
      } else if (req.url === '/broken/embed') {
        // The client joins the endpoint and the protocol path as `${endpoint}/embed`,
        // so a `/broken` endpoint lands here.
        res.statusCode = 500;
        res.end(JSON.stringify({ code: 'mock/down', message: 'engine exploded' }));
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
  });
  return { server, url: await listen(server) };
}

/** Rerank mock: the score function decides the ranking the client will see. */
async function startRerankServer(scoresFor) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ scores: scoresFor(payload.documents ?? [], payload) }));
    });
  });
  return { server, url: await listen(server) };
}

/** A port with nothing listening on it (connection-refused fixture). */
async function closedPortUrl() {
  const server = createServer(() => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

// ── engine units ──────────────────────────────────────────────────────────────

test('BM25 engine: CJK bigrams, latin/digit word tokens, unigram fallback and deterministic ordering', () => {
  assert.deepEqual(tokenize('苹果 香蕉'), ['苹果', '香蕉'], 'CJK runs bigram, punctuation/whitespace separates');
  assert.deepEqual(tokenize('I like Apple 42'), ['i', 'like', 'apple', '42'], 'latin/digit runs lowercase');
  assert.deepEqual(tokenize('中'), ['中'], 'a length-1 CJK run degrades to a unigram');
  assert.deepEqual(tokenize('中文分词'), ['中文', '文分', '分词'], 'a CJK run of n≥2 yields n-1 bigrams');
  const index = Bm25Index.build([
    { chunkId: 'b', indexText: '苹果 香蕉' },
    { chunkId: 'a', indexText: '苹果 香蕉' },
    { chunkId: 'c', indexText: '香蕉' },
  ]);
  const hits = index.search('苹果', 10);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((hit) => hit.chunkId), ['a', 'b'], 'equal scores are ordered by chunkId ascending');
});

// ── BM25-only search ─────────────────────────────────────────────────────────

test('BM25-only search: normalized scores in [0,1], deterministic order, topK above the chunk count returns all', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-bm25-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, 'BM25库', ruleInput());
    const docA = await upload(ctx, owner, base.id, '苹果.md', '# 苹果\n\n苹果是很甜的水果。', 'op-b1');
    const docB = await upload(ctx, owner, base.id, '香蕉.md', '香蕉是另一种水果。', 'op-b2');
    assert.equal((await waitDocument(ctx, owner, base.id, docA.id)).status, 'ready');
    assert.equal((await waitDocument(ctx, owner, base.id, docB.id)).status, 'ready');

    const hits = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '水果', topK: 50 });
    assert.equal(hits.length, 2, 'topK above the chunk count returns every chunk');
    assert.ok(hits.every((hit) => hit.score > 0 && hit.score <= 1), 'BM25-only scores are max-normalized into [0,1]');
    for (let i = 1; i < hits.length; i += 1) assert.ok(hits[i - 1].score >= hits[i].score, 'scores descend');
    assert.equal(hits[0].score, 1, 'the best hit carries the result-set max score 1');
    // Citation shape (contract): identity + content + score, location from the heading.
    const top = hits.find((hit) => hit.name === '苹果.md');
    assert.ok(top.documentId && top.chunkId && top.assetId && top.revisionId && typeof top.excerpt === 'string');
    assert.equal(top.location, '# 苹果', 'contextHeader becomes the citation location');

    const again = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '水果', topK: 50 });
    assert.deepEqual(again.map((hit) => hit.chunkId), hits.map((hit) => hit.chunkId), 'search is deterministic');
    assert.deepEqual(again.map((hit) => hit.score), hits.map((hit) => hit.score));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('search input validation: empty text and out-of-range topK fail with KB_PARSE_FAILED + field', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-qval-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '校验库', ruleInput());
    await assert.rejects(ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '   ' }), withCode('KB_PARSE_FAILED'));
    for (const topK of [0, 51, 1.5]) {
      const error = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果', topK }).then(
        () => { throw new Error(`topK ${topK} should have been rejected`); },
        (error) => error,
      );
      assert.equal(error.code, 'KB_PARSE_FAILED');
      assert.equal(error.details.field, 'topK');
    }
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── no-BM25-fallback semantics ───────────────────────────────────────────────

test('vector-enabled base without embedding config: upload fails loud, search fails loud even with zero vectors (no BM25 fallback)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-nofallback-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '无回退库', vectorRule());
    const doc = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-nf1');
    const finished = await waitDocument(ctx, owner, base.id, doc.id);
    assert.equal(finished.status, 'failed', 'the upload-path vector indexing fails without a config');
    assert.equal(finished.failure.code, 'KB_RETRIEVAL_UNAVAILABLE');
    assert.ok(finished.failure.message.includes('embedding 未配置'));
    // Boundary order: config-missing fires BEFORE the empty-store empty-result
    // path — a vector-enabled base never silently degrades to BM25.
    await assert.rejects(
      ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' }),
      withCode('KB_RETRIEVAL_UNAVAILABLE'),
    );
    assert.equal((await ctx.workdshKnowledge.listDocuments(owner, base.id)).length, 1, 'no other document was ingested');
    await assert.rejects(ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '' }), withCode('KB_PARSE_FAILED'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('settings save without restart: committing the endpoint into the running volatile refs (no event) unblocks the vector ingest and the search', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-savesettings-'));
  const embedding = await startEmbeddingServer();
  // Mutable settings standing in for the loader's Volatile references: the
  // page's save commits values into these refs IN PLACE (loader
  // _commitVolatile) and dispatches `loader/volatile-update` to the OWNING
  // fiber only — the `workdsh-knowledge-retrieval` child scope hears nothing,
  // so only the live source (re-read on every operation) can make the save
  // effective. Regression: the old event-gated snapshot push kept the boot
  // snapshot and every subsequent ingest/search failed loud.
  const settings = { embeddingEndpoint: '' };
  const config = { ...configStub(), embeddingEndpoint: { get: () => settings.embeddingEndpoint } };
  let ctx;
  try {
    ctx = await boot(root, config);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '保存生效库', vectorRule());
    const doc = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-save1');
    const failed = await waitDocument(ctx, owner, base.id, doc.id);
    assert.equal(failed.status, 'failed', 'before the save the vector ingest fails loud');
    assert.equal(failed.failure.code, 'KB_RETRIEVAL_UNAVAILABLE');
    assert.ok(failed.failure.message.includes('embedding 未配置'));

    // THE SAVE: the endpoint lands in the running reference. No event, no
    // restart, no re-apply — the next operation must already see it.
    settings.embeddingEndpoint = embedding.url;
    const retried = await ctx.workdshKnowledge.retry(owner, base.id, doc.id);
    const ready = await waitDocument(ctx, owner, base.id, retried.id);
    assert.equal(ready.status, 'ready', 'after the save the same document ingests vectors');
    const hits = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    assert.equal(hits.length, 1);
    assert.ok(hits[0].score > 1 / 61, 'the vector leg fused with the BM25 leg after the save');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

// ── hybrid RRF fusion ────────────────────────────────────────────────────────

test('hybrid search: both legs rank, RRF accumulates for repeat hits (score > 1/61, ≤ 2/61)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-rrf-'));
  const embedding = await startEmbeddingServer();
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url } });
    const base = await ctx.workdshKnowledge.createBase(owner, '混合库', vectorRule());
    const docA = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-h1');
    const docB = await upload(ctx, owner, base.id, '香蕉.md', '香蕉是另一种水果。', 'op-h2');
    const docC = await upload(ctx, owner, base.id, '混合.md', '苹果和香蕉都摆在了桌上。', 'op-h3');
    for (const doc of [docA, docB, docC]) {
      assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready', `${doc.name} ingests with vectors`);
    }
    const hits = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果', topK: 8 });
    assert.ok(hits.length >= 2, 'both 苹果 chunks are recalled');
    assert.ok(hits.every((hit) => hit.name !== '香蕉.md'), 'chunks without the query keyword do not surface');
    // Every returned chunk was hit by BOTH legs (BM25 and the vector scan both
    // cover the 苹果 chunks) → RRF accumulated: 1/(60+1) < score ≤ 2/(60+1).
    assert.ok(hits.every((hit) => hit.score > 1 / 61 + 1e-12), `RRF repeat hits accumulate (scores: ${hits.map((h) => h.score)})`);
    assert.ok(hits.every((hit) => hit.score <= 2 / 61 + 1e-12), 'the RRF upper bound holds');
    for (let i = 1; i < hits.length; i += 1) assert.ok(hits[i - 1].score >= hits[i].score);
  } finally {
    if (ctx) { await ctx.fiber.dispose(); }
    embedding.server.close();
    await cleanup(root);
  }
});

test('openai-compatible protocol embeds and searches; a missing model fails loud with the field', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-openai-'));
  const embedding = await startEmbeddingServer();
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    // Loud config validation at use time (not at configure time — the config
    // is inert until a vector operation reads it).
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'openai-compatible', endpoint: embedding.url } });
    const base = await ctx.workdshKnowledge.createBase(owner, '开放库', vectorRule());
    const doc = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-o0');
    const failed = await waitDocument(ctx, owner, base.id, doc.id);
    assert.equal(failed.status, 'failed');
    assert.equal(finishedCode(failed), 'KB_PARSE_FAILED', 'openai-compatible without a model is a config fault');
    // With the model present the protocol round-trips through /embeddings.
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'openai-compatible', endpoint: embedding.url, model: 'mock-embedding' } });
    const retried = await ctx.workdshKnowledge.retry(owner, base.id, doc.id);
    assert.equal((await waitDocument(ctx, owner, base.id, retried.id)).status, 'ready');
    const hits = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    assert.equal(hits.length, 1);
    assert.ok(hits[0].score > 1 / 61, 'the vector leg fused with the BM25 leg');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

const finishedCode = (doc) => doc.failure?.code;

test('empty vector store on a configured hybrid base: the vector leg is empty, single-leg RRF scores stand', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-emptyvec-'));
  const embedding = await startEmbeddingServer();
  let ctx;
  try {
    // 1) Ingest a ready document with vectors.
    ctx = await boot(root);
    const owner = actor('owner-a');
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url } });
    const base = await ctx.workdshKnowledge.createBase(owner, '空向量库', vectorRule());
    const doc = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-ev1');
    assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready');
    await ctx.fiber.dispose();

    // 2) Drop ALL vectors of the kb (chunks stay) by deleting their records in
    // the shared store — that is exactly what a 「向量丢失」 state looks like.
    const vectorDirectory = join(root, 'knowledge', 'index', 'vectors');
    for (const entry of readdirSync(vectorDirectory)) rmSync(join(vectorDirectory, entry));

    // 3) Full boot: configured hybrid + zero stored vectors → the vector leg
    // is empty WITHOUT an engine call; the RRF over the single BM25 leg gives
    // exact 1/(60+rank) scores.
    ctx = await boot(root);
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url } });
    const hits = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    assert.equal(hits.length, 1);
    assert.ok(Math.abs(hits[0].score - 1 / 61) < 1e-12, `single-leg RRF score is 1/61, got ${hits[0].score}`);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

// ── generation (fingerprint) handling ────────────────────────────────────────

test('generation switch: search fails loud, vector-less uploads are blocked, per-document retry rebuilds to convergence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-gen-'));
  const embedding = await startEmbeddingServer();
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    // The model participates in the generation fingerprint even on the custom
    // protocol (optional there, but fingerprinted when present), so switching
    // 'gen-a' → 'gen-b' flips the generation against the same mock server.
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url, model: 'gen-a' } });
    const base = await ctx.workdshKnowledge.createBase(owner, '代际库', vectorRule());
    const docA = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-g1');
    assert.equal((await waitDocument(ctx, owner, base.id, docA.id)).status, 'ready');

    // Switch the live config to a different generation.
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url, model: 'gen-b' } });
    const error = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' }).then(
      () => { throw new Error('search across generations should fail'); },
      (error) => error,
    );
    assert.equal(error.code, 'KB_RETRIEVAL_UNAVAILABLE');
    assert.ok(error.message.includes('重建'), 'the failure points at the explicit rebuild path');

    // A NEW document without prior vectors is blocked from seeding a mixed store.
    const docB = await upload(ctx, owner, base.id, '樱桃.md', '樱桃也甜。', 'op-g2');
    const failedB = await waitDocument(ctx, owner, base.id, docB.id);
    assert.equal(failedB.status, 'failed');
    assert.equal(failedB.failure.code, 'KB_RETRIEVAL_UNAVAILABLE');

    // The document that HAD vectors is the explicit rebuild transition: its
    // retry re-embeds under the new generation (hadVectors exception).
    const retriedA = await ctx.workdshKnowledge.retry(owner, base.id, docA.id);
    assert.equal((await waitDocument(ctx, owner, base.id, retriedA.id)).status, 'ready', 'hadVectors allows the rebuild');
    // With the store uniform again, the blocked document rebuilds too.
    const retriedB = await ctx.workdshKnowledge.retry(owner, base.id, docB.id);
    assert.equal((await waitDocument(ctx, owner, base.id, retriedB.id)).status, 'ready', 'convergence after the uniform rebuild');
    const hits = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    assert.equal(hits.length, 1, 'search works again after full convergence');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

test('query-side dimension drift: an engine that keeps its fingerprint but changes its output length fails loud', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-dimdrift-'));
  // A mutable "drifted" switch: the store is ingested at dim 4 (the keyword
  // vocabulary), then the SAME protocol/endpoint/model returns dim 3. The
  // fingerprint is unchanged, so only the query-length check can catch it —
  // without it, `dotProduct`'s min-length truncation would silently reorder.
  let drifted = false;
  const embedding = await startEmbeddingServer((text) => (drifted ? [1, 0, 0] : vectorFor(text)));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url, model: 'gen-a' } });
    const base = await ctx.workdshKnowledge.createBase(owner, '漂移库', vectorRule());
    const doc = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-dd1');
    assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready');
    // Baseline: the healthy generation searches fine.
    assert.equal((await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' })).length, 1);

    drifted = true;
    const error = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' }).then(
      () => { throw new Error('a dims drift under an unchanged fingerprint must fail the search'); },
      (error) => error,
    );
    assert.equal(error.code, 'KB_RETRIEVAL_UNAVAILABLE', 'no BM25 fallback on a dimension change');
    assert.equal(error.details.expectedDims, 4);
    assert.equal(error.details.receivedDims, 3);
    assert.ok(error.message.includes('重建'), 'the failure points at the explicit rebuild path');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

test('engine HTTP failures map to the contract codes; no BM25 fallback on the search path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-engfail-'));
  const embedding = await startEmbeddingServer();
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    // A working generation first: one ready document seeds the vector store.
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url } });
    const base = await ctx.workdshKnowledge.createBase(owner, '引擎故障库', vectorRule());
    const doc0 = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-ef0');
    assert.equal((await waitDocument(ctx, owner, base.id, doc0.id)).status, 'ready');

    // The /broken endpoint forms a DIFFERENT generation (endpoint is fingerprinted),
    // so the search fails loud KB_RETRIEVAL_UNAVAILABLE even though the BM25 leg
    // has hits — the strongest no-fallback assertion.
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: `${embedding.url}/broken` } });
    await assert.rejects(
      ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' }),
      withCode('KB_RETRIEVAL_UNAVAILABLE'),
    );

    // Non-2xx engine response on the WRITE path → KB_RETRIEVAL_FAILED.
    const doc = await upload(ctx, owner, base.id, '橙子.md', '橙子也很有风味。', 'op-ef1');
    const failed = await waitDocument(ctx, owner, base.id, doc.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failure.code, 'KB_RETRIEVAL_FAILED');
    assert.ok(failed.failure.message.includes('HTTP 500'), 'the engine status rides along');

    // Unreachable endpoint (connection layer) → KB_RETRIEVAL_UNAVAILABLE.
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: await closedPortUrl() } });
    const doc2 = await upload(ctx, owner, base.id, '樱桃.md', '樱桃同样甜。', 'op-ef2');
    const failed2 = await waitDocument(ctx, owner, base.id, doc2.id);
    assert.equal(failed2.status, 'failed');
    assert.equal(failed2.failure.code, 'KB_RETRIEVAL_UNAVAILABLE');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

// ── per-KB vector ceiling (KB_CHUNK_LIMIT, two triggers) ─────────────────────

test('vector ceilings: the total-volume trigger and the chunker trigger both fail KB_CHUNK_LIMIT with distinguishable messages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-limit-'));
  const embedding = await startEmbeddingServer();
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    // Inject a tiny total limit so the 20,000 path is testable without 20k rows.
    ctx.workdshKnowledge.configureRetrieval({
      embedding: { protocol: 'custom', endpoint: embedding.url },
      vectorTotalLimit: 3,
    });
    const base = await ctx.workdshKnowledge.createBase(owner, '总量库', vectorRule({ size: 32 }));
    const fourParagraphs = ['甲'.repeat(40), '乙'.repeat(40), '丙'.repeat(40), '丁'.repeat(40)].join('\n\n');
    const doc = await upload(ctx, owner, base.id, '四段.md', fourParagraphs, 'op-l1');
    const failed = await waitDocument(ctx, owner, base.id, doc.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failure.code, 'KB_CHUNK_LIMIT');
    assert.ok(failed.failure.message.includes('向量总量'), 'the total-volume trigger names itself');

    // The chunker trigger (maxChunks) on a keyword-only base — same code,
    // different message.
    const other = await ctx.workdshKnowledge.createBase(owner, '块数库', ruleInput({
      chunk: { size: 32, overlap: 0, separators: ['\n\n'], strategy: 'recursive', maxChunks: 2 },
    }));
    const threeParagraphs = ['子'.repeat(40), '丑'.repeat(40), '寅'.repeat(40)].join('\n\n');
    const doc2 = await upload(ctx, owner, other.id, '三段.md', threeParagraphs, 'op-l2');
    const failed2 = await waitDocument(ctx, owner, other.id, doc2.id);
    assert.equal(failed2.status, 'failed');
    assert.equal(failed2.failure.code, 'KB_CHUNK_LIMIT');
    assert.ok(!failed2.failure.message.includes('向量总量'), 'the chunker trigger does not claim the total-volume cause');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

// ── rerank ───────────────────────────────────────────────────────────────────

test('rerank reorders without rewriting scores; an unreachable rerank endpoint is KB_RETRIEVAL_FAILED', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-rerank-'));
  const embedding = await startEmbeddingServer();
  // Reverse the fused order: each candidate scores LOWER than the previous
  // one's successor — i.e. the LAST candidate gets the best rerank score.
  const rerank = await startRerankServer((documents) => documents.map((_, index) => index));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url } });
    const base = await ctx.workdshKnowledge.createBase(owner, '重排库', vectorRule());
    const docA = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-r1');
    const docB = await upload(ctx, owner, base.id, '混合.md', '苹果和香蕉都在桌上。', 'op-r2');
    for (const doc of [docA, docB]) {
      assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready');
    }
    const query = { kbId: base.id, text: '苹果', topK: 2 };
    const plain = await ctx.workdshKnowledge.search(owner, query);
    assert.equal(plain.length, 2);

    ctx.workdshKnowledge.configureRetrieval({
      embedding: { protocol: 'custom', endpoint: embedding.url },
      rerank: { endpoint: rerank.url },
    });
    const reranked = await ctx.workdshKnowledge.search(owner, query);
    assert.notDeepEqual(reranked.map((hit) => hit.chunkId), plain.map((hit) => hit.chunkId), 'rerank changed the order');
    const plainScores = new Map(plain.map((hit) => [hit.chunkId, hit.score]));
    for (const hit of reranked) {
      assert.equal(hit.score, plainScores.get(hit.chunkId), 'rerank does NOT rewrite citation.score');
    }
    // NOTE: deliberately NO monotonic-score assertion here — rerank reorders
    // while scores keep their fused values, so the returned score sequence is
    // intentionally NOT sorted (the score-swap assertion above is the contract).

    // Unreachable rerank endpoint → FAILED (not UNAVAILABLE), search fails loud.
    ctx.workdshKnowledge.configureRetrieval({
      embedding: { protocol: 'custom', endpoint: embedding.url },
      rerank: { endpoint: await closedPortUrl() },
    });
    const error = await ctx.workdshKnowledge.search(owner, query).then(
      () => { throw new Error('an unreachable rerank must fail the search'); },
      (error) => error,
    );
    assert.equal(error.code, 'KB_RETRIEVAL_FAILED');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    rerank.server.close();
    await cleanup(root);
  }
});

// ── sessions & ask ───────────────────────────────────────────────────────────

test('ask sessions: explicit, deterministic auto-session per actor.sessionId, temporary per call, foreign sessions rejected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-sess-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '会话库', ruleInput());
    // The heading breadcrumb gives the chunk a contextHeader → the citation
    // location exercises the `[n] name · location` context format.
    const doc = await upload(ctx, owner, base.id, '苹果.md', '# 苹果\n\n苹果是很甜的水果。', 'op-s1');
    assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready');
    // A second matching document so one ask yields ≥2 context blocks (the
    // blank-line separator assertion needs more than one).
    const doc2 = await upload(ctx, owner, base.id, '苹果种植.md', '# 苹果种植\n\n苹果喜欢凉爽的气候。', 'op-s2');
    assert.equal((await waitDocument(ctx, owner, base.id, doc2.id)).status, 'ready');

    // Explicit session through createSession.
    const explicit = await ctx.workdshKnowledge.createSession(owner, base.id, '专题会话');
    assert.equal(explicit.title, '专题会话');
    assert.equal(explicit.kbId, base.id);
    assert.equal(explicit.organizationId, 'organization-a');
    assert.equal(explicit.principalId, 'owner-a');

    // Explicit sessionId on ask → honored.
    const answer1 = await ctx.workdshKnowledge.ask(owner, { kbId: base.id, text: '苹果' }, explicit.id);
    assert.equal(answer1.sessionId, explicit.id);
    assert.equal(answer1.question, '苹果');
    assert.ok(answer1.citations.length >= 2, 'both 苹果 chunks are citable');
    assert.ok(answer1.context.startsWith('[1] '), 'context blocks are numbered');
    assert.ok(answer1.context.includes(' · # 苹果\n'), 'the heading breadcrumb rides in the context header');
    assert.ok(answer1.context.includes('\n\n'), 'blocks are blank-line separated');

    // Omitted + actor.sessionId → deterministic auto session, merged on repeat.
    const withPageSession = actor('owner-a', 'organization-a', 'page-session-1');
    const answer2 = await ctx.workdshKnowledge.ask(withPageSession, { kbId: base.id, text: '苹果' });
    const expectedAuto = `auto:${base.id}:page-session-1`;
    assert.equal(answer2.sessionId, expectedAuto);
    const answer3 = await ctx.workdshKnowledge.ask(withPageSession, { kbId: base.id, text: '水果' });
    assert.equal(answer3.sessionId, expectedAuto, 'the same page session merges into one conversation');
    assert.ok(answer3.context.length > 0, 'ask always returns the citable context');

    // Omitted without actor.sessionId → a fresh temporary session per ask.
    const answerA = await ctx.workdshKnowledge.ask(owner, { kbId: base.id, text: '苹果' });
    const answerB = await ctx.workdshKnowledge.ask(owner, { kbId: base.id, text: '苹果' });
    assert.notEqual(answerA.sessionId, answerB.sessionId);

    // listSessions: newest activity first, id asc as the stability key.
    const sessions = await ctx.workdshKnowledge.listSessions(owner, base.id);
    assert.ok(sessions.length >= 4);
    const ids = new Set(sessions.map((session) => session.id));
    assert.ok(ids.has(expectedAuto) && ids.has(explicit.id));
    for (let i = 1; i < sessions.length; i += 1) {
      assert.ok(sessions[i - 1].lastMessageAt >= sessions[i].lastMessageAt, 'sorted by lastMessageAt desc');
    }

    // A session of ANOTHER base is KB_SESSION_NOT_FOUND (kbId mismatch).
    const other = await ctx.workdshKnowledge.createBase(owner, '另一库', ruleInput());
    await assert.rejects(
      ctx.workdshKnowledge.ask(owner, { kbId: other.id, text: '苹果' }, explicit.id),
      withCode('KB_SESSION_NOT_FOUND'),
    );
    // 共享实例（B2-001）：成员能读这个库，但**别人的会话**仍然不可见——
    // 会话归属是主体私有的，于是会话级闸门先报 KB_SESSION_NOT_FOUND。
    await assert.rejects(
      ctx.workdshKnowledge.ask(actor('member-a'), { kbId: base.id, text: '苹果' }, explicit.id),
      withCode('KB_SESSION_NOT_FOUND'),
    );
    // An unknown sessionId is KB_SESSION_NOT_FOUND.
    await assert.rejects(
      ctx.workdshKnowledge.ask(owner, { kbId: base.id, text: '苹果' }, 'session-does-not-exist'),
      withCode('KB_SESSION_NOT_FOUND'),
    );
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('an archived base does not participate in search/ask/createSession; listing sessions keeps working', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-archsr-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '归档检索库', ruleInput());
    const doc = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-ar1');
    assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready');
    await ctx.workdshKnowledge.createSession(owner, base.id, '历史会话');
    await ctx.workdshKnowledge.archiveBase(owner, base.id);
    await assert.rejects(ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' }), withCode('KB_NOT_FOUND'));
    await assert.rejects(ctx.workdshKnowledge.ask(owner, { kbId: base.id, text: '苹果' }), withCode('KB_NOT_FOUND'));
    await assert.rejects(ctx.workdshKnowledge.createSession(owner, base.id, '新会话'), withCode('KB_NOT_FOUND'));
    assert.equal((await ctx.workdshKnowledge.listSessions(owner, base.id)).length, 1, 'reads keep working after archival');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('shared-instance search works for every member; cross-organization is a loud KB_UNAUTHORIZED', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-iso-'));
  let ctx;
  try {
    ctx = await boot(root);
    const base = await ctx.workdshKnowledge.createBase(actor('owner-a'), '共享检索库', ruleInput());
    const sharedDoc = await upload(ctx, actor('owner-a'), base.id, '苹果.md', '苹果是很甜的水果。', 'op-iso-s');
    assert.equal((await waitDocument(ctx, actor('owner-a'), base.id, sharedDoc.id)).status, 'ready');
    // B2-001：同组织成员直接可检索/可问答，不需要任何 grant。
    assert.ok((await ctx.workdshKnowledge.search(actor('member-a'), { kbId: base.id, text: '苹果' })).length >= 1);
    assert.ok((await ctx.workdshKnowledge.ask(actor('member-a'), { kbId: base.id, text: '苹果' })).context.length >= 0);
    await assert.rejects(
      ctx.workdshKnowledge.search(actor('owner-b', 'organization-b'), { kbId: base.id, text: '苹果' }),
      withCode('KB_UNAUTHORIZED'),
    );
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── boundary ⑤: vector/chunk inconsistency ───────────────────────────────────

test('a stored vector without its chunk row is skipped and audited (boundary ⑤)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-orphan-'));
  const embedding = await startEmbeddingServer();
  let ctx;
  try {
    // 1) Ingest a two-chunk document with vectors.
    ctx = await boot(root);
    const owner = actor('owner-a');
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url } });
    const base = await ctx.workdshKnowledge.createBase(owner, '孤儿库', vectorRule({ size: 32 }));
    const twoParagraphs = ['苹果段落。'.repeat(6), '香蕉段落。'.repeat(6)].join('\n\n');
    const doc = await upload(ctx, owner, base.id, '两段.md', twoParagraphs, 'op-or1');
    assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready');
    const before = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    await ctx.fiber.dispose();

    // 2) Delete one chunk ROW from the shared store, KEEPING its vector — exactly
    //    the inconsistency the search path must survive.
    const chunkDirectory = join(root, 'knowledge', 'index', 'chunks');
    const records = readdirSync(chunkDirectory).map((entry) => ({
      file: join(chunkDirectory, entry),
      envelope: JSON.parse(readFileSync(join(chunkDirectory, entry), 'utf8')),
    }));
    const targetEntry = records.find(({ envelope }) => envelope.value.kbId === base.id && envelope.value.content.includes('苹果'));
    assert.ok(targetEntry, 'the 苹果 chunk exists');
    const target = [targetEntry.envelope.key, targetEntry.envelope.value];
    rmSync(targetEntry.file);

    // 3) Full boot: the orphan vector is skipped, the chunk disappears from the
    // results, and the audit journal carries the orphan-vector row.
    ctx = await boot(root);
    ctx.workdshKnowledge.configureRetrieval({ embedding: { protocol: 'custom', endpoint: embedding.url } });
    await ctx.workdshAudit.flush();
    const after = await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    assert.ok(before.length >= 1 && after.length === before.length - 1, 'exactly the orphan chunk dropped out');
    assert.ok(after.every((hit) => hit.chunkId !== target[1].id));
    await ctx.workdshAudit.flush();
    const orphanEvents = ctx.workdshAudit.snapshot().filter((event) => event.code === 'knowledge/orphan-vector');
    assert.equal(orphanEvents.length, 1, 'one audit row per skipped orphan vector');
    assert.equal(orphanEvents[0].action, 'knowledge.search');
    assert.equal(orphanEvents[0].principalId, 'owner-a');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    embedding.server.close();
    await cleanup(root);
  }
});

test('search/ask leave one audit row per operation on the official journal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-audit2-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '审计检索库', ruleInput());
    const doc = await upload(ctx, owner, base.id, '苹果.md', '苹果是很甜的水果。', 'op-au1');
    assert.equal((await waitDocument(ctx, owner, base.id, doc.id)).status, 'ready');
    await ctx.workdshKnowledge.search(owner, { kbId: base.id, text: '苹果' });
    await ctx.workdshKnowledge.ask(owner, { kbId: base.id, text: '苹果' });
    await ctx.workdshAudit.flush();
    const snapshot = ctx.workdshAudit.snapshot();
    const searchRows = snapshot.filter((event) => event.action === 'knowledge.search');
    assert.equal(searchRows.length, 1);
    assert.equal(searchRows[0].outcome, 'succeeded');
    assert.equal(searchRows[0].code, 'knowledge/ok');
    assert.equal(snapshot.filter((event) => event.action === 'knowledge.ask').length, 1);
    assert.equal(snapshot.filter((event) => event.action === 'knowledge.createSession').length, 0, 'ask without a session did not create one');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});
