// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
/**
 * KB-06 client-surface tests (issue-007): the URL lifecycle, the paired
 * `main`/`sidebar.panellist`/`settings.section` slot registrations, the
 * settings form validation helpers, the settings-page credential bridge
 * (presence facts only — no plaintext ever travels back), the page-Remote
 * endpoint mapping over the single service, and the live-settings watch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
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
import { knowledgeManagementPath, registerKnowledgeConnection, KB_REMOTE_ENDPOINTS } from '../dist/index.js';
import { kbBaseFromUrl, withKbBase } from '../dist/client/url.js';
import {
  registerKnowledgeSlots,
  KB_SLOTS,
  KB_SLOT_ID,
  KB_NAV_ORDER,
  KB_SETTINGS_ORDER,
  KB_SETTINGS_LABEL,
  KB_SOURCES_TAIL_ID,
} from '../dist/client/slot.js';
import {
  collectTurnSources,
  readSourceMeta,
  sourceCardCss,
  SOURCE_ITEM_HEIGHT,
  SOURCE_LIST_MAX_HEIGHT,
  SOURCE_PREVIEW_LINES,
  SOURCE_VISIBLE_ITEMS,
} from '../dist/client/KnowledgeTurnSources.js';
import {
  KB_EMBEDDING_CREDENTIAL_REF_FALLBACK,
  KB_EMBEDDING_PROTOCOL_OPTIONS,
  KB_RERANK_CREDENTIAL_REF_FALLBACK,
  isEmbeddingModelRequired,
  readCountInput,
  validateKbSettingsInput,
} from '../dist/client/components/form-state.js';
import {
  Config,
  installRetrievalSettings,
  KB_EMBEDDING_CREDENTIAL_REF_DEFAULT,
  KB_RERANK_CREDENTIAL_REF_DEFAULT,
} from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


const membershipDirectory = new Map([
  ['organization-a', 'owner-a', 'owner', 'active'],
  ['organization-a', 'member-a', 'member', 'active'],
  // IA-09：非 active 主体用于验证授予被官方契约拒绝（access/inactive-subject）。
  ['organization-a', 'gone-a', 'member', 'suspended'],
  ['organization-b', 'owner-b', 'owner', 'active'],
].map(([organizationId, principalId, role, state]) => [
  `${organizationId}:${principalId}`,
  { organizationId, principalId, principalKind: 'human', role, state, revision: `membership-${principalId}-1` },
]));

// The page-Remote actor is the signed-in human operator profile; the IA-09
// grants test switches the signed-in operator between owner-a and member-a.
const remoteIdentityState = { profile: { principalId: 'owner-a', organization: { id: 'organization-a' }, resolvedBy: 'test-identity' } };
const remoteIdentity = {
  id: 'test-identity',
  async resolve() { throw new Error('not used by page-remote tests'); },
  profile() { return remoteIdentityState.profile; },
  // KB-07 MCP registration probes this capability at boot (ADR-0034); never
  // invoked by these page-remote tests.
  async authenticate() { throw new Error('not used by page-remote tests'); },
  membership(organizationId, principalId) { return membershipDirectory.get(`${organizationId}:${principalId}`); },
  // AccountDirectory 形状（IA-09 成员目录）：门禁镜像 provider 语义——2026-10-24
  // 起本组织 active 成员（任意角色）可读目录（授权面板选人）；跨组织/非 active 拒绝。
  async listMembers(caller) {
    const callerMembership = membershipDirectory.get(`${caller.organizationId}:${caller.principalId}`);
    if (!callerMembership || callerMembership.state !== 'active' || callerMembership.organizationId !== caller.organizationId) {
      throw new Error('member directory requires an active member of the organization');
    }
    return [...membershipDirectory.values()].filter((member) => member.organizationId === caller.organizationId);
  },
};

const actor = (principalId, organizationId = 'organization-a') => ({
  principalId, organizationId, requestId: `request-${principalId}-${organizationId}`, resolvedBy: 'test-identity',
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

const enc = (text) => new TextEncoder().encode(text);

const ruleInput = (overrides = {}) => ({
  formats: ['.md', '.txt'],
  maxBytes: 1024 * 1024,
  dedup: 'sha256',
  metadataRequired: [],
  chunk: { size: 512, overlap: 0, separators: ['\n\n', '。'], strategy: 'recursive', maxChunks: 5000 },
  indexing: { keyword: true, vector: false, wiki: false, graph: false },
  retry: { maxAttempts: 3 },
  ...overrides,
});

// ── 1. URL lifecycle ──────────────────────────────────────────────────────────

test('KB URL helpers round-trip a base focus and reject malformed hrefs', () => {
  assert.equal(kbBaseFromUrl('https://host/app?kb=kb-1'), 'kb-1');
  assert.equal(kbBaseFromUrl('https://host/app?panel=workdsh-knowledge'), undefined, 'a missing param yields no focus');
  assert.equal(kbBaseFromUrl('https://host/app?kb='), undefined, 'an empty param yields no focus');
  assert.equal(kbBaseFromUrl('not a url'), undefined, 'a malformed href never throws');

  const href = withKbBase('https://host/app?panel=workdsh-knowledge', 'kb 一/二');
  const url = new URL(href);
  assert.equal(url.searchParams.get('kb'), 'kb 一/二');
  assert.equal(url.searchParams.get('panel'), 'workdsh-knowledge', 'unrelated params survive the focus write');
  assert.equal(kbBaseFromUrl(href), 'kb 一/二', 'the written focus round-trips through the reader');
  assert.equal(kbBaseFromUrl(withKbBase(href, 'kb-2')), 'kb-2', 're-focusing replaces the previous value');
});

// ── 2. Slot pairing (AC6: same id across main/navigation/settings, ctx.effect owned) ──

test('KB slot registration pairs the main panel with its sidebar and settings entries and is fully owned by ctx.effect', () => {
  const mainFace = { management: 'm', focusBase: () => {} };
  const settingsFace = { form: 'f', management: 'm' };
  const registrations = [];
  const disposers = [];
  const ctx = {
    effect: (cb) => { disposers.push(cb()); },
    slots: {
      inject: (key, cb) => { cb(); return () => { disposers.push(undefined); }; },
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
  };

  registerKnowledgeSlots(ctx, {
    panel: 'Panel',
    navigation: 'Nav',
    settings: 'Section',
    turnSources: 'TurnSources',
    mainInject: () => mainFace,
    settingsInject: () => settingsFace,
  });

  assert.equal(registrations.length, 4, 'three page slots plus the answer-tail source box');
  assert.equal(disposers.length, 4, 'every slot must be owned by ctx.effect');

  const byName = new Map(registrations.map((entry) => [entry.options.name, entry]));
  const main = byName.get('main');
  const nav = byName.get('sidebar.panellist');
  const settings = byName.get('settings.section');
  assert.ok(main && nav && settings);

  // 来源显示框：官方 list `conversation.chat.turnTail`（回答末尾、操作行之前），
  // 只注册一条 entry，组件自身在没有来源时返回 null。
  const tails = registrations.filter((entry) => entry.options.name === 'conversation.chat.turnTail');
  assert.equal(tails.length, 1, 'exactly one answer-tail entry');
  assert.equal(tails[0].options.id, KB_SOURCES_TAIL_ID);
  assert.equal(tails[0].component, 'TurnSources');
  assert.equal(KB_SOURCES_TAIL_ID, 'workdsh-knowledge-sources');

  // A `main` panel whose key differs from the sidebar id would open nothing.
  assert.equal(main.options.key, KB_SLOT_ID);
  assert.equal(nav.options.id, KB_SLOT_ID, 'the sidebar entry must open the main panel key');
  assert.equal(settings.options.id, KB_SLOT_ID);
  assert.equal(nav.options.label, KB_SETTINGS_LABEL);
  assert.equal(settings.options.label, KB_SETTINGS_LABEL);
  assert.equal(nav.options.order, KB_NAV_ORDER, 36);
  assert.equal(settings.options.order, KB_SETTINGS_ORDER, 27);
  assert.deepEqual(main.options.inject(), mainFace);
  assert.deepEqual(settings.options.inject(), settingsFace);
  assert.equal(KB_SLOTS.main.key, KB_SLOT_ID);

  // Without a settings inject face the section still registers (face optional).
  const bareRegistrations = [];
  registerKnowledgeSlots(
    { effect: (cb) => cb(), slots: { inject: (_key, cb) => { cb(); return () => {}; }, register: (options) => { bareRegistrations.push(options); return () => {}; } } },
    { panel: 'P', navigation: 'N', settings: 'S', mainInject: () => ({}) },
  );
  const bareSettings = bareRegistrations.find((options) => options.name === 'settings.section');
  assert.equal(bareSettings.inject, undefined, 'an absent settingsInject leaves the face undefined');
});

// ── 2b. Source card projection (the tool result box reads only persisted meta) ──

test('source card: persisted meta is read defensively and the preview is three lines', () => {
  assert.equal(SOURCE_PREVIEW_LINES, 3, 'the collapsed preview shows exactly three excerpt lines');
  assert.equal(readSourceMeta(undefined), null);
  assert.equal(readSourceMeta({ count: 1 }), null, 'meta without a sources array falls back to the text summary');
  assert.equal(readSourceMeta('nope'), null);

  const meta = readSourceMeta({
    count: 2,
    truncated: true,
    query: '苹果',
    sources: [
      { index: 1, document_name: '产品手册.pdf', location: '第 3 页', chunk_id: 'c1', excerpt: '第一段\n第二段' },
      { index: 2, document_name: '旧结果.md' },
      'garbage',
    ],
  });
  assert.ok(meta);
  assert.equal(meta.count, 2);
  assert.equal(meta.truncated, true);
  assert.equal(meta.sources.length, 2, 'malformed rows are dropped instead of breaking the box');
  assert.equal(meta.sources[0].excerpt, '第一段\n第二段');
  assert.equal(meta.sources[1].excerpt, undefined, 'alpha.9 results without an excerpt still render their title');
  assert.equal(meta.sources[1].chunk_id, '', 'a missing chunk id degrades to an empty key, never throws');
});

test('source list: four collapsed rows stay visible and the rest scroll inside the box', () => {
  assert.equal(SOURCE_VISIBLE_ITEMS, 4, 'the box shows exactly four rows before scrolling');
  assert.equal(SOURCE_ITEM_HEIGHT, 8 + 18 + 2 + SOURCE_PREVIEW_LINES * 18 + 8, 'one collapsed row is padding + title + gap + three excerpt lines');
  assert.equal(SOURCE_LIST_MAX_HEIGHT, SOURCE_VISIBLE_ITEMS * SOURCE_ITEM_HEIGHT + (SOURCE_VISIBLE_ITEMS - 1),
    'the cap covers four rows plus the separators between them');

  // 上限必须由纯 CSS 施加，组件本身不测量 DOM：展开某条后列表自己滚动。
  assert.match(sourceCardCss, new RegExp(`\\.wd-kb-src-list\\{[^}]*max-height:${SOURCE_LIST_MAX_HEIGHT}px`));
  assert.match(sourceCardCss, /\.wd-kb-src-list\{[^}]*overflow-y:auto/);
  assert.match(sourceCardCss, /\.wd-kb-src-list\{[^}]*overscroll-behavior:contain/,
    'scrolling past the last source must not continue the conversation scroll');
});

test('turn sources merge every kb tool result of the round, dedupe by chunk and renumber 1..n', () => {
  const meta = (sources) => ({ count: sources.length, truncated: false, sources });
  const results = [
    // 非知识库工具的 meta 混在同一条时间线上时必须被忽略。
    { name: 'shell', meta: meta([{ index: 1, document_name: '不该出现.md', chunk_id: 'x' }]) },
    { name: null, meta: meta([{ index: 1, document_name: '不该出现.md', chunk_id: 'y' }]) },
    { name: 'kb_search', meta: meta([{ index: 1, document_name: '手册.pdf', chunk_id: 'c1', excerpt: 'a' }]) },
    // 同一轮第二次检索：编号各自从 1 起，且有重复 chunk。
    {
      name: 'kb_ask',
      meta: meta([
        { index: 1, document_name: '手册.pdf', chunk_id: 'c1', excerpt: 'a' },
        { index: 2, document_name: '手册.pdf', chunk_id: 'c2', location: '第 9 页', excerpt: 'b' },
      ]),
    },
    // 缺少来源形状的结果直接跳过。
    { name: 'kb_ask', meta: { count: 0 } },
    { name: 'kb_ask', meta: undefined },
  ];

  const sources = collectTurnSources(results);
  assert.deepEqual(sources.map((source) => source.index), [1, 2], 'indices are renumbered without gaps');
  assert.deepEqual(sources.map((source) => source.chunk_id), ['c1', 'c2'], 'the duplicate chunk keeps only its first position');
  assert.equal(sources[1].location, '第 9 页');
  assert.equal(sources[1].excerpt, 'b', 'the excerpt travels with the source for the three-line preview');
  assert.deepEqual(collectTurnSources([]), [], 'a round without kb tools has no sources at all');
});

// ── 3. Settings form validation helpers ──────────────────────────────────────

test('form-state: blank endpoints are a legal unconfigured state; prefixes, model binding and integer timeouts are validated client-side', () => {
  const base = {
    embeddingProtocol: 'custom', embeddingEndpoint: '', embeddingModel: '', embeddingTimeoutMs: 30_000, embeddingAllowSelfSignedTls: false,
    rerankEndpoint: '', rerankTimeoutMs: 30_000, rerankAllowSelfSignedTls: false,
  };
  assert.equal(validateKbSettingsInput(base), null, 'an entirely blank form is unconfigured, not broken');
  assert.match(
    validateKbSettingsInput({ ...base, embeddingEndpoint: 'ftp://engine' }),
    /http/,
    'the embedding endpoint prefix is checked before a write crosses the wire',
  );
  assert.match(validateKbSettingsInput({ ...base, rerankEndpoint: '127.0.0.1:9' }), /http/);
  assert.match(
    validateKbSettingsInput({ ...base, embeddingProtocol: 'openai-compatible', embeddingEndpoint: 'http://a', embeddingModel: ' ' }),
    /模型/,
    'model-addressed protocols require a model name',
  );
  assert.equal(validateKbSettingsInput({ ...base, embeddingProtocol: 'openai-compatible', embeddingEndpoint: 'http://a', embeddingModel: 'bge-m3' }), null);
  assert.match(validateKbSettingsInput({ ...base, embeddingTimeoutMs: '' }), /正整数/, 'a cleared number field is a draft error, not a zero');
  assert.match(validateKbSettingsInput({ ...base, embeddingTimeoutMs: 0 }), /正整数/);
  assert.match(validateKbSettingsInput({ ...base, rerankTimeoutMs: 1.5 }), /正整数/);
});

test('form-state: protocol options, the model-required set, count input normalization and the fixed credential refs', () => {
  assert.deepEqual(
    KB_EMBEDDING_PROTOCOL_OPTIONS.map((option) => option.value),
    ['custom', 'openai-compatible'],
  );
  assert.equal(isEmbeddingModelRequired('custom'), false);
  assert.equal(isEmbeddingModelRequired('openai-compatible'), true);
  assert.equal(readCountInput(''), '');
  assert.equal(readCountInput('  '), '');
  assert.equal(readCountInput('abc'), '');
  assert.equal(readCountInput('42'), 42);
  // The page has no ref input: both sides must fix the same refs by convention.
  assert.equal(KB_EMBEDDING_CREDENTIAL_REF_FALLBACK, KB_EMBEDDING_CREDENTIAL_REF_DEFAULT);
  assert.equal(KB_RERANK_CREDENTIAL_REF_FALLBACK, KB_RERANK_CREDENTIAL_REF_DEFAULT);
});

// ── 4. Settings-page credential bridge (AC8: presence echo, never plaintext) ──

/**
 * Boot `registerKnowledgeConnection` on a structural Host stub: an exact-path
 * connection registry, an operator identity profile and an in-memory
 * credentials domain. Returns a `call(endpoint, payload)` helper plus the
 * collected effect disposers for the route-ownership assertion.
 */
function bootCredentialRoute({ stored = new Map(), setBehavior } = {}) {
  const credentials = {
    async describe(ref) {
      const has = stored.has(String(ref)) && stored.get(String(ref)) !== '';
      return { configured: has, ...(has ? { source: 'test' } : {}), writable: true };
    },
    async set(ref, value) {
      if (setBehavior) return setBehavior(ref, value);
      stored.set(String(ref), value);
    },
    async unset(ref) { stored.delete(String(ref)); },
  };
  const routes = new Map();
  const disposers = [];
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path); } } },
    // 治理栈可选化后 actor 经 governance adapter 派生；bridge 测试用 stub 直接
    // 提供 governed 形态的 adapter（pageActor 与 identity.profile 同值）。
    workdshKnowledge: {
      mode: 'governed',
      governance: { pageActor: () => ({ principalId: 'owner-a', organizationId: 'organization-a', requestId: 'test', resolvedBy: 'test', sessionId: 'page:organization-a:owner-a' }) },
      listBases: async () => { throw new Error('credential-bridge boot must not touch the service'); },
    },
    workdshIdentity: { profile: () => ({ principalId: 'owner-a', organization: { id: 'organization-a' }, resolvedBy: 'test' }) },
    credentials,
    effect: (callback) => { disposers.push(callback()); },
  };
  registerKnowledgeConnection(ctx);
  const route = routes.get(knowledgeManagementPath);
  assert.ok(route, 'the management route registered under the paired path');
  const call = async (endpoint, payload = {}) => {
    const response = await route.fetch(new Request(`http://host${knowledgeManagementPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, payload }),
    }));
    return { status: response.status, body: await response.json() };
  };
  return { call, disposers, routes };
}

test('credential bridge: the engine selector fixes the refs, set stores the Key, describe echoes presence only and unset clears', async () => {
  const stored = new Map();
  const { call, disposers, routes } = bootCredentialRoute({ stored });

  const before = await call('credential.describe', { engine: 'embedding' });
  assert.equal(before.status, 200);
  assert.equal(before.body.ok, true);
  assert.equal(before.body.value.configured, false, 'unset ref reads as unconfigured');
  assert.equal(before.body.value.writable, true);

  const setReply = await call('credential.set', { engine: 'embedding', value: 'sk-emb-123' });
  assert.equal(setReply.status, 200);
  assert.equal(stored.get(KB_EMBEDDING_CREDENTIAL_REF_DEFAULT), 'sk-emb-123', 'the embedding engine fixes the embedding ref');
  const view = setReply.body.value;
  assert.equal(view.configured, true);
  assert.deepEqual(Object.keys(view).sort(), ['configured', 'source', 'writable'], 'presence facts only — no value field exists');
  assert.ok(!JSON.stringify(setReply.body).includes('sk-emb-123'), 'the plaintext never travels back');

  const rerank = await call('credential.set', { engine: 'rerank', value: 'sk-rerank-9' });
  assert.equal(rerank.status, 200);
  assert.equal(stored.get(KB_RERANK_CREDENTIAL_REF_DEFAULT), 'sk-rerank-9', 'the rerank engine fixes the rerank ref');
  const described = await call('credential.describe', { engine: 'rerank' });
  assert.equal(described.body.value.configured, true);
  assert.ok(!JSON.stringify(described.body).includes('sk-rerank-9'));

  const cleared = await call('credential.unset', { engine: 'embedding' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.value.configured, false);
  assert.equal(stored.has(KB_EMBEDDING_CREDENTIAL_REF_DEFAULT), false);

  // Boundary rejections stay client-recoverable, never internal.
  assert.equal((await call('credential.set', { engine: 'embedding', value: '   ' })).status, 400, 'a blank Key is refused');
  assert.equal((await call('credential.set', { engine: 'embedding' })).status, 400);
  assert.equal((await call('credential.describe', { engine: 'bogus' })).status, 400, 'an unknown engine is refused');
  assert.equal((await call('credential.describe', {})).status, 400);

  // AC: the route disposer is owned by ctx.effect — revoking takes the namespace dark.
  for (const disposer of disposers) await disposer();
  assert.equal(routes.get(knowledgeManagementPath), undefined, 'the route unregisters with its effect');
});

test('credential bridge: a refused write is a 400 the page can render; a provider-internal failure stays a 500', async () => {
  const refused = bootCredentialRoute({ setBehavior: () => { throw new Error('credential/read-only-source'); } });
  const denied = await refused.call('credential.set', { engine: 'embedding', value: 'sk-x' });
  assert.equal(denied.status, 400);
  assert.equal(denied.body.ok, false);
  assert.equal(denied.body.error.code, 'kb/credential-write-denied');

  const broken = bootCredentialRoute({ setBehavior: () => { throw 'not-an-error'; } });
  const internal = await broken.call('credential.set', { engine: 'embedding', value: 'sk-x' });
  assert.equal(internal.status, 500);
  assert.equal(internal.body.error.code, 'kb/internal');
});

// ── 5. Page-Remote endpoints over the single service (full composition) ──────

async function bootRemote(root, { resolveCredential } = {}) {
  const ctx = new Context();
  try {
    ctx.provide('workdshIdentity', remoteIdentity);
    const routes = new Map();
    ctx.provide('connection', { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path); } } });
    ctx.provide('tools', { register: () => () => {}, get: () => undefined });
    // The probe resolves through the official per-request resolver shape
    // (`{ value, source } | undefined`); the default resolution is empty, which
    // makes a probe unauthenticated — exactly what a real call would do. The
    // in-memory store behind `describe`/`set`/`unset` lets a probe test assert
    // that measuring a draft writes nothing.
    const credentialStore = new Map();
    ctx.provide('credentials', {
      resolve: resolveCredential ?? (async () => undefined),
      async describe(ref) {
        const has = credentialStore.has(String(ref));
        return { configured: has, ...(has ? { source: 'test' } : {}), writable: true };
      },
      async set(ref, value) { credentialStore.set(String(ref), value); },
      async unset(ref) { credentialStore.delete(String(ref)); },
    });
    // KB-07 MCP scope carrier: the external `/knowledge/mcp` endpoint registers
    // on the official webServer seam; page-remote tests never invoke it.
    ctx.provide('webServer', { register: () => () => {} });
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(AuditJournal);
    await ctx.plugin(AccessManager);
    await ctx.plugin(LibraryManager, { root: join(root, 'library') });
    await Knowledge.apply(ctx, { ...configStub(), storageRoot: join(root, 'knowledge') });
    const route = routes.get(knowledgeManagementPath);
    assert.ok(route, 'the composition registers the management route');
    const call = async (endpoint, payload = {}, body) => {
      const response = await route.fetch(new Request(`http://host${knowledgeManagementPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body ?? JSON.stringify({ endpoint, payload }),
      }));
      return { status: response.status, body: await response.json() };
    };
    return { ctx, call };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

test('page remote: every endpoint fronts the single service with the shared envelope, server-held rule fields and loud error mapping', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-remote-'));
  let h;
  try {
    h = await bootRemote(root);
    const { ctx, call } = h;
    assert.equal(KB_REMOTE_ENDPOINTS.length, 30, 'the endpoint surface is fixed (v12 adds mcp.token.status/rotate; 2026-11-18 revision re-adds mcp.token.reveal over the sealed copy and mcp.token.revoke)');

    const empty = await call('bases.list');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { ok: true, value: { principalId: 'owner-a', mode: 'governed', libraryAvailable: true, bases: [] } });

    // 页面建库（v8 补）：与模型 kb_create 同一个服务端 createBase；标题是唯一必填
    // 字段，省略 rule 时由服务端默认规则补齐，库同时出现在 bases.list 与 library.nodes。
    const created = await call('bases.create', { title: '页面建库', description: '页面建库描述' });
    assert.equal(created.status, 200);
    assert.equal(created.body.value.title, '页面建库');
    assert.equal(created.body.value.description, '页面建库描述', 'the page description lands on the base DTO');
    assert.equal(created.body.value.status, 'active');
    const createdRule = await call('rule.get', { kb_id: created.body.value.id });
    assert.equal(createdRule.status, 200);
    assert.ok(createdRule.body.value.formats.includes('.md'), 'an omitted rule falls back to the default formats');
    assert.equal((await call('bases.create', { title: '   ' })).status, 400, 'a blank title is a client error');
    assert.equal((await call('bases.create', { title: 'x'.repeat(257) })).status, 400, 'an over-long title is a client error');
    assert.equal((await call('bases.create', { title: '坏规则', rule: 'not-an-object' })).status, 400, 'a non-object rule is a client error');
    assert.equal((await call('bases.create', { title: '描述太长', description: 'x'.repeat(1025) })).status, 400, 'an over-long description is a client error');

    // 页面「设置」（v11）：改名称/描述 → bases.update；改名同步资料库文件夹。
    const renamed = await call('bases.update', { kb_id: created.body.value.id, title: '页面改名库', description: '改后的描述' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.value.title, '页面改名库');
    assert.equal(renamed.body.value.description, '改后的描述');
    const renamedNodes = await call('library.nodes', {});
    assert.ok(renamedNodes.body.value.some((node) => node.name === '页面改名库'), 'a rename keeps the mapped library folder in sync');
    const descOnly = await call('bases.update', { kb_id: created.body.value.id, description: '' });
    assert.equal(descOnly.body.value.title, '页面改名库', 'a description-only patch keeps the title');
    assert.equal(descOnly.body.value.description, '', 'an empty description clears the field');
    assert.equal((await call('bases.update', { kb_id: created.body.value.id })).status, 400, 'an empty patch is a client error');
    assert.equal((await call('bases.update', {})).status, 400, 'a missing kb_id is a client error');
    assert.equal((await call('bases.update', { kb_id: created.body.value.id, title: 'x'.repeat(257) })).status, 400, 'an over-long title is a client error');
    assert.equal((await call('bases.update', { kb_id: created.body.value.id, description: 'x'.repeat(1025) })).status, 400, 'an over-long description is a client error');

    // 页面「删除」= 归档：仅改状态，文档与资料库文件夹保留，服务端幂等。
    const archived = await call('bases.archive', { kb_id: created.body.value.id });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.value.status, 'archived');
    const archivedAgain = await call('bases.archive', { kb_id: created.body.value.id });
    assert.equal(archivedAgain.status, 200);
    assert.equal(archivedAgain.body.value.status, 'archived', 'archival is idempotent');
    const stillListed = await call('bases.list');
    assert.ok(stillListed.body.value.bases.some((entry) => entry.id === created.body.value.id), 'an archived base stays in the owner list');
    assert.equal((await call('bases.archive', {})).status, 400, 'a missing kb_id is a client error');

    // 恢复（v9）：归档 → active，解除只读；幂等；缺 kb_id 为客户端错误。
    const restored = await call('bases.restore', { kb_id: created.body.value.id });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.value.status, 'active');
    const restoredAgain = await call('bases.restore', { kb_id: created.body.value.id });
    assert.equal(restoredAgain.body.value.status, 'active', 'restore is idempotent');
    assert.equal((await call('bases.restore', {})).status, 400, 'a missing kb_id is a client error');

    const base = await ctx.workdshKnowledge.createBase(actor('owner-a'), '远端测试库', ruleInput());
    const kbId = base.id;

    const listed = await call('bases.list');
    assert.equal(listed.body.value.bases.length, 2, 'the page-created base joins the model-created base');
    assert.equal(listed.body.value.bases[1].id, kbId);

    assert.equal((await call('documents.list', { kb_id: kbId })).body.value.length, 0);
    assert.equal((await call('documents.list', { kb_id: kbId, status: 'ready' })).body.value.length, 0);
    assert.equal((await call('documents.list', { kb_id: kbId, status: 'bogus' })).status, 400, 'an unknown status filter is a client error');

    // rule.get returns the stored rule; rule.update keeps the page-unedited
    // fields (separators) from the current rule instead of clobbering them.
    const rule = await call('rule.get', { kb_id: kbId });
    assert.equal(rule.status, 200);
    assert.deepEqual(rule.body.value.chunk.separators, ['\n\n', '。']);
    const updated = await call('rule.update', { kb_id: kbId, rule: { formats: ['.md'], chunk: { size: 256 } } });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.body.value.formats, ['.md']);
    assert.equal(updated.body.value.chunk.size, 256);
    assert.deepEqual(updated.body.value.chunk.separators, ['\n\n', '。'], 'separators carry over from the current rule');
    assert.equal(updated.body.value.chunk.strategy, 'recursive');

    // dedup is a closed whitelist INCLUDING sha256: set none, then sha256 must
    // actually take (previously it fell back to the current value).
    const dedupNone = await call('rule.update', { kb_id: kbId, rule: { dedup: 'none' } });
    assert.equal(dedupNone.body.value.dedup, 'none');
    const dedupSha = await call('rule.update', { kb_id: kbId, rule: { dedup: 'sha256' } });
    assert.equal(dedupSha.status, 200);
    assert.equal(dedupSha.body.value.dedup, 'sha256', 'sha256 is a page-selectable dedup mode');

    // An omitted vector switch inherits the current rule instead of forcing false.
    const vectorOn = await call('rule.update', { kb_id: kbId, rule: { vector: true } });
    assert.equal(vectorOn.status, 200);
    assert.equal(vectorOn.body.value.indexing.vector, true);
    const vectorKept = await call('rule.update', { kb_id: kbId, rule: { formats: ['.md'] } });
    assert.equal(vectorKept.status, 200);
    assert.equal(vectorKept.body.value.indexing.vector, true, 'an omitted vector switch keeps the current value');
    // Restore the BM25-only mode the rest of this test searches/asks against.
    const vectorOff = await call('rule.update', { kb_id: kbId, rule: { vector: false } });
    assert.equal(vectorOff.status, 200);
    assert.equal(vectorOff.body.value.indexing.vector, false);

    // A search on an empty base is an empty success, not an error.
    const search = await call('search', { kb_id: kbId, text: '苹果' });
    assert.equal(search.status, 200);
    assert.deepEqual(search.body.value.citations, []);

    // The page actor derives a stable server-side sessionId (org+principal
    // scoped): asks without session_id merge into ONE auto conversation (qa
    // state ②), not a fresh temporary session per call.
    const answer = await call('ask', { kb_id: kbId, text: '什么是苹果？' });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.value.answer.question, '什么是苹果？');
    const autoSessionId = `auto:${kbId}:page:organization-a:owner-a`;
    assert.equal(answer.body.value.answer.sessionId, autoSessionId);
    const followup = await call('ask', { kb_id: kbId, text: '再问一次' });
    assert.equal(followup.body.value.answer.sessionId, autoSessionId, 'anonymous page asks merge into the same auto session');
    const session = await ctx.workdshKnowledge.createSession(actor('owner-a'), kbId, '指定会话');
    const pinned = await call('ask', { kb_id: kbId, text: '继续问', session_id: session.id });
    assert.equal(pinned.body.value.answer.sessionId, session.id, 'an explicit page session pins the answer');

    // sessions.list is actor-filtered server-side; records carry no message bodies.
    const sessions = await call('sessions.list', { kb_id: kbId });
    assert.ok(sessions.body.value.length >= 2);
    assert.ok(sessions.body.value.every((entry) => entry.principalId === 'owner-a' && !('messages' in entry)));

    // v8 page surfaces: documents.preview / library.nodes / documents.attach.
    // documents.preview chunks an already-ingested document (zero persistence).
    await ctx.workdshKnowledge.upload(actor('owner-a'), kbId, { name: '手册.md', bytes: enc('# 手册\n\n' + '内容段落。'.repeat(40)), operationId: 'op-remote-preview' });
    const docs = (await call('documents.list', { kb_id: kbId })).body.value;
    // alpha.33 守卫：解析中（非终态）的文档 preview 明确报进度提示而非分块错误——
    // 等待管线到终态后再预览。
    for (let i = 0; i < 50; i += 1) {
      const status = (await call('documents.list', { kb_id: kbId })).body.value[0].status;
      if (status === 'ready' || status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const previewed = await call('documents.preview', { kb_id: kbId, document_id: docs[0].id });
    assert.equal(previewed.status, 200);
    assert.ok(previewed.body.value.chunks.length >= 1);
    assert.equal(previewed.body.value.chunks[0].kbId, kbId);
    assert.equal((await call('documents.preview', { kb_id: kbId, document_id: 'd-missing' })).body.error.code, 'KB_NOT_FOUND');
    assert.equal((await call('documents.preview', { kb_id: kbId })).status, 400, 'a missing document_id is a client error');

    // library.nodes is the attach-picker seam: the KB folder shows up in the listing.
    const nodes = await call('library.nodes');
    assert.equal(nodes.status, 200);
    assert.ok(nodes.body.value.some((node) => node.kind === 'folder' && node.name === '远端测试库'));
    assert.equal((await call('library.nodes', { parent_id: '' })).status, 400, 'an empty parent_id is a client error');

    // documents.attach registers a library asset WITHOUT copying bytes: the
    // ingest record points at the same assetId/revisionId.
    const imported = await ctx.workdshLibrary.importAsset(actor('owner-a'), { name: '桥接.md', bytes: enc('# 桥接\n\n登记内容。'), operationId: 'op-remote-attach-source' });
    const attached = await call('documents.attach', { kb_id: kbId, asset_id: imported.asset.id, revision_id: imported.revision.id, name: '桥接.md' });
    assert.equal(attached.status, 200);
    assert.equal(attached.body.value.name, '桥接.md');
    assert.equal(attached.body.value.assetId, imported.asset.id);
    assert.equal(attached.body.value.revisionId, imported.revision.id);
    assert.equal((await call('documents.attach', { kb_id: kbId, asset_id: imported.asset.id })).status, 400, 'a missing name is a client error');

    // 会话勾选（v9）：composer 勾选随 Harness 会话持久化；读取按库当前标题解析；
    // 归档库从结果中剔除；跨主体不可见；缺字段为客户端错误。
    const pageSession = 'harness-session-1';
    const selected = await call('selection.set', { session_id: pageSession, kb_ids: [kbId] });
    assert.equal(selected.status, 200);
    assert.equal(selected.body.value.length, 1);
    assert.equal(selected.body.value[0].kbId, kbId);
    assert.equal(selected.body.value[0].title, '远端测试库');
    const reread = await call('selection.get', { session_id: pageSession });
    assert.equal(reread.status, 200);
    assert.deepEqual(reread.body.value.map((row) => row.kbId), [kbId]);
    // 整组覆盖：同一会话写入别的库集合即替换，不是追加。
    await call('selection.set', { session_id: pageSession, kb_ids: [] });
    assert.deepEqual((await call('selection.get', { session_id: pageSession })).body.value, []);
    // 归档库不参与问答，读取时被剔除（保留原记录，恢复后可再选）。
    await call('selection.set', { session_id: pageSession, kb_ids: [kbId] });
    await call('bases.archive', { kb_id: kbId });
    assert.deepEqual((await call('selection.get', { session_id: pageSession })).body.value, []);
    await call('bases.restore', { kb_id: kbId });
    assert.equal((await call('selection.get', { session_id: pageSession })).body.value.length, 1, 'restoring brings the ticked base back');
    assert.equal((await call('selection.set', { session_id: pageSession, kb_ids: ['kb-missing'] })).body.error.code, 'KB_NOT_FOUND');
    assert.equal((await call('selection.get', { session_id: 'unknown-session' })).body.value.length, 0);
    assert.equal((await call('selection.get', {})).status, 400, 'a missing session_id is a client error');
    assert.equal((await call('selection.set', { session_id: pageSession, kb_ids: 'nope' })).status, 400, 'a non-array kb_ids is a client error');
    assert.equal((await call('selection.set', { session_id: pageSession, kb_ids: [kbId, ''] })).status, 400, 'a non-string entry is a client error');

    // KbError → 400 with the domain code; unknown endpoints and malformed
    // bodies are client errors; service never leaks as a fake success.
    const missing = await call('search', { kb_id: 'kb-missing', text: '苹果' });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'KB_NOT_FOUND');
    assert.equal((await call('totally.unknown')).status, 400);
    assert.equal((await call('search')).status, 400, 'a missing text payload is refused');
    const malformed = await call('bases.list', {}, 'not-json');
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error.code, 'kb/invalid-request');
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── 5b. documents.upload / documents.remove page surfaces ────────────────────

test('page remote: documents.upload decodes canonical base64 into the bytes-mode pipeline; documents.remove wires the deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-upload-'));
  let h;
  try {
    h = await bootRemote(root);
    const { ctx, call } = h;
    const base = await ctx.workdshKnowledge.createBase(actor('owner-a'), '上传库', ruleInput());
    const kbId = base.id;

    const content = '# 上传手册\n\n' + '上传的段落内容。'.repeat(40);
    const uploaded = await call('documents.upload', {
      kb_id: kbId, name: '上传手册.md', base64: Buffer.from(content, 'utf8').toString('base64'),
    });
    assert.equal(uploaded.status, 200);
    assert.equal(uploaded.body.value.name, '上传手册.md');
    assert.equal(uploaded.body.value.kbId, kbId);
    assert.equal(uploaded.body.value.status, 'pending');
    const docId = uploaded.body.value.id;

    // The page upload rides the SAME ingest pipeline: it settles ready.
    let status = '';
    for (let i = 0; i < 200; i += 1) {
      const doc = await ctx.workdshKnowledge.documentStatus(actor('owner-a'), kbId, docId);
      status = doc.status;
      if (status === 'ready' || status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(status, 'ready');

    // Boundary rejections stay client errors: non-canonical base64 and missing
    // fields never reach the service.
    assert.equal((await call('documents.upload', { kb_id: kbId, name: 'x.md', base64: 'not!!base64' })).status, 400, 'foreign characters are refused');
    assert.equal((await call('documents.upload', { kb_id: kbId, name: 'x.md', base64: 'QUI' })).status, 400, 'unpadded base64 is refused');
    assert.equal((await call('documents.upload', { kb_id: kbId, name: 'x.md', base64: 'QQ==x' })).status, 400, 'trailing garbage is refused');
    assert.equal((await call('documents.upload', { kb_id: kbId, name: 'x.md' })).status, 400, 'a missing base64 is a client error');
    assert.equal((await call('documents.upload', { kb_id: kbId, base64: 'QQ==' })).status, 400, 'a missing name is a client error');
    assert.equal((await call('documents.upload', { name: 'x.md', base64: 'QQ==' })).status, 400, 'a missing kb_id is a client error');

    // documents.remove: the record goes, the library asset stays.
    const removed = await call('documents.remove', { kb_id: kbId, document_id: docId });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body.value, { removed: true });
    const after = await call('document.status', { kb_id: kbId, document_id: docId });
    assert.equal(after.body.error.code, 'KB_NOT_FOUND');
    assert.equal((await call('documents.remove', { kb_id: kbId })).status, 400, 'a missing document_id is a client error');
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── 5b2. 成员授权面板（IA-09）：grants.list/put/revoke 落在官方 workdshAccess 契约上 ──

test('page remote: 授权面板在共享实例下不可管理（B2-001）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-grants-'));
  let h;
  try {
    h = await bootRemote(root);
    const { ctx, call } = h;
    const orgBase = await ctx.workdshKnowledge.createBase(actor('owner-a'), '组织共享库', ruleInput(), undefined, { scope: 'organization' });
    const kbId = orgBase.id;

    // 全员本就平等读写，没有 grant 可发——面板必须如实告诉用户，而不是假装能管理。
    const listed = await call('grants.list', { kb_id: kbId });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.value.manageable, false);
    assert.equal(listed.body.value.base.id, kbId);
    assert.deepEqual(listed.body.value.grants, []);
    assert.ok(typeof listed.body.value.diagnostic === 'string' && listed.body.value.diagnostic.length > 0);

    // 发授与撤销都明确拒绝，不静默成功。
    const put = await call('grants.put', { kb_id: kbId, subject_principal_id: 'member-a', actions: ['read'] });
    assert.equal(put.status, 400);
    const revoke = await call('grants.revoke', { kb_id: kbId, grant_id: 'grant-x' });
    assert.equal(revoke.status, 400);
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── 5c. settings.probe: the save-time reachability gate (KB-06 补) ───────────

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

/**
 * One mock embedding engine serving BOTH protocols, plus the same shape the
 * real adapter posts: `{ input }` in, vectors out. `seen` records every request
 * so a test can assert the probe carried the draft bearer and a non-empty input.
 */
async function startEmbeddingServer(seen = []) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      seen.push({ url: req.url, payload, authorization: req.headers.authorization });
      const inputs = Array.isArray(payload.input) ? payload.input : [];
      res.setHeader('content-type', 'application/json');
      if (req.url === '/embed') res.end(JSON.stringify({ embeddings: inputs.map(() => [0.1, 0.2, 0.3]) }));
      else if (req.url === '/embeddings') res.end(JSON.stringify({ data: inputs.map((_text, index) => ({ index, embedding: [0.1, 0.2, 0.3, 0.4] })) }));
      else { res.statusCode = 404; res.end('{}'); }
    });
  });
  return { server, url: await listen(server) };
}

async function startRerankServer(seen = []) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      seen.push({ url: req.url, payload, authorization: req.headers.authorization });
      const documents = Array.isArray(payload.documents) ? payload.documents : [];
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ scores: documents.map((_doc, index) => 1 - index * 0.1) }));
    });
  });
  return { server, url: await listen(server) };
}

/** A port nothing listens on: the connection-refused fixture both engines must report. */
async function closedPortUrl() {
  const server = createServer(() => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

test('settings.probe: a reachable embedding endpoint verifies under BOTH protocols and never persists the draft bearer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-probe-'));
  const seen = [];
  const engine = await startEmbeddingServer(seen);
  const resolved = [];
  let h;
  try {
    h = await bootRemote(root, {
      resolveCredential: async (ref) => { resolved.push(ref); return { value: 'stored-secret', source: 'test' }; },
    });
    const { call } = h;

    // custom protocol → POST {endpoint}/embed, the draft Key travels once.
    const custom = await call('settings.probe', {
      engine: 'embedding', endpoint: engine.url, protocol: 'custom', bearer: 'sk-draft-42',
    });
    assert.equal(custom.status, 200);
    assert.equal(custom.body.ok, true);
    assert.equal(custom.body.value.engine, 'embedding');
    assert.equal(custom.body.value.endpoint, engine.url, 'the verdict echoes the normalized endpoint');
    assert.match(custom.body.value.message, /embedding 连通成功（协议 custom，向量维度 3）/);
    assert.equal(seen[0].url, '/embed');
    assert.deepEqual(seen[0].payload, { input: ['ping'] }, 'a non-empty input is mandatory (an empty list is a fake-success early return)');
    assert.equal(seen[0].authorization, 'Bearer sk-draft-42', 'the one-time draft Key is used verbatim');
    assert.equal(resolved.length, 0, 'the draft Key short-circuits the credential store — the probe never reads it');

    // openai-compatible → POST {endpoint}/embeddings with the model name.
    const compat = await call('settings.probe', {
      engine: 'embedding', endpoint: engine.url, protocol: 'openai-compatible', model: 'bge-m3',
    });
    assert.equal(compat.status, 200);
    assert.match(compat.body.value.message, /向量维度 4/);
    assert.equal(compat.body.value.engine, 'embedding');
    assert.equal(seen[1].url, '/embeddings');
    assert.equal(seen[1].payload.model, 'bge-m3');
    assert.equal(
      seen[1].authorization,
      'Bearer stored-secret',
      'with no draft Key the engine\'s own ref is resolved through the official domain',
    );
    assert.deepEqual(resolved, [KB_EMBEDDING_CREDENTIAL_REF_DEFAULT], 'the ref is the engine\'s fixed one, never a page-supplied name');

    // The draft Key never reaches the credential store: the probe has no write path.
    assert.equal((await call('credential.describe', { engine: 'embedding' })).body.value.configured, false);
  } finally {
    if (h) await h.ctx.fiber.dispose();
    engine.server.close();
    await cleanup(root);
  }
});

test('settings.probe: a reachable rerank endpoint verifies, and a dead port is a 400 that maps rerank to KB_RETRIEVAL_FAILED', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-probe-rerank-'));
  const seen = [];
  const engine = await startRerankServer(seen);
  const deadUrl = await closedPortUrl();
  let h;
  try {
    h = await bootRemote(root);
    const { call } = h;

    const good = await call('settings.probe', { engine: 'rerank', endpoint: engine.url, bearer: 'sk-rr' });
    assert.equal(good.status, 200);
    assert.match(good.body.value.message, /rerank 连通成功（协议 custom，返回 1 个评分）/);
    assert.equal(seen[0].url, '/rerank');
    assert.deepEqual(seen[0].payload, { query: 'ping', documents: ['ping'], topN: 1 }, 'a non-empty document list is mandatory');
    assert.equal(seen[0].authorization, 'Bearer sk-rr');

    // The contract split: an unreachable RERANK engine is FAILED, not UNAVAILABLE.
    const refused = await call('settings.probe', { engine: 'rerank', endpoint: deadUrl });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.ok, false);
    assert.equal(refused.body.error.code, 'KB_RETRIEVAL_FAILED');

    // The embedding side keeps the plain UNAVAILABLE code for the same failure.
    const embeddingDead = await call('settings.probe', { engine: 'embedding', endpoint: deadUrl, protocol: 'custom' });
    assert.equal(embeddingDead.status, 400);
    assert.equal(embeddingDead.body.error.code, 'KB_RETRIEVAL_UNAVAILABLE');
  } finally {
    if (h) await h.ctx.fiber.dispose();
    engine.server.close();
    await cleanup(root);
  }
});

test('settings.probe: shape and value rejections stay 400 — the page renders them, the save never proceeds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-probe-invalid-'));
  let h;
  try {
    h = await bootRemote(root);
    const { call } = h;
    const base = { engine: 'embedding', endpoint: 'http://127.0.0.1:9', protocol: 'custom' };

    // Boundary shape: the engine selector, the endpoint string and the bearer cap.
    assert.equal((await call('settings.probe', { endpoint: 'http://x' })).status, 400, 'a missing engine is refused');
    assert.equal((await call('settings.probe', { engine: 'bogus', endpoint: 'http://x' })).status, 400, 'an unknown engine is refused');
    assert.equal((await call('settings.probe', { engine: 'embedding' })).status, 400, 'a missing endpoint is refused');
    assert.equal((await call('settings.probe', { engine: 'embedding', endpoint: '   ' })).status, 400, 'a blank endpoint is refused');
    assert.equal((await call('settings.probe', { ...base, bearer: 'x'.repeat(8193) })).status, 400, 'an over-long bearer is refused');
    assert.equal((await call('settings.probe', { ...base, bearer: 42 })).status, 400, 'a non-string bearer is refused');

    // Value rejections are the engine adapters' own KB_PARSE_FAILED.
    const badProtocol = await call('settings.probe', { engine: 'embedding', endpoint: 'http://127.0.0.1:9', protocol: 'bogus' });
    assert.equal(badProtocol.status, 400);
    assert.equal(badProtocol.body.error.code, 'KB_PARSE_FAILED');
    const badScheme = await call('settings.probe', { engine: 'embedding', endpoint: 'not-a-url', protocol: 'custom' });
    assert.equal(badScheme.status, 400);
    assert.equal(badScheme.body.error.code, 'KB_PARSE_FAILED');
    const missingModel = await call('settings.probe', { engine: 'embedding', endpoint: 'http://127.0.0.1:9', protocol: 'openai-compatible' });
    assert.equal(missingModel.status, 400);
    assert.equal(missingModel.body.error.code, 'KB_PARSE_FAILED');
  } finally {
    if (h) await h.ctx.fiber.dispose();
    await cleanup(root);
  }
});

// ── 6. Live settings (AC: a save takes effect without a restart) ────────────

test('retrieval settings: install attaches the resolver and a LIVE source; a save (refs committed in place, no event) is visible on the next read', async () => {
  const stored = new Map([['WORKDSH_KB_EMBEDDING_API_KEY', 'resolved-secret']]);
  // Mutable settings object standing in for the loader-committed Volatile refs:
  // a settings save updates these values IN PLACE (loader _commitVolatile) —
  // no event is delivered to this child scope.
  const settings = { embeddingEndpoint: '', embeddingModel: '' };
  const config = {
    ...configStub(),
    embeddingEndpoint: { get: () => settings.embeddingEndpoint },
    embeddingModel: { get: () => settings.embeddingModel },
  };
  const sources = [];
  const attached = [];
  const manager = {
    configureRetrieval() { throw new Error('install must not push a stale snapshot'); },
    configureRetrievalSource(source) { sources.push(source); },
    attachCredentialResolver(resolve) { attached.push(resolve); },
  };
  const host = {
    credentials: { resolve: async (ref) => (stored.has(String(ref)) ? { value: stored.get(String(ref)) } : undefined) },
  };

  installRetrievalSettings(host, manager, config);
  assert.equal(attached.length, 1, 'the official per-request credential resolver attaches at install');
  assert.equal(await attached[0](KB_EMBEDDING_CREDENTIAL_REF_DEFAULT), 'resolved-secret', 'the resolver reads the official domain');
  assert.equal(await attached[0]('WORKDSH_KB_MISSING'), undefined);
  assert.equal(sources.length, 1, 'a live accessor is installed once');
  // Boot state: a blank endpoint collapses to unconfigured.
  assert.equal(sources[0]().embedding, undefined);

  // A settings save commits the values into the running references — here a
  // plain mutation of the stub; NO loader/volatile-update is fired. The next
  // read must already see the new endpoint (pull model, no event dependency).
  settings.embeddingEndpoint = 'http://127.0.0.1:8080';
  settings.embeddingModel = 'bge-m3';
  const next = sources[0]();
  assert.equal(next.embedding.endpoint, 'http://127.0.0.1:8080');
  assert.equal(next.embedding.model, 'bge-m3');
  assert.equal(next.rerank, undefined);
});

// ── 7. Config schema resolves volatile defaults (the loader contract) ─────────

test('Config schema: an empty document resolves every volatile field to its documented default', () => {
  const resolved = Config({});
  assert.equal(typeof resolved.embeddingEndpoint.get, 'function', 'each field is a live Volatile reference, not a plain value');
  assert.equal(resolved.embeddingProtocol.get(), 'custom');
  assert.equal(resolved.embeddingEndpoint.get(), '', 'blank endpoint = 未配置');
  assert.equal(resolved.embeddingModel.get(), '');
  assert.equal(resolved.embeddingCredentialRef.get(), KB_EMBEDDING_CREDENTIAL_REF_DEFAULT);
  assert.equal(resolved.embeddingTimeoutMs.get(), 30_000);
  assert.equal(resolved.embeddingAllowSelfSignedTls.get(), false);
  assert.equal(resolved.rerankEndpoint.get(), '');
  assert.equal(resolved.rerankCredentialRef.get(), KB_RERANK_CREDENTIAL_REF_DEFAULT);
  assert.equal(resolved.rerankTimeoutMs.get(), 30_000);
  assert.equal(resolved.rerankAllowSelfSignedTls.get(), false);
});
