/**
 * External MCP endpoint `/knowledge/mcp` (D17 / P1-13, KB-07; plan §9/§9.1).
 *
 * Streamable HTTP on the official Host webServer seam (`ctx.webServer.register`
 * — a bare node:http carrier with NO trust boundary), reusing the OCR-verified
 * `@modelcontextprotocol/sdk` form: stateful multi-session transports, bounded
 * session cap, per-session request serialization (packages/plugins/ocr/src/mcp/index.ts
 * precedent). Governance modes (2026-11-18 用户定案：单人版免令牌):
 * - governed（团队版）: every request must present `Authorization: Bearer <token>`;
 *   the token is resolved to an account ActorContext by the ADR-0039 identity
 *   provider (`authenticate`). Missing/malformed → 401,
 *   unrecognized/revoked/inactive → 403; a provider without `authenticate`
 *   answers 501 per request (fail closed — never an unauthenticated endpoint).
 *   Registration itself never depends on the identity provider: the route is
 *   always mounted, because a registration-time throw would roll back every
 *   sibling scope of this bundle entry (page bridge, model tools, prompt
 *   injection) and leave the whole feature offline.
 * - single-user（本地组合，治理栈缺席）: NO token at all — the endpoint only ever
 *   binds the loopback web server, so every request executes as the fixed local
 *   anchor actor (`governance.resolveActor`); token-management endpoints report
 *   「无需令牌」instead of failing.
 * The governed service-principal assertion lives
 * in the provider's directory check (`Membership.principalKind === 'service'`)
 * — `ActorContext` carries no such field and is never read for it here.
 *
 * The six external tools — `kb_create` / `kb_list` / `kb_status` / `kb_retry` /
 * `kb_search` / `kb_ask` — call the SAME `ctx.workdshKnowledge` service as the
 * page Remote and the model tools (never a second state source).
 * `kb_upload` is deliberately NOT exposed: external callers have no reliable
 * file-byte/reference channel (`ref.assetId` is library-internal context,
 * `hostPath` only means something on the same machine) — ingest goes through
 * the page or DSH-internal tools. `kb_list` is the REQUIRED discovery entry:
 * after a reconnect (or a token/principal switch) the caller finds its `kbId`
 * by token alone. Sync semantics: callers poll `kb_status` (MCP task primitives
 * are unsupported; the async semantics live in the `KbDocument` state machine).
 *
 * Governance: every business call is authorized + audited inside the manager
 * (per-action `workdshAccess.authorize` + `workdshAudit.append`); this endpoint
 * additionally audits the per-request authentication (`knowledge.mcp.auth`)
 * with non-sensitive references only (the credential record alias under the
 * neutral `authAlias` key — the audit contract rejects keys matching
 * /(credential|password|secret|token)/i, so the key itself must stay neutral
 * and the plaintext token never appears anywhere).
 *
 * Disposal is owned by `ctx.effect(...)`: unloading the scope disposes the
 * route (endpoint goes offline, 404) and closes every live transport.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Context } from '@deepseek-ai/cordis';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { ActorContext, AuditOutcome, AuditService } from 'workdsh-contracts';
import type { IngestRuleInput, KbIngestStatus } from 'workdsh-contracts/knowledge';
import { KbError } from '../domain/values.js';
import { ABSOLUTE_CHUNK_SIZE_CEILING, defaultIngestRuleInput } from '../services/rule.js';
import type { KnowledgeManager } from '../services/knowledge-manager.js';
import { ASK_CONTEXT_LIMIT, boundText, baseValue, documentValue, presentCitations, truncateDocumentList } from '../tools/kb-tools.js';
// Runtime-structural seam (ADR-0039): the endpoint only relies on these shapes
// from the provider; `import type` is erased at build — no runtime dependency.
import type { AuthenticatedMcpPrincipal, TokenIdentityService } from './token-identity.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Contributed by the official dsh-host-webserver bundle service. */
    webServer: import('@deepseek-ai/dsh-host-webserver').WebServer;
  }
}

/** Bearer token parsed from the request, or `undefined` when missing/malformed (→ 401). */
function readBearer(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer ([^\s]+)$/.exec(header);
  const token = match?.[1];
  return token ? token : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const unauthorized = (res: ServerResponse, status: 401 | 403): void => sendJson(res, status, { code: 'KB_UNAUTHORIZED' });

/** Map a thrown error to a stable MCP tool result (domain codes for KbError; no invented codes). */
function errorResult(error: unknown): { content: { type: 'text'; text: string }[]; isError: true } {
  if (error instanceof KbError) {
    return { content: [{ type: 'text', text: JSON.stringify({ code: error.code, message: error.message }) }], isError: true };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text', text: JSON.stringify({ message }) }], isError: true };
}

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });

/** `kb_create` argument → rule input with the documented defaults; the service's normalizeRule stays authoritative. */
function ruleFromCreateArgs(args: {
  formats?: string[];
  max_bytes?: number;
  dedup?: 'sha256' | 'name+size' | 'none';
  metadata_required?: string[];
  name_pattern?: string;
  chunk_size?: number;
  chunk_overlap?: number;
  chunk_max_chunks?: number;
  vector_indexing?: boolean;
}): IngestRuleInput {
  // Defaults come from the rule module itself (single source of truth) — never
  // re-typed here, so a changed default cannot drift between page / model / MCP.
  const defaults = defaultIngestRuleInput();
  return {
    ...defaults,
    formats: args.formats ?? defaults.formats,
    maxBytes: args.max_bytes ?? defaults.maxBytes,
    ...(args.name_pattern === undefined ? {} : { namePattern: args.name_pattern }),
    dedup: args.dedup ?? defaults.dedup,
    metadataRequired: args.metadata_required ?? defaults.metadataRequired,
    chunk: {
      ...defaults.chunk,
      size: args.chunk_size ?? defaults.chunk.size,
      overlap: args.chunk_overlap ?? defaults.chunk.overlap,
      maxChunks: args.chunk_max_chunks ?? defaults.chunk.maxChunks,
    },
    indexing: { ...defaults.indexing, vector: args.vector_indexing === true },
  };
}

/**
 * Build the per-session MCP server. Tool handlers read the actor that the
 * request handler authenticated (holders are per session, refreshed per
 * request, so revocation applies to every subsequent request of the session).
 */
function buildMcpServer(
  knowledge: Context['workdshKnowledge'],
  holder: { current?: ActorContext },
): McpServer {
  const server = new McpServer({ name: 'workdsh-knowledge', version: '0.1.0' });
  const actor = (): ActorContext => {
    const current = holder.current;
    if (!current) throw new KbError('KB_UNAUTHORIZED', 'request actor is not authenticated');
    return current;
  };

  server.registerTool(
    'kb_create',
    {
      title: '创建知识库',
      description: '创建一个知识库并返回 kb_id。知识库自带入库规则：格式白名单（默认 .md/.txt/.html/.pdf/.docx/.pptx）、大小上限（默认 50 MiB）、去重策略（默认 sha256）与切分配置（默认 512 字符/80 重叠）；省略的参数用默认值。开启 vector_indexing 需要已配置 embedding，否则检索会报 KB_RETRIEVAL_UNAVAILABLE。kb_upload 不在对外端点暴露：入库走页面或 DSH 内工具。',
      inputSchema: {
        title: z.string().min(1),
        formats: z.array(z.string()).optional(),
        max_bytes: z.number().int().positive().optional(),
        dedup: z.enum(['sha256', 'name+size', 'none']).optional(),
        metadata_required: z.array(z.string()).optional(),
        name_pattern: z.string().optional(),
        chunk_size: z.number().int().positive().max(ABSOLUTE_CHUNK_SIZE_CEILING).optional(),
        chunk_overlap: z.number().int().nonnegative().optional(),
        chunk_max_chunks: z.number().int().positive().optional(),
        vector_indexing: z.boolean().optional(),
      },
    },
    async (args, extra) => {
      try {
        return text(baseValue(await knowledge.createBase(actor(), args.title, ruleFromCreateArgs(args), extra.signal)));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'kb_list',
    {
      title: '枚举可见知识库',
      description: '枚举当前主体可见的知识库，返回 kb_id / title / status / document_count / updated_at（跨组织与跨主体由服务端过滤，不返回他人对象的存在性）。重连、换调用方或换 token 主体后，仅凭 token 调本工具即可发现 kbId，再用 kb_status / kb_search / kb_ask 继续。默认不含已归档库（include_archived=true 时包含）。提供可选 kb_id 时改为返回该库文档状态列表（最多前 50 条，供入库轮询）。',
      inputSchema: {
        include_archived: z.boolean().optional(),
        kb_id: z.string().min(1).optional(),
      },
    },
    async (args, extra) => {
      try {
        if (args.kb_id !== undefined) {
          const documents = await knowledge.listDocuments(actor(), args.kb_id, undefined, extra.signal);
          // Same bounded roster as `kb_status`: this branch is the polling
          // shorthand, not an unbounded document dump.
          return text({ kb_id: args.kb_id, ...truncateDocumentList(documents.map(documentValue)) });
        }
        const bases = await knowledge.summarizeBases(actor(), extra.signal);
        const includeArchived = args.include_archived === true;
        const rows = [];
        for (const base of bases) {
          if (!includeArchived && base.status === 'archived') continue;
          rows.push({
            kb_id: base.id,
            title: base.title,
            status: base.status,
            document_count: base.documentCount,
            updated_at: base.updatedAt,
          });
        }
        return text({ count: rows.length, bases: rows });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'kb_status',
    {
      title: '查询入库状态',
      description: '查询知识库文档的入库状态（对外同步语义：入库是异步的，用本工具轮询）。提供 document_id 返回该库全部文档中它的详情；省略时返回该库文档列表（最多前 50 条，超出时 truncated=true 且 count 仍为全量；可用 status 过滤）。状态机：pending → parsing → indexing → ready；failed 文档的 failure.code 说明原因（准入类拒绝重试无效，瞬态失败可 kb_retry）。库或文档不存在或不属于当前主体返回 KB_NOT_FOUND。',
      inputSchema: {
        kb_id: z.string().min(1),
        document_id: z.string().min(1).optional(),
        status: z.enum(['pending', 'parsing', 'indexing', 'ready', 'failed']).optional(),
      },
    },
    async (args, extra) => {
      try {
        if (args.document_id !== undefined) {
          const document = await knowledge.documentStatus(actor(), args.kb_id, args.document_id, extra.signal);
          return text({ kb_id: args.kb_id, count: 1, truncated: false, documents: [documentValue(document)] });
        }
        const documents = await knowledge.listDocuments(
          actor(),
          args.kb_id,
          args.status === undefined ? undefined : { status: args.status as KbIngestStatus },
          extra.signal,
        );
        // Same bounded roster as the model-side `kb_status` (plan §9): the
        // external caller must not receive an unbounded document list either.
        return text({ kb_id: args.kb_id, ...truncateDocumentList(documents.map(documentValue)) });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'kb_retry',
    {
      title: '重试入库文档',
      description: '重试一个 failed 的知识库文档：按当前规则重跑解析与索引。attempts 未超预算时置回 pending 并异步重跑（用 kb_status 轮询）；预算已耗尽时返回原文档并附加警告，不再入队。准入类失败（格式/大小/命名/元数据）重试无法修复，请改文件或规则后经页面重新入库。ready 文档重试是显式重建（重新读取与切分、重建向量）。',
      inputSchema: {
        kb_id: z.string().min(1),
        document_id: z.string().min(1),
      },
    },
    async (args, extra) => {
      try {
        return text(documentValue(await knowledge.retry(actor(), args.kb_id, args.document_id, extra.signal)));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'kb_search',
    {
      title: '知识库检索',
      description: '在一个知识库内检索，返回带引用的片段（混合 BM25 + 可选向量）。引用含 document_id/chunk_id/location/excerpt/score，按返回顺序编号 [1]、[2]…；score 语义随库模式不同（BM25-only 为归一化 BM25 分，hybrid 为 RRF 融合分），不可跨库比较。基于这些片段作答时，正文每个结论后标 [n]，正文结束后另起「信息来源」段逐条列出 `[n] 文档名 · 位置`。引用过多时返回摘要与 chunk 引用路径并置 truncated=true。库不存在/已归档返回 KB_NOT_FOUND；开启向量但 embedding 不可用返回 KB_RETRIEVAL_UNAVAILABLE（无 BM25 回退）。',
      inputSchema: {
        kb_id: z.string().min(1),
        text: z.string().min(1),
        top_k: z.number().int().positive().max(50).optional(),
      },
    },
    async (args, extra) => {
      try {
        const citations = await knowledge.search(actor(), {
          kbId: args.kb_id,
          text: args.text,
          ...(args.top_k === undefined ? {} : { topK: args.top_k }),
        }, extra.signal);
        const { citations: bounded, truncated } = presentCitations(citations);
        return text({
          kb_id: args.kb_id,
          query: args.text,
          count: bounded.length,
          truncated,
          citations: bounded,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'kb_ask',
    {
      title: '知识库问答',
      description: '在一个知识库内提问，返回带编号引用的可引用上下文（检索拼装语义：服务侧不生成答案文本，答案由调用方基于 context 与 [n] 引用撰写）。引用纪律：正文每个结论后紧跟 [n] 标注，正文结束后另起「信息来源」段逐条列出 `[n] 文档名 · 位置`，编号与 context 中的 [n] 一一对应；未使用任何引用时信息来源写「无（未使用知识库内容）」。对外调用方每次提问返回独立 session_id（无 Harness 会话语境，不自动归并）；引用过多时 citations 截断为摘要与 chunk 引用路径并置 truncated=true。',
      inputSchema: {
        kb_id: z.string().min(1),
        text: z.string().min(1),
        top_k: z.number().int().positive().max(50).optional(),
      },
    },
    async (args, extra) => {
      try {
        const answer = await knowledge.ask(actor(), {
          kbId: args.kb_id,
          text: args.text,
          ...(args.top_k === undefined ? {} : { topK: args.top_k }),
        }, undefined, extra.signal);
        const { citations: bounded, truncated } = presentCitations(answer.citations);
        return text({
          kb_id: args.kb_id,
          session_id: answer.sessionId,
          question: answer.question,
          context: boundText(answer.context, ASK_CONTEXT_LIMIT),
          count: bounded.length,
          truncated,
          citations: bounded,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

/** The exact MCP tool set this endpoint exposes; asserted by tests (kb_upload is NOT here). */
export const MCP_TOOL_NAMES = ['kb_create', 'kb_list', 'kb_status', 'kb_retry', 'kb_search', 'kb_ask'] as const;

/** Hard cap on live MCP sessions: a valid token cannot exhaust the Host with unbounded transports. */
export const MCP_MAX_SESSIONS = 64;

/**
 * Mount the endpoint on the injected scope. Mode decides auth per request
 * (2026-11-18 用户定案：单人版免令牌；2026-11-23 竞态修复：治理惰性桥可能在
 * 注册后才切 governed，mode/audit 逐请求实时解析):
 * - single-user（治理栈缺席，本地组合）: NO bearer check — every
 *   request executes as the fixed local anchor actor and the auth event is
 *   logged via `governance.auditMcpAuth`.
 * - governed（团队版）: requires a provider that authenticates account-scoped
 *   tokens (`authenticate`); a provider without it answers 501 per request
 *   (fail closed), never falling back to `resolve`/`profile` and never
 *   disabling the route at registration — see the block comment in the body.
 *   `workdshAudit` is resolved per request: single-user compositions have
 *   none (local log carries the fact), governed compositions audit every
 *   authentication once the governance bridge has attached the stack.
 */
export function registerKnowledgeMcpEndpoint(ctx: Context): void {
  // 竞态修复（2026-11-23）：治理惰性桥可能在端点注册之后才把 manager 切到
  // governed，因此 mode 与 audit 一律逐请求实时解析，不再在注册期固化快照。
  const manager = ctx.workdshKnowledge as KnowledgeManager;

  // 注册期**不做模式判定、不抛错**（2026-12-08 修）：能力判断只属于逐请求分支。
  //
  // 原实现在装配期读一次 `manager.mode`，若已判 governed 而 identity 缺账号级鉴权就
  // `throw`。在本仓库这是必炸路径：`workdshIdentity` 由
  // `workdsh-provider-identity-local` 提供，它没有 `authenticate()`（那属于团队版私有
  // 的 identity-service），而 Web 门层同时挂着 access/audit，于是装配期就是 governed。
  // 该 throw 会让**整个 bundle 条目激活失败**，Cordis 连带回滚同 fiber 里已经注册好的
  // 兄弟 scope——包括页面桥 `/api/workdsh-knowledge`、`kb_*` 工具与提示词注入，症状是
  // 「侧栏有入口、所有请求 404」。
  //
  // 而且注册期读 mode 本身就是错的位置：本函数下方的注释早已记载「治理惰性桥可能在
  // 端点注册之后才把 manager 切到 governed」，所以注册期的 mode 快照既可能漏判也可能
  // 误判。正确语义是：**永远挂载路由**，每个请求现查能力——single-user 走本地锚定
  // actor，governed + `authenticate` 走 Bearer，governed 缺 `authenticate` 则 fail
  // closed 答 501（绝不以无鉴权方式对外暴露）。
  const auditAuth = async (
    principal: AuthenticatedMcpPrincipal | undefined,
    outcome: Extract<AuditOutcome, 'succeeded' | 'denied'>,
    references?: Record<string, string>,
  ): Promise<void> => {
    // audit 逐请求实时解析：single-user 组合注册期没有 workdshAudit，治理桥
    // 升级 governed 后审计必须落到真实审计服务，不能用注册期 undefined。
    const audit = ctx.reflect.get('workdshAudit', false) as AuditService | undefined;
    if (!audit) {
      ctx.logger('workdsh-knowledge').info(`knowledge/mcp auth: ${outcome}`);
      return;
    }
    await audit.append({
      id: randomUUID(),
      occurredAt: new Date().toISOString(),
      requestId: principal?.actor.requestId ?? randomUUID(),
      principalId: principal?.actor.principalId ?? 'unknown',
      organizationId: principal?.actor.organizationId ?? 'unknown',
      action: 'knowledge.mcp.auth',
      outcome,
      code: outcome === 'succeeded' ? 'KNOWLEDGE_MCP_AUTH' : 'KNOWLEDGE_MCP_AUTH_DENIED',
      ...(references === undefined ? {} : { references }),
    });
  };

  // A denied request is fail-closed by definition: if the audit journal itself
  // is broken, log and still answer 401/403 instead of masking the status with
  // a transport-level 400. The succeeded path below keeps failing loud.
  const auditDeny = async (): Promise<void> => {
    try {
      await auditAuth(undefined, 'denied');
    } catch (error) {
      ctx.logger.warn('knowledge/mcp: denied 鉴权审计失败：%s', error instanceof Error ? error.message : error);
    }
  };

  mountSessions(ctx, ctx.workdshKnowledge, async (req, res) => {
    // 模式逐请求实时读取：治理桥晚到切 governed 后，新请求立即走账号级 Bearer。
    const governance = manager.governance;
    // ── 单人版：免令牌（2026-11-18 用户定案）────────────────────────────────
    // 本机回环端点直接以固定本地 actor 执行；工具内部授权走 single-user adapter
    // 的 allow-all，审计事件经 auditMcpAuth 落本地日志。
    if (governance.mode === 'single-user') {
      const actor = await governance.resolveActor();
      await governance.auditMcpAuth(actor.principalId, actor.organizationId, actor.requestId, 'succeeded');
      return actor;
    }
    // ── governed：账号级 Bearer Token 鉴权（ADR-0039，团队版不变）──────────
    const identity = ctx.reflect.get('workdshIdentity', false) as Partial<TokenIdentityService> | undefined;
    if (typeof identity?.authenticate !== 'function') {
      // 能力缺失是**请求级**结论，不是装配级事故：答 501 说明原因并 fail closed
      // （绝不降级成无鉴权对外暴露），页面桥与工具完全不受影响。
      ctx.logger.warn(
        'knowledge/mcp: 当前 workdshIdentity 提供方不支持账号级 MCP 令牌鉴权（需要 ADR-0039 提供方），'
        + '外部端点本次请求被拒绝（501）；知识库页面、工具与检索不受影响。',
      );
      await auditDeny();
      sendJson(res, 501, { code: 'KB_MCP_IDENTITY_UNSUPPORTED' });
      throw new SilentAuthReject();
    }
    const authenticate = identity.authenticate.bind(identity) as (token: string) => Promise<AuthenticatedMcpPrincipal | undefined>;
    const token = readBearer(req);
    if (token === undefined) {
      await auditDeny();
      unauthorized(res, 401);
      throw new SilentAuthReject();
    }
    let principal: AuthenticatedMcpPrincipal | undefined;
    try {
      principal = await authenticate(token);
    } catch (error) {
      // A provider failure is a 500, not a disguised 403. Details stay in
      // the Host log — the external body keeps the fixed auth-error shape
      // instead of echoing provider messages to the caller.
      ctx.logger.warn('knowledge/mcp: token 鉴权失败：%s', error instanceof Error ? error.message : error);
      sendJson(res, 500, { code: 'KB_UNAUTHORIZED' });
      throw new SilentAuthReject();
    }
    if (!principal) {
      await auditDeny();
      unauthorized(res, 403);
      throw new SilentAuthReject();
    }
    // `authAlias` is the credential record's alias — the audit service
    // rejects reference keys matching /(credential|password|secret|token)/i
    // (audit/sensitive-reference), so the key itself must stay neutral.
    await auditAuth(principal, 'succeeded', { authAlias: principal.tokenRef.alias ?? principal.tokenRef.key });
    return principal.actor;
  });
}

/** auth 分支已写响应时短路 handler 的内部信号（不外泄、不落日志）。 */
class SilentAuthReject extends Error {
  constructor() { super('knowledge/mcp: auth rejected (response already sent)'); }
}

/**
 * 共享会话路由（两种模式同构，鉴权函数不同）：stateful transports、会话数上限、
 * per-session 请求串行（OCR-proven form 原样搬迁）。
 */
function mountSessions(
  ctx: Context,
  knowledge: Context['workdshKnowledge'],
  authenticate: (req: IncomingMessage, res: ServerResponse) => Promise<ActorContext>,
): void {
  interface SessionEntry {
    transport: StreamableHTTPServerTransport;
    holder: { current?: ActorContext };
    /** Serializes POST/DELETE handling; tool handlers read `holder` at call time. */
    queue: Promise<void>;
  }
  const sessions = new Map<string, SessionEntry>();
  // Transports allocated but not yet registered under a session id. Counted
  // together with `sessions` at admission so concurrent initializes (whose
  // session id is only assigned inside `handleRequest`) cannot all pass the
  // cap check before any of them commits — the check must be synchronous.
  const pending = new Set<SessionEntry>();

  // A transport that never completed `initialize` carries no session id, so no
  // later request can reach it and it never fires `onclose` on its own:
  // malformed first requests (400/406/415/405, a bare GET, or a DELETE without
  // a session header) return before `onsessioninitialized` runs. Without this
  // reap the `pending` admission slot leaks, and after MCP_MAX_SESSIONS such
  // requests every legitimate client gets 503. A transport that did initialize
  // has a session id and is left untouched.
  const reapIfUninitialized = async (session: SessionEntry): Promise<void> => {
    if (session.transport.sessionId !== undefined) return;
    pending.delete(session);
    await session.transport.close();
  };

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.register({
      kind: 'exact',
      path: '/knowledge/mcp',
      handler: async (req, res) => {
        // 1) Bearer authentication precedes any MCP dispatch — no fallback,
        //    not even for loopback requests. An auth reject that already wrote
        //    its response rethrows as SilentAuthReject; the webServer seam
        //    must not turn it into a 500, so swallow it here.
        let authenticated: ActorContext;
        try {
          authenticated = await authenticate(req, res);
        } catch (error) {
          if (error instanceof SilentAuthReject) return;
          throw error;
        }

        // 2) Session-routed MCP handling (stateful transports, OCR-proven form).
        const sessionId = req.headers['mcp-session-id'];
        let entry = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
        if (typeof sessionId === 'string' && !entry) {
          // Unknown session id: answer 404 without allocating a transport.
          return sendJson(res, 404, { code: 'KB_SESSION_NOT_FOUND' });
        }
        let allocated: SessionEntry | undefined;
        if (!entry) {
          // Bounded resource: every live session holds a transport plus a
          // fully registered McpServer, so the total is capped per endpoint.
          // `pending` counts transports that are allocated but whose session id
          // is only assigned inside `handleRequest`, so the admission check is
          // synchronous and concurrent initializes cannot each pass it.
          if (sessions.size + pending.size >= MCP_MAX_SESSIONS) {
            return sendJson(res, 503, { code: 'KB_SESSION_LIMIT' });
          }
          const holder: { current?: ActorContext } = { current: authenticated };
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id) => {
              sessions.set(id, created);
              pending.delete(created);
            },
          });
          transport.onclose = () => {
            if (transport.sessionId) sessions.delete(transport.sessionId);
            pending.delete(created);
          };
          const created: SessionEntry = { transport, holder, queue: Promise.resolve() };
          pending.add(created);
          try {
            await buildMcpServer(knowledge, holder).connect(transport);
          } catch (error) {
            pending.delete(created);
            throw error;
          }
          entry = created;
          allocated = created;
        }
        // 3) Tool execution reads `holder.current` at call time, so POST/DELETE
        // handling is serialized per session — a concurrent request can never
        // swap the actor mid-execution. GET (the SSE stream) executes no tools
        // and bypasses the queue: a long-lived stream must not block the
        // session, and it never writes `holder`.
        if (req.method === 'GET') {
          try {
            await entry.transport.handleRequest(req, res);
          } finally {
            if (allocated) await reapIfUninitialized(allocated);
          }
          return;
        }
        const session = entry;
        const run = session.queue.then(() => {
          session.holder.current = authenticated;
          return session.transport.handleRequest(req, res);
        });
        session.queue = run.then(() => undefined, () => undefined);
        try {
          await run;
        } finally {
          if (allocated) await reapIfUninitialized(allocated);
        }
      },
    });
    return () => {
      disposeRoute();
      for (const entry of sessions.values()) void entry.transport.close();
      sessions.clear();
      pending.clear();
    };
  }, 'workdshKnowledgeMcp.endpoint');
}

