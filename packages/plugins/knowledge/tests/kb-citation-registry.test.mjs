// Test isolation: the knowledge store root now defaults to DSH_HOME/knowledge.
// Give every test FILE its own store: node --test runs files in separate processes, so a
// per-pid DSH_HOME is both isolated and realistic (it is the Desktop single-user layout).
process.env.DSH_HOME = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/kb-test-${process.pid}`;
/**
 * 轮次级引用编号注册表单测（v14，来源编号一致性）。
 *
 * 覆盖：轮次内连续编号、同 chunk 复用同号、`beginTurn` 重置、同轮重复事件
 * 不重置、无 claimed 事件时的惰性单调退化、会话条目上限淘汰。
 * 多调用集成行为（kb_search/kb_ask 同轮连续）由 kb-tools.test.mjs 覆盖；
 * claimed 事件到插件 ctx 的运行时可达性由预览 Profile 人工验证（plan v14）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CitationRegistry } from '../dist/index.js';

test('assign numbers sequentially within one session and reuses the same chunk key', () => {
  const registry = new CitationRegistry();
  assert.equal(registry.assign('s1', 'chunk-a'), 1);
  assert.equal(registry.assign('s1', 'chunk-b'), 2);
  assert.equal(registry.assign('s1', 'chunk-a'), 1, 'the same chunk reuses its turn-global index');
  assert.equal(registry.assign('s1', 'chunk-c'), 3);
  assert.equal(registry.assign('s2', 'chunk-a'), 1, 'a different session numbers independently');
});

test('beginTurn resets numbering and repeated events for the same turn keep the state', () => {
  const registry = new CitationRegistry();
  registry.assign('s1', 'chunk-a');
  registry.beginTurn('s1', 7);
  assert.equal(registry.assign('s1', 'chunk-b'), 1, 'a new turn restarts at 1');
  registry.beginTurn('s1', 7);
  assert.equal(registry.assign('s1', 'chunk-c'), 2, 'a repeated claimed event for the same turn does not reset');
  registry.beginTurn('s1', 8);
  assert.equal(registry.assign('s1', 'chunk-a'), 1, 'the next turn restarts at 1 again');
});

test('without a claimed event the registry degrades to session-monotonic numbering', () => {
  const registry = new CitationRegistry();
  assert.equal(registry.assign('s1', 'chunk-a'), 1);
  assert.equal(registry.assign('s1', 'chunk-b'), 2, 'no beginTurn: numbering continues within the session');
  // 惰性状态之后再收到 claimed 事件仍要正确重置。
  registry.beginTurn('s1', 3);
  assert.equal(registry.assign('s1', 'chunk-c'), 1);
});

test('beginTurn keeps a fresh state even after a lazy one was created mid-session', () => {
  const registry = new CitationRegistry();
  registry.beginTurn('s1', 1);
  registry.assign('s1', 'chunk-a');
  registry.assign('s1', 'chunk-b');
  registry.beginTurn('s1', 2);
  assert.equal(registry.assign('s1', 'chunk-b'), 1, 'the reused chunk renumbers from 1 in the new turn');
});

test('session entries above the cap are evicted oldest-first', () => {
  const registry = new CitationRegistry();
  // 上限 500：插入 501 个会话后，最早的 s0 应被淘汰并重新从 1 编号。
  for (let i = 0; i < 501; i += 1) registry.assign(`s${i}`, 'chunk-x');
  assert.equal(registry.assign('s500', 'chunk-x'), 1, 'the newest session keeps its index');
  assert.equal(registry.assign('s0', 'chunk-x'), 1, 'the evicted oldest session renumbers from 1');
});
