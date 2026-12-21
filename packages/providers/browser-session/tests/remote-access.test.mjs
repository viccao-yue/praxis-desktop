import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerBrowserSessionConnection } from '../dist/remote.js';

function mountRemote(getProfile) {
  let route;
  const cleanups = [];
  registerBrowserSessionConnection({
    connection: { fetch: { register(value) { route = value; return () => { route = undefined; }; } } },
    workdshIdentity: { profile: getProfile },
    workdshBrowserSession: { available: () => false },
    agents: { get: () => undefined },
    effect(fn) {
      const stop = fn();
      if (typeof stop === 'function') cleanups.push(stop);
    },
  });
  return { route, dispose: () => cleanups.reverse().forEach(stop => stop()) };
}

test('GET reports browser availability without 403 while POST keeps identity enforcement', async () => {
  let profile = {
    principalId: 'owner',
    organization: { id: 'org-1', kind: 'personal' },
    membership: { principalId: 'owner', organizationId: 'org-1', state: 'active' },
  };
  const remote = mountRemote(() => profile);
  try {
    assert.deepEqual(remote.route.methods, ['GET', 'POST']);
    let res = await remote.route.fetch(new Request('http://127.0.0.1/api/workdsh-browser-session', { method: 'GET' }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { available: true });

    for (const next of [
      () => ({ ...profile, organization: { id: 'org-1', kind: 'team' } }),
      () => ({ ...profile, organization: { id: 'org-1', kind: 'shared' } }),
      () => ({ ...profile, membership: { ...profile.membership, state: 'suspended' } }),
      () => { throw new Error('not initialized'); },
    ]) {
      profile = {
        principalId: 'owner',
        organization: { id: 'org-1', kind: 'personal' },
        membership: { principalId: 'owner', organizationId: 'org-1', state: 'active' },
      };
      const target = mountRemote(next);
      try {
        res = await target.route.fetch(new Request('http://127.0.0.1/api/workdsh-browser-session', { method: 'GET' }));
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { available: false });
        const denied = await target.route.fetch(new Request('http://127.0.0.1/api/workdsh-browser-session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 's1', operation: 'status' }),
        }));
        assert.equal(denied.status, 403);
      } finally {
        target.dispose();
      }
    }
  } finally {
    remote.dispose();
  }
});
