import type { DocTemplate, DocTemplateSummary, OfficialDoc } from '../types.js';
import { GB9704_TEMPLATE } from './gb9704.js';
import { GDDF_INTERNAL_TEMPLATE } from './gddf-internal.js';

export { GB9704_TEMPLATE } from './gb9704.js';
export { GDDF_INTERNAL_TEMPLATE } from './gddf-internal.js';

/** 默认兜底模板 ID（仅用于未知模板回退；创建公文时必须显式传入）。 */
export const DEFAULT_TEMPLATE_ID = GB9704_TEMPLATE.id;

const TEMPLATE_LIST: readonly DocTemplate[] = [GB9704_TEMPLATE, GDDF_INTERNAL_TEMPLATE];
const TEMPLATE_MAP: ReadonlyMap<string, DocTemplate> = new Map(TEMPLATE_LIST.map((t) => [t.id, t]));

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
    allowedBlocks: t.allowedBlocks,
  }));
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
