import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPTIONAL_BUNDLED_SKILLS,
  isBundledSkillEnabled,
  parseEnabledOptionalSkills,
} from '../dist/index.js';
import { professionalAuthoringSkills } from '../dist/authoring/professional.js';

test('optional bundled skills are disabled by default while generic authoring skills stay enabled', () => {
  const empty = parseEnabledOptionalSkills('');
  for (const name of OPTIONAL_BUNDLED_SKILLS) {
    assert.equal(isBundledSkillEnabled(name, empty), false, `${name} must stay off by default`);
  }
  for (const skill of professionalAuthoringSkills) {
    if (OPTIONAL_BUNDLED_SKILLS.has(skill.name)) continue;
    assert.equal(isBundledSkillEnabled(skill.name, empty), true, `generic skill ${skill.name} must stay enabled`);
  }
  assert.equal(isBundledSkillEnabled('workdsh-word-design', empty), true);
  assert.equal(isBundledSkillEnabled('workdsh-excel-design', empty), true);
});

test('explicit WORKDSH_ENABLED_OPTIONAL_SKILLS enables only the listed optional skills', () => {
  const enabled = parseEnabledOptionalSkills(' libtv-skill , changqingyun-product-intro ');
  assert.equal(isBundledSkillEnabled('libtv-skill', enabled), true);
  assert.equal(isBundledSkillEnabled('changqingyun-product-intro', enabled), true);
  assert.equal(isBundledSkillEnabled('kubercon-deploy', enabled), false);
  assert.equal(isBundledSkillEnabled('expense-invoices', enabled), false);
});
