import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateM6ToM7 } from './migrate-m6-to-m7.mjs';

function seedRealM6Instance(root) {
  // Core instance files (must be copied so target is directly bootable)
  mkdirSync(join(root, 'profile'), { recursive: true });
  writeFileSync(join(root, 'instance.json'), JSON.stringify({ id: 'org-1', members: [{ id: 'alice', role: 'owner' }] }));
  writeFileSync(join(root, 'models.yml'), 'defaultModel: deepseek-chat\n');
  writeFileSync(join(root, 'credentials.yaml'), 'providers: {}\n');
  writeFileSync(
    join(root, 'profile', 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-web',
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-knowledge', 'workdsh-plugin-library'] } },
    }),
  );

  // Shared knowledge (real M6 envelope layout + vectors with modelFingerprint & float array)
  const kbRoot = join(root, 'shared', 'knowledge');
  mkdirSync(join(kbRoot, 'index', 'documents'), { recursive: true });
  mkdirSync(join(kbRoot, 'index', 'chunks'), { recursive: true });
  mkdirSync(join(kbRoot, 'index', 'vectors'), { recursive: true });
  mkdirSync(join(kbRoot, 'objects', 'doc-1', 'rev-1'), { recursive: true });

  const doc1Bytes = '# 防疫预案\n第一条内容：佩戴正压呼吸器。\n';
  writeFileSync(join(kbRoot, 'objects', 'doc-1', 'rev-1', 'original.md'), doc1Bytes, 'utf8');

  writeFileSync(
    join(kbRoot, 'index', 'bases.json'),
    JSON.stringify({
      'b-1': {
        key: 'b-1',
        value: {
          id: 'b-1',
          title: '疫病防控知识库',
          ingestRuleId: 'r-1',
          status: 'active',
          owner: { ownerPrincipalId: 'owner', organizationId: 'org-1' },
        },
      },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'rules.json'),
    JSON.stringify({
      'r-1': {
        key: 'r-1',
        value: {
          id: 'r-1',
          metadataRequired: ['department'],
          metadataKeys: ['department', 'year'],
          dedup: 'sha256',
          chunk: { size: 512, overlap: 64, maxChunks: 2000 },
          indexing: { keyword: true, vector: true },
        },
      },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'folders.json'),
    JSON.stringify({
      'f-1': { key: 'f-1', value: { id: 'f-1', kbId: 'b-1', name: '2026通知' } },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'documents', 'doc-1.json'),
    JSON.stringify({
      key: 'doc-1',
      value: {
        id: 'doc-1',
        kbId: 'b-1',
        folderId: 'f-1',
        name: '防疫预案.md',
        status: 'ready',
        metadata: { department: '兽医处' },
        originalPath: 'objects/doc-1/rev-1/original.md',
      },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'documents', 'doc-missing.json'),
    JSON.stringify({
      key: 'doc-missing',
      value: {
        id: 'doc-missing',
        kbId: 'b-1',
        name: '已丢失附件.pdf',
        status: 'ready',
      },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'chunks', 'c-1.json'),
    JSON.stringify({
      key: 'c-1',
      value: {
        id: 'c-1',
        documentId: 'doc-1',
        ordinal: 0,
        contextHeader: '防疫预案',
        content: '第一条内容：佩戴正压呼吸器。',
      },
    }),
  );
  writeFileSync(
    join(kbRoot, 'index', 'vectors', 'v-1.json'),
    JSON.stringify({
      key: 'c-1',
      value: {
        chunkId: 'c-1',
        documentId: 'doc-1',
        kbId: 'b-1',
        dims: 3,
        modelFingerprint: 'fp-bge-m3-abc',
        vector: [0.6, 0.8, 0],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    }),
  );

  // Real M6 member private library: DSH storage-json `storages/workdsh_library/states/*.json` + `library/objects/<assetId>/<revId>/original.*`
  const aliceHome = join(root, 'members', 'alice', 'home');
  mkdirSync(join(aliceHome, 'storages', 'workdsh_library', 'states'), { recursive: true });
  mkdirSync(join(aliceHome, 'library', 'objects', 'a-1', 'rev-1'), { recursive: true });
  mkdirSync(join(aliceHome, 'sessions'), { recursive: true });
  writeFileSync(join(aliceHome, 'sessions', 's-1.jsonl'), '{"type":"session"}\n', 'utf8');
  writeFileSync(join(aliceHome, 'library', 'objects', 'a-1', 'rev-1', 'original.txt'), 'alice private draft', 'utf8');
  writeFileSync(
    join(aliceHome, 'storages', 'workdsh_library', 'states', 'org-1_alice.json'),
    JSON.stringify({
      version: 1,
      value: {
        schemaVersion: 1,
        space: { id: 'sp-1', title: '我的资料', owner: { organizationId: 'org-1', ownerPrincipalId: 'alice', scope: 'personal' } },
        nodes: {
          'n-f': { id: 'n-f', spaceId: 'sp-1', kind: 'folder', name: '个人草稿' },
          'n-1': { id: 'n-1', spaceId: 'sp-1', kind: 'asset', name: '汇报草稿.txt', parentId: 'n-f', assetId: 'a-1' },
        },
        assets: {
          'a-1': {
            id: 'a-1',
            spaceId: 'sp-1',
            nodeId: 'n-1',
            kind: 'text',
            mediaType: 'text/plain',
            byteLength: 19,
            currentRevisionId: 'rev-1',
            status: 'active',
            owner: { organizationId: 'org-1', ownerPrincipalId: 'alice', scope: 'personal' },
          },
        },
        revisions: {
          'rev-1': {
            id: 'rev-1',
            assetId: 'a-1',
            number: 1,
            originalByteLength: 19,
            originalRelativePath: 'objects/a-1/rev-1/original.txt',
          },
        },
        drafts: {
          'drf-1': {
            id: 'drf-1',
            assetId: 'a-1',
            baseRevisionId: 'rev-1',
            revision: 'dr-1',
            content: 'revised draft text',
          },
        },
      },
    }),
  );
}

test('migrate-m6-to-m7 migrates real M6 storage-json library, intact vectors, and bootable instance files idempotently', async () => {
  const { UnifiedAssetService } = await import('../packages/plugins/assets/dist/index.js');
  const work = mkdtempSync(join(tmpdir(), 'm6-to-m7-'));
  const src = join(work, 'm6');
  const dst = join(work, 'm7');
  const foreign = join(work, 'foreign');
  try {
    seedRealM6Instance(src);

    // 1. Dry-run writes nothing
    const dry = migrateM6ToM7({ source: src, target: dst, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.teamAssets, 2);
    assert.equal(dry.myAssets, 1);
    assert.equal(dry.foldersMigrated, 3);
    assert.equal(dry.draftsMigrated, 1);
    assert.equal(dry.vectorsMigrated, 1);
    assert.deepEqual(dry.vectorGenerations, ['fp-bge-m3-abc']);
    assert.equal(dry.missingOriginals.length, 1);
    assert.equal(dry.missingOriginals[0].legacyId, 'doc-missing');
    assert.ok(dry.instanceFilesCopied >= 4);
    assert.equal(existsSync(dst), false);

    // 2. Real execute produces directly bootable M7 instance
    const run1 = migrateM6ToM7({ source: src, target: dst, dryRun: false });
    assert.equal(run1.teamAssets, 2);
    assert.equal(run1.myAssets, 1);
    assert.equal(run1.vectorsMigrated, 1);
    assert.equal(run1.skippedExisting, 0);
    assert.ok(existsSync(join(dst, 'instance.json')));
    assert.ok(existsSync(join(dst, 'models.yml')));
    assert.ok(existsSync(join(dst, 'members', 'alice', 'home', 'sessions', 's-1.jsonl')));
    assert.equal(existsSync(join(dst, 'shared', 'knowledge')), false);
    assert.equal(existsSync(join(dst, 'members', 'alice', 'home', 'library')), false);
    assert.equal(existsSync(join(dst, 'members', 'alice', 'home', 'storages', 'workdsh_library')), false);

    // Profile bundles cleaned of deleted M6 twins
    const migratedProfilePkg = JSON.parse(readFileSync(join(dst, 'profile', 'package.json'), 'utf8'));
    assert.ok(!migratedProfilePkg.dsh.profile.bundles.includes('workdsh-plugin-knowledge'));
    assert.ok(!migratedProfilePkg.dsh.profile.bundles.includes('workdsh-plugin-library'));
    assert.ok(migratedProfilePkg.dsh.profile.bundles.includes('workdsh-plugin-assets'));

    // Intact vectors preserved in M7 layout
    const vecFile = join(dst, 'shared', 'assets', 'vectors', 'kb-doc-doc-1.json');
    assert.ok(existsSync(vecFile));
    const vecs = JSON.parse(readFileSync(vecFile, 'utf8'));
    assert.equal(vecs.length, 1);
    assert.equal(vecs[0].modelFingerprint, 'fp-bge-m3-abc');
    assert.deepEqual(vecs[0].vector, [0.6, 0.8, 0]);

    // Migrated target is directly readable & searchable by M7 UnifiedAssetService!
    const service = new UnifiedAssetService({
      myRoot: join(dst, 'members', 'alice', 'home', 'assets'),
      teamRoot: join(dst, 'shared', 'assets'),
      cacheRoot: join(dst, 'shared', 'assets-cache'),
    });
    const myFolders = service.list('my');
    assert.equal(myFolders.length, 1);
    assert.equal(myFolders[0].name, '个人草稿');
    const myFiles = service.list('my', myFolders[0].id);
    assert.equal(myFiles.length, 1);
    assert.equal(myFiles[0].name, '汇报草稿.txt');
    const orig = await service.readOriginalBytes('my', myFiles[0].id);
    assert.equal(new TextDecoder().decode(orig.bytes), 'alice private draft');

    const hits = service.search({ query: '正压呼吸器', space: 'team' });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].documentName, '防疫预案.md');

    // 3. Idempotent rerun skips already migrated nodes & files
    const run2 = migrateM6ToM7({ source: src, target: dst, dryRun: false });
    assert.equal(run2.skippedExisting, 6);
    assert.equal(run2.teamAssets, 0);
    assert.equal(run2.myAssets, 0);
    assert.equal(run2.instanceFilesCopied, 0);

    // 4. Non-empty unrelated target is refused
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, 'unrelated.txt'), 'do not touch');
    assert.throws(() => migrateM6ToM7({ source: src, target: foreign }), /TARGET_NOT_EMPTY/);

    // 5. Source strictly untouched
    assert.equal(
      readFileSync(join(src, 'shared', 'knowledge', 'objects', 'doc-1', 'rev-1', 'original.md'), 'utf8'),
      '# 防疫预案\n第一条内容：佩戴正压呼吸器。\n',
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
