// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
/**
 * 单人模式（治理栈可选化）测试：不装底座（无 workdshIdentity / workdshAccess /
 * workdshAudit）时 knowledge + library 完整激活，固定本地 actor 即装即用。
 * 对外 MCP（ADR-0039）：端点要求账号级令牌提供方——缺失时注册响亮失败；
 * 装上后令牌即账号身份，mcp.token.rotate 经官方 flow 回明文，2026-11-18 修订后
 * mcp.token.reveal 可从密文副本再取本人明文。
 * design: docs/design/governance-optional-single-user.md §5/§8 + ADR-0039。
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
import { CredentialProvider } from '@deepseek-ai/dsh-credentials';
import { AuthorizationService } from '@deepseek-ai/dsh-authorization';
import WebServer from '@deepseek-ai/dsh-host-webserver';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LibraryManager } from '../../library/dist/index.js';
import { KnowledgeManager } from '../dist/index.js';
import { registerKnowledgeMcpEndpoint, MCP_TOOL_NAMES, registerKnowledgeConnection, knowledgeManagementPath } from '../dist/index.js';

/**
 * 删除测试临时目录，容忍在途摄取。
 *
 * 上传后的摄取是 fire-and-forget 的，dispose 之后仍可能有 chunk 正落盘；
 * 直接 rm 会偶发 ENOTEMPTY 并让一个本来通过的测试变红。这里用官方 maxRetries。
 */
const cleanup = (root) => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });


/** In-memory credentials（kb-mcp.test.mjs 同款形状，含 record 通知——flow commit 校验依赖它）。 */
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

test('single-user: 无底座时 knowledge + library 完整激活，固定 actor 落库，授权面板返回单人诊断', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-single-'));
  const ctx = await bootBase(root);
  try {
    assert.ok(ctx.workdshKnowledge, 'knowledge 服务在无底座时仍被提供');
    const manager = ctx.workdshKnowledge;
    assert.equal(manager.mode, 'single-user', '装配期探测判 single-user');

    // 固定 actor：local-owner/local（母方案 §5 表）。
    const actor = await manager.governance.resolveActor({ sessionId: 'session-x' });
    assert.equal(actor.principalId, 'local-owner');
    assert.equal(actor.organizationId, 'local');
    assert.equal(actor.resolvedBy, 'single-user-fallback');

    // 建库/列库走通；授权全 allow、审计跳过（本地日志）。
    const created = await ctx.workdshKnowledge.createBase(actor, '单人建库');
    assert.equal(created.status, 'active');
    const page = await ctx.workdshKnowledge.listBases(actor);
    assert.ok(page.some((base) => base.id === created.id), '建库后可见（固定 actor 归属）');

    // grant 能力面缺席：面板/落 grant 跳过而非报错。
    assert.equal(manager.governance.grants(), undefined, 'single-user 无 grant 能力面');
    // 组织角色恒为 owner：组织库创建门放行。
    const membership = manager.governance.membership(actor.organizationId, actor.principalId);
    assert.equal(membership.role, 'owner');

    // remote：bases.list 带 mode + 受信 principalId；grants.list 返回单人诊断。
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
    const grants = await call('grants.list', { kb_id: created.id });
    assert.equal(grants.status, 200);
    assert.equal(grants.body.value.manageable, false, '单人模式授权面板隐藏');
    assert.match(grants.body.value.diagnostic, /单人模式/);
    assert.equal((await call('grants.put', { kb_id: created.id, subject_principal_id: 'other', actions: ['read'] })).body.error.code, 'kb/grants-single-user');

    // actor 伪造：请求携带他主体字段不改变服务端归属（payload 无 actor 通道，
    // 服务端固定 actor——用 listBases 的受信 principalId 佐证）。
    assert.equal((await call('bases.list')).body.value.principalId, 'local-owner');

    // 2026-11-18 用户定案：单人版免令牌——状态端点回「无需令牌」诊断（不伪装成空）。
    const status = await call('mcp.token.status');
    assert.equal(status.status, 200);
    assert.equal(status.body.value.applicable, false);
    assert.equal(status.body.value.mode, 'single-user');
    assert.match(status.body.value.diagnostic, /无需令牌/);
    assert.equal(status.body.value.endpoint, 'http://host/knowledge/mcp');
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('single-user MCP: 免令牌——注册成功，无 Bearer 直连可用（2026-11-18 用户定案）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-single-mcp-'));
  const ctx = await bootBase(root);
  try {
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
    assert.equal(ctx.workdshKnowledge.mode, 'single-user');
    // 旧实现（ADR-0039 全模式 Bearer）在无令牌提供方时注册响亮失败；2026-11-18
    // 用户定案改为单人版免令牌：注册成功，本机回环直连，固定本地 actor。
    registerKnowledgeMcpEndpoint(ctx);
    const origin = `http://127.0.0.1:${ctx.webServer.port}`;
    const client = new Client({ name: 'kb-su-open', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/knowledge/mcp`)));
    const tools = await client.listTools();
    assert.deepEqual([...tools.tools.map((tool) => tool.name)].sort(), [...MCP_TOOL_NAMES].sort(), '免令牌直连工具面与 governed 一致');
    const created = await client.callTool({ name: 'kb_create', arguments: { title: '单人免令牌建库' } });
    const base = JSON.parse(created.content[0].text);
    const owned = await ctx.workdshKnowledge.listBases(await ctx.workdshKnowledge.governance.resolveActor());
    assert.ok(owned.some((item) => item.id === base.kb_id), '建库归属单人锚点 actor');
    await client.close();
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

test('single-user MCP: 令牌端点报告「无需令牌」，rotate/revoke 明确拒绝（2026-11-18 用户定案）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-kb-single-mcp2-'));
  const ctx = await bootBase(root);
  try {
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
    const manager = ctx.workdshKnowledge;
    assert.equal(manager.mode, 'single-user');
    registerKnowledgeMcpEndpoint(ctx);
    const origin = `http://127.0.0.1:${ctx.webServer.port}`;

    const routes = new Map();
    ctx.provide('connection', { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path); } } });
    registerKnowledgeConnection(ctx);
    const route = routes.get(knowledgeManagementPath);
    const call = async (endpoint, payload = {}) => {
      const response = await route.fetch(new Request(`${origin}${knowledgeManagementPath}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint, payload }),
      }));
      return { status: response.status, body: await response.json() };
    };

    const status = await call('mcp.token.status');
    assert.equal(status.body.value.applicable, false);
    assert.equal(status.body.value.mode, 'single-user');
    assert.match(status.body.value.diagnostic, /无需令牌/);
    // 2026-11-18 内网修订：主机部分取本机内网 IPv4（无网卡回 127.0.0.1），端口一致。
    assert.match(status.body.value.endpoint, new RegExp(`^http://[^:]+:${ctx.webServer.port}/knowledge/mcp$`));

    const rotate = await call('mcp.token.rotate');
    assert.equal(rotate.status, 400);
    assert.equal(rotate.body.error.code, 'KB_MCP_TOKEN_FAILED');
    assert.match(rotate.body.error.message, /无需生成令牌/);

    const revealed = await call('mcp.token.reveal');
    assert.equal(revealed.body.value.token, undefined, '单人版无令牌可取');

    const revoked = await call('mcp.token.revoke');
    assert.equal(revoked.status, 400);
    assert.match(revoked.body.error.message, /无需吊销/);
  } finally {
    await ctx.fiber.dispose();
    await cleanup(root);
  }
});

// 旧用例「装上账号级令牌提供方后可用；rotate 一次性回明文；吊销立即生效」随
// 2026-11-18 用户定案移除：单人版免令牌（mode 决定鉴权），令牌签发/吊销是
// governed（团队版）能力，由 kb-mcp.test.mjs / kb-client.test.mjs 覆盖。
