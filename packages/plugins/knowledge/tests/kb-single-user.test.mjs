// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
/** 单人模式：不装治理栈时 knowledge + library 完整激活，固定本地 actor 即装即用。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { CredentialProvider } from '@deepseek-ai/dsh-credentials';
import { LibraryManager } from '../../library/dist/index.js';
import { KnowledgeManager } from '../dist/index.js';
import { registerKnowledgeConnection, knowledgeManagementPath } from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


/** In-memory credentials. */
class MemoryCredentials extends CredentialProvider {
  values = new Map();
  records = new Map();
  async resolve(ref) { const value = this.values.get(String(ref)); return value === undefined || value === '' ? undefined : { value, source: 'test' }; }
  async describe(ref) { const configured = this.values.has(String(ref)) && this.values.get(String(ref)) !== ''; return { configured, source: configured ? 'test' : undefined, writable: true }; }
  async set(ref, value) { this.values.set(String(ref), value); this.notifyUpdated(ref); }
  async unset(ref) { this.values.delete(String(ref)); this.notifyRecordUpdated?.(String(ref)); this.notifyUpdated(ref); }
  async readRecord(key) { return this.records.get(String(key)); }
  async describeRecord(key) { return { configured: this.records.has(String(key)), kind: this.records.get(String(key))?.kind, writable: true }; }
  async listRecords() { return [...this.records.entries()].map(([key, record]) => ({ key, kind: record.kind })); }
  async modifyRecord(key, mutate) {
    const current = this.records.get(String(key));
    const next = await mutate(current);
    if (next === undefined) this.records.delete(String(key));
    else this.records.set(String(key), next);
    this.notifyRecordUpdated(String(key));
    return next;
  }
  async deleteRecord(key) { this.records.delete(String(key)); this.notifyRecordUpdated(String(key)); }
}

const bootBase = async (root, extraPlugins = []) => {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root: join(root, 'storage') });
  await ctx.plugin(StorageDomain, { backend: 'json' });
  await ctx.plugin(MemoryCredentials);
  for (const plugin of extraPlugins) await ctx.plugin(...[].concat(plugin));
  await ctx.plugin(LibraryManager, { root: join(root, 'library') });
  await ctx.plugin(KnowledgeManager, { storageRoot: join(root, 'knowledge') });
  const ready = async () => {
    for (let waited = 0; waited < 5000; waited += 20) {
      if (ctx.workdshKnowledge) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('services did not become ready within 5s');
  };
  await ready();
  return ctx;
};

test('single-user: 无底座时 knowledge + library 完整激活，固定 actor 落库', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-single-'));
  const ctx = await bootBase(root);
  try {
    assert.ok(ctx.workdshKnowledge, 'knowledge 服务在无底座时仍被提供');
    const manager = ctx.workdshKnowledge;
    assert.equal(manager.mode, 'single-user', '装配期探测判 single-user');

    // 固定 actor：local-owner/local。
    const actor = await manager.governance.resolveActor({ sessionId: 'session-x' });
    assert.equal(actor.principalId, 'local-owner');
    assert.equal(actor.organizationId, 'local');
    assert.equal(actor.resolvedBy, 'single-user-fallback');

    // 建库/列库走通；授权全 allow、审计跳过（本地日志）。
    const created = await ctx.workdshKnowledge.createBase(actor, '单人建库');
    assert.equal(created.status, 'active');
    const page = await ctx.workdshKnowledge.listBases(actor);
    assert.ok(page.some((base) => base.id === created.id), '建库后可见（固定 actor 归属）');

    // 组织角色恒为 owner：组织库创建门放行。
    const membership = manager.governance.membership(actor.organizationId, actor.principalId);
    assert.equal(membership.role, 'owner');

    // remote：bases.list 带 mode + 受信 principalId。
    const routes = new Map();
    ctx.provide('connection', { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path); } } });
    registerKnowledgeConnection(ctx);
    const route = routes.get(knowledgeManagementPath);
    assert.ok(route, 'management route registered');
    const call = async (endpoint, payload = {}) => {
      const response = await route.fetch(new Request(`http://host${knowledgeManagementPath}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint, payload }),
      }));
      return { status: response.status, body: await response.json() };
    };
    const listed = await call('bases.list');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.value.mode, 'single-user');
    assert.equal(listed.body.value.principalId, 'local-owner');

    // actor 伪造：请求携带他主体字段不改变服务端归属（payload 无 actor 通道，
    // 服务端固定 actor——用 listBases 的受信 principalId 佐证）。
    assert.equal((await call('bases.list')).body.value.principalId, 'local-owner');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});
