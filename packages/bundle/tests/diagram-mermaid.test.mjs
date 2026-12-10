import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  exportFlowchartDrawioXml,
  parseFlowchart,
  parseFlowchartWithError,
  validateMermaidWithLibrary,
} from '../dist/diagram/mermaid.js';
import { DiagramStore } from '../dist/diagram/runtime.js';

test('parseFlowchart supports inline -- label --> edges and stadium ([...]) nodes', () => {
  const source = [
    'flowchart TD',
    '    A([开始]) --> B[用户输入账号与密码]',
    '    B --> C{账号与密码不能为空?}',
    '    C -- 否 --> C1[提示账号或密码不能为空]',
    '    C1 --> B',
    '    F{账号状态是否正常?} -- 否-锁定或禁用 --> F1[提示账号已锁定或禁用<br/>建议联系管理员]',
    '    F1 --> Z([结束])',
  ].join('\n');

  const chart = parseFlowchart(source);
  assert.ok(chart !== null);
  assert.equal(chart.direction, 'TD');
  assert.equal(chart.nodes.find((n) => n.id === 'A')?.label, '开始');
  assert.equal(chart.nodes.find((n) => n.id === 'A')?.shape, 'round');
  assert.equal(chart.edges.find((e) => e.from === 'C' && e.to === 'C1')?.label, '否');
  assert.equal(chart.edges.find((e) => e.from === 'F' && e.to === 'F1')?.label, '否-锁定或禁用');
  assert.equal(chart.nodes.find((n) => n.id === 'F1')?.label, '提示账号已锁定或禁用 建议联系管理员');
});

test('parseFlowchartWithError returns line-numbered diagnostic on invalid input', () => {
  const res = parseFlowchartWithError('sequenceDiagram\n  A->>B: hi');
  assert.equal(res.ok, false);
  assert.equal(res.line, 1);
  assert.match(res.error, /第 1 行/);
});

test('exportFlowchartDrawioXml outputs valid mxfile XML', () => {
  const chart = parseFlowchart('flowchart LR\n  A["开始"] --> B{"判断"}\n  B -->|是| C["结束"]');
  assert.ok(chart !== null);
  const xml = exportFlowchartDrawioXml(chart, '测试流程');
  assert.match(xml, /^<mxfile host="praxis-kaiwu">/);
  assert.match(xml, /name="测试流程"/);
  assert.match(xml, /value="开始"/);
  assert.match(xml, /value="是"/);
  assert.match(xml, /<\/mxfile>\s*$/);
});

test('DiagramStore validates, persists, and preserves previous version on invalid update', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workdsh-diagram-test-'));
  try {
    const file = join(dir, 'diagrams.json');
    const store = new DiagramStore(file);
    const created = store.create('请假流程', 'flowchart TD\n  A["提交"] --> B["审批"]');
    assert.equal(created.version, 1);
    assert.match(created.id, /^diag_/);

    assert.throws(() => store.update(created.id, 'bad header\n  A --> B'), /Invalid mermaid header|Mermaid 语法校验失败/);
    assert.equal(store.get(created.id)?.version, 1);

    const updated = store.update(created.id, 'flowchart TD\n  A["提交"] --> B["初审"] --> C["终审"]');
    assert.equal(updated.version, 2);

    const reloaded = new DiagramStore(file);
    assert.equal(reloaded.get(created.id)?.version, 2);
    assert.equal(reloaded.get(created.id)?.title, '请假流程');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateMermaidWithLibrary supports flowchart, sequenceDiagram, stateDiagram-v2, and erDiagram', () => {
  assert.equal(validateMermaidWithLibrary('flowchart TD\n  A[开始] --> B[结束]').ok, true);
  assert.equal(validateMermaidWithLibrary('sequenceDiagram\n  用户->>网关: 登录\n  网关-->>用户: 成功').kind, 'sequenceDiagram');
  assert.equal(validateMermaidWithLibrary('stateDiagram-v2\n  [*] --> 待审批\n  待审批 --> 已通过: 同意').kind, 'stateDiagram-v2');
  assert.equal(validateMermaidWithLibrary('erDiagram\n  USER ||--o{ ORDER : places').kind, 'erDiagram');
  assert.equal(validateMermaidWithLibrary('').ok, false);
});
