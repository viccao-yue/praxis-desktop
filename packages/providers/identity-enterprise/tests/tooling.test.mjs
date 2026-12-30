import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOrganizationTooling, skillDocument, skillNameOf, syncDesktopTooling } from '../dist/desktop-tooling.js';

test('organization skill bodies without frontmatter become installable SKILL.md documents', () => {
  assert.equal(skillNameOf('Code_Review'), 'code-review');
  const wrapped = skillDocument({ id: 'code-review', displayName: '代码审查', body: '# 代码审查\n先给结论。' });
  assert.equal(wrapped.name, 'code-review');
  assert.match(wrapped.document, /^---\nname: code-review\n/);
  assert.match(wrapped.document, /description: "代码审查"/);
  assert.match(wrapped.document, /先给结论。/);
  const kept = skillDocument({ id: 'code-review', body: '---\nname: code-review\ndescription: keep\n---\n\nbody\n' });
  assert.equal(kept.document.startsWith('---\nname: code-review\n'), true);
});

test('member tooling payload requires a fingerprint and delivered lists', () => {
  const parsed = parseOrganizationTooling({
    fingerprint: 'abc',
    pluginRevision: 3,
    mcps: [{ id: 'filesystem' }],
    skills: [{ id: 'code-review' }],
    plugins: [{ id: 'dsh-comfyui', source: 'bundled', packageName: 'dsh-comfyui' }],
  });
  assert.equal(parsed.fingerprint, 'abc');
  assert.equal(parsed.mcps[0].id, 'filesystem');
  assert.throws(() => parseOrganizationTooling({ mcps: [], skills: [] }), /invalid/);
});

test('syncDesktopTooling skips unchanged fingerprints, retries on partial failure, and never disables a working skill on transient update error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workdsh-tooling-'));
  const stateFile = join(dir, 'enterprise-tooling.json');
  try {
    const store = new Map();
    let failSkillUpdate = false;
    let mcpCalls = 0;
    const skills = {
      async detail(name) { return store.get(name); },
      async saveDraft({ name, document }) {
        return { id: `draft-${name}`, revision: 'rev-1', name, document };
      },
      async publishDraft(id) {
        const name = id.replace(/^draft-/, '');
        store.set(name, { revision: 'rev-1', state: 'enabled', document: 'initial' });
      },
      async update({ name, document }) {
        if (failSkillUpdate) throw new Error('disk-busy');
        store.set(name, { revision: 'rev-2', state: 'enabled', document });
      },
      async setEnabled(name, enabled) {
        const cur = store.get(name);
        if (cur) store.set(name, { ...cur, state: enabled ? 'enabled' : 'disabled' });
      },
    };

    let currentPayload = {
      fingerprint: 'fp-1',
      mcps: [{ id: 'org-mcp', transport: 'streamable-http', url: 'https://mcp.example/mcp' }],
      skills: [{ id: 'code-review', body: '# review v1' }],
    };
    const authority = { async tooling() { return currentPayload; } };
    const connectors = {
      async syncOrganization(servers) {
        mcpCalls++;
        return { applied: servers.map(s => s.id), failed: [] };
      },
    };

    // 1. Initial sync succeeds and records fp-1.
    const r1 = await syncDesktopTooling(authority, connectors, skills, stateFile);
    assert.equal(r1.skipped, false);
    assert.equal(r1.partial, false);
    assert.equal(mcpCalls, 1);
    assert.equal(store.get('code-review').state, 'enabled');

    // 2. Same fingerprint is skipped with zero side effects.
    const r2 = await syncDesktopTooling(authority, connectors, skills, stateFile);
    assert.equal(r2.skipped, true);
    assert.equal(mcpCalls, 1);

    // 3. New fingerprint with transient skill update error: does NOT disable code-review and does NOT advance fingerprint.
    failSkillUpdate = true;
    currentPayload = {
      fingerprint: 'fp-2',
      mcps: [{ id: 'org-mcp', transport: 'streamable-http', url: 'https://mcp.example/mcp' }],
      skills: [{ id: 'code-review', body: '# review v2' }],
    };
    const r3 = await syncDesktopTooling(authority, connectors, skills, stateFile);
    assert.equal(r3.partial, true);
    assert.equal(r3.failedSkills.length, 1);
    assert.equal(store.get('code-review').state, 'enabled');
    const savedAfterFail = JSON.parse(await readFile(stateFile, 'utf8'));
    assert.equal(savedAfterFail.fingerprint, 'fp-1');

    // 4. Next poll retries automatically and advances fingerprint to fp-2.
    failSkillUpdate = false;
    const r4 = await syncDesktopTooling(authority, connectors, skills, stateFile);
    assert.equal(r4.skipped, false);
    assert.equal(r4.partial, false);
    const savedAfterRetry = JSON.parse(await readFile(stateFile, 'utf8'));
    assert.equal(savedAfterRetry.fingerprint, 'fp-2');

    // 5. Removing skill disables it cleanly.
    currentPayload = { fingerprint: 'fp-3', mcps: [], skills: [] };
    const r5 = await syncDesktopTooling(authority, connectors, skills, stateFile);
    assert.equal(r5.partial, false);
    assert.equal(store.get('code-review').state, 'disabled');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
