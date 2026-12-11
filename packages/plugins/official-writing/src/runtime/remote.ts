import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import { convertToMarkdown } from 'workdsh-converters';
import { renderOfficialDocx } from '../export/docx.js';
import { listTemplates } from '../templates/index.js';
import type { DocBlock, OfficialDocType } from '../types.js';
import { parseTextToDocDraft, type OfficialDocStore } from './store.js';

export const OFFICIAL_DOC_API_PATH = '/api/workdsh-official-doc';

function ok<T>(value: T): Response {
  return Response.json({ ok: true, value });
}

function fail(message: string, status = 400): Response {
  return Response.json({ ok: false, error: message }, { status });
}

export async function handleOfficialDocRequest(
  store: OfficialDocStore,
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  try {
    switch (endpoint) {
      case 'templates.list':
        return ok(listTemplates());

      case 'docs.list':
        return ok(store.list());

      case 'docs.get': {
        const id = String(payload.id ?? '');
        const doc = store.get(id);
        return doc ? ok(doc) : fail(`未找到公文 ${id}`, 404);
      }

      case 'docs.save': {
        const doc = store.save({
          docId: String(payload.docId ?? ''),
          title: String(payload.title ?? ''),
          docType: String(payload.docType ?? 'notice') as OfficialDocType,
          reserveHeaderSpace: Boolean(payload.reserveHeaderSpace),
          blocks: Array.isArray(payload.blocks) ? (payload.blocks as DocBlock[]) : [],
        });
        return ok(doc);
      }

      case 'docs.delete': {
        const id = String(payload.id ?? '');
        return ok({ deleted: store.delete(id) });
      }

      case 'docs.check': {
        const id = String(payload.id ?? '');
        const { doc } = store.check(id);
        return ok(doc);
      }

      case 'docs.export': {
        const id = String(payload.id ?? '');
        const doc = store.get(id);
        if (!doc) return fail(`未找到公文 ${id}`, 404);
        const rendered = await renderOfficialDocx(doc);
        return ok({
          fileName: rendered.fileName,
          mimeType: rendered.mimeType,
          base64: Buffer.from(rendered.bytes).toString('base64'),
        });
      }

      case 'docs.importDocx': {
        const fileName = String(payload.fileName ?? '导入公文.docx');
        const base64 = String(payload.base64 ?? '');
        const templateId = typeof payload.templateId === 'string' && payload.templateId ? payload.templateId : 'gb9704';
        if (!base64) return fail('文件内容不能为空');
        const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
        if (bytes.byteLength === 0 || bytes.byteLength > 20 * 1024 * 1024) {
          return fail('文件大小超出限制（最大 20MB）');
        }
        const converted = await convertToMarkdown('docx', bytes);
        const fallbackTitle = fileName.replace(/\.[^.]+$/, '') || '导入公文';
        const parsed = parseTextToDocDraft(converted.markdown, fallbackTitle);
        const doc = store.create({
          title: parsed.title,
          docType: 'notice',
          templateId,
          blocks: parsed.blocks,
        });
        return ok(doc);
      }

      default:
        return fail(`未知接口：${endpoint}`, 404);
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), 400);
  }
}

export function registerOfficialDocRemote(ctx: Context, store: OfficialDocStore): void {
  const unregister = ctx.connection.fetch.register({
    path: OFFICIAL_DOC_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request: Request) => {
      if (request.method !== 'POST') return fail('仅支持 POST 请求', 405);
      let body: { endpoint?: string; payload?: Record<string, unknown> } = {};
      try {
        body = (await request.json()) as { endpoint?: string; payload?: Record<string, unknown> };
      } catch {
        return fail('请求体不是合法 JSON');
      }
      return handleOfficialDocRequest(store, String(body.endpoint ?? ''), body.payload ?? {});
    },
  });
  ctx.effect(() => unregister, 'workdsh.official-doc.fetch');
}
