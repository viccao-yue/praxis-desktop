import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import type { KvTable } from '@deepseek-ai/dsh-storage-domain';
import { convertToMarkdown } from 'workdsh-converters';
import type {
  AccessService,
  ActorContext,
  AuditOutcome,
  AuditService,
  IdentityService,
  LibraryImportInput,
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
  KbDocument,
  KbErrorCode,
  KbIngestStatus,
  KbMetadata,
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
  ocrTextKey,
  ruleKey,
  defaultSelectionKey,
  selectionKey,
  sessionKey,
  vectorKey,
  type IngestRuleRecord,
  type KbChunkRecord,
  type KbDefaultSelectionRecord,
  type KbDocumentRecord,
  type KbSelectionRecord,
  type KbSessionRecord,
  type KbVectorRecord,
  type KnowledgeBaseRecord,
} from '../storage/domain.js';
import { openKnowledgeStore, type ObjectStore } from '../storage/shared-store.js';
declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * Contributed by the access plugin (`workdsh-contracts` governance surface).
     * 治理栈可选化（governance-optional 方案）：本插件不再把三者列入 inject，
     * 一律经 `this.governance` adapter 访问；声明保持非可选以兼容其他包的既有
     * 全局声明（本包内已无任何 `ctx.workdsh*` 属性读取）。
     */
    workdshAccess: AccessService & RuntimeBindingService;
    workdshAudit: AuditService;
    /** Host identity service (KB-06 tools/Remote actor resolution). */
    workdshIdentity: IdentityService;
    /** Contributed by the library plugin (`workdsh-contracts/library`). REQUIRED dependency (reverse constraint: this package does not depend on the library plugin, only on the contracts). */
    workdshLibrary: LibraryService;
    /** Contributed by the OCR plugin (`workdsh-contracts/ocr`)。纯图片 PDF 兜底：探测到场后空白解析产物自动走 OCR 再分块（2026-11-09 用户指令）。 */
    workdshOcr: import('workdsh-contracts/ocr').OcrService;
    /** The knowledge surface other plugins/menus consume is the CONTRACT, not this class. */
    workdshKnowledge: KnowledgeService;
  }
}

const noop = () => {};
const nowIso = () => new Date().toISOString();

/**
 * 本仓库 library 契约的可选能力扩展面。
 *
 * `locateNodeByAsset` 是 `praxis_web` 完整团队版 library 才有的查找方法；本仓库
 * M1 收口时只保留了知识库真正需要的读写面（`readText` / `importAsset` / `list`
 * / `remove` …）。这里按结构可选声明，调用点先探能力再调用：能力缺席只意味着
 * 「删除知识库文档时不顺手清理资料库副本」，不构成错误，更不阻断删除。
 */
type LibraryServiceWithAssetLookup = LibraryService & Partial<{
  locateNodeByAsset(actor: ActorContext, assetId: string, signal?: AbortSignal): Promise<{ readonly id: string } | undefined>;
}>;

/** `KnowledgeManager` 装配选项：只暴露真正需要外部决定的东西。 */
export interface KnowledgeManagerOptions {
  /** 共享存储根；缺省 `DSH_HOME/knowledge`（Desktop 单机形态）。 */
  readonly storageRoot?: string;
}

/**
 * 解析共享存储根。
 *
 * 两级顺序：调用方显式配置（Web 门层把 `storageRoot` 指到
 * `<instance>/shared/knowledge`）优先；否则落本机 `DSH_HOME/knowledge`。
 * **绝不**落到成员私有 `DSH_HOME/library`：成员 A 上传的原件必须成员 B 也能读，
 * 那是「全员共库」的最低条件。
 */
export function resolveStorageRoot(configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return resolve(explicit);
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
 * 规范化上传时的目录相对路径（M2 优化一）。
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
 * @returns 规范化后的目录；根目录返回 `undefined`。
 */
export function normalizeRelativePath(raw: string | undefined): string | undefined {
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
  if (parts.length === 0) return undefined;
  const joined = parts.join('/');
  if (joined.length > RELATIVE_PATH_MAX) {
    throw new KbError('KB_NAME_INVALID', `目录路径超过 ${RELATIVE_PATH_MAX} 字符。`, { field: 'relativePath' });
  }
  return joined;
}

/**
 * Knowledge-base service owner (KB-03). Owns the two storage domain handles
 * (opened in `[Service.init]`, closed through `ctx.effect` — plan §5: the
 * domain open moved INTO the service so the composition contract `apply()` no
 * longer opens storage itself, and a second open without a close fails loud
 * with the facility's `already-open` DomainError) and delivers the full
 * `KnowledgeService` KB-03 surface: create/update/read/archive bases, the
 * idempotent admission-checked upload (bytes mode through
 * `LibraryService.importAsset`, attach mode as a registration-only ingest of
 * an existing library asset), document status/list and retry.
 *
 * Governance (IA-08): `requireBase` asserts the organization, loads the record
 * and runs the per-action check through `ctx.workdshAccess.authorize`
 * (`actionAccess` mapping) in that order — only an allowed read returns the
 * record. A denied same-organization read is masked as `KB_NOT_FOUND`
 * (existence never leaks) while the audit row keeps the real `decisionCode`;
 * cross-organization stays the loud `KB_UNAUTHORIZED` backstop. Enumeration
 * goes through `visibleBases` (owned bases ∪ `visibleResources` organization
 * bases, re-authorized per item). One audit row is appended per operation
 * through `ctx.workdshAudit.append`. Admission
 * rejections (format / size / naming / metadata) are synchronous `KbError`s —
 * Design B: no document record and no library asset is produced for a rejected
 * upload (plan §7.1).
 *
 * KB-05 adds the ingest RUN pipeline and the retrieval/QA surface: an upload
 * (or a requeued retry) fires the pending document through
 * `pending → parsing → indexing → ready` on the single write chain
 * (fire-and-forget: `upload` returns the pending record; the run consumes the
 * first attempt and lands the terminal state — the OCR dispatcher precedent),
 * and `search`/`createSession`/`listSessions`/`ask` delegate to the
 * `RetrievalService`/`QaService` (hybrid BM25 + optional vectors, RRF fusion,
 * NO BM25 fallback; see retrieval.ts). v8 adds `previewDocument` (already-
 * ingested documents through the same `readText` source, zero persistence)
 * and `listLibraryNodes` (the attach-picker library passthrough).
 */
export class KnowledgeManager extends Service implements KnowledgeService {
  // library-optional（用户 2026-11-05 指令）：workdshLibrary 从硬注入移除——缺失时
  // 插件照常激活，attach 登记/资料库浏览明确拒绝（KB_LIBRARY_REQUIRED），直传
  // 正文（markdown/纯文本）落本插件自有存储。[Service.init] 装配期经
  // ctx.reflect.get(name,false) 一次性探测（与治理栈可选化同一 G-PROBE 机制）。
  // 治理栈可选化：workdshIdentity/workdshAccess/workdshAudit 同样不列入 inject。
  //
  // 存储层同理不再注入 `storageDomain`：它每进程只读一次磁盘，Web 的一成员一
  // Host 会互相覆盖。索引状态改由 `storageRoot` 下的共享文件表承载（见
  // `../storage/shared-store.js`），跨进程靠文件锁 + 原子替换 + mtime 指纹。
  static inject: readonly string[] = [];

  private bases?: KvTable<string, KnowledgeBaseRecord>;
  private rules?: KvTable<string, IngestRuleRecord>;
  private documents?: KvTable<string, KbDocumentRecord>;
  private chunks?: KvTable<string, KbChunkRecord>;
  private vectors?: KvTable<string, KbVectorRecord>;
  private sessions?: KvTable<string, KbSessionRecord>;
  /** Composer ticked bases per Harness session (v9); relation only, titles resolve from `bases`. */
  private selections?: KvTable<string, KbSelectionRecord>;
  /** 默认问答库（M2 优化二）：按主体一份，新建对话时自动带入。 */
  private defaults?: KvTable<string, KbDefaultSelectionRecord>;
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
   * 治理栈可选化（governance-optional 方案 §4/§5）：装配期一次性探测出的运行
   * 模式与 adapter。业务代码一律经 `this.governance` 访问治理能力，不再读
   * `ctx.workdsh*`（cordis 规则：未声明 inject 的属性读取会抛错）。
   */
  private governanceAdapter?: GovernanceAdapter;
  /**
   * library-optional（用户 2026-11-05 指令）：装配期一次性探测的 library 服务。
   * 缺失时 `libraryAvailable=false`：attach 登记 / 资料库浏览 / library 文件夹
   * 不可用（KB_LIBRARY_REQUIRED），直传文本落 `standaloneDocs` 自有存储；
   * 在场时行为与既有实现完全一致（正文真源仍在 library）。
   */
  private libraryService?: LibraryService;
  /** standalone 直传文本表（library 缺失时的正文真源）：docId → { text }。 */
  private standaloneDocs?: KvTable<string, { readonly text: string }>;
  /**
   * OCR 插件句柄（2026-11-09 用户指令：纯图片 PDF 自动 OCR 兜底）。装配期
   * `ctx.reflect.get` 探测 + `index.ts` 惰性 bridge（`inject: ['workdshOcr']`）
   * 双保险——兄弟插件服务经官方 inject 跨 scope 解析更可靠（OCR 插件治理桥
   * 同款教训）。缺席时保持既有行为：空白解析产物 → KB_PARSE_FAILED。
   */
  private ocrService?: import('workdsh-contracts/ocr').OcrService;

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

  /** 运行模式（governed | single-user），供 Remote/MCP/客户端双模式呈现。 */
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

  /** OCR 插件是否在场（纯图片 PDF 兜底用；reflect 探测 + 惰性 bridge 双通道写入）。 */
  get ocrAvailable(): boolean {
    return this.ocrService !== undefined;
  }

  /** index.ts 的 OCR bridge（inject: ['workdshOcr']）回调；幂等覆盖。 */
  attachOcr(service: import('workdsh-contracts/ocr').OcrService): void {
    if (!this.ocrService) {
      this.ocrService = service;
      this.ctx.logger.info('workdsh-knowledge: ocr service attached — empty-parse PDF fallback enabled.');
    }
  }

  /**
   * 治理桥接（2026-11-23 竞态修正，OCR 治理桥同款）：`index.ts` 的非阻塞子插件
   * `workdsh-knowledge-governance-bridge` 经官方 inject 解析三治理服务（inject 能
   * 跨兄弟插件 scope 解析，而 `ctx.reflect.get` 不能——治理服务晚于本插件
   * [Service.init] 注册时，reflect 一次性快照会永久误判 single-user，旧实现仅提示
   * 重启）。三服务全部在场即以 GovernedAdapter 固化 governed 模式（只升不降，
   * 不打断已开始的运行）；若 init 探测已先判 single-user，覆盖并提示重启以归一
   * 存量落库归属。
   */
  attachGovernance(identity: IdentityService, access: AccessService, audit: AuditService): void {
    const previous = this.governanceAdapter;
    if (previous?.mode === 'governed') return;
    this.governanceAdapter = new GovernedAdapter(identity, access, audit);
    if (previous) {
      this.ctx.logger.warn('workdsh-knowledge: governance bridge overrode an early single-user fallback (reflect probe raced) — restart if any operation was recorded meanwhile.');
    }
    console.log('[workdsh:knowledge-governance-bridge] governed mode attached via inject bridge');
  }

  /** library 在场时的服务句柄；缺失时抛 KB_LIBRARY_REQUIRED（UI/工具可辨识）。 */
  private requireLibrary(): LibraryService {    if (!this.libraryService) {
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
    const chunks = store.chunks;
    const vectors = store.vectors;
    const standaloneDocs = store.standaloneDocs;
    this.bases = bases;
    this.rules = rules;
    this.sessions = sessions;
    this.selections = selections;
    this.defaults = defaults;
    this.documents = documents;
    this.chunks = chunks;
    this.vectors = vectors;
    this.standaloneDocs = standaloneDocs;
    for (const [, record] of documents.entries()) {
      this.operations.set(record.operationId, record.id);
    }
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
    this.detectOcr();
  }

  /** 纯图片 PDF 兜底探测：OCR 服务在场则空白解析产物自动走 OCR 后分块（2026-11-09）。 */
  private detectOcr(): void {
    const found = this.ctx.reflect.get('workdshOcr', false) as import('workdsh-contracts/ocr').OcrService | undefined;
    console.log(`[workdsh:knowledge-ocr] init probe: workdshOcr ${found ? 'found' : 'not found (init order or ancestor-only resolution)'}; bridge will attach if resolved.`);
    if (found) this.attachOcr(found);
  }

  /**
   * library-optional 探测（与 detectGovernanceMode 同一机制）：reflect 非严格读取
   * 一次性快照。缺失时 warning 声明降级面（attach/资料库浏览禁用、直传文本）；
   * 运行中后装仅提示重启（不自动切状态，与治理栈后装规则一致）。
   */
  private detectLibrary(): void {
    this.libraryService = this.ctx.reflect.get('workdshLibrary', false) as LibraryService | undefined;
    if (this.libraryService) {
      this.ctx.logger.info('workdsh-knowledge: library service present, attach/registration enabled.');
    } else {
      this.ctx.logger.warn(
        'workdsh-knowledge: library service absent — attach/registration and library browsing disabled (KB_LIBRARY_REQUIRED); direct text uploads stored locally.',
      );
    }
    const timer = setInterval(() => {
      if (this.ctx.reflect.get('workdshLibrary', false)) {
        this.ctx.logger.warn('workdsh-knowledge: library service detected at runtime — restart to enable attach/registration.');
      }
    }, 30_000);
    timer.unref?.();
    this.ctx.effect(() => () => { clearInterval(timer); }, 'workdshKnowledge.libraryWatch');
  }

  /**
   * 治理栈可选化探测（母方案 §4，双通道之一）：`ctx.reflect.get(name, false)` 在
   * [Service.init] 一次性探测，三服务全部在场判 governed，否则 single-user 并
   * warning 指明缺失项；启动日志声明模式。通道之二：index.ts 的非阻塞子插件
   * `workdsh-knowledge-governance-bridge` 经官方 inject 跨 scope 解析三服务，到场
   * 即 `attachGovernance` 覆盖此处的 single-user 误判（reflect 看不到兄弟 scope
   * 服务，init 装载顺序竞态由桥接补位，2026-11-23）。
   */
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
      // IA-08: the scope is caller-requested but fixed at creation. The creator
      // stays the recorded `ownerPrincipalId`; an `organization` base is then
      // visible per principal through `ctx.workdshAccess` (ADR-0035 §5).
      const scope = options?.scope ?? 'personal';
      const owner = this.ownerOf(actor, scope);
      const ruleId = randomUUID();
      const normalized = this.normalizeRule(rule, ruleId, kbId);
      if (scope === 'organization') this.assertOrganizationCreateRole(actor);
      await this.authorize(actor, 'knowledge.createBase', this.resource(kbId), owner);
      // The KB→library mapping (plan §7): one server-held library folder per
      // KB; the folder id stays in the record and never reaches the DTO.
      // library-optional：library 缺失时无 folder，记录占位 id（不触达 library）。
      const folder = this.libraryAvailable
        ? await this.createFolderDisambiguated(actor, cleanTitle)
        : { id: 'standalone' };
      const now = nowIso();
      const record: KnowledgeBaseRecord = {
        id: kbId,
        title: cleanTitle,
        description,
        owner,
        ingestRuleId: ruleId,
        folderId: folder.id,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      await this.requireRules().put(ruleKey(ruleId), normalized);
      await this.requireBases().put(baseKey(kbId), record);
      await this.grantOrganizationOwnersRead(actor, kbId, owner, signal);
      return this.baseDto(record);
    }));
  }

  /**
   * 修改库名称/描述（v11）：只改元数据，不动文档、分块、索引与资料库内容。
   * 名称变更同步重命名该库在资料库的服务端文件夹（同名冲突按 `名称 (n)` 消歧），
   * 因此列表与资料库两侧不会长期不一致。归档库只读，拒绝修改。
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
      // The library folder carries the old title; rename it first so a renamed
      // KB never leaves a stale folder behind. A folder rename failure aborts
      // the whole update (the record keeps the old title, nothing half-applied).
      // library-optional：standalone 库（占位 folderId）无 folder 可重命名，直接跳过。
      if (title !== base.title && this.libraryAvailable) await this.renameFolderDisambiguated(actor, base, title);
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
        // 元数据键切片（2026-11-11 v43）：从库规则投影，供选择器（OCR 入库）在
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
   * 「可上传」判定（2026-11-06）：`knowledge.upload` 的授权级别是 edit——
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
      const base = await this.requireBase(actor, rule.kbId, 'knowledge.getRule');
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
   * Restore an archived base (v9). Archival is metadata-only — the library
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
   * 彻底删除（2026-11-09 用户指令）：不可恢复地删除知识库本体、全部文档
   * （含分块/向量/standalone 直传正文/摄取规则/问答会话）与 operations 索引；
   * library 在场时把该库绑定的资料库目录（base.folderId）连同其下全部文档
   * 一并删除（目录删除即覆盖文档级联，无需逐资产引用计数）。归档库也可
   * purge。库不存在时 KB_NOT_FOUND。
   */
  async purgeBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<void> {
    assertActorContext(actor);
    return this.enqueue(() => this.runAudited(actor, 'knowledge.purgeBase', kbId, async (note) => {
      signal?.throwIfAborted();
      const base = await this.requireBase(actor, kbId, 'knowledge.purgeBase');
      const documents = this.recordValues(this.requireDocuments()).filter((row) => row.kbId === kbId);
      // 1. 文档本体：chunks/vectors（按 kbId 全表过滤）、standalone 直传正文 + 文档记录。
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
        await this.requireStandaloneDocs().delete(ocrTextKey(record.id));
        await this.requireDocuments().delete(documentKey(record.id));
        const stale = [...this.operations.entries()].find(([, docId]) => docId === record.id);
        if (stale) this.operations.delete(stale[0]);
      }
      // 2. 摄取规则：规则按 kbId 唯一。sessions 由 QaService 持有，库已消失、
      //    问答列表自然为空，不逐条删除。
      await this.requireRules().delete(ruleKey(kbId));
      // 3. 检索索引缓存失效。
      this.requireRetrieval().invalidateIndex(base.id);
      // 4. 资料库目录级联（library 在场且绑定过文件夹）：删目录即删其下全部文档。
      //    失败不阻断本体删除（审计记 failed 供追溯；standalone 库无目录）。
      if (!base.folderId.startsWith('standalone:') && this.libraryAvailable) {
        try {
          const library = this.requireLibrary();
          await library.remove(actor, base.folderId, signal);
        } catch (cause) {
          this.ctx.logger.warn('workdsh-knowledge: purge library folder failed: %s', cause instanceof Error ? cause.message : String(cause));
          note('failed', 'knowledge/library-cascade-failed');
        }
      }
      // 5. 知识库本体最后删除。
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
      // 目录相对路径（M2 优化一）：入口处一次性规范化，两条上传路径共用同一份值。
      const relativePath = normalizeRelativePath(input.relativePath);
      const attach = input.attach;
      // Narrow the optional attach once, at the dispatch, so neither branch has
      // to re-assert its presence.
      return attach
        ? this.uploadAttached(actor, base, rule, input, attach, name, relativePath)
        : this.uploadBytes(actor, base, rule, input, name, relativePath);
    }));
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
    filter?: { readonly status?: KbIngestStatus },
    signal?: AbortSignal,
  ): Promise<readonly KbDocument[]> {
    assertActorContext(actor);
    signal?.throwIfAborted();
    return this.runAudited(actor, 'knowledge.listDocuments', kbId, async () => {
      await this.requireBase(actor, kbId, 'knowledge.listDocuments');
      const records = this.recordValues(this.requireDocuments())
        .filter((record) => record.kbId === kbId && (!filter?.status || record.status === filter.status))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
      return records.map((record) => this.documentDto(record));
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
      // OCR 兜底正文缓存随文档删除（2026-11-09），避免孤儿缓存。
      await this.requireStandaloneDocs().delete(ocrTextKey(documentId));
      // 原件自持：文档没了，原件不再被任何记录引用，随文档一起回收（不留磁盘垃圾）。
      if (record.originalPath !== undefined) await this.requireObjects().removeOriginal(record.originalPath);
      await this.requireDocuments().delete(documentKey(documentId));
      // 级联清理（用户 2026-11-06）：被删文档是最后一个引用该 library 资产的 KB
      // 文档时，把资料库副本一并删除。按 assetId 定位节点——同一来源文档重复上传
      // 在库内命名不同（OCR 桥带任务短 ID 后缀），绝不能按名字匹配。引用计数跨全
      // 部知识库；级联失败不阻断文档删除（审计记 failed，不回滚）。
      if (!record.assetId.startsWith('standalone:') && this.libraryAvailable) {
        const stillReferenced = this.recordValues(this.requireDocuments()).some(row => row.assetId === record.assetId);
        if (!stillReferenced) {
          try {
            // `locateNodeByAsset` 是本仓库 library 契约尚未提供的能力（M1 收口时
            // 只保留了读写正文所需的最小面）。缺失即跳过级联：级联只是「顺手清理
            // 资料库副本」，绝不能因此阻断文档删除。
            const library = this.requireLibrary() as LibraryServiceWithAssetLookup;
            const locate = typeof library.locateNodeByAsset === 'function' ? library.locateNodeByAsset.bind(library) : undefined;
            const node = locate ? await locate(actor, record.assetId, signal) : undefined;
            this.ctx.logger.info('workdsh-knowledge: cascade remove asset=%s node=%s found=%s', record.assetId, node?.id ?? '-', node ? 'yes' : 'no');
            if (node) await library.remove(actor, node.id, signal);
          } catch (cause) {
            // 级联失败不阻断文档删除；审计记 failed 供追溯。
            this.ctx.logger.warn('workdsh-knowledge: library cascade remove failed: %s', cause instanceof Error ? cause.message : String(cause));
            note('failed', 'knowledge/library-cascade-failed');
          }
        }
      }
      // The BM25 index is rebuilt from the chunks table: drop the cached
      // generation so the next search cannot serve deleted chunks.
      this.requireRetrieval().invalidateIndex(base.id);
    }));
  }

  // ------------------------------------------------------- preview & library bridge (v8)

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
      // 2026-11-09 用户指令：解析中（含纯图片 PDF 自动 OCR 识别进行时）点「分块
      // 预览」不再报「解析产物为空：未切分出任何块」——该文案只属于终态失败；
      // 进行中的文档改为明确的进度提示。
      if (!isIngestTerminal(record.status)) {
        const hint = record.status === 'parsing' && /\.pdf$/i.test(record.name)
          ? '文档正在解析：该 PDF 疑似纯图片扫描件，正在自动 OCR 识别，识别完成后即可分块预览。'
          : `文档正在解析中（当前状态：${record.status}），完成后即可分块预览。`;
        throw new KbError('KB_PARSE_FAILED', hint);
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
   * `options.numbering`（v14）：可选编号注入（工具层轮次级注册表按 chunkKey
   * 分配/复用的会话轮次全局编号），使 `kb_ask` context 的 [n] 与来源投影同号；
   * 页面 Remote / 外部 MCP 调用方不传，保持 per-call 编号。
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
   * Composer selection (v9): replace the whole ticked-base set of ONE Harness
   * session. Every id goes through `requireBase`, which now runs the
   * per-action authorization too — a base the actor may not read is masked as
   * `KB_NOT_FOUND` before anything is written (IA-08). Only the id list is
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
   * 默认问答库（M2 优化二）：按主体持久化的一组库 id，新建对话时自动带入。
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

  private requireChunks(): KvTable<string, KbChunkRecord> {
    if (!this.chunks) throw new Error('knowledge chunks table is not open (KnowledgeManager not initialized).');
    return this.chunks;
  }

  private requireVectors(): KvTable<string, KbVectorRecord> {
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
      // 2. Converted markdown from the library (single content source).
      // 2026-11-09 用户指令（alpha.30 修正）：纯图片 PDF 的转换产物可能非空
      // （图片占位符/页标记），因此 OCR 兜底不能以「markdown 为空」触发——
      // 以「分块产出 0 块」为判定点：0 块且 PDF 且 OCR 在场且为 library 资产
      // 时自动提交 OCR（pdf-scanned）并轮询结果，以识别 Markdown 重新分块；
      // OCR 缺席或失败时保持既有 KB_PARSE_FAILED（文案含真实失败原因）。
      // 单文件与文件夹上传最终都汇入本管线，一处适配即全覆盖。
      const ocrNotes: string[] = [];
      let markdown = await this.readDocumentText(actor, base, started);
      // 3. Chunk + validate (KB_CHUNK_LIMIT from the engine propagates as-is).
      const chunkWith = (source: string) => {
        const budget = resolveEffectiveBudget(rule.chunk, source);
        return {
          budget,
          engine: chunkMarkdown(source, {
            size: budget.size,
            overlap: budget.overlap,
            separators: rule.chunk.separators,
            maxChunks: rule.chunk.maxChunks,
          }),
        };
      };
      let { budget, engine } = chunkWith(markdown);
      if (engine.chunks.length === 0) {
        console.log(`[workdsh:knowledge-ocr] document ${started.id} (${started.name}) produced 0 chunks — trying OCR fallback (ocr=${this.ocrService ? 'yes' : 'no'}, standalone=${started.assetId.startsWith('standalone:')}).`);
        const ocrMarkdown = await this.ocrFallbackForEmptyParse(actor, started);
        if (ocrMarkdown !== undefined) {
          ocrNotes.push('解析产物未切分出任何块（纯图片 PDF），已自动经 OCR 识别后重新分块。');
          for (const warning of ocrMarkdown.warnings) ocrNotes.push(`OCR：${warning}`);
          await this.requireStandaloneDocs().put(ocrTextKey(started.id), { text: ocrMarkdown.markdown });
          markdown = ocrMarkdown.markdown;
          ({ budget, engine } = chunkWith(markdown));
        }
      }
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
      // 6. Ready: merge validator warnings without duplicates（含 OCR 兜底注记）。
      const warnings = [...new Set([...started.warnings, ...report.warnings, ...ocrNotes])];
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
        // IA-08 AC-3: a masked authorization deny is reported to the caller as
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
   * 读取文档正文的统一入口：先按 KB owner 主体（直接上传的资产所在 library），
   * 失败且调用方不是 owner 时按调用方重试（attach 登记式资产所在 library）。
   * 两次都失败时以最后一次错误走 `mapConversionFailure` 语义。
   */
  private async readDocumentText(actor: ActorContext, base: KnowledgeBaseRecord, record: KbDocumentRecord, signal?: AbortSignal): Promise<string> {
    // OCR 兜底正文缓存优先（纯图片 PDF 已识别过时重试/重建直接复用，不再重复提交 OCR 任务）。
    const ocrCached = this.standaloneDocs?.get(ocrTextKey(record.id));
    if (ocrCached !== undefined) return ocrCached.text;
    // library-optional：standalone 直传文档的正文真源在本插件存储域，优先短路。
    if (record.assetId.startsWith('standalone:')) {
      const blob = this.requireStandaloneDocs().get(documentKey(record.id));
      if (blob === undefined) throw mapConversionFailure(new Error(`standalone 文档正文缺失：${record.id}`));
      return blob.text;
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

  private requireStandaloneDocs(): KvTable<string, { readonly text: string }> {
    if (!this.standaloneDocs) throw new Error('knowledge standalone docs table is not open (KnowledgeManager not initialized).');
    return this.standaloneDocs;
  }

  /**
   * OCR 兜底（2026-11-09 用户指令，alpha.30 触发点修正）：入库分块产出 0 块且
   * OCR 插件在场时，对 library 中的 PDF 原件自动提交 OCR（`pdf-scanned`）并轮询
   * 至终态，识别 Markdown 作为正文缓存（`ocrTextKey`，删除文档时清理）后重新
   * 分块。OCR 缺席、非 PDF、standalone 直传（无原始字节可引用）时返回 undefined，
   * 走既有 KB_PARSE_FAILED 错误语义。
   */
  private async ocrFallbackForEmptyParse(
    actor: ActorContext,
    record: KbDocumentRecord,
  ): Promise<{ readonly markdown: string; readonly warnings: readonly string[] } | undefined> {
    if (!/\.pdf$/i.test(record.name)) return undefined;
    // 兜底时惰性再探测（2026-11-09 诊断）：装配期 reflect 探测受插件初始化顺序
    // 影响（knowledge 可能先于 OCR 初始化），惰性 bridge 未回填时此处重试一次。
    if (!this.ocrService) {
      const late = this.ctx.reflect.get('workdshOcr', false) as import('workdsh-contracts/ocr').OcrService | undefined;
      if (late) this.attachOcr(late);
    }
    if (!this.ocrService) {
      console.log('[workdsh:knowledge-ocr] fallback skipped — workdshOcr service not available (probe + bridge both missed).');
      return undefined;
    }
    // standalone 直传不保留原始字节，OCR 引用（assetId/revisionId）无从取件。
    if (record.assetId.startsWith('standalone:')) {
      console.log(`[workdsh:knowledge-ocr] fallback skipped — document ${record.id} is a standalone upload (no original bytes).`);
      return undefined;
    }
    const ocr = this.ocrService;
    let task = await ocr.submit(actor, {
      kind: 'pdf-scanned',
      name: record.name,
      ref: { assetId: record.assetId, revisionId: record.revisionId },
      operationId: `kb-ocr-fallback-${record.id}`,
    });
    const deadline = Date.now() + 10 * 60_000;
    while (task.status === 'queued' || task.status === 'running') {
      if (Date.now() > deadline) {
        throw new KbError('KB_PARSE_FAILED', `解析产物为空（纯图片 PDF）：OCR 识别超时（10 分钟），任务 ${task.id} 仍处于 ${task.status}。`);
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      task = await ocr.status(actor, task.id);
    }
    if (task.status !== 'succeeded') {
      const reason = task.failure ? `${task.failure.code}：${task.failure.message}` : `任务终态 ${task.status}`;
      throw new KbError('KB_PARSE_FAILED', `解析产物为空（纯图片 PDF）：OCR 识别失败（${reason}）。`);
    }
    const result = await ocr.result(actor, task.id);
    if (!result.markdown.trim()) {
      throw new KbError('KB_PARSE_FAILED', '解析产物为空（纯图片 PDF）：OCR 识别完成但未产出任何文本。');
    }
    this.ctx.logger.info(`workdsh-knowledge: ocr fallback produced ${result.markdown.length} chars for document ${record.id} (task ${task.id}).`);
    return { markdown: result.markdown, warnings: result.warnings };
  }

  /**
   * Creating an `organization` base is an organization-administration act, so
   * the ADR-0035 §5 role gate must be applied explicitly. `authorize` cannot
   * express it on this path: the creator IS the recorded `ownerPrincipalId`
   * (AC-2), so `access/resource-owner` would allow any member before the role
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
   * 成员创建知识库时为组织 owner 落显式「查看」授权（2026-10-25 用户决定）。
   * owner 对组织内全部库拥有 read 旁路（requireBase/canReadBase），但授权面板
   * 按 grant 记录勾选——无记录时 owner 行的「查看」为空，面板与实际权限不一致。
   * 创建即按面板同一 grant id 约定补 owner read grant；creator 本人是 owner 时
   * 跳过（owner 半区已隐含全部动作）。目录或 putGrant 能力缺失（identity-local
   * 单人模式）时跳过；grant 失败不回滚创建——owner 旁路仍生效，仅面板缺勾选，
   * 记 warn 让问题可见而不打断业务创建。
   */
  private async grantOrganizationOwnersRead(actor: ActorContext, kbId: string, owner: ResourceOwner, signal?: AbortSignal): Promise<void> {
    const capabilities = this.governance.grants();
    const putGrant = capabilities?.access.putGrant;
    const listMembers = capabilities?.directory?.listMembers;
    if (typeof putGrant !== 'function' || typeof listMembers !== 'function') return;
    try {
      const directory = await listMembers.call(capabilities!.directory!, actor);
      const owners = directory.filter((member) => member.state === 'active'
        && member.role === 'owner' && member.principalId !== actor.principalId);
      for (const member of owners) {
        signal?.throwIfAborted();
        // 与授权面板一致的确定性 id（每资源每主体一条，后续面板更新同 id 换 revision）。
        await putGrant.call(capabilities!.access, actor, owner, {
          id: `kb-grant-${kbId}-${Buffer.from(member.principalId, 'utf8').toString('base64url')}`,
          organizationId: owner.organizationId,
          subjectPrincipalId: member.principalId,
          resource: { domain: KNOWLEDGE_RESOURCE_DOMAIN, id: kbId },
          actions: ['read'],
          revision: `grant-${randomUUID()}`,
        }, { signal });
      }
    } catch (cause) {
      this.ctx.logger('workdsh-knowledge').warn(`知识库 ${kbId} 的组织 owner 显式查看授权失败（owner 旁路不受影响）：${errorMessage(cause)}`);
    }
  }

  /**
   * 组织所有者（仅 owner 角色，不含 admin）对同组织全部知识库拥有「查看」旁路
   * （2026-10-25 用户决定）：owner 可见/可读组织内所有库，含成员 personal 库；
   * 旁路只覆盖 read 语义，manage 仍走常规授权。
   */
  private isOrganizationOwner(actor: ActorContext): boolean {
    const membership = this.governance.membership(actor.organizationId, actor.principalId);
    return membership?.state === 'active' && membership.role === 'owner';
  }

  private requireBases(): KvTable<string, KnowledgeBaseRecord> {
    if (!this.bases) throw new Error('knowledge bases domain is not open (KnowledgeManager not initialized).');
    return this.bases;
  }

  private requireSelections(): KvTable<string, KbSelectionRecord> {
    if (!this.selections) throw new Error('knowledge selections table is not open (KnowledgeManager not initialized).');
    return this.selections;
  }

  /**
   * Resolve a stored id list into display references. Titles/status are read
   * from the `bases` table at call time (the selection row never caches them),
   * and bases that vanished, were archived or dropped out of the caller's
   * visibility set drop out — an archived base is read-only, so the composer
   * must not offer it for Q/A. Visibility is the SAME `visibleBases`
   * predicate as `listBases` (IA-08 AC-6): a revoked grant removes the base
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
  private requireDefaults(): KvTable<string, KbDefaultSelectionRecord> {
    if (!this.defaults) throw new Error('knowledge defaults table is not open (KnowledgeManager not initialized).');
    return this.defaults;
  }

  private requireRules(): KvTable<string, IngestRuleRecord> {
    if (!this.rules) throw new Error('knowledge rules table is not open (KnowledgeManager not initialized).');
    return this.rules;
  }

  private requireDocuments(): KvTable<string, KbDocumentRecord> {
    if (!this.documents) throw new Error('knowledge documents domain is not open (KnowledgeManager not initialized).');
    return this.documents;
  }

  /**
   * Authorization-first base resolution (IA-08 AC-3, ADR-0035 §9). Order is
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
   * M2 定案（B2-001）：同一实例内的成员看到同一份知识库集合，不再按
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

  private async createFolderDisambiguated(actor: ActorContext, title: string) {
    // Library folders share one root namespace across all KBs, so a duplicate
    // title is disambiguated here (`title (n)`) instead of failing the build.
    const stem = [...title].slice(0, 60).join('');
    for (let suffix = 0; suffix < 32; suffix += 1) {
      const candidate = suffix === 0 ? stem : `${stem} (${suffix})`;
      try {
        return await this.requireLibrary().createFolder(actor, candidate);
      } catch (error) {
        if (errorMessage(error) !== 'library/name-conflict') throw error;
      }
    }
    throw new Error('library folder name disambiguation exhausted.');
  }

  /**
   * 库改名时同步资料库文件夹名（v11）：与建库同样的 `名称 (n)` 消歧语义。
   * 文件夹已是目标名时直接返回，不产生多余的 rename。
   */
  private async renameFolderDisambiguated(actor: ActorContext, base: KnowledgeBaseRecord, title: string): Promise<void> {
    const stem = [...title].slice(0, 60).join('');
    for (let suffix = 0; suffix < 32; suffix += 1) {
      const candidate = suffix === 0 ? stem : `${stem} (${suffix})`;
      try {
        await this.requireLibrary().rename(actor, base.folderId, candidate);
        return;
      } catch (error) {
        if (errorMessage(error) !== 'library/name-conflict') throw error;
      }
    }
    throw new Error('library folder name disambiguation exhausted.');
  }

  /** 描述归一化（v11）：去首尾空白，上限 1024 字符；空串即「未填写」。 */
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

  private static disambiguateIn(takenNames: ReadonlySet<string>, name: string): string {
    if (!takenNames.has(name.toLowerCase())) return name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    for (let suffix = 2; suffix < 10_000; suffix += 1) {
      const candidate = `${stem} (${suffix})${extension}`;
      if (!takenNames.has(candidate.toLowerCase())) return candidate;
    }
    throw new Error('document name disambiguation exhausted.');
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

  private async importToLibrary(actor: ActorContext, input: LibraryImportInput): Promise<LibraryTreeEntry> {
    try {
      return await this.requireLibrary().importAsset(actor, input);
    } catch (error) {
      if (error instanceof KbError) throw error;
      const message = errorMessage(error);
      if (message === 'library/file-size') {
        throw new KbError('KB_TOO_LARGE', '文档为空或超过 library 大小上限。', { libraryCode: message });
      }
      if (message === 'library/invalid-name') {
        throw new KbError('KB_NAME_INVALID', '文档名不被 library 接受。', { libraryCode: message });
      }
      // Unsupported format → KB_FORMAT_REJECTED, everything else (conversion
      // failures, library quota) → KB_PARSE_FAILED with the library code kept
      // in details. AbortError propagates unchanged (cancellation semantics).
      throw mapConversionFailure(error);
    }
  }

  private async uploadBytes(
    actor: ActorContext,
    base: KnowledgeBaseRecord,
    rule: IngestRuleRecord,
    input: KbUploadInput,
    name: string,
    relativePath?: string,
  ): Promise<KbDocument> {
    const bytes = input.bytes;
    this.assertAdmission(rule, name, bytes.byteLength, input.metadata);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const hit = this.dedupHitIn(this.inspectDocuments(base.id), rule, { sha, name, size: bytes.byteLength });
    if (hit) return this.dedupHit(rule, hit);
    // 共享语义（M2 §3）：上传一律走**原件自持**——字节落
    // `<storageRoot>/objects/<docId>/<revId>/original.<ext>`，同时转换后的正文落
    // `standalone` 表。
    //
    // 这里刻意不再走 library 的 `importAsset`：那把原件复制进的是**上传者的私有**
    // `DSH_HOME/library`（Web 上每成员一个 home），于是成员 A 上传的文档成员 B
    // 既下载不到也预览不了——「全员共库」直接失效。library 现在只剩一个入口：
    // 显式的「从资料库登记」，那条路径会先把资料库字节复制进共享 objects/。
    return this.uploadStandalone(actor, base, rule, input, name, bytes, sha, relativePath);
  }

  /**
   * library-optional standalone 直传（2026-11-05 用户指令）：library 缺失时的
   * 字节上传路径。文档处理类型与 library 一致（用户同日指令）：扩展名映射与
   * library 相同（.md/.markdown/.txt/.pdf/.docx/.pptx/.html/.htm），docx/pptx/
   * pdf/html 经共享包 workdsh-converters（与 library 同一转换实现）转 Markdown
   * 后落 `standalone` 表（转换后正文即真源，原始字节不保留——library 在场时的
   * 原件保留职责不变）；未知扩展名明确拒绝。与 library 路径共用同一
   * admission/dedup/摄取管线，检索与预览行为一致。
   */
  private async uploadStandalone(
    actor: ActorContext,
    base: KnowledgeBaseRecord,
    rule: IngestRuleRecord,
    input: KbUploadInput,
    name: string,
    bytes: Uint8Array,
    sha: string,
    relativePath?: string,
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
      // 转换失败是**解析失败**（KB_PARSE_FAILED），不是格式白名单拒绝：文件扩展名
      // 已经被接受，坏的是内容。`mapConversionFailure` 就为这条映射存在
      // （`library/unsupported-format` → KB_FORMAT_REJECTED，其余 → KB_PARSE_FAILED），
      // 且中止错误原样透传。
      throw mapConversionFailure(cause);
    }
    // 原件自持（共享语义）：字节落 `<storageRoot>/objects/<docId>/r1/original.<ext>`，
    // 放共享区而不是上传者的 `DSH_HOME/library`——否则成员 B 永远下载不到。
    const originalPath = await this.requireObjects().putOriginal(docId, 'r1', name, bytes);
    const now = nowIso();
    const record: KbDocumentRecord = {
      id: docId,
      kbId: base.id,
      assetId: `standalone:${docId}`,
      revisionId: 'r1',
      name,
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
      mediaType: mediaTypeOf(name),
      ...(relativePath === undefined ? {} : { relativePath }),
      createdAt: now,
      updatedAt: now,
    };
    await this.requireStandaloneDocs().put(documentKey(docId), { text: converted.markdown });
    await this.requireDocuments().put(documentKey(docId), record);
    this.operations.set(input.operationId, docId);
    this.fireIngest(actor, base, rule, docId);
    return this.documentDto(record);
  }

  private async persistImported(
    base: KnowledgeBaseRecord,
    docId: string,
    operationId: string,
    name: string,
    entry: LibraryTreeEntry,
    original: { sha: string; size: number },
    metadata?: KbMetadata,
  ): Promise<KbDocument> {
    const asset = entry.asset;
    const revision = entry.revision;
    if (!asset || !revision) throw new Error('library importAsset returned no asset/revision pair.');
    const warnings = [...revision.conversionWarnings];
    if (revision.originalSha256 && revision.originalSha256 !== original.sha) {
      warnings.push(`sha 对账不一致：上传 sha256 ${original.sha} 与 library revision sha256 ${revision.originalSha256} 不一致。`);
    }
    const failed = revision.conversionStatus === 'failed';
    // A failed conversion still landed the asset in library (its contract);
    // the KB document records the failure with the first attempt consumed.
    // KB-04's pipeline owns further attempt accounting from here.
    const record: KbDocumentRecord = {
      id: docId,
      kbId: base.id,
      assetId: asset.id,
      revisionId: revision.id,
      name,
      owner: base.owner,
      status: failed ? 'failed' : 'pending',
      attempts: failed ? 1 : 0,
      chunkCount: 0,
      warnings,
      ...(failed ? { failure: { code: 'KB_PARSE_FAILED', message: 'library 转换失败，未能生成 markdown 正文。' } } : {}),
      operationId,
      ...(metadata === undefined ? {} : { metadata: { ...metadata } }),
      originalSha256: original.sha,
      originalByteLength: original.size,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    await this.requireDocuments().put(documentKey(docId), record);
    this.operations.set(operationId, docId);
    return this.documentDto(record);
  }

  private async uploadAttached(
    actor: ActorContext,
    base: KnowledgeBaseRecord,
    rule: IngestRuleRecord,
    input: KbUploadInput,
    attach: { readonly assetId: string; readonly revisionId?: string },
    name: string,
    relativePath?: string,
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
    // Registration-only ingest: no bytes are written, no body copy is made and
    // NO new library asset is produced — the record just references the
    // existing asset/revision (OCR→KB bridge, plan §7).
    const docId = randomUUID();
    const now = nowIso();
    // 从资料库登记时把原件字节**复制**进共享 objects/（M2 §3）：登记后的文档不再
    // 依赖原上传者的私有 library——否则成员 A 登记的库成员 B 下载不到原件。
    const originalPath = await this.requireObjects().putOriginal(docId, resolved.revisionId, name, original);
    const record: KbDocumentRecord = {
      id: docId,
      kbId: base.id,
      assetId: resolved.assetId,
      revisionId: resolved.revisionId,
      name,
      owner: base.owner,
      status: 'pending',
      attempts: 0,
      chunkCount: 0,
      warnings: [],
      operationId: input.operationId,
      originalSha256: sha,
      originalByteLength: original.byteLength,
      originalPath,
      mediaType: mediaTypeOf(name),
      ...(relativePath === undefined ? {} : { relativePath }),
      ...(input.metadata === undefined ? {} : { metadata: { ...input.metadata } }),
      createdAt: now,
      updatedAt: now,
    };
    await this.requireDocuments().put(documentKey(docId), record);
    this.operations.set(input.operationId, docId);
    this.fireIngest(actor, base, rule, docId);
    return this.documentDto(record);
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
  private recordValues<V>(table: KvTable<string, V>): V[] {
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

  private documentDto(record: KbDocumentRecord): KbDocument {
    return {
      id: record.id,
      kbId: record.kbId,
      assetId: record.assetId,
      revisionId: record.revisionId,
      name: record.name,
      ...(record.relativePath === undefined ? {} : { relativePath: record.relativePath }),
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
