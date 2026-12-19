import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import { convertToMarkdown } from 'workdsh-converters';
import type {
  AccessService,
  ActorContext,
  AuditOutcome,
  AuditService,
  IdentityService,
  LibraryService,
  LibraryTreeEntry,
  ResourceOwner,
  ResourceRef,
  RuntimeBindingService,
} from 'workdsh-contracts';
import type {
  IngestRule,
  IngestRuleInput,
  KbAnswer,
  KbCitation,
  KbChunkConfig,
  KbConflictPolicy,
  KbDocument,
  KbErrorCode,
  KbFolder,
  KbFolderCreateInput,
  KbIngestStatus,
  KbMetadata,
  KbMoveInput,
  KbNameConflict,
  KbNameConflictKind,
  KbQuery,
  KbSession,
  KbTaskReference,
  KbUploadInput,
  KnowledgeBase,
  KnowledgeBaseSummary,
  KnowledgeService,
} from 'workdsh-contracts/knowledge';
import {
  actionAccess,
  assertActorContext,
  assertSameOrganization,
  isIngestTerminal,
  KNOWLEDGE_RESOURCE_DOMAIN,
  KbError,
  mapConversionFailure,
  type KbAction,
  type KbBaseScope,
} from '../domain/values.js';
import { chunkMarkdown, resolveEffectiveBudget } from './chunker.js';
import { ChunkingService } from './chunking.js';
import { normalizeIngestRuleInput, recordFieldsFromInput } from './rule.js';
import { planRetry } from './retry.js';
import { RetrievalService, type PriorVectorState, type RetrievalConfig } from './retrieval.js';
import { QaService } from './qa.js';
import { validateChunkQuality } from './validator.js';
import {
  detectGovernance,
  GovernedAdapter,
  SINGLE_USER_ORGANIZATION_ID,
  SINGLE_USER_PRINCIPAL_ID,
  SingleUserAdapter,
  type GovernanceAdapter,
  type GovernanceMode,
} from '../governance/adapter.js';
import {
  baseKey,
  chunkKey,
  documentKey,
  folderKey,
  ruleKey,
  defaultSelectionKey,
  selectionKey,
  vectorKey,
  type IngestRuleRecord,
  type KbChunkRecord,
  type KbDefaultSelectionRecord,
  type KbDocumentRecord,
  type KbFolderRecord,
  type KbSelectionRecord,
  type KbVectorRecord,
  type KnowledgeBaseRecord,
} from '../storage/domain.js';
import {
  FileLock,
  openKnowledgeStore,
  openStructuralLock,
  type KnowledgeTable,
  type ObjectStore,
} from '../storage/shared-store.js';
declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * Contributed by the access plugin (`workdsh-contracts` governance surface).
     * 治理栈可选化：本插件不再把三者列入 inject，
     * 一律经 `this.governance` adapter 访问；声明保持非可选以兼容其他包的既有
     * 全局声明（本包内已无任何 `ctx.workdsh*` 属性读取）。
     */
    workdshAccess: AccessService & RuntimeBindingService;
    workdshAudit: AuditService;
    /** Host identity service (KB-06 tools/Remote actor resolution). */
    workdshIdentity: IdentityService;
    /** Contributed by the library plugin (`workdsh-contracts/library`). REQUIRED dependency (reverse constraint: this package does not depend on the library plugin, only on the contracts). */
    workdshLibrary: LibraryService;
    /** The knowledge surface other plugins/menus consume is the CONTRACT, not this class. */
    workdshKnowledge: KnowledgeService;
  }
}

const noop = () => {};
const nowIso = () => new Date().toISOString();

/** `KnowledgeManager` 装配选项：只暴露真正需要外部决定的东西。 */
export interface KnowledgeManagerOptions {
  /** 共享存储根；缺省 `DSH_HOME/knowledge`（Desktop 单机形态）。 */
  readonly storageRoot?: string;
}

/**
 * 解析共享存储根。
 *
 * 三级顺序：调用方显式配置（测试或桌面覆盖）优先；其次读取 Web 门层注入的
 * `WORKDSH_KNOWLEDGE_STORAGE_ROOT` 环境变量（避免在 `door.patch.yml` 整块
 * 覆写 `workdsh-knowledge.config` 冲掉用户设置的 embedding/rerank 参数）；
 * 否则落本机 `DSH_HOME/knowledge`（Desktop 单机形态）。
 * **绝不**落到成员私有 `DSH_HOME/library`：成员 A 上传的原件必须成员 B 也能读，
 * 那是「全员共库」的最低条件。
 */
export function resolveStorageRoot(configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return resolve(explicit);
  const envRoot = process.env.WORKDSH_KNOWLEDGE_STORAGE_ROOT?.trim();
  if (envRoot) return resolve(envRoot);
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return resolve(join(home, 'knowledge'));
}
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
// library-optional standalone 直传的扩展名映射（2026-11-05 用户指令：文档处理
// 类型与 library 一致）——集合与 library/src/services/library-manager.ts 的
// extensionKinds 保持相同，kind 判定后走共享包 workdsh-converters 转换。
const extensionKinds: Record<string, 'markdown' | 'text' | 'pdf' | 'docx' | 'pptx' | 'html'> = {
  '.md': 'markdown', '.markdown': 'markdown', '.txt': 'text', '.pdf': 'pdf',
  '.docx': 'docx', '.pptx': 'pptx', '.html': 'html', '.htm': 'html',
};

/**
 * 文件名 → 下载响应用的媒体类型。
 *
 * 原件下载要让浏览器「直接打开」而不是「下载成一个未知文件」，因此这里必须给出
 * 真实的 MIME，不能一律 `application/octet-stream`。未知扩展名才回落到八位字节流。
 */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const mediaTypeOf = (fileName: string): string =>
  MEDIA_TYPES[extname(fileName).toLowerCase()] ?? 'application/octet-stream';

/** 目录相对路径的长度上限（够放很深的层级，又不至于把记录撑爆）。 */
const RELATIVE_PATH_MAX = 512;

/**
 * 规范化上传时的目录相对路径。
 *
 * 接受浏览器 `File.webkitRelativePath` 的形态（含文件名）或纯目录；统一成
 * **`/` 分隔的目录部分**：
 * - 反斜杠折成 `/`，去掉首尾与重复分隔符；
 * - 任何 `..` 段、盘符、以 `/` 开头的绝对路径一律拒绝（`KB_NAME_INVALID`），
 *   绝不让路径穿越进 `objects/` 或 manifest 导出；
 * - 提供了 `name` 作为末段时剥掉它（目录与文件名是两份字段，别存两遍）；
 * - 结果是空串或未提供 → `undefined`（= 根目录）。
 *
 * @param raw 调用方给的相对路径。
 * @param name 文件名；路径末段等于它时剥掉。
 * @returns 规范化后的目录；根目录返回 `undefined`。
 */
export function normalizeRelativePath(raw: string | undefined, name?: string): string | undefined {
  if (raw === undefined) return undefined;
  const unified = raw.replace(/\\/g, '/').trim();
  if (unified === '') return undefined;
  if (unified.startsWith('/') || /^[a-z]:/i.test(unified)) {
    throw new KbError('KB_NAME_INVALID', '目录路径必须是相对路径。', { field: 'relativePath' });
  }
  const parts = unified.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..')) {
    throw new KbError('KB_NAME_INVALID', '目录路径不允许包含「..」。', { field: 'relativePath' });
  }
  if (name !== undefined && parts.at(-1) === name) parts.pop();
  if (parts.length === 0) return undefined;
  const joined = parts.join('/');
  if (joined.length > RELATIVE_PATH_MAX) {
    throw new KbError('KB_NAME_INVALID', `目录路径超过 ${RELATIVE_PATH_MAX} 字符。`, { field: 'relativePath' });
  }
  return joined;
}

/**
 * 知识库服务（`KnowledgeService` 契约的唯一实现）。
 *
 * - 存储：`storageRoot` 下的共享文件表 + 原件区（`../storage/shared-store.ts`），
 *   不用官方 `storageDomain`——它每进程只读一次盘，Web 的多个成员 Host 会互相覆盖。
 * - 治理与资料库都是可选依赖：`[Service.init]` 用 `ctx.reflect` 探测，缺席时降级
 *   （single-user / 不提供「从资料库登记」），不阻塞插件激活。
 * - 上传原件落共享 `objects/`，正文按原件转换；摄取是 fire-and-forget 的
 *   `pending → parsing → indexing → ready` 管线。
 */
/**
 * 一个库的文件夹投影索引（M2ex）：路径与深度都由 `parentId` 链算出来，不落盘。
 * 文件夹数量远小于文档数量，因此按库建一次、整段操作复用它。
 */
interface FolderIndex {
  readonly byId: ReadonlyMap<string, KbFolderRecord>;
  readonly pathOf: ReadonlyMap<string, string>;
  readonly depthOf: ReadonlyMap<string, number>;
}

export class KnowledgeManager extends Service implements KnowledgeService {
  static inject: readonly string[] = [];

  private bases?: KnowledgeTable<string, KnowledgeBaseRecord>;
  private rules?: KnowledgeTable<string, IngestRuleRecord>;
  private documents?: KnowledgeTable<string, KbDocumentRecord>;
  /** 文件夹表（M2ex：文件夹是一等对象，路径是它的投影）。 */
  private folders?: KnowledgeTable<string, KbFolderRecord>;
  /** 库级结构锁（M2ex）：文件夹与上传的重名判定在锁内完成，跨进程生效。 */
  private structuralLocks = new Map<string, FileLock>();
  private storageRootPath = '';
  private chunks?: KnowledgeTable<string, KbChunkRecord>;
  private vectors?: KnowledgeTable<string, KbVectorRecord>;
  /** Composer ticked bases per Harness session; relation only, titles resolve from `bases`. */
  private selections?: KnowledgeTable<string, KbSelectionRecord>;
  /** 默认问答库：按主体一份，新建对话时自动带入。 */
  private defaults?: KnowledgeTable<string, KbDefaultSelectionRecord>;
  /** operationId → documentId, rebuilt from the records on start (KV has no secondary index). */
  private operations = new Map<string, string>();
  /** Compiled `namePattern` cache keyed by pattern source (flag-free, safe to reuse). */
  private nameMatchers = new Map<string, RegExp>();
  /** Single write chain: every mutating operation queues behind the previous one. */
  private tail: Promise<unknown> = Promise.resolve();
  /** KB-05 retrieval engine (BM25 + vectors + rerank); constructed in init with the table handles. */
  private retrieval?: RetrievalService;
  /** KB-05 session/answer assembly. */
  private qa?: QaService;
  /** v8 chunking front (preview pipeline); pure computation, constructed lazily. */
  private chunking?: ChunkingService;
  /**
   * Live retrieval configuration; KB-06 replaces the injection point with the
   * settings/credentials plumbing. `configureRetrieval` swaps the whole
   * object — the retrieval service re-reads it on EVERY use. Snapshot form of
   * the manual wiring seam; production installs a LIVE accessor via
   * {@link configureRetrievalSource} (installed by the settings scope at boot).
   */
  private retrievalConfig: RetrievalConfig = {};
  /**
   * Live settings accessor installed by the KB-06 settings scope: re-reads the
   * plugin's `Volatile<T>` references on EVERY retrieval/index use, so a
   * settings save (the loader commits values into the running references in
   * place) takes effect on the next operation without a restart and without
   * any event delivery.
   */
  private retrievalSource?: () => RetrievalConfig;
  /**
   * KB-06 credential seam: the settings scope attaches the official
   * `ctx.credentials` resolver after construction (`attachCredentialResolver`),
   * because `RetrievalService` is built during `[Service.init]` — before any
   * integration scope runs. Late resolution per call keeps the seam injectable
   * without a second construction path.
   */
  private credentialResolver?: (credentialRef: string) => Promise<string | undefined>;
  /**
   * 治理栈可选化：装配期一次性探测出的运行
   * 模式与 adapter。业务代码一律经 `this.governance` 访问治理能力，不再读
   * `ctx.workdsh*`（cordis 规则：未声明 inject 的属性读取会抛错）。
   */
  private governanceAdapter?: GovernanceAdapter;
  /**
   * library-optional：装配期一次性探测的 library 服务。
   * 缺失时 `libraryAvailable=false`：attach 登记 / 资料库浏览 / library 文件夹
   * 不可用（KB_LIBRARY_REQUIRED），直传文本落 `standaloneDocs` 自有存储；
   * 在场时行为与既有实现完全一致（正文真源仍在 library）。
   */
  private libraryService?: LibraryService;
  /** standalone 直传文本表（library 缺失时的正文真源）：docId → { text }。 */
  private standaloneDocs?: KnowledgeTable<string, { readonly text: string }>;
  constructor(ctx: Context, options: KnowledgeManagerOptions = {}) {
    super(ctx, 'workdshKnowledge');
    this.storageRoot = resolveStorageRoot(options.storageRoot);
  }

  /** 共享知识库存储根（原件、索引与锁都在它之下）。 */
  private readonly storageRoot: string;
  /** 原件区句柄（`<storageRoot>/objects/...`，只写不改）。 */
  private objects?: ObjectStore;

  get storeRoot(): string {
    return this.storageRoot;
  }

  /** 当前治理 adapter（探测完成前为 undefined；scope 装配晚于 [Service.init]，可用）。 */
  get governance(): GovernanceAdapter {
    if (!this.governanceAdapter) throw new Error('knowledge governance adapter is not initialized (KnowledgeManager not started).');
    return this.governanceAdapter;
  }

  /** 运行模式（governed | single-user），供页面与工具呈现。 */
  get mode(): GovernanceMode {
    return this.governance.mode;
  }

  /** 资料库插件是否在场（装配期一次性探测；运行中后装不切状态，重启生效）。 */
  get libraryAvailable(): boolean {
    return this.libraryService !== undefined;
  }

  /** 原件区句柄（`[Service.init]` 打开存储根时装配；未初始化即编程错误）。 */
  private requireObjects(): ObjectStore {
    if (this.objects === undefined) {
      throw new Error('knowledge storage objects are not initialized (KnowledgeManager not started).');
    }
    return this.objects;
  }

  /**
   * 治理服务晚于 `[Service.init]` 注册时，init 的 reflect 探测会误判 single-user；
   * `index.ts` 的治理桥经 inject 拿到三服务后调这里补位为 governed（只升不降）。
   */
  attachGovernance(identity: IdentityService, access: AccessService, audit: AuditService): void {
    const previous = this.governanceAdapter;
    if (previous?.mode === 'governed') return;
    this.governanceAdapter = new GovernedAdapter(identity, access, audit);
    if (previous) {
      this.ctx.logger.warn('workdsh-knowledge: governance bridge overrode an early single-user fallback (reflect probe raced) — restart if any operation was recorded meanwhile.');
    }
    this.ctx.logger.info('workdsh-knowledge: governed mode attached by the governance bridge.');
  }

  /** library 在场时的服务句柄；缺失时抛 KB_LIBRARY_REQUIRED（UI/工具可辨识）。 */
  private requireLibrary(): LibraryService {
    if (!this.libraryService) {
      throw new KbError('KB_LIBRARY_REQUIRED', '资料库插件未安装：该功能不可用。可直接上传文档（md/txt/html/pdf/docx/pptx）。');
    }
    return this.libraryService;
  }

  /** 单人模式 owner 锚点（母方案 §5 存量兼容）：从存量库记录确定性推导。 */
  singleUserAnchor(): { organizationId: string; principalId: string } {
    const counts = new Map<string, { organizationId: string; principalId: string; count: number }>();
    for (const record of this.recordValues(this.requireBases())) {
      const key = `${record.owner.organizationId}\u0000${record.owner.ownerPrincipalId}`;
      const current = counts.get(key) ?? { organizationId: record.owner.organizationId, principalId: record.owner.ownerPrincipalId, count: 0 };
      current.count += 1;
      counts.set(key, current);
    }
    let best: { organizationId: string; principalId: string; count: number } | undefined;
    for (const candidate of counts.values()) {
      if (!best || candidate.count > best.count) best = candidate;
    }
    return best
      ? { organizationId: best.organizationId, principalId: best.principalId }
      : { organizationId: SINGLE_USER_ORGANIZATION_ID, principalId: SINGLE_USER_PRINCIPAL_ID };
  }

  async [Service.init](): Promise<void> {
    // 共享存储根：Web 由门层把 `storageRoot` 指到 `<instance>/shared/knowledge`，
    // Desktop 缺省落本机 `DSH_HOME/knowledge`——两侧同一套代码、同一套语义。
    const store = openKnowledgeStore(this.storageRoot, (message) => this.ctx.logger.warn(message));
    this.ctx.logger.info('workdsh-knowledge: storage root = %s (shared, cross-process safe)', this.storageRoot);
    this.objects = store.objects;
    const bases = store.bases;
    const rules = store.rules;
    const sessions = store.sessions;
    const selections = store.selections;
    const defaults = store.defaults;
    const documents = store.documents;
    const folders = store.folders;
    const chunks = store.chunks;
    const vectors = store.vectors;
    const standaloneDocs = store.standaloneDocs;
    this.storageRootPath = store.root;
    this.bases = bases;
    this.rules = rules;
    this.selections = selections;
    this.defaults = defaults;
    this.documents = documents;
    this.folders = folders;
    this.chunks = chunks;
    this.vectors = vectors;
    this.standaloneDocs = standaloneDocs;
    for (const [, record] of documents.entries()) {
      this.operations.set(record.operationId, record.id);
    }
    await this.migrateFolders();
    this.retrieval = new RetrievalService({
      tables: { documents, chunks, vectors },
      config: () => (this.retrievalSource ? this.retrievalSource() : this.retrievalConfig),
      resolveCredential: async (ref: string) => this.credentialResolver?.(ref),
      auditOrphanVector: (actor, info) =>
        this.audit(actor, 'knowledge.search', this.resource(info.chunkId), 'failed', 'knowledge/orphan-vector'),
    });
    // In-memory index handles carry no persistent state; the effect only clears
    // the maps so a disposed service holds no stale generations.
    this.ctx.effect(
      () => () => { this.retrieval?.dispose(); },
      'workdshKnowledge.retrievalDispose',
    );
    this.qa = new QaService({ sessions });
    this.chunking = new ChunkingService({});
    this.detectGovernanceMode();
    this.detectLibrary();
  }

  /** 资料库服务若已可见就接上；晚到的由 `index.ts` 的资料库桥调 `attachLibrary` 补位。 */
  private detectLibrary(): void {
    const found = this.ctx.reflect.get('workdshLibrary', false) as LibraryService | undefined;
    if (found) this.attachLibrary(found);
  }

  /** 接上资料库服务：开启「从资料库登记」与资料库浏览（幂等）。 */
  attachLibrary(service: LibraryService): void {
    if (this.libraryService) return;
    this.libraryService = service;
    this.ctx.logger.info('workdsh-knowledge: library service attached, registration from library enabled.');
  }

  /** 三服务全部在场判 governed，否则 single-user；晚到的治理栈由 `attachGovernance` 补位。 */
  private detectGovernanceMode(): void {
    const { adapter, missing } = detectGovernance(this.ctx);
    if (adapter) {
      this.governanceAdapter = adapter;
      this.ctx.logger.info('workdsh-knowledge: governance stack present, running in governed mode (identity/access/audit).');
    } else {
      this.governanceAdapter = new SingleUserAdapter(this.singleUserAnchor(), (message) => this.ctx.logger('workdsh-knowledge').info(message));
      this.ctx.logger.warn(
        `workdsh-knowledge: governance stack absent (missing: ${missing.join(', ') || 'none'}), running in single-user mode (no audit/authorization; fixed local actor).`,
      );
    }
  }

  // ------------------------------------------------------------------ bases

  async createBase(
    actor: ActorContext,
    title: string,
    rule: IngestRuleInput,
    signal?: AbortSignal,
    options?: { readonly scope?: KbBaseScope; readonly description?: string },
  ): Promise<KnowledgeBase> {
    assertActorContext(actor);
    const kbId = randomUUID();
    return this.enqueue(() => this.runAudited(actor, 'knowledge.createBase', kbId, async () => {
      signal?.throwIfAborted();
      const cleanTitle = title.trim();
      if (!cleanTitle || cleanTitle.length > 256 || /[\u0000-\u001f]/.test(cleanTitle)) {
        throw new KbError('KB_NAME_INVALID', '知识库标题不合法。');
      }
      const description = this.cleanDescription(options?.description);
      // the scope is caller-requested but fixed at creation. The creator
      // stays the recorded `ownerPrincipalId`; an `organization` base is then
      // visible per principal through `ctx.workdshAccess`.
      const scope = options?.scope ?? 'personal';
      const owner = this.ownerOf(actor, scope);
      const ruleId = randomUUID();
      const normalized = this.normalizeRule(rule, ruleId, kbId);
      if (scope === 'organization') this.assertOrganizationCreateRole(actor);
      await this.authorize(actor, 'knowledge.createBase', this.resource(kbId), owner);
      const now = nowIso();
      const record: KnowledgeBaseRecord = {
        id: kbId,
        title: cleanTitle,
        description,
        owner,
        ingestRuleId: ruleId,
        // 共享库不在建库人的私有资料库里建目录（其他成员改名/删库时够不着它）。
        folderId: 'standalone',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      await this.requireRules().put(ruleKey(ruleId), normalized);
      await this.requireBases().put(baseKey(kbId), record);
      return this.baseDto(record);
    }));
  }

  /**
   * 修改库名称/描述：只改元数据，不动文档、分块与索引。归档库只读，拒绝修改。
   */
  async updateBase(
    actor: ActorContext,
    kbId: string,
    patch: { readonly title?: string; readonly description?: string },
    signal?: AbortSignal,
  ): Promise<KnowledgeBase> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.updateBase', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.updateBase');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能修改名称或描述。');
      if (patch.title === undefined && patch.description === undefined) return this.baseDto(base);
      let title = base.title;
      if (patch.title !== undefined) {
        const cleanTitle = patch.title.trim();
        if (!cleanTitle || cleanTitle.length > 256 || /[\u0000-\u001f]/.test(cleanTitle)) {
          throw new KbError('KB_NAME_INVALID', '知识库标题不合法。');
        }
        title = cleanTitle;
      }
      const description = patch.description === undefined ? base.description : this.cleanDescription(patch.description);
      if (title === base.title && description === base.description) return this.baseDto(base);
      const updated: KnowledgeBaseRecord = { ...base, title, description, updatedAt: nowIso() };
      await this.requireBases().put(baseKey(kbId), updated);
      return this.baseDto(updated);
    }));
  }

  async updateRule(actor: ActorContext, ruleId: string, rule: IngestRuleInput, signal?: AbortSignal): Promise<IngestRule> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.updateRule', ruleId, async () => {
      signal?.throwIfAborted();
      const current = this.requireRules().get(ruleKey(ruleId));
      if (!current) throw new KbError('KB_NOT_FOUND', '规则不存在或不属于当前主体。');
      const base = await this.requireBase(actor, current.kbId, 'knowledge.updateRule');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能修改规则。');
      // The caller cannot rewrite ownership: id/kbId are preserved from the
      // current record (contract v6).
      const normalized = this.normalizeRule(rule, current.id, current.kbId);
      await this.requireRules().put(ruleKey(ruleId), normalized);
      return this.ruleDto(normalized);
    }));
  }

  async listBases(actor: ActorContext, signal?: AbortSignal): Promise<readonly KnowledgeBase[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.listBases', actor.principalId, async (note) => {
      const { records, organizationHalfWithheld } = await this.visibleBases(actor, signal);
      if (organizationHalfWithheld) note('failed', 'knowledge/visible-resources-unavailable');
      return records.map((record) => this.baseDto(record));
    });
  }

  /**
   * Enumeration + per-base document count in ONE audited pass. Visibility is
   * the same `visibleBases` set as `listBases` (owned ∪ authorized
   * organization bases); the counts are aggregated here from the documents
   * table this service uniquely owns, so the single-read aggregate never
   * becomes a second state source.
   */
  async summarizeBases(actor: ActorContext, signal?: AbortSignal): Promise<readonly KnowledgeBaseSummary[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.summarizeBases', actor.principalId, async (note) => {
      const { records, organizationHalfWithheld } = await this.visibleBases(actor, signal);
      if (organizationHalfWithheld) note('failed', 'knowledge/visible-resources-unavailable');
      const counts = new Map<string, number>();
      for (const document of this.recordValues(this.requireDocuments())) {
        counts.set(document.kbId, (counts.get(document.kbId) ?? 0) + 1);
      }
      const withUpload = await Promise.all(records.map(async (record) => {
        // 元数据键切片：从库规则投影，供选择器（OCR 入库）在
        // 选中库旁渲染必填/选填填写项；规则缺席时不带字段。
        const rule = this.requireRules().get(ruleKey(record.ingestRuleId));
        return {
          ...this.baseDto(record),
          documentCount: counts.get(record.id) ?? 0,
          canUpload: await this.canUploadBase(actor, record),
          ...(rule === undefined ? {} : {
            metadataRequired: [...rule.metadataRequired],
            metadataKeys: [...(rule.metadataKeys ?? [])],
          }),
        };
      }));
      return withUpload;
    });
  }

  /**
   * 「可上传」判定：`knowledge.upload` 的授权级别是 edit——
   * 组织 owner 的 read 旁路只扩可见性不授予上传，成员共享只读库也不可写，
   * 必须逐库真实授权（与 `requireBase('knowledge.upload')` 同一判定，绝不
   * 是第二套规则）。过滤谓词永不抛错，跨组织直接 false。
   */
  private async canUploadBase(actor: ActorContext, record: KnowledgeBaseRecord): Promise<boolean> {
    if (actor.organizationId !== record.owner.organizationId) return false;
    const decision = await this.governance.authorize(actor, 'edit', this.resource(record.id), record.owner);
    return decision.effect === 'allow';
  }

  async getBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<KnowledgeBase> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.getBase', kbId, async () => {
      const base = await this.requireBase(actor, kbId, 'knowledge.getBase');
      return this.baseDto(base);
    });
  }

  async getRule(actor: ActorContext, ruleId: string, signal?: AbortSignal): Promise<IngestRule> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.getRule', ruleId, async () => {
      const rule = this.requireRules().get(ruleKey(ruleId));
      if (!rule) throw new KbError('KB_NOT_FOUND', '规则不存在或不属于当前主体。');
      await this.requireBase(actor, rule.kbId, 'knowledge.getRule');
      return this.ruleDto(rule);
    });
  }

  async archiveBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<KnowledgeBase> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.archiveBase', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.archiveBase');
      if (base.status === 'archived') return this.baseDto(base); // idempotent
      // Archival is metadata-only: the library folder, documents and chunks
      // stay untouched (deletion is archival; uninstall keeps user data).
      const updated: KnowledgeBaseRecord = { ...base, status: 'archived', updatedAt: nowIso() };
      await this.requireBases().put(baseKey(kbId), updated);
      return this.baseDto(updated);
    }));
  }

  /**
   * Restore an archived base. Archival is metadata-only — the library
   * folder, documents, chunks and vectors were never removed — so restoring
   * flips `status` back and every read-only guard lifts automatically. No
   * re-ingest, no attempt budget consumed, idempotent on an active base.
   */
  async restoreBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<KnowledgeBase> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.restoreBase', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.restoreBase');
      if (base.status === 'active') return this.baseDto(base); // idempotent
      const updated: KnowledgeBaseRecord = { ...base, status: 'active', updatedAt: nowIso() };
      await this.requireBases().put(baseKey(kbId), updated);
      return this.baseDto(updated);
    }));
  }

  /**
   * 彻底删除：知识库本体、全部文档（分块/向量/正文/原件）与摄取规则，不可恢复。
   * 归档库也可删除；成员资料库里的文件不受影响。
   */
  async purgeBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<void> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.purgeBase', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.purgeBase');
      const documents = this.recordValues(this.requireDocuments()).filter((row) => row.kbId === kbId);
      // 1. 文档本体：分块、向量、正文、原件与文档记录。
      for (const chunk of this.recordValues(this.requireChunks())) {
        if (chunk.kbId === kbId) await this.requireChunks().delete(chunkKey(chunk.id));
      }
      for (const vector of this.recordValues(this.requireVectors())) {
        if (vector.kbId === kbId) await this.requireVectors().delete(vectorKey(vector.chunkId));
      }
      for (const record of documents) {
        if (record.assetId.startsWith('standalone:')) {
          await this.requireStandaloneDocs().delete(documentKey(record.id));
        }
        if (record.originalPath !== undefined) await this.requireObjects().removeOriginal(record.originalPath);
        await this.requireDocuments().delete(documentKey(record.id));
        const stale = [...this.operations.entries()].find(([, docId]) => docId === record.id);
        if (stale) this.operations.delete(stale[0]);
      }
      // 2. 摄取规则：规则按 kbId 唯一。sessions 由 QaService 持有，库已消失、
      //    问答列表自然为空，不逐条删除。
      await this.requireRules().delete(ruleKey(kbId));
      // 3. 检索索引缓存失效。
      this.requireRetrieval().invalidateIndex(base.id);
      // 4. 知识库本体最后删除。
      await this.requireBases().delete(baseKey(kbId));
    }));
  }

  // -------------------------------------------------------------- documents

  async upload(actor: ActorContext, kbId: string, input: KbUploadInput, signal?: AbortSignal): Promise<KbDocument> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.upload', kbId, async () => {
      signal?.throwIfAborted();
      if (!input.operationId.trim() || input.operationId.length > 256) {
        throw new KbError('KB_PARSE_FAILED', 'operationId 不合法：必须是 1..256 个字符。', { field: 'operationId' });
      }
      const base = await this.requireBase(actor, kbId, 'knowledge.upload');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能上传文档。');
      const rule = this.requireRule(base.ingestRuleId);
      // Idempotent replay: the same operationId returns the same document
      // without re-ingesting (OCR-style strict idempotency).
      const existingId = this.operations.get(input.operationId);
      if (existingId !== undefined) {
        const existing = this.requireDocuments().get(documentKey(existingId));
        if (!existing) throw new KbError('KB_DUPLICATE', 'operationId 已被占用但其文档记录缺失。');
        if (existing.kbId !== kbId || !this.owns(existing.owner, actor)) {
          throw new KbError('KB_DUPLICATE', 'operationId 已被其他文档占用。');
        }
        return this.documentDto(existing);
      }
      const name = this.cleanDocumentName(input.name);
      // 目录/文件夹：`folderId`（单文件落在当前路径）与 `relativePath`（文件夹上传）
      // 最终都归一到 folderId——路径从此是投影，新记录不再写 relativePath。
      const segments = (normalizeRelativePath(input.relativePath, name) ?? '').split('/').filter((part) => part !== '');
      const target = await this.structuralLock(kbId).withLock(async () => {
        const index = this.folderIndex(kbId);
        const folderId = input.folderId !== undefined
          ? this.assertFolder(kbId, input.folderId, index)
          : await this.ensureFolderChain(kbId, segments, base.owner);
        // 冲突在锁内判定：检查与写入之间没有缝隙，两个成员同时上传同名文件时
        // 后到者拿到 `KB_NAME_CONFLICT`，不会静默覆盖。
        const finalName = await this.settleUploadName(kbId, folderId, name, input.onConflict);
        return { folderId, name: finalName };
      });
      const attach = input.attach;
      // Narrow the optional attach once, at the dispatch, so neither branch has
      // to re-assert its presence.
      return attach
        ? this.uploadAttached(actor, base, rule, input, attach, target.name, target.folderId)
        : this.uploadBytes(actor, base, rule, input, target.name, target.folderId);
    }));
  }

  /**
   * 上传落点：把 `动物防疫/2026` 这样的相对路径逐段落成真实文件夹（缺失就建）。
   *
   * 必须带 owner：由上传者持有这些自动建出来的文件夹，避免出现无主行。
   * 调用方必须已持有该库的结构锁。
   */
  private async ensureFolderChain(kbId: string, segments: readonly string[], owner: ResourceOwner): Promise<string | undefined> {
    let parentId: string | undefined;
    const stamp = nowIso();
    for (const segment of segments) {
      const readable = this.cleanFolderName(segment);
      const existing = this.findFolderByName(kbId, parentId, readable);
      if (existing !== undefined) {
        parentId = existing.id;
        continue;
      }
      const created: KbFolderRecord = {
        id: randomUUID(),
        kbId,
        ...(parentId === undefined ? {} : { parentId }),
        name: readable,
        owner,
        createdAt: stamp,
        updatedAt: stamp,
      };
      // 逐段落盘：下一段要用它的 id，不能等批处理。
      await this.requireFolders().put(folderKey(created.id), created);
      parentId = created.id;
    }
    return parentId;
  }

  /** 上传时的重名处置（锁内）：返回最终名字，`replace` 会归档/删除旧的同名项。 */
  private async settleUploadName(
    kbId: string,
    folderId: string | undefined,
    name: string,
    policy: KbConflictPolicy | undefined,
  ): Promise<string> {
    const conflict = this.findConflict(kbId, folderId, name, 'document', this.folderIndex(kbId));
    if (conflict === undefined) return name;
    return this.settleConflict(kbId, conflict, policy, () => this.suffixedName(kbId, folderId, name, 'document', this.folderIndex(kbId)));
  }

  async documentStatus(actor: ActorContext, kbId: string, documentId: string, signal?: AbortSignal): Promise<KbDocument> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.documentStatus', documentId, async () => {
      await this.requireBase(actor, kbId, 'knowledge.documentStatus');
      const record = this.requireDocuments().get(documentKey(documentId));
      if (!record || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。');
      return this.documentDto(record);
    });
  }

  async listDocuments(
    actor: ActorContext,
    kbId: string,
    filter?: { readonly status?: KbIngestStatus; readonly includeArchived?: boolean },
    signal?: AbortSignal,
  ): Promise<readonly KbDocument[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.listDocuments', kbId, async () => {
      await this.requireBase(actor, kbId, 'knowledge.listDocuments');
      const index = this.folderIndex(kbId);
      const records = this.recordValues(this.requireDocuments())
        .filter((record) => record.kbId === kbId
          && (!filter?.status || record.status === filter.status)
          // 归档文档默认不出现在列表里（M2ex）；要看得显式要求。
          && (filter?.includeArchived === true || record.archivedAt === undefined))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
      return records.map((record) => this.documentDto(record, index));
    });
  }

  async retry(actor: ActorContext, kbId: string, documentId: string, signal?: AbortSignal): Promise<KbDocument> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.retry', documentId, async (note) => {
      signal?.throwIfAborted();
      // Authorization is granted per BASE (the only grantable knowledge resource:
      // `kb-grant-${kb_id}-…`); passing the document id here made every delegated
      // `edit` holder fail a retry as KB_NOT_FOUND. The document id is still the
      // audited resource (see `runAudited` above).
      const base = await this.requireBase(actor, kbId, 'knowledge.retry');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能重试文档。');
      const rule = this.requireRule(base.ingestRuleId);
      const record = this.requireDocuments().get(documentKey(documentId));
      if (!record || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。');
      const plan = planRetry(record, rule.retry.maxAttempts);
      if (plan.action === 'invalid-state') return this.documentDto(record);
      if (plan.action === 'exhausted') {
        // Budget exhausted: the failed document is RETURNED with a persisted
        // warning (contract: "超限返回当前 failed 文档 + 警告") and the retry
        // is audited as denied — it never re-enters pending.
        const updated: KbDocumentRecord = {
          ...record,
          warnings: record.warnings.includes(plan.warning) ? record.warnings : [...record.warnings, plan.warning],
          updatedAt: nowIso(),
        };
        await this.requireDocuments().put(documentKey(documentId), updated);
        note('denied', 'KB_RETRY_EXHAUSTED');
        return this.documentDto(updated);
      }
      const updated: KbDocumentRecord = { ...record, status: 'pending', failure: undefined, updatedAt: nowIso() };
      await this.requireDocuments().put(documentKey(documentId), updated);
      // Requeue → run: the pipeline consumes the next attempt on the write
      // chain after this job returns.
      this.fireIngest(actor, base, rule, documentId);
      return this.documentDto(updated);
    }));
  }

  /**
   * Terminal-only document removal: the record, its chunks and its vectors go,
   * the library asset STAYS (registration/bytes-mode ingest both keep the
   * content truth in the library — the document row is a reference, not the
   * owner). A non-terminal document (pending/parsing/indexing) may still be
   * consumed by a queued ingest run on this same write chain, so removing it
   * would race the pipeline; it is refused with `KB_INGEST_ACTIVE` instead.
   * The consumed operationId is deliberately NOT recycled: a replay keeps
   * surfacing `KB_DUPLICATE` rather than silently re-registering. Archived
   * bases are read-only (same rule as upload/retry).
   */
  async removeDocument(actor: ActorContext, kbId: string, documentId: string, signal?: AbortSignal): Promise<void> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.removeDocument', documentId, async (note) => {
      signal?.throwIfAborted();
      // Same base-scoped authorization as `retry`: grants are per knowledge base,
      // never per document.
      const base = await this.requireBase(actor, kbId, 'knowledge.removeDocument');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能删除文档。');
      const record = this.requireDocuments().get(documentKey(documentId));
      if (!record || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。');
      if (!isIngestTerminal(record.status)) {
        throw new KbError('KB_INGEST_ACTIVE', '文档正在摄取中，完成或失败后才能删除。', { status: record.status });
      }
      for (const [key, chunk] of this.requireChunks().entries()) {
        if (chunk.documentId === documentId) await this.requireChunks().delete(key);
      }
      for (const [key, vector] of this.requireVectors().entries()) {
        if (vector.documentId === documentId) await this.requireVectors().delete(key);
      }
      // library-optional：standalone 直传文档的正文真源在本插件，随文档一并删除。
      if (record.assetId.startsWith('standalone:')) await this.requireStandaloneDocs().delete(documentKey(documentId));
      // 原件自持：文档没了，原件不再被任何记录引用，随文档一起回收（不留磁盘垃圾）。
      if (record.originalPath !== undefined) await this.requireObjects().removeOriginal(record.originalPath);
      await this.requireDocuments().delete(documentKey(documentId));
      // The BM25 index is rebuilt from the chunks table: drop the cached
      // generation so the next search cannot serve deleted chunks.
      this.requireRetrieval().invalidateIndex(base.id);
    }));
  }

  // ------------------------------------------------------------ folders (M2ex)

  private requireFolders(): KnowledgeTable<string, KbFolderRecord> {
    if (!this.folders) throw new Error('knowledge folders domain is not open (KnowledgeManager not initialized).');
    return this.folders;
  }

  /** 库级结构锁（跨进程）：文件夹增删改移与上传的重名判定都在它之内完成。 */
  private structuralLock(kbId: string): FileLock {
    const cached = this.structuralLocks.get(kbId);
    if (cached) return cached;
    const lock = openStructuralLock(this.storageRootPath, kbId);
    this.structuralLocks.set(kbId, lock);
    return lock;
  }

  /** 同级重名的比较口径：忽略首尾空格与大小写——视觉上像重名就不许共存。 */
  private static nameKey(name: string): string {
    return name.trim().toLowerCase();
  }

  /**
   * 一个库的文件夹投影索引：`id → 记录 / 派生路径 / 深度`，一次算好整段复用。
   *
   * 悬空 `parentId` 或成环一律按根处理而不是抛错：出现这种记录只可能是有人手改了
   * 存储文件，此时让界面还能打开，比让整个库打不开更好。
   */
  private folderIndex(kbId: string): FolderIndex {
    const byId = new Map<string, KbFolderRecord>();
    for (const [, record] of this.requireFolders().entries()) {
      if (record.kbId === kbId) byId.set(record.id, record);
    }
    const pathOf = new Map<string, string>();
    const depthOf = new Map<string, number>();
    const resolving = new Set<string>();
    const resolve = (id: string): { path: string; depth: number } => {
      const cached = pathOf.get(id);
      if (cached !== undefined) return { path: cached, depth: depthOf.get(id) ?? 1 };
      const record = byId.get(id);
      if (record === undefined || resolving.has(id)) return { path: '', depth: 0 };
      resolving.add(id);
      const parent = record.parentId === undefined ? { path: '', depth: 0 } : resolve(record.parentId);
      resolving.delete(id);
      const path = parent.path === '' ? record.name : `${parent.path}/${record.name}`;
      pathOf.set(id, path);
      depthOf.set(id, parent.depth + 1);
      return { path, depth: parent.depth + 1 };
    };
    for (const id of byId.keys()) resolve(id);
    return { byId, pathOf, depthOf };
  }

  private folderDto(record: KbFolderRecord, index: FolderIndex): KbFolder {
    return {
      id: record.id,
      kbId: record.kbId,
      ...(record.parentId === undefined ? {} : { parentId: record.parentId }),
      name: record.name,
      path: index.pathOf.get(record.id) ?? record.name,
      depth: index.depthOf.get(record.id) ?? 1,
      owner: { ...record.owner },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  /** 文件夹子树（含自身）的 id 集合。 */
  private descendantsOf(folderId: string, index: FolderIndex): Set<string> {
    const set = new Set<string>([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const record of index.byId.values()) {
        if (set.has(record.id) || record.parentId === undefined) continue;
        if (set.has(record.parentId)) {
          set.add(record.id);
          grew = true;
        }
      }
    }
    return set;
  }

  /** 目标文件夹必须存在且属于本库；缺省 = 根目录。 */
  private assertFolder(kbId: string, folderId: string | undefined, index: FolderIndex): string | undefined {
    if (folderId === undefined) return undefined;
    const record = index.byId.get(folderId);
    if (record === undefined || record.kbId !== kbId) {
      throw new KbError('KB_NOT_FOUND', '文件夹不存在或不属于该知识库。', { folderId });
    }
    return folderId;
  }

  /**
   * 同级重名判定：同一个父文件夹下名字不可重复——文档×文档、文档×文件夹、
   * 文件夹×文件夹都算（大小写不敏感、忽略首尾空格）。
   */
  private findConflict(
    kbId: string,
    parentId: string | undefined,
    name: string,
    kind: KbNameConflictKind,
    index: FolderIndex,
    self?: { readonly documentId?: string; readonly folderId?: string },
  ): KbNameConflict | undefined {
    const key = KnowledgeManager.nameKey(name);
    for (const [, record] of this.requireDocuments().entries()) {
      if (record.kbId !== kbId || record.id === self?.documentId) continue;
      if ((record.folderId ?? undefined) !== parentId) continue;
      if (KnowledgeManager.nameKey(record.name) !== key) continue;
      return {
        name,
        kind,
        existingId: record.id,
        existingName: record.name,
        existingKind: 'document',
        existingStatus: record.status,
        ...(record.archivedAt === undefined ? {} : { existingArchived: true }),
      };
    }
    for (const record of index.byId.values()) {
      if (record.id === self?.folderId) continue;
      if ((record.parentId ?? undefined) !== parentId) continue;
      if (KnowledgeManager.nameKey(record.name) !== key) continue;
      return { name, kind, existingId: record.id, existingName: record.name, existingKind: 'folder' };
    }
    return undefined;
  }

  private findFolderByName(kbId: string, parentId: string | undefined, name: string): KbFolderRecord | undefined {
    const key = KnowledgeManager.nameKey(name);
    for (const [, record] of this.requireFolders().entries()) {
      if (record.kbId !== kbId) continue;
      if ((record.parentId ?? undefined) !== parentId) continue;
      if (KnowledgeManager.nameKey(record.name) === key) return record;
    }
    return undefined;
  }

  /** 共存：追加序号直到同级不再撞名（文档的序号插在扩展名前）。 */
  private suffixedName(
    kbId: string,
    parentId: string | undefined,
    name: string,
    kind: KbNameConflictKind,
    index: FolderIndex,
  ): string {
    const dot = kind === 'document' ? name.lastIndexOf('.') : -1;
    const base = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    for (let sequence = 2; sequence < 1000; sequence += 1) {
      const candidate = `${base}（${sequence}）${extension}`;
      if (this.findConflict(kbId, parentId, candidate, kind, index) === undefined) return candidate;
    }
    throw new KbError('KB_NAME_CONFLICT', '同级重名过多，无法自动追加序号。', { name });
  }

  /** 迁移期的文件夹命名：与同级文档撞名时加 `【文件夹】`，仍撞则再追序号。 */
  private migratedFolderName(kbId: string, parentId: string | undefined, name: string): string {
    const index = this.folderIndex(kbId);
    if (this.findConflict(kbId, parentId, name, 'folder', index) === undefined) return name;
    let candidate = `${name}【文件夹】`;
    for (let sequence = 2; sequence < 1000; sequence += 1) {
      if (this.findConflict(kbId, parentId, candidate, 'folder', index) === undefined) return candidate;
      candidate = `${name}【文件夹】（${sequence}）`;
    }
    return candidate;
  }

  /** 「使用新的」：旧文档归档；旧文件夹删除（其中文档一并归档）。 */
  private async replaceConflict(kbId: string, conflict: KbNameConflict): Promise<void> {
    if (conflict.existingKind === 'document') {
      const stamp = nowIso();
      await this.requireDocuments().updateMany([documentKey(conflict.existingId)], (record) => ({
        ...record,
        archivedAt: stamp,
        updatedAt: stamp,
      }));
      this.requireRetrieval().invalidateIndex(kbId);
      return;
    }
    await this.archiveSubtree(kbId, conflict.existingId);
  }

  /**
   * 按用户选择处理冲突：不带策略或 `abort` → 抛 `KB_NAME_CONFLICT`（客户端据此弹
   * 三选一，带策略重试），`replace` → 归档/删除旧的，`suffix` → 返回追加序号后的名字。
   */
  private async settleConflict(
    kbId: string,
    conflict: KbNameConflict,
    policy: KbConflictPolicy | undefined,
    suffix: () => string,
  ): Promise<string> {
    if (policy === 'replace') {
      await this.replaceConflict(kbId, conflict);
      return conflict.name;
    }
    if (policy === 'suffix') return suffix();
    throw new KbError(
      'KB_NAME_CONFLICT',
      `同一文件夹下已有同名的${conflict.existingKind === 'folder' ? '文件夹' : '文档'}「${conflict.existingName}」。`,
      { conflict },
    );
  }

  /**
   * 归档一个文件夹子树下的全部文档，并删除这些 folder 行；返回归档的文档数。
   *
   * 归档的文档会被**挪到被删文件夹的父级**：folder 行没了，留着旧 `folderId` 就是
   * 悬空引用——打开「显示已归档」时它们会凭空消失（验收时真的踩到了）。
   */
  private async archiveSubtree(kbId: string, folderId: string): Promise<number> {
    const index = this.folderIndex(kbId);
    const doomed = this.descendantsOf(folderId, index);
    const survivorParent = index.byId.get(folderId)?.parentId;
    const stamp = nowIso();
    const pending = [...this.requireDocuments().entries()]
      .filter(([, record]) => record.kbId === kbId
        && record.folderId !== undefined
        && doomed.has(record.folderId)
        && record.archivedAt === undefined)
      .map(([key]) => key);
    if (pending.length > 0) {
      await this.requireDocuments().updateMany(pending, (record) => ({
        ...record,
        archivedAt: stamp,
        updatedAt: stamp,
        folderId: survivorParent,
      }));
    }
    await this.requireFolders().deleteMany([...doomed].map(folderKey));
    this.requireRetrieval().invalidateIndex(kbId);
    return pending.length;
  }

  /** 文件夹名归一化：与文档名同一套规则，去掉路径分隔符与控制字符。 */
  private cleanFolderName(raw: string): string {
    const name = raw.replace(/[\\/]+/g, ' ').replace(/[\u0000-\u001f]/g, '').trim();
    if (!name || name.length > 128) throw new KbError('KB_NAME_INVALID', '文件夹名不合法。');
    return name;
  }

  /**
   * 一次性迁移（幂等）：把历史文档的 `relativePath` 物化成 folder 链并回填 `folderId`。
   *
   * B2-004 的回滚保险：`relativePath` 字段不删，只是不再作为真相。所有文档都已有
   * `folderId` 时直接返回，因此第二遍迁移零写入。
   *
   * 老数据的重名按口径自动消歧、不弹窗：文档之间按 `createdAt`/id 稳定排序，后到者
   * 追加序号；文档与文件夹撞名时给**文件夹**加 `【文件夹】`（文档是用户资产，不改名）。
   */
  private async migrateFolders(): Promise<void> {
    const legacy = [...this.requireDocuments().entries()]
      .filter(([, record]) => record.folderId === undefined && (record.relativePath ?? '').trim() !== '');
    if (legacy.length === 0) return;
    const byBase = new Map<string, string[]>();
    for (const [, record] of legacy) {
      const ids = byBase.get(record.kbId) ?? [];
      ids.push(record.id);
      byBase.set(record.kbId, ids);
    }
    for (const [kbId, documentIds] of byBase) {
      await this.structuralLock(kbId).withLock(async () => {
        const documents = this.requireDocuments();
        const folders = this.requireFolders();
        const stamp = nowIso();
        const chain = new Map<string, string>();
        const updates = new Map<string, KbDocumentRecord>();
        const sorted = [...new Set(documentIds)]
          .map((id) => documents.get(documentKey(id)))
          .filter((record): record is KbDocumentRecord => record !== undefined && record.kbId === kbId && record.folderId === undefined)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
        for (const record of sorted) {
          const segments = (record.relativePath ?? '').split('/').map((part) => part.trim()).filter((part) => part !== '');
          let parentId: string | undefined;
          let prefix = '';
          for (const segment of segments) {
            prefix = prefix === '' ? segment : `${prefix}/${segment}`;
            const cached = chain.get(prefix);
            if (cached !== undefined) {
              parentId = cached;
              continue;
            }
            const existing = this.findFolderByName(kbId, parentId, segment);
            if (existing !== undefined) {
              parentId = existing.id;
              chain.set(prefix, existing.id);
              continue;
            }
            const created: KbFolderRecord = {
              id: randomUUID(),
              kbId,
              ...(parentId === undefined ? {} : { parentId }),
              name: this.migratedFolderName(kbId, parentId, segment),
              owner: record.owner,
              createdAt: record.createdAt,
              updatedAt: stamp,
            };
            await folders.put(folderKey(created.id), created);
            parentId = created.id;
            chain.set(prefix, created.id);
          }
          updates.set(documentKey(record.id), { ...record, folderId: parentId, updatedAt: stamp });
        }
        if (updates.size === 0) return;
        await documents.updateMany([...updates.keys()], (current, key) => updates.get(key) ?? current);
      });
    }
    this.ctx.logger.info('workdsh-knowledge: folders migrated from legacy relativePath (%d document(s)).', legacy.length);
  }

  async listFolders(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<readonly KbFolder[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.listFolders', kbId, async () => {
      await this.requireBase(actor, kbId, 'knowledge.listFolders');
      const index = this.folderIndex(kbId);
      return [...index.byId.values()]
        .map((record) => this.folderDto(record, index))
        .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    });
  }

  async createFolder(actor: ActorContext, kbId: string, input: KbFolderCreateInput, signal?: AbortSignal): Promise<KbFolder> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.createFolder', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.createFolder');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能新建文件夹。');
      const requested = this.cleanFolderName(input.name);
      return this.structuralLock(kbId).withLock(async () => {
        const index = this.folderIndex(kbId);
        const parentId = this.assertFolder(kbId, input.parentId, index);
        const conflict = this.findConflict(kbId, parentId, requested, 'folder', index);
        const name = conflict === undefined
          ? requested
          : await this.settleConflict(kbId, conflict, input.onConflict, () => this.suffixedName(kbId, parentId, requested, 'folder', index));
        const stamp = nowIso();
        const record: KbFolderRecord = {
          id: randomUUID(),
          kbId,
          ...(parentId === undefined ? {} : { parentId }),
          name,
          owner: this.ownerOf(actor),
          createdAt: stamp,
          updatedAt: stamp,
        };
        await this.requireFolders().put(folderKey(record.id), record);
        return this.folderDto(record, this.folderIndex(kbId));
      });
    }));
  }

  async renameFolder(
    actor: ActorContext,
    kbId: string,
    folderId: string,
    rawName: string,
    onConflict?: KbConflictPolicy,
    signal?: AbortSignal,
  ): Promise<KbFolder> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.renameFolder', folderId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.renameFolder');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能重命名文件夹。');
      const requested = this.cleanFolderName(rawName);
      return this.structuralLock(kbId).withLock(async () => {
        const index = this.folderIndex(kbId);
        const record = index.byId.get(folderId);
        if (record === undefined || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文件夹不存在或不属于该知识库。');
        const parentId = record.parentId;
        const conflict = this.findConflict(kbId, parentId, requested, 'folder', index, { folderId });
        const name = conflict === undefined
          ? requested
          : await this.settleConflict(kbId, conflict, onConflict, () => this.suffixedName(kbId, parentId, requested, 'folder', index));
        const next: KbFolderRecord = { ...record, name, updatedAt: nowIso() };
        await this.requireFolders().put(folderKey(folderId), next);
        return this.folderDto(next, this.folderIndex(kbId));
      });
    }));
  }

  async moveFolder(
    actor: ActorContext,
    kbId: string,
    folderId: string,
    targetFolderId?: string,
    onConflict?: KbConflictPolicy,
    signal?: AbortSignal,
  ): Promise<KbFolder> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.moveFolder', folderId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.moveFolder');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能移动文件夹。');
      return this.structuralLock(kbId).withLock(async () => {
        const index = this.folderIndex(kbId);
        const record = index.byId.get(folderId);
        if (record === undefined || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文件夹不存在或不属于该知识库。');
        const target = this.assertFolder(kbId, targetFolderId, index);
        if (target !== undefined && this.descendantsOf(folderId, index).has(target)) {
          throw new KbError('KB_FOLDER_CYCLE', '不能把文件夹移动到它自己或它的子文件夹里。', { folderId, targetFolderId: target });
        }
        const conflict = this.findConflict(kbId, target, record.name, 'folder', index, { folderId });
        const name = conflict === undefined
          ? record.name
          : await this.settleConflict(kbId, conflict, onConflict, () => this.suffixedName(kbId, target, record.name, 'folder', index));
        const next: KbFolderRecord = {
          ...record,
          ...(target === undefined ? { parentId: undefined } : { parentId: target }),
          name,
          updatedAt: nowIso(),
        };
        await this.requireFolders().put(folderKey(folderId), next);
        return this.folderDto(next, this.folderIndex(kbId));
      });
    }));
  }

  /**
   * 多选移动：文档与文件夹可以混选，一次结构锁内完成。
   *
   * 先把整批的冲突都算清楚再落盘——任何一项冲突且没带策略，整批以
   * `KB_NAME_CONFLICT` 失败，不会出现「移了一半」。
   */
  async moveEntries(actor: ActorContext, kbId: string, input: KbMoveInput, signal?: AbortSignal): Promise<void> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.moveEntries', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.moveEntries');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能移动条目。');
      const documentIds = [...new Set(input.documentIds ?? [])];
      const folderIds = [...new Set(input.folderIds ?? [])];
      if (documentIds.length === 0 && folderIds.length === 0) return;
      await this.structuralLock(kbId).withLock(async () => {
        const index = this.folderIndex(kbId);
        const target = this.assertFolder(kbId, input.targetFolderId, index);
        for (const folderId of folderIds) {
          const record = index.byId.get(folderId);
          if (record === undefined || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文件夹不存在或不属于该知识库。', { folderId });
          if (target !== undefined && this.descendantsOf(folderId, index).has(target)) {
            throw new KbError('KB_FOLDER_CYCLE', '不能把文件夹移动到它自己或它的子文件夹里。', { folderId, targetFolderId: target });
          }
        }
        const movedDocuments = documentIds.map((id) => {
          const record = this.requireDocuments().get(documentKey(id));
          if (record === undefined || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。', { documentId: id });
          return record;
        });
        const movedFolders = folderIds.map((id) => index.byId.get(id)!);
        // 目标里已经被占用的名字（即将离开的条目不算占用）。
        const leavingDocuments = new Set(movedDocuments.map((record) => record.id));
        const leavingFolders = new Set(movedFolders.map((record) => record.id));
        const occupied = new Map<string, KbNameConflict>();
        for (const [, record] of this.requireDocuments().entries()) {
          if (record.kbId !== kbId || leavingDocuments.has(record.id)) continue;
          if ((record.folderId ?? undefined) !== target) continue;
          occupied.set(KnowledgeManager.nameKey(record.name), {
            name: record.name, kind: 'document', existingId: record.id, existingName: record.name, existingKind: 'document',
            existingStatus: record.status,
            ...(record.archivedAt === undefined ? {} : { existingArchived: true }),
          });
        }
        for (const record of index.byId.values()) {
          if (leavingFolders.has(record.id)) continue;
          if ((record.parentId ?? undefined) !== target) continue;
          occupied.set(KnowledgeManager.nameKey(record.name), {
            name: record.name, kind: 'folder', existingId: record.id, existingName: record.name, existingKind: 'folder',
          });
        }
        const stamp = nowIso();
        const documentUpdates = new Map<string, KbDocumentRecord>();
        const folderUpdates = new Map<string, KbFolderRecord>();
        const plan = [
          ...movedDocuments.map((record) => ({ kind: 'document' as const, record })),
          ...movedFolders.map((record) => ({ kind: 'folder' as const, record })),
        ];
        for (const item of plan) {
          const key = KnowledgeManager.nameKey(item.record.name);
          let name = item.record.name;
          const conflict = occupied.get(key);
          if (conflict !== undefined) {
            const policy = input.onConflict;
            if (policy === 'replace') {
              await this.replaceConflict(kbId, conflict);
              occupied.delete(key);
            } else if (policy === 'suffix') {
              name = this.suffixedName(kbId, target, item.record.name, item.kind, this.folderIndex(kbId));
            } else {
              throw new KbError(
                'KB_NAME_CONFLICT',
                `目标文件夹里已有同名的${conflict.existingKind === 'folder' ? '文件夹' : '文档'}「${conflict.existingName}」。`,
                { conflict },
              );
            }
          }
          occupied.set(KnowledgeManager.nameKey(name), {
            name, kind: item.kind, existingId: item.record.id, existingName: name, existingKind: item.kind,
          });
          if (item.kind === 'document') {
            const record = item.record as KbDocumentRecord;
            documentUpdates.set(documentKey(record.id), {
              ...record, name, folderId: target, updatedAt: stamp,
            });
          } else {
            const record = item.record as KbFolderRecord;
            folderUpdates.set(folderKey(record.id), {
              ...record, name, parentId: target, updatedAt: stamp,
            });
          }
        }
        if (documentUpdates.size > 0) {
          await this.requireDocuments().updateMany([...documentUpdates.keys()], (current, key) => documentUpdates.get(key) ?? current);
        }
        if (folderUpdates.size > 0) {
          await this.requireFolders().updateMany([...folderUpdates.keys()], (current, key) => folderUpdates.get(key) ?? current);
        }
      });
    }));
  }

  async deleteFolder(actor: ActorContext, kbId: string, folderId: string, signal?: AbortSignal): Promise<number> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.deleteFolder', folderId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.deleteFolder');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能删除文件夹。');
      return this.structuralLock(kbId).withLock(async () => {
        const index = this.folderIndex(kbId);
        const record = index.byId.get(folderId);
        if (record === undefined || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文件夹不存在或不属于该知识库。');
        return this.archiveSubtree(kbId, folderId);
      });
    }));
  }

  async archiveDocuments(actor: ActorContext, kbId: string, documentIds: readonly string[], signal?: AbortSignal): Promise<number> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.archiveDocuments', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.archiveDocuments');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能归档文档。');
      const stamp = nowIso();
      const targets = [...new Set(documentIds)].filter((id) => {
        const record = this.requireDocuments().get(documentKey(id));
        if (record === undefined || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。', { documentId: id });
        return record.archivedAt === undefined;
      });
      if (targets.length === 0) return 0;
      const updated = await this.requireDocuments().updateMany(targets.map(documentKey), (record) => ({
        ...record, archivedAt: stamp, updatedAt: stamp,
      }));
      this.requireRetrieval().invalidateIndex(kbId);
      return updated;
    }));
  }

  async restoreDocuments(actor: ActorContext, kbId: string, documentIds: readonly string[], signal?: AbortSignal): Promise<number> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.restoreDocuments', kbId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.restoreDocuments');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能恢复文档。');
      const stamp = nowIso();
      const targets = [...new Set(documentIds)].filter((id) => {
        const record = this.requireDocuments().get(documentKey(id));
        if (record === undefined || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。', { documentId: id });
        return record.archivedAt !== undefined;
      });
      if (targets.length === 0) return 0;
      const updated = await this.requireDocuments().updateMany(targets.map(documentKey), (record) => {
        const { archivedAt: _archivedAt, ...rest } = record;
        return { ...rest, updatedAt: stamp };
      });
      this.requireRetrieval().invalidateIndex(kbId);
      return updated;
    }));
  }

  // ------------------------------------------------------- preview & library bridge

  /**
   * Chunk preview for an ALREADY-INGESTED document (v8 semantics): read the
   * document's library revision through the SAME `readText` source the ingest
   * pipeline uses (single content truth, chunk offsets stay comparable), then
   * run the shared chunking pipeline. Zero persistence: no tables are
   * touched, no retry budget is consumed, no audit mutation beyond the read
   * row itself. Read-only on an archived base stays allowed (same rule as
   * `listDocuments`).
   */
  async downloadOriginal(
    actor: ActorContext,
    kbId: string,
    documentId: string,
    signal?: AbortSignal,
  ): Promise<{ readonly fileName: string; readonly mediaType: string; readonly bytes: Uint8Array }> {
    assertActorContext(actor);
    return this.runAudited(actor, 'knowledge.downloadOriginal', documentId, async () => {
      signal?.throwIfAborted();
      await this.requireBase(actor, kbId, 'knowledge.downloadOriginal');
      const record = this.requireDocuments().get(documentKey(documentId));
      if (!record || record.kbId !== kbId) {
        throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。');
      }
      if (record.originalPath === undefined) {
        throw new KbError(
          'KB_ORIGINAL_MISSING',
          '该文档没有留存原件（共享存储启用前上传的历史记录只保留了转换后的正文），请重新上传后重试。',
        );
      }
      const bytes = this.requireObjects().readOriginal(record.originalPath);
      if (bytes === undefined) {
        // 原件被外部清理过：明确说清楚，绝不用空字节冒充成功。
        throw new KbError('KB_ORIGINAL_MISSING', `原件文件已丢失（${record.originalPath}），请重新上传后重试。`);
      }
      return { fileName: record.name, mediaType: record.mediaType ?? mediaTypeOf(record.name), bytes };
    });
  }

  async previewDocument(
    actor: ActorContext,
    kbId: string,
    documentId: string,
    overrides?: Partial<KbChunkConfig>,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<KnowledgeService['previewDocument']>>> {
    assertActorContext(actor);
    return this.runAudited(actor, 'knowledge.previewDocument', documentId, async () => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.previewDocument');
      const rule = this.requireRule(base.ingestRuleId);
      const record = this.requireDocuments().get(documentKey(documentId));
      if (!record || record.kbId !== kbId) throw new KbError('KB_NOT_FOUND', '文档不存在或不属于该知识库。');
      if (!isIngestTerminal(record.status)) {
        throw new KbError('KB_PARSE_FAILED', `文档正在解析中（当前状态：${record.status}），完成后即可分块预览。`);
      }
      // Converted markdown from the library — same call shape as the ingest
      // run (step 2), so preview coordinates always match stored chunks.
      const markdown = await this.readDocumentText(actor, base, record, signal);
      return this.requireChunking().previewConverted(actor, base.id, rule, { markdown }, overrides, signal);
    });
  }

  /**
   * Library node enumeration for the page's「从资料库登记」picker: a read-only
   * passthrough to the injected `LibraryService.list`. Authorization and
   * visibility are decided by the library service against the actor; this
   * method copies nothing and caches nothing.
   */
  async listLibraryNodes(actor: ActorContext, parentId?: string, signal?: AbortSignal): Promise<readonly LibraryTreeEntry[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    // library-optional：资料库未安装时明确拒绝（UI 已隐藏入口；工具调用得到可辨识错误）。
    const library = this.requireLibrary();
    return this.runAudited(actor, 'knowledge.listLibraryNodes', parentId ?? 'library-root', async () =>
      library.list(actor, parentId, signal));
  }

  async search(actor: ActorContext, query: KbQuery, signal?: AbortSignal): Promise<readonly KbCitation[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.search', query.kbId, async () => {
      const base = await this.requireBase(actor, query.kbId, 'knowledge.search');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不参与检索。');
      const rule = this.requireRule(base.ingestRuleId);
      return this.requireRetrieval().search(actor, base, rule, query, signal);
    });
  }

  async createSession(actor: ActorContext, kbId: string, title?: string, signal?: AbortSignal): Promise<KbSession> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.createSession', kbId, async () => {
      const base = await this.requireBase(actor, kbId, 'knowledge.createSession');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不能创建会话。');
      return this.requireQa().createSession(actor, base, title);
    });
  }

  async listSessions(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<readonly KbSession[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.listSessions', kbId, async () => {
      // Archival keeps reads working (archival test semantics) — listing a
      // session history of an archived base is a read.
      const base = await this.requireBase(actor, kbId, 'knowledge.listSessions');
      return this.requireQa().listSessions(actor, base.id);
    });
  }

  /**
   * `options.numbering`：可选编号注入（工具层轮次级注册表按 chunkKey
   * 分配/复用的会话轮次全局编号），使 `kb_ask` context 的 [n] 与来源投影同号；
   * 页面 Remote 不传，保持 per-call 编号。
   */
  async ask(
    actor: ActorContext,
    query: KbQuery,
    sessionId?: string,
    signal?: AbortSignal,
    options?: { readonly numbering?: (citation: KbCitation, ordinal: number) => number },
  ): Promise<KbAnswer> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.ask', query.kbId, async () => {
      const base = await this.requireBase(actor, query.kbId, 'knowledge.ask');
      if (base.status === 'archived') throw new KbError('KB_NOT_FOUND', '知识库已归档，不参与问答。');
      const rule = this.requireRule(base.ingestRuleId);
      const citations = await this.requireRetrieval().search(actor, base, rule, query, signal);
      // The session is resolved only after the search succeeded so a failed
      // ask does not litter auto sessions.
      const session = await this.requireQa().resolveSession(actor, base, sessionId);
      const answer = this.requireQa().assembleAnswer(query.text, citations, session.id, options?.numbering);
      await this.requireQa().touchSession(session.id);
      return answer;
    });
  }

  /**
   * Composer selection: replace the whole ticked-base set of ONE Harness
   * session. Every id goes through `requireBase`, which now runs the
   * per-action authorization too — a base the actor may not read is masked as
   * `KB_NOT_FOUND` before anything is written. Only the id list is
   * persisted; duplicate ids collapse.
   */
  async setTaskSelection(actor: ActorContext, sessionId: string, kbIds: readonly string[], signal?: AbortSignal): Promise<readonly KbTaskReference[]> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.setTaskSelection', sessionId || actor.principalId, async () => {
      signal?.throwIfAborted();
      const cleanSessionId = sessionId.trim();
      if (!cleanSessionId || cleanSessionId.length > 256) {
        throw new KbError('KB_NOT_FOUND', '会话标识不合法。', { field: 'sessionId' });
      }
      const unique = [...new Set(kbIds)];
      if (unique.length > 32) throw new KbError('KB_TOO_LARGE', '单个会话最多勾选 32 个知识库。', { limit: 32 });
      for (const kbId of unique) await this.requireBase(actor, kbId, 'knowledge.setTaskSelection');
      const record: KbSelectionRecord = {
        sessionId: cleanSessionId,
        organizationId: actor.organizationId,
        principalId: actor.principalId,
        kbIds: unique,
        selectedAt: nowIso(),
      };
      await this.requireSelections().put(selectionKey(cleanSessionId), record);
      return this.selectionRefs(actor, record);
    }));
  }

  async taskSelection(actor: ActorContext, sessionId: string, signal?: AbortSignal): Promise<readonly KbTaskReference[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.taskSelection', sessionId || actor.principalId, async () => {
      const record = this.requireSelections().get(selectionKey(sessionId));
      if (!record) return [];
      // Isolation truth is the stored owner, never the caller-supplied session
      // id: another principal's row is invisible (empty), not an error.
      if (record.organizationId !== actor.organizationId) throw new KbError('KB_UNAUTHORIZED', '跨组织访问被拒绝。');
      if (record.principalId !== actor.principalId) return [];
      return this.selectionRefs(actor, record);
    });
  }

  /**
   * 默认问答库：按主体持久化的一组库 id，新建对话时自动带入。
   *
   * 与 `taskSelection` 的区别是作用域：那是「这一次会话选了哪几个库」，这是
   * 「我习惯用哪几个库」。键是 `${organizationId}:${principalId}`，因此跨会话、
   * 跨设备（同一共享存储根）都一致，且不会串到别人身上。
   */
  async defaultSelection(actor: ActorContext, signal?: AbortSignal): Promise<readonly KbTaskReference[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    const record = this.requireDefaults().get(defaultSelectionKey(actor.organizationId, actor.principalId));
    if (!record) return [];
    return this.selectionRefsOf(actor, record.kbIds);
  }

  /** 整组覆盖默认问答库；空数组即清除。只接受当前主体可读的库。 */
  async setDefaultSelection(actor: ActorContext, kbIds: readonly string[], signal?: AbortSignal): Promise<readonly KbTaskReference[]> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.setDefaultSelection', actor.principalId, async () => {
      signal?.throwIfAborted();
      const unique = [...new Set(kbIds)];
      if (unique.length > 32) throw new KbError('KB_TOO_LARGE', '默认问答库最多 32 个。', { limit: 32 });
      for (const kbId of unique) await this.requireBase(actor, kbId, 'knowledge.setDefaultSelection');
      const key = defaultSelectionKey(actor.organizationId, actor.principalId);
      if (unique.length === 0) {
        await this.requireDefaults().delete(key);
        return [];
      }
      const record: KbDefaultSelectionRecord = {
        organizationId: actor.organizationId,
        principalId: actor.principalId,
        kbIds: unique,
        updatedAt: nowIso(),
      };
      await this.requireDefaults().put(key, record);
      return this.selectionRefsOf(actor, unique);
    }));
  }

  // ----------------------------------------------------------------- internals
  /**
   * KB-06 manual wiring seam (tests / direct wiring): swap the whole config
   * object and DETACH the live settings accessor — an explicit manual wiring
   * takes control back from the settings scope. The retrieval service re-reads
   * the config on every use, so a swap takes effect for the next call with no
   * restart. Production wiring installs the LIVE accessor via
   * {@link configureRetrievalSource} instead and never calls this.
   */
  configureRetrieval(config: RetrievalConfig): void {
    this.retrievalSource = undefined;
    this.retrievalConfig = config;
  }

  /**
   * KB-06 live wiring (production): install an accessor that re-reads the
   * plugin's volatile settings references on EVERY retrieval/index use. The
   * loader commits settings saves into the running references in place, so the
   * next operation sees the new endpoint with no restart and no reliance on
   * `loader/volatile-update` delivery (which reaches the owning fiber only).
   */
  configureRetrievalSource(source: () => RetrievalConfig): void {
    this.retrievalSource = source;
  }

  /** KB-06 wiring seam: the settings scope attaches the official credential resolver (see the field note). */
  attachCredentialResolver(resolve: (credentialRef: string) => Promise<string | undefined>): void {
    this.credentialResolver = resolve;
  }

  private requireRetrieval(): RetrievalService {
    if (!this.retrieval) throw new Error('knowledge retrieval service is not constructed (KnowledgeManager not initialized).');
    return this.retrieval;
  }

  private requireQa(): QaService {
    if (!this.qa) throw new Error('knowledge qa service is not constructed (KnowledgeManager not initialized).');
    return this.qa;
  }

  private requireChunking(): ChunkingService {
    if (!this.chunking) throw new Error('knowledge chunking service is not constructed (KnowledgeManager not initialized).');
    return this.chunking;
  }

  private requireChunks(): KnowledgeTable<string, KbChunkRecord> {
    if (!this.chunks) throw new Error('knowledge chunks table is not open (KnowledgeManager not initialized).');
    return this.chunks;
  }

  private requireVectors(): KnowledgeTable<string, KbVectorRecord> {
    if (!this.vectors) throw new Error('knowledge vectors table is not open (KnowledgeManager not initialized).');
    return this.vectors;
  }

  /**
   * Fire-and-forget ingest dispatch (the OCR dispatcher precedent): the run is
   * queued on the SAME single write chain (so it never interleaves with a
   * mutating operation) but the caller — upload/retry — returns the pending
   * record immediately. `runIngestPipeline` never rejects: it captures every
   * failure into the document record; the catch only silences framework faults
   * outside the pipeline.
   */
  private fireIngest(actor: ActorContext, base: KnowledgeBaseRecord, rule: IngestRuleRecord, documentId: string): void {
    void this.enqueue(() => this.runIngestPipeline(actor, base, rule, documentId)).catch(() => {});
  }

  /**
   * The KB-05 ingest run: `pending → parsing → indexing → ready`. The attempt
   * is consumed at run start (pending→parsing) — admission rejections never
   * reach this path, and a requeued retry consumes its next attempt here.
   *
   * Steps: capture `hadVectors` BEFORE dropping the document's rebuildable
   * leftovers (the explicit-rebuild transition flag for the vector store),
   * read the converted markdown from the library (the single content source),
   * chunk + validate, persist chunks, optionally embed + persist vectors, and
   * mark ready. ANY failure — including an abort, recorded deliberately as
   * `KB_INDEX_FAILED` with a cancellation note (documented compromise: the run
   * has already consumed its attempt) — lands the document in `failed`. The
   * BM25 index handle for the kb is invalidated in `finally` so the next
   * search rebuilds from the new chunks.
   */
  private async runIngestPipeline(actor: ActorContext, base: KnowledgeBaseRecord, rule: IngestRuleRecord, documentId: string): Promise<void> {
    const documents = this.requireDocuments();
    const record = documents.get(documentKey(documentId));
    if (!record || record.kbId !== base.id || record.status !== 'pending') return;
    // ONE scan of the vector store covers three needs: this document's stale
    // vector keys (dropped in step 1), the explicit-rebuild flag, and the kb's
    // surviving vectors (the `indexDocumentVectors` generation gate + ceiling).
    // Deletion only ever removes this document's rows, so `remaining` captured
    // here already equals the post-drop store.
    const staleVectorKeys: string[] = [];
    const remainingVectors: KbVectorRecord[] = [];
    for (const [key, vector] of this.requireVectors().entries()) {
      if (vector.documentId === documentId) {
        staleVectorKeys.push(key);
        continue;
      }
      if (vector.kbId === base.id) remainingVectors.push(vector);
    }
    const prior: PriorVectorState = { hadVectors: staleVectorKeys.length > 0, remaining: remainingVectors };
    const started: KbDocumentRecord = { ...record, status: 'parsing', attempts: record.attempts + 1, updatedAt: nowIso() };
    await documents.put(documentKey(documentId), started);
    try {
      // 1. Drop rebuildable leftovers from any previous run (chunks + vectors).
      for (const [key, chunk] of this.requireChunks().entries()) {
        if (chunk.documentId === documentId) await this.requireChunks().delete(key);
      }
      for (const key of staleVectorKeys) {
        await this.requireVectors().delete(key);
      }
      // 2. Document text (single content source, see readDocumentText).
      const markdown = await this.readDocumentText(actor, base, started);
      // 3. Chunk + validate (KB_CHUNK_LIMIT from the engine propagates as-is).
      const budget = resolveEffectiveBudget(rule.chunk, markdown);
      const engine = chunkMarkdown(markdown, {
        size: budget.size,
        overlap: budget.overlap,
        separators: rule.chunk.separators,
        maxChunks: rule.chunk.maxChunks,
      });
      const report = validateChunkQuality({ chunks: engine.chunks, size: budget.size, totalCodePoints: engine.totalCodePoints });
      if (report.failure) throw new KbError(report.failure.code, report.failure.message);
      // 4. Persist chunks + advance to indexing.
      const chunkRecords: KbChunkRecord[] = engine.chunks.map((piece, ordinal) => ({
        id: randomUUID(),
        documentId,
        kbId: base.id,
        ordinal,
        content: piece.content,
        ...(piece.contextHeader === undefined ? {} : { contextHeader: piece.contextHeader }),
        start: piece.start,
        end: piece.end,
      }));
      for (const chunk of chunkRecords) {
        await this.requireChunks().put(chunkKey(chunk.id), chunk);
      }
      await documents.put(documentKey(documentId), { ...started, status: 'indexing', chunkCount: chunkRecords.length, updatedAt: nowIso() });
      // 5. Optional vector indexing (KB-05: no BM25 fallback on failure).
      if (rule.indexing.vector) {
        await this.requireRetrieval().indexDocumentVectors(base, rule, started, chunkRecords, prior);
      }
      // 6. Ready: merge validator warnings without duplicates.
      const warnings = [...new Set([...started.warnings, ...report.warnings])];
      await documents.put(documentKey(documentId), { ...started, status: 'ready', chunkCount: chunkRecords.length, warnings, updatedAt: nowIso() });
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      const failure = aborted
        ? { code: 'KB_INDEX_FAILED' as const, message: '任务已中止：入库运行被取消（本次尝试已消耗）。' }
        : error instanceof KbError
          ? { code: error.code, message: error.message }
          : { code: 'KB_INDEX_FAILED' as const, message: `入库运行失败：${errorMessage(error)}` };
      const current = documents.get(documentKey(documentId)) ?? started;
      await documents.put(documentKey(documentId), { ...current, status: 'failed', failure, updatedAt: nowIso() });
    } finally {
      this.requireRetrieval().invalidateIndex(base.id);
    }
  }

  private async runAudited<T>(
    actor: ActorContext,
    action: KbAction,
    resourceId: string,
    job: (note: (outcome: AuditOutcome, code: string) => void) => Promise<T>,
  ): Promise<T> {
    const resource = this.resource(resourceId);
    let outcome: AuditOutcome = 'succeeded';
    let code = 'knowledge/ok';
    const note = (nextOutcome: AuditOutcome, nextCode: string) => {
      outcome = nextOutcome;
      code = nextCode;
    };
    try {
      const result = await job(note);
      await this.audit(actor, action, resource, outcome, code);
      return result;
    } catch (error) {
      if (error instanceof KbError) {
        // a masked authorization deny is reported to the caller as
        // `KB_NOT_FOUND`, but the audit row keeps the REAL reason code and the
        // denied outcome (existence is hidden from the caller, not from audit).
        const maskedCode = error.details.decisionCode;
        if (error.details.masked === true && typeof maskedCode === 'string') {
          outcome = 'denied';
          code = maskedCode;
        } else {
          outcome = error.code === 'KB_UNAUTHORIZED' ? 'denied' : 'failed';
          code = error.code;
        }
      } else {
        outcome = 'failed';
        code = 'knowledge/internal-error';
      }
      try {
        await this.audit(actor, action, resource, outcome, code);
      } catch {
        // The original error carries the client-visible truth; an audit sink
        // failure must not mask it on the failure path.
      }
      throw error;
    }
  }

  private async audit(actor: ActorContext, action: KbAction, resource: ResourceRef, outcome: AuditOutcome, code: string): Promise<void> {
    await this.governance.auditAppend({
      id: randomUUID(),
      occurredAt: nowIso(),
      requestId: actor.requestId,
      principalId: actor.principalId,
      organizationId: actor.organizationId,
      action,
      target: resource,
      outcome,
      code,
      ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
    });
  }

  private async authorize(actor: ActorContext, action: KbAction, resource: ResourceRef, owner: ResourceOwner): Promise<void> {
    const decision = await this.governance.authorize(actor, actionAccess(action), resource, owner);
    if (decision.effect !== 'allow') {
      // The deny itself is audited by runAudited (outcome 'denied').
      throw new KbError('KB_UNAUTHORIZED', '授权未通过。', {
        requiredAction: actionAccess(action),
        decisionCode: decision.code,
      });
    }
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job);
    this.tail = result.then(noop, noop);
    return result;
  }

  private resource(id: string): ResourceRef {
    return { domain: KNOWLEDGE_RESOURCE_DOMAIN, id };
  }

  private ownerOf(actor: ActorContext, scope: KbBaseScope = 'personal'): ResourceOwner {
    return Object.freeze({ organizationId: actor.organizationId, ownerPrincipalId: actor.principalId, scope });
  }

  /**
   * KB 内容面的 library 执行主体（2026-10-24 三级权限配套修复）：library 是按
   * 主体隔离的个人空间（`stateKey(org, principalId)`），而 KB 的 folder 与直接
   * 上传资产都落在创建者（`base.owner.ownerPrincipalId`，含 organization 库——
   * 创建者即记录的 ownerPrincipalId）的 library 里。已通过 KB 授权的真实调用方，
   * 其导入/摄取读取以 KB owner 主体执行；这是服务端内部存储归属语义，不改变
   * 鉴权边界——真实 actor 仍在本层完成 `requireBase`/authorize 与审计，library
   * 不审计。attach 登记式文档的资产可能落在登记人 library，读取处按登记人
   * actor 回退（见 `readDocumentText`）。
   */
  private libraryActor(actor: ActorContext, base: KnowledgeBaseRecord): ActorContext {
    return actor.principalId === base.owner.ownerPrincipalId
      ? actor
      : { ...actor, principalId: base.owner.ownerPrincipalId, resolvedBy: 'workdsh-knowledge/on-behalf-owner' };
  }

  /**
   * 读取文档正文的统一入口，按序取第一个可用来源：
   * 1. 直传文档：上传时转好的正文（`standalone` 表）；
   * 2. 有共享原件的登记文档：从 `objects/` 原件现转——不依赖登记人的私有资料库，
   *    任何成员都能重试与预览；
   * 3. 旧登记记录：回落到资料库 `readText`（先按库 owner，再按调用方）。
   */
  private async readDocumentText(actor: ActorContext, base: KnowledgeBaseRecord, record: KbDocumentRecord, signal?: AbortSignal): Promise<string> {
    if (record.assetId.startsWith('standalone:')) {
      const blob = this.requireStandaloneDocs().get(documentKey(record.id));
      if (blob === undefined) throw mapConversionFailure(new Error(`standalone 文档正文缺失：${record.id}`));
      return blob.text;
    }
    const kind = extensionKinds[extname(record.name).toLowerCase()];
    const original = record.originalPath === undefined ? undefined : this.requireObjects().readOriginal(record.originalPath);
    if (kind !== undefined && original !== undefined) {
      try {
        return (await convertToMarkdown(kind, original, signal)).markdown;
      } catch (error) {
        throw mapConversionFailure(error);
      }
    }
    try {
      return await this.requireLibrary().readText(this.libraryActor(actor, base), record.assetId, record.revisionId, signal);
    } catch (ownerError) {
      if (actor.principalId === base.owner.ownerPrincipalId) throw mapConversionFailure(ownerError);
      try {
        return await this.requireLibrary().readText(actor, record.assetId, record.revisionId, signal);
      } catch (error) {
        throw mapConversionFailure(error);
      }
    }
  }

  private requireStandaloneDocs(): KnowledgeTable<string, { readonly text: string }> {
    if (!this.standaloneDocs) throw new Error('knowledge standalone docs table is not open (KnowledgeManager not initialized).');
    return this.standaloneDocs;
  }

  /**
   * Creating an `organization` base is an organization-administration act, so
   * the ADR-0035 §5 role gate must be applied explicitly. `authorize` cannot
   * express it on this path: the creator IS the recorded `ownerPrincipalId`
   *, so `access/resource-owner` would allow any member before the role
   * branch is ever reached. Personal bases stay untouched — there the creator
   * really does own the only copy.
   */
  private assertOrganizationCreateRole(actor: ActorContext): void {
    const membership = this.governance.membership(actor.organizationId, actor.principalId);
    if (membership?.state === 'active' && (membership.role === 'owner' || membership.role === 'admin')) return;
    throw new KbError('KB_UNAUTHORIZED', '授权未通过。', {
      requiredAction: 'manage',
      decisionCode: 'access/organization-role',
    });
  }

  private owns(owner: ResourceOwner, actor: ActorContext): boolean {
    return owner.organizationId === actor.organizationId && owner.ownerPrincipalId === actor.principalId;
  }

  /**
   * 组织所有者（仅 owner 角色，不含 admin）对同组织全部知识库拥有「查看」旁路
   *：owner 可见/可读组织内所有库，含成员 personal 库；
   * 旁路只覆盖 read 语义，manage 仍走常规授权。
   */
  private isOrganizationOwner(actor: ActorContext): boolean {
    const membership = this.governance.membership(actor.organizationId, actor.principalId);
    return membership?.state === 'active' && membership.role === 'owner';
  }

  private requireBases(): KnowledgeTable<string, KnowledgeBaseRecord> {
    if (!this.bases) throw new Error('knowledge bases domain is not open (KnowledgeManager not initialized).');
    return this.bases;
  }

  private requireSelections(): KnowledgeTable<string, KbSelectionRecord> {
    if (!this.selections) throw new Error('knowledge selections table is not open (KnowledgeManager not initialized).');
    return this.selections;
  }

  /**
   * Resolve a stored id list into display references. Titles/status are read
   * from the `bases` table at call time (the selection row never caches them),
   * and bases that vanished, were archived or dropped out of the caller's
   * visibility set drop out — an archived base is read-only, so the composer
   * must not offer it for Q/A. Visibility is the SAME `visibleBases`
   * predicate as `listBases`: a revoked grant removes the base
   * here too instead of being silently kept.
   */
  private async selectionRefs(actor: ActorContext, record: KbSelectionRecord): Promise<readonly KbTaskReference[]> {
    return this.selectionRefsOf(actor, record.kbIds, record.sessionId, record.selectedAt);
  }

  /**
   * 把一组库 id 解析成展示引用（会话勾选与默认问答库共用一份）。
   *
   * @param actor 调用主体（可见性判定用）。
   * @param kbIds 库里保存的 id 列表。
   * @param sessionId 引用所属会话（默认问答库没有会话，省略）。
   * @param selectedAt 上次选择时间（默认问答库用 `updatedAt`）。
   */
  private async selectionRefsOf(
    actor: ActorContext,
    kbIds: readonly string[],
    sessionId?: string,
    selectedAt: string = nowIso(),
  ): Promise<readonly KbTaskReference[]> {
    const references: KbTaskReference[] = [];
    for (const kbId of kbIds) {
      const base = this.requireBases().get(baseKey(kbId));
      if (!base || base.status !== 'active') continue;
      if (!(await this.canReadBase(actor, base))) continue;
      references.push({
        ...(sessionId === undefined ? {} : { sessionId }),
        kbId,
        title: base.title,
        status: base.status,
        selectedAt,
      });
    }
    return references;
  }

  /** 默认问答库表（与 `selections` 同在 bases 域）。 */
  private requireDefaults(): KnowledgeTable<string, KbDefaultSelectionRecord> {
    if (!this.defaults) throw new Error('knowledge defaults table is not open (KnowledgeManager not initialized).');
    return this.defaults;
  }

  private requireRules(): KnowledgeTable<string, IngestRuleRecord> {
    if (!this.rules) throw new Error('knowledge rules table is not open (KnowledgeManager not initialized).');
    return this.rules;
  }

  private requireDocuments(): KnowledgeTable<string, KbDocumentRecord> {
    if (!this.documents) throw new Error('knowledge documents domain is not open (KnowledgeManager not initialized).');
    return this.documents;
  }

  /**
   * Authorization-first base resolution. Order is
   * fixed: organization assert → load the record → authorize the action → only
   * an allowed decision returns the record.
   *
   * - Cross-organization stays the LOUD `KB_UNAUTHORIZED` backstop.
   * - A same-organization deny is masked outward as `KB_NOT_FOUND` so another
   *   member's base existence never leaks; the real `decisionCode` travels in
   *   `details` and `runAudited` writes it to the audit row.
   */
  private async requireBase(
    actor: ActorContext,
    kbId: string,
    action: KbAction = 'knowledge.getBase',
    resourceId: string = kbId,
  ): Promise<KnowledgeBaseRecord> {
    assertActorContext(actor);
    const record = this.requireBases().get(baseKey(kbId));
    if (!record) throw new KbError('KB_NOT_FOUND', '知识库不存在或不属于当前主体。');
    assertSameOrganization(actor, record.owner);
    const decision = await this.governance.authorize(actor, actionAccess(action), this.resource(resourceId), record.owner);
    if (decision.effect !== 'allow') {
      // 组织 owner 只读旁路：查看语义（read）放行；manage 类操作仍按常规授权
      // 掩码拒绝（2026-10-25 用户决定：owner 可查看所有知识库）。
      if (actionAccess(action) === 'read' && this.isOrganizationOwner(actor)) return record;
      throw new KbError('KB_NOT_FOUND', '知识库不存在或不属于当前主体。', {
        masked: true,
        requiredAction: actionAccess(action),
        decisionCode: decision.code,
      });
    }
    return record;
  }

  /**
   * 可见性谓词（`listBases` / `summarizeBases` / `selectionRefs` 共用一份）：
   * **同组织即可见**，跨组织不可见。
   *
   * M2 起不再有「按 owner 过滤 + visibleResources 枚举」两段式：那是团队授权模型
   * 的产物，与本产品「一个实例 = 一个组织，全员共库」冲突。授权判定本身仍走
   * adapter（它对同组织一律 allow、跨组织 deny），所以这里只要比组织即可，
   * 但保持经 `authorize` 走一遍，让 M3 接入资源级 grant 时只有一个改动点。
   */
  private async canReadBase(actor: ActorContext, record: KnowledgeBaseRecord): Promise<boolean> {
    // 可见性谓词必须 FILTER，绝不抛错：枚举页面上出现的跨组织 id 只是不可见，
    // 直接访问的响铃式 `KB_UNAUTHORIZED` 仍由 `requireBase` 负责。
    if (actor.organizationId !== record.owner.organizationId) return false;
    const decision = await this.governance.authorize(actor, 'read', this.resource(record.id), record.owner);
    return decision.effect === 'allow';
  }

  /**
   * 可见库集合：本组织内全部未归档库，逐个过 `canReadBase`。
   *
   * M2 定案：同一实例内的成员看到同一份知识库集合，不再按
   * `ownerPrincipalId` 分半区，也不再需要 `visibleResources` 枚举——那套「自己
   * 的 ∪ 被别人显式授权的」模型在「全员共库」下退化成一个组织过滤。
   * `organizationHalfWithheld` 保留在返回类型里（调用方仍在读），但共享实例下
   * 永远为 `false`。
   */
  private async visibleBases(
    actor: ActorContext,
    _signal?: AbortSignal,
  ): Promise<{ records: readonly KnowledgeBaseRecord[]; organizationHalfWithheld: boolean }> {
    const visible: KnowledgeBaseRecord[] = [];
    for (const record of this.recordValues(this.requireBases())) {
      if (await this.canReadBase(actor, record)) visible.push(record);
    }
    return { records: this.sortBases(visible), organizationHalfWithheld: false };
  }

  private sortBases(records: readonly KnowledgeBaseRecord[]): readonly KnowledgeBaseRecord[] {
    return [...records].sort(
      (left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
  }

  private requireRule(ruleId: string): IngestRuleRecord {
    const rule = this.requireRules().get(ruleKey(ruleId));
    if (!rule) throw new Error(`ingest rule record '${ruleId}' is missing (base/rule inconsistency).`);
    return rule;
  }

  /** 描述归一化：去首尾空白，上限 1024 字符；空串即「未填写」。 */
  private cleanDescription(raw: string | undefined): string {
    const clean = (raw ?? '').trim();
    if (clean.length > 1024) throw new KbError('KB_NAME_INVALID', '知识库描述不能超过 1024 个字符。');
    return clean;
  }

  private cleanDocumentName(raw: string): string {
    const name = raw.replace(/[\\/]+/g, ' ').replace(/[\u0000-\u001f]/g, '').trim();
    if (!name || name.length > 256) throw new KbError('KB_NAME_INVALID', '文档名不合法。');
    return name;
  }

  /** Admission precheck (Design B): synchronous `KbError`, no record, no asset. */
  private assertAdmission(rule: IngestRuleRecord, name: string, sizeBytes: number | undefined, metadata: KbMetadata | undefined): void {
    const extension = (name.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase();
    if (!rule.formats.includes(extension)) {
      throw new KbError('KB_FORMAT_REJECTED', '文件格式不在知识库准入白名单内。', {
        format: extension || '(none)',
        allowed: [...rule.formats],
      });
    }
    if (rule.namePattern && !this.nameMatcher(rule.namePattern).test(name)) {
      throw new KbError('KB_NAME_INVALID', '文档名不符合命名规则。', { namePattern: rule.namePattern });
    }
    this.assertSize(rule, sizeBytes);
    const missing = rule.metadataRequired.filter((key) => !metadata?.[key]?.length);
    if (missing.length > 0) {
      throw new KbError('KB_METADATA_MISSING', '缺少必填元数据。', { missing });
    }
  }

  /**
   * The size leg of admission, split out because it is the one check the attach
   * path cannot run up front: `readOriginal` is the only source of truth for the
   * byte count, so the attached asset is measured after it is read and only the
   * size threshold is re-run there — format/name/metadata were already settled
   * before the read wrote nothing.
   */
  private assertSize(rule: IngestRuleRecord, sizeBytes: number | undefined): void {
    if (sizeBytes !== undefined && sizeBytes > rule.maxBytes) {
      throw new KbError('KB_TOO_LARGE', '文档超过大小上限。', { sizeBytes, maxBytes: rule.maxBytes });
    }
  }

  /** 该库的全部文档记录，供上传去重判定使用。 */
  private inspectDocuments(baseId: string): KbDocumentRecord[] {
    const records: KbDocumentRecord[] = [];
    for (const [, record] of this.requireDocuments().entries()) {
      if (record.kbId !== baseId) continue;
      records.push(record);
    }
    return records;
  }

  private dedupHitIn(
    records: readonly KbDocumentRecord[],
    rule: IngestRuleRecord,
    fingerprint: { sha: string; name: string; size: number },
  ): KbDocumentRecord | undefined {
    if (rule.dedup === 'none') return undefined;
    for (const record of records) {
      if (rule.dedup === 'sha256') {
        if (record.originalSha256 !== undefined && record.originalSha256 === fingerprint.sha) return record;
      } else if (record.name === fingerprint.name && record.originalByteLength === fingerprint.size) {
        return record;
      }
    }
    return undefined;
  }

  /**
   * Compile a rule's `namePattern` once and reuse it across uploads instead of
   * recompiling on every admission check. `new RegExp(pattern)` carries no
   * flags, so `.test` is stateless and the cached instance is safe to share.
   */
  private nameMatcher(pattern: string): RegExp {
    let matcher = this.nameMatchers.get(pattern);
    if (!matcher) {
      matcher = new RegExp(pattern);
      this.nameMatchers.set(pattern, matcher);
    }
    return matcher;
  }

  /** A dedup hit is NOT an error: return the existing document with a warning persisted once. */
  private async dedupHit(rule: IngestRuleRecord, existing: KbDocumentRecord): Promise<KbDocument> {
    const message = `去重命中（${rule.dedup}）：内容与已有文档「${existing.name}」相同，返回已有文档。`;
    let updated = existing;
    if (!existing.warnings.includes(message)) {
      updated = { ...existing, warnings: [...existing.warnings, message], updatedAt: nowIso() };
      await this.requireDocuments().put(documentKey(existing.id), updated);
    }
    return this.documentDto(updated);
  }

  private async uploadBytes(
    actor: ActorContext,
    base: KnowledgeBaseRecord,
    rule: IngestRuleRecord,
    input: KbUploadInput,
    name: string,
    folderId: string | undefined,
  ): Promise<KbDocument> {
    const bytes = input.bytes;
    this.assertAdmission(rule, name, bytes.byteLength, input.metadata);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const hit = this.dedupHitIn(this.inspectDocuments(base.id), rule, { sha, name, size: bytes.byteLength });
    if (hit) return this.dedupHit(rule, hit);
    // 原件落共享 objects/、正文落 standalone 表；不进上传者的私有资料库。
    return this.uploadStandalone(actor, base, rule, input, name, bytes, sha, folderId);
  }

  /** 字节上传：经 `workdsh-converters` 转 Markdown，原件与正文都落共享存储。 */
  private async uploadStandalone(
    actor: ActorContext,
    base: KnowledgeBaseRecord,
    rule: IngestRuleRecord,
    input: KbUploadInput,
    name: string,
    bytes: Uint8Array,
    sha: string,
    folderId: string | undefined,
  ): Promise<KbDocument> {
    const kind = extensionKinds[extname(name).toLowerCase()];
    if (!kind) {
      throw new KbError('KB_FORMAT_REJECTED', 'standalone 直传支持的格式为 .md/.txt/.html/.pdf/.docx/.pptx。');
    }
    const docId = randomUUID();
    let converted;
    try {
      converted = await convertToMarkdown(kind, bytes);
    } catch (cause) {
      throw mapConversionFailure(cause);
    }
    const originalPath = await this.requireObjects().putOriginal(docId, 'r1', name, bytes);
    const now = nowIso();
    // 转换可能耗时数秒，所以重名只在**落盘这一刻**再判一次：检查与写入同处一把
    // 结构锁，两个人同时上传同名文件时后到者拿冲突错，不会互相覆盖。
    const record = await this.structuralLock(base.id).withLock(async () => {
      const finalName = await this.settleUploadName(base.id, folderId, name, input.onConflict);
      const written: KbDocumentRecord = {
        id: docId,
        kbId: base.id,
        assetId: `standalone:${docId}`,
        revisionId: 'r1',
        name: finalName,
        owner: base.owner,
        status: 'pending',
        attempts: 0,
        chunkCount: 0,
        warnings: [...converted.warnings],
        operationId: input.operationId,
        ...(input.metadata === undefined ? {} : { metadata: { ...input.metadata } }),
        originalSha256: sha,
        originalByteLength: bytes.byteLength,
        originalPath,
        mediaType: mediaTypeOf(finalName),
        ...(folderId === undefined ? {} : { folderId }),
        createdAt: now,
        updatedAt: now,
      };
      await this.requireStandaloneDocs().put(documentKey(docId), { text: converted.markdown });
      await this.requireDocuments().put(documentKey(docId), written);
      return written;
    });
    this.operations.set(input.operationId, docId);
    this.fireIngest(actor, base, rule, docId);
    return this.documentDto(record, this.folderIndex(base.id));
  }

  private async uploadAttached(
    actor: ActorContext,
    base: KnowledgeBaseRecord,
    rule: IngestRuleRecord,
    input: KbUploadInput,
    attach: { readonly assetId: string; readonly revisionId?: string },
    name: string,
    folderId: string | undefined,
  ): Promise<KbDocument> {
    // library-optional：attach 登记依赖 library 资产，未安装时明确拒绝。
    const library = this.requireLibrary();
    this.assertAdmission(rule, name, undefined, input.metadata);
    const resolved = await this.resolveAttachment(actor, attach);
    let original: Uint8Array;
    try {
      original = await library.readOriginal(actor, resolved.assetId, resolved.revisionId);
    } catch (error) {
      if (error instanceof KbError) throw error;
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new KbError('KB_NOT_FOUND', 'attach 引用的 library 资产或修订不可见。', { assetId: resolved.assetId });
    }
    // `readOriginal` is the only way to learn the byte count, so the size leg
    // re-runs here; format/name/metadata were already checked before the read.
    this.assertSize(rule, original.byteLength);
    const sha = createHash('sha256').update(original).digest('hex');
    // Registration-only: no name disambiguation, so only the dedup scan runs.
    const hit = this.dedupHitIn(this.inspectDocuments(base.id), rule, { sha, name, size: original.byteLength });
    if (hit) return this.dedupHit(rule, hit);
    // 登记不新建资料库资产，但原件字节复制进共享 objects/：之后的预览、重试与下载
    // 都不再依赖登记人的私有资料库。
    const docId = randomUUID();
    const now = nowIso();
    const originalPath = await this.requireObjects().putOriginal(docId, resolved.revisionId, name, original);
    const record = await this.structuralLock(base.id).withLock(async () => {
      const finalName = await this.settleUploadName(base.id, folderId, name, input.onConflict);
      const written: KbDocumentRecord = {
        id: docId,
        kbId: base.id,
        assetId: resolved.assetId,
        revisionId: resolved.revisionId,
        name: finalName,
        owner: base.owner,
        status: 'pending',
        attempts: 0,
        chunkCount: 0,
        warnings: [],
        operationId: input.operationId,
        originalSha256: sha,
        originalByteLength: original.byteLength,
        originalPath,
        mediaType: mediaTypeOf(finalName),
        ...(folderId === undefined ? {} : { folderId }),
        ...(input.metadata === undefined ? {} : { metadata: { ...input.metadata } }),
        createdAt: now,
        updatedAt: now,
      };
      await this.requireDocuments().put(documentKey(docId), written);
      return written;
    });
    this.operations.set(input.operationId, docId);
    this.fireIngest(actor, base, rule, docId);
    return this.documentDto(record, this.folderIndex(base.id));
  }

  /** Resolve the attach target revision: explicit id wins, otherwise walk the actor-scoped library tree. */
  private async resolveAttachment(
    actor: ActorContext,
    attach: { readonly assetId: string; readonly revisionId?: string },
  ): Promise<{ assetId: string; revisionId: string }> {
    if (attach.revisionId) return { assetId: attach.assetId, revisionId: attach.revisionId };
    const entry = await this.walkForAsset(actor, undefined, attach.assetId, 0);
    if (!entry?.asset || entry.asset.status !== 'active') {
      throw new KbError('KB_NOT_FOUND', 'attach 引用的 library 资产不存在或不可见。', { assetId: attach.assetId });
    }
    return { assetId: attach.assetId, revisionId: entry.asset.currentRevisionId };
  }

  private async walkForAsset(
    actor: ActorContext,
    parentId: string | undefined,
    assetId: string,
    depth: number,
  ): Promise<LibraryTreeEntry | undefined> {
    if (depth > 16) return undefined;
    const entries = await this.requireLibrary().list(actor, parentId);
    for (const entry of entries) {
      if (entry.kind === 'asset' && entry.asset?.id === assetId) return entry;
    }
    for (const entry of entries) {
      if (entry.kind === 'folder') {
        const hit = await this.walkForAsset(actor, entry.id, assetId, depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  // --------------------------------------------------------- normalization

  /**
   * Persist-shape assembly over the KB-04 rule layer's single normalization
   * authority (`normalizeIngestRuleInput` + `recordFieldsFromInput`): the
   * manager never re-implements format canonicalization, chunk clamping or
   * name-pattern validation (KB-04: "不得另造第二套语义"). Only the
   * server-side identity (`id`/`kbId`) is attached here — the caller can never
   * supply it.
   */
  private normalizeRule(input: IngestRuleInput, id: string, kbId: string): IngestRuleRecord {
    return { id, kbId, ...recordFieldsFromInput(normalizeIngestRuleInput(input)) };
  }

  /** KvTable exposes entries(); collect the record values in table order. */
  private recordValues<V>(table: KnowledgeTable<string, V>): V[] {
    return [...table.entries()].map(([, value]) => value);
  }

  // ------------------------------------------------------------------- DTOs

  /**
   * The storage facility returns the stored objects themselves, not copies
   * (official storage contract: "never mutate in place"), so every DTO copies
   * the nested objects/arrays out — a caller mutating a returned value must
   * never reach back into the persisted record or its cached instance.
   */
  private baseDto(record: KnowledgeBaseRecord): KnowledgeBase {
    return {
      id: record.id,
      title: record.title,
      // Legacy records (written before v11) carry no description; the schema
      // default only applies on read paths, so the DTO defaults here too.
      description: record.description ?? '',
      owner: { ...record.owner },
      ingestRuleId: record.ingestRuleId,
      status: record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private ruleDto(record: IngestRuleRecord): IngestRule {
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

  private documentDto(record: KbDocumentRecord, index?: FolderIndex): KbDocument {
    // 路径是投影：`folderId` 能解析就以投影为准，历史记录（迁移前）退回存下来的字符串。
    const projected = record.folderId === undefined ? undefined : index?.pathOf.get(record.folderId);
    const relativePath = projected ?? record.relativePath;
    return {
      id: record.id,
      kbId: record.kbId,
      assetId: record.assetId,
      revisionId: record.revisionId,
      name: record.name,
      ...(relativePath === undefined || relativePath === '' ? {} : { relativePath }),
      ...(record.folderId === undefined ? {} : { folderId: record.folderId }),
      ...(record.archivedAt === undefined ? {} : { archivedAt: record.archivedAt }),
      owner: { ...record.owner },
      status: record.status,
      attempts: record.attempts,
      chunkCount: record.chunkCount,
      warnings: [...record.warnings],
      // The record schema's superRefine guarantees code ∈ KbErrorCode.
      ...(record.failure ? { failure: { code: record.failure.code as KbErrorCode, message: record.failure.message } } : {}),
      ...(record.metadata === undefined ? {} : { metadata: { ...record.metadata } }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
