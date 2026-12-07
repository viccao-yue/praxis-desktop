// Test isolation: this file does not boot the service, but stay consistent with the rest.
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildManifestCsv, documentPath, MANIFEST_COLUMNS, manifestFileName, summarizeDirectories } from '../dist/client/manifest.js';

/**
 * 文件清单与目录统计（M2 优化一 / §8）。
 *
 * 清单的用途是「和本地文件夹逐一比对有没有漏传」，所以断言的落点是**路径完整**
 * 与**目录计数准确**，而不是 CSV 长什么样。
 */

const doc = (over = {}) => ({
  id: over.id ?? 'd1',
  kbId: 'kb-1',
  assetId: `standalone:${over.id ?? 'd1'}`,
  revisionId: 'r1',
  name: over.name ?? 'a.md',
  ...(over.relativePath === undefined ? {} : { relativePath: over.relativePath }),
  owner: { organizationId: 'org', ownerPrincipalId: 'u', scope: 'personal' },
  status: over.status ?? 'ready',
  attempts: 0,
  chunkCount: over.chunkCount ?? 3,
  warnings: [],
  ...(over.failure === undefined ? {} : { failure: over.failure }),
  createdAt: '2026-12-07T00:00:00.000Z',
  updatedAt: over.updatedAt ?? '2026-12-07T01:00:00.000Z',
});

test('documentPath 拼出完整相对路径，根目录不出现多余分隔符', () => {
  assert.equal(documentPath(doc({ name: '预案.pdf', relativePath: '动物防疫/2026' })), '动物防疫/2026/预案.pdf');
  assert.equal(documentPath(doc({ name: '根.md' })), '根.md');
  assert.equal(documentPath(doc({ name: '根.md', relativePath: '' })), '根.md');
});

test('summarizeDirectories 按目录聚合，根目录排第一，计数含失败数', () => {
  const summary = summarizeDirectories([
    doc({ id: '1', name: 'b.md', relativePath: '动物防疫/2026' }),
    doc({ id: '2', name: 'a.md', relativePath: '动物防疫/2026', status: 'failed', failure: { code: 'KB_PARSE_FAILED', message: 'x' } }),
    doc({ id: '3', name: 'root.md' }),
    doc({ id: '4', name: 'z.md', relativePath: '制度' }),
  ]);
  assert.deepEqual(summary.map((row) => row.directory), ['', '制度', '动物防疫/2026']);
  const nested = summary.find((row) => row.directory === '动物防疫/2026');
  assert.equal(nested.total, 2);
  assert.equal(nested.failed, 1);
  assert.equal(nested.ready, 1);
  assert.deepEqual(nested.documents.map((entry) => entry.name), ['a.md', 'b.md'], '目录内按文件名排序');
  assert.equal(summary[0].total, 1, '根目录单独一行');
});

test('buildManifestCsv 带 BOM、固定列、按完整相对路径排序', () => {
  const csv = buildManifestCsv([
    doc({ id: '1', name: '预案.pdf', relativePath: '动物防疫/2026' }),
    doc({ id: '2', name: '根.md' }),
  ]);
  assert.ok(csv.startsWith('\uFEFF'), '带 UTF-8 BOM，Excel 双击不乱码');
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines[0], MANIFEST_COLUMNS.join(','));
  assert.equal(lines.length, 3);
  // 排序是**码点序**（与语言/区域设置无关，便于和本地清单 diff）：「动」(U+52A8) < 「根」(U+6839)。
  assert.ok(lines[1].startsWith('动物防疫/2026/预案.pdf,动物防疫/2026,预案.pdf,ready,3,'), `第二行是嵌套目录里的文件：${lines[1]}`);
  assert.ok(lines[2].startsWith('根.md,'), '第三行是根目录文件');
});

test('buildManifestCsv 对含逗号/引号的路径做 RFC 4180 转义', () => {
  const csv = buildManifestCsv([doc({ id: '1', name: 'a,"b".md', relativePath: '带,逗号' })]);
  assert.match(csv, /"带,逗号\/a,""b"".md","带,逗号","a,""b"".md"/);
});

test('buildManifestCsv 把失败码写进清单（漏传核对时要能看出哪一份没进来）', () => {
  const csv = buildManifestCsv([
    doc({ id: '1', name: '坏.md', status: 'failed', failure: { code: 'KB_PARSE_FAILED', message: '解析失败' } }),
  ]);
  assert.match(csv, /坏\.md,,坏\.md,failed,3,KB_PARSE_FAILED,/);
});

test('manifestFileName 去掉文件系统非法字符并带时间戳', () => {
  const name = manifestFileName('产品/资料*库', new Date('2026-12-07T09:05:00'));
  assert.equal(name, '产品_资料_库-文件清单-20261207-0905.csv');
  assert.equal(manifestFileName('   ', new Date('2026-12-07T09:05:00')), '知识库-文件清单-20261207-0905.csv');
});
