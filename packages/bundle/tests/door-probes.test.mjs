import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply } from '../dist/probe.js';

function mountProbe(config) {
  const routes = new Map();
  const cleanups = [];
  apply({
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
    inject() {},
    systemPrompt: { section: () => () => {}, getSectionOrder: () => 0 },
    tools: { register: () => () => {} },
    effect(fn) {
      const stop = fn();
      if (typeof stop === 'function') cleanups.push(stop);
    },
  }, config);
  return { routes, dispose: () => cleanups.reverse().forEach(stop => stop()) };
}

async function importFreshDoor(tag) {
  const url = new URL(`../dist/client/harness/door.js?case=${tag}`, import.meta.url).href;
  return import(url);
}

test('probe reports frontDoor=false by default and frontDoor=true only when configured', async () => {
  const desktop = mountProbe();
  try {
    const route = desktop.routes.get('/api/workdsh-shell');
    assert.ok(route);
    assert.deepEqual(route.methods, ['GET']);
    const response = await route.fetch(new Request('http://127.0.0.1/api/workdsh-shell'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { frontDoor: false });
  } finally {
    desktop.dispose();
  }

  const web = mountProbe({ frontDoor: true });
  try {
    const response = await web.routes.get('/api/workdsh-shell').fetch(new Request('http://127.0.0.1/api/workdsh-shell'));
    assert.deepEqual(await response.json(), { frontDoor: true });
  } finally {
    web.dispose();
  }
});

test('door helper skips /whoami when frontDoor is false and shares one /whoami fetch when true', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = [];
    globalThis.fetch = async url => {
      calls.push(String(url));
      if (url === '/api/workdsh-shell') return Response.json({ frontDoor: false });
      throw new Error(`unexpected probe: ${url}`);
    };
    const desktopDoor = await importFreshDoor('desktop');
    assert.equal(await desktopDoor.hasFrontDoor(), false);
    assert.equal(await desktopDoor.readWhoami(), undefined);
    assert.deepEqual(calls, ['/api/workdsh-shell']);

    calls = [];
    globalThis.fetch = async url => {
      calls.push(String(url));
      if (url === '/api/workdsh-shell') return Response.json({ frontDoor: true });
      if (url === '/whoami') return Response.json({ member: { name: 'Alice', role: 'admin' }, workspaces: 'single' });
      throw new Error(`unexpected probe: ${url}`);
    };
    const webDoor = await importFreshDoor('web');
    const [a, b, present] = await Promise.all([webDoor.readWhoami(), webDoor.readWhoami(), webDoor.hasFrontDoor()]);
    assert.equal(present, true);
    assert.deepEqual(a, b);
    assert.equal(a?.workspaces, 'single');
    assert.deepEqual(calls, ['/api/workdsh-shell', '/whoami']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('door recovery redirects to /login on 401 after outage, reloads on bootId change, and reconnects when host recovers', async () => {
  const {
    evaluateDoorProbe,
    loginUrlForLocation,
    startDoorRecoveryWatcher,
  } = await import('../dist/client/harness/door-recovery.js');

  assert.equal(loginUrlForLocation({ pathname: '/', search: '' }), '/login');
  assert.equal(loginUrlForLocation({ pathname: '/login', search: '?next=/x' }), '/login');
  assert.equal(loginUrlForLocation({ pathname: '/', search: '?view=assets' }), '/login?next=%2F%3Fview%3Dassets');

  // 1. Outage (502 / network) waits without redirecting
  assert.deepEqual(
    evaluateDoorProbe({ kind: 'network-error' }, {
      initialBootId: 'boot-1',
      connectionState: 'connecting',
      sawOutage: false,
      loginUrl: '/login',
      lastReconnectAt: 0,
      now: 1000,
    }),
    { action: 'wait', markOutage: true },
  );
  assert.deepEqual(
    evaluateDoorProbe({ kind: 'response', status: 502 }, {
      initialBootId: 'boot-1',
      connectionState: 'connecting',
      sawOutage: false,
      loginUrl: '/login',
      lastReconnectAt: 0,
      now: 1000,
    }),
    { action: 'wait', markOutage: true },
  );

  // 2. 401 after front-door restart redirects straight to login
  assert.deepEqual(
    evaluateDoorProbe({ kind: 'response', status: 401, body: { error: 'not-signed-in' } }, {
      initialBootId: 'boot-1',
      connectionState: 'connecting',
      sawOutage: true,
      loginUrl: '/login?next=%2Fc%2F123',
      lastReconnectAt: 0,
      now: 2000,
    }),
    { action: 'redirect', url: '/login?next=%2Fc%2F123' },
  );

  // 3. 200 with changed bootId triggers full reload for fresh client bundles
  assert.deepEqual(
    evaluateDoorProbe({ kind: 'response', status: 200, body: { bootId: 'boot-2' } }, {
      initialBootId: 'boot-1',
      connectionState: 'connecting',
      sawOutage: true,
      loginUrl: '/login',
      lastReconnectAt: 0,
      now: 2000,
    }),
    { action: 'reload' },
  );

  // 4. 200 with same bootId after outage or ready host triggers reconnect (with cooldown)
  assert.deepEqual(
    evaluateDoorProbe({ kind: 'response', status: 200, body: { bootId: 'boot-1', hosts: [{ member: 'alice', ready: true }] } }, {
      initialBootId: 'boot-1',
      memberId: 'alice',
      connectionState: 'connecting',
      sawOutage: false,
      loginUrl: '/login',
      lastReconnectAt: 0,
      now: 20_000,
    }),
    { action: 'reconnect' },
  );
  assert.deepEqual(
    evaluateDoorProbe({ kind: 'response', status: 200, body: { bootId: 'boot-1', hosts: [{ member: 'alice', ready: true }] } }, {
      initialBootId: 'boot-1',
      memberId: 'alice',
      connectionState: 'connecting',
      sawOutage: false,
      loginUrl: '/login',
      lastReconnectAt: 15_000,
      now: 20_000,
    }),
    { action: 'wait' },
  );

  // 5. End-to-end watcher: connected -> connecting -> 502 -> 401 => navigate('/login?next=...')
  let state = 'connected';
  const listeners = new Set();
  let reconnectCalls = 0;
  const fakeConnection = {
    state: {
      getSnapshot: () => state,
      subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    },
    reconnect: () => { reconnectCalls += 1; },
  };
  const setState = next => { state = next; for (const fn of listeners) fn(); };

  let probeIndex = 0;
  const navigated = [];
  const stop = startDoorRecoveryWatcher(fakeConnection, { bootId: 'boot-1', memberId: 'alice' }, {
    fetchImpl: async () => {
      probeIndex += 1;
      if (probeIndex === 1) return new Response('', { status: 502 });
      return Response.json({ error: 'not-signed-in', bootId: 'boot-2' }, { status: 401 });
    },
    navigate: url => navigated.push(url),
    reload: () => navigated.push('RELOAD'),
    currentLocation: () => ({ pathname: '/chat', search: '?s=1' }),
    initialDelayMs: 10,
    probeIntervalMs: 15,
  });
  try {
    setState('connecting');
    await new Promise(resolve => setTimeout(resolve, 90));
    assert.deepEqual(navigated, ['/login?next=%2Fchat%3Fs%3D1']);
    assert.equal(reconnectCalls, 0);
  } finally {
    stop();
  }
});
