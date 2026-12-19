import { z } from 'zod';
import { isKbErrorCode } from '../domain/values.js';

/**
 * 知识库落盘记录的 schema 与键（存储实现见 `./shared-store.ts`）。
 *
 * 记录即存储对象本身，每次修改整条替换。按主体/组织过滤是服务层职责；记录携带
 * `owner` 字段，服务层无需解析键。BM25 倒排索引不落盘，由分块重建。
 */

/** ISO-like timestamp string; the service writes `new Date().toISOString()`. */
export const iso = z.string().min(1);
/** Bounded identifier / free-text field. */
export const bounded = z.string().min(1).max(512);

// Local replication of the governance `assertResourceOwner` semantics
// (ADR-0019: no runtime dependency on workdsh-contracts): a `project`-scope
// owner must carry its `projectId`, and no other scope may carry one. The
// service only ever writes `personal` owners, so a bypassing record must fail
// at the persistence boundary, not at first read.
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

// Stored failure codes are narrowed to the frozen 14-code `KbErrorCode` union
// (`isKbErrorCode` from ../domain/values.js — the import is acyclic: values.ts
// imports only contract types). An unknown code must fail the record here
// instead of surfacing later as an untyped transport code.
const failureSchema = z
  .object({ code: z.string().min(1), message: z.string() })
  .superRefine((failure, ctx) => {
    if (!isKbErrorCode(failure.code)) {
      ctx.addIssue({ code: 'custom', message: `failure.code 必须是 KbErrorCode 集合内的成员，收到 ${failure.code}。` });
    }
  });

const chunkConfigSchema = z
  .object({
    size: z.number().int().positive(),
    overlap: z.number().int().nonnegative(),
    separators: z.array(z.string()),
    strategy: z.enum(['auto', 'heading', 'heuristic', 'recursive', 'legacy']),
    tokenLimit: z.number().int().positive().optional(),
    parentChild: z.object({ parentSize: z.number().int().positive(), childSize: z.number().int().positive() }).optional(),
    maxChunks: z.number().int().positive(),
  })
  // Contract invariants (contracts/knowledge.ts): `size` has an absolute 7500
  // rune ceiling and `overlap` is clamped to size/2 before persisting — the
  // service clamps at construction, the schema rejects a record that bypassed it.
  .superRefine((config, ctx) => {
    if (config.size > 7500) {
      ctx.addIssue({ code: 'custom', message: 'chunk.size 绝对上限为 7500。' });
    }
    if (config.overlap * 2 > config.size) {
      ctx.addIssue({ code: 'custom', message: 'chunk.overlap 超过 size/2，须先钳制再入库。' });
    }
  });

const indexingSchema = z.object({
  keyword: z.literal(true),
  vector: z.boolean(),
  wiki: z.literal(false),
  graph: z.literal(false),
});

/** Persisted knowledge-base object; a superset of the public `KnowledgeBase` DTO. */
export const knowledgeBaseRecordSchema = z.object({
  id: bounded,
  title: bounded,
  /**
   * 库描述：空字符串表示未填写。`default('')` 让 v11 之前写入的记录
   * （没有该字段）在 `single` layout 整体解析时自动补齐，不需要迁移脚本。
   */
  description: z.string().max(1024).default(''),
  owner: resourceOwnerSchema,
  ingestRuleId: bounded,
  /** library folder owning every document node of this KB (server-held; never exposed in the DTO). */
  folderId: bounded,
  status: z.enum(['active', 'archived']),
  createdAt: iso,
  updatedAt: iso,
});

export type KnowledgeBaseRecord = z.infer<typeof knowledgeBaseRecordSchema>;

/** Persisted ingest rule; a superset of the public `IngestRule` DTO. */
export const ingestRuleRecordSchema = z.object({
  id: bounded,
  kbId: bounded,
  formats: z.array(z.string().min(1)),
  maxBytes: z.number().int().positive(),
  namePattern: z.string().optional(),
  dedup: z.enum(['sha256', 'name+size', 'none']),
  metadataRequired: z.array(z.string()),
  /** 全部定义的元数据键（2026-11-11 起选填语义；旧记录缺省，读取侧按 metadataRequired 兜底）。 */
  metadataKeys: z.array(z.string()).optional(),
  chunk: chunkConfigSchema,
  indexing: indexingSchema,
  retry: z.object({ maxAttempts: z.number().int().positive() }),
});

export type IngestRuleRecord = z.infer<typeof ingestRuleRecordSchema>;

/**
 * Persisted Q/A session grouping record. Isolation truth: `organizationId` +
 * `principalId` are established server-side from the actor, never accepted
 * from a client. No message content fields by design.
 */
export const kbSessionRecordSchema = z.object({
  id: bounded,
  kbId: bounded,
  organizationId: bounded,
  principalId: bounded,
  title: bounded,
  createdAt: iso,
  lastMessageAt: iso,
});

export type KbSessionRecord = z.infer<typeof kbSessionRecordSchema>;

/**
 * Persisted composer selection for ONE Harness session: the knowledge
 * bases the user ticked on the conversation page. Only the relation is stored
 * — titles/status are resolved from the `bases` table on read, so the record
 * can never become a second source of truth for base metadata. Owner fields
 * are established server-side from the actor (never accepted from a client).
 */
export const kbSelectionRecordSchema = z.object({
  sessionId: bounded,
  organizationId: bounded,
  principalId: bounded,
  kbIds: z.array(bounded).max(32),
  selectedAt: iso,
});

export type KbSelectionRecord = z.infer<typeof kbSelectionRecordSchema>;

/**
 * Persisted knowledge document. A superset of the public `KbDocument` DTO: it
 * additionally keeps the idempotency `operationId` (upload replay returns the
 * existing document without re-ingesting) so the service can rebuild its
 * `operationId → documentId` index on start (KV has no secondary index).
 */
export const kbDocumentRecordSchema = z.object({
  id: bounded,
  kbId: bounded,
  assetId: bounded,
  revisionId: bounded,
  name: bounded,
  /** 目录相对路径：`/` 分隔、不含文件名；缺省 = 根目录。 */
  relativePath: bounded.optional(),
  /**
   * 所属文件夹 id（M2ex）。缺省 = 根目录；`relativePath` 是它的投影，
   * 真相在这一列。历史记录迁移前两者都有，迁移后只读这一列。
   */
  folderId: bounded.optional(),
  /** 归档时间（M2ex）：有值即已归档——列表默认过滤、建索引排除，chunks/原件保留。 */
  archivedAt: iso.optional(),
  owner: resourceOwnerSchema,
  status: z.enum(['pending', 'parsing', 'indexing', 'ready', 'failed']),
  attempts: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
  /** 上传登记的结构化标签（admission 保证 metadataRequired 全部有值）。 */
  metadata: z.record(z.string(), bounded).optional(),
  failure: failureSchema.optional(),
  operationId: bounded,
  /** sha256 of the ORIGINAL bytes (dedup fingerprint + reconciliation; recorded on write, the operationId→documentId style index is rebuilt on start). */
  originalSha256: bounded.optional(),
  originalByteLength: z.number().int().nonnegative().optional(),
  /**
   * 原件在共享存储里的相对路径（`objects/<docId>/<revId>/original.<ext>`，见
   * `shared-store.ts`）。知识库原件自持：不再落上传者的私有 `DSH_HOME/library`，
   * 否则成员 A 上传的文件成员 B 永远下载不到。缺省表示历史记录（无原件）。
   */
  originalPath: bounded.optional(),
  /** 原件媒体类型（下载响应头用）；缺省按扩展名推断。 */
  mediaType: bounded.optional(),
  createdAt: iso,
  updatedAt: iso,
});

export type KbDocumentRecord = z.infer<typeof kbDocumentRecordSchema>;

/**
 * Persisted chunk (the rebuildable retrieval source of truth). `start`/`end`
 * are Unicode code point offsets into the CONVERTED markdown (the library
 * revision content), not the uploaded bytes; the invariant
 * `end - start == content` code point length is enforced by the chunker.
 */
export const kbChunkRecordSchema = z.object({
  id: bounded,
  documentId: bounded,
  kbId: bounded,
  ordinal: z.number().int().nonnegative(),
  content: z.string(),
  contextHeader: z.string().optional(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
});

export type KbChunkRecord = z.infer<typeof kbChunkRecordSchema>;

/**
 * Persisted embedding vector for one chunk. `modelFingerprint` + `dims` let
 * the retrieval layer detect a model/dimension change and demand an explicit
 * rebuild (KB_RETRIEVAL_UNAVAILABLE, no BM25 fallback) instead of mixing
 * vector generations. Keyed by chunk id — one vector per chunk.
 */
export const kbVectorRecordSchema = z
  .object({
    chunkId: bounded,
    documentId: bounded,
    kbId: bounded,
    dims: z.number().int().positive(),
    modelFingerprint: bounded,
    vector: z.array(z.number()),
    createdAt: iso,
  })
  // A stored vector whose length disagrees with its declared dims would fail
  // silently at retrieval time; reject the mismatch at the persistence boundary.
  .superRefine((record, ctx) => {
    if (record.vector.length !== record.dims) {
      ctx.addIssue({ code: 'custom', message: 'vector 长度必须等于 dims。' });
    }
  });

export type KbVectorRecord = z.infer<typeof kbVectorRecordSchema>;

/**
 * library-optional standalone 直传正文：library 缺失时的
 * 文档正文真源，键为文档 id。`per-record` 布局按记录独立存取，新增表打开为空，
 * 免迁移；与 `documents` 同域生命周期（域关闭即随域关闭）。
 */
export const standaloneDocSchema = z.object({ text: z.string() });
export type StandaloneDocRecord = z.infer<typeof standaloneDocSchema>;

/**
 * 持久化的「默认问答库」：每个主体一份，键为
 * `${organizationId}:${principalId}`。
 *
 * 为什么按主体而不是按会话：默认库是「我习惯用哪几个库问答」这个偏好，跨会话
 * 有效；会话内的临时增减仍走 `selections` 表，两者互不覆盖。
 */
export const kbDefaultSelectionRecordSchema = z.object({
  organizationId: bounded,
  principalId: bounded,
  kbIds: z.array(bounded).max(32),
  updatedAt: iso,
});

export type KbDefaultSelectionRecord = z.infer<typeof kbDefaultSelectionRecordSchema>;

/**
 * Persisted knowledge folder (M2ex：文件夹是一等对象).
 *
 * 只存**关系与名字**：`path`/`depth` 一律由 `parentId` 链在读取时算出来，落盘不存，
 * 因此重命名或移动只改这一行，子树里几百篇文档一条不动（见 B2-004）。
 * 空文件夹天然存在——没有任何文档引用它也不影响这一行的生命周期。
 */
export const kbFolderRecordSchema = z.object({
  id: bounded,
  kbId: bounded,
  /** 父文件夹 id；缺省 = 根目录。 */
  parentId: bounded.optional(),
  name: bounded,
  owner: resourceOwnerSchema,
  createdAt: iso,
  updatedAt: iso,
});

export type KbFolderRecord = z.infer<typeof kbFolderRecordSchema>;

/**
 * Coerce one key component to the path-safe charset `/^[a-zA-Z0-9_-]+$/`. Document/base ids are
 * UUIDs and operation ids are caller-supplied; sanitizing keeps a hostile key
 * from failing the write. Keys are only ever reconstructed for lookup, never
 * parsed back, so a consistent join is sufficient.
 */
const keyPart = (value: string) => {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]+/g, '-');
  // Empty-key fallback: an input of nothing but illegal characters sanitizes
  // to `-` (or `''`), which would collide every such key into one bucket.
  // Fall back to a stable legal non-empty key derived from the input instead.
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

export const baseKey = (kbId: string) => keyPart(kbId);
export const ruleKey = (ruleId: string) => keyPart(ruleId);
export const sessionKey = (sessionId: string) => keyPart(sessionId);
/** Harness session id → key for the composer selection row (same session id namespace as `sessionKey`, different table). */
export const selectionKey = (sessionId: string) => keyPart(sessionId);
/** 默认问答库的键：组织 + 主体（同一主体在不同组织各自一份）。 */
export const defaultSelectionKey = (organizationId: string, principalId: string) =>
  keyPart(`${organizationId}:${principalId}`);
export const documentKey = (documentId: string) => keyPart(documentId);
export const folderKey = (folderId: string) => keyPart(folderId);
export const chunkKey = (chunkId: string) => keyPart(chunkId);
export const vectorKey = (chunkId: string) => keyPart(chunkId);
