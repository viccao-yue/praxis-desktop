// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes,
// so a per-pid DSH_HOME is both isolated and realistic.
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { openKnowledgeStore } from '../dist/index.js';

/**
 * 共享知识库存储层的**跨进程**契约（M2 §3 / B2-001）。
 *
 * 这一组用例不经过 Cordis，也不经过服务层：直接开存储、直接读写。它守的是
 * 「两个成员的 Host 进程同时写同一个目录时不丢记录、不写坏 JSON」这一条，
 * 而那正是官方 `storageDomain` 做不到、必须自己实现的原因。
 */

/** 一个独立 Node 进程的最小工作脚本：拿 store → 反复 put/update/delete。 */
const worker = String.raw`
import { openKnowledgeStore } from ${JSON.stringify(new URL('../dist/index.js', import.meta.url).href)};
const root = process.env.KB_STORE_ROOT;
const tag = process.env.KB_WORKER_TAG;
const rounds = Number(process.env.KB_ROUNDS ?? '25');
const store = openKnowledgeStore(root, () => {});
for (let index = 0; index < rounds; index += 1) {
  const id = tag + '-' + index;
  await store.documents.put(id, {
    id, kbId: 'kb-shared', assetId: 'standalone:' + id, revisionId: 'r1', name: id + '.md',
    owner: { organizationId: 'org', ownerPrincipalId: tag, scope: 'personal' },
    status: 'ready', attempts: 0, chunkCount: 0, warnings: [], operationId: 'op-' + id,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
}
// 每个进程只删自己写的偶数条：删别人的会让断言变成「谁删得快」。
for (let index = 0; index < rounds; index += 2) {
  await store.documents.delete(tag + '-' + index);
}
// 单表整文档布局也要能并发：每进程各写自己那条会话勾选。
for (let index = 0; index < rounds; index += 1) {
  await store.selections.put(tag + '-s' + index, {
    sessionId: tag + '-s' + index, organizationId: 'org', principalId: tag,
    kbIds: ['kb-shared'], selectedAt: new Date().toISOString(),
  });
}
process.exit(0);
`;

const runWorker = (script, root, tag, rounds) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, KB_STORE_ROOT: root, KB_WORKER_TAG: tag, KB_ROUNDS: String(rounds) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`worker ${tag} exited ${String(code)}: ${stderr}`));
    });
  });

test('并发写安全：两个独立进程同时 put/delete，不丢记录、不写坏 JSON、互相可见', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kb-concurrency-'));
  const rounds = 25;
  try {
    // 两个进程同时开跑：这是 Web 上「成员 A 上传时成员 B 也在上传」的最小复刻。
    await Promise.all([
      runWorker(worker, root, 'alice', rounds),
      runWorker(worker, root, 'bob', rounds),
    ]);

    // 1) 每个进程写了 `rounds` 条、删了其中偶数条 → 各剩一半。
    const store = openKnowledgeStore(root, () => {});
    const surviving = [...store.documents.entries()].map(([key]) => key).sort();
    const expected = [];
    for (const tag of ['alice', 'bob']) {
      for (let index = 0; index < rounds; index += 1) {
        if (index % 2 === 1) expected.push(`${tag}-${index}`);
      }
    }
    assert.deepEqual(surviving, expected.sort(), '并发写后每条记录都在，且只少了各自删掉的那些');
    assert.equal(store.documents.size, expected.length);

    // 2) 索引文件逐个能 JSON.parse（没有半截写）。
    const documentDirectory = join(root, 'index', 'documents');
    const files = readdirSync(documentDirectory).filter((entry) => entry.endsWith('.json'));
    assert.equal(files.length, expected.length);
    for (const entry of files) {
      const envelope = JSON.parse(readFileSync(join(documentDirectory, entry), 'utf8'));
      assert.equal(typeof envelope.key, 'string');
      assert.equal(envelope.value.id, envelope.value.name.replace(/\.md$/, ''));
    }

    // 3) 整表单文档布局也不丢：两个进程各写了 `rounds` 条会话勾选。
    const selections = [...store.selections.keys()].sort();
    assert.equal(selections.length, rounds * 2, '共享的 single 布局文件没有互相覆盖');
    assert.ok(selections.includes('alice-s0') && selections.includes(`bob-s${rounds - 1}`));
    const raw = JSON.parse(readFileSync(join(root, 'index', 'selections.json'), 'utf8'));
    assert.equal(Object.keys(raw).length, rounds * 2);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});

test('读路径会看到别的进程刚写的记录（不做整进程缓存）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kb-refresh-'));
  try {
    const reader = openKnowledgeStore(root, () => {});
    assert.equal(reader.documents.size, 0, '读端先打开一张空表');

    // 写入方是**另一个** store 实例（等价于另一个进程）——读端必须重新读盘。
    const writer = openKnowledgeStore(root, () => {});
    await writer.documents.put('doc-late', {
      id: 'doc-late', kbId: 'kb-shared', assetId: 'standalone:doc-late', revisionId: 'r1', name: 'late.md',
      owner: { organizationId: 'org', ownerPrincipalId: 'alice', scope: 'personal' },
      status: 'ready', attempts: 0, chunkCount: 0, warnings: [], operationId: 'op-late',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });

    assert.equal(reader.documents.get('doc-late')?.name, 'late.md', '读端看到新记录，不需要重启');
    assert.equal(reader.documents.size, 1);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});

test('锁不会永久卡死：残留的过期 lockfile 被夺锁', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kb-lock-'));
  try {
    const store = openKnowledgeStore(root, () => {});
    const lockPath = join(root, 'locks', 'documents.lock');
    mkdirSync(join(root, 'locks'), { recursive: true });

    // 1) 一个「已经死了的持有者」留下的锁：时间戳设为很早以前，写操作必须能夺锁成功。
    writeFileSync(lockPath, '999999 1\n', 'utf8');
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(lockPath, longAgo, longAgo);
    await store.documents.put('doc-stale-lock', {
      id: 'doc-stale-lock', kbId: 'kb-shared', assetId: 'standalone:doc-stale-lock', revisionId: 'r1',
      name: 'stale.md', owner: { organizationId: 'org', ownerPrincipalId: 'alice', scope: 'personal' },
      status: 'ready', attempts: 0, chunkCount: 0, warnings: [], operationId: 'op-stale',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    assert.equal(store.documents.get('doc-stale-lock')?.name, 'stale.md', '过期锁被夺走，写入成功');
    assert.equal(readdirSync(join(root, 'locks')).includes('documents.lock'), false, '写完后锁已释放');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});

test('同一进程内并发写排队：整表写不互相覆盖，也不删别人的锁', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kb-inproc-'));
  try {
    const store = openKnowledgeStore(root, () => {});
    const at = new Date().toISOString();
    await Promise.all(Array.from({ length: 20 }, (_, index) => store.selections.put(`s-${index}`, {
      sessionId: `s-${index}`, kbIds: ['kb'], organizationId: 'org', principalId: 'alice', selectedAt: at,
    })));
    assert.equal(store.selections.size, 20, '20 个并发整表写全部落盘');

    // 别人的新锁：等待者不得把它当成自己的删掉。
    const lockPath = join(root, 'locks', 'selections.lock');
    writeFileSync(lockPath, 'someone-else', 'utf8');
    const pending = store.selections.delete('s-0');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(readFileSync(lockPath, 'utf8'), 'someone-else', '等待期间锁仍归原持有者');
    rmSync(lockPath);
    assert.equal(await pending, true);
    assert.equal(readdirSync(join(root, 'locks')).length, 0, '释放后不留锁与墓碑');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});

test('原件区拒绝路径穿越，并且按 docId/revId 不可变落盘', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kb-objects-'));
  try {
    const store = openKnowledgeStore(root, () => {});
    const bytes = new TextEncoder().encode('# 原件');
    const relative = await store.objects.putOriginal('doc-1', 'r1', '手册.md', bytes);
    assert.equal(relative, join('objects', 'doc-1', 'r1', 'original.md'));
    assert.deepEqual([...(store.objects.readOriginal(relative) ?? [])], [...bytes]);

    // 重写同一路径不覆盖内容（内容寻址/不可变语义）。
    const again = new TextEncoder().encode('# 换了内容');
    assert.equal(await store.objects.putOriginal('doc-1', 'r1', '手册.md', again), relative);
    assert.deepEqual([...(store.objects.readOriginal(relative) ?? [])], [...bytes]);

    // 路径穿越一律拒：`..`、绝对路径、分隔符注入。
    for (const bad of ['objects/../etc/passwd', '/etc/passwd', 'objects/doc-1/../../x']) {
      assert.throws(() => store.objects.absolute(bad), /store-path-escape/, `拒绝 ${bad}`);
    }
    await assert.rejects(
      () => store.objects.putOriginal('..', 'r1', 'x.md', bytes),
      /store-path-escape/,
      'docId 里的 .. 不能落盘',
    );
    await assert.rejects(
      () => store.objects.putOriginal('doc-2', 'a/b', 'x.md', bytes),
      /store-path-escape/,
      'revId 里的分隔符不能落盘',
    );

    // 删除随文档回收，连目录一起收干净。
    await store.objects.removeOriginal(relative);
    assert.equal(store.objects.readOriginal(relative), undefined);
    assert.equal(readdirSync(join(root, 'objects')).length, 0, '不留下空壳目录');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});
