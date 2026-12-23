import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateM6ToM7 } from './migrate-m6-to-m7.mjs';

function seedM6Instance(root) {
  const kbRoot = join(root, 'shared', 'knowledge');
  mkdirSync(join(kbRoot, 'index', 'documents'), { recursive: true });
  mkdirSync(join(kbRoot, 'index', 'chunks'), { recursive: true });
  mkdirSync(join(kbRoot, 'index', 'vectors'), { recursive: true });
  mkdirSync(join(kbRoot, 'objects', 'doc-1', 'rev-1'), { recursive: true });

  const doc1Bytes = '# 防疫预案\n第一条内容。\n';
  writeFileSync(join(kbRoot, 'objects', 'doc-1', 'rev-1', 'original.md'), doc1Bytes, 'utf8');

  writeFileSync(
    join(kbRoot, 'index', 'bases.json'),
    JSON.stringify({
      'b-1': {
        id: 'b-1',
        title: '疫病防控知识库',
        ingestRuleId: 'r-1',
        status: 'active',
        owner: { ownerPrincipalId: 'owner', organizationId: 'org-1' },
      },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'rules.json'),
    JSON.stringify({
      'r-1': {
        id: 'r-1',
        metadataRequired: ['department'],
        metadataKeys: ['department', 'year'],
        dedup: 'sha256',
        chunk: { size: 512, overlap: 64, maxChunks: 2000 },
        indexing: { keyword: true, vector: true },
      },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'folders.json'),
    JSON.stringify({
      'f-1': { id: 'f-1', kbId: 'b-1', name: '2026通知' },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'documents', 'doc-1.json'),
    JSON.stringify({
      id: 'doc-1',
      kbId: 'b-1',
      folderId: 'f-1',
      name: '防疫预案.md',
      status: 'ready',
      metadata: { department: '兽医处' },
      originalPath: 'objects/doc-1/rev-1/original.md',
    }),
  );
  // Missing original doc (must be alerted visibly!)
  writeFileSync(
    join(kbRoot, 'index', 'documents', 'doc-missing.json'),
    JSON.stringify({
      id: 'doc-missing',
      kbId: 'b-1',
      name: '已丢失附件.pdf',
      status: 'ready',
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'chunks', 'c-1.json'),
    JSON.stringify({
      id: 'c-1',
      documentId: 'doc-1',
      ordinal: 0,
      contextHeader: '防疫预案',
      content: '第一条内容。',
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'vectors', 'v-1.json'),
    JSON.stringify({
      id: 'v-1',
      documentId: 'doc-1',
      generation: 'bge-m3:v1',
    }),
  );

  // Member private library
  const libRoot = join(root, 'members', 'alice', 'home', 'library');
  mkdirSync(join(libRoot, 'originals', 'a-1', 'rev-1'), { recursive: true });
  writeFileSync(join(libRoot, 'originals', 'a-1', 'rev-1', 'original.txt'), 'alice private draft', 'utf8');
  writeFileSync(
    join(libRoot, 'nodes.json'),
    JSON.stringify([
      { id: 'n-f', kind: 'folder', name: '个人草稿' },
      { id: 'n-1', kind: 'asset', name: '汇报草稿.txt', parentId: 'n-f', assetId: 'a-1' },
    ]),
  );
  writeFileSync(
    join(libRoot, 'assets.json'),
    JSON.stringify([{ id: 'a-1', name: '汇报草稿.txt', byteLength: 19, status: 'active' }]),
  );
  writeFileSync(
    join(libRoot, 'revisions.json'),
    JSON.stringify([{ id: 'rev-1', assetId: 'a-1', number: 1 }]),
  );
}

test('migrate-m6-to-m7 supports --dry-run, real migration, idempotent rerun, missing original warnings, and non-empty target guard', () => {
  const work = mkdtempSync(join(tmpdir(), 'm6-to-m7-'));
  const src = join(work, 'm6');
  const dst = join(work, 'm7');
  const foreign = join(work, 'foreign');
  try {
    seedM6Instance(src);

    // 1. Dry-run writes nothing
    const dry = migrateM6ToM7({ source: src, target: dst, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.teamAssets, 2);
    assert.equal(dry.myAssets, 1);
    assert.equal(dry.foldersMigrated, 3);
    assert.equal(dry.indexedDocuments, 2);
    assert.deepEqual(dry.vectorGenerations, ['bge-m3:v1']);
    assert.equal(dry.missingOriginals.length, 1);
    assert.equal(dry.missingOriginals[0].legacyId, 'doc-missing');
    assert.equal(existsSync(dst), false);

    // 2. Real execute
    const run1 = migrateM6ToM7({ source: src, target: dst, dryRun: false });
    assert.equal(run1.teamAssets, 2);
    assert.equal(run1.myAssets, 1);
    assert.equal(run1.skippedExisting, 0);
    assert.ok(run1.originalBytes > 0);
    assert.ok(existsSync(join(dst, 'migration-report.json')));
    assert.ok(existsSync(join(dst, 'shared', 'assets', 'index', 'nodes.json')));
    assert.ok(existsSync(join(dst, 'members', 'alice', 'home', 'assets', 'index', 'nodes.json')));
    assert.ok(existsSync(join(dst, 'shared', 'assets', 'chunks', 'kb-doc-doc-1.json')));

    const teamNodes = JSON.parse(readFileSync(join(dst, 'shared', 'assets', 'index', 'nodes.json'), 'utf8'));
    assert.equal(teamNodes['kb-base-b-1'].knowledgeIndex.enabled, true);
    assert.deepEqual(teamNodes['kb-base-b-1'].knowledgeIndex.metadataRequired, ['department']);
    assert.equal(teamNodes['kb-doc-doc-1'].vectorGeneration, 'bge-m3:v1');
    assert.equal(teamNodes['kb-doc-doc-missing'].missingOriginal, true);

    // 3. Idempotent rerun skips already migrated nodes
    const run2 = migrateM6ToM7({ source: src, target: dst, dryRun: false });
    assert.equal(run2.skippedExisting, 6);
    assert.equal(run2.teamAssets, 0);
    assert.equal(run2.myAssets, 0);

    // 4. Non-empty unrelated target is refused
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, 'unrelated.txt'), 'do not touch');
    assert.throws(() => migrateM6ToM7({ source: src, target: foreign }), /TARGET_NOT_EMPTY/);

    // 5. Source untouched
    assert.equal(
      readFileSync(join(src, 'shared', 'knowledge', 'objects', 'doc-1', 'rev-1', 'original.md'), 'utf8'),
      '# 防疫预案\n第一条内容。\n',
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
