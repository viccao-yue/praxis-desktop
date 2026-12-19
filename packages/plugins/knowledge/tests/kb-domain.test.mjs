// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMISSION_REJECTION_CODES,
  KNOWLEDGE_RESOURCE_DOMAIN,
  KB_ERROR_CODES,
  KB_TRANSITIONS,
  KbError,
  actionAccess,
  assertActorContext,
  assertSameOrganization,
  isAdmissionRejection,
  isIngestTerminal,
  isKbErrorCode,
  mapConversionFailure,
  ActorContextError,
} from '../dist/index.js';

const actor = { principalId: 'user-a', organizationId: 'org-a', requestId: 'r-a', resolvedBy: 'test' };
const sameOrgOwner = { organizationId: 'org-a', ownerPrincipalId: 'user-b', scope: 'personal' };
const otherOrgOwner = { organizationId: 'org-b', ownerPrincipalId: 'user-b', scope: 'personal' };

test('KbError carries a stable code and details and mirrors the contract code union', () => {
  const error = new KbError('KB_NOT_FOUND', '未找到知识库。', { kbId: 'kb-1' });
  assert.equal(error.name, 'KbError');
  assert.equal(error.code, 'KB_NOT_FOUND');
  assert.equal(error.message, '未找到知识库。');
  assert.deepEqual(error.details, { kbId: 'kb-1' });
  assert.equal(KB_ERROR_CODES.length, 18);
  assert.ok(isKbErrorCode('KB_DUPLICATE'));
  assert.ok(isKbErrorCode('KB_NAME_CONFLICT'), 'M2ex 的同级重名码在镜像里');
  assert.ok(isKbErrorCode('KB_FOLDER_CYCLE'), 'M2ex 的文件夹成环码在镜像里');
  assert.ok(isKbErrorCode('KB_INGEST_ACTIVE'), 'the v8 removal-conflict code is part of the mirrored union');
  assert.ok(isKbErrorCode('KB_LIBRARY_REQUIRED'), 'the library-optional code is part of the mirrored union (2026-11-05)');
  assert.ok(isKbErrorCode('KB_ORIGINAL_MISSING'), 'the M2 original-download code is part of the mirrored union');
  assert.ok(!isKbErrorCode('KB_NOPE'));
  assert.equal(KNOWLEDGE_RESOURCE_DOMAIN, 'workdsh-knowledge');
});

test('the ingest state machine only follows pending→parsing→indexing→ready with fail/retry/rebuild edges', () => {
  assert.deepEqual([...KB_TRANSITIONS.pending], ['parsing', 'failed']);
  assert.deepEqual([...KB_TRANSITIONS.parsing], ['indexing', 'failed']);
  assert.deepEqual([...KB_TRANSITIONS.indexing], ['ready', 'failed']);
  assert.deepEqual([...KB_TRANSITIONS.ready], ['pending'], 'ready re-enters only through the KB-05 explicit rebuild (retry)');
  assert.deepEqual([...KB_TRANSITIONS.failed], ['pending'], 'failed only re-enters through retry');
  assert.ok(Object.isFrozen(KB_TRANSITIONS));
  for (const edges of Object.values(KB_TRANSITIONS)) assert.ok(Object.isFrozen(edges));
  assert.ok(isIngestTerminal('ready') && isIngestTerminal('failed'));
  assert.ok(!isIngestTerminal('indexing'));
  assert.ok(isAdmissionRejection('KB_FORMAT_REJECTED') && isAdmissionRejection('KB_DUPLICATE'));
  assert.ok(!isAdmissionRejection('KB_PARSE_FAILED'), 'parse failures consume attempts');
  assert.deepEqual([...ADMISSION_REJECTION_CODES].sort(), ['KB_DUPLICATE', 'KB_FORMAT_REJECTED', 'KB_METADATA_MISSING', 'KB_NAME_INVALID', 'KB_TOO_LARGE']);
});

test('actionAccess maps manage/edit/read per operation（三级权限：检索问答归 read）', () => {
  assert.equal(actionAccess('knowledge.updateRule'), 'manage');
  assert.equal(actionAccess('knowledge.archiveBase'), 'manage');
  assert.equal(actionAccess('knowledge.createBase'), 'edit');
  assert.equal(actionAccess('knowledge.upload'), 'edit');
  assert.equal(actionAccess('knowledge.retry'), 'edit');
  assert.equal(actionAccess('knowledge.ask'), 'read');
  assert.equal(actionAccess('knowledge.createSession'), 'read');
  assert.equal(actionAccess('knowledge.listSessions'), 'read');
  assert.equal(actionAccess('knowledge.listBases'), 'read');
  assert.equal(actionAccess('knowledge.search'), 'read');
  assert.equal(actionAccess('knowledge.documentStatus'), 'read');
});

test('assertSameOrganization rejects cross-organization references by default', () => {
  // same organization passes even for a different principal (org is the boundary)
  assertSameOrganization(actor, sameOrgOwner);
  assert.throws(() => assertSameOrganization(actor, otherOrgOwner), (error) => {
    assert.ok(error instanceof KbError, 'the rejection is a KbError, not a bare Error');
    assert.equal(error.code, 'KB_UNAUTHORIZED');
    assert.equal(error.details.requiredOrganizationId, 'org-b');
    return true;
  });
});

test('mapConversionFailure maps library diagnostics without swallowing aborts', () => {
  // KbError passes through unchanged
  const original = new KbError('KB_TOO_LARGE', 'too large');
  assert.equal(mapConversionFailure(original), original);
  // aborts are not failures — the same AbortError is rethrown
  const abort = new Error('aborted'); abort.name = 'AbortError';
  assert.throws(() => mapConversionFailure(abort), (error) => error === abort);
  // library/unsupported-format → KB_FORMAT_REJECTED (the KB-02 contract mapping)
  const format = mapConversionFailure(new Error('library/unsupported-format'));
  assert.ok(format instanceof KbError);
  assert.equal(format.code, 'KB_FORMAT_REJECTED');
  assert.equal(format.details.libraryCode, 'library/unsupported-format');
  // every other library diagnostic → KB_PARSE_FAILED with the library code preserved
  const parse = mapConversionFailure(new Error('library/invalid-office-file'));
  assert.equal(parse.code, 'KB_PARSE_FAILED');
  assert.equal(parse.details.libraryCode, 'library/invalid-office-file');
  const generic = mapConversionFailure('boom');
  assert.equal(generic.code, 'KB_PARSE_FAILED');
});

test('assertActorContext guards the structural actor shape', () => {
  assertActorContext(actor);
  assertActorContext({ ...actor, sessionId: 's-1' });
  assert.throws(() => assertActorContext(null), ActorContextError);
  assert.throws(() => assertActorContext({ ...actor, principalId: '  ' }), (error) => error instanceof ActorContextError && error.code === 'governance/invalid-context');
  assert.throws(() => assertActorContext({ ...actor, requestId: 'a\nb' }), ActorContextError);
});
