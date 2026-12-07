// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
/**
 * KB-06 model-tool tests (issue-007). The six `kb_*` tools must reach prompt
 * assembly purely by registering with the official `ctx.tools` registry (never
 * an injected systemPrompt section), map tool-layer inputs onto the single
 * `KnowledgeService` (no raw bytes: ref.asset_id → attach, ref.host_path →
 * official `ctx.fs` read), keep the three-layer result split, merge asks from
 * the same Harness session server-side, and unregister every tool when their
 * `ctx.effect`-owned scope dies.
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
import Tools from '@deepseek-ai/dsh-tools';
import { AccessManager } from '../../access/dist/index.js';
import { AuditJournal } from '../../audit/dist/index.js';
import { LibraryManager } from '../../library/dist/index.js';
import {
  KnowledgeManager,
  apply as knowledgeApply,
  registerKbTools,
  TOOL_NAMES,
  presentCitations,
  CITATION_EXCERPT_LIMIT,
  TRUNCATED_EXCERPT_LIMIT,
  KB_STATUS_DOCUMENT_LIMIT,
  truncateDocumentList,
} from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


test('kb_status roster helper caps the list at the documented limit while count stays the full total', () => {
  const doc = (index) => ({ document_id: `doc-${index}` });
  const within = truncateDocumentList(Array.from({ length: KB_STATUS_DOCUMENT_LIMIT }, (_, index) => doc(index)));
  assert.equal(within.truncated, false);
  assert.equal(within.count, KB_STATUS_DOCUMENT_LIMIT);
  assert.equal(within.documents.length, KB_STATUS_DOCUMENT_LIMIT);

  const over = truncateDocumentList(Array.from({ length: KB_STATUS_DOCUMENT_LIMIT + 1 }, (_, index) => doc(index)));
  assert.equal(over.truncated, true);
  assert.equal(over.count, KB_STATUS_DOCUMENT_LIMIT + 1, 'count stays the FULL total');
  assert.equal(over.documents.length, KB_STATUS_DOCUMENT_LIMIT);
  assert.equal(over.documents[0].document_id, 'doc-0', 'the head of the list survives the cut');
});

const membershipDirectory = new Map([
  ['organization-a', 'owner-a', 'owner'],
  ['organization-a', 'member-a', 'member'],
  ['organization-b', 'owner-b', 'owner'],
].map(([organizationId, principalId, role]) => [
  `${organizationId}:${principalId}`,
  { organizationId, principalId, principalKind: 'human', role, state: 'active', revision: `membership-${principalId}-1` },
]));

// The tool layer resolves the actor from the calling Session exactly as the
// access plugin's ToolAccessBridge evidence does; the mapping fixes the
// two-subject isolation fixtures (session-b is a second organization).
const sessionOwners = new Map([
  ['session-a', ['owner-a', 'organization-a']],
  ['session-b', ['owner-b', 'organization-b']],
  ['session-c', ['owner-a', 'organization-a']],
]);

const identity = {
  id: 'test-identity',
  async resolve(input) {
    const owner = sessionOwners.get(input?.sessionId);
    if (!owner) throw new Error(`identity/session-unknown: ${input?.sessionId}`);
    return actor(owner[0], owner[1], input?.sessionId);
  },
  profile() { throw new Error('not used by tool tests'); },
  // KB-07 MCP registration probes this capability at boot (ADR-0034); never
  // invoked by these tool tests.
  async authenticate() { throw new Error('not used by tool tests'); },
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

/** In-memory stand-in for the official fs carrier the kb_upload hostPath mode reads through. */
const fakeFs = {
  files: new Map(),
  async resolve(path) {
    if (!fakeFs.files.has(path)) throw new Error(`ENOENT: ${path}`);
    return { path };
  },
  async stat(target) {
    const bytes = fakeFs.files.get(target.path);
    if (bytes === undefined) throw new Error(`ENOENT: ${target.path}`);
    return { size: bytes.byteLength };
  },
  async readBytes(target, _signal, ceiling) {
    const bytes = fakeFs.files.get(target.path);
    if (bytes === undefined) throw new Error(`ENOENT: ${target.path}`);
    if (bytes.byteLength > ceiling) {
      const error = new Error('file too large');
      error.code = 'FS_TOO_LARGE';
      throw error;
    }
    return bytes;
  },
};

/**
 * Full composition boot (real apply()) with the OFFICIAL Tools registry plus
 * the capturing systemPrompt stub: if the plugin ever injected a section for
 * its tools, `sections.size` stops being 0.
 */
async function bootWithTools(root) {
  const ctx = new Context();
  try {
    ctx.provide('workdshIdentity', identity);
    const sections = new Map();
    ctx.provide('systemPrompt', {
      tools() {},
      section(value) { sections.set(value.name, value); return () => sections.delete(value.name); },
      getSectionOrder() { return 0; },
    });
    ctx.provide('fs', fakeFs);
    await ctx.plugin(Tools);
    ctx.provide('connection', { fetch: { register: () => () => {} } });
    ctx.provide('credentials', { resolve: async () => undefined });
    // KB-07 MCP scope carrier: the external `/knowledge/mcp` endpoint registers
    // on the official webServer seam; tool-level tests never invoke it.
    ctx.provide('webServer', { register: () => () => {} });
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(AuditJournal);
    await ctx.plugin(AccessManager);
    await ctx.plugin(LibraryManager, { root: join(root, 'library') });
    await knowledgeApply(ctx, configStub());
    return { ctx, sections };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

/**
 * Mount ONLY the tools scope on a direct manager boot (same shape as the
 * `workdsh-knowledge-tools` integration scope in src/index.ts) so the scope
 * fiber can be disposed while the rest of the context stays alive — the
 * precise proof that each registration is owned by `ctx.effect`.
 */
async function bootToolsScope(root) {
  const ctx = new Context();
  try {
    ctx.provide('workdshIdentity', identity);
    ctx.provide('systemPrompt', {
      tools() {},
      section() { return () => {}; },
      getSectionOrder() { return 0; },
    });
    ctx.provide('fs', fakeFs);
    await ctx.plugin(Tools);
    ctx.provide('connection', { fetch: { register: () => () => {} } });
    ctx.provide('credentials', { resolve: async () => undefined });
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(AuditJournal);
    await ctx.plugin(AccessManager);
    await ctx.plugin(LibraryManager, { root: join(root, 'library') });
    await ctx.plugin(KnowledgeManager, { storageRoot: join(root, 'knowledge') });
    const toolFiber = await ctx.plugin({
      name: 'workdsh-knowledge-tools',
      inject: ['tools', 'workdshKnowledge', 'workdshIdentity'],
      apply(tools) { registerKbTools(tools); },
    });
    return { ctx, toolFiber };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

const exec = (sessionId = 'session-a') => ({
  agent: { id: sessionId },
  signal: new AbortController().signal,
  callId: 'kb-test-call',
});

/** The ingest run is fire-and-forget: poll through the kb_status tool until terminal. */
async function waitDocument(ctx, kbId, documentId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const reply = await ctx.tools.get('kb_status').execute({ kb_id: kbId, document_id: documentId }, exec('session-a'));
    const doc = reply.documents[0];
    if (doc.status === 'ready' || doc.status === 'failed') return doc;
    if (Date.now() > deadline) throw new Error(`document ${documentId} stuck at ${doc.status}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const enc = (text) => new TextEncoder().encode(text);

// ── registration + prompt assembly + tool-layer execution (real apply) ───────

test('kb tools register six names via the composition, auto-join prompt assembly, execute against the service, refuse a double registration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-tools-'));
  let h;
  try {
    h = await bootWithTools(root);
    const { ctx } = h;

    // AC1: exactly the six model-facing tools exist, and they reached prompt
    // assembly by registering with `ctx.tools` — never via an explicit section.
    for (const toolName of TOOL_NAMES) assert.ok(ctx.tools.get(toolName), `${toolName} must be registered`);
    assert.equal(h.sections.size, 0, 'the plugin must not inject a systemPrompt section for its tools');

    // kb_create: documented defaults fill the omitted rule fields; the receipt
    // is the canonical base value, not a fabricated success.
    const created = await ctx.tools.get('kb_create').execute({ title: '工具测试库' }, exec('session-a'));
    assert.equal(created.title, '工具测试库');
    assert.equal(created.status, 'active');
    assert.ok(created.kb_id);
    assert.ok(created.ingest_rule_id);
    const kbId = created.kb_id;

    // kb_upload input mapping errors (schema has NO parent_id; ref is either/or).
    await assert.rejects(
      ctx.tools.get('kb_upload').execute({ kb_id: kbId, name: 'x.md', ref: {}, operation_id: 'op-e1' }, exec('session-a')),
      /kb\/ref-required/,
      'neither ref leg must fail loud',
    );
    await assert.rejects(
      ctx.tools.get('kb_upload').execute(
        { kb_id: kbId, name: 'x.md', ref: { asset_id: 'asset-1', host_path: '/workspace/notes.md' }, operation_id: 'op-e2' },
        exec('session-a'),
      ),
      /kb\/ref-required/,
      'both ref legs must fail loud',
    );
    await assert.rejects(
      ctx.tools.get('kb_upload').execute(
        { kb_id: kbId, name: 'x.md', ref: { host_path: '/workspace/notes.md' }, metadata: { page: 1 }, operation_id: 'op-e3' },
        exec('session-a'),
      ),
      /kb\/metadata-invalid/,
      'non-string metadata values must fail loud',
    );
    await assert.rejects(
      ctx.tools.get('kb_upload').execute({ kb_id: kbId, name: 'x.md', ref: { host_path: '/missing.md' }, operation_id: 'op-e4' }, exec('session-a')),
      /kb\/source-invalid/,
      'an unresolvable host_path must fail loud',
    );

    // hostPath mode: bytes cross once through the official fs; the receipt is pending.
    fakeFs.files.set('/workspace/notes.md', enc('# 笔记\n\n苹果 香蕉是水果。\n\n樱桃与橙子也很甜。'));
    const uploaded = await ctx.tools.get('kb_upload').execute(
      { kb_id: kbId, name: 'notes.md', ref: { host_path: '/workspace/notes.md' }, operation_id: 'op-tool-1' },
      exec('session-a'),
    );
    assert.equal(uploaded.kb_id, kbId);
    assert.equal(uploaded.name, 'notes.md');
    assert.equal(uploaded.status, 'pending');

    // Idempotent replay through the tool layer returns the original document.
    const replay = await ctx.tools.get('kb_upload').execute(
      { kb_id: kbId, name: 'notes.md', ref: { host_path: '/workspace/notes.md' }, operation_id: 'op-tool-1' },
      exec('session-a'),
    );
    assert.equal(replay.document_id, uploaded.document_id);

    const ready = await waitDocument(ctx, kbId, uploaded.document_id);
    assert.equal(ready.status, 'ready');
    assert.ok(ready.chunk_count >= 1);

    // kb_status: single lookup and status-filtered listing agree with the service.
    const readyList = await ctx.tools.get('kb_status').execute({ kb_id: kbId, status: 'ready' }, exec('session-a'));
    assert.equal(readyList.kb_id, kbId);
    assert.equal(readyList.count, 1);
    assert.equal(readyList.documents[0].document_id, uploaded.document_id);
    await assert.rejects(
      ctx.tools.get('kb_status').execute({ kb_id: 'kb-missing', document_id: 'doc-1' }, exec('session-a')),
      withCode('KB_NOT_FOUND'),
    );

    // kb_search: canonical citations with the reference paths intact.
    const search = await ctx.tools.get('kb_search').execute({ kb_id: kbId, text: '苹果' }, exec('session-a'));
    assert.equal(search.kb_id, kbId);
    assert.equal(search.query, '苹果');
    assert.equal(search.truncated, false);
    assert.equal(search.count, search.citations.length);
    assert.ok(search.count >= 1);
    assert.equal(typeof search.citations[0].document_id, 'string');
    assert.equal(typeof search.citations[0].chunk_id, 'string');
    assert.equal(typeof search.citations[0].score, 'number');
    // A subject from another organization cannot even see the base.
    await assert.rejects(ctx.tools.get('kb_search').execute({ kb_id: kbId, text: '苹果' }, exec('session-b')), withCode('KB_UNAUTHORIZED'));

    // kb_ask: NO session_id parameter — same Harness session merges into one KB
    // session (`auto:${kbId}:${sessionId}`), a different session gets its own.
    // v14 编号语义：轮次内全局编号——编号唯一，与此前 kb_search 命中的同一
    // chunk 复用同号（本例苹果问答与苹果检索重叠命中，编号不必然连续）。
    const ask1 = await ctx.tools.get('kb_ask').execute({ kb_id: kbId, text: '苹果是什么？' }, exec('session-a'));
    assert.ok(ask1.session_id.startsWith('auto:'), 'the auto session is deterministic');
    assert.equal(ask1.question, '苹果是什么？');
    const askIndices = ask1.citations.map((citation) => citation.index);
    assert.ok(askIndices.every((index) => Number.isInteger(index) && index >= 1), 'indices are positive integers');
    assert.equal(new Set(askIndices).size, askIndices.length, 'indices are unique within the turn');
    assert.equal(ask1.count, ask1.citations.length);
    assert.equal(ask1.truncated, false);

    // 正文用 [n] 引用；模型可见回执不再重复「信息来源」清单——来源框由客户端在
    // 回答结束后统一渲染（alpha.11 起挂在官方 `conversation.chat.turnTail`）。
    const askTool = ctx.tools.get('kb_ask');
    const askRendered = askTool.output.render({ kb_id: kbId, text: '苹果是什么？' }, ask1)
      .map((block) => String(block.text ?? '')).join('');
    assert.ok(!askRendered.includes('信息来源'), 'the rendered receipt no longer duplicates the source list');
    for (const citation of ask1.citations) {
      assert.ok(
        askRendered.includes(`[${citation.index}] ${citation.document_name}`),
        `context line [${citation.index}] names the cited document`,
      );
    }
    const askMeta = askTool.output.presentationMeta({ kb_id: kbId, text: '苹果是什么？' }, ask1);
    assert.equal(askMeta.numbering, 'turn', 'the meta marks the turn-global numbering semantics');
    assert.equal(askMeta.sources.length, ask1.count, 'the presentation meta carries one source per citation');
    assert.deepEqual(
      askMeta.sources.map((source) => source.index),
      askIndices,
      'source indices share the citation index one-to-one',
    );
    // 来源显示框（alpha.10）：片段随 meta 持久化，客户端才能默认显示三行并可展开。
    assert.deepEqual(
      askMeta.sources.map((source) => source.excerpt),
      ask1.citations.map((citation) => citation.excerpt),
      'each source carries the same excerpt the citation holds',
    );
    assert.ok(
      askMeta.sources.every((source) => typeof source.excerpt === 'string' && source.excerpt.length > 0),
      'the source box receives a non-empty excerpt to preview',
    );
    const askView = askTool.presentResult({ kb_id: kbId, text: '苹果是什么？' }, { content: [], isError: false, meta: askMeta });
    const askViewText = askView.content.map((block) => String(block.text ?? '')).join('');
    assert.ok(askViewText.includes('来源见回答末尾'), 'the completed card points at the answer-tail source box');
    assert.ok(!askViewText.includes(ask1.citations[0].document_name), 'the card no longer repeats the source list');

    const ask2 = await ctx.tools.get('kb_ask').execute({ kb_id: kbId, text: '再说说香蕉。' }, exec('session-a'));
    assert.equal(ask2.session_id, ask1.session_id, 'asks from the same Harness session merge server-side');
    const askC = await ctx.tools.get('kb_ask').execute({ kb_id: kbId, text: '独立会话提问' }, exec('session-c'));
    assert.notEqual(askC.session_id, ask1.session_id, 'a different Harness session gets its own KB session');
    await assert.rejects(ctx.tools.get('kb_ask').execute({ kb_id: kbId, text: '苹果' }, exec('session-b')), withCode('KB_UNAUTHORIZED'));

    // Session isolation (AC7): listSessions filters by principal, and an
    // explicit session pointer that is not the caller's fails loud.
    const sessionsA = await ctx.workdshKnowledge.listSessions(actor('owner-a'), kbId);
    assert.equal(sessionsA.length, 2, 'owner-a sees exactly the two auto sessions');
    assert.ok(sessionsA.every((session) => session.principalId === 'owner-a'));
    assert.ok(sessionsA.every((session) => typeof session.id === 'string' && !('messages' in session)), 'sessions carry no message bodies');
    // 共享实例（B2-001）：成员能猎取这个库，但列出来的**会话**仍然只有自己的（会话归属不共享）。
    assert.deepEqual(await ctx.workdshKnowledge.listSessions(actor('member-a'), kbId), []);
    // 跨组织仍是响铃式拒绝。
    await assert.rejects(ctx.workdshKnowledge.listSessions(actor('owner-b', 'organization-b'), kbId), withCode('KB_UNAUTHORIZED'));
    await assert.rejects(
      ctx.workdshKnowledge.ask(actor('owner-a'), { kbId, text: '追问' }, 'kb-session-nonexistent'),
      withCode('KB_SESSION_NOT_FOUND'),
    );

    // kb_retry on a ready document is an explicit rebuild: back to pending, async rerun.
    const retried = await ctx.tools.get('kb_retry').execute({ kb_id: kbId, document_id: uploaded.document_id }, exec('session-a'));
    assert.equal(retried.status, 'pending');
    await assert.rejects(
      ctx.tools.get('kb_retry').execute({ kb_id: kbId, document_id: 'doc-missing' }, exec('session-a')),
      withCode('KB_NOT_FOUND'),
    );

    // A second registration of the same tool names is refused (no silent shadowing).
    assert.throws(() => registerKbTools(ctx), /already registered/);
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── scope disposal (AC9: every registration owned by ctx.effect) ─────────────

test('disposing the tools scope unregisters every kb tool while the rest of the context stays alive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-tools-scope-'));
  let h;
  try {
    h = await bootToolsScope(root);
    for (const toolName of TOOL_NAMES) assert.ok(h.ctx.tools.get(toolName), `${toolName} must be registered`);
    await h.toolFiber.dispose();
    for (const toolName of TOOL_NAMES) assert.equal(h.ctx.tools.get(toolName), undefined, `${toolName} must unregister`);
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── citation truncation (AC4: summary + chunk reference paths, never silent) ─

test('presentCitations bounds excerpts to the code-point limit and truncates to previews past the budget, keeping every reference path', () => {
  const citation = (index, excerpt) => ({
    documentId: `doc-${index}`, name: `文档${index}`, chunkId: `chunk-${index}`, location: `p${index}`, excerpt, score: 0.5,
  });

  // Within budget: long excerpts bound per-citation, short ones stay verbatim.
  const within = presentCitations([citation(1, '短引用'), citation(2, 'x'.repeat(CITATION_EXCERPT_LIMIT + 50))]);
  assert.equal(within.truncated, false);
  assert.equal(within.citations[0].excerpt, '短引用');
  assert.equal(within.citations[1].excerpt.length, CITATION_EXCERPT_LIMIT + 1, 'bounded on a code-point boundary plus the ellipsis');
  assert.equal(within.citations[1].chunk_id, 'chunk-2');
  assert.equal(within.citations[1].document_name, '文档2');
  assert.equal(within.citations[1].location, 'p2');
  assert.equal(within.citations[1].score, 0.5);

  // 25 × 1201 chars > the 24k budget: EVERY excerpt cuts to the short preview
  // and truncated flips — the model gets a summary plus paths, not silence.
  const over = presentCitations(Array.from({ length: 25 }, (_, index) => citation(index, '长'.repeat(2_500))));
  assert.equal(over.truncated, true);
  assert.equal(over.citations.length, 25);
  for (const [index, presented] of over.citations.entries()) {
    assert.ok(presented.excerpt.length <= TRUNCATED_EXCERPT_LIMIT + 1, 'truncated excerpts use the short preview');
    assert.equal(presented.document_id, `doc-${index}`);
    assert.equal(presented.chunk_id, `chunk-${index}`);
    assert.equal(presented.location, `p${index}`);
    assert.equal(presented.score, 0.5);
  }
});
