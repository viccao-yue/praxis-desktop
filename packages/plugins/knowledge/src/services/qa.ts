/**
 * Q/A session + answer assembly service (D17 / P1-13, KB-05).
 *
 * Sessions carry ONLY live isolation/ownership metadata (organizationId +
 * principalId are established server-side from the actor; no message content
 * — the message source of truth is the Harness session log, storage/domain.ts).
 *
 * `ask` session resolution, three states (issue-006):
 *   1. explicit `sessionId` → the record must exist AND match kb + org +
 *      principal, otherwise `KB_SESSION_NOT_FOUND`;
 *   2. omitted AND `actor.sessionId` present → a DETERMINISTIC id
 *      `auto:${kbId}:${actor.sessionId}` get-or-created, so every ask from the
 *      same page session lands in the same conversation without pre-building
 *      one (contract §ask). The page Remote derives a stable
 *      `page:${orgId}:${principalId}` sessionId server-side (remote actor());
 *      the get-or-create below trusts id uniqueness instead of re-checking
 *      ownership, so that derivation MUST embed org + principal — it does;
 *   3. omitted AND no `actor.sessionId` → a fresh temporary session per call
 *      (external MCP callers without a session concept).
 *
 * `assembleAnswer` is the 0.1 retrieval-assembly semantic: the service does
 * NOT generate answer text — `context` is the numbered, citable context block
 * and the caller's model writes the answer.
 */
import { randomUUID } from 'node:crypto';
import type { KvTable } from '@deepseek-ai/dsh-storage-domain';
import type { ActorContext } from 'workdsh-contracts';
import type { KbAnswer, KbCitation, KbSession } from 'workdsh-contracts/knowledge';
import { assertActorContext, KbError } from '../domain/values.js';
import { sessionKey, type KbSessionRecord, type KnowledgeBaseRecord } from '../storage/domain.js';

export interface QaServiceDeps {
  readonly sessions: KvTable<string, KbSessionRecord>;
  /** Injectable clock (ms); tests fix it. */
  readonly now?: () => number;
}

export class QaService {
  constructor(private readonly deps: QaServiceDeps) {}

  /** Explicit session creation (`knowledge.createSession`, `use` action upstream). */
  async createSession(actor: ActorContext, base: KnowledgeBaseRecord, title?: string): Promise<KbSession> {
    assertActorContext(actor);
    const clean = (title ?? base.title).trim();
    if (!clean || clean.length > 256 || /[\u0000-\u001f]/.test(clean)) {
      throw new KbError('KB_NAME_INVALID', '会话标题不合法。');
    }
    const record = await this.putNewSession(actor, base, randomUUID(), clean);
    return this.toSession(record);
  }

  /** The actor's sessions for one kb, newest activity first, id as the stability key. */
  async listSessions(actor: ActorContext, kbId: string): Promise<readonly KbSession[]> {
    assertActorContext(actor);
    const records = [...this.deps.sessions.entries()]
      .map(([, record]) => record)
      .filter((record) => record.kbId === kbId && record.organizationId === actor.organizationId && record.principalId === actor.principalId)
      .sort((left, right) => right.lastMessageAt.localeCompare(left.lastMessageAt) || left.id.localeCompare(right.id));
    return records.map((record) => this.toSession(record));
  }

  /**
   * Resolve (and possibly create) the session for one `ask`, per the module
   * doc's three states. Returns the RECORD (the manager only needs the id to
   * stamp the answer and touch the activity timestamp).
   */
  async resolveSession(actor: ActorContext, base: KnowledgeBaseRecord, sessionId?: string): Promise<KbSessionRecord> {
    assertActorContext(actor);
    if (sessionId !== undefined) {
      const record = this.deps.sessions.get(sessionKey(sessionId));
      if (!record || record.kbId !== base.id || record.organizationId !== actor.organizationId || record.principalId !== actor.principalId) {
        throw new KbError('KB_SESSION_NOT_FOUND', '会话不存在或不属于当前主体。');
      }
      return record;
    }
    if (actor.sessionId !== undefined) {
      // Deterministic get-or-create WITHOUT an ownership re-check: the id is
      // globally unique, and every caller-side derivation (e.g. the page
      // Remote's `page:${orgId}:${principalId}`) embeds the actor scope, so a
      // hit can only be this actor's own session.
      const id = `auto:${base.id}:${actor.sessionId}`;
      const existing = this.deps.sessions.get(sessionKey(id));
      if (existing) return existing;
      return this.putNewSession(actor, base, id, base.title);
    }
    // No session concept on the caller side: a fresh temporary session per ask.
    return this.putNewSession(actor, base, randomUUID(), base.title);
  }

  /** Activity timestamp bump; a concurrently removed session is tolerated silently. */
  async touchSession(sessionId: string): Promise<void> {
    const record = this.deps.sessions.get(sessionKey(sessionId));
    if (!record) return;
    await this.deps.sessions.put(sessionKey(sessionId), { ...record, lastMessageAt: new Date((this.deps.now ?? Date.now)()).toISOString() });
  }

  /**
   * The 0.1 answer shape: numbered `name · location` headers over excerpts,
   * blank-line separated — citable context the caller's model renders into an
   * answer with `[n]` references.
   *
   * `numbering`（v14）：可选编号注入——第 ordinal 条（1 起）引用使用的编号，由
   * 工具层的轮次级注册表按 chunkKey 分配/复用（会话轮次内全局编号），使 context
   * 的 [n] 与 `presentationMeta.sources[].index` 同号；省略时保持 per-call
   * 1..n（页面 Remote / 外部 MCP 调用方语义不变）。
   */
  assembleAnswer(
    question: string,
    citations: readonly KbCitation[],
    sessionId: string,
    numbering?: (citation: KbCitation, ordinal: number) => number,
  ): KbAnswer {
    const context = citations
      .map((citation, index) => {
        const label = numbering ? numbering(citation, index + 1) : index + 1;
        return `[${label}] ${citation.name}${citation.location ? ` · ${citation.location}` : ''}\n${citation.excerpt}`;
      })
      .join('\n\n');
    return { question, context, citations, sessionId };
  }

  private async putNewSession(actor: ActorContext, base: KnowledgeBaseRecord, id: string, title: string): Promise<KbSessionRecord> {
    const now = new Date((this.deps.now ?? Date.now)()).toISOString();
    const record: KbSessionRecord = {
      id,
      kbId: base.id,
      organizationId: actor.organizationId,
      principalId: actor.principalId,
      title,
      createdAt: now,
      lastMessageAt: now,
    };
    await this.deps.sessions.put(sessionKey(id), record);
    return record;
  }

  private toSession(record: KbSessionRecord): KbSession {
    return {
      id: record.id,
      kbId: record.kbId,
      organizationId: record.organizationId,
      principalId: record.principalId,
      title: record.title,
      createdAt: record.createdAt,
      lastMessageAt: record.lastMessageAt,
    };
  }
}
