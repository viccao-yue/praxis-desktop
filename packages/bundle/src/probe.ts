import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-attachment';
import type {} from '@deepseek-ai/dsh-system-prompt';
import { registerBrowserView } from './browser-view.js';
import { registerDiagramRuntime } from './diagram/runtime.js';

/** Product diagnostics only. Feature packages are installed as separate Profile layers. */
export const name = 'workdsh-installation-probe';
export const inject = ['connection', 'tools', 'systemPrompt'];

export interface ProbeConfig {
  /** Set only by the Web front-door layer (`apps/web/src/instance.mjs`). */
  frontDoor?: boolean;
}

const SHELL_PATH = '/api/workdsh-shell';

const FLOWCHART_PROMPT = [
  '图表与流程图规范（全局生效）：',
  '- 当用户要求绘制流程图、时序图、状态图、类图、ER图，或问题涉及流程、审批链、架构交互、状态流转时，统一以 Mermaid 图表呈现（流程图/结构图 == mermaid）。',
  '- 不要在回复正文中直接手写大段 ```mermaid 源码，也不要创建外部画布文件；必须先调用 diagram_create（若在多轮对话中修改已有图表，则调用 diagram_update 并传入原 diagram_id）完成服务端渲染校验。',
  '- 鼓励合理使用 subgraph 分组、节点形状（圆角/菱形/圆柱等）与 classDef/style 配色，让图表层次清晰。',
  '- 工具校验报错时，根据返回的错误提示修正源码后再次调用，直至校验通过；校验通过后，在回复正文中需要展示图表的位置插入如下引用围栏，系统会自动内联渲染为可交互、可导出的图表卡片：',
  '```mermaid-ref',
  '<diagram_id>',
  '```',
  '- 普通事实问答不要滥用制图工具。',
].join('\n');

export function apply(ctx: Context, config: ProbeConfig = {}): void {
  const connection = (ctx as Context & { connection: import('@deepseek-ai/dsh-client-connection').HostConnectionHandle }).connection;
  const unregisterShell = connection.fetch.register({
    path: SHELL_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => Response.json(
      { frontDoor: config?.frontDoor === true },
      { headers: { 'cache-control': 'no-store' } },
    ),
  });
  ctx.effect(() => unregisterShell, 'workdsh.shell.fetch');
  ctx.inject(['agents', 'attachments'], (scope) => {
    registerBrowserView(scope);
  });
  registerDiagramRuntime(ctx);
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'kaiwu:browser-in-sidebar',
    order: ctx.systemPrompt.getSectionOrder('TOOL_REPORT'),
    text: 'For website browsing and page interaction in 开物Praxis, use the available Playwright MCP browser tools. They keep the live Agent Session page visible and operable in the right sidebar. Use native computer control for other desktop apps, or when the user explicitly asks to operate an existing external browser. Do not launch a separate visible system browser for an ordinary website task.',
  }), 'workdsh.browser-view.prompt');
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'kaiwu:flowchart-mermaid',
    order: ctx.systemPrompt.getSectionOrder('TOOL_REPORT'),
    text: FLOWCHART_PROMPT,
  }), 'workdsh.diagram.prompt');
  ctx.effect(() => {
    process.stdout.write('[kaiwu:probe] activated\n');
    return () => process.stdout.write('[kaiwu:probe] disposed\n');
  });
}
