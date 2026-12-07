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
 * `bases.create`/`bases.update` (v11) carry the optional base description next
 * to the title; both front the same `KnowledgeService` methods the model tools
 * use, and a rename keeps the mapped library folder in sync server-side.
 *
 * Disposal is owned by `ctx.effect(...)`: unloading the scope removes the
 * route and the namespace goes dark (404) with it.
 */
import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import type { Context } from '@deepseek-ai/cordis';
import {
  AuthorizationDeclinedError,
  type AuthorizationNotice,
  type AuthorizationOutcome,
} from '@deepseek-ai/dsh-authorization';
import { credentialKey, credentialRef, type CredentialKey } from '@deepseek-ai/dsh-credentials';
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import type { AccessAction, ActorContext } from 'workdsh-contracts';
import type { IngestRule, IngestRuleInput, KbChunkConfig, KbChunkStrategy, KbIngestStatus, KbMetadata, KnowledgeBase } from 'workdsh-contracts/knowledge';
import { KbError, KB_UPLOAD_READ_CEILING, KNOWLEDGE_RESOURCE_DOMAIN } from '../domain/values.js';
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

/**
 * 真实可调用的对外端点：从该 HTTP 请求自身推导。
 *
 * 桌面壳经 IPC 桥接页面请求时，request.url 与 Host 头都是桥接虚构的 `dsh.internal`
 * （用户 2026-11-18 看到 `http://dsh.internal/knowledge/mcp`，该地址不可路由；外部
 * MCP 客户端实际调用的是回环上的 web server，端口可为 OS 分配）。推导优先级：
 * 1. 反向代理透传头 `X-Forwarded-Proto` + `Host`（团队版 nginx 场景，行为不变）；
 * 2. 直连请求的 `Host` 头；单人版下 Host 为回环地址（如 127.0.0.1:<port>）时
 *    主机部分替换为本机内网 IPv4（`lanAddress`），端口保留；
 * 3. Host 是 `dsh.internal` 时，从官方 `webServer.port` 拼地址，主机部分取本机
 *    内网 IPv4（`lanAddress`，无则回 127.0.0.1；`webServer` 用 `reflect.get`
 *    可选读取，缺席则退回请求自身 origin）。
 */
/**
 * 本机内网 IPv4（2026-11-18 用户定案：单人版端点面向内网调用）。取第一个非回环
 * IPv4，跳过链路本地 169.254.*（只有链路本地时退而取之），无网卡回退 undefined
 * （调用方回 127.0.0.1）。注意：端点显示内网 IP 不代表可调通——还需 web server
 * 绑定 `0.0.0.0`（官方 Config.host 默认 `127.0.0.1`，绑定全部接口是组合层的
 * 刻意选择）。
 */
function lanAddress(): string | undefined {
  let linkLocal: string | undefined;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      if (!net.address.startsWith('169.254.')) return net.address;
      linkLocal ??= net.address;
    }
  }
  return linkLocal;
}

/** Host 头是否为回环地址（localhost / 127.* / [::1]）。 */
function isLoopbackHost(host: string): boolean {
  const bare = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0] ?? '';
  return bare === 'localhost' || bare === '::1' || /^127\./.test(bare);
}

/** Host 头中的端口后缀（`:19387`），无端口返回空串。 */
function hostPortSuffix(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end >= 0 ? host.slice(end + 1) : '';
  }
  return host.includes(':') ? host.slice(host.indexOf(':')) : '';
}

function mcpEndpointFrom(ctx: Context, request: Request): string {
  try {
    const forwardedProto = request.headers.get('x-forwarded-proto');
    const host = request.headers.get('host');
    if (forwardedProto && host) return `${forwardedProto}://${host}/knowledge/mcp`;
    if (host && host.split(':')[0] !== 'dsh.internal') {
      // 单人版：面板经 HTTP 直访时 Host 为回环地址（如 127.0.0.1:<port>），
      // 主机部分替换为本机内网 IPv4、端口保留（2026-11-18 用户定案）；团队版
      // Host 为真实域名/非回环地址，不受影响。
      if (singleUserMode(ctx) && isLoopbackHost(host)) {
        const lan = lanAddress();
        if (lan) return `http://${lan}${hostPortSuffix(host)}/knowledge/mcp`;
      }
      return `http://${host}/knowledge/mcp`;
    }
    const webServer = ctx.reflect.get('webServer', false) as Partial<{ readonly port: number }> | undefined;
    if (typeof webServer?.port === 'number' && webServer.port > 0) {
      // 主机部分取内网 IPv4（2026-11-18 用户定案：面向内网调用）；内网可达还需
      // web server 绑定 0.0.0.0，绑定仅回环时端点只在本机可调。
      return `http://${lanAddress() ?? '127.0.0.1'}:${webServer.port}/knowledge/mcp`;
    }
    return `${new URL(request.url).origin}/knowledge/mcp`;
  } catch { return '/knowledge/mcp'; }
}

/**
 * ADR-0039 账号级 MCP 令牌：与 OCR 插件复述同一字面契约（`identity-service/ocr-mcp`，
 * ADR-0034 时代确立、key 语法不变）。本插件只*驱动*身份提供方注册的签发 flow，从不
 * 读写该凭据记录本身，因此不依赖任何身份提供方运行时包。
 */
const MCP_TOKEN_KEY: CredentialKey = credentialKey('identity-service', 'ocr-mcp');

/**
 * 单人版判定（2026-11-18 用户定案）：治理栈缺席（single-user mode）→ 对外 MCP
 * 免令牌，令牌管理端点报告「无需令牌」而不是报「提供方不支持」。
 */
function singleUserMode(ctx: Context): boolean {
  return (ctx.workdshKnowledge as KnowledgeManager).governance.mode === 'single-user';
}

/**
 * `mcp.token.status`：当前账号令牌的非秘密状态（哈希前缀指纹 + 创建时间 +
 * 是否可再复制）。提供方缺少能力（如未装 ADR-0039 提供方）时回结构化
 * `applicable:false`，绝不静默伪装成「没有令牌」。
 */
type McpTokenStatus =
  | { readonly applicable: false; readonly endpoint: string; readonly diagnostic: string; readonly mode?: 'single-user' }
  | { readonly applicable: true; readonly endpoint: string; readonly token?: { readonly fingerprint: string; readonly createdAt: string; readonly copyable: boolean } };

async function mcpTokenStatus(ctx: Context, current: ActorContext, request: Request): Promise<McpTokenStatus> {
  const endpoint = mcpEndpointFrom(ctx, request);
  if (singleUserMode(ctx)) {
    return { applicable: false, endpoint, mode: 'single-user', diagnostic: '单人版（本地模式）无需令牌：MCP 端点仅监听本机回环，可直接调用，无需 Bearer 鉴权。' };
  }
  // `reflect.get` 而非 `ctx.workdshIdentity`：本作用域只声明了 connection/
  // workdshKnowledge/credentials，Cordis 仅解析已声明服务，直接读属性会恒为
  // undefined（表现为“提供方不支持”，见 2026-11-18 线上报障）。
  const identity = ctx.reflect.get('workdshIdentity', false) as Partial<{
    mcpTokenStatus(actor: ActorContext): Promise<{ fingerprint: string; createdAt: string; copyable: boolean } | undefined>;
  }> | undefined;
  if (typeof identity?.mcpTokenStatus !== 'function') {
    return { applicable: false, endpoint, diagnostic: '当前身份提供方未提供账号级 MCP 令牌能力（需 ADR-0039 提供方）。' };
  }
  const token = await identity.mcpTokenStatus(current);
  return token === undefined ? { applicable: true, endpoint } : { applicable: true, endpoint, token };
}

/**
 * `mcp.token.reveal`：再次取回**本人**令牌明文（设置页「复制令牌」）。明文只在
 * 这一次响应里出现——不落盘、不进日志、不进审计；只能解自己的密文条目。解不开
 * （缺宿主密钥或旧条目无密文）回 `token: undefined`，页面提示重新生成。
 */
async function mcpTokenReveal(ctx: Context, current: ActorContext, request: Request): Promise<{ endpoint: string; token?: string }> {
  const endpoint = mcpEndpointFrom(ctx, request);
  if (singleUserMode(ctx)) return { endpoint };
  const identity = ctx.reflect.get('workdshIdentity', false) as Partial<{
    mcpTokenReveal(actor: ActorContext): Promise<string | undefined>;
  }> | undefined;
  if (typeof identity?.mcpTokenReveal !== 'function') return { endpoint };
  const token = await identity.mcpTokenReveal(current);
  return token === undefined ? { endpoint } : { endpoint, token };
}

/**
 * `mcp.token.revoke`：立即删除**本人**条目（他人令牌不受影响）。与 status 同因用
 * `reflect.get`；提供方缺能力时回结构化失败，不静默当作已吊销。
 */
async function mcpTokenRevoke(ctx: Context, current: ActorContext, request: Request): Promise<{ endpoint: string; revoked: boolean }> {
  const endpoint = mcpEndpointFrom(ctx, request);
  if (singleUserMode(ctx)) throw new McpTokenIssueError('单人版（本地模式）无需令牌，也无需吊销。');
  const identity = ctx.reflect.get('workdshIdentity', false) as Partial<{
    mcpTokenRevoke(actor: ActorContext): Promise<boolean>;
  }> | undefined;
  if (typeof identity?.mcpTokenRevoke !== 'function') {
    throw new McpTokenIssueError('当前身份提供方不支持吊销账号级 MCP 令牌（需 ADR-0039 提供方）。');
  }
  return { endpoint, revoked: await identity.mcpTokenRevoke(current) };
}

/** 与 OCR 设置页同款失败映射：authorization 错误码 → 稳定 KB_MCP_TOKEN_FAILED 消息。 */
const TOKEN_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  CANCELLED: '令牌生成已取消。',
  ALREADY_IN_FLIGHT: '已有一次令牌生成正在进行，请稍后再试。',
};

class McpTokenIssueError extends KbError {
  constructor(message: string) {
    super('KB_MCP_TOKEN_FAILED', message);
    this.name = 'McpTokenIssueError';
  }
}

/**
 * `mcp.token.rotate`（ADR-0039 签发 = 轮换本人条目）：`ctx.authorization.begin()` 是
 * 运行身份提供方 flow 的唯一公开通道；明文只存在于 flow 的一次性通知里，本调用把它
 * 原样回给页面一次——不落盘、不进日志、不进审计。其他账号的令牌条目不受影响。
 *
 * `authorization` 用 `ctx.reflect.get(name, false)` 可选读取，**不写进 remote 作用域
 * 的 inject**：inject 是硬依赖，身份提供方未装配该服务时整条管理路由会起不来
 * （2026-11-18 实测 6 个用例在 bootRemote 失败）。仅靠属性读又恒为 undefined
 * （同轮线上「令牌生成失败」），故两处都必须按可选服务处理。
 */
async function mcpTokenRotate(ctx: Context, request: Request): Promise<{ token: string; endpoint: string }> {
  if (singleUserMode(ctx)) {
    throw new McpTokenIssueError('单人版（本地模式）无需生成令牌：MCP 端点免鉴权可直接调用。');
  }
  let notice: AuthorizationNotice | undefined;
  let outcome: AuthorizationOutcome;
  const authorization = ctx.reflect.get('authorization', false) as Partial<{
    begin(options: {
      key: CredentialKey;
      interaction: { notify(payload: AuthorizationNotice): void; prompt(): Promise<never> };
      signal?: AbortSignal;
    }): Promise<AuthorizationOutcome>;
  }> | undefined;
  if (typeof authorization?.begin !== 'function') {
    throw new McpTokenIssueError('宿主的授权服务不可用，无法生成令牌。');
  }
  try {
    outcome = await authorization.begin({
      key: MCP_TOKEN_KEY,
      interaction: {
        notify: payload => { notice = payload; },
        prompt: () => Promise.reject(new AuthorizationDeclinedError('页面生成令牌不接受追问。')),
      },
      signal: request.signal,
    });
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    const key = typeof code === 'string' ? code : '';
    throw new McpTokenIssueError(TOKEN_FAILURE_MESSAGES[key] ?? '令牌生成失败，请查看宿主日志。');
  }
  if (outcome.status !== 'authorized') {
    throw new McpTokenIssueError(TOKEN_FAILURE_MESSAGES.CANCELLED as string);
  }
  // The flow's contract is "plaintext appears in the notice"; recover it from
  // the last non-empty line so a future punctuation change in the lead-in
  // sentence cannot silently truncate the token.
  const token = (notice?.message ?? '').split('\n').map(line => line.trim()).filter(Boolean).pop() ?? '';
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    throw new McpTokenIssueError('令牌生成未返回可用的明文，请重试。');
  }
  return { token, endpoint: mcpEndpointFrom(ctx, request) };
}

/** Management namespace; must stay paired with `src/client/management.ts` (tests assert this). */
export const knowledgeManagementPath = '/api/workdsh-knowledge';
/** Endpoints the page calls; `createKnowledgeClient` is the pairing counterpart. */
export const KB_REMOTE_ENDPOINTS = [
  'bases.list',
  'bases.create',
  'bases.update',
  'bases.archive',
  'bases.restore',
  'documents.list',
  'document.status',
  'documents.preview',
  'documents.attach',
  'documents.upload',
  'documents.remove',
  'library.nodes',
  'rule.get',
  'rule.update',
  'search',
  'ask',
  'sessions.list',
  'selection.get',
  'selection.set',
  'credential.describe',
  'credential.set',
  'credential.unset',
  'settings.probe',
  'grants.list',
  'grants.put',
  'grants.revoke',
  // 治理栈可选化 → ADR-0039 账号级 MCP 令牌：状态/轮换/复制全模式可用（能力探测）。
  // 2026-11-18 修订：记录内另存 AES-GCM 密文，签发后可随时「复制令牌」；吊销后失效。
  'mcp.token.status',
  'mcp.token.rotate',
  'mcp.token.reveal',
  'mcp.token.revoke',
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
const invalidRequest = (): Response => Response.json(fail('kb/invalid-request', '知识库请求无效。'), { status: 400 });
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const KB_DOCUMENT_STATUSES: readonly string[] = ['pending', 'parsing', 'indexing', 'ready', 'failed'];
const KB_CHUNK_STRATEGIES: readonly string[] = ['recursive', 'auto', 'heading', 'heuristic'];
/** The grant checkbox surface (IA-09): the contract's full `AccessAction` set. */
const GRANT_ACTIONS: readonly AccessAction[] = ['read', 'edit', 'manage'];
const isNonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
/** A grant subject is a principal id: printable and bounded (the service re-validates). */
const isPrincipalId = (value: unknown): value is string =>
  isNonEmpty(value) && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value);

/**
 * Structural detection of the contract-error shapes thrown by the official
 * access/identity services (`GovernanceContractError` / `AccountIdentityError`
 * carry a stable `code`). The Host side must not runtime-import the private
 * contracts package (ADR-0019), so the code prefix is the seam: these refusals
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

/** The grant-administration slice of a base the panel renders. */
const baseView = (base: KnowledgeBase) => ({
  id: base.id,
  title: base.title,
  scope: base.owner.scope === 'organization' ? 'organization' as const : 'personal' as const,
  ownerPrincipalId: base.owner.ownerPrincipalId,
  organizationId: base.owner.organizationId,
});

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
        // 页面「设置」（v11）：改名称/描述，与模型工具同一个 `updateBase`；改名时服务端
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
        // 恢复归档（v9 补）：归档是 metadata-only，恢复只把 status 改回 active，
        // 不重建 library 文件夹、不重跑入库；服务端幂等。
        if (endpoint === 'bases.restore' && isNonEmpty(payload.kb_id)) {
          return Response.json(ok(await kb.restoreBase(current, payload.kb_id, request.signal)));
        }
        // 彻底删除（2026-11-09 用户指令）：库 + 全部文档 + 资料库对应目录与文档。
        // 危险操作；客户端有二次确认弹框，服务端按 manage 权限检查。
        if (endpoint === 'bases.purge' && isNonEmpty(payload.kb_id)) {
          await kb.purgeBase(current, payload.kb_id, request.signal);
          return Response.json(ok({ ok: true }));
        }
        if (endpoint === 'documents.list' && isNonEmpty(payload.kb_id)) {
          let filter: { status?: KbIngestStatus } | undefined;
          if (payload.status !== undefined) {
            if (typeof payload.status !== 'string' || !KB_DOCUMENT_STATUSES.includes(payload.status)) return invalidRequest();
            filter = { status: payload.status as KbIngestStatus };
          }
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
          // 元数据过滤（2026-11-11）：前端/Agent 可附 `metadata` 键值过滤，全键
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
        // 会话勾选（v9）：composer 勾选的知识库随 Harness 会话持久化；读取时服务端
        // 按库当前标题/状态解析，归档或失效的库自动从结果中剔除。
        if (endpoint === 'selection.get' && isNonEmpty(payload.session_id)) {
          return Response.json(ok(await kb.taskSelection(current, payload.session_id, request.signal)));
        }
        if (endpoint === 'selection.set' && isNonEmpty(payload.session_id) && Array.isArray(payload.kb_ids)) {
          const kbIds = payload.kb_ids.filter(isNonEmpty);
          if (kbIds.length !== payload.kb_ids.length) return invalidRequest();
          return Response.json(ok(await kb.setTaskSelection(current, payload.session_id, kbIds, request.signal)));
        }
        // 默认问答库（M2 优化二）：按主体持久化的一组库。新建对话时由客户端自动带入，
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
        // 下载原件（M2 优化一/三）：返回 canonical base64 + 文件名 + 媒体类型，页面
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
        // 页面直传（v8 补）：面板选择本地文件，浏览器读为 canonical base64，这里解码成
        // 字节后走 `upload` 的 bytes 模式——library.importAsset 落资产与登记入库是同一条
        // 管线，本端点不发明第二套入库语义。幂等 operationId 由服务端生成（每次点击一次
        // 独立上传）；base64 非法或超大在解码/物化前拒绝为 400。
        if (endpoint === 'documents.upload' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.name) && typeof payload.base64 === 'string') {
          if (payload.name.length > ATTACH_NAME_MAX || payload.base64.length > UPLOAD_BASE64_MAX) return invalidRequest();
          const bytes = decodeBase64(payload.base64);
          if (bytes === undefined) return invalidRequest();
          // 必填元数据（2026-11-11 补）：页面直传也要提供 metadataRequired 的键值，
          // 否则启用必填元数据的库每笔 UI 上传都被 KB_METADATA_MISSING 拒收。
          let metadata: KbMetadata | undefined;
          if (payload.metadata !== undefined && typeof payload.metadata === 'object' && payload.metadata !== null) {
            for (const [key, value] of Object.entries(payload.metadata as Record<string, unknown>)) {
              if (!isNonEmpty(key) || typeof value !== 'string') return invalidRequest();
              metadata = { ...metadata, [key]: value };
            }
          }
          if (payload.relative_path !== undefined && !isNonEmpty(payload.relative_path)) return invalidRequest();
          return Response.json(ok(await kb.upload(current, payload.kb_id, {
            name: payload.name,
            bytes,
            operationId: `kb-ui-${randomUUID()}`,
            ...(metadata === undefined ? {} : { metadata }),
            ...(typeof payload.relative_path === 'string' ? { relativePath: payload.relative_path } : {}),
          }, request.signal)));
        }
        // 文档删除（v8 补）：仅终态文档可删（非终态 → KB_INGEST_ACTIVE）；library 源资产
        // 一律保留（登记式/上传式的正文真源都在 library）。
        if (endpoint === 'documents.remove' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.document_id)) {
          await kb.removeDocument(current, payload.kb_id, payload.document_id, request.signal);
          return Response.json(ok({ removed: true }));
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
        // ── ADR-0039 账号级对外 MCP 令牌 ──────────────────────────────────────
        // 状态查询回哈希指纹、创建时间、是否可复制与真实端点；轮换经官方
        // authorization flow 一次性回传明文（2026-11-18 修订后记录另存密文，
        // reveal 可再取，revoke 即时删除本人条目）。actor 用页面当前登录人：
        // 令牌条目按账号归属。
        if (endpoint === 'mcp.token.status') {
          return Response.json(ok(await mcpTokenStatus(ctx, current, request)));
        }
        if (endpoint === 'mcp.token.rotate') {
          return Response.json(ok(await mcpTokenRotate(ctx, request)));
        }
        if (endpoint === 'mcp.token.reveal') {
          return Response.json(ok(await mcpTokenReveal(ctx, current, request)));
        }
        if (endpoint === 'mcp.token.revoke') {
          return Response.json(ok(await mcpTokenRevoke(ctx, current, request)));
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
        // ── 成员授权面板（IA-09）───────────────────────────────────────────────
        // 页面不是授权边界：三个端点全部前置 `getBase`（read 授权 + 服务端 owner），
        // 随后每一笔读写都落在官方 `workdshAccess` 的 grant 契约方法上，本文件不复制
        // 任何判定逻辑，也不直连 access/knowledge 的 domain。治理栈可选化：能力经
        // manager 的 governance adapter——single-user 模式返回结构化诊断（面板隐藏，
        // 单人模式徽标），绝不静默降级。
        if (endpoint === 'grants.list' && isNonEmpty(payload.kb_id)) {
          const base = await kb.getBase(current, payload.kb_id, request.signal);
          const capabilities = manager.governance.grants();
          if (capabilities === undefined) {
            return Response.json(ok({ base: baseView(base), manageable: false, mode: manager.mode, diagnostic: '单人模式：知识库归属当前唯一主体，无需授权管理。', grants: [] }));
          }
          const listGrants = capabilities.access.listGrants;
          // 能力探测（契约要求）：缺失时返回结构化诊断，面板呈现原因，绝不静默降级。
          if (typeof listGrants !== 'function') {
            return Response.json(ok({ base: baseView(base), manageable: false, diagnostic: 'AccessService 未提供 listGrants 能力，无法管理授权。', grants: [] }));
          }
          // resource 入参（contracts 0.1.0-alpha.15）：持单资源 manage 的成员经
          // authorize 放行，且服务端只返回该资源的 grant；owner/admin 仍获全组织
          // 列表，再由下方 KB 过滤收敛到本库。
          const grants = (await listGrants.call(capabilities.access, current, base.owner, {
            resource: { domain: KNOWLEDGE_RESOURCE_DOMAIN, id: payload.kb_id },
            signal: request.signal,
          }))
            .filter((grant) => grant.resource.domain === KNOWLEDGE_RESOURCE_DOMAIN && grant.resource.id === payload.kb_id)
            .map((grant) => ({ id: grant.id, subjectPrincipalId: grant.subjectPrincipalId, actions: [...grant.actions], revision: grant.revision }));
          // 成员目录（AccountDirectory）同为可选能力：identity-local 单人模式没有它；
          // 2026-10-24 起 listMembers 放宽为本组织 active 成员可读（授权面板选人），
          // 跨组织/非 active 仍被拒绝。两种失败都作为结构化诊断返回，面板呈现。
          // 单次断言收敛为局部变量，避免可选探测与调用各写一遍交叉类型。
          const listMembers = capabilities.directory?.listMembers;
          if (typeof listMembers !== 'function') {
            return Response.json(ok({ base: baseView(base), manageable: true, grants, membersError: '身份服务未提供成员目录能力，无法列出可授权成员。' }));
          }
          try {
            const directory = await listMembers.call(capabilities.directory!, current);
            const members = directory.filter((member) => member.state === 'active')
              .map((member) => ({ principalId: member.principalId, role: member.role }));
            return Response.json(ok({ base: baseView(base), manageable: true, grants, members }));
          } catch (cause) {
            return Response.json(ok({
              base: baseView(base),
              manageable: true,
              grants,
              membersError: cause instanceof Error ? cause.message : String(cause),
            }));
          }
        }
        // 授权：确定性 grant id（每资源每主体一条记录，更新即同 id 换 revision），
        // `expected_revision` 透传给官方 putGrant 的冲突检测。
        if (endpoint === 'grants.put' && isNonEmpty(payload.kb_id) && isPrincipalId(payload.subject_principal_id)) {
          if (!Array.isArray(payload.actions) || payload.actions.length === 0 || payload.actions.length > GRANT_ACTIONS.length
            || !payload.actions.every((action) => typeof action === 'string' && (GRANT_ACTIONS as readonly string[]).includes(action))
            || new Set(payload.actions).size !== payload.actions.length) return invalidRequest();
          if (payload.expected_revision !== undefined && !isNonEmpty(payload.expected_revision)) return invalidRequest();
          const base = await kb.getBase(current, payload.kb_id, request.signal);
          // 归档库只读：授权变更与库内 7 处 archived 守卫同口径，直接拒绝。
          if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能变更授权。');
          const capabilities = manager.governance.grants();
          const putGrant = capabilities?.access.putGrant;
          if (typeof putGrant !== 'function') {
            return Response.json(fail(capabilities === undefined ? 'kb/grants-single-user' : 'kb/grants-unavailable',
              capabilities === undefined ? '单人模式：知识库归属当前唯一主体，无需授权管理。' : 'AccessService 未提供授权管理能力。'), { status: 400 });
          }
          // dsh-storage-json per-record key 必须匹配 /^[a-zA-Z0-9_-]+$/：kbId 是
          // UUID 天然安全；主体段 base64url 编码（输出恰为 path-safe 字符集），
          // 记录本身携带 subjectPrincipalId 字段，id 不承担解析职责。
          const grantId = `kb-grant-${payload.kb_id}-${Buffer.from(payload.subject_principal_id, 'utf8').toString('base64url')}`;
          if (grantId.length > 256) return invalidRequest();
          const stored = await putGrant.call(manager.governance.grants()!.access, current, base.owner, {
            id: grantId,
            organizationId: base.owner.organizationId,
            subjectPrincipalId: payload.subject_principal_id,
            resource: { domain: KNOWLEDGE_RESOURCE_DOMAIN, id: payload.kb_id },
            actions: [...payload.actions] as AccessAction[],
            revision: `grant-${randomUUID()}`,
          }, {
            ...(payload.expected_revision === undefined ? {} : { expectedRevision: payload.expected_revision }),
            signal: request.signal,
          });
          return Response.json(ok({ id: stored.id, subjectPrincipalId: stored.subjectPrincipalId, actions: [...stored.actions], revision: stored.revision }));
        }
        // 撤权：未命中 grant 幂等返回；`expected_revision` 透传冲突检测。
        if (endpoint === 'grants.revoke' && isNonEmpty(payload.kb_id) && isNonEmpty(payload.grant_id)) {
          if (payload.expected_revision !== undefined && !isNonEmpty(payload.expected_revision)) return invalidRequest();
          const base = await kb.getBase(current, payload.kb_id, request.signal);
          if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能变更授权。');
          const capabilities = manager.governance.grants();
          const revokeGrant = capabilities?.access.revokeGrant;
          if (typeof revokeGrant !== 'function') {
            return Response.json(fail(capabilities === undefined ? 'kb/grants-single-user' : 'kb/grants-unavailable',
              capabilities === undefined ? '单人模式：知识库归属当前唯一主体，无需授权管理。' : 'AccessService 未提供授权管理能力。'), { status: 400 });
          }
          await revokeGrant.call(capabilities!.access, current, base.owner, payload.grant_id, {
            ...(payload.expected_revision === undefined ? {} : { expectedRevision: payload.expected_revision }),
            signal: request.signal,
          });
          return Response.json(ok({ revoked: true }));
        }
        return invalidRequest();
      } catch (cause) {
        if (cause instanceof KbError) {
          return Response.json(fail(cause.code, cause.message), { status: 400 });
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
