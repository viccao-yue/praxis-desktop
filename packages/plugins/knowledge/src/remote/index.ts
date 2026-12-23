/**
 * Knowledge page Remote surface (KB-06, plan §9; official Connection fetch
 * channel — the OCR-06 precedent).
 *
 * The browser page (src/client) is the only caller: POST `{ endpoint, payload }`
 * to `/api/workdsh-knowledge` and read the shared `{ ok, value, error }` reply.
 * Every endpoint fronts the single `ctx.workdshKnowledge` KnowledgeService with
 * NO second state source. The page is the full-content surface (unlike the
 * model tools, which truncate), so `search`/`ask` return the untruncated
 * citations; oversized payloads are still bounded at the boundary.
 *
 * The actor is the signed-in human operator (`ctx.workdshIdentity.profile()`);
 * actor binding/authorization happens inside the service (`assertActorContext`
 * + `authorize`), never from client-reported fields. The `credential.*` group
 * is the settings-page bridge to the official `ctx.credentials` domain — it
 * fronts the two fixed refs (`engine: 'embedding' | 'rerank'`), never a second
 * credential store, and no response ever carries a secret.
 * `settings.probe` (KB-06 补, 「保存前探测」) measures the settings DRAFT
 * against the real engine — the same adapters and the same request shapes real
 * retrieval uses — so a save can refuse an endpoint that does not actually
 * answer; nothing about the draft is persisted by a probe.
 *
 * `documents.preview` previews chunking for an already-ingested document via
 * the service's `previewDocument` (read-only, zero persistence);
 * `documents.attach` is the page-side registration-only ingest behind the KB
 * page's「从资料库登记」.
 *
 * `bases.create`/`bases.update` carry the optional base description next
 * to the title; both front the same `KnowledgeService` methods the model tools
 * use, and a rename keeps the mapped library folder in sync server-side.
 *
 * Disposal is owned by `ctx.effect(...)`: unloading the scope removes the
 * route and the namespace goes dark (404) with it.
 */
import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import type { ActorContext } from 'workdsh-contracts';
import type { IngestRule, IngestRuleInput, KbChunkConfig, KbChunkStrategy, KbConflictPolicy, KbIngestStatus, KbMetadata } from 'workdsh-contracts/knowledge';
import { KbError, KB_UPLOAD_READ_CEILING } from '../domain/values.js';
import {
  DEDUP_MODES,
  DEFAULT_CHUNK_OVERLAP,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_FORMATS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_CHUNKS,
  DEFAULT_RETRY_MAX_ATTEMPTS,
  DEFAULT_SEPARATORS,
} from '../services/rule.js';
import {
  EmbeddingClient,
  resolveEmbeddingConfig,
  type EmbeddingProtocol,
} from '../services/engines/embedding.js';
import { RerankClient, resolveRerankConfig, type RerankProtocol } from '../services/engines/rerank.js';
import { KB_EMBEDDING_CREDENTIAL_REF_DEFAULT, KB_RERANK_CREDENTIAL_REF_DEFAULT } from '../settings/index.js';
import type { KnowledgeManager } from '../services/knowledge-manager.js';

/** Management namespace; must stay paired with `src/client/management.ts` (tests assert this). */
export const knowledgeManagementPath = '/api/workdsh-knowledge';
/** Endpoints the page calls; `createKnowledgeClient` is the pairing counterpart. */
export const KB_REMOTE_ENDPOINTS = [
  'bases.list',
  'bases.create',
  'bases.update',
  'bases.archive',
  'bases.restore',
  'bases.purge',
  'documents.list',
  'document.status',
  'documents.preview',
  'documents.attach',
  'documents.upload',
  'documents.remove',
  'documents.download',
  'library.nodes',
  'rule.get',
  'rule.update',
  'search',
  'ask',
  'sessions.list',
  'selection.get',
  'selection.set',
  'default.get',
  'default.set',
  'citations.listSession',
  'credential.describe',
  'credential.set',
  'credential.unset',
  'settings.probe',
] as const;

/** Hard caps for the credential bridge payload (defence in depth at the boundary). */
const CREDENTIAL_VALUE_MAX = 8192;
/** `documents.attach`/`documents.upload` 的登记名上限（与存储层 `bounded` 字段一致）。 */
const ATTACH_NAME_MAX = 512;
/** 知识库标题/描述上限（与 `KnowledgeManager` 的校验一致，边界先挡一次）。 */
const KB_TITLE_MAX = 256;
const KB_DESCRIPTION_MAX = 1024;
/**
 * Base64 upper bound for one page upload, mirroring `KB_UPLOAD_READ_CEILING`
 * (64 MiB tool-level byte ceiling; 4 encoded chars per 3 bytes plus padding).
 * Checked before decoding so an oversized body is refused, not materialized.
 */
const UPLOAD_BASE64_MAX = Math.ceil(KB_UPLOAD_READ_CEILING / 3) * 4 + 4;

/**
 * Upper bound for one probe request. The page's own request budget is 60s
 * (`src/client/management.ts`), so a probe must never inherit a configured
 * `timeoutMs` that could outlive it — a client-side abort would hide the real
 * engine message. 30s matches the engine default and keeps the verdict
 * readable.
 */
const PROBE_TIMEOUT_MS = 30_000;
/** The probe's single embedding input / rerank document: non-empty on purpose (both clients early-return on empty). */
const PROBE_INPUT = 'ping';

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value });
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details: {} } });
/** 带领域细节的失败应答（重名三选一需要 `details.conflict`，页面据此弹窗）。 */
const failWith = (code: string, message: string, details: unknown): ConnectionRpcResult<never> =>
  ({ ok: false, error: { code, message, details: (details ?? {}) as Record<string, unknown> } });
const invalidRequest = (): Response => Response.json(fail('kb/invalid-request', '知识库请求无效。'), { status: 400 });
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const KB_DOCUMENT_STATUSES: readonly string[] = ['pending', 'parsing', 'indexing', 'ready', 'failed'];
/** 文件夹名上限（与 `KnowledgeManager.cleanFolderName` 一致，边界先挡一次）。 */
const FOLDER_NAME_MAX = 128;
/**
 * 重名三选一在请求体里的取值。`invalid` 让调用点直接 400，
 * `undefined` 表示"没带策略"——服务端撞名即回 `KB_NAME_CONFLICT`。
 */
const conflictPolicy = (value: unknown): KbConflictPolicy | undefined | 'invalid' => {
  if (value === undefined || value === null) return undefined;
  if (value === 'abort' || value === 'replace' || value === 'suffix') return value;
  return 'invalid';
};
/** id 列表：缺省 = 空；含非字符串项即 `invalid`（不静默丢弃）。 */
const idList = (value: unknown): string[] | 'invalid' => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return 'invalid';
  const ids: string[] = [];
  for (const item of value) {
    if (!isNonEmpty(item)) return 'invalid';
    ids.push(item);
  }
  return ids;
};
const KB_CHUNK_STRATEGIES: readonly string[] = ['recursive', 'auto', 'heading', 'heuristic'];
const isNonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
/**
 * Structural detection of the contract-error shapes thrown by the official
 * access/identity services (`GovernanceContractError` / `AccountIdentityError`
 * carry a stable `code`). The Host side must not runtime-import the private
 * contracts package, so the code prefix is the seam: these refusals
 * are client-recoverable domain answers (revision conflict, inactive subject,
 * denied), never a 500 mask.
 */
const governanceCode = (cause: unknown): string | undefined => {
  if (!(cause instanceof Error)) return undefined;
  const code = (cause as { code?: unknown }).code;
  return typeof code === 'string'
    && (code.startsWith('access/') || code.startsWith('identity-account/') || code.startsWith('governance/'))
    ? code
    : undefined;
};

/**
 * Strict canonical-base64 decode for `documents.upload`: charset/padding/
 * length first, then a re-encode equality round-trip — `Buffer.from(value,
 * 'base64')` alone is lenient and would silently accept foreign characters.
 * Anything non-canonical is the caller's mistake and stays a 400.
 */
const decodeBase64 = (value: string): Uint8Array | undefined => {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? new Uint8Array(bytes) : undefined;
};

/** The rule editable slice the page sends; ownership fields (`id`/`kbId`) stay server-held. */
interface PageRuleInput {
  formats?: unknown;
  maxBytes?: unknown;
  namePattern?: unknown;
  dedup?: unknown;
  metadataRequired?: unknown;
  metadataKeys?: unknown;
  chunk?: { size?: unknown; overlap?: unknown; strategy?: unknown; maxChunks?: unknown };
  vector?: unknown;
  maxAttempts?: unknown;
}

/**
 * Shape-check the page rule payload into an `IngestRuleInput`. Fields the page
 * does not edit (`separators`, token budget) carry over from the current rule
 * so an update never clobbers them; everything else gets light boundary typing
 * — the service's `normalizeRule` is the authoritative validation/clamping
 * step and answers `KbError` for the page to render.
 */
function pageRuleToInput(raw: PageRuleInput, current?: IngestRule): IngestRuleInput {
  const chunk = raw.chunk ?? {};
  const stringArray = (value: unknown, fallback: readonly string[]): string[] =>
    Array.isArray(value) && value.every((item) => typeof item === 'string') ? [...value] : [...fallback];
  const positiveInt = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
  return {
    formats: stringArray(raw.formats, current?.formats ?? DEFAULT_FORMATS),
    maxBytes: positiveInt(raw.maxBytes) ?? current?.maxBytes ?? DEFAULT_MAX_BYTES,
    ...(isNonEmpty(raw.namePattern) ? { namePattern: raw.namePattern } : current?.namePattern !== undefined ? { namePattern: current.namePattern } : {}),
    // Closed-set whitelist straight from the rule module: every DEDUP_MODES
    // member (incl. sha256) is page-selectable; anything else keeps current.
    dedup: (typeof raw.dedup === 'string' && (DEDUP_MODES as readonly string[]).includes(raw.dedup)
      ? raw.dedup
      : current?.dedup ?? 'sha256') as IngestRuleInput['dedup'],
    metadataRequired: stringArray(raw.metadataRequired, current?.metadataRequired ?? []),
    metadataKeys: stringArray(raw.metadataKeys, current?.metadataKeys ?? []),
    chunk: {
      size: positiveInt(chunk.size) ?? current?.chunk.size ?? DEFAULT_CHUNK_SIZE,
      overlap: positiveInt(chunk.overlap) ?? current?.chunk.overlap ?? DEFAULT_CHUNK_OVERLAP,
      separators: current?.chunk.separators ?? [...DEFAULT_SEPARATORS],
      strategy: (typeof chunk.strategy === 'string' && KB_CHUNK_STRATEGIES.includes(chunk.strategy)
        ? chunk.strategy
        : current?.chunk.strategy ?? 'recursive') as KbChunkStrategy,
      maxChunks: positiveInt(chunk.maxChunks) ?? current?.chunk.maxChunks ?? DEFAULT_MAX_CHUNKS,
    },
    // An omitted switch inherits the current rule; only an explicit boolean
    // overrides it (the page form always sends one, older clients may not).
    indexing: {
      keyword: true,
      vector: raw.vector === undefined ? current?.indexing.vector ?? false : raw.vector === true,
      wiki: false,
      graph: false,
    },
    retry: { maxAttempts: positiveInt(raw.maxAttempts) ?? current?.retry.maxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS },
  } satisfies IngestRuleInput;
}

/** Optional chunk overrides for `documents.preview` (absent fields keep the rule's values). */
function previewOverrides(payload: Record<string, unknown>): Partial<KbChunkConfig> | undefined {
  const raw = record(payload.overrides);
  if (raw === undefined) return undefined;
  const positiveInt = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
  const size = positiveInt(raw.size);
  const overlap = positiveInt(raw.overlap);
  const maxChunks = positiveInt(raw.maxChunks);
  const strategy = typeof raw.strategy === 'string' && KB_CHUNK_STRATEGIES.includes(raw.strategy)
    ? (raw.strategy as KbChunkStrategy)
    : undefined;
  const overrides: Partial<KbChunkConfig> = {
    ...(size === undefined ? {} : { size }),
    ...(overlap === undefined ? {} : { overlap }),
    ...(maxChunks === undefined ? {} : { maxChunks }),
    ...(strategy === undefined ? {} : { strategy }),
  };
  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

/**
 * Resolve the credential ref a settings-page credential call addresses. The
 * page passes the engine selector (no free-form ref input) so the bridge can
 * only ever touch the two fixed knowledge refs.
 */
const credentialTarget = (raw: unknown): string | undefined => {
  if (raw === 'embedding') return KB_EMBEDDING_CREDENTIAL_REF_DEFAULT;
  if (raw === 'rerank') return KB_RERANK_CREDENTIAL_REF_DEFAULT;
  return undefined;
};

/**
 * Read-only credential facts for the page's "是否已配置" echo. Built from the
 * official `describe()` projection, which structurally cannot return a value —
 * and this view forwards exactly the three safe fields, never more.
 */
const credentialView = async (ctx: Context, name: string) => {
  const info = await ctx.credentials.describe(credentialRef(name));
  return {
    configured: info.configured === true,
    ...(info.source === undefined ? {} : { source: info.source }),
    writable: info.writable === true,
  };
};

/** A refused credential write (read-only source shadowing the ref) is a client-recoverable 400, not an internal error. */
const credentialDenied = (cause: unknown): Response =>
  Response.json(fail('kb/credential-write-denied', cause instanceof Error ? cause.message : '凭据写入被拒绝。'), { status: 400 });

/** The probe's verdict: which engine was measured and a human-readable outcome. */
interface ProbeVerdict {
  readonly engine: 'embedding' | 'rerank';
  readonly endpoint: string;
  readonly message: string;
}

/**
 * One reachability probe of the settings form's *draft* values, before anything
 * is written (KB-06 补，「保存前探测」). It reuses the exact primitives real
 * retrieval uses — `resolveEmbeddingConfig`/`resolveRerankConfig` for the
 * boundary, then the engine's own adapter and request shape — so a probe that
 * passes cannot be followed by a save that fails on a different code path, and
 * a probe that fails reports the same `KB_RETRIEVAL_*` wording a search would
 * show. Nothing about the draft is persisted: the credential write still
 * happens only after a successful probe, and the probe itself never writes.
 *
 * The credential ref is NOT taken from the payload — `credentialTarget` fixes
 * it to the engine's one ref, so a probe can only ever address the same
 * credential a real retrieval would. `bearer` is the one-time value the
 * operator typed into the Key field on this very save: it is not in the
 * credential store yet, so it is used verbatim and never persisted here. With
 * no draft key the ref is resolved fresh through the official credentials
 * domain, and an empty resolution probes unauthenticated exactly like a real
 * call would.
 */
const probeSettings = async (
  ctx: Context,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ProbeVerdict> => {
  const engine = payload.engine as 'embedding' | 'rerank';
  const ref = credentialTarget(engine) as string;
  const endpoint = (payload.endpoint as string).trim();
  const allowSelfSignedTls = payload.allowSelfSignedTls === true;
  const rawBearer = typeof payload.bearer === 'string' ? payload.bearer.trim() : '';
  const draftBearer = rawBearer === '' ? undefined : rawBearer;

  const resolveCredential = async (name: string): Promise<string | undefined> => {
    if (draftBearer !== undefined) return draftBearer;
    return (await ctx.credentials.resolve(credentialRef(name)))?.value;
  };

  if (engine === 'embedding') {
    const model = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : undefined;
    const config = resolveEmbeddingConfig({
      protocol: payload.protocol as EmbeddingProtocol,
      endpoint,
      ...(model === undefined ? {} : { model }),
      credentialRef: ref,
      // A bounded probe timeout, never the configured one (see PROBE_TIMEOUT_MS).
      timeoutMs: PROBE_TIMEOUT_MS,
      allowSelfSignedTls,
    });
    // A non-empty input is mandatory: `embed` early-returns on an empty list,
    // which would turn an unreachable endpoint into a fake success.
    const vectors = await new EmbeddingClient(resolveCredential).embed(config, [PROBE_INPUT], signal);
    const dims = vectors[0]?.length ?? 0;
    return { engine, endpoint: config.endpoint, message: `embedding 连通成功（协议 ${config.protocol}，向量维度 ${dims}）。` };
  }

  const rerankModel = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : undefined;
  const config = resolveRerankConfig({
    ...(typeof payload.protocol === 'string' ? { protocol: payload.protocol as RerankProtocol } : {}),
    endpoint,
    ...(rerankModel === undefined ? {} : { model: rerankModel }),
    credentialRef: ref,
    timeoutMs: PROBE_TIMEOUT_MS,
    allowSelfSignedTls,
  });
  // A non-empty document list is mandatory: `rerank` early-returns on an empty
  // list, same fake-success trap as the embedding side.
  const scores = await new RerankClient(resolveCredential).rerank(config, PROBE_INPUT, [PROBE_INPUT], 1, signal);
  return {
    engine,
    endpoint: config.endpoint,
    message: `rerank 连通成功（协议 ${config.protocol}${config.model === undefined ? '' : `，模型 ${config.model}`}，返回 ${scores.length} 个评分）。`,
  };
};

/** Management surface actor: the signed-in human operator (never a service principal).
 * 治理栈可选化：经 manager 的 governance adapter 派生——governed 走 identity.profile()，
 * single-user 返回固定锚点 actor（page:* 会话派生语义两种模式一致）。 */
const actor = (kb: KnowledgeManager): ActorContext => kb.governance.pageActor();

export function registerKnowledgeConnection(ctx: Context): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection;
  const manager = ctx.workdshKnowledge as KnowledgeManager;
  const unregister = connection.fetch.register({
    path: knowledgeManagementPath,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      let body: Record<string, unknown> | undefined;
      try {
        body = record(await request.json());
      } catch {
        // A malformed JSON body is a client error, not an internal failure.
        return invalidRequest();
      }
      try {
        const endpoint = body?.endpoint;
        const payload = record(body?.payload) ?? {};
        const current = actor(manager);
        const kb = ctx.workdshKnowledge;
        if (endpoint === 'bases.list') {
          // IA-09 列表分区：除库本身外附上服务端解析的当前主体 id，页面据此把
          // 可见集拆成「我的知识库 / 组织知识库 / 共享给我」——主体身份永远来自
          // 受信 profile，不接受页面自报。mode 供客户端双模式呈现（单人模式隐藏
          // 授权面板并显示徽标）。
          const bases = await kb.listBases(current, request.signal);
          // library-optional：libraryAvailable 供页面隐藏「从资料库登记」入口。
          return Response.json(ok({ principalId: current.principalId, mode: manager.mode, libraryAvailable: manager.libraryAvailable, bases }));
        }
        // 页面建库（v8 补，v11 加描述）：与模型 `kb_create` 工具走同一个 `createBase`，
        // 页面提供标题、可选描述与规则切片，其余字段由 `pageRuleToInput`/`normalizeRule`
        // 补齐校验；授权、审计与 library 文件夹映射全部在服务端完成，端点不复制业务逻辑。
        if (endpoint === 'bases.create' && isNonEmpty(payload.title)) {
          if (payload.title.length > KB_TITLE_MAX) return invalidRequest();
          if (payload.description !== undefined && typeof payload.description !== 'string') return invalidRequest();
          if (typeof payload.description === 'string' && payload.description.length > KB_DESCRIPTION_MAX) return invalidRequest();
          const rawRule = payload.rule === undefined ? {} : record(payload.rule);
          if (rawRule === undefined) return invalidRequest();
          const rule = pageRuleToInput(rawRule as PageRuleInput);
          return Response.json(ok(await kb.createBase(current, payload.title, rule, request.signal, {
            ...(typeof payload.description === 'string' ? { description: payload.description } : {}),
          })));
        }
        // 页面「设置」：改名称/描述，与模型工具同一个 `updateBase`；改名时服务端
        // 同步重命名映射的资料库文件夹，归档库由服务端拒绝（KB_NOT_FOUND 只读拦截）。
        if (endpoint === 'bases.update' && isNonEmpty(payload.kb_id)) {
          const hasTitle = payload.title !== undefined;
          const hasDescription = payload.description !== undefined;
          if (!hasTitle && !hasDescription) return invalidRequest();
          if (hasTitle && (typeof payload.title !== 'string' || payload.title.length > KB_TITLE_MAX)) return invalidRequest();
          if (hasDescription && (typeof payload.description !== 'string' || payload.description.length > KB_DESCRIPTION_MAX)) return invalidRequest();
          return Response.json(ok(await kb.updateBase(current, payload.kb_id, {
            ...(hasTitle ? { title: payload.title as string } : {}),
            ...(hasDescription ? { description: payload.description as string } : {}),
          }, request.signal)));
        }
        // 「删除」= 归档（AGENTS.md：已发布对象删除使用归档）：仅改 status/updatedAt，
        // library 文件夹、文档与分块全部保留，因此可恢复；服务端幂等。
        if (endpoint === 'bases.archive' && isNonEmpty(payload.kb_id)) {
          return Response.json(ok(await kb.archiveBase(current, payload.kb_id, request.signal)));
        }
        // 恢复归档：归档是 metadata-only，恢复只把 status 改回 active，
        // 不重建 library 文件夹、不重跑入库；服务端幂等。
        if (endpoint === 'bases.restore' && isNonEmpty(payload.kb_id)) {
          return Response.json(ok(await kb.restoreBase(current, payload.kb_id, request.signal)));
        }
        // 彻底删除：库 + 全部文档 + 资料库对应目录与文档。
        // 危险操作；客户端有二次确认弹框，服务端按 manage 权限检查。
        if (endpoint === 'bases.purge' && isNonEmpty(payload.kb_id)) {
          await kb.purgeBase(current, payload.kb_id, request.signal);
          return Response.json(ok({ ok: true }));
        }
        if (endpoint === 'documents.list' && isNonEmpty(payload.kb_id)) {
          let filter: { status?: KbIngestStatus; includeArchived?: boolean } | undefined;
          if (payload.status !== undefined) {
            if (typeof payload.status !== 'string' || !KB_DOCUMENT_STATUSES.includes(payload.status)) return invalidRequest();
            filter = { status: payload.status as KbIngestStatus };
          }
          // 「显示已归档」开关：默认不列出归档文档（M2ex 文档归档态）。
          if (payload.include_archived === true) filter = { ...filter, includeArchived: true };
          return Response.json(ok(await kb.listDocuments(current, payload.kb_id, filter, request.signal)));
        }
        if (endpoint === 'document.status' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.document_id)) {
          return Response.json(ok(await kb.documentStatus(current, payload.kb_id, payload.document_id, request.signal)));
        }
        if (endpoint === 'rule.get' && isNonEmpty(payload.kb_id)) {
          const base = await kb.getBase(current, payload.kb_id, request.signal);
          return Response.json(ok(await kb.getRule(current, base.ingestRuleId, request.signal)));
        }
        if (endpoint === 'rule.update' && isNonEmpty(payload.kb_id)) {
          const rulePayload = record(payload.rule);
          if (rulePayload === undefined) return invalidRequest();
          const base = await kb.getBase(current, payload.kb_id, request.signal);
          const currentRule = await kb.getRule(current, base.ingestRuleId, request.signal);
          const rule = pageRuleToInput(rulePayload as PageRuleInput, currentRule);
          return Response.json(ok(await kb.updateRule(current, base.ingestRuleId, rule, request.signal)));
        }
        if (endpoint === 'search' && isNonEmpty(payload.kb_id) && typeof payload.text === 'string' && payload.text.trim()) {
          // 元数据过滤：前端/Agent 可附 `metadata` 键值过滤，全键
          // 精确匹配；text 同时命中元数据值（retrieval 内实现）。
          let metadata: KbMetadata | undefined;
          if (payload.metadata !== undefined && typeof payload.metadata === 'object' && payload.metadata !== null) {
            for (const [key, value] of Object.entries(payload.metadata as Record<string, unknown>)) {
              if (!isNonEmpty(key) || typeof value !== 'string' || value === '') return invalidRequest();
              metadata = { ...metadata, [key]: value };
            }
          }
          const citations = await kb.search(
            current,
            {
              kbId: payload.kb_id,
              text: payload.text,
              ...(typeof payload.top_k === 'number' && Number.isInteger(payload.top_k) && payload.top_k > 0 ? { topK: payload.top_k } : {}),
              ...(metadata === undefined ? {} : { metadata }),
            },
            request.signal,
          );
          return Response.json(ok({ citations }));
        }
        if (endpoint === 'ask' && isNonEmpty(payload.kb_id) && typeof payload.text === 'string' && payload.text.trim()) {
          const answer = await kb.ask(
            current,
            {
              kbId: payload.kb_id,
              text: payload.text,
              ...(typeof payload.top_k === 'number' && Number.isInteger(payload.top_k) && payload.top_k > 0 ? { topK: payload.top_k } : {}),
            },
            // Explicit session only when the page addresses a saved one;
            // otherwise the page actor's derived sessionId (see actor()) takes
            // the qa state-② path — one stable auto conversation per operator.
            isNonEmpty(payload.session_id) ? payload.session_id : undefined,
            request.signal,
          );
          return Response.json(ok({ answer }));
        }
        if (endpoint === 'sessions.list' && isNonEmpty(payload.kb_id)) {
          return Response.json(ok(await kb.listSessions(current, payload.kb_id, request.signal)));
        }
        // 会话勾选：composer 勾选的知识库随 Harness 会话持久化；读取时服务端
        // 按库当前标题/状态解析，归档或失效的库自动从结果中剔除。
        if (endpoint === 'selection.get' && isNonEmpty(payload.session_id)) {
          return Response.json(ok(await kb.taskSelection(current, payload.session_id, request.signal)));
        }
        if (endpoint === 'selection.set' && isNonEmpty(payload.session_id) && Array.isArray(payload.kb_ids)) {
          const kbIds = payload.kb_ids.filter(isNonEmpty);
          if (kbIds.length !== payload.kb_ids.length) return invalidRequest();
          return Response.json(ok(await kb.setTaskSelection(current, payload.session_id, kbIds, request.signal)));
        }
        // 默认问答库：按主体持久化的一组库。新建对话时由客户端自动带入，
        // 因此这里只负责读写，不做「哪次会话该带什么」的判断。
        if (endpoint === 'default.get') {
          return Response.json(ok(await kb.defaultSelection(current, request.signal)));
        }
        if (endpoint === 'default.set' && Array.isArray(payload.kb_ids)) {
          const kbIds = payload.kb_ids.filter(isNonEmpty);
          if (kbIds.length !== payload.kb_ids.length) return invalidRequest();
          return Response.json(ok(await kb.setDefaultSelection(current, kbIds, request.signal)));
        }
        if (endpoint === 'documents.preview' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.document_id)) {          return Response.json(ok(await kb.previewDocument(current, payload.kb_id, payload.document_id, previewOverrides(payload), request.signal)));
        }
        // 下载原件：返回 canonical base64 + 文件名 + 媒体类型，页面
        // 自己拼 Blob 触发下载。原件在共享存储里，所以成员 A 上传的文件成员 B 也能取。
        // 没有原件的历史记录明确抛 KB_ORIGINAL_MISSING（服务层），这里不吞。
        if (endpoint === 'documents.download' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.document_id)) {
          const original = await kb.downloadOriginal(current, payload.kb_id, payload.document_id, request.signal);
          return Response.json(ok({
            file_name: original.fileName,
            media_type: original.mediaType,
            base64: Buffer.from(original.bytes).toString('base64'),
          }));
        }
        // 登记式入库（v8 页面入口）：资料库页面「加入知识库」与知识库页面「从资料库登记」
        // 都汇到这一端点。字节不上传——attach 语义下 bytes 为空占位，正文与尺寸全部由
        // library 资产裁定；幂等 operationId 由服务端生成（每次点击一次独立登记，
        // 重复登记由规则 dedup 兜底返回既有文档）。
        if (endpoint === 'documents.attach' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.asset_id) && isNonEmpty(payload.name)) {
          if (typeof payload.name !== 'string' || payload.name.length > ATTACH_NAME_MAX) return invalidRequest();
          if (payload.revision_id !== undefined && !isNonEmpty(payload.revision_id)) return invalidRequest();
          return Response.json(ok(await kb.upload(current, payload.kb_id, {
            name: payload.name,
            bytes: new Uint8Array(0),
            operationId: `kb-ui-${randomUUID()}`,
            attach: { assetId: payload.asset_id, ...(payload.revision_id === undefined ? {} : { revisionId: payload.revision_id }) },
          }, request.signal)));
        }
        // 页面直传：面板选择本地文件，浏览器读为 canonical base64，这里解码成
        // 字节后走 `upload` 的 bytes 模式——library.importAsset 落资产与登记入库是同一条
        // 管线，本端点不发明第二套入库语义。幂等 operationId 由服务端生成（每次点击一次
        // 独立上传）；base64 非法或超大在解码/物化前拒绝为 400。
        if (endpoint === 'documents.upload' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.name) && typeof payload.base64 === 'string') {
          if (payload.name.length > ATTACH_NAME_MAX || payload.base64.length > UPLOAD_BASE64_MAX) return invalidRequest();
          const bytes = decodeBase64(payload.base64);
          if (bytes === undefined) return invalidRequest();
          // 必填元数据：页面直传也要提供 metadataRequired 的键值，
          // 否则启用必填元数据的库每笔 UI 上传都被 KB_METADATA_MISSING 拒收。
          let metadata: KbMetadata | undefined;
          if (payload.metadata !== undefined && typeof payload.metadata === 'object' && payload.metadata !== null) {
            for (const [key, value] of Object.entries(payload.metadata as Record<string, unknown>)) {
              if (!isNonEmpty(key) || typeof value !== 'string') return invalidRequest();
              metadata = { ...metadata, [key]: value };
            }
          }
          if (payload.relative_path !== undefined && !isNonEmpty(payload.relative_path)) return invalidRequest();
          if (payload.folder_id !== undefined && !isNonEmpty(payload.folder_id)) return invalidRequest();
          const onConflict = conflictPolicy(payload.on_conflict);
          if (onConflict === 'invalid') return invalidRequest();
          return Response.json(ok(await kb.upload(current, payload.kb_id, {
            name: payload.name,
            bytes,
            operationId: `kb-ui-${randomUUID()}`,
            ...(metadata === undefined ? {} : { metadata }),
            ...(typeof payload.relative_path === 'string' ? { relativePath: payload.relative_path } : {}),
            ...(typeof payload.folder_id === 'string' ? { folderId: payload.folder_id } : {}),
            ...(onConflict === undefined ? {} : { onConflict }),
          }, request.signal)));
        }
        // 文档删除：仅终态文档可删（非终态 → KB_INGEST_ACTIVE）；library 源资产
        // 一律保留（登记式/上传式的正文真源都在 library）。
        if (endpoint === 'documents.remove' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.document_id)) {
          await kb.removeDocument(current, payload.kb_id, payload.document_id, request.signal);
          return Response.json(ok({ removed: true }));
        }
        // ---- 文件夹（M2ex）：浏览视图的层级来源，空文件夹也在其中。
        if (endpoint === 'folders.list' && isNonEmpty(payload.kb_id)) {
          return Response.json(ok({ folders: await kb.listFolders(current, payload.kb_id, request.signal) }));
        }
        if (endpoint === 'folders.create' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.name)) {
          if (payload.name.length > FOLDER_NAME_MAX) return invalidRequest();
          if (payload.parent_id !== undefined && !isNonEmpty(payload.parent_id)) return invalidRequest();
          const onConflict = conflictPolicy(payload.on_conflict);
          if (onConflict === 'invalid') return invalidRequest();
          return Response.json(ok(await kb.createFolder(current, payload.kb_id, {
            name: payload.name,
            ...(typeof payload.parent_id === 'string' ? { parentId: payload.parent_id } : {}),
            ...(onConflict === undefined ? {} : { onConflict }),
          }, request.signal)));
        }
        if (endpoint === 'folders.rename' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.folder_id) && isNonEmpty(payload.name)) {
          if (payload.name.length > FOLDER_NAME_MAX) return invalidRequest();
          const onConflict = conflictPolicy(payload.on_conflict);
          if (onConflict === 'invalid') return invalidRequest();
          return Response.json(ok(await kb.renameFolder(current, payload.kb_id, payload.folder_id, payload.name, onConflict, request.signal)));
        }
        if (endpoint === 'folders.move' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.folder_id)) {
          if (payload.target_folder_id !== undefined && !isNonEmpty(payload.target_folder_id)) return invalidRequest();
          const onConflict = conflictPolicy(payload.on_conflict);
          if (onConflict === 'invalid') return invalidRequest();
          return Response.json(ok(await kb.moveFolder(
            current, payload.kb_id, payload.folder_id, payload.target_folder_id as string | undefined, onConflict, request.signal,
          )));
        }
        if (endpoint === 'folders.remove' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.folder_id)) {
          const archived = await kb.deleteFolder(current, payload.kb_id, payload.folder_id, request.signal);
          return Response.json(ok({ archived }));
        }
        // 多选移动：文档与文件夹混选，一次结构锁内完成（不带策略则整批冲突失败）。
        if (endpoint === 'entries.move' && isNonEmpty(payload.kb_id)) {
          const documentIds = idList(payload.document_ids);
          const folderIds = idList(payload.folder_ids);
          if (documentIds === 'invalid' || folderIds === 'invalid') return invalidRequest();
          if (payload.target_folder_id !== undefined && !isNonEmpty(payload.target_folder_id)) return invalidRequest();
          const onConflict = conflictPolicy(payload.on_conflict);
          if (onConflict === 'invalid') return invalidRequest();
          await kb.moveEntries(current, payload.kb_id, {
            ...(documentIds.length === 0 ? {} : { documentIds }),
            ...(folderIds.length === 0 ? {} : { folderIds }),
            ...(typeof payload.target_folder_id === 'string' ? { targetFolderId: payload.target_folder_id } : {}),
            ...(onConflict === undefined ? {} : { onConflict }),
          }, request.signal);
          return Response.json(ok({ moved: true }));
        }
        // 归档文档：从列表与检索里隐去，chunks 与原件保留，可恢复。
        if (endpoint === 'documents.archive' && isNonEmpty(payload.kb_id)) {
          const documentIds = idList(payload.document_ids);
          if (documentIds === 'invalid' || documentIds.length === 0) return invalidRequest();
          return Response.json(ok({ archived: await kb.archiveDocuments(current, payload.kb_id, documentIds, request.signal) }));
        }
        if (endpoint === 'documents.restore' && isNonEmpty(payload.kb_id)) {
          const documentIds = idList(payload.document_ids);
          if (documentIds === 'invalid' || documentIds.length === 0) return invalidRequest();
          return Response.json(ok({ restored: await kb.restoreDocuments(current, payload.kb_id, documentIds, request.signal) }));
        }
        if (endpoint === 'citations.listSession' && isNonEmpty(payload.session_id)) {
          return Response.json(ok({ turns: (kb as KnowledgeManager).citationStore.listSession(payload.session_id) }));
        }
        if (endpoint === 'library.nodes') {
          if (payload.parent_id !== undefined && !isNonEmpty(payload.parent_id)) return invalidRequest();
          return Response.json(ok(await kb.listLibraryNodes(current, payload.parent_id as string | undefined, request.signal)));
        }
        // Settings-page credential bridge. The engine selector fixes the ref;
        // `describe` returns presence facts only, and `set`/`unset` forward to
        // the official credentials domain — the plaintext crosses once on the
        // request and is never echoed back, logged or persisted anywhere else.
        if (endpoint === 'credential.describe') {
          const ref = credentialTarget(payload.engine);
          if (ref === undefined) return invalidRequest();
          return Response.json(ok(await credentialView(ctx, ref)));
        }
        if (endpoint === 'credential.set') {
          const ref = credentialTarget(payload.engine);
          if (ref === undefined) return invalidRequest();
          if (typeof payload.value !== 'string' || !payload.value.trim() || payload.value.length > CREDENTIAL_VALUE_MAX) return invalidRequest();
          try {
            await ctx.credentials.set(credentialRef(ref), payload.value);
          } catch (cause) {
            // The official provider refuses writes with an Error (read-only
            // source shadowing the ref) — a client-recoverable 400. Anything
            // that is not an Error is a provider-internal failure and must
            // surface as 500 kb/internal, not as a fake client mistake.
            if (!(cause instanceof Error)) throw cause;
            return credentialDenied(cause);
          }
          return Response.json(ok(await credentialView(ctx, ref)));
        }
        if (endpoint === 'credential.unset') {
          const ref = credentialTarget(payload.engine);
          if (ref === undefined) return invalidRequest();
          try {
            await ctx.credentials.unset(credentialRef(ref));
          } catch (cause) {
            if (!(cause instanceof Error)) throw cause;
            return credentialDenied(cause);
          }
          return Response.json(ok(await credentialView(ctx, ref)));
        }
        // 「保存前探测」: measure the DRAFT endpoints against the real engines
        // and let the page refuse a save that would not actually work. Shape
        // only here (engine selector, endpoint string, bearer cap); every
        // value judgement is the engine adapter's `resolve*Config`, whose
        // `KB_PARSE_FAILED` comes back as the page's own 400 message.
        if (endpoint === 'settings.probe') {
          if (!isNonEmpty(payload.engine) || (payload.engine !== 'embedding' && payload.engine !== 'rerank')) return invalidRequest();
          if (!isNonEmpty(payload.endpoint)) return invalidRequest();
          if (payload.bearer !== undefined && (typeof payload.bearer !== 'string' || payload.bearer.length > CREDENTIAL_VALUE_MAX)) return invalidRequest();
          return Response.json(ok(await probeSettings(ctx, payload, request.signal)));
        }
        return invalidRequest();
      } catch (cause) {
        if (cause instanceof KbError) {
          // details 必须带出去：重名三选一的弹窗要的就是 `details.conflict`
          // （类型、名字、旧文档状态），页面据此渲染选项后再带策略重试。
          return Response.json(failWith(cause.code, cause.message, cause.details), { status: 400 });
        }
        // 授权/成员目录拒绝（revision 冲突、非 active 主体、越权等）带着稳定 code
        // 到达页面，页面据此分支呈现——绝不是 500 面具。
        const code = governanceCode(cause);
        if (code !== undefined) {
          return Response.json(fail(code, cause instanceof Error ? cause.message : '授权操作被拒绝。'), { status: 400 });
        }
        return Response.json(fail('kb/internal', '知识库服务内部错误。'), { status: 500 });
      }
    },
  });
  ctx.effect(() => unregister, 'workdshKnowledge.fetch');
}
