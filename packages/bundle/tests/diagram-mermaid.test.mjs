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
import { exportMermaidDrawioXml } from '../dist/diagram/drawio.js';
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

test('parseFlowchart handles classDef, :::shorthand, subgraph, direction, & groups, and extended shapes', () => {
  const source = [
    'flowchart TD',
    '  %% 动物防疫全流程',
    '  classDef st fill:#eff6ff,stroke:#1d4ed8,color:#1e3a8a',
    '  classDef wn fill:#fef3c7,stroke:#d97706,color:#92400e',
    '  subgraph G1["阶段一：免疫与监测"]',
    '    direction LR',
    '    A1["养殖场户申报 / 村级防疫员摸排"]:::st --> B1{"采样检验<br/>结果 > 0?"}',
    '    B1 -->|阳性| C1[(疫情库)]:::wn',
    '    B1 -.->|阴性| D1{{常规归档}}',
    '  end',
    '  C1 & D1 <--> E1(((闭环)))',
  ].join('\n');

  const chart = parseFlowchart(source);
  assert.ok(chart !== null);
  assert.equal(chart.nodes.find((n) => n.id === 'A1')?.className, 'st');
  assert.equal(chart.nodes.find((n) => n.id === 'A1')?.fillColor, '#eff6ff');
  assert.equal(chart.nodes.find((n) => n.id === 'C1')?.shape, 'cylinder');
  assert.equal(chart.nodes.find((n) => n.id === 'D1')?.shape, 'hexagon');
  assert.equal(chart.nodes.find((n) => n.id === 'E1')?.shape, 'doublecircle');
  assert.equal(chart.edges.some((e) => e.from === 'C1' && e.to === 'E1' && e.hasArrowStart), true);
  assert.equal(chart.edges.some((e) => e.from === 'D1' && e.to === 'E1' && e.hasArrowStart), true);

  const xml = exportFlowchartDrawioXml(chart, '动物防疫');
  assert.match(xml, /fillColor=#eff6ff;strokeColor=#1d4ed8;fontColor=#1e3a8a/);
  assert.match(xml, /shape=cylinder3/);
  assert.match(xml, /shape=hexagon/);
  assert.match(xml, /doubleEllipse/);
});

test('exportMermaidDrawioXml produces editable light-mode mxfile XML for all 6 diagram families', () => {
  const cases = [
    {
      name: '复杂流程图',
      source: [
        'flowchart TD',
        '  classDef st fill:#1e40af,stroke:#1e3a8a,color:#ffffff',
        '  subgraph G1["阶段一"]',
        '    direction LR',
        '    A1["申报<br/>温度 &gt; 38"]:::st --> B1{判断}',
        '    B1 -->|是| C1[(数据库)]',
        '  end',
        '  C1 --> E1(((完成)))',
      ].join('\n'),
      expects: [/swimlane;/, /value="阶段一"/, /fillColor=#1e40af/, /shape=cylinder3/, /doubleEllipse/],
    },
    {
      name: '状态图',
      source: [
        'stateDiagram-v2',
        '  [*] --> 待检',
        '  state 处置中 {',
        '    [*] --> 隔离',
        '    隔离 --> 扑杀: 确认',
        '  }',
        '  待检 --> 处置中: 异常',
        '  处置中 --> [*]',
      ].join('\n'),
      expects: [/value="处置中"/, /value="隔离"/, /value="异常"/],
    },
    {
      name: '时序图',
      source: [
        'sequenceDiagram',
        '  actor U as 申报员',
        '  participant A as 检验系统',
        '  U->>+A: 提交样本',
        '  Note over U,A: 全程追溯',
        '  alt 合格',
        '    A-->>-U: 出具检疫证',
        '  else 不合格',
        '    A--xU: 拒绝放行',
        '  end',
      ].join('\n'),
      expects: [/shape=umlActor/, /value="申报员"/, /value="检验系统"/, /shape=note/, /value="全程追溯"/, /value="提交样本"/],
    },
    {
      name: '类图',
      source: [
        'classDiagram',
        '  class Animal {',
        '    <<abstract>>',
        '    +String name',
        '    +check()* void',
        '  }',
        '  class Cattle {',
        '    +String earTag',
        '  }',
        '  Animal <|-- Cattle : 继承',
      ].join('\n'),
      expects: [/swimlane;/, /«abstract»/, /value="Cattle"/, /startArrow=block;startFill=0/],
    },
    {
      name: 'ER图',
      source: [
        'erDiagram',
        '  FARM ||--o{ HERD : owns',
        '  FARM {',
        '    int id PK',
        '    string code UK "场户编码"',
        '  }',
        '  HERD {',
        '    int id PK',
        '  }',
      ].join('\n'),
      expects: [/value="FARM"/, /value="HERD"/, /ERmandOne/, /ERzeroToMany/, /场户编码/],
    },
    {
      name: '统计图',
      source: [
        'xychart-beta',
        '  title "月度免疫数量"',
        '  x-axis [一月, 二月, 三月]',
        '  y-axis "万头" 0 --> 100',
        '  bar [30, 65, 90]',
        '  line [25, 60, 88]',
      ].join('\n'),
      expects: [/value="月度免疫数量"/, /value="90"/, /rotation=-90/, /curved=1/],
    },
  ];

  for (const item of cases) {
    const xml = exportMermaidDrawioXml(item.source, item.name);
    assert.match(xml, /^<mxfile host="praxis-kaiwu">/);
    assert.match(xml, new RegExp(`name="${item.name}"`));
    assert.match(xml, /background="#ffffff"/);
    assert.match(xml, /<\/mxfile>\s*$/);
    for (const pattern of item.expects) {
      assert.match(xml, pattern, `${item.name} missing expected pattern ${pattern}`);
    }
  }
});
