import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOrganizationTooling, skillDocument, skillNameOf } from '../dist/desktop-tooling.js';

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
  const parsed = parseOrganizationTooling({ fingerprint: 'abc', mcps: [{ id: 'filesystem' }], skills: [{ id: 'code-review' }] });
  assert.equal(parsed.fingerprint, 'abc');
  assert.equal(parsed.mcps[0].id, 'filesystem');
  assert.throws(() => parseOrganizationTooling({ mcps: [], skills: [] }), /invalid/);
});
