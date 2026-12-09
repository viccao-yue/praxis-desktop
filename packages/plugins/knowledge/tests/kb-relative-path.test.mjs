import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRelativePath } from '../dist/index.js';

test('relativePath 规范化：统一分隔符、剥掉末段文件名、根目录归 undefined', () => {
  assert.equal(normalizeRelativePath(undefined), undefined);
  assert.equal(normalizeRelativePath('  '), undefined);
  assert.equal(normalizeRelativePath(['动物防疫', '2026', ''].join(String.fromCharCode(92)), '预案.pdf'), '动物防疫/2026');
  assert.equal(normalizeRelativePath('动物防疫/2026/预案.pdf', '预案.pdf'), '动物防疫/2026');
  assert.equal(normalizeRelativePath('./a//b/.'), 'a/b');
  assert.equal(normalizeRelativePath('预案.pdf', '预案.pdf'), undefined);
});

test('relativePath 拒绝越界：绝对路径、盘符、..', () => {
  for (const bad of ['/etc', 'C:/x', 'a/../b', '..']) {
    assert.throws(() => normalizeRelativePath(bad), (error) => error.code === 'KB_NAME_INVALID', bad);
  }
});
