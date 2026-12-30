import { docTypeLabel, type DocTemplate, type DocTemplateSummary, type OfficialDoc } from '../types.js';
import { GB9704_TEMPLATE } from './gb9704.js';
import { GDDF_INTERNAL_TEMPLATE } from './gddf-internal.js';

export { GB9704_TEMPLATE } from './gb9704.js';
export { GDDF_INTERNAL_TEMPLATE } from './gddf-internal.js';

/** 默认兜底模板 ID（仅用于未知模板回退；创建公文时必须显式传入）。 */
export const DEFAULT_TEMPLATE_ID = GB9704_TEMPLATE.id;

const TEMPLATE_LIST: readonly DocTemplate[] = [GB9704_TEMPLATE, GDDF_INTERNAL_TEMPLATE];
const TEMPLATE_MAP: ReadonlyMap<string, DocTemplate> = new Map(TEMPLATE_LIST.map((t) => [t.id, t]));

/** 模板红头模式文案（单一真源，弹窗与模板库共用）。 */
export function templateRedHeaderLabel(template: DocTemplate): string {
  return template.electronicHeader
    ? '电子红头（红头 + 字号 + 红线）'
    : `无电子红头（空 ${template.titleBlankLinesBefore} 行套实体红头纸）`;
}

/** 列出全部内建模板（完整定义）。 */
export function listTemplates(): readonly DocTemplate[] {
  return TEMPLATE_LIST;
}

/** 列出全部模板摘要（供 UI / 工具返回）。 */
export function listTemplateSummaries(): readonly DocTemplateSummary[] {
  return TEMPLATE_LIST.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    supportsElectronicHeader: t.electronicHeader !== undefined,
    defaultReserveHeaderSpace: t.titleBlankLinesBefore > 0,
    redHeaderLabel: templateRedHeaderLabel(t),
    allowedBlocks: t.allowedBlocks,
    draftRecipe: t.draftRecipe,
  }));
}

/**
 * 全仓唯一公文起草配方生成函数（B5-004）。
 * 输入框模板弹窗与工作台「用此模板去对话起草」必须调用同一个函数，严禁各处抄写提示词。
 */
export function buildTemplateDraftPrompt(template: DocTemplate): string {
  const { draftRecipe } = template;
  const docLabel = docTypeLabel(draftRecipe.defaultDocType);
  return [
    `请使用「${template.name}」（template_id: ${template.id}）模板起草一份公文。`,
    `- 适用场景：${draftRecipe.scenario}`,
    `- 建议文种：${docLabel}（${draftRecipe.defaultDocType}）`,
    `- 核心要素：${draftRecipe.coreElements.join('、')}`,
    `- 版式选项：${draftRecipe.templateOptions.join('；')}`,
    `- 材料指引：${draftRecipe.attachmentHint}`,
    '本次主题与具体要求：',
  ].join('\n');
}

/**
 * 将起草配方写入输入框文本的纯函数。
 * 默认 append 保护已有草稿，严禁静默覆盖用户输入。
 */
export function applyDraftText(existing: string, prompt: string, mode: 'append' | 'replace' = 'append'): string {
  if (mode === 'replace' || existing.trim().length === 0) return prompt;
  return `${existing.replace(/\s+$/, '')}\n\n${prompt}`;
}

/** 按 ID 获取模板；未找到返回 undefined。 */
export function findTemplate(id: string): DocTemplate | undefined {
  return TEMPLATE_MAP.get(id);
}

/** 按 ID 获取模板；缺省或未知时回退到默认模板。 */
export function resolveTemplate(id?: string): DocTemplate {
  if (id && TEMPLATE_MAP.has(id)) return TEMPLATE_MAP.get(id)!;
  return GB9704_TEMPLATE;
}

/** 根据模板内置样例构造预览用 `OfficialDoc`（纯函数，供前端模板库直接渲染）。 */
export function buildTemplateSampleDoc(template: DocTemplate): OfficialDoc {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id: `sample_${template.id}`,
    templateId: template.id,
    docType: template.sample.docType,
    title: template.sample.title,
    reserveHeaderSpace: template.sample.reserveHeaderSpace,
    blocks: template.sample.blocks.map((b, i) => ({
      id: `s_${i + 1}`,
      kind: b.kind,
      text: b.text,
      ...(b.level !== undefined ? { level: b.level } : {}),
      ...(b.table ? { table: b.table } : {}),
    })),
    version: 1,
    checkReport: {
      docVersion: 1,
      templateId: template.id,
      issues: [],
      summary: { errors: 0, warnings: 0, infos: 0 },
    },
    createdAt: now,
    updatedAt: now,
  };
}
