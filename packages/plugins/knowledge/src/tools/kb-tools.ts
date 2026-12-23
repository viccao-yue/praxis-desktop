/**
 * Knowledge-base model tools.
 *
 * Six model-facing tools — `kb_create` / `kb_upload` / `kb_status` /
 * `kb_retry` / `kb_search` / `kb_ask` — over the single `KnowledgeService`
 * (never a second state source). Registration goes through `defineTool` so each
 * tool is picked up by the official prompt assembly automatically; the plugin
 * never injects a `systemPrompt` section for them. The
 * `listBases`/`getBase`/`getRule`/`listDocuments`/`listSessions`/`previewDocument`
 * service reads stay page-Remote-only — the Harness-side model gets
 * its kbId from `kb_create`'s receipt or the page context.
 *
 * Tool-layer input mapping: tools never receive raw bytes. The
 * `kb_upload` schema accepts `{ kb_id, ref: { asset_id? | host_path? },
 * name, metadata? }` — `ref.asset_id` becomes a `KbUploadInput.attach`
 * registration (no byte copy), `ref.host_path` is resolved to bytes through the
 * official `ctx.fs` before constructing `KbUploadInput`. The schema has NO
 * `parent_id`: the KB→library folder mapping is server-held.
 * `kb_ask` has NO `session_id` parameter — the server merges asks from the
 * same Harness session via `ActorContext.sessionId` (contract §ask).
 *
 * Caller identity follows the OCR tools pattern: resolve the ActorContext from
 * the calling Session via `ctx.workdshIdentity.resolve({ sessionId })`. The
 * access plugin's `ToolAccessBridge` centrally binds/authorizes the actor on
 * `tools/pre-execute`; this module only declares `inject`.
 *
 * Every tool declares the three-layer result split: the
 * canonical JSON (`output.schema`), the domain receipt text (`output.render`)
 * and a replayable UI presentation (`output.presentationMeta` + `presentResult`).
 * Oversized search/ask results truncate to a summary plus chunk reference
 * paths (`document_id`/`chunk_id`/`location` survive; long excerpts cut to a
 * short preview), never silently.
 *
 * Disposal is owned by `ctx.effect(...)`: each `ctx.tools.register` returns the
 * precise disposer that the effect scopes, so unloading the plugin unregisters
 * every tool (issue-007 AC9, PLUGIN-DELIVERY completion standard 11).
 */
import type { Context } from '@deepseek-ai/cordis';
import { defineTool, type ToolRunContext, type ToolResult, type ToolResultView } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-fs';
import type {} from '@deepseek-ai/dsh-agent';
import type { ActorContext } from 'workdsh-contracts';
import type { IngestRuleInput, KbCitation, KbDocument, KbIngestStatus, KbMetadata } from 'workdsh-contracts/knowledge';
import type { KnowledgeManager } from '../services/knowledge-manager.js';
import {
  compileCitationStream,
  inspectTurnFromMessages,
  type CitationCandidate,
  type CitationStreamChunk,
} from './citation-compiler.js';
import { KB_UPLOAD_READ_CEILING } from '../domain/values.js';
import {
  DEFAULT_CHUNK_OVERLAP,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_FORMATS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_CHUNKS,
  DEFAULT_RETRY_MAX_ATTEMPTS,
  DEFAULT_SEPARATORS,
} from '../services/rule.js';

/** Re-exported for tests; the single source is domain/values. */
export { KB_UPLOAD_READ_CEILING };

/** Every model-facing tool this module owns; exported so tests can assert the exact set. */
export const TOOL_NAMES = ['kb_create', 'kb_upload', 'kb_status', 'kb_retry', 'kb_search', 'kb_ask'] as const;

/** Per-citation excerpt ceiling before any truncation decision (chars). */
export const CITATION_EXCERPT_LIMIT = 1_200;
/** Total character budget over all citations before the summary+paths truncation kicks in. */
export const CITATION_BUDGET = 24_000;
/** Short preview length used for every excerpt once the budget is exceeded. */
export const TRUNCATED_EXCERPT_LIMIT = 200;
/** `kb_ask` context ceiling in the canonical value; the full block lives on the page. */
export const ASK_CONTEXT_LIMIT = 12_000;

async function actor(ctx: Context, exec: ToolRunContext): Promise<ActorContext> {
  exec.signal.throwIfAborted();
  const evidence = exec.agent ? { sessionId: String(exec.agent.id) } : undefined;
  // 治理栈可选化：actor 派生经 manager 的 governance adapter（governed 走
  // identity.resolve；single-user 固定本地 actor，见 governance/adapter.ts）。
  const kb = ctx.workdshKnowledge as KnowledgeManager;
  return kb.governance.resolveActor(evidence, exec.signal);
}

/** 工具执行上下文的会话键（与 `llm/stream` 的 `options.sessionId` 同源）。 */
function sessionKeyOf(exec: ToolRunContext): string | undefined {
  return exec.agent ? String(exec.agent.id) : undefined;
}

/** 引用句柄复用键：chunkId 优先，缺失时退回文档 + 定位组合。 */
function chunkKeyOf(item: { readonly chunk_id: string; readonly document_id: string; readonly location?: string }): string {
  return item.chunk_id || `${item.document_id}\u0000${item.location ?? ''}`;
}

/** Bounded text cut on a code-point boundary (Array.from), never mid-surrogate. */
export function boundText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${Array.from(text).slice(0, limit).join('')}…`;
}

const EXCERPT_OVERFULL_NOTE = '引用过多已截断：以下仅保留每条引用的摘要与 chunk 引用路径；完整正文见知识库页面。';

/**
 * Canonical citation projection shared by `kb_search`/`kb_ask` (plan §9 "超长
 * 检索结果截断为摘要 + chunk 引用路径"): while the total fits the budget each
 * excerpt is bounded to {@link CITATION_EXCERPT_LIMIT}; once exceeded, EVERY
 * excerpt cuts to the short preview and `truncated: true` marks the shape —
 * the reference paths (document/chunk/location/score) always survive.
 */
export interface PresentCitation {
  /** 不透明短句柄（如 `r1`，正文写作 `[^r1]`），落定时编译为严格 `[1]..[m]`。 */
  readonly handle: string;
  readonly index: number;
  readonly document_id: string;
  readonly document_name: string;
  readonly chunk_id: string;
  readonly location?: string;
  readonly excerpt: string;
  readonly score: number;
}

/**
 * 投影检索引用为工具输出载荷；`handleOf` 提供短句柄时透传，省略时退回 `r<ordinal>`。
 */
export function presentCitations(
  citations: readonly KbCitation[],
  handleOf?: (ordinal: number) => string,
): { citations: PresentCitation[]; truncated: boolean } {
  const handles = citations.map((_, ordinal) => (handleOf ? handleOf(ordinal + 1) : `r${ordinal + 1}`));
  const full = citations.map((citation, ordinal) => citationValue(citation, CITATION_EXCERPT_LIMIT, handles[ordinal] ?? `r${ordinal + 1}`, ordinal + 1));
  const total = full.reduce((sum, value) => sum + value.excerpt.length, 0);
  if (total <= CITATION_BUDGET) return { citations: full, truncated: false };
  return {
    citations: citations.map((citation, ordinal) => citationValue(citation, TRUNCATED_EXCERPT_LIMIT, handles[ordinal] ?? `r${ordinal + 1}`, ordinal + 1)),
    truncated: true,
  };
}

function citationValue(citation: KbCitation, excerptLimit: number, handle: string, index: number): PresentCitation {
  return {
    handle,
    index,
    document_id: citation.documentId,
    document_name: citation.name,
    chunk_id: citation.chunkId,
    ...(citation.location === undefined ? {} : { location: citation.location }),
    excerpt: boundText(citation.excerpt, excerptLimit),
    score: citation.score,
  };
}

/** The `kb_create`/`kb_upload`-adjacent base receipt. */
export function baseValue(base: { id: string; title: string; status: string; ingestRuleId: string; createdAt: string }) {
  return {
    kb_id: base.id,
    title: base.title,
    status: base.status,
    ingest_rule_id: base.ingestRuleId,
    created_at: base.createdAt,
  };
}

/** The document receipt shared by upload/status/retry canonical outputs. Shared with the page Remote for identical semantics. */
export function documentValue(document: KbDocument) {
  return {
    document_id: document.id,
    kb_id: document.kbId,
    name: document.name,
    status: document.status,
    attempts: document.attempts,
    chunk_count: document.chunkCount,
    warnings: [...document.warnings],
    ...(document.failure === undefined ? {} : { failure: { code: document.failure.code, message: document.failure.message } }),
    created_at: document.createdAt,
    updated_at: document.updatedAt,
  };
}

/** `kb_status` full-library roster cap — the model gets a bounded list plus a truncated flag. */
export const KB_STATUS_DOCUMENT_LIMIT = 50;

/**
 * Cap a full-library document roster: `count` stays the FULL total while
 * `truncated` marks the cut, so the model knows the list is partial and can
 * narrow it with a status filter or `document_id` lookups.
 */
export function truncateDocumentList<T>(documents: readonly T[]): { documents: T[]; count: number; truncated: boolean } {
  return {
    documents: documents.slice(0, KB_STATUS_DOCUMENT_LIMIT),
    count: documents.length,
    truncated: documents.length > KB_STATUS_DOCUMENT_LIMIT,
  };
}

const DOCUMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    document_id: { type: 'string', required: true },
    kb_id: { type: 'string', required: true },
    name: { type: 'string', required: true },
    status: { type: 'string', required: true },
    attempts: { type: 'integer', required: true },
    chunk_count: { type: 'integer', required: true },
    warnings: { type: 'array', required: true, items: { type: 'string' } },
    failure: {
      type: 'object',
      additionalProperties: false,
      properties: {
        code: { type: 'string', required: true },
        message: { type: 'string', required: true },
      },
    },
    created_at: { type: 'string', required: true },
    updated_at: { type: 'string', required: true },
  },
} as const;

const BASE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kb_id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    status: { type: 'string', required: true },
    ingest_rule_id: { type: 'string', required: true },
    created_at: { type: 'string', required: true },
  },
} as const;

const KB_ID_PARAM = { type: 'string', required: true, description: '知识库 id（kb_create 返回的 kb_id）。' } as const;

/**
 * Domain receipt text: short human/model-readable lines, distinct from the
 * canonical JSON. Never the full context block (that belongs to the canonical
 * value and the page).
 */
const renderDocument = (_args: unknown, value: unknown) => {
  const doc = value as Record<string, any>;
  const head = `KB 文档 ${doc.document_id} [${doc.status}] ${doc.name} · 尝试 ${doc.attempts} · ${doc.chunk_count} 块`;
  const failure = doc.failure ? `\n失败：${doc.failure.code} — ${doc.failure.message}` : '';
  const warnings = Array.isArray(doc.warnings) && doc.warnings.length > 0 ? `\n警告：${doc.warnings.join('；')}` : '';
  return [{ type: 'text' as const, text: head + failure + warnings }];
};

const renderDocumentList = (_args: unknown, value: unknown) => {
  const result = value as Record<string, any>;
  const rows = (result.documents as Record<string, any>[]).map((doc) =>
    `- ${doc.document_id} [${doc.status}] ${doc.name} · ${doc.chunk_count} 块${doc.failure ? ` · ${doc.failure.code}` : ''}`,
  );
  const truncated = result.truncated === true
    ? `（列表已截断至前 ${rows.length} 条，共 ${result.count} 个；可用 status 过滤或 document_id 查单篇）`
    : '';
  return [{ type: 'text' as const, text: `知识库 ${result.kb_id} 共 ${result.count} 个文档${truncated}\n${rows.join('\n')}` }];
};

const presentDocument = (args: unknown, value: unknown): ToolResultView => ({
  card: 'generic',
  title: 'KB 文档',
  content: renderDocument(args, value),
});

const presentDocumentList = (args: unknown, value: unknown): ToolResultView => ({
  card: 'generic',
  title: 'KB 文档列表',
  content: renderDocumentList(args, value),
});

/**
 * UI 来源显示框的投影：编号、文档名、位置、chunk 定位与片段。
 *
 * `index` 直接透传 citation 的轮次全局编号：客户端不再重排，正文 [n]
 * 与来源框【n】由同一编号保证一致；`presentationMeta.numbering === 'turn'`
 * 标记新语义，无标记的历史 meta 由客户端走原重排路径。
 *
 * `excerpt` 已在 {@link presentCitations} 里限长（正常 1200 字符 / 截断态 200
 * 字符），因此直接透传即可保持 `presentationMeta` 是纯 JSON 快照。客户端默认
 * 只显示三行，点击单条展开全文。
 */
function citationSources(citations: readonly PresentCitation[], kbId: string) {
  return citations.map((citation) => ({
    handle: citation.handle,
    index: citation.index,
    // 原件直连：页面拿这两个 id 能直接调 documents.download。
    kb_id: kbId,
    document_id: citation.document_id,
    document_name: citation.document_name,
    ...(citation.location === undefined ? {} : { location: citation.location }),
    chunk_id: citation.chunk_id,
    excerpt: citation.excerpt,
  }));
}

/**
 * 检索/问答的完成态卡片：只给一句统计，不再罗列来源。
 *
 * 来源清单由会话末尾的「信息来源」显示框（客户端 list Slot
 * `conversation.chat.turnTail`）统一呈现，工具行内重复列出同一批 `[n]`
 * 既占空间，又会让用户以为来源属于工具调用而不是回答。
 */
function presentCitationsResult(title: string, prefix: string, fallback: string) {
  return (_args: unknown, result: ToolResult): ToolResultView => {
    if (result.isError) {
      return { card: 'generic', title, content: [{ type: 'text' as const, text: presentResultSummary(result, fallback) }] };
    }
    const meta = result.meta as { count?: number; truncated?: boolean; query?: string } | undefined;
    if (!meta || typeof meta.count !== 'number') {
      return { card: 'generic', title, content: [{ type: 'text' as const, text: presentResultSummary(result, fallback) }] };
    }
    const note = meta.truncated === true ? '（引用过多已截断）' : '';
    return {
      card: 'generic',
      title,
      content: [{ type: 'text' as const, text: `${meta.query === undefined ? prefix : `${prefix}「${meta.query}」`}：${meta.count} 条引用${note}，来源见回答末尾。` }],
    };
  };
}

function presentResultSummary(result: ToolResult, fallback: string): string {
  if (result.isError) return result.content.map((block) => (block.type === 'text' ? String(block.text ?? '') : '')).join('').slice(0, 500) || fallback;
  const meta = result.meta as Record<string, unknown> | undefined;
  if (meta && typeof meta.count === 'number') {
    return `${meta.count} 条引用${meta.truncated === true ? '（已截断）' : ''}。`;
  }
  return result.content.map((block) => (block.type === 'text' ? String(block.text ?? '') : '')).join('').slice(0, 500);
}

export function registerKbTools(ctx: Context): void {
  for (const toolName of TOOL_NAMES) {
    if (ctx.tools.get(toolName)) throw new Error(`KB tool name already registered: ${toolName}`);
  }

  // B5-003 稳定引用句柄 + 落定端编译：不再绑定 agent/inbox/claimed 或预分配整数。
  // - agent/pre-step 记录当前轮次号（用于隔离句柄空间与落盘键）。
  // - llm/stream 瀑布钩子在流式输出与落定块上原地编译 `[^r...]` -> `[1]..[m]`，
  //   并在非错误 finish 时原子持久化编译映射，供 turnTail / 复制 / 导出 / 回放四处同源读取。
  ctx.effect(() => ctx.on('agent/pre-step', async (payload, next) => {
    const kb = ctx.workdshKnowledge as KnowledgeManager | undefined;
    if (kb?.citationStore) {
      kb.citationStore.noteTurn(String(payload.agent.id), payload.turn);
    }
    return next();
  }));
  ctx.effect(() => ctx.on('llm/stream' as never, ((options: { sessionId?: string; messages?: readonly unknown[] }, next: () => AsyncIterable<CitationStreamChunk>) => {
    const kb = ctx.workdshKnowledge as KnowledgeManager | undefined;
    const sessionId = options?.sessionId ? String(options.sessionId) : undefined;
    if (!kb?.citationStore || !sessionId) return next();
    const { inferredTurn, toolCallIds } = inspectTurnFromMessages(options.messages ?? []);
    const candidates = kb.citationStore.candidatesForTurn(sessionId, toolCallIds);
    if (candidates.length === 0) return next();
    const turn = kb.citationStore.activeTurnOf(sessionId) || inferredTurn;
    return compileCitationStream(next(), candidates, (compiled) => {
      if (compiled.sources.length > 0 || compiled.invalidHandles.length > 0 || compiled.unusedCandidates.length > 0) {
        kb.citationStore.commitTurn(sessionId, turn, compiled);
      }
    });
  }) as never));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'kb_create',
    description: '创建一个知识库并返回 kb_id。知识库自带入库规则：格式白名单（默认 .md/.txt/.html/.pdf/.docx/.pptx）、大小上限（默认 50 MiB）、去重策略（默认 sha256）与切分配置（默认 512 字符/80 重叠）；省略的参数用默认值。开启 vector_indexing 需要已配置 embedding，否则检索/上传会报 KB_RETRIEVAL_UNAVAILABLE。建库会同时在资料库创建同名目录（服务端持有映射），重复标题自动消歧。',
    parameters: {
      title: { type: 'string', required: true, description: '知识库标题（1..256 字符）。' },
      formats: { type: 'array', items: { type: 'string' }, description: '允许的扩展名白名单，如 [".md", ".pdf"]；省略用默认六种。' },
      max_bytes: { type: 'integer', description: '单文档字节上限；省略用默认 50 MiB。' },
      dedup: { type: 'string', enum: ['sha256', 'name+size', 'none'], description: '去重策略；省略用 sha256。' },
      metadata_required: { type: 'array', items: { type: 'string' }, description: '上传时必须提供的元数据键（必填子集）。' },
      metadata_keys: { type: 'array', items: { type: 'string' }, description: '定义的全部元数据键（默认选填；上传时可在 metadata 中提供值）。' },
      name_pattern: { type: 'string', description: '文档名正则；上传名不匹配返回 KB_NAME_INVALID。' },
      chunk_size: { type: 'integer', description: '切分块大小（code point），1..7500；省略用 512。' },
      chunk_overlap: { type: 'integer', description: '相邻块重叠；超过块大小一半会被钳制。' },
      chunk_max_chunks: { type: 'integer', description: '单文档块数上限，超限明确失败 KB_CHUNK_LIMIT；省略用 5000。' },
      vector_indexing: { type: 'boolean', description: '是否开启向量索引（默认 false；需 embedding 配置）。' },
    },
    output: { schema: BASE_SCHEMA, render: (_args, value) => [{ type: 'text' as const, text: `知识库已创建：${(value as Record<string, any>).title}（kb_id ${(value as Record<string, any>).kb_id}）` }], presentationMeta: (_args, value) => value },
    presentResult: (args, value: unknown): ToolResultView => ({
      card: 'generic',
      title: 'KB 建库',
      content: [{ type: 'text' as const, text: `知识库「${(value as Record<string, any>).title}」已创建，kb_id ${(value as Record<string, any>).kb_id}。` }],
    }),
    async execute(args, exec) {
      const current = await actor(ctx, exec);
      // A complete rule input built from the model's args plus the documented
      // defaults — the SAME shared constants the page Remote and the default
      // rule use; the service's normalizeRule remains the authoritative
      // clamping/validation step (dedup/format canonicalization, overlap clamp).
      const rule: IngestRuleInput = {
        formats: args.formats ?? [...DEFAULT_FORMATS],
        maxBytes: args.max_bytes ?? DEFAULT_MAX_BYTES,
        ...(args.name_pattern === undefined ? {} : { namePattern: args.name_pattern }),
        dedup: args.dedup ?? 'sha256',
        metadataRequired: args.metadata_required ?? [],
        metadataKeys: args.metadata_keys ?? [],
        chunk: {
          size: args.chunk_size ?? DEFAULT_CHUNK_SIZE,
          overlap: args.chunk_overlap ?? DEFAULT_CHUNK_OVERLAP,
          separators: [...DEFAULT_SEPARATORS],
          strategy: 'recursive',
          maxChunks: args.chunk_max_chunks ?? DEFAULT_MAX_CHUNKS,
        },
        indexing: { keyword: true, vector: args.vector_indexing === true, wiki: false, graph: false },
        retry: { maxAttempts: DEFAULT_RETRY_MAX_ATTEMPTS },
      };
      const base = await ctx.workdshKnowledge.createBase(current, args.title, rule, exec.signal);
      return baseValue(base);
    },
  })));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'kb_upload',
    description: '把一个文件纳入知识库并返回文档回执。不接收原始字节：ref.asset_id 引用资料库已有资产（登记式入库，原件复制进共享知识库，推荐）；ref.host_path 引用工作站可读的逐字文件路径（对话文件 / Agent 产物）。两者必须且只能提供其一。metadata 提供该库规则要求的必填元数据键值。同一 operation_id 重复提交幂等返回原文档。入库是异步的：返回 pending 后用 kb_status 轮询，失败可用 kb_retry。格式/大小/命名/元数据不符会立刻被拒绝（KB_FORMAT_REJECTED / KB_TOO_LARGE / KB_NAME_INVALID / KB_METADATA_MISSING）。',
    parameters: {
      kb_id: KB_ID_PARAM,
      name: { type: 'string', required: true, description: '文档显示名，需符合该库命名规则。' },
      ref: {
        type: 'object',
        required: true,
        additionalProperties: false,
        description: '文件引用（二选一）：asset_id 引用资料库资产；host_path 引用工作站文件路径。',
        properties: {
          asset_id: { type: 'string', description: '资料库资产 id（登记式入库）。' },
          revision_id: { type: 'string', description: '配合 asset_id 的固定修订 id。' },
          host_path: { type: 'string', description: '工作站可读的逐字文件路径。' },
        },
      },
      metadata: { type: 'object', additionalProperties: true, description: '该库规则 metadataRequired 要求的键值（字符串值）。' },
      operation_id: { type: 'string', required: true, description: '幂等键；同一 operation_id 重复提交返回原文档。' },
    },
    output: { schema: DOCUMENT_SCHEMA, render: renderDocument, presentationMeta: (_args, value) => value },
    presentResult: presentDocument,
    async execute(args, exec) {
      const current = await actor(ctx, exec);
      const ref = args.ref;
      const assetId = ref.asset_id;
      const hostPath = ref.host_path;
      if (assetId !== undefined) {
        if (hostPath !== undefined) throw new Error('kb/ref-required: ref.asset_id 与 ref.host_path 只能提供其一。');
        let metadata: KbMetadata | undefined;
        if (args.metadata !== undefined) {
          for (const [key, value] of Object.entries(args.metadata)) {
            if (typeof value !== 'string') throw new Error('kb/metadata-invalid: metadata 值必须是字符串。');
            metadata = { ...metadata, [key]: value };
          }
        }
        // Attach mode: a registration-only ingest of the library asset — the
        // service never copies the bytes.
        const document = await ctx.workdshKnowledge.upload(current, args.kb_id, {
          name: args.name,
          bytes: new Uint8Array(),
          operationId: args.operation_id,
          ...(metadata === undefined ? {} : { metadata }),
          attach: {
            assetId,
            ...(ref.revision_id === undefined ? {} : { revisionId: ref.revision_id }),
          },
        }, exec.signal);
        return documentValue(document);
      }
      if (hostPath === undefined) throw new Error('kb/ref-required: ref.asset_id 与 ref.host_path 必须提供其一。');
      // hostPath mode: resolve → stat pre-check → bounded read through the official fs.
      let metadata: KbMetadata | undefined;
      if (args.metadata !== undefined) {
        for (const [key, value] of Object.entries(args.metadata)) {
          if (typeof value !== 'string') throw new Error('kb/metadata-invalid: metadata 值必须是字符串。');
          metadata = { ...metadata, [key]: value };
        }
      }
      let target;
      try {
        target = await ctx.fs.resolve(hostPath, { signal: exec.signal });
      } catch (error) {
        throw new Error(`kb/source-invalid: 无法读取来源文件 ${hostPath}（${(error as Error).message}）。`);
      }
      let info;
      try {
        info = await ctx.fs.stat(target, exec.signal);
      } catch {
        info = undefined;
      }
      if (info?.size !== undefined && info.size > KB_UPLOAD_READ_CEILING) {
        throw new Error(`kb/too-large: 来源文件超过工具读取上限（${KB_UPLOAD_READ_CEILING} 字节）。`);
      }
      let bytes: Uint8Array;
      try {
        bytes = await ctx.fs.readBytes(target, exec.signal, KB_UPLOAD_READ_CEILING);
      } catch (error) {
        if ((error as { code?: string } | undefined)?.code === 'FS_TOO_LARGE') {
          throw new Error(`kb/too-large: 来源文件超过工具读取上限（${KB_UPLOAD_READ_CEILING} 字节）。`);
        }
        throw new Error(`kb/source-invalid: 读取来源文件失败：${hostPath}。`);
      }
      const document = await ctx.workdshKnowledge.upload(current, args.kb_id, {
        name: args.name,
        bytes,
        operationId: args.operation_id,
        ...(metadata === undefined ? {} : { metadata }),
      }, exec.signal);
      return documentValue(document);
    },
  })));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'kb_status',
    description: '查询知识库文档的入库状态。提供 document_id 返回单文档详情；省略时返回该库文档列表（最多前 50 条，超出时 truncated=true 且 count 仍为全量；可用 status 过滤收窄）。状态机：pending → parsing → indexing → ready；failed 文档的 failure.code 说明原因（准入类拒绝重试无效，瞬态失败可 kb_retry）。文档不存在或不属于当前主体返回 KB_NOT_FOUND。',
    parameters: {
      kb_id: KB_ID_PARAM,
      document_id: { type: 'string', description: '提供时返回单文档详情。' },
      status: { type: 'string', enum: ['pending', 'parsing', 'indexing', 'ready', 'failed'], description: '批量查询时的状态过滤。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kb_id: { type: 'string', required: true },
          count: { type: 'integer', required: true },
          truncated: { type: 'boolean', required: true },
          documents: { type: 'array', required: true, items: DOCUMENT_SCHEMA },
        },
      },
      render: renderDocumentList,
      presentationMeta: (_args, value) => value,
    },
    presentResult: presentDocumentList,
    async execute(args, exec) {
      const current = await actor(ctx, exec);
      if (args.document_id !== undefined) {
        const document = await ctx.workdshKnowledge.documentStatus(current, args.kb_id, args.document_id, exec.signal);
        return { kb_id: args.kb_id, count: 1, truncated: false, documents: [documentValue(document)] };
      }
      const documents = await ctx.workdshKnowledge.listDocuments(
        current,
        args.kb_id,
        args.status === undefined ? undefined : { status: args.status as KbIngestStatus },
        exec.signal,
      );
      return { kb_id: args.kb_id, ...truncateDocumentList(documents.map(documentValue)) };
    },
  })));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'kb_retry',
    description: '重试一个 failed 的知识库文档：按当前规则重跑解析与索引。attempts 未超预算时置回 pending 并异步重跑（用 kb_status 轮询）；预算已耗尽时返回原文档并附加警告，不再入队。准入类失败（格式/大小/命名/元数据）重试无法修复，请改文件或规则后重新上传。ready 文档重试是显式重建（重新读取与切分、重建向量）。',
    parameters: {
      kb_id: KB_ID_PARAM,
      document_id: { type: 'string', required: true, description: '要重试的文档 id。' },
    },
    output: { schema: DOCUMENT_SCHEMA, render: renderDocument, presentationMeta: (_args, value) => value },
    presentResult: presentDocument,
    async execute(args, exec) {
      const current = await actor(ctx, exec);
      return documentValue(await ctx.workdshKnowledge.retry(current, args.kb_id, args.document_id, exec.signal));
    },
  })));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'kb_search',
    description: '在一个知识库内检索，返回带短句柄的片段（混合 BM25 + 可选向量）。每条引用含 handle（如 [^r1]）/document_id/chunk_id/location/excerpt/score。基于这些片段作答时，在对应结论后原样附上对应句柄（多来源并列写 [^r1][^r3]），系统会在落定时自动按首次出现顺序重编号为 [1]..[m]；不要编造不存在的句柄，也不要在正文末尾另写「信息来源」清单。引用过多时返回摘要与 chunk 引用路径并置 truncated=true。库不存在/已归档返回 KB_NOT_FOUND；开启向量但 embedding 不可用返回 KB_RETRIEVAL_UNAVAILABLE。',
    parameters: {
      kb_id: KB_ID_PARAM,
      text: { type: 'string', required: true, description: '检索词。' },
      top_k: { type: 'integer', description: '返回条数，1..50，默认 8。' },
      metadata: {
        type: 'object',
        description: '元数据过滤（可选）：全部键值精确匹配的文档才进入结果；键须与库的必填元数据键一致（如 department/month）。检索词同时会命中元数据值。',
        additionalProperties: true,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kb_id: { type: 'string', required: true },
          query: { type: 'string', required: true },
          count: { type: 'integer', required: true },
          truncated: { type: 'boolean', required: true },
          citations: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                handle: { type: 'string', required: true },
                index: { type: 'integer', required: true },
                document_id: { type: 'string', required: true },
                document_name: { type: 'string', required: true },
                chunk_id: { type: 'string', required: true },
                location: { type: 'string' },
                excerpt: { type: 'string', required: true },
                score: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const result = value as Record<string, any>;
        const lines = (result.citations as Record<string, any>[]).map((c) =>
          `[^${c.handle}] ${c.document_name}${c.location ? ` · ${c.location}` : ''}\n${c.excerpt}`);
        const note = result.truncated ? `\n${EXCERPT_OVERFULL_NOTE}` : '';
        return [{ type: 'text' as const, text: `检索「${result.query}」：${result.count} 条引用${note}\n\n${lines.join('\n\n')}` }];
      },
      presentationMeta: (_args, value) => {
        const result = value as Record<string, any>;
        return {
          version: 2,
          count: result.count,
          truncated: result.truncated,
          kb_id: result.kb_id,
          query: result.query,
          candidates: citationSources(result.citations as PresentCitation[], String(result.kb_id ?? _args.kb_id)),
          sources: citationSources(result.citations as PresentCitation[], String(result.kb_id ?? _args.kb_id)),
        };
      },
    },
    presentResult: presentCitationsResult('KB 检索', '检索', 'KB 检索失败。'),
    async execute(args, exec) {
      const kb = ctx.workdshKnowledge as KnowledgeManager;
      const current = await actor(ctx, exec);
      const citations = await kb.search(current, {
        kbId: args.kb_id,
        text: args.text,
        ...(args.top_k === undefined ? {} : { topK: args.top_k }),
        ...(args.metadata === undefined || typeof args.metadata !== 'object' || args.metadata === null || Object.keys(args.metadata as Record<string, unknown>).length === 0 ? {} : { metadata: args.metadata as Record<string, string> }),
      }, exec.signal);
      const sessionId = sessionKeyOf(exec);
      const toolCallId = (exec as { callId?: string }).callId;
      const rawItems = citations.map((citation) => ({
        kb_id: args.kb_id,
        collection_id: args.kb_id,
        document_id: citation.documentId,
        document_name: citation.name,
        chunk_id: citation.chunkId,
        ...(citation.location === undefined ? {} : { location: citation.location }),
        excerpt: boundText(citation.excerpt, CITATION_EXCERPT_LIMIT),
        score: citation.score,
      }));
      const registered: readonly CitationCandidate[] = sessionId === undefined
        ? rawItems.map((item, idx) => ({ ...item, handle: `r${idx + 1}` }))
        : kb.citationStore.registerToolCandidates(sessionId, toolCallId, rawItems, chunkKeyOf);
      const { citations: bounded, truncated } = presentCitations(citations, (ordinal) => registered[ordinal - 1]?.handle ?? `r${ordinal}`);
      return {
        kb_id: args.kb_id,
        query: args.text,
        count: bounded.length,
        truncated,
        citations: bounded,
      };
    },
  })));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'kb_ask',
    description: '在一个知识库内提问，返回带短句柄（如 [^r1]）的可引用上下文（检索拼装语义：答案由你撰写）。正文每个结论后原样附上对应句柄，系统会在落定时自动按首次出现顺序重编号为 [1]..[m]；不要编造不存在的句柄，也不要在正文末尾另写「信息来源」清单。同一会话中的多次提问自动归并到同一问答会话。引用过多时置 truncated=true。',
    parameters: {
      kb_id: KB_ID_PARAM,
      text: { type: 'string', required: true, description: '问题。' },
      top_k: { type: 'integer', description: '引用条数，1..50，默认 8。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kb_id: { type: 'string', required: true },
          session_id: { type: 'string', required: true },
          question: { type: 'string', required: true },
          context: { type: 'string', required: true },
          count: { type: 'integer', required: true },
          truncated: { type: 'boolean', required: true },
          citations: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                handle: { type: 'string', required: true },
                index: { type: 'integer', required: true },
                document_id: { type: 'string', required: true },
                document_name: { type: 'string', required: true },
                chunk_id: { type: 'string', required: true },
                location: { type: 'string' },
                excerpt: { type: 'string', required: true },
                score: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const result = value as Record<string, any>;
        const note = result.truncated ? `\n（${EXCERPT_OVERFULL_NOTE}）` : '';
        return [{ type: 'text' as const, text: `${result.context}${note}\n\n（会话 ${result.session_id}，共 ${result.count} 条引用）` }];
      },
      presentationMeta: (_args, value) => {
        const result = value as Record<string, any>;
        return {
          version: 2,
          count: result.count,
          truncated: result.truncated,
          kb_id: result.kb_id,
          session_id: result.session_id,
          query: result.question,
          candidates: citationSources(result.citations as PresentCitation[], String(result.kb_id ?? _args.kb_id)),
          sources: citationSources(result.citations as PresentCitation[], String(result.kb_id ?? _args.kb_id)),
        };
      },
    },
    presentResult: presentCitationsResult('KB 问答', '问答', 'KB 问答失败。'),
    async execute(args, exec) {
      const kb = ctx.workdshKnowledge as KnowledgeManager;
      const current = await actor(ctx, exec);
      const sessionId = sessionKeyOf(exec);
      const toolCallId = (exec as { callId?: string }).callId;
      const assignedByKey = new Map<string, string>();
      const labelOf = (citation: KbCitation, ordinal: number): string => {
        const key = citation.chunkId || `${citation.documentId}\u0000${citation.location ?? ''}`;
        if (sessionId === undefined) return `[^r${ordinal}]`;
        const cached = assignedByKey.get(key);
        if (cached) return `[^${cached}]`;
        const [registered] = kb.citationStore.registerToolCandidates(
          sessionId,
          toolCallId,
          [{
            kb_id: args.kb_id,
            collection_id: args.kb_id,
            document_id: citation.documentId,
            document_name: citation.name,
            chunk_id: citation.chunkId,
            ...(citation.location === undefined ? {} : { location: citation.location }),
            excerpt: boundText(citation.excerpt, CITATION_EXCERPT_LIMIT),
            score: citation.score,
          }],
          chunkKeyOf,
        );
        const handle = registered?.handle ?? `r${ordinal}`;
        assignedByKey.set(key, handle);
        return `[^${handle}]`;
      };
      const answer = await kb.ask(current, {
        kbId: args.kb_id,
        text: args.text,
        ...(args.top_k === undefined ? {} : { topK: args.top_k }),
      }, undefined, exec.signal, { labelOf });
      const handles = answer.citations.map((citation, idx) => {
        const key = citation.chunkId || `${citation.documentId}\u0000${citation.location ?? ''}`;
        return assignedByKey.get(key) ?? `r${idx + 1}`;
      });
      const { citations: bounded, truncated } = presentCitations(answer.citations, (ordinal) => handles[ordinal - 1] ?? `r${ordinal}`);
      return {
        kb_id: args.kb_id,
        session_id: answer.sessionId,
        question: answer.question,
        context: boundText(answer.context, ASK_CONTEXT_LIMIT),
        count: bounded.length,
        truncated,
        citations: bounded,
      };
    },
  })));
}
