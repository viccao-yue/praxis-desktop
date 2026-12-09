/**
 * Knowledge domain runtime values, owned locally by the knowledge plugin
 *.
 *
 * ADR-0019 (installable Host self-containment): an installed Host `dist/*.js`
 * may only import official `@deepseek-ai/*` packages, declared npm
 * dependencies, Node builtins and its own workspace source — never the private
 * `workdsh-contracts` package, which is not packed or installed. The pure
 * domain values therefore live here, while `workdsh-contracts/knowledge` stays
 * the single source of the shared TYPES, imported `type`-only below and erased
 * from the emitted JavaScript.
 *
 * `assertActorContext` is a minimal structural guard replicated from the
 * governance contract so the Host can validate a Host-resolved actor without a
 * runtime dependency on `workdsh-contracts/governance`. It deliberately keeps
 * the `governance/invalid-context` code and is NOT a `KbError`, so the
 * transport maps it exactly as before. The trusted actor is still established
 * by the injected IdentityService at the transport boundary; this guard is
 * defence in depth, not the authority.
 */
import type { AccessAction, ActorContext, ResourceOwner } from 'workdsh-contracts';
import type { KbErrorCode, KbIngestStatus } from 'workdsh-contracts/knowledge';

/** Access-resource domain id checked through `ctx.workdshAccess`. */
export const KNOWLEDGE_RESOURCE_DOMAIN = 'workdsh-knowledge';

/**
 * Ownership scope a caller may REQUEST at creation. `personal` is the
 * default and keeps the pre-0.2 self-scope semantics; `organization` makes the
 * base a shared object whose visibility is decided per principal by
 * `ctx.workdshAccess` (ADR-0035 §5: owner/admin pass by role, members need an
 * explicit grant). The scope is fixed at creation and never rewritten.
 */
export type KbBaseScope = 'personal' | 'organization';

/**
 * Tool-level hostPath read ceiling — above the default rule maxBytes (50 MiB)
 * with headroom. Bounds the model-tool byte read (`kb_upload` hostPath branch,
 * client-safe: this module is isomorphic). The former page preview base64 cap
 * was removed with the v8 preview semantics (previews address ingested
 * documents and never carry bytes).
 */
export const KB_UPLOAD_READ_CEILING = 64 * 1024 * 1024;

/**
 * Business actions audited on the knowledge surface — one per
 * `KnowledgeService` method, so every page / tool path that reaches the
 * service produces the same audit action regardless of the transport.
 */
export type KbAction =
  | 'knowledge.createBase'
  | 'knowledge.updateBase'
  | 'knowledge.updateRule'
  | 'knowledge.listBases'
  | 'knowledge.summarizeBases'
  | 'knowledge.getBase'
  | 'knowledge.getRule'
  | 'knowledge.archiveBase'
  | 'knowledge.restoreBase'
  | 'knowledge.purgeBase'
  | 'knowledge.listDocuments'
  | 'knowledge.listFolders'
  | 'knowledge.createFolder'
  | 'knowledge.renameFolder'
  | 'knowledge.moveFolder'
  | 'knowledge.moveEntries'
  | 'knowledge.deleteFolder'
  | 'knowledge.archiveDocuments'
  | 'knowledge.restoreDocuments'
  | 'knowledge.upload'
  | 'knowledge.documentStatus'
  | 'knowledge.retry'
  | 'knowledge.removeDocument'
  | 'knowledge.downloadOriginal'
  | 'knowledge.previewDocument'
  | 'knowledge.listLibraryNodes'
  | 'knowledge.search'
  | 'knowledge.createSession'
  | 'knowledge.listSessions'
  | 'knowledge.ask'
  | 'knowledge.setTaskSelection'
  | 'knowledge.taskSelection'
  | 'knowledge.defaultSelection'
  | 'knowledge.setDefaultSelection';

/**
 * Map a knowledge action to the access action checked against the resource
 * owner. 三级权限模型：查看（read）⊂ 编辑/入库（edit）⊂ 管理授权
 * （manage）；检索/问答是「查看」知识库内容的方式，归入 read。
 */
export function actionAccess(action: KbAction): AccessAction {
  switch (action) {
    case 'knowledge.updateBase':
    case 'knowledge.updateRule':
    case 'knowledge.archiveBase':
    case 'knowledge.restoreBase':
    case 'knowledge.purgeBase':
    case 'knowledge.removeDocument':
      return 'manage';
    case 'knowledge.createBase':
    case 'knowledge.upload':
    case 'knowledge.retry':
      return 'edit';
    // M2ex 结构操作：整理目录与归档文档同属「编辑/入库」档，不是 manage。
    case 'knowledge.createFolder':
    case 'knowledge.renameFolder':
    case 'knowledge.moveFolder':
    case 'knowledge.moveEntries':
    case 'knowledge.deleteFolder':
    case 'knowledge.archiveDocuments':
    case 'knowledge.restoreDocuments':
      return 'edit';
    default:
      return 'read';
  }
}

/**
 * Every code of the shared `KbErrorCode` union, mirrored locally so the Host
 * can validate a stored code at runtime — ADR-0019 forbids importing the union
 * as a value. Keep in sync with `workdsh-contracts/knowledge`.
 */
export const KB_ERROR_CODES = Object.freeze([
  'KB_NOT_FOUND',
  'KB_FORMAT_REJECTED',
  'KB_TOO_LARGE',
  'KB_NAME_INVALID',
  'KB_DUPLICATE',
  'KB_METADATA_MISSING',
  'KB_CHUNK_LIMIT',
  'KB_PARSE_FAILED',
  'KB_INDEX_FAILED',
  'KB_RETRIEVAL_UNAVAILABLE',
  'KB_RETRIEVAL_FAILED',
  'KB_SESSION_NOT_FOUND',
  'KB_INGEST_ACTIVE',
  'KB_LIBRARY_REQUIRED',
  'KB_UNAUTHORIZED',
  'KB_ORIGINAL_MISSING',
  // M2ex：同级重名与文件夹成环。持久化的 `failure.code` 走同一张表校验，
  // 因此这两个码必须出现在这里，否则写回的记录会在读取时被判为坏记录。
  'KB_NAME_CONFLICT',
  'KB_FOLDER_CYCLE',
] as const);

/** Validate a persisted/stored code back into the typed union. */
export function isKbErrorCode(value: unknown): value is KbErrorCode {
  return typeof value === 'string' && (KB_ERROR_CODES as readonly string[]).includes(value);
}

/** Domain error carrying a stable code and optional public details. Never leaks other owners' paths/content. */
export class KbError extends Error {
  constructor(
    readonly code: KbErrorCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'KbError';
  }
}

/**
 * Admission rejections are CONFIGURATION problems detected at the `parsing`
 * entry (format / size / naming / metadata / dedup). They fail the document
 * WITHOUT consuming an attempt — retrying cannot fix a config mismatch
 *. Transient faults (parse/index/retrieval) consume
 * attempts.
 */
export const ADMISSION_REJECTION_CODES = Object.freeze([
  'KB_FORMAT_REJECTED',
  'KB_TOO_LARGE',
  'KB_NAME_INVALID',
  'KB_METADATA_MISSING',
  'KB_DUPLICATE',
] as const);

export function isAdmissionRejection(code: KbErrorCode): boolean {
  return (ADMISSION_REJECTION_CODES as readonly string[]).includes(code);
}

/** Terminal ingest statuses never transition again. */
export const TERMINAL_INGEST_STATUSES = Object.freeze(['ready', 'failed'] as const);
export type KbTerminalIngestStatus = (typeof TERMINAL_INGEST_STATUSES)[number];

export function isIngestTerminal(status: KbIngestStatus): status is KbTerminalIngestStatus {
  return (TERMINAL_INGEST_STATUSES as readonly string[]).includes(status);
}

/**
 * Ingest state machine: `pending → parsing → indexing → ready`,
 * every non-terminal state can fail. `failed → pending` is the retry edge and
 * is ONLY taken by the service after the attempts budget check
 * (`attempts < retry.maxAttempts`); admission rejections never re-enter it
 * through an attempt-consuming path. `ready → pending` is the KB-05 EXPLICIT
 * REBUILD edge (issue-006 v5: generation migrations re-embed per document by
 * retrying the ready document — it is a deliberate management action and is
 * not throttled by the failure-retry budget).
 */
export const KB_TRANSITIONS: Readonly<Record<KbIngestStatus, readonly KbIngestStatus[]>> = Object.freeze({
  pending: Object.freeze(['parsing', 'failed'] as const),
  parsing: Object.freeze(['indexing', 'failed'] as const),
  indexing: Object.freeze(['ready', 'failed'] as const),
  ready: Object.freeze(['pending'] as const),
  failed: Object.freeze(['pending'] as const),
});

/**
 * Structural cross-organization default-deny: an actor may only touch
 * resources whose owner is in the actor's own organization. This is the
 * storage/service backstop, NOT the authorization authority — per-action
 * checks still go through `ctx.workdshAccess.authorize` with the resource
 * owner, and organization admins do not bypass it for member-private content.
 */
export function assertSameOrganization(actor: ActorContext, owner: ResourceOwner): void {
  if (actor.organizationId !== owner.organizationId) {
    throw new KbError('KB_UNAUTHORIZED', '跨组织访问被拒绝。', {
      requiredOrganizationId: owner.organizationId,
    });
  }
}

/**
 * Map a library conversion failure to the knowledge error model (plan §6
 * "library 契约增补": the caller maps `library/unsupported-format` /
 * `library/conversion-failed` itself). Converter-native `library/*`
 * diagnostics (corrupt office files, archive limits, …) are parse failures
 * from the knowledge perspective. Abort errors are NOT failures — they
 * propagate unchanged so cancellation semantics stay intact.
 */
export function mapConversionFailure(error: unknown): KbError {
  if (error instanceof KbError) return error;
  if (error instanceof Error && error.name === 'AbortError') throw error;
  const message = error instanceof Error ? error.message : String(error);
  if (message === 'library/unsupported-format') {
    return new KbError('KB_FORMAT_REJECTED', '文件格式不在知识库准入白名单内。', { libraryCode: message });
  }
  return new KbError('KB_PARSE_FAILED', '文档解析失败。', { libraryCode: message });
}

/**
 * Structural actor-context error. Kept separate from `KbError` so the exact
 * transport mapping is preserved; carries the governance-compatible code.
 */
export class ActorContextError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'ActorContextError';
  }
}

function requireContextString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f]/.test(value)) {
    throw new ActorContextError('governance/invalid-context', `Invalid ${field}.`);
  }
}

/** Minimal structural guard for a Host-resolved actor context (defence in depth). */
export function assertActorContext(value: unknown): asserts value is ActorContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ActorContextError('governance/invalid-context', 'Actor context must be a record.');
  }
  const actor = value as Partial<ActorContext>;
  requireContextString(actor.principalId, 'principalId');
  requireContextString(actor.organizationId, 'organizationId');
  requireContextString(actor.requestId, 'requestId');
  requireContextString(actor.resolvedBy, 'resolvedBy');
  if (actor.sessionId !== undefined) requireContextString(actor.sessionId, 'sessionId');
  if (actor.runId !== undefined) requireContextString(actor.runId, 'runId');
  if (actor.delegatedByPrincipalId !== undefined) requireContextString(actor.delegatedByPrincipalId, 'delegatedByPrincipalId');
}
