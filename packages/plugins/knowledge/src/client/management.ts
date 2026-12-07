import type { Context } from '@deepseek-ai/cordis';
import type { LibraryTreeEntry } from 'workdsh-contracts/library';
import type { IngestRule, KbAnswer, KbCitation, KbChunkConfig, KbDocument, KbIngestStatus, KbSession, KbTaskReference, KnowledgeBase } from 'workdsh-contracts/knowledge';

/**
 * Knowledge page data client (KB-06).
 *
 * The Web Client never touches the Host `KnowledgeService` directly; it goes
 * through the plugin's own HTTP bridge, exactly like the OCR/library clients.
 * The `{ endpoint, payload }` envelope and `{ ok, value, error }` reply are
 * shared with those plugins so one page convention covers every Praxis panel.
 *
 * The bridge route itself is the Host Remote surface delivered in
 * `src/remote/index.ts`; until it lands a call fails loud (the panel shows the
 * error), never a fake success. This module only owns the browser-side
 * contract, which is inside KB-06's allowed `src/client/` scope.
 */
const path = '/api/workdsh-knowledge';

/** Read-only credential facts for the settings page's "是否已配置" echo. Structurally value-free. */
export interface KbCredentialInfo {
  readonly configured: boolean;
  readonly source?: string;
  readonly writable: boolean;
}

/** 库列表应答（IA-09）：附服务端解析的受信主体 id，页面据此做「我的/组织/共享」分区。 */
export interface KbBasesPage {
  readonly principalId: string;
  /** 治理栈可选化（governance-optional §4.3）：当前运行模式，页面据此呈现单人模式徽标并隐藏授权面板。 */
  readonly mode?: 'governed' | 'single-user';
  /** library-optional（2026-11-05）：资料库插件是否在场，页面据此隐藏「从资料库登记」入口。 */
  readonly libraryAvailable?: boolean;
  readonly bases: readonly KnowledgeBase[];
}

/** 授权面板（IA-09）的库切片：服务端从 base 记录投影，页面不自拼 owner。 */
export interface KbGrantBaseView {
  readonly id: string;
  readonly title: string;
  readonly scope: 'personal' | 'organization';
  readonly ownerPrincipalId: string;
  readonly organizationId: string;
}

export type KbGrantAction = 'read' | 'edit' | 'manage';

/** 一条 grant 的页面视图：`revision` 原样带回，作为下一次 put/revoke 的冲突检测输入。 */
export interface KbGrantView {
  readonly id: string;
  readonly subjectPrincipalId: string;
  readonly actions: readonly KbGrantAction[];
  readonly revision: string;
}

export interface KbGrantMemberView {
  readonly principalId: string;
  readonly role: 'owner' | 'admin' | 'member';
}

/**
 * `grants.list` 应答。`manageable=false` 表示宿主缺少授权枚举能力（携带
 * `diagnostic`）；`membersError` 独立呈现成员目录的失败（单人身份提供方没有
 * 目录，或调用方不是 owner/admin）——两者都是响亮诊断，绝不静默降级为空表。
 */
export interface KbGrantsSnapshot {
  readonly base: KbGrantBaseView;
  readonly manageable: boolean;
  readonly diagnostic?: string;
  readonly members?: readonly KbGrantMemberView[];
  readonly membersError?: string;
  readonly grants: readonly KbGrantView[];
}

/**
 * The settings form's DRAFT as sent to `settings.probe`: exactly the fields the
 * probe measures, nothing else. The credential ref is deliberately absent — the
 * Host fixes it to the engine's one ref, so the page cannot address a foreign
 * credential. `bearer` is the Key typed on this very save (not yet stored).
 */
export interface KbProbeInput {
  readonly engine: 'embedding' | 'rerank';
  readonly endpoint: string;
  readonly protocol?: string;
  readonly model?: string;
  readonly allowSelfSignedTls?: boolean;
  readonly bearer?: string;
}

/** A successful probe: which engine was measured and a human-readable verdict. */
export interface KbProbeResult {
  readonly engine: 'embedding' | 'rerank';
  readonly endpoint: string;
  readonly message: string;
}

/**
 * The preview reply: provisional chunks plus parser diagnostics. Contract
 * shape — `Omit<KbChunk, 'id' | 'documentId'>` (kbId/ordinal/content/
 * contextHeader?/start/end in converted-markdown code-point coordinates); the
 * Host Remote forwards the service result verbatim.
 */
export interface KbPreviewResult {
  readonly chunks: readonly {
    readonly kbId: string;
    readonly ordinal: number;
    readonly content: string;
    readonly contextHeader?: string;
    readonly start: number;
    readonly end: number;
  }[];
  readonly diagnostics: readonly string[];
}

const invoke = async <T>(endpoint: string, payload: unknown, signal?: AbortSignal): Promise<T> => {
  const timeout = AbortSignal.timeout(60_000);
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  // 非 JSON 应答（如网关 404 的纯文本）不裸抛 SyntaxError，折叠成领域错误让页面正常呈现。
  const result = await response.json().catch(() => undefined) as { ok?: boolean; value?: T; error?: { code?: string; message?: string } } | undefined;
  if (!result?.ok) {
    const error = new Error(result?.error?.message ?? `知识库操作失败（HTTP ${response.status}）。`) as Error & { code?: string };
    error.code = result?.error?.code;
    throw error;
  }
  return result.value as T;
};

export function createKnowledgeClient(_ctx: Context, lifetime?: AbortSignal) {
  return {
    /** Base list for the page sidebar; the model reaches the same data through the service, never this route. */
    listBases: () => invoke<KbBasesPage>('bases.list', {}, lifetime),
    /**
     * 页面建库：与模型 `kb_create` 工具同一个服务端 `createBase`，页面给标题与
     * 可选描述（可选规则切片，缺省字段由服务端默认值补齐）。
     */
    createBase: (title: string, description?: string, rule?: {
      formats?: readonly string[];
      maxBytes?: number;
      namePattern?: string;
      dedup?: 'sha256' | 'name+size' | 'none';
      metadataRequired?: readonly string[];
      metadataKeys?: readonly string[];
      chunk?: { size?: number; overlap?: number; strategy?: string; maxChunks?: number };
      vector?: boolean;
      maxAttempts?: number;
    }) => {
      const cleanDescription = (description ?? '').trim();
      return invoke<KnowledgeBase>('bases.create', {
        title,
        ...(cleanDescription ? { description: cleanDescription } : {}),
        ...(rule === undefined ? {} : { rule }),
      }, lifetime);
    },
    /**
     * 页面「设置」（v11 补）：改名称/描述，与模型工具同一个服务端 `updateBase`。
     * 改名时服务端同步重命名映射的资料库文件夹；只传实际要改的字段。
     */
    updateBase: (kbId: string, patch: { readonly title?: string; readonly description?: string }) =>
      invoke<KnowledgeBase>('bases.update', { kb_id: kbId, ...patch }, lifetime),
    /**
     * 页面「删除」：服务端归档（AGENTS.md 删除即归档），仅改状态，库内文档与
     * 资料库源文件全部保留，因此可恢复。
     */
    archiveBase: (kbId: string) => invoke<KnowledgeBase>('bases.archive', { kb_id: kbId }, lifetime),
    /** 恢复归档（v9 补）：只把状态改回 active、解除只读，不重建文件夹也不重跑入库。 */
    restoreBase: (kbId: string) => invoke<KnowledgeBase>('bases.restore', { kb_id: kbId }, lifetime),
    /**
     * 彻底删除（2026-11-09 用户指令）：库 + 全部文档 + 资料库对应目录与文档，
     * 不可恢复。仅归档分组行暴露；客户端二次确认后调用。
     */
    purgeBase: async (kbId: string): Promise<void> => {
      await invoke<{ ok: boolean }>('bases.purge', { kb_id: kbId }, lifetime);
    },
    listDocuments: (kbId: string, status?: KbIngestStatus) =>
      invoke<readonly KbDocument[]>('documents.list', status === undefined ? { kb_id: kbId } : { kb_id: kbId, status }, lifetime),
    documentStatus: (kbId: string, documentId: string) => invoke<KbDocument>('document.status', { kb_id: kbId, document_id: documentId }, lifetime),
    getRule: (kbId: string) => invoke<IngestRule>('rule.get', { kb_id: kbId }, lifetime),
    updateRule: (kbId: string, rule: {
      formats: readonly string[];
      maxBytes: number;
      namePattern?: string;
      dedup: 'sha256' | 'name+size' | 'none';
      metadataRequired: readonly string[];
      metadataKeys: readonly string[];
      chunk: { size: number; overlap: number; strategy: string; maxChunks: number };
      vector: boolean;
      maxAttempts: number;
    }) => invoke<IngestRule>('rule.update', { kb_id: kbId, rule }, lifetime),
    search: (kbId: string, text: string, topK?: number, metadata?: Readonly<Record<string, string>>) =>
      invoke<{ readonly citations: readonly KbCitation[] }>(
        'search',
        {
          kb_id: kbId,
          text,
          ...(topK === undefined ? {} : { top_k: topK }),
          // 元数据过滤（2026-11-11）：全键精确匹配；text 同时命中元数据值。
          ...(metadata === undefined || Object.keys(metadata).length === 0 ? {} : { metadata }),
        },
        lifetime,
      ),
    ask: (kbId: string, text: string, sessionId?: string, topK?: number) =>
      invoke<{ readonly answer: KbAnswer }>(
        'ask',
        { kb_id: kbId, text, ...(sessionId === undefined ? {} : { session_id: sessionId }), ...(topK === undefined ? {} : { top_k: topK }) },
        lifetime,
      ),
    listSessions: (kbId: string) => invoke<readonly KbSession[]>('sessions.list', { kb_id: kbId }, lifetime),
    /** 会话勾选（v9）：composer 勾选的知识库，随 Harness 会话持久化。 */
    taskSelection: (sessionId: string) => invoke<readonly KbTaskReference[]>('selection.get', { session_id: sessionId }, lifetime),
    setTaskSelection: (sessionId: string, kbIds: readonly string[]) =>
      invoke<readonly KbTaskReference[]>('selection.set', { session_id: sessionId, kb_ids: kbIds }, lifetime),
    /** 默认问答库（M2 优化二）：按主体持久化，新对话自动带入。 */
    defaultSelection: () => invoke<readonly KbTaskReference[]>('default.get', {}, lifetime),
    setDefaultSelection: (kbIds: readonly string[]) =>
      invoke<readonly KbTaskReference[]>('default.set', { kb_ids: kbIds }, lifetime),
    /** 已入库文档的分块预览（v8）：只读，不产生入库与索引。 */
    previewDocument: (kbId: string, documentId: string, overrides?: Partial<KbChunkConfig>) =>
      invoke<KbPreviewResult>(
        'documents.preview',
        { kb_id: kbId, document_id: documentId, ...(overrides === undefined ? {} : { overrides }) },
        lifetime,
      ),
    /** 资料库节点枚举（登记选择器用）：只读转发注入的 library 服务。 */
    listLibraryNodes: (parentId?: string) =>
      invoke<readonly LibraryTreeEntry[]>('library.nodes', parentId === undefined ? {} : { parent_id: parentId }, lifetime),
    /** 登记式入库：资料库资产 → 该知识库（幂等 operationId 服务端生成）。 */
    attachAsset: (kbId: string, assetId: string, revisionId: string | undefined, name: string) =>
      invoke<KbDocument>(
        'documents.attach',
        { kb_id: kbId, asset_id: assetId, name, ...(revisionId === undefined ? {} : { revision_id: revisionId }) },
        lifetime,
      ),
    /** 页面直传上传：文件字节在浏览器读为 canonical base64，Host 解码后走 bytes 模式入库。 */
    uploadDocument: (
      kbId: string,
      name: string,
      base64: string,
      metadata?: Readonly<Record<string, string>>,
      relativePath?: string,
    ) =>
      invoke<KbDocument>(
        'documents.upload',
        {
          kb_id: kbId,
          name,
          base64,
          ...(metadata === undefined ? {} : { metadata }),
          ...(relativePath === undefined ? {} : { relative_path: relativePath }),
        },
        lifetime,
      ),
    /** 删除一篇终态文档：库内记录、分块与索引数据移除；原件随文档回收。 */
    removeDocument: (kbId: string, documentId: string) =>
      invoke<void>('documents.remove', { kb_id: kbId, document_id: documentId }, lifetime),
    /**
     * 下载原件（M2 优化一/三）：Host 回 canonical base64 + 文件名 + 媒体类型，
     * 浏览器据此拼 Blob 直接下载。原件在共享存储里，别人的上传同样可取。
     */
    downloadDocument: (kbId: string, documentId: string) =>
      invoke<{ readonly file_name: string; readonly media_type: string; readonly base64: string }>(
        'documents.download',
        { kb_id: kbId, document_id: documentId },
        lifetime,
      ),
    // Credential bridge. The page passes the engine selector only: the Host
    // fixes the refs (WORKDSH_KB_EMBEDDING_API_KEY / WORKDSH_KB_RERANK_API_KEY)
    // exactly like the settings form does, and every reply carries presence
    // facts only — never the Key itself.
    credentialDescribe: (engine: 'embedding' | 'rerank') => invoke<KbCredentialInfo>('credential.describe', { engine }, lifetime),
    credentialSet: (engine: 'embedding' | 'rerank', value: string) => invoke<KbCredentialInfo>('credential.set', { engine, value }, lifetime),
    credentialUnset: (engine: 'embedding' | 'rerank') => invoke<KbCredentialInfo>('credential.unset', { engine }, lifetime),
    /**
     * 保存前探测（KB-06 补）：把设置表单的草稿端点/协议/模型/Key 交给服务端，
     * 用与真实检索完全相同的适配器实测一次。返回成功即代表真的连通，页面才写配置；
     * 失败抛出带 `code` 的 Error（KB_PARSE_FAILED / KB_RETRIEVAL_*），页面原样展示。
     */
    probeSettings: (payload: KbProbeInput) => invoke<KbProbeResult>('settings.probe', payload, lifetime),
    // ── 成员授权面板（IA-09）：全部落在官方 workdshAccess grant 契约方法上。 ──
    /** 授权快照：面板可见性即本调用结果（manage 持有者才拿得到 manageable=true）。 */
    listGrants: (kbId: string) => invoke<KbGrantsSnapshot>('grants.list', { kb_id: kbId }, lifetime),
    /** 授权：同一主体复用同一条 grant 记录（服务端确定性 id），带当前 revision 做冲突检测。 */
    putGrant: (kbId: string, subjectPrincipalId: string, actions: readonly KbGrantAction[], expectedRevision?: string) =>
      invoke<KbGrantView>(
        'grants.put',
        {
          kb_id: kbId,
          subject_principal_id: subjectPrincipalId,
          actions,
          ...(expectedRevision === undefined ? {} : { expected_revision: expectedRevision }),
        },
        lifetime,
      ),
    /** 撤权：未命中幂等成功；带当前 revision 做冲突检测。 */
    revokeGrant: (kbId: string, grantId: string, expectedRevision?: string) =>
      invoke<{ readonly revoked: boolean }>(
        'grants.revoke',
        { kb_id: kbId, grant_id: grantId, ...(expectedRevision === undefined ? {} : { expected_revision: expectedRevision }) },
        lifetime,
      ),
    // ── ADR-0039 账号级对外 MCP 令牌：状态只回哈希指纹；轮换经官方 authorization
    // flow 回明文；2026-11-18 修订后 `reveal` 可再取本人明文（密文留存）。──
    mcpTokenStatus: () => invoke<
      | { readonly applicable: false; readonly endpoint: string; readonly diagnostic: string; readonly mode?: 'single-user' }
      | { readonly applicable: true; readonly endpoint: string; readonly token?: { readonly fingerprint: string; readonly createdAt: string; readonly copyable: boolean } }
    >('mcp.token.status', {}, lifetime),
    mcpTokenRotate: () => invoke<{ readonly token: string; readonly endpoint: string }>('mcp.token.rotate', {}, lifetime),
    mcpTokenReveal: () => invoke<{ readonly endpoint: string; readonly token?: string }>('mcp.token.reveal', {}, lifetime),
    mcpTokenRevoke: () => invoke<{ readonly endpoint: string; readonly revoked: boolean }>('mcp.token.revoke', {}, lifetime),
  };
}
export type KnowledgeClient = ReturnType<typeof createKnowledgeClient>;
