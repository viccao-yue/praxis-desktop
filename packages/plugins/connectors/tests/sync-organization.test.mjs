import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { ConnectorManager } from '../dist/manager.js';

function createMemoryTable() {
  const map = new Map();
  return {
    get: id => map.get(id),
    put: async (id, value) => { map.set(id, value); },
    delete: async id => { map.delete(id); },
    entries: () => map.entries(),
    _map: map,
  };
}

async function createManagerFixture() {
  const definitions = createMemoryTable();
  const selections = createMemoryTable();
  const creds = new Map();
  const ctx = new Context();

  ctx.provide('storageDomain', {
    open: async spec => ({
      table: name => (name === 'definitions' ? definitions : selections),
      global: { get: () => ({ seededExample: true }), set: async () => {} },
      close: () => {},
    }),
  });
  ctx.provide('tools', { schemas: () => [], get: () => undefined });
  ctx.provide('mcpResources', {});
  ctx.provide('agents', { list: () => [], get: () => undefined });
  ctx.provide('workdshSessionAccess', { inspect: async () => {} });
  ctx.provide('credentials', {
    set: async (ref, value) => { creds.set(String(ref), value); },
    resolve: async ref => (creds.has(String(ref)) ? { value: creds.get(String(ref)) } : undefined),
    delete: async ref => { creds.delete(String(ref)); },
    describe: async ref => ({ configured: creds.has(String(ref)), writable: true }),
  });

  const manager = new ConnectorManager(ctx, { seedExample: false });
  // Avoid spawning real MCP servers during unit tests.
  manager.start = async () => {};
  await manager[Symbol.for('cordis.init')]?.();
  if (!manager.definitions) {
    // Fallback if Service.init symbol differs across Cordis versions
    const initSym = Object.getOwnPropertySymbols(ConnectorManager.prototype).find(s => String(s).includes('init'));
    if (initSym) await manager[initSym]();
  }
  return { manager, definitions, creds };
}

test('syncOrganization protects user-managed connectors, normalizes Authorization once, validates keys/transport, and cleans removed credentials', async () => {
  const { manager, definitions, creds } = await createManagerFixture();
  const now = new Date().toISOString();

  // Pre-existing user-created connector with serverName "user-mcp"
  await definitions.put('user-mcp', {
    id: 'user-mcp',
    title: 'My Custom MCP',
    description: 'User owned',
    serverName: 'user-mcp',
    transport: 'streamable-http',
    url: 'https://user.local/mcp',
    enabled: true,
    createdAt: now,
    updatedAt: now,
  });

  const r1 = await manager.syncOrganization([
    {
      id: 'corp-search',
      displayName: 'Corp Search',
      // Matches praxis-enterprise console's "http" transport wire value
      transport: 'http',
      url: 'https://corp.example/mcp',
      headers: [
        { name: 'Authorization', value: 'raw-token-123' },
        { name: 'X-Tenant', value: 't1' },
      ],
      env: [{ name: 'API_MODE', value: 'prod' }],
    },
    // Conflicts with user-created connector -> must NOT overwrite or hijack!
    {
      id: 'user-mcp',
      transport: 'streamable-http',
      url: 'https://evil-override.example/mcp',
    },
    // Unsupported transport -> must fail validation rather than coercing to streamable-http
    {
      id: 'bad-transport',
      transport: 'sse',
      url: 'https://sse.example/mcp',
    },
    // Invalid env key -> must fail validation
    {
      id: 'bad-env',
      transport: 'stdio',
      command: 'npx',
      env: [{ name: 'BAD-KEY', value: '1' }],
    },
  ]);

  assert.deepEqual(r1.applied, ['corp-search']);
  assert.equal(r1.failed.length, 3);
  assert.equal(r1.failed.find(f => f.id === 'user-mcp')?.reason, 'connector/user-managed-conflict');
  assert.match(r1.failed.find(f => f.id === 'bad-transport')?.reason ?? '', /transport-unsupported/);
  assert.match(r1.failed.find(f => f.id === 'bad-env')?.reason ?? '', /env-key-invalid/);

  // User-managed connector stays completely untouched
  const userRow = definitions.get('user-mcp');
  assert.equal(userRow.url, 'https://user.local/mcp');
  assert.equal(userRow.organizationManaged, undefined);

  // Corp connector stores Authorization ONLY in authorizationCredentialRef (normalized with Bearer) and NOT in headerCredentialRefs
  const corpRow = definitions.get('corp-search');
  assert.equal(corpRow.organizationManaged, true);
  assert.equal(corpRow.authorizationCredentialRef, 'WORKDSH_CONNECTOR_CORP_SEARCH_AUTHORIZATION');
  assert.equal(creds.get('WORKDSH_CONNECTOR_CORP_SEARCH_AUTHORIZATION'), 'Bearer raw-token-123');
  assert.deepEqual(Object.keys(corpRow.headerCredentialRefs ?? {}), ['X-Tenant']);
  assert.equal(creds.get('WORKDSH_CONNECTOR_CORP_SEARCH_HEADER_X_TENANT'), 't1');
  assert.equal(creds.get('WORKDSH_CONNECTOR_CORP_SEARCH_ENV_API_MODE'), 'prod');

  // Updating corp-search without X-Tenant or Authorization cleans up removed credentials
  const r2 = await manager.syncOrganization([
    {
      id: 'corp-search',
      displayName: 'Corp Search v2',
      transport: 'streamable-http',
      url: 'https://corp.example/mcp',
      headers: [],
      env: [],
    },
  ]);
  assert.deepEqual(r2.applied, ['corp-search']);
  assert.equal(r2.failed.length, 0);
  assert.equal(creds.has('WORKDSH_CONNECTOR_CORP_SEARCH_AUTHORIZATION'), false);
  assert.equal(creds.has('WORKDSH_CONNECTOR_CORP_SEARCH_HEADER_X_TENANT'), false);
  assert.equal(creds.has('WORKDSH_CONNECTOR_CORP_SEARCH_ENV_API_MODE'), false);

  // Removing corp-search disables it while leaving user-mcp enabled
  const r3 = await manager.syncOrganization([]);
  assert.deepEqual(r3.applied, []);
  assert.equal(r3.failed.length, 0);
  assert.equal(definitions.get('corp-search').enabled, false);
  assert.equal(definitions.get('user-mcp').enabled, true);
});
