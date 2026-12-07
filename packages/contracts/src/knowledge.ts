import type { ActorContext, ResourceOwner } from './governance.js';
import type { LibraryTreeEntry } from './library.js';

/**
 * Knowledge-base service contract (subpath `workdsh-contracts/knowledge`).
 *
 * DTOs and the service surface only — no business implementation, no Cordis,
 * UI or storage dependency. The document body is OWNED by the library plugin:
 * uploads land through `LibraryService.importAsset` (or the attach-mode
 * registration for existing assets) and every chunk references the library
 * asset/revision as the single content source. This contract fixes the
 * knowledge-base objects, the ingest state machine and the retrieval/answer
 * shapes shared by the knowledge page, the Agent tools and the external MCP
 * endpoint.
 *
 * Plan reference: docs/design/knowledge/plan.md §6（契约草案 v6）.
 */

export type KbIngestStatus = 'pending' | 'parsing' | 'indexing' | 'ready' | 'failed';

export type KbChunkStrategy = 'auto' | 'heading' | 'heuristic' | 'recursive' | 'legacy';

/** 切分配置（默认值与钳制规则对齐 WeKnora，见第 7.2 节）。 */
export interface KbChunkConfig {
  readonly size: number;                          // 默认 512；绝对上限 7500（rune）
  readonly overlap: number;                       // 默认 80；> size/2 时钳制为 size/2
  readonly separators: readonly string[];         // 默认 ["\n\n", "\n", "。"]
  readonly strategy: KbChunkStrategy;             // 默认 'recursive'（0.1 实现）；auto/heading/heuristic 契约保留
  /** >0 时按语言字符比换算 token 预算并与字符预算取更小（0.9 安全系数）。换算比：en 4.0 / de 4.5 / zh 1.7 / mixed 3.0。 */
  readonly tokenLimit?: number;
  /** 父子分块（契约保留，0.1 不实现）：默认 parent 4096 / child 384，子块 overlap 固定 childSize/5。 */
  readonly parentChild?: { readonly parentSize: number; readonly childSize: number };
  /** 单文档 chunk 数上限（WeKnora 无此限，本项目防失控新增）：超出明确报错 KB_CHUNK_LIMIT，不静默截断。默认 5000。 */
  readonly maxChunks: number;
}

export interface IngestRule {
  readonly id: string;
  readonly kbId: string;
  readonly formats: readonly string[];            // 允许的扩展名，归一化为带点小写（默认对齐 library：.md/.txt/.html/.pdf/.docx/.pptx）
  readonly maxBytes: number;                      // 默认 50 MiB（对齐 library 单文件上限）
  readonly namePattern?: string;                  // 命名规则（正则）
  readonly dedup: 'sha256' | 'name+size' | 'none';// 默认 'sha256'（复用 library originalSha256）
  readonly metadataRequired: readonly string[];   // 必填元数据键（metadataKeys 的子集；缺任一键即 KB_METADATA_MISSING）
  /**
   * 全部定义的元数据键（2026-11-11 起：元数据默认选填，仅 `metadataRequired` 子集强制；
   * 缺省视为只有 `metadataRequired` 中的键）。上传时按键填值，随文档展示、可过滤、可检索。
   */
  readonly metadataKeys?: readonly string[];
  readonly chunk: KbChunkConfig;
  readonly indexing: KbIndexingStrategy;
  readonly retry: { readonly maxAttempts: number }; // 默认 3；attempt 计数跨解析与索引全程
}

/**
 * 规则的可构造形态（v6 修正）：`IngestRule` 的 `id`/`kbId` 由服务端在建库时生成，
 * 调用方在 `createBase` 阶段尚不持有 `kbId`，故入参一律用 `IngestRuleInput`——
 * 否则 `createBase(actor, title, rule)` 在类型上无法构造（循环依赖）。
 * `updateRule` 同样只接收可编辑字段，服务端保留原 `id`/`kbId`，调用方不得改写归属。
 */
export type IngestRuleInput = Omit<IngestRule, 'id' | 'kbId'>;

/** 文档元数据的值载体（v6 补）：必填键（`metadataRequired`）必须在此提供，缺键即 `KB_METADATA_MISSING`；选填键（`metadataKeys`）可缺省。 */
export type KbMetadata = Readonly<Record<string, string>>;

/**
 * 知识库上传入参（v6 补）：`metadata` 是 `metadataRequired` 的唯一值载体
 * （`LibraryImportInput` 无 metadata 字段，故不能直接复用为入参）；
 * 其余字段语义与 `LibraryImportInput` 对齐，服务端按白名单转发，不额外透传未声明字段。
 */
export interface KbUploadInput {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mediaType?: string;
  readonly source?: string;
  readonly sourceTaskId?: string;
  readonly operationId: string;
  readonly metadata?: KbMetadata;
  /**
   * 已有 library 资产的登记式入库（v6 补，OCR→KB 桥用）：提供时不做字节上传、不产生正文副本，
   * 仅登记关系并对该 revision 建索引；此时 `bytes` 被忽略（约定传空 `Uint8Array`），
   * 正文与尺寸一律取自 `assetId`/`revisionId` 指向的 library 资产。
   */
  readonly attach?: { readonly assetId: string; readonly revisionId?: string };
  /**
   * 上传时的目录相对路径（M2 优化一）。
   *
   * 浏览器文件夹上传的 `File.webkitRelativePath` 形如 `动物防疫/2026/预案.pdf`。
   * 服务端把它规范化后保存：`/` 分隔、去掉首尾与重复分隔符、拒绝 `..` 与绝对路径、
   * 上限 512 字符。**`name` 仍是纯文件名**，两者拼接才是完整路径。
   *
   * 缺省表示「该文档没有目录信息」（历史数据与单文件上传），按根目录处理。
   */
  readonly relativePath?: string;
}

/** 索引开关（对齐 WeKnora IndexingStrategy；0.1 仅 keyword 常开，vector 可选，wiki/graph 契约保留）。 */
export interface KbIndexingStrategy {
  readonly keyword: true;                         // BM25 常开（0.1 唯一保证可用）
  readonly vector: boolean;                       // 开启但 embedding 未配置/不可达/dims 或模型指纹不匹配 → failed（KB_RETRIEVAL_UNAVAILABLE），无 BM25 回退
  readonly wiki: false;                           // 0.1 固定 false（契约位）
  readonly graph: false;                          // 0.1 固定 false（契约位）
}

export interface KnowledgeBase {
  readonly id: string;
  readonly title: string;
  /**
   * 知识库描述（v11 补）：建库时可选，之后可经 `updateBase` 修改；未填写为空字符串。
   * 描述只是库的元数据，不参与检索与入库判定。
   */
  readonly description: string;
  readonly owner: ResourceOwner;
  readonly ingestRuleId: string;
  readonly status: 'active' | 'archived';         // 删除使用归档，不物理删除
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * 知识库列表项（v7 补）：`KnowledgeBase` 加派生聚合 `documentCount`。
 * 仅用于"枚举 + 计数"的单次调用；`createBase`/`getBase`/`archiveBase` 仍返回不带计数的 `KnowledgeBase`。
 * `canUpload`（2026-11-06）：当前主体对库执行 `knowledge.upload`（edit 级）授权是否允许——
 * 组织 owner 的 read 旁路只扩可见性，不授予上传，选择器据此过滤。
 */
export interface KnowledgeBaseSummary extends KnowledgeBase {
  readonly documentCount: number;
  readonly canUpload: boolean;
  /**
   * 库规则的元数据键切片（2026-11-11 v43）：入库选择器（OCR 入库等）据此在
   * 选中库旁渲染必填/选填填写项，缺必填键在本地拦截而不是等 `KB_METADATA_MISSING`。
   */
  readonly metadataRequired?: readonly string[];
  readonly metadataKeys?: readonly string[];
}

export interface KbDocument {
  readonly id: string;
  readonly kbId: string;
  readonly assetId: string;                       // 正文归属 library
  readonly revisionId: string;
  readonly name: string;
  /**
   * 目录相对路径（M2 优化一）：`/` 分隔、不含文件名本身，例如
   * `动物防疫/2026`。缺省表示根目录（历史数据与单文件上传）。
   */
  readonly relativePath?: string;
  readonly owner: ResourceOwner;
  readonly status: KbIngestStatus;
  readonly attempts: number;
  readonly chunkCount: number;
  readonly warnings: readonly string[];           // Validator 提示（不阻断）/重试提示
  readonly failure?: { readonly code: KbErrorCode; readonly message: string };
  /** 上传登记的结构化标签（metadataRequired 的值载体）；2026-11-11 起随文档视图下发。 */
  readonly metadata?: KbMetadata;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface KbChunk {
  readonly id: string;
  readonly documentId: string;
  readonly kbId: string;
  readonly ordinal: number;
  readonly content: string;
  /** 标题面包屑（如 "# 第一章\n## 1.2 节"）；与 content 分离存储，不计入 content，仅参与 indexText 与 UI 面包屑。 */
  readonly contextHeader?: string;
  /**
   * 原文 rune 偏移（v6 明确语义）：**"原文"指该文档经 library 转换后的 markdown 正文**
   * （即 `LibraryService.readText` 返回的 `revision.content`，也是切分输入），不是上传原始字节——
   * PDF/docx 的字节偏移无对应可读文本，故统一以转换后 markdown 为坐标系。
   * 偏移以 Unicode code point 计（与 Go rune 对齐，KB-04 定死实现：`Array.from`/`codePointAt`，不用 UTF-16 unit）；
   * 不变式：`End - Start == content` 的 code point 长度，用于原文还原与高亮定位。
   */
  readonly start: number;
  readonly end: number;
}

export interface KbSession {
  readonly id: string;
  readonly kbId: string;
  readonly organizationId: string;                // 绑定服务端主体，会话隔离真源
  readonly principalId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly lastMessageAt: string;                 // 仅活跃元数据；**不存消息正文**（消息真源归 Harness 会话日志，见多用户管理节）
}

/**
 * 会话选中项（v9 补）：composer 勾选的知识库，随该 Harness 会话持久化，
 * 由 `system-prompt/assemble` 注入"本轮可用知识库"清单，模型据此调用 `kb_search`/`kb_ask`。
 * 只保存 `kbIds` 关系；`title`/`status` 读取时从 `bases` 表解析，不复制为第二份状态真源。
 */
export interface KbTaskReference {
  /**
   * 引用所属 Harness 会话。**默认问答库没有会话**（M2 优化二），因此可选：
   * 会话勾选一定带值，默认问答库一定不带值。
   */
  readonly sessionId?: string;
  readonly kbId: string;
  readonly title: string;
  /** 归档库在读取时被过滤掉；保留字段供调用方诊断。 */
  readonly status: KnowledgeBase['status'];
  readonly selectedAt: string;
}

export interface KbQuery {
  readonly kbId: string;
  readonly text: string;
  readonly topK?: number;                         // 默认 8，上限 50
  /**
   * 元数据过滤（2026-11-11）：全部给定键精确匹配的文档才进入候选与结果；
   * 与 `text` 检索叠加（text 同时会命中元数据值）。
   */
  readonly metadata?: KbMetadata;
}

export interface KbCitation {
  readonly documentId: string;
  readonly assetId: string;                       // 指向 library 资产（正文真源）
  readonly revisionId: string;
  readonly chunkId: string;
  readonly name: string;                          // 文档名
  readonly location?: string;                     // 定位（contextHeader 面包屑 / 章节）
  readonly excerpt: string;
  /**
   * 相关性得分（KB-05 定死语义，v7）：`indexing.vector=false` 的库为按结果集 max 归一化的
   * BM25 分（[0,1]）；开启向量的库为 RRF 融合分 `Σ 1/(60 + rank)`（上界 2/(60+1)，仅单腿命中时为
   * 1/(60+rank)）。两种模式的得分不可跨库、跨模式比较；rerank 只改变返回顺序与截断，**不改写本字段**。
   */
  readonly score: number;
  /**
   * 公文写作材料角色（2026-11-04 双模式，可选加性字段）：`cite`＝参考资料（引用原文数据、
   * 句末标注），`imitate`＝仿写范文（只仿结构骨架与文风，不沿用数据事项）。缺省视为 `cite`，
   * 既有调用方零兼容成本。该字段只在公文写作消费侧有语义，知识库/资料库检索侧透传不解释。
   */
  readonly role?: "cite" | "imitate";
}

export interface KbAnswer {
  readonly question: string;
  /** 0.1 为检索拼装语义：服务侧不生成答案文本，返回带引用的可引用上下文；答案由调用方模型生成（Harness 会话模型或外部 MCP 调用方自有 LLM）。服务侧生成列为后续增强（通道可用性由 KB-01 ③ 探针定）。 */
  readonly context: string;
  readonly citations: readonly KbCitation[];
  readonly sessionId: string;
}

export type KbErrorCode =
  | 'KB_NOT_FOUND'                // 知识库/文档/规则不存在或不属于当前主体
  | 'KB_FORMAT_REJECTED'          // 格式不在白名单
  | 'KB_TOO_LARGE'                // 超过 maxBytes
  | 'KB_NAME_INVALID'             // 命名不符 namePattern
  | 'KB_DUPLICATE'                // 去重命中（返回已有文档引用，不视为错误路径时走 warnings）
  | 'KB_METADATA_MISSING'         // 必填元数据键缺失
  | 'KB_CHUNK_LIMIT'              // 超过单文档 chunk 上限（明确失败，不静默截断）
  | 'KB_PARSE_FAILED'             // 解析失败/解析产物为空
  | 'KB_INDEX_FAILED'             // 索引构建失败
  | 'KB_RETRIEVAL_UNAVAILABLE'    // 检索内核不可用（vectorEnabled 且 embedding 未配置/不可达，或已存向量 dims/模型指纹不匹配需重建）；无 BM25 回退
  | 'KB_RETRIEVAL_FAILED'         // 检索/embedding 调用失败或响应形状不符
  | 'KB_SESSION_NOT_FOUND'        // 会话不存在或不属于当前主体
  | 'KB_INGEST_ACTIVE'            // 文档处于非终态摄取中（pending/parsing/indexing），拒绝删除等结构性变更
  | 'KB_LIBRARY_REQUIRED'        // 资料库插件未安装：attach 登记/资料库浏览不可用（library-optional 方案，2026-11-05）
  | 'KB_UNAUTHORIZED'            // 主体/组织授权不通过（含对外端点 401/403 体）
  | 'KB_MCP_TOKEN_FAILED'        // ADR-0039 账号级 MCP 令牌签发/轮换失败（官方 authorization 通道异常）
  | 'KB_ORIGINAL_MISSING';       // 该文档没有留存原件（M2 之前的历史记录只保留了转换后的正文）

export interface KnowledgeBaseOptions {
  /** 归属范围（IA-08）：建库时固定，之后不可改写。默认 `personal`。 */
  readonly scope?: 'personal' | 'organization';
  /** 描述（v11 补）：可选，最长 1024 字符；空白视为未填写。 */
  readonly description?: string;
}

/** `updateBase` 的可编辑字段（v11 补）：`title`/`description` 均可选，至少给一个；空描述表示清空。 */
export interface KnowledgeBasePatch {
  readonly title?: string;
  readonly description?: string;
}

export interface KnowledgeService {
  createBase(actor: ActorContext, title: string, rule: IngestRuleInput, signal?: AbortSignal, options?: KnowledgeBaseOptions): Promise<KnowledgeBase>;
  /**
   * 修改库的名称/描述（v11 补）：只改元数据，不动文档、分块、索引与资料库内容。
   * 名称变更会同步重命名该库在资料库的服务端文件夹（同名冲突按 `名称 (n)` 消歧）。
   * 归档库只读，拒绝修改（`KB_NOT_FOUND`）；需要 `manage` 权限。
   */
  updateBase(actor: ActorContext, kbId: string, patch: KnowledgeBasePatch, signal?: AbortSignal): Promise<KnowledgeBase>;
  updateRule(actor: ActorContext, ruleId: string, rule: IngestRuleInput, signal?: AbortSignal): Promise<IngestRule>;
  listBases(actor: ActorContext, signal?: AbortSignal): Promise<readonly KnowledgeBase[]>;
  /**
   * 枚举 + 计数（v7 补）：与 `listBases` 相同的可见性与排序，另附每个库的 `documentCount`。
   * 供 MCP `kb_list` 单次调用取得 `document_count`，避免"每库一次 listDocuments"的 N+1 全表扫描与 N 条审计；
   * 计数在同一次读取内由服务层聚合（文档表仍由本服务唯一拥有），不新增状态真源。
   */
  summarizeBases(actor: ActorContext, signal?: AbortSignal): Promise<readonly KnowledgeBaseSummary[]>;
  /** 单库读（v6 补）：页面与 MCP 均需按 kbId 取库元数据；不存在/不属于当前主体/跨组织 → `KB_NOT_FOUND`。 */
  getBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<KnowledgeBase>;
  /** 规则读（v6 补）：预览、规则编辑回显与重试前确认用。 */
  getRule(actor: ActorContext, ruleId: string, signal?: AbortSignal): Promise<IngestRule>;
  /**
   * 归档：仅把 `status` 改为 `archived`（资料库 folder、文档、chunks 与向量全部保留）。
   * 归档库只读；幂等（已归档再调用返回当前记录）。
   */
  archiveBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<KnowledgeBase>;
  /**
   * 恢复归档（v9 补）：把 `archived` 反向改回 `active`，解除只读。
   * 归档是 metadata-only，因此恢复不重建 folder、不重跑入库、不消耗重试预算；
   * 幂等（未归档再调用返回当前记录）。需要 `manage` 权限。
   */
  restoreBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<KnowledgeBase>;
  /**
   * 彻底删除（2026-11-09 用户指令）：不可恢复地删除知识库本体、全部文档
   * （含分块/向量/standalone 直传正文）与摄取规则；library 在场时连同该库
   * 绑定的资料库目录（base.folderId）及其下全部文档一并删除。归档库也可
   * purge。幂等：库不存在时抛 KB_NOT_FOUND。需要 `manage` 权限。
   */
  purgeBase(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<void>;
  /** 文档列表（v6 补）：页面文档状态列表与 MCP `kb_status` 无 documentId 时的批量查询；按 status 可选过滤，owner 过滤在服务层。 */
  listDocuments(actor: ActorContext, kbId: string, filter?: { readonly status?: KbIngestStatus }, signal?: AbortSignal): Promise<readonly KbDocument[]>;
  /** 幂等：同 operationId 返回已有 KbDocument。正文经 LibraryService.importAsset 落 library，本服务只登记关系与状态；`input.attach` 提供时走登记式入库（不复制正文）。 */
  upload(actor: ActorContext, kbId: string, input: KbUploadInput, signal?: AbortSignal): Promise<KbDocument>;
  documentStatus(actor: ActorContext, kbId: string, documentId: string, signal?: AbortSignal): Promise<KbDocument>;
  /** 失败重试：attempts < maxAttempts 时置回 pending（按当前规则重跑）；超限返回当前 failed 文档 + 警告。ready 文档重试 = 显式重建（KB-05 代际迁移逐文档重嵌，不受失败预算约束）。 */
  retry(actor: ActorContext, kbId: string, documentId: string, signal?: AbortSignal): Promise<KbDocument>;
  /**
   * 文档删除（v8 补）：仅终态（ready/failed）文档可删；非终态（pending/parsing/indexing）
   * 拒绝 `KB_INGEST_ACTIVE`。删除移除本服务的文档记录、chunks 与向量索引数据；
   * 登记式/上传式入库的正文真源都在 library，源资产一律保留（资料归 library 所有）。
   * 归档库只读，拒绝删除。不回收已消费的 operationId（重放同一 operationId 仍为 `KB_DUPLICATE`）。
   */
  removeDocument(actor: ActorContext, kbId: string, documentId: string, signal?: AbortSignal): Promise<void>;
  /**
   * 下载原件（M2 优化一）：返回该文档上传时的**原始字节**与文件名/媒体类型。
   *
   * 原件存放在共享存储根下（`<storageRoot>/objects/<docId>/<revId>/original.<ext>`），
   * 因此在共享实例里任何成员都能下载别人上传的文件。历史记录若无原件（早期版本
   * 只保留转换后的正文），明确抛 `KB_ORIGINAL_MISSING`，绝不静默返回空字节。
   */
  downloadOriginal(actor: ActorContext, kbId: string, documentId: string, signal?: AbortSignal):
    Promise<{ readonly fileName: string; readonly mediaType: string; readonly bytes: Uint8Array }>;
  /**
   * 分块预览（v8 语义修订）：对**已入库文档**按该库当前切分规则预览分块结果，不写库、不入索引、不消耗重试预算。
   * 内容与入库管线同源——经注入的 `LibraryService.readText` 读取该文档 `assetId`/`revisionId` 指向的
   * library 修订转换后 markdown（chunk 偏移坐标系，见 `KbChunk.start/end`）。overrides 可临时覆盖 chunk
   * 配置（仅本次预览生效，与规则同样的归一化/钳制）。0.1 之前 `name+bytes` 的本地文件预览形态已废弃：
   * 页面不再选择本地文件，bytes → markdown 的转换统一归 library 入库管线所有。
   */
  previewDocument(actor: ActorContext, kbId: string, documentId: string, overrides?: Partial<KbChunkConfig>, signal?: AbortSignal):
    Promise<{ readonly chunks: readonly Omit<KbChunk, 'id' | 'documentId'>[]; readonly diagnostics: readonly string[] }>;
  /**
   * 资料库节点枚举（v8 补）：页面「从资料库登记」选择器用。只读转发注入的 `LibraryService.list`，
   * 授权与可见性由 library 服务按 actor 裁定；本方法不复制、不缓存 library 数据。
   */
  listLibraryNodes(actor: ActorContext, parentId?: string, signal?: AbortSignal): Promise<readonly LibraryTreeEntry[]>;
  search(actor: ActorContext, query: KbQuery, signal?: AbortSignal): Promise<readonly KbCitation[]>;
  createSession(actor: ActorContext, kbId: string, title?: string, signal?: AbortSignal): Promise<KbSession>;
  listSessions(actor: ActorContext, kbId: string, signal?: AbortSignal): Promise<readonly KbSession[]>;
  /** sessionId 可选（v3）：显式传入走指定会话（页面历史分组）；省略时服务端按 actor 自动解析——Harness 内绑定 `ActorContext.sessionId`（同页同会话自动归并），对外 MCP 按传输会话自动建临时会话。模型工具与外部调用方因此无需预建会话。 */
  ask(actor: ActorContext, query: KbQuery, sessionId?: string, signal?: AbortSignal): Promise<KbAnswer>;
  /**
   * 会话勾选（v9 补）：整组覆盖写入当前 Harness 会话选中的知识库。
   * 只接受本人可见的库（不存在/他主体 → `KB_NOT_FOUND`）；归档库仍可被勾选读取，
   * 但检索入口本身对归档库只读拦截，因此 UI 侧只列 `active` 库。
   * 上限 32 项；去重后按入参顺序保存，返回解析后的引用。
   */
  setTaskSelection(actor: ActorContext, sessionId: string, kbIds: readonly string[], signal?: AbortSignal): Promise<readonly KbTaskReference[]>;
  /** 读取会话勾选（v9 补）：过滤掉已删除/已归档的库，`title` 取当前库标题。 */
  taskSelection(actor: ActorContext, sessionId: string, signal?: AbortSignal): Promise<readonly KbTaskReference[]>;
  /**
   * 读取「默认问答库」（M2 优化二）：按主体持久化的一份偏好，新建对话时自动带入。
   *
   * 与 `taskSelection` 是两件事：那是「这一次会话选了哪几个库」，这是「我习惯用
   * 哪几个库」。返回时已过滤掉已删除/已归档的库，因此过期偏好不会把用户带进空检索。
   */
  defaultSelection(actor: ActorContext, signal?: AbortSignal): Promise<readonly KbTaskReference[]>;
  /**
   * 写入「默认问答库」（M2 优化二）：整组覆盖，上限 32 项；空数组表示清除默认。
   * 只接受当前主体可见的库（不存在/跨组织 → `KB_NOT_FOUND`）。
   */
  setDefaultSelection(actor: ActorContext, kbIds: readonly string[], signal?: AbortSignal): Promise<readonly KbTaskReference[]>;
}
