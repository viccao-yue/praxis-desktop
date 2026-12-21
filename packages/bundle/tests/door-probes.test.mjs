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
