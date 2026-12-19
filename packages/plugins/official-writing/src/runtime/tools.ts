import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-tools';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { DocBlock, DocBlockInput, DocEditOp, OfficialDoc } from '../types.js';
import { listTemplateSummaries } from '../templates/index.js';
import type { OfficialDocStore } from './store.js';

export const DOC_TOOL_NAMES = ['doc_create', 'doc_edit', 'doc_read'] as const;

function formatBlockBrief(b: DocBlock): string {
  const kindTag = b.kind === 'heading' ? `heading(L${b.level ?? 1})` : b.kind;
  const preview =
    b.kind === 'table'
      ? `[表格 ${b.table?.headers.length ?? 0}列×${b.table?.rows.length ?? 0}行]`
      : b.text.replace(/\r?\n/g, ' / ').slice(0, 40);
  return `- ${b.id} | ${kindTag} | ${preview}`;
}

function formatBlockFull(b: DocBlock): string {
  const kindTag = b.kind === 'heading' ? `heading(L${b.level ?? 1})` : b.kind;
  if (b.kind === 'table' && b.table) {
    const head = `| ${b.table.headers.join(' | ')} |`;
    const sep = `| ${b.table.headers.map(() => '---').join(' | ')} |`;
    const rows = b.table.rows.map((r) => `| ${r.join(' | ')} |`).join('\n');
    return `[${b.id}] (${kindTag})\n${head}\n${sep}\n${rows}`;
  }
  return `[${b.id}] (${kindTag}): ${b.text}`;
}

function summarizeDoc(doc: OfficialDoc) {
  return {
    doc_id: doc.id,
    title: doc.title,
    doc_type: doc.docType,
    template_id: doc.templateId,
    reserve_header_space: doc.reserveHeaderSpace,
    version: doc.version,
    blocks: doc.blocks.map((b) => ({
      block_id: b.id,
      kind: b.kind,
      ...(b.level !== undefined ? { level: b.level } : {}),
      preview: b.kind === 'table' ? `[表格 ${b.table?.headers.length ?? 0}列×${b.table?.rows.length ?? 0}行]` : b.text.slice(0, 40),
    })),
    check_summary: doc.checkReport.summary,
    issues: doc.checkReport.issues.map((i) => ({
      rule: i.rule,
      severity: i.severity,
      message: i.message,
      ...(i.blockId ? { block_id: i.blockId } : {}),
      ...(i.suggestion ? { suggestion: i.suggestion } : {}),
    })),
  };
}

/** 渲染 `doc_create` / `doc_edit` 喂给模型的回执文本（附紧凑 block_id 索引与检查结果）。 */
export function renderDocReceiptText(actionLabel: string, doc: OfficialDoc): string {
  const { errors, warnings, infos } = doc.checkReport.summary;
  const header = `${actionLabel}：${doc.title.replace(/\r?\n/g, ' / ')}（doc_id=${doc.id}，模板=${doc.templateId}，v${doc.version}，共 ${doc.blocks.length} 块；检查：${errors} 错误 / ${warnings} 警告 / ${infos} 提示）`;
  const indexSection = doc.blocks.length > 0 ? ['块索引（可直接用于 doc_edit）：', ...doc.blocks.map(formatBlockBrief)] : [];
  const issueLines =
    doc.checkReport.issues.length > 0
      ? [
          '规范检查问题：',
          ...doc.checkReport.issues
            .slice(0, 12)
            .map((i) => `- [${i.severity}] ${i.rule}${i.blockId ? ` (${i.blockId})` : ''}: ${i.message}${i.suggestion ? ` → ${i.suggestion}` : ''}`),
        ]
      : [];
  const hint =
    errors > 0
      ? '存在格式错误，请调用 doc_edit 按 block_id 修正后再向用户展示。'
      : `校验通过！在回复正文中写入以下围栏即可渲染公文预览与导出卡片：\n\`\`\`doc-ref\n${doc.id}\n\`\`\``;
  return [header, ...indexSection, ...issueLines, hint].join('\n');
}

/** 渲染 `doc_read` 喂给模型的文本（按 mode 输出 outline / blocks / full + 规范报告）。 */
export function renderDocReadText(
  doc: OfficialDoc,
  mode: 'outline' | 'blocks' | 'full',
  selectedBlocks?: readonly DocBlock[],
): string {
  const { errors, warnings, infos } = doc.checkReport.summary;
  const header = [
    `公文详情：${doc.title.replace(/\r?\n/g, ' / ')}`,
    `doc_id=${doc.id} | template_id=${doc.templateId} | doc_type=${doc.docType} | reserve_header_space=${doc.reserveHeaderSpace} | v${doc.version} | 共 ${doc.blocks.length} 块`,
    `规范检查：${errors} 错误 / ${warnings} 警告 / ${infos} 提示`,
  ];

  const bodyLines: string[] = [];
  if (mode === 'outline') {
    bodyLines.push('【块目录索引（需查看全文请传 mode="full"，需看指定块请传 mode="blocks" + block_ids）】');
    bodyLines.push(...doc.blocks.map(formatBlockBrief));
  } else if (mode === 'blocks') {
    const targets = selectedBlocks ?? [];
    bodyLines.push(`【指定块完整内容（命中 ${targets.length} 块）】`);
    bodyLines.push(...targets.map(formatBlockFull));
  } else {
    bodyLines.push('【全文完整内容块】');
    bodyLines.push(...doc.blocks.map(formatBlockFull));
  }

  const issueLines =
    doc.checkReport.issues.length > 0
      ? [
          '【规范检查问题】',
          ...doc.checkReport.issues.map(
            (i) => `- [${i.severity}] ${i.rule}${i.blockId ? ` (${i.blockId})` : ''}: ${i.message}${i.suggestion ? ` → ${i.suggestion}` : ''}`,
          ),
        ]
      : ['【规范检查问题】无'];

  return [...header, '', ...bodyLines, '', ...issueLines].join('\n');
}

const BLOCK_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: {
      type: 'string',
      required: true,
      description:
        '块类型（须符合所选模板允许范围）：' +
        '【仅 gb9704 电子红头模板】security_level（密级/紧急程度，可选）、header_org（红头发文机关标志，如“××省农业农村厅文件”）、doc_number（发文字号，如“粤农农〔2026〕12号”）、signer（签发人，可选）；' +
        '【通用正文块】salutation（主送，全角冒号结尾）、heading（结构标题，需填 level 1-4）、paragraph（正文，支持 **加粗**）、attachment_note（附件说明）、signature（落款机关，可用换行分行）、date（成文日期 YYYY年M月D日）、contact（联系人）、cc（抄送）、appendix_label（文后附件“附件”标头）、appendix_title（附件标题）、table（表格，需填 table）。',
    },
    text: { type: 'string', required: true, description: '块文本内容（table 块可传空串）。' },
    level: { type: 'integer', description: '仅 heading 必填：1=一、 2=（一） 3=1. 4=（1）。' },
    table: {
      type: 'object',
      additionalProperties: false,
      description: '仅 table 块填写：{ headers: string[], rows: string[][] }。',
      properties: {
        headers: { type: 'array', items: { type: 'string' } },
        rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
} as const;

export function registerOfficialDocTools(ctx: Context, store: OfficialDocStore): void {
  const templateHint = listTemplateSummaries()
    .map((t) => `${t.id}（${t.name}）`)
    .join('、');

  ctx.effect(() =>
    ctx.tools.register(
      defineTool({
        name: 'doc_create',
        description:
          `创建托管公文对象并同步跑模板专属格式与规范检查。可选模板：${templateHint}。` +
          '注意：不同模板的板块结构不同，且创建后模板锁定不可切换；若用户尚未明确指定模板，调用本工具前必须先向用户确认模板！' +
          '创建后返回 doc_id、各段 block_id 索引及校验报告；若存在 error 请用 doc_edit 局部修正，通过后在回复正文中输出 ```doc-ref\\n<doc_id>\\n``` 呈现公文预览与导出卡片（不要在正文重复贴全文）。',
        parameters: {
          title: { type: 'string', required: true, description: '公文标题（支持真实换行分两行；末尾不加句号）。' },
          doc_type: {
            type: 'string',
            description: '文种：notice(通知)/report(报告)/request(请示)/reply(批复)/minutes(纪要)/summary(总结)/letter(函)等，默认 notice。',
          },
          template_id: {
            type: 'string',
            required: true,
            description: `必填：用户确认的版式模板 ID（${templateHint}）。一经创建锁定不可切换。`,
          },
          reserve_header_space: {
            type: 'boolean',
            description: '仅 gddf-internal 等套实体红头纸模板有效：发文类默认 true（标题前空4行），总结/计划可设为 false。',
          },
          blocks: {
            type: 'array',
            required: true,
            description: '结构化公文块列表，按文档顺序排列。',
            items: BLOCK_ITEM_SCHEMA,
          },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: String((value as { _rendered?: string })._rendered ?? JSON.stringify(value)) }],
        },
        presentCall: (args) => ({
          card: 'generic',
          title: `起草公文：${String(args.title ?? '')}`,
          kind: 'edit',
        }),
        async execute(args) {
          const doc = store.create({
            title: String(args.title ?? ''),
            docType: typeof args.doc_type === 'string' ? args.doc_type : undefined,
            templateId: String(args.template_id ?? ''),
            reserveHeaderSpace: typeof args.reserve_header_space === 'boolean' ? args.reserve_header_space : undefined,
            blocks: Array.isArray(args.blocks) ? (args.blocks as unknown as DocBlockInput[]) : [],
          });
          return { ...summarizeDoc(doc), _rendered: renderDocReceiptText('已创建公文', doc) };
        },
      }),
    ),
  );

  ctx.effect(() =>
    ctx.tools.register(
      defineTool({
        name: 'doc_edit',
        description:
          '增量编辑已有托管公文对象（仅改目标片段或元数据，无需重写全文；模板已锁定不可切换），自动递增版本并重跑格式规范检查。修改后正文中的 doc-ref 卡片会自动刷新。',
        parameters: {
          doc_id: { type: 'string', required: true, description: '要编辑的公文 ID（如 doc_xxxxxxxxxx）。' },
          title: { type: 'string', description: '可选：更新公文标题。' },
          doc_type: { type: 'string', description: '可选：更新文种。' },
          reserve_header_space: { type: 'boolean', description: '可选：切换红头留白开关（仅支持套红头留白的模板有效）。' },
          ops: {
            type: 'array',
            description:
              '片段编辑操作列表：replace({ op:"replace", blockId, block }) / insert_after({ op:"insert_after", afterBlockId, blocks })（afterBlockId 为 null 表示插到最前）/ delete({ op:"delete", blockId })。',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                op: { type: 'string', required: true, description: 'replace | insert_after | delete' },
                blockId: { type: 'string', description: 'replace / delete 的目标 block_id。' },
                afterBlockId: { type: 'string', description: 'insert_after 的锚点 block_id（空字符串或省略时插到最前）。' },
                block: BLOCK_ITEM_SCHEMA,
                blocks: { type: 'array', items: BLOCK_ITEM_SCHEMA },
              },
            },
          },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: String((value as { _rendered?: string })._rendered ?? JSON.stringify(value)) }],
        },
        presentCall: (args) => ({
          card: 'generic',
          title: `修改公文片段：${String(args.doc_id ?? '')}`,
          kind: 'edit',
        }),
        async execute(args) {
          const rawOps = Array.isArray(args.ops) ? (args.ops as Record<string, unknown>[]) : [];
          const ops: DocEditOp[] = rawOps.map((raw) => {
            const kind = String(raw.op ?? '');
            if (kind === 'replace') {
              return { op: 'replace', blockId: String(raw.blockId ?? ''), block: raw.block as DocBlockInput };
            }
            if (kind === 'delete') {
              return { op: 'delete', blockId: String(raw.blockId ?? '') };
            }
            if (kind === 'insert_after') {
              const anchor = raw.afterBlockId === null || raw.afterBlockId === undefined || raw.afterBlockId === ''
                ? null
                : String(raw.afterBlockId);
              return {
                op: 'insert_after',
                afterBlockId: anchor,
                blocks: Array.isArray(raw.blocks) ? (raw.blocks as DocBlockInput[]) : [],
              };
            }
            throw new Error(`不支持的编辑操作 op=${kind}。`);
          });

          const doc = store.edit({
            docId: String(args.doc_id ?? ''),
            title: typeof args.title === 'string' ? args.title : undefined,
            docType: typeof args.doc_type === 'string' ? args.doc_type : undefined,
            reserveHeaderSpace: typeof args.reserve_header_space === 'boolean' ? args.reserve_header_space : undefined,
            ops,
          });
          return { ...summarizeDoc(doc), _rendered: renderDocReceiptText('已更新公文', doc) };
        },
      }),
    ),
  );

  ctx.effect(() =>
    ctx.tools.register(
      defineTool({
        name: 'doc_read',
        description:
          '读取托管公文对象并同步返回最新规范检查报告（严禁绕过本工具去读本地存储文件）。' +
          '不传 doc_id 时列出公文库全部已有公文清单；传 doc_id 时按 mode 按需读取：' +
          'outline（默认：元数据 + block_id 目录索引 + 规范检查报告，省上下文）、' +
          'blocks（仅读取 block_ids 指定的若干块完整内容，适合长文定点修改）、' +
          'full（读取全部块完整内容，适合新会话首次接手常规公文）。',
        parameters: {
          doc_id: { type: 'string', description: '可选：公文 ID；省略时返回公文库清单。' },
          mode: { type: 'string', description: '读取粒度：outline（默认）| blocks | full。' },
          block_ids: {
            type: 'array',
            description: '仅 mode="blocks" 时必填：要读取完整内容的 block_id 列表。',
            items: { type: 'string' },
          },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: String((value as { _rendered?: string })._rendered ?? JSON.stringify(value)) }],
        },
        presentCall: (args) => ({
          card: 'generic',
          title: args.doc_id ? `读取公文：${String(args.doc_id)}` : '查看公文库列表',
          kind: 'read',
        }),
        async execute(args) {
          const docId = typeof args.doc_id === 'string' ? args.doc_id.trim() : '';
          if (!docId) {
            const list = store.list();
            const lines =
              list.length === 0
                ? ['公文库暂无公文。']
                : [
                    `公文库共 ${list.length} 篇公文：`,
                    ...list.map(
                      (d) =>
                        `- ${d.id} | 《${d.title.replace(/\r?\n/g, '')}》 | 模板=${d.templateId} | v${d.version} | 更新=${d.updatedAt}`,
                    ),
                  ];
            return {
              _rendered: lines.join('\n'),
              docs: list.map((d) => ({
                doc_id: d.id,
                title: d.title,
                doc_type: d.docType,
                template_id: d.templateId,
                version: d.version,
                updated_at: d.updatedAt,
              })),
            } as never;
          }

          const { doc } = store.check(docId);
          const rawMode = typeof args.mode === 'string' ? args.mode.trim() : 'outline';
          const mode: 'outline' | 'blocks' | 'full' =
            rawMode === 'full' ? 'full' : rawMode === 'blocks' ? 'blocks' : 'outline';

          if (mode === 'blocks') {
            const wanted = new Set(Array.isArray(args.block_ids) ? args.block_ids.map(String) : []);
            const picked = doc.blocks.filter((b) => wanted.has(b.id));
            return {
              ...summarizeDoc(doc),
              mode,
              selected_blocks: picked.map((b) => ({
                id: b.id,
                kind: b.kind,
                text: b.text,
                ...(b.level !== undefined ? { level: b.level } : {}),
                ...(b.table ? { table: { headers: [...b.table.headers], rows: b.table.rows.map((r) => [...r]) } } : {}),
              })),
              _rendered: renderDocReadText(doc, 'blocks', picked),
            };
          }

          if (mode === 'full') {
            return {
              ...summarizeDoc(doc),
              mode,
              full_blocks: doc.blocks.map((b) => ({
                id: b.id,
                kind: b.kind,
                text: b.text,
                ...(b.level !== undefined ? { level: b.level } : {}),
                ...(b.table ? { table: { headers: [...b.table.headers], rows: b.table.rows.map((r) => [...r]) } } : {}),
              })),
              _rendered: renderDocReadText(doc, 'full'),
            };
          }

          return {
            ...summarizeDoc(doc),
            mode,
            _rendered: renderDocReadText(doc, 'outline'),
          };
        },
      }),
    ),
  );
}
