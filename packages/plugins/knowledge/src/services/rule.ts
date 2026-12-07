/**
 * Ingest rule service (D17 / P1-13, KB-04).
 *
 * Owns the rule-side half of the ingest pipeline: the default rule, input
 * normalization with the WeKnora-aligned clamping semantics (plan §7.2) and
 * the rule CRUD slice of `KnowledgeService` — `createBase` carries its rule
 * through `createForBase`, later edits go through `updateRule`, which is the
 * only mutation and requires the `manage` access action (plan "多用户管理";
 * `actionAccess('knowledge.updateRule') === 'manage'`).
 *
 * This is a component, not a Cordis `Service`: the domain handles are opened
 * once by the KB-03 manager (`Service.init`) and the tables are injected here.
 * Nothing else may open the domains (single-open per domain name is enforced
 * by the storage facility), so this class never touches `storageDomain`.
 *
 * ADR-0019: governance/library contract types are imported `type`-only; the
 * runtime values (KbError, actionAccess, assertSameOrganization, …) come from
 * `../domain/values.js`.
 */
import { randomUUID } from 'node:crypto';
import type { KvTable } from '@deepseek-ai/dsh-storage-domain';
import type { AccessService, ActorContext, AuditOutcome, AuditService, ResourceOwner } from 'workdsh-contracts';
import type { IngestRule, IngestRuleInput, KbChunkConfig, KbIndexingStrategy } from 'workdsh-contracts/knowledge';
import type { KnowledgeBaseRecord, IngestRuleRecord } from '../storage/domain.js';
import { baseKey, ruleKey } from '../storage/domain.js';
import { actionAccess, assertActorContext, assertSameOrganization, KbError, KNOWLEDGE_RESOURCE_DOMAIN } from '../domain/values.js';

/** Single-file ceiling aligned with the library (plan §7.1). */
export const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
/** WeKnora-aligned chunk defaults (plan §7.2). */
export const DEFAULT_CHUNK_SIZE = 512;
export const DEFAULT_CHUNK_OVERLAP = 80;
export const DEFAULT_SEPARATORS = Object.freeze(['\n\n', '\n', '。'] as const);
/** Project-added runaway guard (plan §7.2): exceeding it fails KB_CHUNK_LIMIT. */
export const DEFAULT_MAX_CHUNKS = 5000;
/** Absolute rune ceiling for one chunk — the engine force-splits beyond it. */
export const ABSOLUTE_CHUNK_SIZE_CEILING = 7500;
export const DEFAULT_RETRY_MAX_ATTEMPTS = 3;
/**
 * Format whitelist default, aligned with the library (plan §7.1): dotted
 * lowercase, matching the library's `extensionKinds` keys (`'.md'`, `'.pdf'`,
 * …) and the file-extension comparison in admission.
 */
export const DEFAULT_FORMATS = Object.freeze(['.md', '.txt', '.html', '.pdf', '.docx', '.pptx'] as const);
/** `chunk.strategy` closed set (contracts/knowledge.ts; 0.1 implements `recursive` only). */
export const CHUNK_STRATEGIES = Object.freeze(['auto', 'heading', 'heuristic', 'recursive', 'legacy'] as const);
/** `dedup` closed set (contracts/knowledge.ts). */
export const DEDUP_MODES = Object.freeze(['sha256', 'name+size', 'none'] as const);

/**
 * The default rule input a fresh knowledge base starts with (`createBase`
 * carries exactly this shape unless the caller overrides fields).
 */
export function defaultIngestRuleInput(): IngestRuleInput {
  return {
    formats: [...DEFAULT_FORMATS],
    maxBytes: DEFAULT_MAX_BYTES,
    dedup: 'sha256',
    metadataRequired: [],
    metadataKeys: [],
    chunk: {
      size: DEFAULT_CHUNK_SIZE,
      overlap: DEFAULT_CHUNK_OVERLAP,
      separators: [...DEFAULT_SEPARATORS],
      strategy: 'recursive',
      maxChunks: DEFAULT_MAX_CHUNKS,
    },
    indexing: { keyword: true, vector: false, wiki: false, graph: false },
    retry: { maxAttempts: DEFAULT_RETRY_MAX_ATTEMPTS },
  };
}

/**
 * Rule-configuration validation. A malformed rule input is a caller-side
 * configuration fault surfaced through the SAME domain error model as the rest
 * of the plugin (plan §6: no new codes) — `KB_FORMAT_REJECTED` for the format
 * whitelist (its admission-table meaning) and `KB_PARSE_FAILED` for the
 * remaining pipeline configuration. `details.field` always names the exact
 * offending key so pages/tools can point at the right control, mirroring the
 * OCR config precedent (`OCR_ENGINE_UNAVAILABLE` + `details.field`).
 */
function requireInt(value: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new KbError('KB_PARSE_FAILED', `规则配置非法：${field} 必须是 [${min}, ${max}] 内的整数。`, { field });
  }
  return value;
}

/** Closed-set guard for enum-valued rule fields (strategy / dedup). */
function requireEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new KbError('KB_PARSE_FAILED', `规则配置非法：${field} 必须是 ${allowed.join(' / ')} 之一。`, { field });
  }
  return value as T;
}

/**
 * Reject a `namePattern` that is not a compilable regular expression at rule
 * write time, instead of letting it surface as an unexplained naming rejection
 * on every later upload (`KB_NAME_INVALID` + `details.namePattern`, matching
 * the admission-rejection code the caller would otherwise see much later).
 */
export function assertValidNamePattern(pattern: string): string {
  try {
    new RegExp(pattern);
  } catch {
    throw new KbError('KB_NAME_INVALID', '规则配置非法：namePattern 不是合法正则。', { namePattern: pattern });
  }
  return pattern;
}

/**
 * Normalize the chunk configuration: explicit defaults, the WeKnora clamp
 * (`overlap` beyond `size/2` is clamped — a hard cap, not a target) and the
 * 7500-rune absolute ceiling (rejected, matching the storage schema's
 * `superRefine` which stays the persistence backstop). `tokenLimit` only
 * widens the budget check at chunking time; `parentChild` stays a
 * contract-preserved field that 0.1 does not implement (plan §7.2).
 */
export function normalizeChunkConfig(input: Partial<KbChunkConfig> | undefined): KbChunkConfig {
  const size = requireInt(input?.size ?? DEFAULT_CHUNK_SIZE, 'chunk.size', 1, ABSOLUTE_CHUNK_SIZE_CEILING);
  const rawOverlap = requireInt(input?.overlap ?? DEFAULT_CHUNK_OVERLAP, 'chunk.overlap', 0);
  const overlap = Math.min(rawOverlap, Math.floor(size / 2));
  const separators = input?.separators ?? DEFAULT_SEPARATORS;
  if (!Array.isArray(separators) || separators.length === 0 || separators.some((s) => typeof s !== 'string' || s.length === 0)) {
    throw new KbError('KB_PARSE_FAILED', '规则配置非法：chunk.separators 必须是非空字符串数组且不为空。', { field: 'chunk.separators' });
  }
  if (input?.tokenLimit !== undefined) requireInt(input.tokenLimit, 'chunk.tokenLimit', 1);
  if (input?.parentChild !== undefined) {
    requireInt(input.parentChild.parentSize, 'chunk.parentChild.parentSize', 1);
    requireInt(input.parentChild.childSize, 'chunk.parentChild.childSize', 1);
  }
  return {
    size,
    overlap,
    separators: [...separators],
    strategy: requireEnum(input?.strategy ?? 'recursive', 'chunk.strategy', CHUNK_STRATEGIES),
    ...(input?.tokenLimit === undefined ? {} : { tokenLimit: input.tokenLimit }),
    // `parentChild` is contract-preserved (0.1 does not implement it) but the
    // caller's object is copied so a later mutation cannot reach back into the
    // normalized config.
    ...(input?.parentChild === undefined ? {} : { parentChild: { ...input.parentChild } }),
    maxChunks: requireInt(input?.maxChunks ?? DEFAULT_MAX_CHUNKS, 'chunk.maxChunks', 1),
  };
}

/** The only indexing shape 0.1 supports (plan §7.4): `keyword` always on, wiki/graph contract-pinned false. */
export const DEFAULT_INDEXING = Object.freeze({ keyword: true, vector: false, wiki: false, graph: false } as const);

/**
 * Validate the indexing switches (plan §7.4): the contract pins `keyword` to
 * `true` and `wiki`/`graph` to `false`; only `vector` is caller-selectable.
 * A stored/typed input that violates this would produce a record the storage
 * schema rejects later — fail it here with the offending field instead.
 */
function normalizeIndexing(input: Partial<KbIndexingStrategy> | undefined): KbIndexingStrategy {
  if (input === undefined) return { ...DEFAULT_INDEXING };
  if (input.keyword !== true) {
    throw new KbError('KB_PARSE_FAILED', '规则配置非法：indexing.keyword 固定为 true（0.1 唯一保证可用的检索方式）。', { field: 'indexing.keyword' });
  }
  if (input.wiki !== false) {
    throw new KbError('KB_PARSE_FAILED', '规则配置非法：indexing.wiki 在 0.1 固定为 false。', { field: 'indexing.wiki' });
  }
  if (input.graph !== false) {
    throw new KbError('KB_PARSE_FAILED', '规则配置非法：indexing.graph 在 0.1 固定为 false。', { field: 'indexing.graph' });
  }
  if (typeof input.vector !== 'boolean') {
    throw new KbError('KB_PARSE_FAILED', '规则配置非法：indexing.vector 必须是布尔值。', { field: 'indexing.vector' });
  }
  return { keyword: true, vector: input.vector, wiki: false, graph: false };
}

/**
 * Normalize the format whitelist to its canonical dotted lowercase form
 * (`.md`, not `md`). This is the single authority every consumer relies on:
 * the library's `extensionKinds` keys are dotted, and admission compares the
 * file's dotted extension against this list, so a non-dotted entry would
 * silently reject every upload.
 */
function normalizeFormats(entries: readonly string[]): string[] {
  return [...new Set(
    entries
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0)
      .map((entry) => (entry.startsWith('.') ? entry : `.${entry}`)),
  )];
}

/**
 * Normalize a full rule input: every unspecified field takes its default, the
 * format whitelist is canonicalized and the chunk config is clamped/validated.
 * The result is safe to persist (storage schema invariants hold by
 * construction).
 */
export function normalizeIngestRuleInput(input: Partial<IngestRuleInput> | undefined): IngestRuleInput {
  const rawFormats = input?.formats ?? DEFAULT_FORMATS;
  if (!Array.isArray(rawFormats) || rawFormats.length === 0 || rawFormats.some((f) => typeof f !== 'string' || !f.trim())) {
    throw new KbError('KB_FORMAT_REJECTED', '规则配置非法：formats 必须是非空扩展名数组。', { field: 'formats' });
  }
  const formats = normalizeFormats(rawFormats);
  if (formats.length === 0) {
    throw new KbError('KB_FORMAT_REJECTED', '规则配置非法：formats 必须是非空扩展名数组。', { field: 'formats' });
  }
  if (input?.namePattern !== undefined) {
    assertValidNamePattern(input.namePattern);
  }
  return {
    formats,
    maxBytes: requireInt(input?.maxBytes ?? DEFAULT_MAX_BYTES, 'maxBytes', 1),
    ...(input?.namePattern === undefined ? {} : { namePattern: input.namePattern }),
    dedup: requireEnum(input?.dedup ?? 'sha256', 'dedup', DEDUP_MODES),
    metadataRequired: [...(input?.metadataRequired ?? [])],
    metadataKeys: [...(input?.metadataKeys ?? [])],
    chunk: normalizeChunkConfig(input?.chunk),
    indexing: normalizeIndexing(input?.indexing),
    retry: { maxAttempts: requireInt(input?.retry?.maxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS, 'retry.maxAttempts', 1) },
  };
}

/**
 * Build the persisted record fields from a normalized rule input. The storage
 * record (zod-inferred) carries MUTABLE arrays while the contract input is
 * readonly, so arrays are copied explicitly — and field-by-field construction
 * (instead of `{...record, ...normalized}`) makes `updateRule` DROP fields the
 * new input omits (e.g. a removed `namePattern`) instead of leaking the old one.
 *
 * Exported so the KB-03 manager persists rules through this single authority
 * instead of duplicating the field mapping (KB-04: "不得另造第二套语义").
 */
export function recordFieldsFromInput(normalized: IngestRuleInput) {
  return {
    formats: [...normalized.formats],
    maxBytes: normalized.maxBytes,
    ...(normalized.namePattern === undefined ? {} : { namePattern: normalized.namePattern }),
    dedup: normalized.dedup,
    metadataRequired: [...normalized.metadataRequired],
    metadataKeys: [...(normalized.metadataKeys ?? [])],
    chunk: { ...normalized.chunk, separators: [...normalized.chunk.separators], ...(normalized.chunk.parentChild === undefined ? {} : { parentChild: { ...normalized.chunk.parentChild } }) },
    indexing: { ...normalized.indexing },
    retry: { maxAttempts: normalized.retry.maxAttempts },
  };
}

export interface IngestRuleServiceDeps {
  /** The two `bases`-domain tables, opened and owned by the KB-03 manager. */
  readonly bases: KvTable<string, KnowledgeBaseRecord>;
  readonly rules: KvTable<string, IngestRuleRecord>;
  readonly access: AccessService;
  readonly audit: AuditService;
  /** Injectable clock (ms); tests fix it. */
  readonly now?: () => number;
}

/**
 * Rule CRUD over the injected `bases`-domain tables. Every mutating path
 * authorizes against the OWNING knowledge base's owner (the rule inherits the
 * base's ownership — a rule is never addressed across bases) and appends one
 * `knowledge.*` audit row per outcome, mirroring the OCR manager pattern.
 */
export class IngestRuleService {
  private readonly clock: () => number;

  constructor(private readonly deps: IngestRuleServiceDeps) {
    this.clock = deps.now ?? Date.now;
  }

  /**
   * The rule half of `createBase` (KB-03 calls this while creating the base).
   * The caller has already authorized base creation; the rule record is
   * created with a server-generated id bound to the base.
   */
  async createForBase(kbId: string, input: Partial<IngestRuleInput> | undefined, signal?: AbortSignal): Promise<IngestRuleRecord> {
    signal?.throwIfAborted();
    const normalized = normalizeIngestRuleInput(input);
    const record: IngestRuleRecord = {
      id: randomUUID(),
      kbId,
      ...recordFieldsFromInput(normalized),
    };
    await this.deps.rules.put(ruleKey(record.id), record);
    return record;
  }

  /** Read the current rule (`getRule`): `read` action, ownership via the base. */
  async getRule(actor: ActorContext, ruleId: string, signal?: AbortSignal): Promise<IngestRule> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    const record = await this.loadRuleForActor(actor, ruleId, 'knowledge.getRule', signal);
    await this.audit(actor, 'knowledge.getRule', record.id, 'succeeded', 'KB_OK');
    return this.toRule(record);
  }

  /**
   * `updateRule(actor, ruleId, rule)`: the only rule mutation. The input is an
   * `IngestRuleInput` — the server keeps the original `id`/`kbId`, so a caller
   * can never re-parent a rule to another base. Requires `manage`.
   */
  async updateRule(actor: ActorContext, ruleId: string, input: Partial<IngestRuleInput>, signal?: AbortSignal): Promise<IngestRule> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    const record = await this.loadRuleForActor(actor, ruleId, 'knowledge.updateRule', signal);
    const normalized = normalizeIngestRuleInput(input);
    // The server-side identity (`id`/`kbId`) is re-asserted so no input field
    // can re-parent a rule to another base; every other field comes from the
    // new input (omitted optional fields are dropped, not leaked).
    const updated: IngestRuleRecord = {
      ...recordFieldsFromInput(normalized),
      id: record.id,
      kbId: record.kbId,
    };
    await this.deps.rules.put(ruleKey(record.id), updated);
    await this.audit(actor, 'knowledge.updateRule', record.id, 'succeeded', 'KB_OK');
    return this.toRule(updated);
  }

  private async loadRuleForActor(
    actor: ActorContext,
    ruleId: string,
    action: 'knowledge.getRule' | 'knowledge.updateRule',
    signal?: AbortSignal,
  ): Promise<IngestRuleRecord> {
    const record = await this.deps.rules.get(ruleKey(ruleId));
    if (!record) {
      await this.audit(actor, action, ruleId, 'denied', 'KB_NOT_FOUND');
      throw new KbError('KB_NOT_FOUND', '未找到入库规则。', { ruleId });
    }
    const base = await this.deps.bases.get(baseKey(record.kbId));
    if (!base) {
      await this.audit(actor, action, ruleId, 'denied', 'KB_NOT_FOUND');
      throw new KbError('KB_NOT_FOUND', '未找到规则所属的知识库。', { ruleId, kbId: record.kbId });
    }
    try {
      assertSameOrganization(actor, base.owner);
    } catch (error) {
      await this.audit(actor, action, ruleId, 'denied', 'KB_UNAUTHORIZED');
      throw error;
    }
    await this.authorize(actor, action, ruleId, base.owner, signal);
    return record;
  }

  private async authorize(
    actor: ActorContext,
    action: 'knowledge.getRule' | 'knowledge.updateRule',
    ruleId: string,
    owner: ResourceOwner,
    signal?: AbortSignal,
  ): Promise<void> {
    const decision = await this.deps.access.authorize(
      { actor, action: actionAccess(action), resource: { domain: KNOWLEDGE_RESOURCE_DOMAIN, id: ruleId }, owner },
      signal,
    );
    if (decision.effect !== 'allow') {
      await this.audit(actor, action, ruleId, 'denied', decision.code);
      throw new KbError('KB_UNAUTHORIZED', '没有权限对该入库规则执行此操作。', { reason: decision.code });
    }
  }

  private async audit(actor: ActorContext, action: string, ruleId: string | undefined, outcome: AuditOutcome, code: string): Promise<void> {
    await this.deps.audit.append({
      id: randomUUID(),
      occurredAt: new Date(this.clock()).toISOString(),
      requestId: actor.requestId,
      principalId: actor.principalId,
      organizationId: actor.organizationId,
      action,
      ...(ruleId === undefined ? {} : { target: { domain: KNOWLEDGE_RESOURCE_DOMAIN, id: ruleId } }),
      outcome,
      code,
      ...(actor.sessionId === undefined ? {} : { sessionId: actor.sessionId }),
      ...(actor.runId === undefined ? {} : { runId: actor.runId }),
    });
  }

  /**
   * The stored record IS the public `IngestRule` shape (no extra fields), but
   * the nested objects/arrays are copied out: returning storage-owned
   * references would let a caller mutate the persisted record (or its cached
   * instance) through the returned rule, and a later `getRule` would then see
   * the mutated value.
   */
  private toRule(record: IngestRuleRecord): IngestRule {
    return {
      id: record.id,
      kbId: record.kbId,
      formats: [...record.formats],
      maxBytes: record.maxBytes,
      ...(record.namePattern === undefined ? {} : { namePattern: record.namePattern }),
      dedup: record.dedup,
      metadataRequired: [...record.metadataRequired],
      ...(record.metadataKeys === undefined ? {} : { metadataKeys: [...record.metadataKeys] }),
      chunk: {
        ...record.chunk,
        separators: [...record.chunk.separators],
        ...(record.chunk.parentChild === undefined ? {} : { parentChild: { ...record.chunk.parentChild } }),
      },
      indexing: { ...record.indexing },
      retry: { maxAttempts: record.retry.maxAttempts },
    };
  }
}
