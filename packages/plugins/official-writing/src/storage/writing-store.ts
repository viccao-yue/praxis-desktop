import { assertActorContext } from 'workdsh-contracts';
import type { ActorContext, ResourceOwner } from 'workdsh-contracts';
import { randomUUID } from 'node:crypto';
import { SINGLE_USER_ORGANIZATION_ID, SINGLE_USER_PRINCIPAL_ID } from '../governance/adapter.js';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import type {
  CitationBinding,
  Draft,
  NormReport,
  Outline,
  WritingSession,
} from 'workdsh-contracts/official-writing';
import { createWritingSession } from '../services/writing-service.js';
import {
  createCitationBinding,
  createDraft,
  createOutline,
  createWritingRecord,
  OfficialWritingError,
  stripCitationMarks,
  type KbCitationInput,
  type NormIssueInput,
  type OutlineSectionInput,
  type WritingRecord,
  type WritingRecordSummary,
} from '../domain/index.js';
import {
  blankInputKey,
  citationKey,
  draftKey,
  inputKey,
  officialWritingDomainSpec,
  outlineKey,
  recordKey,
  sessionInputRecordSchema,
  sessionKey,
  taskKey,
  writingRecordSchema,
  writingTaskRecordSchema,
  type CitationBindingRecord,
  type DraftRecord,
  type OutlineRecord,
  type SessionInputRecord,
  type WritingRecordRecord,
  type WritingSessionRecord,
  type WritingTaskRecord,
} from './domain.js';

/** Storage payload for `createSession`: 文种（登记键或中文别名）与主题，经 OW-04 服务校验。 */
export interface CreateSessionInput {
  readonly docType: string;
  readonly subject: string;
}

/** Storage payload for `createDraft` / `appendDraftRevision`（修订负载）。 */
export interface DraftRevisionInput {
  readonly content: string;
  readonly citations?: readonly KbCitationInput[];
  readonly normReport?: { readonly issues: readonly NormIssueInput[] };
  /** 优化来源稿号（2026-11-16）：优化生成的新版本记录来源，供页面 hint 展示。 */
  readonly optimizedFrom?: number;
}

/** 会话绑定一致性报告（`checkSessionBinding` 返回）。 */
export interface SessionBindingReport {
  readonly sessionId: string;
  readonly outlineCount: number;
  readonly draftCount: number;
  readonly citationCount: number;
  readonly currentDraftId?: string;
}

/** Storage payload for `createRecord`（公文记录，2026-10-27 第四轮需求④）。 */
export type CreateRecordInput = Omit<Parameters<typeof createWritingRecord>[0], 'id' | 'now'>;

/**
 * 页面输入快照载荷（2026-11-02 第九轮需求：用户输入实时保存）。字段是公文写作页
 * 用户手填内容的原样编辑态（标题/要点允许为空），由页面自动保存、进入时回填。
 */
export interface SessionInputSnapshotInput {
  readonly docType: string;
  readonly subject: string;
  readonly outlineEditing: boolean;
  readonly sections: readonly { readonly title: string; readonly points: string }[];
  readonly materialInstruction: string;
  /** 详细内容（事由，2026-11-04）：主题装不下的完整背景说明；缺省不注入提示词。 */
  readonly subjectDetail?: string;
  /** 仿写说明（2026-11-04 双模式）：作用于 role=imitate 范文材料；缺省用默认指令。 */
  readonly imitateInstruction?: string;
  readonly selectedMaterials: readonly KbCitationInput[];
  readonly materialSource: 'knowledge' | 'library';
  /**
   * 选中的知识库（M2 优化二）。空数组 = 没选；与 `materialKbId` 并存以便旧页面/旧快照继续工作。
   */
  readonly materialKbIds?: readonly string[];
  /** 单库时代的字段（只读兼容）：新写入始终等于 `materialKbIds[0]`。 */
  readonly materialKbId: string;
  readonly materialQuery: string;
  readonly optimizeDirection: string;
  /** 深度思考开关（2026-11-03 耗时优化）：缺省/undefined = 关。 */
  readonly thinking?: boolean;
}

/**
 * 取一份快照里选中的知识库列表（M2 优化二）。
 *
 * 两个字段并存是为了旧快照和旧页面都能读：只有 `materialKbId` 的历史快照退化为单库列表；
 * `materialKbIds` 存在时以它为准（去重、去空），因此「清空选择」不会回退成单库。
 */
function materialKbIdsOf(source: { readonly materialKbId?: string; readonly materialKbIds?: readonly string[] }): readonly string[] {
  if (source.materialKbIds !== undefined) {
    return [...new Set(source.materialKbIds.map((id) => id.trim()).filter((id) => id !== ""))];
  }
  const single = (source.materialKbId ?? "").trim();
  return single === "" ? [] : [single];
}

/** 页面输入快照投影（去除服务端派生的 owner，只回给页面它自己填的内容）。 */
export interface SessionInputSnapshotView extends SessionInputSnapshotInput {
  readonly sessionId?: string;
  readonly updatedAt: string;
}

/**
 * 模型生成任务载荷（2026-11-02 第十轮）：按 kind 只填对应字段，其余缺省。
 * 改写/检查的 `sourceText` 是**已解析正文**（docx 在启动前解析完成），不存原始字节。
 */
export interface WritingTaskInput {
  readonly kind: 'compose' | 'optimize' | 'rewrite' | 'check';
  readonly label: string;
  readonly sessionId?: string;
  readonly outlineId?: string;
  readonly citations?: readonly KbCitationInput[];
  readonly materialInstruction?: string;
  /** 详细内容（事由，2026-11-04）：仅 compose 消费。 */
  readonly subjectDetail?: string;
  /** 仿写说明（2026-11-04 双模式）：仅 compose 任务消费。 */
  readonly imitateInstruction?: string;
  readonly draftId?: string;
  readonly expectedRevision?: number;
  readonly direction?: string;
  readonly sourceText?: string;
  readonly sourceWarnings?: readonly string[];
  readonly docType?: string;
  readonly recordId?: string;
  /** 深度思考开关（2026-11-03 耗时优化）：缺省 = 关（请求省略 reasoningEffort，模型默认不思考）。 */
  readonly thinking?: boolean;
}

/** 生成任务投影（页面 `tasks.*` 端点回包；不含属主内部字段）。 */
export interface WritingTaskView {
  readonly id: string;
  readonly kind: 'compose' | 'optimize' | 'rewrite' | 'check';
  readonly status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  readonly label: string;
  readonly sessionId?: string;
  readonly outlineId?: string;
  readonly citations?: readonly KbCitationInput[];
  readonly materialInstruction?: string;
  /** 详细内容（事由，2026-11-04）：仅 compose 消费。 */
  readonly subjectDetail?: string;
  /** 仿写说明（2026-11-04 双模式）：仅 compose 任务消费。 */
  readonly imitateInstruction?: string;
  readonly draftId?: string;
  readonly expectedRevision?: number;
  readonly direction?: string;
  readonly sourceText?: string;
  readonly sourceWarnings?: readonly string[];
  readonly docType?: string;
  readonly recordId?: string;
  readonly thinking?: boolean;
  readonly resultRecordId?: string;
  readonly resultDraftId?: string;
  readonly resultRevision?: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  /** 流式进度正文快照（仅运行中任务；服务端内存态，不落任务表，终态即清除）。 */
  readonly progressText?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string;
}

/**
 * In-memory head index over the append-only `drafts` table: per draft id, the
 * latest revision, its session, its 稿号 and the owner. DERIVED from the
 * records (KV has no secondary index and keys are never parsed back) — rebuilt
 * lazily from a snapshot iteration, maintained incrementally on append. This is
 * a rebuildable index, not a second truth source; the records on the medium are.
 */
interface DraftHead {
  readonly draftId: string;
  readonly sessionId: string;
  readonly number: number;
  readonly latestRevision: number;
  readonly owner: ResourceOwner;
  /** 优化来源稿号（2026-11-16）：头修订携带，供 appendDraftRevision 沿用。 */
  readonly optimizedFrom?: number;
}

/**
 * Actor-guarded storage access for the official-writing plugin (OW-05, issue-005).
 *
 * Every method requires a Host-resolved `ActorContext` (validated with the
 * governance contract's structural guard — a forged client/model actor fails
 * loud with `governance/invalid-context`), derives ownership server-side from
 * the actor (never from a caller-supplied owner) and enforces organization /
 * principal isolation before any record is returned or written:
 *
 * - cross-organization access is the loud `ow/unauthorized` backstop (the same
 *   check issue-008/009 will reuse for per-action grant wiring);
 * - `personal`-scope records are readable/writable only by their owner
 *   principal;
 * - enumeration predicates FILTER instead of throwing, so a hostile id can
 *   never leak another principal's data through a list.
 *
 * Revision discipline (issue hard constraints): draft revisions are
 * APPEND-ONLY — one immutable record per (draftId, revision); a stale
 * `expectedRevision` rejects with `ow/revision-conflict`, an existing revision
 * key can never be rewritten (`ow/revision-exists` defense in depth), and the
 * monotonic increase is computed server-side (head + 1), never trusted from
 * the caller. Session→outline→draft binding is enforced at every mutation
 * (`sessionId` foreign-key style) and verifiable via `checkSessionBinding`.
 *
 * Reads/writes all go through the single domain opened by
 * `openOfficialWritingDomain` (`ctx.storageDomain('workdsh_official_writing')`,
 * official facility — no second storage backend).
 */
export class WritingStore {
  private headsCache?: Map<string, DraftHead>;

  constructor(private readonly domain: Domain<typeof officialWritingDomainSpec>) {}

  // ---- session surface ----------------------------------------------------

  /**
   * Create a writing session. The owner is established SERVER-SIDE from the
   * actor (`organizationId`/`principalId`, `personal` scope) — a caller cannot
   * mint or forge one. docType resolution and subject validation are the
   * OW-04 domain rules (`createWritingSession`); their `WritingSessionError`s
   * propagate unchanged (same plugin error surface since issue-004).
   */
  async createSession(actor: ActorContext, input: CreateSessionInput): Promise<WritingSession> {
    this.requireActor(actor);
    // Owner is established SERVER-SIDE from the actor — never accepted from a caller.
    const owner: ResourceOwner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: 'personal',
    };
    // docType/subject rules are the OW-04 domain rules; their WritingSessionError
    // propagates unchanged (same plugin error surface since issue-004).
    const session = createWritingSession({ docType: input.docType, subject: input.subject, owner });
    const record: WritingSessionRecord = { ...session };
    await this.assertKeyFree(this.sessions(), sessionKey(session.id), '会话 ID 冲突。');
    await this.sessions().put(sessionKey(session.id), record);
    return this.toSessionDto(record);
  }

  /** Read one session; missing/archived → `ow/session-not-found` (existence never crosses organizations). */
  async getSession(actor: ActorContext, sessionId: string): Promise<WritingSession> {
    this.requireActor(actor);
    const record = this.requireActiveSession(sessionId);
    this.assertCanAccess(actor, record.owner);
    return this.toSessionDto(record);
  }

  /**
   * List the actor's visible sessions (own `personal` records inside its
   * organization). A visibility predicate FILTERS, never throws — records the
   * actor cannot access drop out instead of failing the enumeration.
   * Archived sessions (deletion = archive stamp) drop out of listings too.
   */
  async listSessions(actor: ActorContext): Promise<readonly WritingSession[]> {
    this.requireActor(actor);
    const sessions: WritingSession[] = [];
    for (const [, record] of this.sessions().entries()) {
      if (record.archivedAt !== undefined) continue;
      if (!this.canAccess(actor, record.owner)) continue;
      sessions.push(this.toSessionDto(record));
    }
    return sessions.sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? -1 : 1));
  }

  /**
   * Delete = archive (2026-10-27): stamp `archivedAt` on the session record and
   * keep every outline/draft/citation record on the medium (history stays
   * auditable; nothing is physically removed). Missing/already-archived and
   * cross-principal access are the loud `ow/session-not-found` /
   * `ow/unauthorized` surfaces; archived sessions are masked from reads, so the
   * archive stamp is written at most once per session.
   */
  async archiveSession(actor: ActorContext, sessionId: string): Promise<void> {
    this.requireActor(actor);
    const key = sessionKey(sessionId);
    const record = this.sessions().get(key);
    if (record === undefined || record.archivedAt !== undefined) {
      throw new OfficialWritingError('ow/session-not-found', '写作会话不存在。');
    }
    this.assertCanAccess(actor, record.owner);
    await this.sessions().put(key, { ...record, archivedAt: this.now() });
  }

  // ---- outline surface ----------------------------------------------------

  /**
   * Store the session's outline. SINGLE-COPY semantics (2026-10-27): saving a
   * new outline first archives the session's previous active outline records
   * (stamp on the medium — history stays auditable), so a session holds at most
   * one active outline and the UI always edits/saves the latest one.
   */
  async createOutline(actor: ActorContext, sessionId: string, sections: readonly OutlineSectionInput[]): Promise<Outline> {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const archivedAt = this.now();
    for (const [key, record] of this.outlines().entries()) {
      if (record.sessionId === session.id && record.archivedAt === undefined) {
        await this.outlines().put(key, { ...record, archivedAt });
      }
    }
    const outline = createOutline({ sessionId: session.id, sections });
    const record = this.toOutlineRecord(outline, session.owner, this.now());
    await this.assertKeyFree(this.outlines(), outlineKey(outline.id), '提纲 ID 冲突。');
    await this.outlines().put(outlineKey(outline.id), record);
    return this.toOutlineDto(record);
  }

  /** Read one active outline; missing/archived → `ow/outline-not-found` (ownership resolves through the record's own owner). */
  async getOutline(actor: ActorContext, outlineId: string): Promise<Outline> {
    this.requireActor(actor);
    const record = this.requireRecord(this.outlines(), outlineKey(outlineId), 'ow/outline-not-found', '提纲不存在。');
    if (record.archivedAt !== undefined) {
      throw new OfficialWritingError('ow/outline-not-found', '提纲不存在。');
    }
    this.assertCanAccess(actor, record.owner);
    return this.toOutlineDto(record);
  }

  /** List the ACTIVE outlines of one accessible session (single-copy: 0 or 1 record), in stable id order. */
  async listOutlines(actor: ActorContext, sessionId: string): Promise<readonly Outline[]> {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const outlines: Outline[] = [];
    for (const [, record] of this.outlines().entries()) {
      if (record.sessionId !== session.id || record.archivedAt !== undefined) continue;
      outlines.push(this.toOutlineDto(record));
    }
    return outlines.sort((a, b) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));
  }

  // ---- draft surface ------------------------------------------------------

  /** Store the first revision (number = session 稿号头 + 1, revision = 1) and bind it as the session's current draft. */
  async createDraft(actor: ActorContext, sessionId: string, payload: DraftRevisionInput): Promise<Draft> {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const number = this.nextDraftNumber(session.id);
    const draft = createDraft({ sessionId: session.id, number, revision: 1, ...payload });
    const record = this.toDraftRecord(draft, session.owner);
    await this.assertDraftRevisionFree(draft.id, draft.revision);
    await this.drafts().put(draftKey(draft.id, draft.revision), record);
    await this.writeBindings(record, payload.citations ?? []);
    await this.bindCurrentDraft(session.id, draft.id);
    this.touchHead(record);
    return draft;
  }

  /**
   * Append the next revision of an existing draft. Optimistic concurrency: the
   * caller states the revision it based on (`expectedRevision`); a stale value
   * rejects with `ow/revision-conflict` — the new revision is NEVER written
   * over an existing one (`ow/revision-exists` backstop) and the revision
   * number is always server-computed (head + 1).
   */
  async appendDraftRevision(
    actor: ActorContext,
    draftId: string,
    expectedRevision: number,
    payload: DraftRevisionInput,
  ): Promise<Draft> {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.latestRevision) {
      throw new OfficialWritingError('ow/revision-conflict', `草稿修订已前进：当前 ${head.latestRevision}，调用方基线 ${String(expectedRevision)}。`, {
        currentRevision: head.latestRevision,
        expectedRevision,
      });
    }
    const revision = head.latestRevision + 1;
    const draft = createDraft({
      id: draftId,
      sessionId: head.sessionId,
      number: head.number,
      revision,
      ...payload,
      // 优化来源稿号是草稿（稿号）的固有属性：新修订沿用头修订的值，不让人工
      // 编辑修订丢失来源展示（2026-11-16）。
      ...(payload.optimizedFrom === undefined && head.optimizedFrom !== undefined
        ? { optimizedFrom: head.optimizedFrom }
        : {}),
    });
    const record = this.toDraftRecord(draft, head.owner);
    await this.assertDraftRevisionFree(draftId, revision);
    await this.drafts().put(draftKey(draftId, revision), record);
    await this.writeBindings(record, payload.citations ?? []);
    await this.bindCurrentDraft(head.sessionId, draftId);
    this.touchHead(record);
    return draft;
  }

  /** Read one revision of a draft (default: the head). */
  async getDraft(actor: ActorContext, draftId: string, revision?: number): Promise<Draft> {
    this.requireActor(actor);
    const resolved = revision ?? this.requireHead(draftId).latestRevision;
    const record = this.requireRecord(this.drafts(), draftKey(draftId, resolved), 'ow/draft-not-found', '草稿修订不存在。');
    this.assertCanAccess(actor, record.owner);
    return this.toDraftDto(record);
  }

  /** List the head revision of every draft in one accessible session, by 稿号. */
  async listDrafts(actor: ActorContext, sessionId: string): Promise<readonly Draft[]> {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const drafts: Draft[] = [];
    for (const head of this.draftHeads().values()) {
      if (head.sessionId !== session.id) continue;
      const record = this.drafts().get(draftKey(head.draftId, head.latestRevision));
      if (record) drafts.push(this.toDraftDto(record));
    }
    return drafts.sort((a, b) => a.number - b.number);
  }

  /** List EVERY revision of one draft (append-only history, by revision). */
  async listDraftRevisions(actor: ActorContext, draftId: string): Promise<readonly Draft[]> {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    const drafts: Draft[] = [];
    for (const [, record] of this.drafts().entries()) {
      if (record.id !== draftId) continue;
      drafts.push(this.toDraftDto(record));
    }
    return drafts.sort((a, b) => a.revision - b.revision);
  }

  // ---- citation binding surface --------------------------------------------

  /** List the citation bindings of one draft across all its revisions, oldest first. */
  async listCitations(actor: ActorContext, draftId: string): Promise<readonly CitationBinding[]> {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    const bindings: CitationBinding[] = [];
    for (const [, record] of this.citations().entries()) {
      if (record.draftId !== draftId) continue;
      bindings.push(this.toBindingDto(record));
    }
    return bindings.sort((a, b) => (a.boundAt === b.boundAt ? a.id.localeCompare(b.id) : a.boundAt < b.boundAt ? -1 : 1));
  }

  // ---- binding consistency -------------------------------------------------

  /**
   * Verify the session→outline→draft binding consistency (issue AC:
   * 「可查、可校验一致性，sessionId 外键式约束」). Checks: the session's
   * `currentDraftId` (when set) points at an existing draft of THIS session;
   * draft 稿号 stay unique per session; every citation binding addressed at a
   * session draft points at an EXISTING revision of it and carries the same
   * session id. Broken structure throws `ow/binding-invalid`.
   */
  async checkSessionBinding(actor: ActorContext, sessionId: string): Promise<SessionBindingReport> {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const sessionDrafts = new Map<string, DraftHead>();
    const numbers = new Set<number>();
    for (const head of this.draftHeads().values()) {
      if (head.sessionId !== sessionId) continue;
      if (numbers.has(head.number)) {
        throw new OfficialWritingError('ow/binding-invalid', `会话内稿号重复：${head.number}（草稿 ${head.draftId}）。`);
      }
      numbers.add(head.number);
      sessionDrafts.set(head.draftId, head);
    }
    if (session.currentDraftId !== undefined && !sessionDrafts.has(session.currentDraftId)) {
      throw new OfficialWritingError('ow/binding-invalid', `会话当前草稿指针失效：${session.currentDraftId}。`, {
        currentDraftId: session.currentDraftId,
      });
    }
    let citationCount = 0;
    for (const [, record] of this.citations().entries()) {
      if (record.sessionId !== sessionId) continue;
      citationCount += 1;
      const head = sessionDrafts.get(record.draftId);
      if (!head) {
        throw new OfficialWritingError('ow/binding-invalid', `引用绑定指向非本会话草稿：${record.draftId}。`, { bindingId: record.id });
      }
      // Existence check (not merely `<= latestRevision`): also catches holes in the
      // revision history (append-only in practice, but a bypassing write can punch one).
      if (this.drafts().get(draftKey(record.draftId, record.draftRevision)) === undefined) {
        throw new OfficialWritingError('ow/binding-invalid', `引用绑定指向不存在的修订：${record.draftId}@r${record.draftRevision}。`, {
          bindingId: record.id,
        });
      }
    }
    let outlineCount = 0;
    for (const [, record] of this.outlines().entries()) {
      if (record.sessionId !== sessionId || record.archivedAt !== undefined) continue;
      outlineCount += 1;
    }
    return {
      sessionId: session.id,
      outlineCount,
      draftCount: sessionDrafts.size,
      citationCount,
      currentDraftId: session.currentDraftId,
    };
  }

  // ---- record surface (公文记录, 2026-10-27 第四轮需求④) --------------------

  /** Persist one page-channel record (rewrite/check result). Owner derives SERVER-SIDE from the actor. */
  async createRecord(actor: ActorContext, input: CreateRecordInput): Promise<WritingRecordRecord> {
    this.requireActor(actor);
    const record = createWritingRecord({ ...input, id: undefined, now: undefined });
    const recordRecord: WritingRecordRecord = {
      id: record.id,
      kind: record.kind,
      subject: record.subject,
      ...(record.docType === undefined ? {} : { docType: record.docType }),
      ...(record.direction === undefined ? {} : { direction: record.direction }),
      ...(record.rewriteResult === undefined ? {} : { rewriteResult: { content: record.rewriteResult.content } }),
      ...(record.sourceContent === undefined ? {} : { sourceContent: record.sourceContent }),
      ...(record.checkResult === undefined
        ? {}
        : {
            checkResult: {
              issues: record.checkResult.issues.map((issue) => ({ ...issue })),
              summary: { ...record.checkResult.summary },
              ...(record.checkResult.docTypeNotice === undefined
                ? {}
                : { docTypeNotice: record.checkResult.docTypeNotice }),
              review: record.checkResult.review,
            },
          }),
      warnings: [...record.warnings],
      owner: {
        organizationId: actor.organizationId,
        ownerPrincipalId: actor.principalId,
        scope: 'personal',
      },
      createdAt: record.createdAt,
    };
    await this.assertKeyFree(this.records(), recordKey(record.id), '公文记录 ID 冲突。');
    await this.records().put(recordKey(record.id), recordRecord);
    return recordRecord;
  }

  /** List the actor's own page-channel records, newest first (summary projection without result payloads). */
  async listRecords(actor: ActorContext): Promise<readonly WritingRecordSummary[]> {
    this.requireActor(actor);
    const records: WritingRecordRecord[] = [];
    for (const [, record] of this.records().entries()) {
      if (record.archivedAt !== undefined) continue;
      if (!this.canAccess(actor, record.owner)) continue;
      records.push(record);
    }
    return records
      .sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? 1 : -1))
      .map((record) => this.toRecordSummary(record));
  }

  /**
   * Delete = archive (2026-10-27 第九轮需求⑧): stamp `archivedAt` on the record
   * (nothing is physically removed; history stays auditable). Missing or
   * already-archived → `ow/record-not-found`; cross-principal → `ow/unauthorized`.
   */
  async archiveRecord(actor: ActorContext, recordId: string): Promise<void> {
    this.requireActor(actor);
    const key = recordKey(recordId);
    const record = this.records().get(key);
    if (record === undefined || record.archivedAt !== undefined) {
      throw new OfficialWritingError('ow/record-not-found', '公文记录不存在。');
    }
    this.assertCanAccess(actor, record.owner);
    await this.records().put(key, { ...record, archivedAt: this.now() });
  }

  /**
   * In-place record update (2026-10-27 第十轮需求④)：在原记录上重跑改写/检查时，
   * 用新结果整体替换该记录的结果字段（id/owner/createdAt 保持不变——同一份历史
   * 记录被修改而非另立新条目）。记录缺失/已归档或 kind 不符 → `ow/record-not-found`；
   * 跨主体 → `ow/unauthorized`。
   */
  async updateRecord(
    actor: ActorContext,
    recordId: string,
    kind: WritingRecordRecord['kind'],
    patch: {
      readonly subject: string;
      readonly sourceContent: string;
      readonly warnings: readonly string[];
      readonly direction?: string;
      readonly docType?: string;
      readonly rewriteResult?: WritingRecordRecord['rewriteResult'];
      readonly checkResult?: WritingRecordRecord['checkResult'];
    },
  ): Promise<WritingRecordRecord> {
    this.requireActor(actor);
    const key = recordKey(recordId);
    const record = this.records().get(key);
    if (record === undefined || record.archivedAt !== undefined || record.kind !== kind) {
      throw new OfficialWritingError('ow/record-not-found', '公文记录不存在。');
    }
    this.assertCanAccess(actor, record.owner);
    const updated: WritingRecordRecord = {
      ...record,
      subject: patch.subject,
      sourceContent: patch.sourceContent,
      warnings: [...patch.warnings],
      ...(kind === 'rewrite' ? { direction: patch.direction ?? record.direction } : { docType: patch.docType ?? record.docType }),
      ...(patch.rewriteResult === undefined ? {} : { rewriteResult: patch.rewriteResult }),
      ...(patch.checkResult === undefined ? {} : { checkResult: patch.checkResult }),
    };
    const parsed = writingRecordSchema.parse(updated);
    await this.records().put(key, parsed);
    return parsed;
  }

  /** Read one record (full result payload); missing → `ow/record-not-found`, cross-principal → `ow/unauthorized`. */
  async getRecord(actor: ActorContext, recordId: string): Promise<WritingRecordRecord> {
    this.requireActor(actor);
    const record = this.requireRecord(this.records(), recordKey(recordId), 'ow/record-not-found', '公文记录不存在。');
    if (record.archivedAt !== undefined) {
      throw new OfficialWritingError('ow/record-not-found', '公文记录不存在。');
    }
    this.assertCanAccess(actor, record.owner);
    return record;
  }

  private toRecordSummary(record: WritingRecordRecord): WritingRecordSummary {
    return {
      id: record.id,
      kind: record.kind,
      subject: record.subject,
      ...(record.docType === undefined ? {} : { docType: record.docType }),
      ...(record.direction === undefined ? {} : { direction: record.direction }),
      createdAt: record.createdAt,
    };
  }

  // ---- page input snapshot surface（2026-11-02 第九轮：用户输入实时保存）--------

  /**
   * 读页面输入快照。`sessionId` 缺省读「空白页」快照（按组织 + 主体隔离）。
   * 未保存过是常态而非错误——返回 `undefined`，页面按全新空白模板呈现。
   * 会话快照会先校验会话可访问（跨组织/跨主体 loud 拒绝），避免用别人的键
   * 读出内容；空白页快照只按服务端派生的属主过滤。
   */
  async getInputs(actor: ActorContext, sessionId?: string): Promise<SessionInputSnapshotView | undefined> {
    this.requireActor(actor);
    if (sessionId !== undefined) await this.requireSession(actor, sessionId);
    const record = this.inputs().get(this.inputSnapshotKey(actor, sessionId));
    if (record === undefined) return undefined;
    this.assertCanAccess(actor, record.owner);
    return this.toInputSnapshotView(record);
  }

  /**
   * 写页面输入快照（覆盖式；同一键只有一份「最新编辑态」，不做修订）。
   * 属主由 actor 服务端派生，调用方无法伪造或指定他人快照。
   */
  async saveInputs(actor: ActorContext, sessionId: string | undefined, snapshot: SessionInputSnapshotInput): Promise<SessionInputSnapshotView> {
    this.requireActor(actor);
    if (sessionId !== undefined) await this.requireSession(actor, sessionId);
    const key = this.inputSnapshotKey(actor, sessionId);
    const owner: ResourceOwner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: 'personal',
    };
    const record = sessionInputRecordSchema.parse({
      id: key,
      ...(sessionId === undefined ? {} : { sessionId }),
      docType: snapshot.docType,
      subject: snapshot.subject,
      outlineEditing: snapshot.outlineEditing,
      sections: snapshot.sections.map((section) => ({ title: section.title, points: section.points })),
      materialInstruction: snapshot.materialInstruction,
      ...(snapshot.subjectDetail === undefined ? {} : { subjectDetail: snapshot.subjectDetail }),
      ...(snapshot.imitateInstruction === undefined ? {} : { imitateInstruction: snapshot.imitateInstruction }),
      selectedMaterials: snapshot.selectedMaterials.map((citation) => ({ ...citation })),
      materialSource: snapshot.materialSource,
      materialKbId: materialKbIdsOf(snapshot)[0] ?? '',
      materialKbIds: materialKbIdsOf(snapshot),
      materialQuery: snapshot.materialQuery,
      optimizeDirection: snapshot.optimizeDirection,
      ...(snapshot.thinking === true ? { thinking: true } : {}),
      owner,
      updatedAt: this.now(),
    });
    await this.inputs().put(key, record);
    return this.toInputSnapshotView(record);
  }

  // ---- model generation task surface（2026-11-02 第十轮：生成中切换/退出不丢结果）----

  /**
   * 创建一条「生成中」任务。任务事实（状态/输入快照/结果回执）落 `tasks` 表，
   * 页面关闭或刷新后仍可经 `tasks.list`/`tasks.get` 恢复；模型结果本身仍写入
   * 既有对象（草稿修订 / `records`），本表不存第二份结果正文。
   *
   * 属主服务端派生；引用写作会话的任务先校验会话可访问（跨组织/跨主体 loud 拒绝）。
   */
  async createTask(actor: ActorContext, input: WritingTaskInput): Promise<WritingTaskView> {
    this.requireActor(actor);
    if (input.sessionId !== undefined) await this.requireSession(actor, input.sessionId);
    const owner: ResourceOwner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: 'personal',
    };
    const now = this.now();
    const id = `owtask-${randomUUID()}`;
    const record = writingTaskRecordSchema.parse({
      id,
      kind: input.kind,
      status: 'running',
      label: input.label,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      ...(input.outlineId === undefined ? {} : { outlineId: input.outlineId }),
      ...(input.citations === undefined ? {} : { citations: input.citations.map((citation) => ({ ...citation })) }),
      ...(input.materialInstruction === undefined ? {} : { materialInstruction: input.materialInstruction }),
      ...(input.subjectDetail === undefined ? {} : { subjectDetail: input.subjectDetail }),
      ...(input.imitateInstruction === undefined ? {} : { imitateInstruction: input.imitateInstruction }),
      ...(input.draftId === undefined ? {} : { draftId: input.draftId }),
      ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
      ...(input.direction === undefined ? {} : { direction: input.direction }),
      ...(input.sourceText === undefined ? {} : { sourceText: input.sourceText }),
      ...(input.sourceWarnings === undefined ? {} : { sourceWarnings: [...input.sourceWarnings] }),
      ...(input.docType === undefined ? {} : { docType: input.docType }),
      ...(input.recordId === undefined ? {} : { recordId: input.recordId }),
      ...(input.thinking === true ? { thinking: true } : {}),
      owner,
      createdAt: now,
      updatedAt: now,
    });
    await this.tasks().put(taskKey(id), record);
    return this.toTaskView(record);
  }

  /** 读任务；不存在 → `ow/task-not-found`，跨组织/跨主体 → `ow/unauthorized`（不泄漏存在性）。 */
  async getTask(actor: ActorContext, taskId: string): Promise<WritingTaskView> {
    this.requireActor(actor);
    const record = this.tasks().get(taskKey(taskId));
    if (record === undefined) throw new OfficialWritingError('ow/task-not-found', '生成任务不存在。');
    this.assertCanAccess(actor, record.owner);
    return this.toTaskView(record);
  }

  /**
   * 列出可见任务（新→旧，上限 50）。可见性谓词 FILTER 而非抛错——列表不因他人
   * 或跨组织的任务存在而失败，也不会回传不可访问任务的任何字段。
   */
  async listTasks(actor: ActorContext): Promise<readonly WritingTaskView[]> {
    this.requireActor(actor);
    const tasks: WritingTaskRecord[] = [];
    for (const [, record] of this.tasks().entries()) {
      if (!this.canAccess(actor, record.owner)) continue;
      tasks.push(record);
    }
    return tasks
      .sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 50)
      .map((record) => this.toTaskView(record));
  }

  /** 任务成功收尾：写入结果回执（recordId 或 draftId+revision），状态置 succeeded。 */
  async markTaskSucceeded(
    actor: ActorContext,
    taskId: string,
    result: { readonly recordId?: string; readonly draftId?: string; readonly revision?: number },
  ): Promise<WritingTaskView> {
    return this.patchTask(actor, taskId, (record) => ({
      ...record,
      status: 'succeeded',
      ...(result.recordId === undefined ? {} : { resultRecordId: result.recordId }),
      ...(result.draftId === undefined ? {} : { resultDraftId: result.draftId }),
      ...(result.revision === undefined ? {} : { resultRevision: result.revision }),
      finishedAt: this.now(),
    }));
  }

  /**
   * 任务失败收尾：保留全部输入（快照仍在记录上）与错误码/文案，页面据此标红并
   * 提供「一键重试」——失败不删除任务，也不清空用户已填内容。
   */
  async markTaskFailed(actor: ActorContext, taskId: string, code: string, message: string): Promise<WritingTaskView> {
    return this.patchTask(actor, taskId, (record) => ({
      ...record,
      status: 'failed',
      errorCode: code.slice(0, 128) || 'ow/failed',
      errorMessage: message.slice(0, 2_000) || '生成失败。',
      finishedAt: this.now(),
    }));
  }

  /** 任务取消收尾（用户点「停止」）：输入保留，可重新发起。 */
  async markTaskCancelled(actor: ActorContext, taskId: string): Promise<WritingTaskView> {
    return this.patchTask(actor, taskId, (record) => ({ ...record, status: 'cancelled', finishedAt: this.now() }));
  }

  private async patchTask(
    actor: ActorContext,
    taskId: string,
    patch: (record: WritingTaskRecord) => WritingTaskRecord,
  ): Promise<WritingTaskView> {
    this.requireActor(actor);
    const record = this.tasks().get(taskKey(taskId));
    if (record === undefined) throw new OfficialWritingError('ow/task-not-found', '生成任务不存在。');
    this.assertCanAccess(actor, record.owner);
    const next = writingTaskRecordSchema.parse({ ...patch(record), updatedAt: this.now() });
    await this.tasks().put(taskKey(taskId), next);
    return this.toTaskView(next);
  }

  private toTaskView(record: WritingTaskRecord): WritingTaskView {
    return {
      id: record.id,
      kind: record.kind,
      status: record.status,
      label: record.label,
      ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
      ...(record.outlineId === undefined ? {} : { outlineId: record.outlineId }),
      ...(record.citations === undefined ? {} : { citations: record.citations }),
      ...(record.materialInstruction === undefined ? {} : { materialInstruction: record.materialInstruction }),
      ...(record.subjectDetail === undefined ? {} : { subjectDetail: record.subjectDetail }),
      ...(record.imitateInstruction === undefined ? {} : { imitateInstruction: record.imitateInstruction }),
      ...(record.draftId === undefined ? {} : { draftId: record.draftId }),
      ...(record.expectedRevision === undefined ? {} : { expectedRevision: record.expectedRevision }),
      ...(record.direction === undefined ? {} : { direction: record.direction }),
      ...(record.sourceText === undefined ? {} : { sourceText: record.sourceText }),
      ...(record.sourceWarnings === undefined ? {} : { sourceWarnings: record.sourceWarnings }),
      ...(record.docType === undefined ? {} : { docType: record.docType }),
      ...(record.recordId === undefined ? {} : { recordId: record.recordId }),
      ...(record.thinking === true ? { thinking: true } : {}),
      ...(record.resultRecordId === undefined ? {} : { resultRecordId: record.resultRecordId }),
      ...(record.resultDraftId === undefined ? {} : { resultDraftId: record.resultDraftId }),
      ...(record.resultRevision === undefined ? {} : { resultRevision: record.resultRevision }),
      ...(record.errorCode === undefined ? {} : { errorCode: record.errorCode }),
      ...(record.errorMessage === undefined ? {} : { errorMessage: record.errorMessage }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(record.finishedAt === undefined ? {} : { finishedAt: record.finishedAt }),
    };
  }

  // ---- internals -----------------------------------------------------------

  private sessions() {
    return this.domain.table('sessions');
  }

  private outlines() {
    return this.domain.table('outlines');
  }

  private drafts() {
    return this.domain.table('drafts');
  }

  private citations() {
    return this.domain.table('citations');
  }

  private records() {
    return this.domain.table('records');
  }

  private inputs() {
    return this.domain.table('inputs');
  }

  private tasks() {
    return this.domain.table('tasks');
  }

  /** 快照键：会话快照按会话 id；空白页按组织 + 主体（服务端派生，不接受调用方键）。 */
  private inputSnapshotKey(actor: ActorContext, sessionId: string | undefined): string {
    return sessionId === undefined ? blankInputKey(actor.organizationId, actor.principalId) : inputKey(sessionId);
  }

  /**
   * 单人模式 owner 锚点（母方案 §5 存量兼容，knowledge 同款推导）：从存量
   * 会话记录确定性推导——已有多条记录取最常见 owner（governed 时期数据沿用
   * 现存值）；空库（首次 single-user 启动）取固定 `local-owner`/`local`。
   * 免持久化：同 Profile 下记录集不变则推导结果确定。
   */
  singleUserAnchor(): { organizationId: string; principalId: string } {
    const counts = new Map<string, { organizationId: string; principalId: string; count: number }>();
    for (const [, record] of this.sessions().entries()) {
      const key = `${record.owner.organizationId}\u0000${record.owner.ownerPrincipalId}`;
      const current = counts.get(key) ?? { organizationId: record.owner.organizationId, principalId: record.owner.ownerPrincipalId, count: 0 };
      current.count += 1;
      counts.set(key, current);
    }
    let best: { organizationId: string; principalId: string; count: number } | undefined;
    for (const candidate of counts.values()) {
      if (best === undefined || candidate.count > best.count) best = candidate;
    }
    return best
      ? { organizationId: best.organizationId, principalId: best.principalId }
      : { organizationId: SINGLE_USER_ORGANIZATION_ID, principalId: SINGLE_USER_PRINCIPAL_ID };
  }

  private now(): string {
    return new Date().toISOString();
  }

  /** Structural actor guard: a forged client/model context fails loud (governance code). */
  private requireActor(actor: ActorContext): void {
    assertActorContext(actor);
  }

  /** Organization / principal isolation (FILTER variant for enumerations). */
  private canAccess(actor: ActorContext, owner: ResourceOwner): boolean {
    if (actor.organizationId !== owner.organizationId) return false;
    if (owner.scope === 'personal' && actor.principalId !== owner.ownerPrincipalId) return false;
    return true;
  }

  /** Organization / principal isolation (LOUD variant for direct access). */
  private assertCanAccess(actor: ActorContext, owner: ResourceOwner): void {
    if (actor.organizationId !== owner.organizationId) {
      throw new OfficialWritingError('ow/unauthorized', '跨组织访问被拒绝。', { requiredOrganizationId: owner.organizationId });
    }
    if (owner.scope === 'personal' && actor.principalId !== owner.ownerPrincipalId) {
      throw new OfficialWritingError('ow/unauthorized', '该对象为个人范围，仅属主主体可访问。');
    }
  }

  private requireRecord<K extends string, V>(
    table: { get(key: K): V | undefined },
    key: K,
    code: 'ow/session-not-found' | 'ow/outline-not-found' | 'ow/draft-not-found' | 'ow/record-not-found',
    message: string,
  ): V {
    const record = table.get(key);
    if (record === undefined) throw new OfficialWritingError(code, message);
    return record;
  }

  private async requireSession(actor: ActorContext, sessionId: string): Promise<WritingSessionRecord> {
    const record = this.requireActiveSession(sessionId);
    this.assertCanAccess(actor, record.owner);
    return record;
  }

  /** Session record by key; missing or ARCHIVED → `ow/session-not-found` (archived sessions are masked, not served). */
  private requireActiveSession(sessionId: string): WritingSessionRecord {
    const record = this.requireRecord(this.sessions(), sessionKey(sessionId), 'ow/session-not-found', '写作会话不存在。');
    if (record.archivedAt !== undefined) {
      throw new OfficialWritingError('ow/session-not-found', '写作会话不存在。');
    }
    return record;
  }

  private requireHead(draftId: string): DraftHead {
    const head = this.draftHeads().get(draftId);
    if (!head) throw new OfficialWritingError('ow/draft-not-found', '草稿不存在。');
    return head;
  }

  /** Append-only defense: a revision key, once written, can never be written again. */
  private async assertDraftRevisionFree(draftId: string, revision: number): Promise<void> {
    if (this.drafts().get(draftKey(draftId, revision)) !== undefined) {
      throw new OfficialWritingError('ow/revision-exists', `草稿修订已存在，只追加不改写：${draftId}@r${revision}。`, {
        draftId,
        revision,
      });
    }
  }

  private async assertKeyFree(table: { get(key: string): unknown }, key: string, message: string): Promise<void> {
    if (table.get(key) !== undefined) throw new OfficialWritingError('ow/id-exists', message);
  }

  private nextDraftNumber(sessionId: string): number {
    let max = 0;
    for (const head of this.draftHeads().values()) {
      if (head.sessionId === sessionId && head.number > max) max = head.number;
    }
    return max + 1;
  }

  private draftHeads(): Map<string, DraftHead> {
    if (!this.headsCache) {
      const heads = new Map<string, DraftHead>();
      for (const [, record] of this.drafts().entries()) {
        const head = heads.get(record.id);
        if (!head || record.revision > head.latestRevision) {
          heads.set(record.id, {
            draftId: record.id,
            sessionId: record.sessionId,
            number: record.number,
            latestRevision: record.revision,
            owner: record.owner,
            ...(record.optimizedFrom === undefined ? {} : { optimizedFrom: record.optimizedFrom }),
          });
        }
      }
      this.headsCache = heads;
    }
    return this.headsCache;
  }

  private touchHead(record: DraftRecord): void {
    this.draftHeads().set(record.id, {
      draftId: record.id,
      sessionId: record.sessionId,
      number: record.number,
      latestRevision: record.revision,
      owner: record.owner,
      ...(record.optimizedFrom === undefined ? {} : { optimizedFrom: record.optimizedFrom }),
    });
  }

  /** Materialize one CitationBinding per citation entering a draft revision (append-only). */
  private async writeBindings(record: DraftRecord, citations: readonly KbCitationInput[]): Promise<void> {
    for (const citation of citations) {
      const binding = createCitationBinding({
        sessionId: record.sessionId,
        draftId: record.id,
        draftRevision: record.revision,
        citation,
        now: record.createdAt,
      });
      await this.assertKeyFree(this.citations(), citationKey(binding.id), '引用绑定 ID 冲突。');
      const bindingRecord: CitationBindingRecord = { ...binding, owner: { ...record.owner } };
      await this.citations().put(citationKey(binding.id), bindingRecord);
    }
  }

  /** Bind a draft as the session's current draft (metadata pointer rewrite; docType/subject/owner immutable). */
  private async bindCurrentDraft(sessionId: string, draftId: string): Promise<void> {
    const record = this.requireRecord(this.sessions(), sessionKey(sessionId), 'ow/session-not-found', '写作会话不存在。');
    const updated: WritingSessionRecord = { ...record, currentDraftId: draftId, updatedAt: this.now() };
    await this.sessions().put(sessionKey(sessionId), updated);
  }

  private toDraftRecord(draft: Draft, owner: ResourceOwner): DraftRecord {
    return {
      id: draft.id,
      sessionId: draft.sessionId,
      number: draft.number,
      revision: draft.revision,
      content: draft.content,
      citations: draft.citations.map((citation) => ({ ...citation })),
      normReport: draft.normReport ? this.toNormReportRecord(draft.normReport) : undefined,
      ...(draft.optimizedFrom === undefined ? {} : { optimizedFrom: draft.optimizedFrom }),
      owner: { ...owner },
      createdAt: draft.createdAt,
    };
  }

  private toOutlineRecord(outline: Outline, owner: ResourceOwner, createdAt: string): OutlineRecord {
    return {
      id: outline.id,
      sessionId: outline.sessionId,
      revision: outline.revision,
      sections: outline.sections.map((section) => ({ title: section.title, points: [...section.points] })),
      owner: { ...owner },
      createdAt,
    };
  }

  private toNormReportRecord(report: NormReport): NonNullable<DraftRecord['normReport']> {
    return {
      draftId: report.draftId,
      draftRevision: report.draftRevision,
      issues: report.issues.map((issue) => ({
        rule: issue.rule,
        severity: issue.severity,
        message: issue.message,
        location: issue.location
          ? {
              blockId: issue.location.blockId,
              paragraph: issue.location.paragraph,
              range: issue.location.range ? [issue.location.range[0], issue.location.range[1]] : undefined,
            }
          : undefined,
        fixable: issue.fixable,
      })),
      summary: { ...report.summary },
    };
  }

  private toSessionDto(record: WritingSessionRecord): WritingSession {
    return { ...record, owner: { ...record.owner } };
  }

  private toInputSnapshotView(record: SessionInputRecord): SessionInputSnapshotView {
    return {
      ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
      docType: record.docType,
      subject: record.subject,
      outlineEditing: record.outlineEditing,
      sections: record.sections.map((section) => ({ title: section.title, points: section.points })),
      materialInstruction: record.materialInstruction,
      ...(record.subjectDetail === undefined ? {} : { subjectDetail: record.subjectDetail }),
      ...(record.imitateInstruction === undefined ? {} : { imitateInstruction: record.imitateInstruction }),
      selectedMaterials: record.selectedMaterials.map((citation) => ({ ...citation })),
      materialSource: record.materialSource,
      materialKbId: record.materialKbId,
      materialKbIds: materialKbIdsOf(record),
      materialQuery: record.materialQuery,
      optimizeDirection: record.optimizeDirection,
      ...(record.thinking === true ? { thinking: true } : {}),
      updatedAt: record.updatedAt,
    };
  }

  private toOutlineDto(record: OutlineRecord): Outline {
    return {
      id: record.id,
      sessionId: record.sessionId,
      revision: record.revision,
      sections: record.sections.map((section) => ({ title: section.title, points: [...section.points] })),
    };
  }

  private toDraftDto(record: DraftRecord): Draft {
    const dto: Draft = {
      id: record.id,
      sessionId: record.sessionId,
      number: record.number,
      revision: record.revision,
      // 2026-11-16：读取投影剥离引用标记——存量修订（写入层规范化前落库的）在
      // 展示/复制/人工编辑/导出全部读到无标记正文；存储保持只增不改。
      content: stripCitationMarks(record.content),
      citations: record.citations.map((citation) => ({ ...citation })),
      normReport: record.normReport ? this.toNormReportDto(record.normReport) : undefined,
      createdAt: record.createdAt,
    };
    return record.optimizedFrom === undefined ? dto : { ...dto, optimizedFrom: record.optimizedFrom };
  }

  private toNormReportDto(report: NonNullable<DraftRecord['normReport']>): NormReport {
    return {
      draftId: report.draftId,
      draftRevision: report.draftRevision,
      issues: report.issues.map((issue) => ({
        rule: issue.rule,
        severity: issue.severity,
        message: issue.message,
        location: issue.location
          ? { blockId: issue.location.blockId, paragraph: issue.location.paragraph, range: issue.location.range ? [...issue.location.range] : undefined }
          : undefined,
        fixable: issue.fixable,
      })),
      summary: { ...report.summary },
    };
  }

  private toBindingDto(record: CitationBindingRecord): CitationBinding {
    return {
      id: record.id,
      sessionId: record.sessionId,
      draftId: record.draftId,
      draftRevision: record.draftRevision,
      citation: { ...record.citation },
      boundAt: record.boundAt,
    };
  }
}
