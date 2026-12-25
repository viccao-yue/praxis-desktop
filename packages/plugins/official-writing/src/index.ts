import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-system-prompt';
import type {} from '@deepseek-ai/dsh-tools';
import { registerOfficialDocRemote } from './runtime/remote.js';
import { OfficialDocStore, resolveDefaultStorageFile } from './runtime/store.js';
import { registerOfficialDocTools } from './runtime/tools.js';

export const name = 'workdsh-plugin-official-writing';
export const inject: readonly string[] = [];

export { OfficialDocStore, parseTextToDocDraft } from './runtime/store.js';
export { DOC_TOOL_NAMES, registerOfficialDocTools, renderDocReceiptText, renderDocReadText } from './runtime/tools.js';
export { OFFICIAL_DOC_API_PATH, handleOfficialDocRequest } from './runtime/remote.js';
export { checkOfficialDoc } from './rules/check.js';
export { renderOfficialDocx, docxFileName, parseInlineBold } from './export/docx.js';
export {
  listTemplates,
  listTemplateSummaries,
  findTemplate,
  resolveTemplate,
  buildTemplateSampleDoc,
  buildTemplateDraftPrompt,
  applyDraftText,
  templateRedHeaderLabel,
  DEFAULT_TEMPLATE_ID,
  GB9704_TEMPLATE,
  GDDF_INTERNAL_TEMPLATE,
} from './templates/index.js';
export * from './types.js';

const OFFICIAL_DOC_PROMPT = [
  '公文写作与排版规范（仅在用户起草、修改或检查正式公文时启用）：',
  '- 【开工前必须先确认模板】不同公文模板的板块结构与版式不同，且公文一旦创建模板即锁定不可切换。如果用户要求起草新公文但**尚未明确指定模板**，严禁直接调用 doc_create！必须先简短列出以下可选模板及差异，请用户确认选哪套模板后再开工：',
  '  1. gb9704（党政机关公文 · GB/T 9704-2012）：带电子红头发文机关标志（header_org）、发文字号（doc_number）、通栏红线、可选密级（security_level）与签发人（signer），一字线外侧页码。',
  '  2. gddf-internal（内部公文 · 省动防）：无电子红头（发文类通过标题前空4行套实体红头纸，总结/计划类可关留白），联系人居中、文后附件分页+表格、抄送悬挂对齐冒号。',
  '- 若用户已明确指定模板（或在多轮中修改已有 doc_id），则直接执行不再反问。',
  '- 工具使用：新建用 doc_create（template_id 必填，块类型须符合所选模板允许范围），多轮修改或局部润色用 doc_edit（按 block_id 增量编辑，无需重写全文），读取/列举/复检用 doc_read（不传 doc_id 列举公文库；传 doc_id 按 mode="outline"|"blocks"|"full" 按需读取并附最新规范检查报告，严禁绕过工具去读本地存储文件）。',
  '- 若工具返回的 check_summary.errors > 0，应先根据 issues 提示调用 doc_edit 自行修缮（warn 项如可选的密级/签发人按需向用户提示即可）。',
  '- 完成后不要在对话正文里重复粘贴整篇公文，只需简短说明要点并插入如下引用围栏，前端会自动渲染为可预览、可导出 .docx 的公文卡片（导出由用户点击决定）：',
  '```doc-ref',
  '<doc_id>',
  '```',
  '- 查资料/引用文件请直接使用知识库或资料库工具，普通非公文对话不要调用 doc_* 工具。',
].join('\n');

export function apply(ctx: Context): void {
  const store = new OfficialDocStore(resolveDefaultStorageFile());

  ctx.plugin({
    name: 'workdsh-official-doc-tools',
    inject: ['tools'],
    apply(scope) {
      registerOfficialDocTools(scope, store);
    },
  });

  ctx.plugin({
    name: 'workdsh-official-doc-remote',
    inject: ['connection'],
    apply(scope) {
      registerOfficialDocRemote(scope, store);
    },
  });

  ctx.plugin({
    name: 'workdsh-official-doc-prompt',
    inject: ['systemPrompt'],
    apply(scope) {
      scope.effect(
        () =>
          scope.systemPrompt.section({
            name: 'kaiwu:official-doc',
            order: scope.systemPrompt.getSectionOrder('TOOL_REPORT'),
            text: OFFICIAL_DOC_PROMPT,
          }),
        'workdsh.official-doc.prompt',
      );
    },
  });
}
