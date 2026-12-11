import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type {
  DocBlock,
  DocBlockInput,
  DocBlockKind,
  DocCheckReport,
  DocEditOp,
  OfficialDoc,
  OfficialDocType,
} from '../types.js';
import { VALID_BLOCK_KINDS } from '../types.js';
import { checkOfficialDoc } from '../rules/check.js';
import { DEFAULT_TEMPLATE_ID, findTemplate, resolveTemplate } from '../templates/index.js';

export interface CreateDocInput {
  readonly title: string;
  readonly docType?: OfficialDocType;
  readonly templateId: string;
  readonly reserveHeaderSpace?: boolean;
  readonly blocks: readonly DocBlockInput[];
}

export interface EditDocInput {
  readonly docId: string;
  readonly title?: string;
  readonly docType?: OfficialDocType;
  readonly reserveHeaderSpace?: boolean;
  readonly ops?: readonly DocEditOp[];
}

export interface SaveDocInput {
  readonly docId: string;
  readonly title: string;
  readonly docType: OfficialDocType;
  readonly reserveHeaderSpace: boolean;
  readonly blocks: readonly DocBlock[];
}

function makeBlockId(): string {
  return `b_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
}

function normalizeMultiline(value: string): string {
  return value.replace(/\\r\\n|\\n|\r\n/g, '\n').trim();
}

function normalizeBlockInput(input: DocBlockInput, existingId?: string): DocBlock {
  if (!input || typeof input !== 'object') {
    throw new Error('内容块必须是对象（{ kind, text, level?, table? }）。');
  }
  if (!VALID_BLOCK_KINDS.includes(input.kind)) {
    throw new Error(`非法的块类型 kind=${JSON.stringify(input.kind)}。合法值：${VALID_BLOCK_KINDS.join('、')}。`);
  }
  const text = typeof input.text === 'string' ? normalizeMultiline(input.text) : '';
  const level =
    input.kind === 'heading'
      ? ((input.level === 1 || input.level === 2 || input.level === 3 || input.level === 4 ? input.level : 1) as 1 | 2 | 3 | 4)
      : undefined;
  return {
    id: existingId ?? makeBlockId(),
    kind: input.kind,
    text,
    ...(level !== undefined ? { level } : {}),
    ...(input.kind === 'table' && input.table ? { table: input.table } : {}),
  };
}

/**
 * 将纯文本 / Markdown（如上传 `.docx` 经 converters 解析后的文本）粗分类为结构化公文块，
 * 供「导入已有公文」进入托管对象。
 */
export function parseTextToDocDraft(rawText: string, fallbackTitle = '导入公文'): { title: string; blocks: DocBlockInput[] } {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, '').trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return { title: fallbackTitle, blocks: [] };
  }

  let title = fallbackTitle;
  let startIndex = 0;
  // 首行若不是主送/序号/附件/落款，则视为公文标题
  const first = lines[0]!;
  if (!first.endsWith('：') && !/^[一二三四五六七八九十]+、/.test(first) && first.length <= 60) {
    title = first;
    startIndex = 1;
  }

  const blocks: DocBlockInput[] = [];
  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i]!;
    let kind: DocBlockKind = 'paragraph';
    let level: 1 | 2 | 3 | 4 | undefined;

    if (i === startIndex && line.endsWith('：') && line.length <= 40) {
      kind = 'salutation';
    } else if (/^[一二三四五六七八九十百]+、/.test(line)) {
      kind = 'heading';
      level = 1;
    } else if (/^（[一二三四五六七八九十百]+）/.test(line)) {
      kind = 'heading';
      level = 2;
    } else if (/^\d+[.．]/.test(line) && line.length <= 50) {
      kind = 'heading';
      level = 3;
    } else if (/^（\d+）/.test(line) && line.length <= 50) {
      kind = 'heading';
      level = 4;
    } else if (/^附件[：:]/.test(line)) {
      kind = 'attachment_note';
    } else if (/^抄送[：:]/.test(line)) {
      kind = 'cc';
    } else if (/^[（(]联系人[：:]/.test(line)) {
      kind = 'contact';
    } else if (/^\d{4}年\d{1,2}月\d{1,2}日$/.test(line)) {
      kind = 'date';
    } else if (line === '附件' || /^附件\s*\d+$/.test(line)) {
      kind = 'appendix_label';
    }

    blocks.push(level !== undefined ? { kind, text: line, level } : { kind, text: line });
  }

  return { title, blocks };
}

/**
 * 轻量托管公文对象存储（同 M3 `DiagramStore` 范式）：
 * 单 JSON 文件原子写盘（tmp + renameSync），无外部数据库依赖。
 */
export class OfficialDocStore {
  private readonly records = new Map<string, OfficialDoc>();
  private readonly filePath: string | undefined;

  constructor(storageFile?: string) {
    this.filePath = storageFile;
    if (storageFile && existsSync(storageFile)) {
      try {
        const raw = JSON.parse(readFileSync(storageFile, 'utf8')) as Record<string, OfficialDoc>;
        for (const [id, doc] of Object.entries(raw)) {
          if (doc && typeof doc.id === 'string' && Array.isArray(doc.blocks)) {
            this.records.set(id, doc);
          }
        }
      } catch {
        // 损坏文件静默忽略，下次写入覆盖
      }
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload: Record<string, OfficialDoc> = {};
    for (const [id, doc] of this.records) {
      payload[id] = doc;
    }
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    renameSync(tmp, this.filePath);
  }

  list(): readonly OfficialDoc[] {
    return [...this.records.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): OfficialDoc | undefined {
    return this.records.get(id);
  }

  delete(id: string): boolean {
    const removed = this.records.delete(id);
    if (removed) this.persist();
    return removed;
  }

  create(input: CreateDocInput): OfficialDoc {
    const template = findTemplate(input.templateId);
    if (!template) {
      throw new Error(`必须指定有效的公文模板 templateId（收到：${JSON.stringify(input.templateId)}）。`);
    }
    const templateId = template.id;
    const title = normalizeMultiline(input.title ?? '') || '未命名公文';
    const docType = (input.docType ?? 'notice').trim() || 'notice';
    const reserveHeaderSpace =
      template.titleBlankLinesBefore > 0
        ? typeof input.reserveHeaderSpace === 'boolean'
          ? input.reserveHeaderSpace
          : true
        : false;
    const blocks = (input.blocks ?? []).map((b) => normalizeBlockInput(b));
    const now = new Date().toISOString();
    const id = `doc_${randomUUID().replaceAll('-', '').slice(0, 10)}`;

    const draftBase = { id, templateId, docType, title, reserveHeaderSpace, blocks, version: 1, createdAt: now, updatedAt: now };
    const checkReport = checkOfficialDoc(draftBase, template);
    const doc: OfficialDoc = { ...draftBase, checkReport };
    this.records.set(id, doc);
    this.persist();
    return doc;
  }

  edit(input: EditDocInput): OfficialDoc {
    const existing = this.records.get(input.docId);
    if (!existing) {
      throw new Error(`未找到公文对象 ${input.docId}，请先调用 doc_create 创建。`);
    }

    // 模板一经创建即锁定，不允许切换
    const template = resolveTemplate(existing.templateId);
    const title = input.title !== undefined ? normalizeMultiline(input.title) || existing.title : existing.title;
    const docType = input.docType !== undefined ? input.docType.trim() || existing.docType : existing.docType;
    const reserveHeaderSpace =
      template.titleBlankLinesBefore > 0
        ? input.reserveHeaderSpace !== undefined
          ? input.reserveHeaderSpace
          : existing.reserveHeaderSpace
        : false;

    const nextBlocks: DocBlock[] = [...existing.blocks];
    for (const op of input.ops ?? []) {
      if (op.op === 'replace') {
        const idx = nextBlocks.findIndex((b) => b.id === op.blockId);
        if (idx === -1) throw new Error(`未找到要替换的块 blockId=${op.blockId}。`);
        nextBlocks[idx] = normalizeBlockInput(op.block, op.blockId);
      } else if (op.op === 'delete') {
        const idx = nextBlocks.findIndex((b) => b.id === op.blockId);
        if (idx === -1) throw new Error(`未找到要删除的块 blockId=${op.blockId}。`);
        nextBlocks.splice(idx, 1);
      } else if (op.op === 'insert_after') {
        const inserted = op.blocks.map((b) => normalizeBlockInput(b));
        if (op.afterBlockId === null) {
          nextBlocks.unshift(...inserted);
        } else {
          const idx = nextBlocks.findIndex((b) => b.id === op.afterBlockId);
          if (idx === -1) throw new Error(`未找到插入锚点 afterBlockId=${op.afterBlockId}。`);
          nextBlocks.splice(idx + 1, 0, ...inserted);
        }
      }
    }

    const version = existing.version + 1;
    const updatedAt = new Date().toISOString();
    const base = {
      ...existing,
      title,
      docType,
      reserveHeaderSpace,
      blocks: nextBlocks,
      version,
      updatedAt,
    };
    const checkReport = checkOfficialDoc(base, template);
    const updated: OfficialDoc = { ...base, checkReport };
    this.records.set(updated.id, updated);
    this.persist();
    return updated;
  }

  /** 供工作台人工直接编辑整篇保存（模板锁定不可切换；保持已有 blockId，新块自动分配）。 */
  save(input: SaveDocInput): OfficialDoc {
    const existing = this.records.get(input.docId);
    if (!existing) {
      throw new Error(`未找到公文对象 ${input.docId}。`);
    }
    const template = resolveTemplate(existing.templateId);
    const blocks = input.blocks.map((b) => normalizeBlockInput(b, b.id || undefined));
    const version = existing.version + 1;
    const updatedAt = new Date().toISOString();
    const base = {
      ...existing,
      title: normalizeMultiline(input.title) || existing.title,
      docType: input.docType.trim() || existing.docType,
      reserveHeaderSpace: template.titleBlankLinesBefore > 0 ? input.reserveHeaderSpace : false,
      blocks,
      version,
      updatedAt,
    };
    const checkReport = checkOfficialDoc(base, template);
    const updated: OfficialDoc = { ...base, checkReport };
    this.records.set(updated.id, updated);
    this.persist();
    return updated;
  }

  /** 重跑规范检查并返回最新对象。 */
  check(docId: string): { doc: OfficialDoc; report: DocCheckReport } {
    const existing = this.records.get(docId);
    if (!existing) {
      throw new Error(`未找到公文对象 ${docId}。`);
    }
    const report = checkOfficialDoc(existing);
    const updated: OfficialDoc = { ...existing, checkReport: report };
    this.records.set(docId, updated);
    this.persist();
    return { doc: updated, report };
  }
}

export function resolveDefaultStorageFile(): string {
  const base = process.env.DSH_HOME || join(tmpdir(), 'workdsh-official-docs');
  return join(base, 'workdsh-official-docs', 'docs.json');
}
