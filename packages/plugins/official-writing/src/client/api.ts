import type { DocBlock, DocTemplate, OfficialDoc, OfficialDocType } from '../types.js';

export const OFFICIAL_DOC_API_PATH = '/api/workdsh-official-doc';

interface RpcResponse<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

async function rpc<T>(endpoint: string, payload: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(OFFICIAL_DOC_API_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }),
  });
  const data = (await res.json()) as RpcResponse<T>;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  }
  return data.value as T;
}

export interface ExportDocxResult {
  readonly fileName: string;
  readonly mimeType: string;
  readonly base64: string;
}

export const officialDocApi = {
  listTemplates: () => rpc<DocTemplate[]>('templates.list'),
  listDocs: () => rpc<OfficialDoc[]>('docs.list'),
  getDoc: (id: string) => rpc<OfficialDoc>('docs.get', { id }),
  saveDoc: (input: {
    docId: string;
    title: string;
    docType: OfficialDocType;
    reserveHeaderSpace: boolean;
    blocks: readonly DocBlock[];
  }) => rpc<OfficialDoc>('docs.save', input as unknown as Record<string, unknown>),
  deleteDoc: (id: string) => rpc<{ deleted: boolean }>('docs.delete', { id }),
  checkDoc: (id: string) => rpc<OfficialDoc>('docs.check', { id }),
  exportDoc: (id: string) => rpc<ExportDocxResult>('docs.export', { id }),
  importDocx: (fileName: string, base64: string, templateId?: string) =>
    rpc<OfficialDoc>('docs.importDocx', { fileName, base64, templateId }),
};

/** 浏览器触发 `.docx` 下载。 */
export function downloadBase64Docx(result: ExportDocxResult): void {
  const binary = atob(result.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: result.mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 读取浏览器上传文件为 base64。 */
export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

/** 打开公文工作台并聚焦到指定 docId 或切换至模板库。 */
export const OPEN_DOC_EVENT = 'kaiwu:official-doc:open';
export const OPEN_TEMPLATES_EVENT = 'kaiwu:official-doc:open-templates';
let pendingOpenDocId: string | undefined;
let pendingOpenTab: 'docs' | 'templates' | undefined;
let pendingOpenTemplateId: string | undefined;

export function peekPendingWorkbenchTab(): 'docs' | 'templates' | undefined {
  return pendingOpenTab;
}

export function consumePendingOpenDocId(): string | undefined {
  const id = pendingOpenDocId;
  pendingOpenDocId = undefined;
  return id;
}

export function consumePendingOpenTemplates(): { openTemplates: boolean; templateId?: string } {
  const openTemplates = pendingOpenTab === 'templates';
  const templateId = pendingOpenTemplateId;
  pendingOpenTab = undefined;
  pendingOpenTemplateId = undefined;
  return { openTemplates, templateId };
}

export function dispatchOpenDocInWorkbench(docId: string): void {
  pendingOpenDocId = docId;
  pendingOpenTab = 'docs';
  pendingOpenTemplateId = undefined;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_DOC_EVENT, { detail: { docId } }));
  }
}

export function dispatchOpenTemplatesInWorkbench(templateId?: string): void {
  pendingOpenDocId = undefined;
  pendingOpenTab = 'templates';
  pendingOpenTemplateId = templateId;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_TEMPLATES_EVENT, { detail: { templateId } }));
  }
}
