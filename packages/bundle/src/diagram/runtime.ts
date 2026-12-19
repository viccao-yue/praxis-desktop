import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import { defineTool, type ToolResultView } from '@deepseek-ai/dsh-tools';
import { validateMermaidWithLibrary } from './mermaid.js';

export interface DiagramRecord {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly kind: string;
  readonly version: number;
  readonly updatedAt: string;
}

const DIAGRAM_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    diagram_id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    version: { type: 'integer', required: true },
  },
} as const;

interface DiagramReceipt {
  readonly diagram_id: string;
  readonly title: string;
  readonly kind: string;
  readonly version: number;
}

const VALIDATION_HINT =
  '支持图表类型：flowchart TD/LR（流程图）、sequenceDiagram（时序图）、stateDiagram-v2（状态图）、classDiagram（类图）、erDiagram（ER图）、xychart-beta（统计图）。请修正语法后重试。';

export class DiagramStore {
  private readonly records = new Map<string, DiagramRecord>();
  private readonly filePath: string | undefined;

  constructor(storageFile?: string) {
    this.filePath = storageFile;
    if (storageFile !== undefined && existsSync(storageFile)) {
      try {
        const raw = JSON.parse(readFileSync(storageFile, 'utf8')) as Record<string, DiagramRecord>;
        for (const [id, record] of Object.entries(raw)) {
          if (record && typeof record.id === 'string' && typeof record.source === 'string') {
            this.records.set(id, record);
          }
        }
      } catch {
        // Ignore corrupted store file; fresh writes will overwrite cleanly.
      }
    }
  }

  private persist(): void {
    if (this.filePath === undefined) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload: Record<string, DiagramRecord> = {};
    for (const [id, record] of this.records) {
      payload[id] = record;
    }
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    renameSync(tmp, this.filePath);
  }

  create(title: string, source: string): DiagramRecord {
    const cleanTitle = title.trim() || '图表';
    const validated = validateMermaidWithLibrary(source);
    if (!validated.ok) {
      throw new Error(`Mermaid 语法校验失败：${validated.error}\n${VALIDATION_HINT}`);
    }
    const id = `diag_${randomUUID().replaceAll('-', '').slice(0, 10)}`;
    const record: DiagramRecord = {
      id,
      title: cleanTitle,
      source: source.trim(),
      kind: validated.kind,
      version: 1,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(id, record);
    this.persist();
    return record;
  }

  update(id: string, source: string, title?: string): DiagramRecord {
    const existing = this.records.get(id);
    if (existing === undefined) {
      throw new Error(`未找到图表对象 "${id}"，请先调用 diagram_create 创建。`);
    }
    const validated = validateMermaidWithLibrary(source);
    if (!validated.ok) {
      throw new Error(`Mermaid 语法校验失败（原有版本 v${existing.version} 未被覆盖）：${validated.error}\n${VALIDATION_HINT}`);
    }
    const record: DiagramRecord = {
      id,
      title: title?.trim() || existing.title,
      source: source.trim(),
      kind: validated.kind,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(id, record);
    this.persist();
    return record;
  }

  get(id: string): DiagramRecord | undefined {
    return this.records.get(id);
  }
}

function defaultStoragePath(): string {
  const home = process.env.DSH_HOME || join(tmpdir(), 'workdsh-diagrams');
  return join(home, 'workdsh-diagrams', 'diagrams.json');
}

function toReceipt(record: DiagramRecord): DiagramReceipt {
  return {
    diagram_id: record.id,
    title: record.title,
    kind: record.kind,
    version: record.version,
  };
}

function renderReceipt(_args: unknown, value: unknown): { type: 'text'; text: string }[] {
  const v = value as DiagramReceipt;
  return [
    {
      type: 'text',
      text: [
        `图表「${v.title}」（${v.kind}）已校验并渲染通过（diagram_id=${v.diagram_id}，v${v.version}）。`,
        '请在回复正文需要展示该图表的位置直接插入以下引用围栏（前端会自动内联渲染，正文无需重复输出 mermaid 源码）：',
        '```mermaid-ref',
        v.diagram_id,
        '```',
      ].join('\n'),
    },
  ];
}

export function registerDiagramRuntime(ctx: Context, store = new DiagramStore(defaultStoragePath())): DiagramStore {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'diagram_create',
    description:
      '创建并校验一个 Mermaid 图表对象（支持 flowchart 流程图、sequenceDiagram 时序图、stateDiagram-v2 状态图、classDiagram 类图、erDiagram ER图、xychart-beta 统计图），返回 diagram_id。语法有误时会返回错误详情，请在工具循环内修正后重试；校验通过后在回复正文插入 ```mermaid-ref 围栏即可内联上屏。',
    parameters: {
      title: { type: 'string', required: true, description: '图表标题（简明中文名称，如“用户登录验证流程图”）。' },
      source: {
        type: 'string',
        required: true,
        description: '完整 Mermaid 源码。',
      },
    },
    output: {
      schema: DIAGRAM_OUTPUT_SCHEMA,
      render: renderReceipt,
      presentationMeta: (_args, value) => value,
    },
    presentResult: (_args, value: unknown): ToolResultView => {
      const v = value as DiagramReceipt;
      return {
        card: 'generic',
        title: `图表校验：${v.title}`,
        content: [{ type: 'text', text: `${v.kind} · v${v.version}（${v.diagram_id}）` }],
      };
    },
    async execute(args) {
      return toReceipt(store.create(args.title, args.source));
    },
  })), 'workdsh.diagram.create');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'diagram_update',
    description:
      '增量修改已有的 Mermaid 图表对象（按 diagram_id）并重新校验。当用户在多轮对话中要求调整节点、分支、样式或内容时调用，无需新建。',
    parameters: {
      diagram_id: { type: 'string', required: true, description: '之前 diagram_create 返回的 diagram_id。' },
      title: { type: 'string', description: '可选：更新后的图表标题。' },
      source: { type: 'string', required: true, description: '修改后的完整 Mermaid 源码。' },
    },
    output: {
      schema: DIAGRAM_OUTPUT_SCHEMA,
      render: renderReceipt,
      presentationMeta: (_args, value) => value,
    },
    presentResult: (_args, value: unknown): ToolResultView => {
      const v = value as DiagramReceipt;
      return {
        card: 'generic',
        title: `图表更新：${v.title} (v${v.version})`,
        content: [{ type: 'text', text: `${v.kind} · ${v.diagram_id}` }],
      };
    },
    async execute(args) {
      return toReceipt(store.update(args.diagram_id, args.source, args.title));
    },
  })), 'workdsh.diagram.update');

  const unregisterFetch = ctx.connection.fetch.register({
    path: '/api/workdsh-diagram',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request: Request) => {
      if (request.method !== 'POST') {
        return Response.json({ ok: false, error: { code: 'method-not-allowed', message: 'Method not allowed' } }, { status: 405 });
      }
      const body = (await request.json().catch(() => undefined)) as { endpoint?: string; payload?: Record<string, unknown> } | undefined;
      if (body?.endpoint === 'diagram.get') {
        const id = typeof body.payload?.id === 'string' ? body.payload.id.trim() : '';
        if (!id) {
          return Response.json({ ok: false, error: { code: 'invalid-request', message: '缺少 diagram id' } }, { status: 400 });
        }
        const record = store.get(id);
        if (record === undefined) {
          return Response.json({ ok: false, error: { code: 'not-found', message: `未找到图表 ${id}` } }, { status: 404 });
        }
        return Response.json({ ok: true, value: record });
      }
      return Response.json({ ok: false, error: { code: 'invalid-request', message: '未知端点' } }, { status: 400 });
    },
  });
  ctx.effect(() => unregisterFetch, 'workdsh.diagram.fetch');

  return store;
}
