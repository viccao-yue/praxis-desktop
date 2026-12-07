/**
 * Storage layout for the official-writing plugin (OW-05, issue-005; plan §6).
 *
 * ONE domain, `workdsh_official_writing`, `per-record` layout: draft content is
 * the large and growing part (every revision is a full document), so each record
 * is stored as its own document instead of rewriting the whole unit on every
 * append (the knowledge plugin's `workdsh_knowledge_docs` precedent). Sessions
 * / outlines / citations are small records and share the layout — one domain,
 * one version line.
 *
 * Records are AUTHORITATIVE user data (drafts and bindings are not rebuildable),
 * so `invalidRecords` stays at the rejecting default: a stored record that fails
 * its schema fails the open loudly instead of being silently dropped.
 *
 * Domain and table names must match `UNIT_NAME_RE` (`/^[a-z][a-z0-9_]*$/`),
 * which forbids `-`. `defineDomain` rejects a bad name at module load.
 *
 * Governance seam: every record carries `owner` (the `ResourceOwner` triple) so
 * the service can enforce organization / principal isolation without joining
 * through the session. The KV facility has no access control — EVERY reader is
 * a `WritingStore` path that (a) received a Host-resolved `ActorContext`,
 * (b) rejects cross-organization access loudly, and (c) rejects other
 * principals on `personal`-scope records. Per-action grant checks land with
 * issue-008/009 and reuse the same owner records.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';

/** ISO-like timestamp string; the service writes `new Date().toISOString()`. */
export const iso = z.string().min(1);
/** Bounded identifier / free-text field. */
export const bounded = z.string().min(1).max(512);

/**
 * Local replication of the governance `assertResourceOwner` semantics (the
 * knowledge plugin precedent): a `project`-scope owner must carry its
 * `projectId`, and no other scope may carry one. The service only writes
 * `personal` owners derived from the actor, so a bypassing record must fail at
 * the persistence boundary, not at first read.
 */
export const resourceOwnerSchema = z
  .object({
    organizationId: bounded,
    ownerPrincipalId: bounded,
    scope: z.enum(['personal', 'organization', 'project']),
    projectId: bounded.optional(),
  })
  .superRefine((owner, ctx) => {
    if (owner.scope === 'project' && !owner.projectId) {
      ctx.addIssue({ code: 'custom', message: 'project scope 必须携带 projectId。' });
    }
    if (owner.scope !== 'project' && owner.projectId !== undefined) {
      ctx.addIssue({ code: 'custom', message: '仅 project scope 允许携带 projectId。' });
    }
  });

/** Stored `KbCitation` (knowledge contract shape; the score's regime is the KB's concern). */
export const citationSchema = z.object({
  documentId: bounded,
  assetId: bounded,
  revisionId: bounded,
  chunkId: bounded,
  // Content fields follow the DOMAIN validation (validateCitation: non-empty string,
  // no length cap — KB document names are outside this plugin's control). A storage-side
  // cap here would let a valid-at-write record fail the OPEN boundary (invalidRecords
  // rejects) and take the whole domain down on restart.
  name: z.string().min(1),
  location: z.string().optional(),
  excerpt: z.string(),
  score: z.number().finite().nonnegative(),
  /** 材料角色（2026-11-04 双模式）：optional 兼容旧记录；缺省/非法按 cite 消费。 */
  role: z.enum(['cite', 'imitate']).optional(),
});

export type StoredCitation = z.infer<typeof citationSchema>;

/**
 * Stored normalization report, embedded on the draft revision it belongs to.
 * Structural invariants (plan §7「报告与草稿修订绑定」): the report's
 * `draftId`/`draftRevision` must equal the owning draft revision's identity —
 * a stale report can never masquerade as the current state; and `summary`
 * must equal the severity counts of `issues` (the service derives it, the
 * schema rejects a bypassing record).
 */
export const normReportSchema = z
  .object({
    draftId: bounded,
    draftRevision: z.number().int().positive(),
    issues: z.array(
      z.object({
        rule: bounded,
        severity: z.enum(['info', 'warn', 'error']),
        message: z.string().min(1),
        location: z
          .object({
            blockId: z.string().min(1).optional(),
            paragraph: z.number().int().nonnegative().optional(),
            range: z.tuple([z.number().finite(), z.number().finite()]).optional(),
          })
          .optional(),
        fixable: z.boolean(),
      }),
    ),
    summary: z.object({ errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(), infos: z.number().int().nonnegative() }),
  })
  .superRefine((report, ctx) => {
    const counted = { errors: 0, warnings: 0, infos: 0 };
    for (const issue of report.issues) {
      if (issue.severity === 'error') counted.errors += 1;
      else if (issue.severity === 'warn') counted.warnings += 1;
      else counted.infos += 1;
    }
    if (report.summary.errors !== counted.errors || report.summary.warnings !== counted.warnings || report.summary.infos !== counted.infos) {
      ctx.addIssue({ code: 'custom', message: 'summary 必须等于 issues 按 severity 的计数（现算派生）。' });
    }
  });

/** Persisted writing session; a superset of the public `WritingSession` DTO (owner is the DTO's own field). */
export const writingSessionRecordSchema = z.object({
  id: bounded,
  docType: bounded,
  subject: z.string().min(1).max(256),
  owner: resourceOwnerSchema,
  currentDraftId: bounded.optional(),
  createdAt: iso,
  updatedAt: iso,
  /** Archive semantics (2026-10-27): deletion = archivedAt stamp; records and history stay on the medium. */
  archivedAt: iso.optional(),
});

export type WritingSessionRecord = z.infer<typeof writingSessionRecordSchema>;

/** Persisted outline; a superset of the public `Outline` DTO (`owner`/`createdAt` are record-only). */
export const outlineRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  revision: z.number().int().positive(),
  sections: z
    .array(z.object({ title: z.string().min(1), points: z.array(z.string().min(1)) }))
    .min(1),
  owner: resourceOwnerSchema,
  createdAt: iso,
  /** Single-copy semantics: saving a new outline archives the session's previous active ones. */
  archivedAt: iso.optional(),
});

export type OutlineRecord = z.infer<typeof outlineRecordSchema>;

/**
 * Persisted DRAFT REVISION. One record per (draftId, revision) — records are
 * immutable after write (append-only revisions); the head pointer is derived
 * in memory by the store, never stored as a second truth source.
 */
export const draftRecordSchema = z
  .object({
    id: bounded,
    sessionId: bounded,
    number: z.number().int().positive(),
    revision: z.number().int().positive(),
    content: z.string().min(1),
    citations: z.array(citationSchema),
    normReport: normReportSchema.optional(),
    optimizedFrom: z.number().int().positive().optional(),
    owner: resourceOwnerSchema,
    createdAt: iso,
  })
  .superRefine((record, ctx) => {
    if (record.normReport !== undefined) {
      if (record.normReport.draftId !== record.id || record.normReport.draftRevision !== record.revision) {
        ctx.addIssue({ code: 'custom', message: 'normReport 必须与所属草稿修订绑定（draftId/draftRevision 一致）。' });
      }
    }
  });

export type DraftRecord = z.infer<typeof draftRecordSchema>;

/** Persisted citation binding (append-only; the addressed draft revision must exist — enforced by the store). */
export const citationBindingRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  draftId: bounded,
  draftRevision: z.number().int().positive(),
  citation: citationSchema,
  owner: resourceOwnerSchema,
  boundAt: iso,
});

export type CitationBindingRecord = z.infer<typeof citationBindingRecordSchema>;

/** 检查结果条目（与 domain/record.ts 的 WritingCheckIssue 同形；schema 侧复检）。 */
export const checkIssueSchema = z.object({
  rule: bounded,
  severity: z.enum(['info', 'warn', 'error']),
  message: z.string().min(1),
  fixable: z.boolean(),
});

/**
 * Persisted page-channel record (公文记录，2026-10-27 第四轮需求④)：改写/检查结果
 * 落库供「公文记录」工作区回看。kind 与结果载荷强对应（schema 拒绝半成品与错挂）；
 * owner 由存储层从 actor 派生，调用方不可伪造。
 */
export const writingRecordSchema = z
  .object({
    id: bounded,
    kind: z.enum(['rewrite', 'check']),
    subject: z.string().min(1).max(256),
    docType: bounded.optional(),
    direction: z.string().min(1).max(512).optional(),
    rewriteResult: z.object({ content: z.string().min(1) }).optional(),
    // 原始输入正文（2026-10-27 第八轮需求②，可选）：旧记录无此字段；与草稿正文同形不限长。
    sourceContent: z.string().min(1).optional(),
    checkResult: z
      .object({
        issues: z.array(checkIssueSchema),
        summary: z.object({
          errors: z.number().int().nonnegative(),
          warnings: z.number().int().nonnegative(),
          infos: z.number().int().nonnegative(),
        }),
        docTypeNotice: z.string().min(1).optional(),
        review: z.string().min(1),
      })
      .optional(),
    warnings: z.array(z.string()),
    owner: resourceOwnerSchema,
    createdAt: iso,
    // 删除 = 归档（2026-10-27 第九轮需求⑧）：加性可选字段，旧记录无此字段；与
    // sessions 表的 archiveSession 同款语义（stamp on the medium，不物理删）。
    archivedAt: iso.optional(),
  })
  .superRefine((record, ctx) => {
    if (record.kind === 'rewrite') {
      if (record.rewriteResult === undefined || record.checkResult !== undefined) {
        ctx.addIssue({ code: 'custom', message: 'rewrite 记录必须携带 rewriteResult 且不得携带 checkResult。' });
      }
      return;
    }
    if (record.checkResult === undefined || record.rewriteResult !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'check 记录必须携带 checkResult 且不得携带 rewriteResult。' });
    }
  });

export type WritingRecordRecord = z.infer<typeof writingRecordSchema>;

/**
 * 页面输入快照（2026-11-02 第九轮：用户输入实时保存）。公文写作页用户手填内容
 * （文种/主题、提纲编辑态、材料引用说明、已选材料、检索条件、优化方向）的自动
 * 保存副本，按「会话」或「空白页」各存一份。
 *
 * 刻意与 `outlineRecordSchema` 分开：提纲是已保存的正式对象（标题/要点必须非
 * 空），本表存的是编辑中途态——用户敲下第一个字之前标题就是空的，复用提纲
 * schema 会让自动保存必然失败。字段一律有长度上限，防止无界写入。
 */
export const inputSectionDraftSchema = z.object({
  title: z.string().max(200),
  points: z.string().max(20_000),
});

export const sessionInputRecordSchema = z.object({
  /** 快照键（会话键或空白页键）：读取只按 key 命中，从不解回业务字段。 */
  id: bounded,
  /** 会话快照携带其会话；空白页快照（未绑定会话）缺省。 */
  sessionId: z.string().min(1).max(512).optional(),
  docType: z.string().max(128),
  subject: z.string().max(256),
  outlineEditing: z.boolean(),
  sections: z.array(inputSectionDraftSchema).max(64),
  materialInstruction: z.string().max(4_000),
  /** 详细内容（事由，2026-11-04）：主题装不下的完整背景说明；optional 兼容旧快照。 */
  subjectDetail: z.string().max(2_000).optional(),
  /** 仿写说明（2026-11-04 双模式）：作用于 role=imitate 范文材料；optional 兼容旧快照。 */
  imitateInstruction: z.string().max(4_000).optional(),
  selectedMaterials: z.array(citationSchema).max(64),
  materialSource: z.enum(['knowledge', 'library']),
  materialKbId: z.string().max(512),
  materialQuery: z.string().max(512),
  optimizeDirection: z.string().max(512),
  /** 深度思考开关（2026-11-03 耗时优化）：optional 兼容旧快照记录（缺省=关）。 */
  thinking: z.boolean().optional(),
  owner: resourceOwnerSchema,
  updatedAt: iso,
});

export type SessionInputRecord = z.infer<typeof sessionInputRecordSchema>;

/**
 * 模型生成任务（2026-11-02 第十轮：生成中切换/退出不丢结果）。
 *
 * 任务事实属于服务端：页面只做投影与轮询，浏览器关闭/刷新不再中断生成。
 * 本表只持有「任务状态 + 输入快照 + 结果回执」，实际结果仍写入既有对象
 * （草稿修订走 `drafts`，改写/检查走 `records`）——不构成第二套业务真源。
 *
 * 输入字段按 `kind` 强对应并由 superRefine 校验（半成品/错挂直接拒绝落库）；
 * 改写/检查存**已解析正文** `sourceText`，不存上传原始字节（20 MiB docx 不入库）。
 */
export const writingTaskRecordSchema = z
  .object({
    id: bounded,
    kind: z.enum(['compose', 'optimize', 'rewrite', 'check']),
    status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
    /** 页面展示用标签（生成初稿 / 优化方向 / 改写方向 / 文种名）。 */
    label: z.string().min(1).max(512),
    /** 写作任务（compose/optimize）绑定的会话；改写/检查无会话。 */
    sessionId: z.string().min(1).max(512).optional(),
    // ---- compose 输入 ----
    outlineId: z.string().min(1).max(512).optional(),
    citations: z.array(citationSchema).max(64).optional(),
    materialInstruction: z.string().max(4_000).optional(),
    /** 详细内容（事由，2026-11-04）：optional 兼容旧任务记录。 */
    subjectDetail: z.string().max(2_000).optional(),
    /** 仿写说明（2026-11-04 双模式）：optional 兼容旧任务记录。 */
    imitateInstruction: z.string().max(4_000).optional(),
    // ---- optimize 输入 ----
    draftId: z.string().min(1).max(512).optional(),
    expectedRevision: z.number().int().positive().optional(),
    direction: z.string().min(1).max(512).optional(),
    // ---- rewrite / check 输入（已解析正文；重跑时原地更新原记录） ----
    sourceText: z.string().min(1).optional(),
    /** docx 解析告警（转换丢样式等）：成功后随记录一起落库，不因任务化丢失。 */
    sourceWarnings: z.array(z.string()).max(32).optional(),
    docType: bounded.optional(),
    recordId: bounded.optional(),
    /** 深度思考开关（2026-11-03 耗时优化）：optional 兼容旧任务记录（缺省=关）。 */
    thinking: z.boolean().optional(),
    // ---- 结果回执 ----
    resultRecordId: bounded.optional(),
    resultDraftId: bounded.optional(),
    resultRevision: z.number().int().positive().optional(),
    // ---- 失败信息（失败时保留输入，页面可一键重试） ----
    errorCode: z.string().min(1).max(128).optional(),
    errorMessage: z.string().min(1).max(2_000).optional(),
    owner: resourceOwnerSchema,
    createdAt: iso,
    updatedAt: iso,
    finishedAt: iso.optional(),
  })
  .superRefine((task, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (task.kind === 'compose') {
      if (task.sessionId === undefined || task.outlineId === undefined) fail('compose 任务必须携带 sessionId 与 outlineId。');
      if (task.sourceText !== undefined || task.draftId !== undefined) fail('compose 任务不得携带 rewrite/optimize 输入。');
    } else if (task.kind === 'optimize') {
      if (task.sessionId === undefined || task.draftId === undefined || task.expectedRevision === undefined || task.direction === undefined) {
        fail('optimize 任务必须携带 sessionId/draftId/expectedRevision/direction。');
      }
      if (task.sourceText !== undefined) fail('optimize 任务不得携带 sourceText。');
    } else {
      if (task.sourceText === undefined) fail('rewrite/check 任务必须携带 sourceText。');
      if (task.kind === 'rewrite' && task.direction === undefined) fail('rewrite 任务必须携带 direction。');
      if (task.sessionId !== undefined || task.outlineId !== undefined) fail('rewrite/check 任务不得携带写作会话输入。');
    }
    if (task.status === 'succeeded' && task.finishedAt === undefined) fail('succeeded 任务必须带 finishedAt。');
    if (task.status === 'failed' && (task.errorCode === undefined || task.errorMessage === undefined)) {
      fail('failed 任务必须携带 errorCode 与 errorMessage。');
    }
  });

export type WritingTaskRecord = z.infer<typeof writingTaskRecordSchema>;

export const officialWritingDomainSpec = defineDomain({
  name: 'workdsh_official_writing',
  version: 1,
  layout: 'per-record',
  tables: {
    sessions: domainTable<string, WritingSessionRecord>(writingSessionRecordSchema),
    outlines: domainTable<string, OutlineRecord>(outlineRecordSchema),
    drafts: domainTable<string, DraftRecord>(draftRecordSchema),
    citations: domainTable<string, CitationBindingRecord>(citationBindingRecordSchema),
    // 公文记录（2026-10-27 第四轮需求④）：加性新增表，版本线不变（per-record 后端
    // 按 <unit>/<table>/<key>.json 存储，既有表数据与版本均不受影响）。
    records: domainTable<string, WritingRecordRecord>(writingRecordSchema),
    // 页面输入快照（2026-11-02 第九轮需求）：同样是加性新增表，版本线不变。
    inputs: domainTable<string, SessionInputRecord>(sessionInputRecordSchema),
    // 模型生成任务（2026-11-02 第十轮需求）：同样是加性新增表，版本线不变。
    tasks: domainTable<string, WritingTaskRecord>(writingTaskRecordSchema),
  },
});

/**
 * Coerce one key component to the storage domain's path-safe charset
 * (`/^[a-zA-Z0-9_-]+$/` for `per-record` documents). Ids are plugin-generated
 * UUID-prefixed strings; sanitizing keeps a hostile key from failing the write.
 * Keys are only ever reconstructed for lookup, never parsed back, so a
 * consistent join is sufficient (the FNV fallback mirrors the knowledge plugin).
 */
const keyPart = (value: string) => {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]+/g, '-');
  if (sanitized && /[^_-]/.test(sanitized)) return sanitized;
  return `k-${fnv1a32hex(value)}`;
};

/** FNV-1a 32bit → 8-char lowercase hex; stable across processes, no deps. */
const fnv1a32hex = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

export const sessionKey = (sessionId: string) => keyPart(sessionId);
export const outlineKey = (outlineId: string) => keyPart(outlineId);
export const draftKey = (draftId: string, revision: number) => `${keyPart(draftId)}-r${revision}`;
export const citationKey = (bindingId: string) => keyPart(bindingId);
export const recordKey = (recordId: string) => keyPart(recordId);
/** 页面输入快照键（会话）：每个会话一份自动保存副本。 */
export const inputKey = (sessionId: string) => keyPart(`input-${sessionId}`);
/**
 * 页面输入快照键（空白页）：按「组织 + 主体」隔离，避免两个账号（或同一主体在
 * 两个组织）的空白页输入互相覆盖。
 */
export const blankInputKey = (organizationId: string, principalId: string) =>
  keyPart(`blank-${organizationId}-${principalId}`);

/** 模型生成任务键（2026-11-02 第十轮）：任务 ID 即键。 */
export const taskKey = (taskId: string) => keyPart(taskId);
