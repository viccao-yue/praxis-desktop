// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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


const { baseKey, documentKey, KNOWLEDGE_RESOURCE_DOMAIN } = Knowledge;

/**
 * 共享存储里留了几份原件（`<storageRoot>/objects/<docId>/…`）。
 *
 * M2 起上传不再往资料库导入资产，所以「有没有多写一份」的判据从 library 资产数
 * 换成了共享原件目录数——这才是现在真正会被重复写入的东西。
 */
const originalCount = (root) => {
  try { return readdirSync(join(root, 'knowledge', 'objects')).length; } catch { return 0; }
};

/**
 * 直接往共享存储里种一条 `failed` 文档记录（重试预算测试用）。
 *
 * 服务端没有「造一条失败记录」的公开入口，而重试状态机必须从 `failed` 起步。
 * 这里写的就是 `shared-store.ts` 的落盘格式：`index/<table>/<key>.json` 里包一层
 * `{ key, value }`。用真实格式种，而不是绕开存储层改内存——否则测的就不是
 * 线上那条路径。
 */
const seedDocumentRecord = (root, baseRecord, kbId, id, operationId, attempts) => {
  const directory = join(root, 'knowledge', 'index', 'documents');
  mkdirSync(directory, { recursive: true });
  const now = new Date().toISOString();
  const record = {
    id, kbId, assetId: `standalone:${id}`, revisionId: 'r1', name: `${id}.md`,
    owner: baseRecord.owner, status: 'failed', attempts, chunkCount: 0, warnings: [],
    failure: { code: 'KB_PARSE_FAILED', message: '种子失败记录' }, operationId,
    originalSha256: 'f'.repeat(64), originalByteLength: 4, createdAt: now, updatedAt: now,
  };
  writeFileSync(join(directory, `${id}.json`), JSON.stringify({ key: documentKey(id), value: record }), 'utf8');
  return record;
};

// Full-stack KB-03 boot: real Storage + JSON backend, real AuditJournal, real
// AccessManager (identity stub with a three-entry membership directory) and
// the real LibraryManager — the knowledge manager rides on the official
// composition contract `apply()` (P0: apply() assembles the manager, the
// manager owns the domain handles).
const membershipDirectory = new Map([
  ['organization-a', 'owner-a', 'owner'],
  ['organization-a', 'admin-a', 'admin'],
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
  // KB-07 MCP registration probes this capability at boot; never
  // invoked by these service-level tests.
  async authenticate() { throw new Error('not used by this Host-side service test'); },
  membership(organizationId, principalId) { return membershipDirectory.get(`${organizationId}:${principalId}`); },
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

async function boot(root) {
  const ctx = new Context();
  try {
    ctx.provide('workdshIdentity', identity);
    // KB-06 integration-scope carriers: the composition contract waits for the
    // official tools/connection/credentials services. These inert stubs keep
    // the scope-level wiring resolvable for service-level tests (registration
    // happens, no tool/route call is made).
    ctx.provide('tools', { register: () => () => {}, get: () => undefined });
    ctx.provide('connection', { fetch: { register: () => () => {} } });
    ctx.provide('credentials', { resolve: async () => undefined });
    // Composer-selection context scope: `system-prompt/assemble` is an event on
    // the official service, so an inert carrier is enough to resolve the
    // inject; these tests assert the pure builder, not the pipeline.
    ctx.provide('systemPrompt', {});
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(AuditJournal);
    await ctx.plugin(AccessManager);
    await ctx.plugin(LibraryManager, { root: join(root, 'library') });
    // Every test gets its own shared store. The plugin's default root is
    // `DSH_HOME/knowledge`, which is per test FILE — one store per test keeps
    // "how many bases/documents/originals exist" assertions meaningful.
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

const upload = (ctx, who, baseId, name, content, operationId, extra = {}) => ctx.workdshKnowledge.upload(
  who,
  baseId,
  { name, bytes: enc(content), operationId, ...extra },
);

test('apply() owns the shared store: the root exists and a second boot on the same root opens cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-p0-'));
  let ctx;
  let second;
  try {
    ctx = await boot(root);
    // The manager creates the whole layout up front, not lazily on first write.
    assert.ok(existsSync(join(root, 'knowledge', 'index')), 'the index directory exists');
    assert.ok(existsSync(join(root, 'knowledge', 'objects')), 'the originals directory exists');
    assert.ok(existsSync(join(root, 'knowledge', 'locks')), 'the lock directory exists');
    const base = await ctx.workdshKnowledge.createBase(actor('owner-a'), '单开库', ruleInput());
    assert.equal(base.status, 'active');
    // A second Host on the SAME root is the normal Web situation (one process per
    // member). It must open without a lock leak and see the other one's base.
    second = await boot(root);
    const seen = await second.workdshKnowledge.listBases(actor('owner-a'));
    assert.deepEqual(seen.map((entry) => entry.id), [base.id], 'the second manager reads the same store');
  } finally {
    if (second) await second.fiber.dispose();
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('createBase round-trips the base, normalizes the rule and leaves the creator library untouched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-create-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '  产品资料库  ', ruleInput({
      formats: ['MD', 'pdf'],
      chunk: { size: 512, overlap: 400, separators: ['\n\n'], strategy: 'recursive', maxChunks: 5000 },
    }));
    assert.equal(base.title, '产品资料库');
    assert.deepEqual(base.owner, { organizationId: 'organization-a', ownerPrincipalId: 'owner-a', scope: 'personal' });
    assert.equal(base.status, 'active');
    assert.equal('folderId' in base, false, 'the DTO never exposes the server-held library folder id');
    const fetched = await ctx.workdshKnowledge.getBase(owner, base.id);
    assert.equal(fetched.id, base.id);
    assert.equal((await ctx.workdshKnowledge.listBases(owner)).length, 1);
    assert.equal((await ctx.workdshKnowledge.listBases(actor('member-a'))).length, 1, '共享实例：同组织成员看到同一份库集合');
    const rule = await ctx.workdshKnowledge.getRule(owner, base.ingestRuleId);
    assert.deepEqual(rule.formats, ['.md', '.pdf'], 'formats are normalized to dotted lowercase');
    assert.equal(rule.kbId, base.id);
    assert.equal(rule.chunk.overlap, 256, 'overlap is clamped to size/2 before persisting');
    assert.equal((await ctx.workdshKnowledge.listLibraryNodes(owner)).length, 0, '共享库不在建库人的私有资料库里建目录');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('updateBase edits the title and description and refuses archived bases', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-update-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '原始库', ruleInput(), undefined, { description: '  初始描述  ' });
    assert.equal(base.description, '初始描述', 'the create description is stored trimmed');

    const renamed = await kb.updateBase(owner, base.id, { title: '改名库', description: '新描述' });
    assert.equal(renamed.title, '改名库');
    assert.equal(renamed.description, '新描述');
    assert.deepEqual(await kb.listBases(owner).then((list) => list.map((entry) => entry.title)), ['改名库']);
    const renamedByMember = await kb.updateBase(actor('member-a'), base.id, { title: '成员改名库' });
    assert.equal(renamedByMember.title, '成员改名库', '同组织成员也能改名（不依赖建库人的私有资料库）');
    await kb.updateBase(owner, base.id, { title: '改名库' });

    const cleared = await kb.updateBase(owner, base.id, { description: '' });
    assert.equal(cleared.description, '', 'an empty description is allowed and clears the field');
    assert.equal(cleared.title, '改名库', 'a description-only patch keeps the title');

    const unchanged = await kb.updateBase(owner, base.id, { title: '改名库', description: '' });
    assert.equal(unchanged.updatedAt, cleared.updatedAt, 'a no-op patch is idempotent and does not bump updatedAt');

    await assert.rejects(kb.updateBase(owner, base.id, { title: '   ' }), withCode('KB_NAME_INVALID'));
    await assert.rejects(kb.updateBase(owner, base.id, { description: 'x'.repeat(1025) }), withCode('KB_NAME_INVALID'));
    // 同组织成员也能改名（B2-001 共享实例）——由 `shared instance` 用例整体覆盖，
    // 这里不重复；保留原来「归档后只读」的守卫断言。

    await kb.archiveBase(owner, base.id);
    await assert.rejects(kb.updateBase(owner, base.id, { title: '归档后改名' }), withCode('KB_NOT_FOUND'), 'an archived base is read-only');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('upload is idempotent on operationId: replay returns the original document without re-ingesting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-idem-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '幂等库', ruleInput());
    const first = await upload(ctx, owner, base.id, '手册.md', '# 内容', 'op-idem');
    assert.equal(first.status, 'pending');
    const replay = await upload(ctx, owner, base.id, '别的名字.md', '别的字节', 'op-idem');
    assert.equal(replay.id, first.id);
    assert.equal(replay.name, '手册.md');
    assert.equal((await ctx.workdshKnowledge.listDocuments(owner, base.id)).length, 1);
    // M2：上传不再进资料库，所以「重放没多写一份」的判据是共享原件目录数。
    assert.equal(originalCount(root), 1, 'the replay does not write a second original');
    // The same operationId against ANOTHER base of the same owner is refused,
    // keeping the operationId → document mapping unambiguous.
    const other = await ctx.workdshKnowledge.createBase(owner, '另一个库', ruleInput());
    await assert.rejects(upload(ctx, owner, other.id, '偷.md', 'x', 'op-idem'), withCode('KB_DUPLICATE'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('a sha256 dedup hit returns the existing document with a warning persisted once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-dedup-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '去重库', ruleInput());
    const first = await upload(ctx, owner, base.id, 'a.md', 'SAME', 'op-d1');
    const hit = await upload(ctx, owner, base.id, 'b.md', 'SAME', 'op-d2');
    assert.equal(hit.id, first.id, 'the hit is not an error: the existing document is returned');
    assert.ok(hit.warnings.some((warning) => warning.includes('去重命中')));
    const second = await upload(ctx, owner, base.id, 'c.md', 'SAME', 'op-d3');
    assert.equal(second.id, first.id);
    assert.equal(second.warnings.filter((warning) => warning.includes('去重命中')).length, 1, 'the dedup warning persists exactly once');
    assert.equal(originalCount(root), 1, 'deduped uploads write no further originals');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('same-name uploads are a conflict (M2ex): no policy → KB_NAME_CONFLICT, suffix → 序号, replace → 旧文档归档', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-disambig-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '消歧库', ruleInput());
    const first = await upload(ctx, owner, base.id, 'a.md', '第一版', 'op-n1');
    assert.equal(first.name, 'a.md');

    // M2ex 起同级不允许重名：不带策略即冲突，冲突摘要回传给页面弹三选一。
    await assert.rejects(upload(ctx, owner, base.id, 'a.md', '第二版', 'op-n2'), (error) => {
      assert.equal(error.code, 'KB_NAME_CONFLICT');
      assert.equal(error.details.conflict.existingKind, 'document');
      assert.equal(error.details.conflict.existingId, first.id);
      return true;
    });

    // 共存：给新来的那个加序号（序号插在扩展名前）。
    const suffixed = await kb.upload(owner, base.id, {
      name: 'a.md', bytes: enc('第二版'), operationId: 'op-n3', onConflict: 'suffix',
    });
    assert.equal(suffixed.name, 'a（2）.md');
    assert.equal(originalCount(root), 2, 'each upload keeps its own original');

    // 使用新的：旧文档归档（记录还在，只是不再出现在默认列表里）。
    const replaced = await kb.upload(owner, base.id, {
      name: 'a.md', bytes: enc('第三版'), operationId: 'op-n4', onConflict: 'replace',
    });
    assert.equal(replaced.name, 'a.md');
    const visible = await kb.listDocuments(owner, base.id);
    assert.deepEqual(visible.map((doc) => doc.name).sort(), ['a.md', 'a（2）.md']);
    const everything = await kb.listDocuments(owner, base.id, { includeArchived: true });
    const archivedFirst = everything.find((doc) => doc.id === first.id);
    assert.ok(archivedFirst.archivedAt !== undefined, 'the replaced document is archived, not deleted');
    const downloaded = await kb.downloadOriginal(owner, base.id, first.id);
    assert.equal(new TextDecoder().decode(downloaded.bytes), '第一版', '原件保留：归档不是删除');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('the four admission rejections are synchronous KbErrors with no record and no library asset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-admission-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');

    const formatBase = await ctx.workdshKnowledge.createBase(owner, '格式库', ruleInput());
    await assert.rejects(upload(ctx, owner, formatBase.id, '恶意.exe', 'x', 'op-f1'), withCode('KB_FORMAT_REJECTED'));

    const sizeBase = await ctx.workdshKnowledge.createBase(owner, '大小库', ruleInput({ maxBytes: 8 }));
    await assert.rejects(upload(ctx, owner, sizeBase.id, '大.md', '0123456789ABCDEF', 'op-f2'), withCode('KB_TOO_LARGE'));

    const nameBase = await ctx.workdshKnowledge.createBase(owner, '命名库', ruleInput({ namePattern: '^报告-' }));
    await assert.rejects(upload(ctx, owner, nameBase.id, '普通.md', 'x', 'op-f3'), withCode('KB_NAME_INVALID'));

    const metaBase = await ctx.workdshKnowledge.createBase(owner, '元数据库', ruleInput({ metadataRequired: ['dept'] }));
    await assert.rejects(upload(ctx, owner, metaBase.id, '缺.md', 'x', 'op-f4'), withCode('KB_METADATA_MISSING'));

    for (const base of [formatBase, sizeBase, nameBase, metaBase]) {
      assert.equal((await ctx.workdshKnowledge.listDocuments(owner, base.id)).length, 0, `${base.title}: no document record`);
    }
    assert.equal(originalCount(root), 0, 'rejected uploads write no original at all');
    // Positive control: providing the required metadata admits the upload.
    const ok = await ctx.workdshKnowledge.upload(owner, metaBase.id, {
      name: '全.md', bytes: enc('x'), operationId: 'op-f5', metadata: { dept: '法务' },
    });
    assert.equal(ok.status, 'pending');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('attach registers an existing library asset without creating any new asset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-attach-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '登记库', ruleInput());
    // An existing library asset at the root (the OCR→KB bridge shape).
    const imported = await ctx.workdshLibrary.importAsset(owner, { name: '已入库.md', bytes: enc('# 既有正文'), operationId: 'lib-op-1' });
    const doc = await ctx.workdshKnowledge.upload(owner, base.id, {
      name: '登记.md', bytes: new Uint8Array(0), operationId: 'op-attach-1',
      attach: { assetId: imported.asset.id },
    });
    assert.equal(doc.status, 'pending');
    assert.equal(doc.assetId, imported.asset.id);
    assert.equal(doc.revisionId, imported.asset.currentRevisionId, 'the revision is resolved from the library tree');
    assert.equal((await ctx.workdshKnowledge.listLibraryNodes(owner)).length, 1, 'attach creates no new library asset');
    // A second attach of the SAME asset under a new operationId is a dedup hit.
    const hit = await ctx.workdshKnowledge.upload(owner, base.id, {
      name: '登记二.md', bytes: new Uint8Array(0), operationId: 'op-attach-2',
      attach: { assetId: imported.asset.id },
    });
    assert.equal(hit.id, doc.id);
    // The explicit revisionId path resolves directly (and dedups as well).
    const explicit = await ctx.workdshKnowledge.upload(owner, base.id, {
      name: '登记三.md', bytes: new Uint8Array(0), operationId: 'op-attach-3',
      attach: { assetId: imported.asset.id, revisionId: imported.asset.currentRevisionId },
    });
    assert.equal(explicit.id, doc.id);
    // An invisible/foreign asset is masked as not-found.
    await assert.rejects(ctx.workdshKnowledge.upload(owner, base.id, {
      name: '偷资产.md', bytes: new Uint8Array(0), operationId: 'op-attach-4',
      attach: { assetId: 'asset-does-not-exist' },
    }), withCode('KB_NOT_FOUND'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('archival blocks writes but keeps reads; archiving twice is idempotent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-archive-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '归档库', ruleInput());
    const doc = await upload(ctx, owner, base.id, '手册.md', '# 内容', 'op-arch');
    const archived = await ctx.workdshKnowledge.archiveBase(owner, base.id);
    assert.equal(archived.status, 'archived');
    await assert.rejects(upload(ctx, owner, base.id, '新.md', 'x', 'op-arch-2'), withCode('KB_NOT_FOUND'));
    await assert.rejects(ctx.workdshKnowledge.updateRule(owner, base.ingestRuleId, ruleInput()), withCode('KB_NOT_FOUND'));
    await assert.rejects(ctx.workdshKnowledge.retry(owner, base.id, doc.id), withCode('KB_NOT_FOUND'));
    // Reads keep working after archival.
    assert.equal((await ctx.workdshKnowledge.getBase(owner, base.id)).status, 'archived');
    assert.equal((await ctx.workdshKnowledge.listDocuments(owner, base.id)).length, 1);
    assert.ok(await ctx.workdshKnowledge.getRule(owner, base.ingestRuleId));
    // Archiving twice is idempotent.
    const again = await ctx.workdshKnowledge.archiveBase(owner, base.id);
    assert.equal(again.status, 'archived');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('purge removes the base, all documents and the bound library folder (2026-11-09)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-purge-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '待删库', ruleInput());
    const docA = await upload(ctx, owner, base.id, '手册.md', '# 内容A', 'op-purge-a');
    const docB = await upload(ctx, owner, base.id, '指南.md', '# 内容B', 'op-purge-b');
    await ctx.workdshKnowledge.archiveBase(owner, base.id);

    // 归档状态也允许 purge（用户指令：恢复按钮旁删除，含归档库）。
    await ctx.workdshKnowledge.purgeBase(owner, base.id);

    await assert.rejects(ctx.workdshKnowledge.getBase(owner, base.id), withCode('KB_NOT_FOUND'));
    await assert.rejects(ctx.workdshKnowledge.listDocuments(owner, base.id), withCode('KB_NOT_FOUND'));
    await assert.rejects(ctx.workdshKnowledge.getRule(owner, base.ingestRuleId), withCode('KB_NOT_FOUND'));
    // 资料库级联：KB 绑定的目录与其下文档一并消失。
    const library = ctx.workdshLibrary;
    const nodes = await library.list(owner);
    const folderNames = nodes.filter((n) => n.kind === 'folder').map((n) => n.name);
    assert.ok(!folderNames.includes('待删库'), 'library folder must be removed');
    const assetNames = nodes.filter((n) => n.kind === 'asset').map((n) => n.name);
    assert.ok(!assetNames.includes('手册.md'), 'library asset 手册.md must be removed');
    assert.ok(!assetNames.includes('指南.md'), 'library asset 指南.md must be removed');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('restoring an archived base lifts the read-only guards without re-ingesting; idempotent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-restore-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '可恢复库', ruleInput());
    const doc = await upload(ctx, owner, base.id, '手册.md', '# 内容', 'op-restore');
    await ctx.workdshKnowledge.archiveBase(owner, base.id);

    const restored = await ctx.workdshKnowledge.restoreBase(owner, base.id);
    assert.equal(restored.status, 'active');
    // Nothing was rebuilt: the ingested document and its chunks survive.
    assert.equal((await ctx.workdshKnowledge.getBase(owner, base.id)).status, 'active');
    const documents = await ctx.workdshKnowledge.listDocuments(owner, base.id);
    assert.equal(documents.length, 1);
    assert.equal(documents[0].id, doc.id);
    // Writes are allowed again on the very same rule. `upload` only enqueues the
    // ingest (fire-and-forget), so the accepted status is pending-or-ready; an
    // archived base would have thrown KB_NOT_FOUND here instead.
    const after = await upload(ctx, owner, base.id, '追加.md', '# 追加', 'op-restore-2');
    assert.ok(['pending', 'ready'].includes(after.status), `unexpected status ${after.status}`);
    assert.equal(after.kbId, base.id);

    // Restoring an active base is a no-op, not an error.
    const again = await ctx.workdshKnowledge.restoreBase(owner, base.id);
    assert.equal(again.status, 'active');
    // Unknown ids stay a masked not-found.
    await assert.rejects(ctx.workdshKnowledge.restoreBase(owner, 'missing-kb'), withCode('KB_NOT_FOUND'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('shared instance: another principal in the same organization reads and writes; cross-organization is a loud deny', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-isolation-'));
  let ctx;
  try {
    ctx = await boot(root);
    const base = await ctx.workdshKnowledge.createBase(actor('owner-a'), '共享库', ruleInput());
    // 同一实例全员共库（M2 §3 / B2-001）：同组织的另一个成员能读、能写、能列。
    assert.equal((await ctx.workdshKnowledge.getBase(actor('member-a'), base.id)).id, base.id);
    const uploaded = await upload(ctx, actor('member-a'), base.id, 'x.md', 'x', 'op-iso-1');
    assert.equal(uploaded.kbId, base.id);
    assert.deepEqual((await ctx.workdshKnowledge.listBases(actor('member-a'))).map((entry) => entry.id), [base.id]);
    assert.equal((await ctx.workdshKnowledge.documentStatus(actor('member-a'), base.id, uploaded.id)).id, uploaded.id);
    // 跨组织仍然响铃式拒绝：组织边界没有被共享语义放开。
    await assert.rejects(
      ctx.workdshKnowledge.getBase(actor('owner-b', 'organization-b'), base.id),
      withCode('KB_UNAUTHORIZED'),
    );
    await assert.rejects(
      upload(ctx, actor('owner-b', 'organization-b'), base.id, 'x.md', 'x', 'op-iso-2'),
      withCode('KB_UNAUTHORIZED'),
    );
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('a cross-organization read surfaces as KB_UNAUTHORIZED with a denied audit row', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-deny-'));
  let ctx;
  try {
    ctx = await boot(root);
    const base = await ctx.workdshKnowledge.createBase(actor('owner-a'), '被拒库', ruleInput());
    await assert.rejects(
      ctx.workdshKnowledge.getBase(actor('owner-b', 'organization-b'), base.id),
      withCode('KB_UNAUTHORIZED'),
    );
    await ctx.workdshAudit.flush();
    const denied = ctx.workdshAudit.snapshot().filter((event) => event.action === 'knowledge.getBase');
    assert.equal(denied.length, 1);
    assert.equal(denied[0].outcome, 'denied');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('every service operation leaves one audit row on the official journal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-audit-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '审计库', ruleInput());
    await upload(ctx, owner, base.id, '手册.md', '# 内容', 'op-audit');
    await ctx.workdshKnowledge.getBase(owner, base.id);
    await ctx.workdshAudit.flush();
    const actions = new Set(ctx.workdshAudit.snapshot().map((event) => event.action));
    assert.ok(actions.has('knowledge.createBase'));
    assert.ok(actions.has('knowledge.upload'));
    assert.ok(actions.has('knowledge.getBase'));
    const events = ctx.workdshAudit.snapshot().filter((event) => event.action === 'knowledge.upload');
    assert.equal(events.length, 1);
    assert.equal(events[0].outcome, 'succeeded');
    assert.equal(events[0].principalId, 'owner-a');
    assert.equal(events[0].organizationId, 'organization-a');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('retry budget: failed→pending consumes nothing extra; exhausted attempts return the failed document', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-retry-'));
  const storageRoot = join(root, 'storage');
  let ctx;
  try {
    // 1) Full boot: a converter-native failure (garbage docx → the library
    // converter rejects with `library/conversion-failed`) is a SYNCHRONOUS
    // KB_PARSE_FAILED rejection — no document record and no library asset
    // (Design B). Failed RECORDS are produced by the KB-04 pipeline (or a
    // landed conversion crash), so this test seeds them at the storage
    // boundary in step 2.
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '重试库', ruleInput({ formats: ['.md', '.docx'] }));
    await assert.rejects(ctx.workdshKnowledge.upload(owner, base.id, {
      name: 'broken.docx', bytes: enc('this is not a real docx file'), operationId: 'op-broken',
    }), withCode('KB_PARSE_FAILED'));
    assert.equal((await ctx.workdshKnowledge.listDocuments(owner, base.id)).length, 0, 'no record for the rejected upload');
    assert.equal(originalCount(root), 0, 'no original for the rejected upload');
    await ctx.fiber.dispose();

    // 2) Seed a fresh failed record (attempts=1) and an exhausted one (attempts=3)
    // directly into the shared store — the manager's real on-disk format is
    // `index/<table>/<key>.json` wrapping `{ key, value }`.
    const baseRecord = JSON.parse(readFileSync(join(root, 'knowledge', 'index', 'bases.json'), 'utf8'))[baseKey(base.id)];
    assert.ok(baseRecord, 'the created base is on disk in the shared store');
    seedDocumentRecord(root, baseRecord, base.id, 'd-pending', 'op-pending', 1);
    seedDocumentRecord(root, baseRecord, base.id, 'd-exhausted', 'op-exhausted', 3);

    // 3) Full boot again: retry puts the fresh failure back to pending, and
    // the exhausted budget returns the failed document with a warning and a
    // denied audit row — never back to pending.
    ctx = await boot(root);
    const retried = await ctx.workdshKnowledge.retry(actor('owner-a'), base.id, 'd-pending');
    assert.equal(retried.status, 'pending');
    assert.equal(retried.failure, undefined);
    assert.equal(retried.attempts, 1, 'retry itself does not consume an attempt');
    // retrying a non-failed document returns it as-is.
    const again = await ctx.workdshKnowledge.retry(actor('owner-a'), base.id, 'd-pending');
    assert.equal(again.status, 'pending');

    const exhausted = await ctx.workdshKnowledge.retry(actor('owner-a'), base.id, 'd-exhausted');
    assert.equal(exhausted.status, 'failed');
    assert.equal(exhausted.attempts, 3);
    assert.ok(exhausted.warnings.some((warning) => warning.includes('重试已达上限')));
    const denied = ctx.workdshAudit.snapshot().filter((event) => event.action === 'knowledge.retry' && event.outcome === 'denied');
    assert.equal(denied.length, 1);
    assert.equal(denied[0].code, 'KB_RETRY_EXHAUSTED');
    await assert.rejects(ctx.workdshKnowledge.retry(actor('owner-a'), base.id, 'd-missing'), withCode('KB_NOT_FOUND'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('a delegated edit holder may retry a document (authorization is base-scoped, not document-scoped)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-retry-grant-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const member = actor('member-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '受权重试库', ruleInput());
    const doc = await upload(ctx, owner, base.id, '手册.md', '# 内容', 'op-retry-grant');

    // Before the fix `requireBase` was handed the document id, so a delegated
    // editor failed with KB_NOT_FOUND even though the base grant allowed edit.
    await ctx.workdshAccess.putGrant(owner, base.owner, {
      id: 'grant-member-a-retry',
      organizationId: 'organization-a',
      subjectPrincipalId: 'member-a',
      resource: { domain: KNOWLEDGE_RESOURCE_DOMAIN, id: base.id },
      actions: ['read', 'edit'],
      revision: 'grant-member-a-retry-r1',
    });

    assert.equal((await kb.retry(member, base.id, doc.id)).id, doc.id);
    // The document itself must still belong to the base: base-scoped authorization
    // does not turn a foreign/unknown document id into a success.
    await assert.rejects(kb.retry(member, base.id, 'doc-does-not-exist'), withCode('KB_NOT_FOUND'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('updateRule rewrites the editable fields and preserves id/kbId', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-rule-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const base = await ctx.workdshKnowledge.createBase(owner, '规则库', ruleInput({ maxBytes: 1024 }));
    const updated = await ctx.workdshKnowledge.updateRule(owner, base.ingestRuleId, ruleInput({ maxBytes: 2048, formats: ['.pdf'] }));
    assert.equal(updated.id, base.ingestRuleId);
    assert.equal(updated.kbId, base.id);
    assert.deepEqual(updated.formats, ['.pdf']);
    assert.equal(updated.maxBytes, 2048);
    assert.equal((await ctx.workdshKnowledge.getBase(owner, base.id)).ingestRuleId, base.ingestRuleId);
    await assert.rejects(
      ctx.workdshKnowledge.updateRule(owner, base.ingestRuleId, ruleInput({ namePattern: '([' })),
      withCode('KB_NAME_INVALID'),
      'an invalid namePattern is rejected at rule-write time',
    );
    await assert.rejects(ctx.workdshKnowledge.updateRule(owner, 'r-missing', ruleInput()), withCode('KB_NOT_FOUND'));
    await assert.rejects(
      ctx.workdshKnowledge.updateRule(owner, base.ingestRuleId, ruleInput({ chunk: { ...ruleInput().chunk, size: 7501 } })),
      /7500/,
      'the absolute chunk ceiling fails loud at rule-write time',
    );
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('delivered surfaces fail with real domain codes, never a not-delivered stub', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-undelivered-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    await assert.rejects(kb.previewDocument(owner, 'kb', 'd-missing'), withCode('KB_NOT_FOUND'));
    await assert.rejects(kb.search(owner, { kbId: 'kb', text: 'x' }), withCode('KB_NOT_FOUND'));
    await assert.rejects(kb.createSession(owner, 'kb'), withCode('KB_NOT_FOUND'));
    await assert.rejects(kb.listSessions(owner, 'kb'), withCode('KB_NOT_FOUND'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('a library-attached document reads its text from the shared original, so other members can preview it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-attach-shared-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '登记共享库', ruleInput());
    const imported = await ctx.workdshLibrary.importAsset(owner, { name: '私有.md', bytes: enc('# 私有资料\n\n只在 owner 的资料库里。'), operationId: 'lib-op-shared' });
    const doc = await kb.upload(owner, base.id, { name: '私有.md', bytes: new Uint8Array(0), operationId: 'op-attach-shared', attach: { assetId: imported.asset.id } });
    for (let i = 0; i < 200 && !['ready', 'failed'].includes((await kb.documentStatus(owner, base.id, doc.id)).status); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal((await kb.documentStatus(owner, base.id, doc.id)).status, 'ready');
    // 登记人随后删掉了资料库里的文件：知识库只靠共享原件，照样能预览。
    await ctx.workdshLibrary.remove(owner, imported.id);
    const preview = await kb.previewDocument(actor('member-a'), base.id, doc.id);
    assert.ok(preview.chunks.some((chunk) => chunk.content.includes('只在 owner 的资料库里')), '不依赖任何成员的私有资料库');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('previewDocument chunks the ingested document from the same library text source, with zero persistence (v8)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-preview-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const base = await kb.createBase(owner, '预览库', ruleInput());
    const doc = await upload(ctx, owner, base.id, '手册.md', '# 第一章\n\n' + '内容段落。'.repeat(30) + '\n\n' + 'Second part. '.repeat(30), 'op-preview');
    // The fire-and-forget ingest races everything below: settle it first so the
    // zero-persistence comparison at the end is deterministic.
    const settle = async () => {
      for (let i = 0; i < 200; i += 1) {
        const current = await kb.documentStatus(owner, base.id, doc.id);
        if (current.status === 'ready' || current.status === 'failed') return current;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('the background ingest never settled');
    };
    const settled = await settle();
    // The SAME source the ingest pipeline reads. M2 起文档正文自持，`markdown` 类型
    // 的转换是恒等映射（`packages/converters` 的 converters 用例覆盖），因此这里
    // 直接用原文当参考文本——比绕经资料库更贴近真实路径。
    const text = '# 第一章\n\n' + '内容段落。'.repeat(30) + '\n\n' + 'Second part. '.repeat(30);
    const preview = await kb.previewDocument(owner, base.id, doc.id);
    assert.ok(preview.chunks.length >= 1);
    for (const [ordinal, chunk] of preview.chunks.entries()) {
      assert.equal(chunk.kbId, base.id);
      assert.equal(chunk.ordinal, ordinal);
      assert.equal(chunk.documentId, undefined, 'preview chunks never carry server identity');
      assert.equal(chunk.end - chunk.start, [...chunk.content].length, 'code point offset invariant');
      assert.equal([...text].slice(chunk.start, chunk.end).join(''), chunk.content, 'offsets address the converted text, not raw bytes');
    }
    // Overrides re-enter the same clamping; an illegal one is rejected like a rule-side one.
    const shrunk = await kb.previewDocument(owner, base.id, doc.id, { size: 128 });
    for (const chunk of shrunk.chunks) assert.ok([...chunk.content].length <= 128);
    await assert.rejects(kb.previewDocument(owner, base.id, doc.id, { size: 7501 }), /7500|chunk\.size/);
    // Missing and foreign documents are not found, never fabricated.
    await assert.rejects(kb.previewDocument(owner, base.id, 'd-missing'), withCode('KB_NOT_FOUND'));
    const other = await kb.createBase(owner, '别的库', ruleInput());
    await assert.rejects(kb.previewDocument(owner, other.id, doc.id), withCode('KB_NOT_FOUND'));
    // 全员共库（M2 §3）：同组织的另一个成员看得到、也能预览——这正是这一期要
    // 的行为，不再是隔离。
    const othersPreview = await kb.previewDocument(actor('member-a'), base.id, doc.id);
    assert.equal(othersPreview.chunks.length, preview.chunks.length, 'another member of the same instance sees the same document');
    // Zero persistence: the record is exactly as the ingest left it — no new
    // chunk rows, no status flips, no retry attempt consumed.
    const after = await kb.documentStatus(owner, base.id, doc.id);
    assert.deepEqual({ status: after.status, chunkCount: after.chunkCount, attempts: after.attempts }, { status: settled.status, chunkCount: settled.chunkCount, attempts: settled.attempts }, 'the preview persists nothing');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('composer selection: whole-set replace, live titles, archive filtering and scope isolation (v9)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-selection-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    const first = await kb.createBase(owner, '甲库', ruleInput());
    const second = await kb.createBase(owner, '乙库', ruleInput());
    const sessionId = 'session-selection-1';

    // No row yet: an unknown session is empty, never an error.
    assert.deepEqual(await kb.taskSelection(owner, sessionId), []);
    assert.deepEqual(await kb.taskSelection(owner, 'session-unknown'), []);

    // Round-trip: order preserved, titles resolved from the bases table.
    const picked = await kb.setTaskSelection(owner, sessionId, [first.id, second.id, first.id]);
    assert.deepEqual(picked.map((ref) => ref.kbId), [first.id, second.id], 'duplicate ids collapse');
    assert.deepEqual(picked.map((ref) => ref.title), ['甲库', '乙库']);
    assert.ok(picked.every((ref) => ref.sessionId === sessionId && ref.status === 'active'));
    const stored = await kb.taskSelection(owner, sessionId);
    assert.deepEqual(stored.map((ref) => ref.kbId), [first.id, second.id]);

    // Whole-set replace: an empty list clears the row.
    assert.deepEqual(await kb.setTaskSelection(owner, sessionId, []), []);
    assert.deepEqual(await kb.taskSelection(owner, sessionId), []);

    // Archived bases drop out of the composer set; restoring brings them back.
    await kb.setTaskSelection(owner, sessionId, [first.id, second.id]);
    await kb.archiveBase(owner, first.id);
    assert.deepEqual((await kb.taskSelection(owner, sessionId)).map((ref) => ref.kbId), [second.id]);
    await kb.restoreBase(owner, first.id);
    assert.deepEqual((await kb.taskSelection(owner, sessionId)).map((ref) => ref.kbId), [first.id, second.id]);

    // Unknown / foreign ids are masked as not-found before anything is written.
    await assert.rejects(kb.setTaskSelection(owner, sessionId, [first.id, 'kb-missing']), withCode('KB_NOT_FOUND'));
    assert.deepEqual((await kb.taskSelection(owner, sessionId)).map((ref) => ref.kbId), [first.id, second.id], 'a rejected write leaves the previous set intact');

    // Scope isolation: another principal in the same org sees an empty set,
    // and an id belonging to them is not assignable by us.
    assert.deepEqual(await kb.taskSelection(actor('member-a'), sessionId), []);

    // Bounded: 32 is the cap.
    const many = Array.from({ length: 33 }, (_, index) => `kb-${index}`);
    await assert.rejects(kb.setTaskSelection(owner, sessionId, many), withCode('KB_TOO_LARGE'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('organization-scope bases: every member of the instance reads and writes them without any grant', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-orgscope-'));
  let ctx;
  try {
    ctx = await boot(root);
    const kb = ctx.workdshKnowledge;
    const owner = actor('owner-a');
    const admin = actor('admin-a');
    const member = actor('member-a');
    const orgBase = (who, title) => kb.createBase(who, title, ruleInput(), undefined, { scope: 'organization' });

    // 创建者被如实记进 ownerPrincipalId——scope 是共享的，归属不因此变空。
    const shared = await orgBase(owner, '科室库');
    assert.deepEqual(
      { scope: shared.owner.scope, ownerPrincipalId: shared.owner.ownerPrincipalId, organizationId: shared.owner.organizationId },
      { scope: 'organization', ownerPrincipalId: 'owner-a', organizationId: 'organization-a' },
    );
    const adminBase = await orgBase(admin, '管理科库');
    assert.equal(adminBase.owner.ownerPrincipalId, 'admin-a', 'the creator is recorded, not rewritten');
    assert.equal((await kb.createBase(owner, '我的库', ruleInput())).owner.scope, 'personal', 'the default scope stays personal');

    // 同组织成员无需任何 grant 就能看到、打开、写入组织库。
    const listed = (await kb.listBases(member)).map((base) => base.id);
    assert.ok(listed.includes(shared.id), 'the organization base is visible to every member');
    assert.ok(listed.includes(adminBase.id));
    assert.equal((await kb.getBase(member, shared.id)).id, shared.id);
    const written = await upload(ctx, member, shared.id, '成员上传.md', '# 成员上传', 'op-org-shared');
    assert.equal(written.kbId, shared.id);
    assert.equal((await kb.summarizeBases(member)).find((base) => base.id === shared.id)?.documentCount, 1);

    // 会话勾选走同一条可见性谓词。
    assert.deepEqual((await kb.setTaskSelection(member, 'session-org-1', [shared.id])).map((ref) => ref.kbId), [shared.id]);
    assert.deepEqual((await kb.taskSelection(member, 'session-org-1')).map((ref) => ref.kbId), [shared.id]);
    // personal 库同样全员可见：共享实例里没有「别人的库」这一档。
    const personal = await kb.createBase(owner, '私人库', ruleInput());
    assert.equal((await kb.getBase(member, personal.id)).id, personal.id);
    assert.ok((await kb.listBases(member)).some((base) => base.id === personal.id));

    // 组织边界仍然是响铃式拒绝，共享语义没有放开跨组织。
    await assert.rejects(kb.getBase(actor('owner-b', 'organization-b'), shared.id), withCode('KB_UNAUTHORIZED'));
    assert.deepEqual(await kb.listBases(actor('owner-b', 'organization-b')), []);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('listLibraryNodes proxies the injected library listing (v8 attach picker seam)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-libnodes-'));
  let ctx;
  try {
    ctx = await boot(root);
    const owner = actor('owner-a');
    const kb = ctx.workdshKnowledge;
    await ctx.workdshLibrary.importAsset(owner, { name: '可登记.md', bytes: enc('# 正文'), operationId: 'lib-op-nodes' });
    const nodes = await kb.listLibraryNodes(owner);
    assert.ok(nodes.some((node) => node.name === '可登记.md'), 'the caller library is visible to the picker');
    // Scope isolation: another principal lists their own (empty) space.
    assert.equal((await kb.listLibraryNodes(actor('member-a'))).length, 0);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('共享实例可见性：同组织每个成员都看到全部库，跨组织一律不可见', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-owner-bypass-'));
  let ctx;
  try {
    ctx = await boot(root);
    const kb = ctx.workdshKnowledge;
    const owner = actor('owner-a');
    const admin = actor('admin-a');
    const member = actor('member-a');

    const memberBase = await kb.createBase(member, '成员建的库', ruleInput());
    const adminBase = await kb.createBase(admin, '管理员建的库', ruleInput());

    // 不再分「自己的 / 别人的」——同一实例内三个人看到的是同一份集合。
    const expected = [memberBase.id, adminBase.id].sort();
    for (const who of [owner, admin, member]) {
      assert.deepEqual((await kb.listBases(who)).map((base) => base.id).sort(), expected, `${who.principalId} 看到同一份库集合`);
      assert.equal((await kb.getBase(who, memberBase.id)).id, memberBase.id);
      assert.equal((await kb.getBase(who, adminBase.id)).id, adminBase.id);
    }

    // 跨组织没有任何旁路：列表空，直达响铃。
    assert.deepEqual(await kb.listBases(actor('owner-b', 'organization-b')), []);
    await assert.rejects(kb.getBase(actor('owner-b', 'organization-b'), memberBase.id), withCode('KB_UNAUTHORIZED'));

    // 共享不是只读：成员可以写、可以归档别人建的库。
    const written = await upload(ctx, member, adminBase.id, '成员写入.md', '# x', 'op-shared-write');
    assert.equal(written.kbId, adminBase.id);
    assert.equal((await kb.archiveBase(admin, memberBase.id)).status, 'archived');
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('默认问答库（M2 优化二）：按主体持久化、跨会话一致、过期条目自动剔除，不与会话勾选互相覆盖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-default-'));
  let ctx;
  try {
    ctx = await boot(root);
    const kb = ctx.workdshKnowledge;
    const owner = actor('owner-a');
    const member = actor('member-a');
    const first = await kb.createBase(owner, '风险库', ruleInput());
    const second = await kb.createBase(owner, '制度库', ruleInput());

    // 初始为空；写入后读回同一组。
    assert.deepEqual(await kb.defaultSelection(owner), []);
    const written = await kb.setDefaultSelection(owner, [first.id, second.id]);
    assert.deepEqual(written.map((ref) => ref.kbId), [first.id, second.id]);
    assert.deepEqual((await kb.defaultSelection(owner)).map((ref) => ref.kbId), [first.id, second.id]);

    // 默认库没有会话：引用不带 sessionId，也不会污染会话勾选。
    assert.ok(written.every((ref) => ref.sessionId === undefined));
    assert.deepEqual(await kb.taskSelection(owner, 'session-x'), []);
    await kb.setTaskSelection(owner, 'session-x', [second.id]);
    assert.deepEqual((await kb.taskSelection(owner, 'session-x')).map((ref) => ref.kbId), [second.id]);
    assert.deepEqual((await kb.defaultSelection(owner)).map((ref) => ref.kbId), [first.id, second.id], '会话勾选不覆盖默认库');

    // 按主体隔离：另一个成员自己一份。
    assert.deepEqual(await kb.defaultSelection(member), []);
    await kb.setDefaultSelection(member, [first.id]);
    assert.deepEqual((await kb.defaultSelection(member)).map((ref) => ref.kbId), [first.id]);
    assert.equal((await kb.defaultSelection(owner)).length, 2);

    // 归档的库不回来（否则新对话会被带进一个只读库）。
    await kb.archiveBase(owner, second.id);
    assert.deepEqual((await kb.defaultSelection(owner)).map((ref) => ref.kbId), [first.id]);

    // 清除：空数组就是清除，而不是保留一条空记录。
    assert.deepEqual(await kb.setDefaultSelection(owner, []), []);
    assert.deepEqual(await kb.defaultSelection(owner), []);

    // 跨组织不可写（响铃式拒绝）。
    await assert.rejects(
      kb.setDefaultSelection(actor('owner-b', 'organization-b'), [first.id]),
      withCode('KB_UNAUTHORIZED'),
    );
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await cleanup(root);
  }
});
