import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TEMPLATES,
  OPTIONAL_DEFAULT_TEMPLATE_IDS,
  activeDefaultTemplates,
  isDefaultTemplateEnabled,
  parseEnabledOptionalExperts,
} from '../dist/domain/templates.js';

test('vendor-specific default expert templates stay disabled by default while generic advisors remain active', () => {
  const empty = parseEnabledOptionalExperts('');
  const active = activeDefaultTemplates(empty).map(t => t.id);
  assert.deepEqual(active, [
    'requirement-analysis-advisor',
    'document-review-advisor',
    'work-retrospective-advisor',
  ]);
  for (const id of OPTIONAL_DEFAULT_TEMPLATE_IDS) {
    assert.equal(isDefaultTemplateEnabled(id, empty), false);
    assert.equal(active.includes(id), false);
  }
});

test('explicit WORKDSH_ENABLED_OPTIONAL_EXPERTS enables listed vendor default templates', () => {
  const enabled = parseEnabledOptionalExperts(
    'changqingyun-product-advisor, expense-reimbursement-advisor, changqingyun-container-advisor',
  );
  const active = activeDefaultTemplates(enabled).map(t => t.id);
  assert.equal(active.length, DEFAULT_TEMPLATES.length);
  for (const id of OPTIONAL_DEFAULT_TEMPLATE_IDS) {
    assert.equal(isDefaultTemplateEnabled(id, enabled), true);
  }
});
