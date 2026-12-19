import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  breadcrumbOf,
  compareNames,
  ensureExistingPath,
  folderTreeRows,
  listDirectory,
  orderedFolders,
  summarizeFolder,
  subtreeOf,
} from '../dist/client/explorer.js';

/**
 * 浏览视图的目录投影（M2ex）：文件夹是实体、`parentId` 是关系真相。
 * 这些断言只测纯函数——界面每次渲染都从 `documents` + `folders` 现算，
 * 所以只要这里对了，"删除/移动之后列表还在"这类问题在构造上不会出现。
 */

const folder = (id, name, parentId, path) => ({
  id,
  kbId: 'kb1',
  ...(parentId === undefined ? {} : { parentId }),
  name,
  path: path ?? name,
  depth: path === undefined ? 1 : path.split('/').length,
  owner: { organizationId: 'org', principalId: 'p', kind: 'principal' },
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

const doc = (id, name, folderId, status = 'ready') => ({
  id,
  kbId: 'kb1',
  assetId: `standalone:${id}`,
  revisionId: 'r1',
  name,
  ...(folderId === undefined ? {} : { folderId }),
  owner: { organizationId: 'org', principalId: 'p', kind: 'principal' },
  status,
  attempts: 0,
  chunkCount: 0,
  warnings: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

const FOLDERS = [
  folder('f1', '动物防疫', undefined, '动物防疫'),
  folder('f2', '2026', 'f1', '动物防疫/2026'),
  folder('f3', '2025', 'f1', '动物防疫/2025'),
  folder('f4', '空目录', undefined, '空目录'),
  folder('f5', '附件', 'f2', '动物防疫/2026/附件'),
];

const DOCUMENTS = [
  doc('d1', '总则.docx', undefined),
  doc('d2', '预案.pdf', 'f1'),
  doc('d3', '细则.md', 'f2'),
  doc('d4', '坏掉的.pdf', 'f2', 'failed'),
  doc('d5', '图.png', 'f5'),
];

test('listDirectory：根目录只列直接子项，文件夹在前且带递归计数', () => {
  const listing = listDirectory(DOCUMENTS, FOLDERS);
  assert.deepEqual(listing.folders.map((row) => row.name), ['动物防疫', '空目录']);
  // 动物防疫 下递归 4 篇（d2 + f2 的 3 篇），其中 1 篇失败。
  assert.deepEqual(listing.folders[0], { id: 'f1', name: '动物防疫', total: 4, failed: 1 });
  // 空文件夹照样出现在列表里（这是 M2ex 相对 chip 版的关键差别）。
  assert.deepEqual(listing.folders[1], { id: 'f4', name: '空目录', total: 0, failed: 0 });
  assert.deepEqual(listing.files.map((item) => item.name), ['总则.docx']);
});

test('listDirectory：进入子目录只看到该层，面包屑给到根', () => {
  const listing = listDirectory(DOCUMENTS, FOLDERS, 'f2');
  assert.deepEqual(listing.breadcrumb, [{ id: 'f1', name: '动物防疫' }, { id: 'f2', name: '2026' }]);
  assert.deepEqual(listing.folders.map((row) => row.name), ['附件']);
  assert.deepEqual(listing.files.map((item) => item.name), ['坏掉的.pdf', '细则.md']);
});

test('listDirectory：路径已不存在时退回根目录，不抛错也不白屏', () => {
  const listing = listDirectory(DOCUMENTS, FOLDERS, 'gone');
  assert.equal(listing.path, '');
  assert.deepEqual(listing.breadcrumb, []);
  assert.deepEqual(listing.folders.map((row) => row.name), ['动物防疫', '空目录']);
});

test('ensureExistingPath：删掉当前路径后回退到最近存在的祖先', () => {
  assert.equal(ensureExistingPath(FOLDERS, 'f5'), 'f5');
  assert.equal(ensureExistingPath(FOLDERS, 'gone'), undefined);
  // 父链断裂（历史脏数据）同样按根处理，而不是停在坏路径上。
  const broken = [folder('x', '孤儿', 'missing', '孤儿')];
  assert.equal(ensureExistingPath(broken, 'x'), undefined);
});

test('compareNames：数字按数值、中文按拼音，不受运行环境 locale 影响', () => {
  const sorted = ['10月', '2月', '1月'].sort(compareNames);
  assert.deepEqual(sorted, ['1月', '2月', '10月']);
  assert.ok(compareNames('a', 'b') < 0);
  // 拼音序：安(an) 在 北(bei) 之前。
  assert.ok(compareNames('安', '北') < 0);
});

test('subtreeOf / summarizeFolder：子树含自身，计数覆盖全部后代', () => {
  assert.deepEqual([...subtreeOf(FOLDERS, 'f2')].sort(), ['f2', 'f5']);
  assert.deepEqual(summarizeFolder(DOCUMENTS, FOLDERS, 'f4'), { total: 0, failed: 0 });
  assert.deepEqual(summarizeFolder(DOCUMENTS, FOLDERS, 'f2'), { total: 3, failed: 1 });
});

test('folderTreeRows：移动选择器把自身与后代标成不可选', () => {
  const rows = folderTreeRows(FOLDERS, 'f1');
  const blocked = rows.filter((row) => row.blocked).map((row) => row.name);
  assert.deepEqual(blocked.sort(), ['2025', '2026', '动物防疫', '附件'].sort());
  const free = rows.filter((row) => !row.blocked).map((row) => row.name);
  assert.deepEqual(free, ['空目录']);
});

test('orderedFolders：深度优先、同级按名字（选择器展示顺序）', () => {
  assert.deepEqual(orderedFolders(FOLDERS).map((item) => item.path), [
    '动物防疫',
    '动物防疫/2025',
    '动物防疫/2026',
    '动物防疫/2026/附件',
    '空目录',
  ]);
});

test('breadcrumbOf：成环数据不无限循环', () => {
  const cyclic = [folder('a', 'A', 'b', 'A'), folder('b', 'B', 'a', 'B')];
  const crumbs = breadcrumbOf(cyclic, 'a');
  assert.ok(crumbs.length <= 2);
});
