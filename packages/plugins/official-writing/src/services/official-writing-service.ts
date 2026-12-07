/**
 * OW-06 写作主链路服务（issue-006）：提纲、初稿、续写与改写。
 *
 * 职责边界（方案 §2/§7，issue Scope）：模型负责正文产出与补写——调用走官方会话
 * 与模型路由（Agent 在 Session 内生成内容后经 `src/tools/ow-tools.ts` 提交），
 * 本服务**不新建 loop、不直连模型服务**，只负责把模型产出组织为结构化块、
 * 经 OW-05 存储域落新修订，并在每次生成/改写后调用 issue-003 规则引擎复检，
 * 把 `NormReport` 与当前 draftRevision 强绑定。
 *
 * 工具入口与页面入口调用**同一**业务服务（无第二执行状态）。所有权、组织隔离
 * 与修订纪律（只追加、乐观并发）全部由 WritingStore 强制，本层不复制这些规则。
 *
 * 提纲修订形态：OW-05 存储面以「新提纲对象」为追加单位（新 id、revision 1，
 * 提纲表按 id 单键），因此每次 `proposeOutline` 落一条新提纲记录；会话内提纲
 * 历史即对象级只追加序列。同 id 的 (outlineId, revision) 修订键需存储层扩展，
 * 不在本 issue 允许路径内（issue Scope），README 已登记该边界。
 */
import type {} from "@deepseek-ai/dsh-fs";
import { Context, Service } from "@deepseek-ai/cordis";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import type { KbCitation, KnowledgeService } from "workdsh-contracts/knowledge";
import type { LibrarySearchHit, LibraryService } from "workdsh-contracts/library";
import type { OfficeBlockInput, OfficeDocumentLayout, OfficeRunInput } from "workdsh-contracts/office";
import type {
  Draft,
  NormReport,
  Outline,
  WritingSession,
} from "workdsh-contracts/official-writing";
import {
  OfficialWritingError,
  stripCitationMarks,
  validateCitation,
  type KbCitationInput,
  type NormIssueInput,
  type OfficialWritingErrorCode,
  type OutlineSectionInput,
} from "../domain/index.js";
import type { OfficialDocSkeletonSection } from "../domain/doc-type.js";
import { getDocTypeSpec } from "../domain/doc-type.js";
import { convertToMarkdown } from "workdsh-converters";
import type { LibraryAssetKind } from "workdsh-contracts/library";
import { renderOfficialDocx } from "../export/docx.js";
import { runNormalization } from "../rules/engine.js";
import { applyFixes as applyEngineFixes } from "../rules/engine.js";
import type { NormBlock, NormBlockKind } from "../rules/types.js";
import { openOfficialWritingDomain, WritingStore, type WritingRecordRecord, type WritingTaskView } from "../storage/index.js";
import type { IdentityService } from "workdsh-contracts";
import { detectGovernance, GovernedOwAdapter, SingleUserOwAdapter, type OwGovernanceAdapter } from "../governance/adapter.js";
import {
  checkLayout as checkLayoutOf,
  ORG_GB9704_OVERRIDES,
  resolveGb9704Params,
  type Gb9704Font,
  type Gb9704Overrides,
  type Gb9704Params,
} from "../layout/index.js";
import { assertExportReady, docTypeNoticeOf, toIssueInputs } from "./normalize-service.js";
import {
  assignBlockIds,
  BLOCK_KIND_GUIDANCE,
  CITATION_PLACEHOLDER,
  normalizeGeneratedBlocks,
  parseBlocks,
  serializeBlocks,
  type BlockShape,
  type GeneratedBlockInput,
} from "./structured-blocks.js";
import {
  buildCheckPrompt,
  buildComposePrompt,
  buildMaterialCompressPrompt,
  buildOptimizePrompt,
  buildRewritePrompt,
  DEFAULT_MATERIAL_BUDGET_CHARS,
  EXCERPT_MAX_CODE_POINTS,
  materialBudgetChars,
  modelTextToBlocks,
  selectMaterialsByBudget,
  type ComposeMaterial,
} from "./compose.js";
import { assertCodePointLimit, decodeCanonicalBase64, DOCX_MAX_BYTES } from "./doc-text.js";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** 本插件唯一业务服务（工具/页面共用；OW-10 index.ts 装配）。 */
    workdshOfficialWriting: OfficialWritingService;
  }
}

/**
 * 可选协作插件的公开契约引用：knowledge（D17）/ officeContent（P1-01）/ library
 * （P1-06）/ llm + agentDefaultModel（官方模型运行时）。Cordis `provide` 把实现
 * 存进提供方 fiber 的 store，属性读取只沿祖先 fiber 链查找——兄弟插件提供的服务
 * 对裸读不可见；因此由 `src/index.ts` 的 attach scope 经 Cordis `inject`
 * （registry 全局通知，跨 bundle 可见）解析后注入。缺席保持 undefined，各懒解析
 * 方法按原语义明确失败（ow/knowledge-unavailable 等，不回退、不静默）。
 */
export interface WritingCollaborators {
  knowledge?: KnowledgeService;
  library?: LibraryService;
  llm?: WritingLlmRuntime;
  agentDefaultModel?: WritingAgentDefaultModel;
}

/** 提纲生成指引（prepare 返回；hints 参与生成，骨架来自文种登记表默认值）。 */
export interface OutlineGuide {
  readonly session: WritingSession;
  readonly docType: { readonly key: string; readonly name: string; readonly scenario: string };
  readonly skeleton: readonly OfficialDocSkeletonSection[];
  readonly hints?: string;
}

/** 页面材料引用框的知识库条目（可见 active 库；documentCount 供空库置灰）。 */
export interface MaterialBaseView {
  readonly id: string;
  readonly title: string;
  readonly documentCount: number;
}

/**
 * 官方模型运行时（dsh-llm 公开导出 `LlmRuntime`）的最小使用面：页面按钮生成初稿
 * 经官方运行时调用模型——provider/model 取自官方 `agentDefaultModel`（组织管理
 * 模型配置的真源），凭据解析与传输均归官方适配器，本插件不自带模型路由。
 */
export interface WritingLlmRuntime {
  listProviders(): readonly { readonly id: string }[];
  stream(options: {
    readonly provider: string;
    readonly model: string;
    readonly system?: string;
    readonly messages: readonly {
      readonly role: "user";
      readonly content: readonly { readonly type: "text"; readonly text: string }[];
    }[];
    /** 推理力度（官方 GenerateOptions 公开参数）：关=off，深度思考=high。 */
    readonly reasoningEffort?: "off" | "minimal" | "low" | "medium" | "high" | "max";
    /** 单次输出 token 上限（官方公开参数）：防止思考/正文撞默认上限被截断。 */
    readonly maxTokens?: number;
    readonly signal?: AbortSignal;
  }): AsyncIterable<
    | { readonly type: string; readonly text?: string; readonly reason?: { readonly kind: string; readonly failure?: { readonly code: string; readonly message: string } } }
  >;
  /**
   * 调用配置校验（官方 LlmRuntime 公开方法，dsh-llm 0.1.7-alpha.1）：校验
   * provider/model/reasoningEffort 组合，不支持时抛 `UNSUPPORTED_REASONING_EFFORT`。
   * 用于生成前探测模型实际支持的推理力度——省略参数时运行时会用适配器默认等级
   * 补齐（`effective = requested ?? reasoning.defaultEffort`），导致「关思考」实际
   * 仍在思考（2026-11-10 用户实测开/关耗时相同）；必须显式选出被接受的等级。
   * 旧运行时可能没有该方法（可选），缺省时退回省略策略。
   */
  resolveCallConfig?(config: {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort?: "off" | "minimal" | "low" | "medium" | "high" | "max";
  }): Promise<unknown>;
}

/** 官方默认模型服务（dsh agentDefaultModel）的最小使用面。 */
export interface WritingAgentDefaultModel {
  currentSelection(): { readonly provider: string; readonly model: string };
}

/**
 * 官方 settings 控制器（`@deepseek-ai/dsh-api-settings-controller` SettingsController）
 * 的最小使用面：单人版「关闭思考」自动登记 llm-pi-ai 模型推理等级用。admin 插件
 * 模型配置页走同一官方服务热写（唯一真源仍是官方 settings，本插件只补齐缺失的
 * reasoningEfforts/compat 字段，不抢注 provider）。
 */
interface WritingSettingsController {
  describe(): Promise<{ readonly namespaces: readonly { readonly ns: string; readonly value?: unknown }[] }>;
  update(ns: string, patch: Record<string, unknown>): Promise<unknown>;
}

/** 初稿生成指引（prepare 返回：提纲 + 块规范 + 引用占位约定）。 */
export interface DraftGuide {
  readonly session: WritingSession;
  readonly outline: Outline;
  readonly blockKinds: typeof BLOCK_KIND_GUIDANCE;
  readonly citationPlaceholder: string;
}

/** 续写/改写指引（prepare 返回：草稿头修订 + 带 ID 块投影）。 */
export interface RevisionGuide {
  readonly draft: Draft;
  readonly blocks: readonly NormBlock[];
  readonly citationPlaceholder: string;
}

/** 续写输入：锚点块之后插入新块（缺省锚点 = 文末）；只插入，不覆盖既有块。 */
export interface ContinueDraftInput {
  /** 乐观并发基线：所基于的当前修订号（过期 → ow/revision-conflict）。 */
  readonly expectedRevision: number;
  readonly blocks: readonly GeneratedBlockInput[];
  /** 锚点块 ID（prepare 返回的块 id）；缺省追加到文末。 */
  readonly afterBlockId?: string;
  /** 新增引用；既有引用自动沿用（同来源块去重）。 */
  readonly citations?: readonly KbCitationInput[];
}

/** 改写范围。sentence/paragraph 为单块替换；section 为「标题 + 属块」范围替换。 */
export type RewriteScope = "sentence" | "paragraph" | "section";

/** 改写输入：定位目标 → 以 replacement 块替换（其余块保持逐字节不变）。 */
export interface RewriteDraftInput {
  readonly expectedRevision: number;
  readonly scope: RewriteScope;
  /** sentence/paragraph 必填；section 可用（必须是标题块）。 */
  readonly blockId?: string;
  /** section 定位：标题文本（首个 text 包含该串的标题块）。 */
  readonly sectionTitle?: string;
  readonly blocks: readonly GeneratedBlockInput[];
}

/** 规范化检查结果（OW-07，方案 §7 `normalize`）：新修订草稿 + 与其绑定的最新报告。 */
export interface NormalizeResult {
  readonly draft: Draft;
  readonly report: NormReport;
  /** 未覆盖文种的规则覆盖提示（已覆盖文种缺省；不进入持久报告，由呈现层透出）。 */
  readonly docTypeNotice?: string;
}

/** 选择性修复结果（OW-07，方案 §7 `applyFixes`）：新修订 + 复检报告 + 应用明细。 */
export interface ApplyFixesResult {
  readonly draft: Draft;
  readonly report: NormReport;
  /** 实际应用的规则 ID（引擎管线顺序；只含 fixable 且当前有违规的规则）。 */
  readonly applied: readonly string[];
  /** 请求了但未应用的规则 ID（不可自动修复、或当前无违规）。 */
  readonly notApplied: readonly string[];
  readonly docTypeNotice?: string;
}

/** 导出格式（issue-009）：首期仅 docx——docx 生成链由 office 插件唯一拥有。 */
export type WritingExportFormat = "docx";

/**
 * 生成任务启动载荷（2026-11-02 第十轮）：按 kind 只填对应字段。
 * 改写/检查用 `source`（原文或 docx 字节），服务端解析成正文后入任务表。
 */
export interface GenerationTaskInput {
  readonly kind: "compose" | "optimize" | "rewrite" | "check";
  readonly label: string;
  readonly sessionId?: string;
  readonly outlineId?: string;
  readonly citations?: readonly KbCitationInput[];
  readonly materialInstruction?: string;
  /** 详细内容（事由，2026-11-04）：仅 compose 消费，主题装不下的完整背景说明。 */
  readonly subjectDetail?: string;
  /** 仿写说明（2026-11-04 双模式）：仅 compose 消费，作用于 role=imitate 范文材料。 */
  readonly imitateInstruction?: string;
  readonly draftId?: string;
  readonly expectedRevision?: number;
  readonly direction?: string;
  readonly source?: RewriteSourceInput;
  readonly docType?: string;
  readonly recordId?: string;
  /** 深度思考开关（2026-11-03 耗时优化）：缺省 = 关。 */
  readonly thinking?: boolean;
}

/** 单次生成任务的服务端上限（10 分钟）：挂起的模型流不能永久占「进行中」。 */
const GENERATION_TASK_TIMEOUT_MS = 600_000;

/** 截断降级告警（finish=length 且正文非空）：随改写/检查记录落库并在页面展示。 */
const TRUNCATION_WARNING = "模型输出达到上限被截断，结果可能不完整，建议重试或开启/关闭深度思考后再次生成。";

/** 流式进度上报节流（2026-11-03 流式显示）：时间或字数任一达标即上报。 */
const PROGRESS_EMIT_MS = 800;
const PROGRESS_EMIT_CHARS = 256;
/** 任务投影里的进度正文上限：只留尾部，控制轮询载荷（页面展示尾部足够）。 */
const PROGRESS_TEXT_CAP = 4000;

/** 改写页输入（2026-10-27）：粘贴正文或上传 docx（fileName + bytes），二选一。 */
export interface RewriteSourceInput {
  readonly text?: string;
  readonly fileName?: string;
  readonly bytes?: Uint8Array;
}

/** 改写结果（无状态，不落存储域）：模型改写后的正文 + 转换告警（docx 链）。
 * recordId：本次结果落库的公文记录 ID（第十二轮需求②——页面据此定位新会话条目）。 */
export interface RewriteResult {
  readonly content: string;
  readonly warnings: readonly string[];
  readonly recordId?: string;
}

/** 检查结果（无状态）：规则引擎结构规范问题 + 模型审读（错别字/语病）+ 转换告警。 */
export interface CheckResult {
  readonly issues: readonly {
    readonly rule: string;
    readonly severity: "info" | "warn" | "error";
    readonly message: string;
    readonly fixable: boolean;
  }[];
  readonly summary: { readonly errors: number; readonly warnings: number; readonly infos: number };
  /** 未覆盖文种的规则覆盖提示（未选文种时仅通用规则，呈现层可隐藏）。 */
  readonly docTypeNotice?: string;
  /** 模型审读文本（错别字/标点/语病/格式逐条或「未发现明显问题」）。 */
  readonly review: string;
  readonly warnings: readonly string[];
  /** 本次结果落库的公文记录 ID（第十二轮需求③——页面据此定位新会话条目）。 */
  readonly recordId?: string;
}

/**
 * 导出回执（issue-009 AC3/AC7）：本插件自产的 docx 字节 + library 归档资产。
 *
 * 2026-12 起 docx 由本插件自己的 OOXML 生成器产出（`src/export/docx.ts`），不再
 * 经 office 工作副本 + `content_export` 工具往返——「块 → docx」是纯函数，
 * 调用方（Agent 工具或页面）拿到的就是最终字节。
 */
export interface WritingExportResult {
  readonly draftId: string;
  readonly draftRevision: number;
  /** 交付文件名（标题 → 文件系统安全名）。 */
  readonly fileName: string;
  readonly mimeType: string;
  /** canonical base64 docx 字节；调用方自行落盘或交付。 */
  readonly bytes: string;
  /** 实际渲染的块数（页面与验收据此核对，不参与业务判定）。 */
  readonly blocks: number;
  /** 资料库在装时的归档资产（library 唯一拥有归档；缺席则只有字节）。 */
  readonly assetId?: string;
  readonly assetName?: string;
}

/** 导出选项：GB/T 9704 覆盖项（缺省 = 国标默认值）。 */
export interface ExportOptions {
  readonly overrides?: Gb9704Overrides;
}

/**
 * 页面导出回执（OW-11 三页导出）：纯读投影——docx 字节以 canonical base64
 * 回给浏览器直下，不落工作副本、不改修订、不做 library 归档。生成链仍唯一经
 * office 公开面 `renderDocx`（`documentDocx` 同源，不新建 OOXML 生成器）。
 */
export interface WritingDocumentExport {
  readonly fileName: string;
  readonly mimeType: string;
  /** canonical base64（浏览器 `atob` → `Uint8Array` → `Blob`）。 */
  readonly bytes: string;
  /** 实际渲染的块数（便于页面与验收核对，不参与业务判定）。 */
  readonly blocks: number;
}

/** 引用合并：头修订既有引用沿用在前，新增引用按 documentId|revisionId|chunkId 去重。 */
export function mergeCitations(
  carried: readonly KbCitation[],
  additions?: readonly KbCitationInput[],
): KbCitationInput[] {
  const merged: KbCitationInput[] = [];
  const seen = new Set<string>();
  for (const citation of [...carried, ...(additions ?? [])]) {
    const key = `${citation.documentId}|${citation.revisionId}|${citation.chunkId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...citation });
  }
  return merged;
}

/** citeFrom 检索选项：topK 透传知识库（契约默认 8、上限 50 归知识库裁定）。 */
export interface CiteFromOptions {
  readonly topK?: number;
  /** 取消信号：透传 `KnowledgeService.search` 第三参，检索中途取消可中断。 */
  readonly signal?: AbortSignal;
}

/** 引用绑定结果：落（或不落）的新修订 + 实际新增引用（去重后；空数组 = 全部重复，未落修订）。 */
export interface CiteResult {
  readonly draft: Draft;
  readonly added: readonly KbCitation[];
  /** 跨库检索里失败但被降级处理的库（M2 优化二）；全成功时省略。 */
  readonly failures?: readonly MaterialSearchFailure[];
}

/**
 * 一条候选材料 + 它来自哪个库（M2 优化二）。
 *
 * `KbCitation` 本身不认识「库」这个概念（知识库插件一次只检索一个库），跨库合并
 * 之后要在卡片上标注「所属知识库」，所以这一层额外带上来源。绑定引用时这两个
 * 字段会被 `validateCitation` 丢掉——引用本身不需要知道库是谁。
 */
export interface MaterialCitation extends KbCitation {
  readonly kbId: string;
  readonly kbTitle?: string;
}

/** 一次跨库检索里失败的那个库：名称、错误码、原文，用于「哪些库没查到」的明确提示。 */
export interface MaterialSearchFailure {
  readonly kbId: string;
  readonly title?: string;
  readonly code: OfficialWritingErrorCode;
  readonly message: string;
  /** 知识库侧的原始错误码（如 `KB_RETRIEVAL_UNAVAILABLE`），便于诊断。 */
  readonly knowledgeCode?: string;
}

/** 跨库检索结果：合并后的候选（已去重、按 score 降序）+ 失败库清单。 */
export interface MaterialSearchResult {
  readonly citations: readonly MaterialCitation[];
  readonly failures: readonly MaterialSearchFailure[];
}

function requireNonEmpty(value: string, message: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed === "") {
    throw new OfficialWritingError("ow/citation-invalid", message);
  }
  return trimmed;
}

/**
 * 公文记录标题（2026-10-27 第四轮需求④）：取正文首个非空行（≤120 字符），
 * 空则回退缺省标签，便于用户在「公文记录」工作区辨别不同记录。
 */
function recordSubjectOf(content: string, fallback: string): string {
  const line = content
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry !== "");
  return line === undefined || line === "" ? fallback : line.slice(0, 120);
}

/**
 * 知识库错误映射（OW-08 AC「错误信息可区分不存在与无权限」）：按契约 KbErrorCode
 * 分支——`KB_NOT_FOUND`（含跨组织掩码）→ `ow/kb-not-found`；`KB_UNAUTHORIZED` →
 * `ow/kb-unauthorized`；其余 `KB_*` 与未知错误 → `ow/kb-search-failed`（附原始码）。
 * 只读契约层的 `code` 字段，不导入知识库插件实现。
 */
export function mapKnowledgeError(cause: unknown, kbId: string): OfficialWritingError {
  const code = (cause as { code?: unknown } | null | undefined)?.code;
  const message = cause instanceof Error && cause.message ? cause.message : "知识库检索失败。";
  if (code === "KB_NOT_FOUND") {
    return new OfficialWritingError(
      "ow/kb-not-found",
      `知识库 ${kbId} 不存在或对当前主体不可见（跨组织访问按不存在拒绝）。`,
      { kbId, knowledgeCode: code },
    );
  }
  if (code === "KB_UNAUTHORIZED") {
    return new OfficialWritingError("ow/kb-unauthorized", `对知识库 ${kbId} 无访问权限，拒绝引用。`, {
      kbId,
      knowledgeCode: code,
    });
  }
  const knowledgeCode = typeof code === "string" && code.startsWith("KB_") ? code : undefined;
  return new OfficialWritingError(
    "ow/kb-search-failed",
    `知识库检索失败：${message}`,
    { kbId, ...(knowledgeCode === undefined ? {} : { knowledgeCode }) },
  );
}

function invalidDraft(message: string, details?: Readonly<Record<string, unknown>>): OfficialWritingError {
  return new OfficialWritingError("ow/draft-invalid", message, details);
}

/**
 * 资料库错误映射（材料引用资料库来源）：只读契约层错误消息前缀，不导入 library
 * 插件实现。`library/not-found`（含跨组织掩码）→ `ow/library-not-found`；
 * `library/disabled`/`library/unavailable`/`library/invalid-actor` →
 * 对应领域码；其余 → `ow/library-search-failed`（附原始码）。
 */
export function mapLibraryError(cause: unknown, assetId?: string): OfficialWritingError {
  const message = cause instanceof Error && cause.message ? cause.message : "资料库检索失败。";
  const code = message.startsWith("library/") ? message.split(":", 1)[0] : undefined;
  const details = { ...(assetId === undefined ? {} : { assetId }), ...(code === undefined ? {} : { libraryCode: code }) };
  if (code === "library/not-found") {
    return new OfficialWritingError(
      "ow/library-not-found",
      "资料库条目不存在或对当前主体不可见（跨组织访问按不存在拒绝）。",
      details,
    );
  }
  if (code === "library/disabled") {
    return new OfficialWritingError("ow/library-disabled", "资料库条目已停用，不能作为引用材料。", details);
  }
  if (code === "library/unavailable") {
    return new OfficialWritingError("ow/library-unavailable", "资料库服务不可用。", details);
  }
  return new OfficialWritingError("ow/library-search-failed", `资料库检索失败：${message}`, details);
}

/**
 * 资料库命中 → 草稿引用（`KbCitation` 同形存储）：引用模型复用知识库契约形态，
 * 资料库侧按资产/修订定位——`documentId` 取节点 ID（同资产唯一）、`chunkId` 取
 * 修订 ID（资料库按整篇检索，无块级切分），`location` 优先取标题位置、缺省回退
 * 目录路径。字段语义映射登记在插件 README，不新增第二套引用契约。
 */
export function libraryHitToCitation(hit: LibrarySearchHit): KbCitation {
  return {
    documentId: hit.nodeId,
    assetId: hit.assetId,
    revisionId: hit.revisionId,
    chunkId: hit.revisionId,
    name: hit.name,
    ...(hit.location !== undefined && hit.location !== "" ? { location: hit.location } : { location: hit.folderPath }),
    excerpt: hit.excerpt,
    // 资料库相关度为标题命中 2 / 正文命中 1 / 空检索词 0 的整数口径，这里归一到
    // [0,1] 供页面「相关度」展示（与知识库 score 只用于展示、不参与判定的口径一致）。
    score: hit.score >= 2 ? 1 : hit.score >= 1 ? 0.6 : 0,
  };
}

/** 续写插入点：缺省 = 文末（最后一块之后）；空白锚点或锚点不存在 → ow/draft-invalid（不静默当作文末）。 */
export function resolveInsertIndex(blocks: readonly NormBlock[], afterBlockId?: string): number {
  if (afterBlockId === undefined) return blocks.length - 1;
  const anchor = afterBlockId.trim();
  if (anchor === "") {
    throw invalidDraft("续写锚点不能为空白：缺省文末请省略 afterBlockId 字段。", { afterBlockId });
  }
  const index = blocks.findIndex((block) => block.id === anchor);
  if (index < 0) {
    throw invalidDraft(`续写定位块 ${anchor} 不存在（以 prepare 返回的块 ID 为准）。`, { afterBlockId });
  }
  return index;
}

/** section 范围终止块：结构边界（标题回到同级/上级、或进入落款区）。 */
const SECTION_ENDERS: readonly NormBlockKind[] = ["title", "salutation", "signature", "date", "attachment"];

/**
 * 应用改写：sentence/paragraph → 恰好一块替换目标块且 kind 不变；section →
 * 「标题块 + 属块」整体替换，replacement 首块必须是同层级标题（防止误吞同级节）。
 * 目标之外的块保持原文不变。
 */
export function applyRewrite(
  blocks: readonly NormBlock[],
  input: { readonly scope: RewriteScope; readonly blockId?: string; readonly sectionTitle?: string },
  replacement: readonly BlockShape[],
): NormBlock[] {
  if (input.scope === "sentence" || input.scope === "paragraph") {
    const blockId = input.blockId?.trim();
    if (!blockId) {
      throw invalidDraft(`${input.scope} 改写需要 blockId 定位单个块。`, { scope: input.scope });
    }
    const index = blocks.findIndex((block) => block.id === blockId);
    if (index < 0) {
      throw invalidDraft(`改写定位块 ${blockId} 不存在（以 prepare 返回的块 ID 为准）。`, { blockId });
    }
    if (replacement.length !== 1) {
      throw invalidDraft(`${input.scope} 改写的替换内容必须恰好 1 块，收到 ${replacement.length} 块。`, { blockId });
    }
    if (replacement[0].kind !== blocks[index].kind) {
      throw invalidDraft(
        `改写不得改变块性质：目标 ${blocks[index].kind}，替换 ${replacement[0].kind}。`,
        { blockId },
      );
    }
    return assignBlockIds([...blocks.slice(0, index), replacement[0], ...blocks.slice(index + 1)]);
  }

  let index: number;
  const blockId = input.blockId?.trim();
  if (blockId) {
    index = blocks.findIndex((block) => block.id === blockId);
    if (index < 0) {
      throw invalidDraft(`改写定位块 ${blockId} 不存在（以 prepare 返回的块 ID 为准）。`, { blockId });
    }
    if (blocks[index].kind !== "heading") {
      throw invalidDraft(`section 改写的定位块必须是标题块：${blockId}（${blocks[index].kind}）。`, { blockId });
    }
  } else {
    const sectionTitle = input.sectionTitle?.trim() ?? "";
    if (sectionTitle === "") {
      throw invalidDraft("section 改写需要 blockId（标题块）或 sectionTitle 定位。", { scope: input.scope });
    }
    index = blocks.findIndex((block) => block.kind === "heading" && (block.text === sectionTitle || block.text.includes(sectionTitle)));
    if (index < 0) {
      throw invalidDraft(`未找到标题包含「${sectionTitle}」的标题块。`, { sectionTitle });
    }
  }
  const level = blocks[index].level ?? 1;
  let end = blocks.length;
  for (let cursor = index + 1; cursor < blocks.length; cursor += 1) {
    const block = blocks[cursor];
    if (block.kind === "heading" && (block.level ?? 1) <= level) {
      end = cursor;
      break;
    }
    if (SECTION_ENDERS.includes(block.kind)) {
      end = cursor;
      break;
    }
  }
  if (replacement.length < 1) {
    throw invalidDraft("section 改写的替换内容至少 1 块。");
  }
  if (replacement[0].kind !== "heading" || replacement[0].level !== level) {
    throw invalidDraft(
      `section 改写替换首块必须是 level=${level} 的标题块（保持结构），收到 ${replacement[0].kind}${replacement[0].level === undefined ? "" : `@${replacement[0].level}`}。`,
    );
  }
  return assignBlockIds([...blocks.slice(0, index), ...replacement, ...blocks.slice(end)]);
}

/**
 * 公文写作主链路服务。会话面（创建/读取/列表）与 OW-06 生成面共用同一存储域
 * 与同一 ActorContext 鉴权栈；`[Service.init]` 打开 `workdsh_official_writing`
 * 域（close 归 ctx.effect 所有）。
 */
export class OfficialWritingService extends Service {
  static inject = ["storageDomain"];

  private store?: WritingStore;

  /** 在跑任务的服务端取消句柄（2026-11-02 第十轮）：任务所有权在服务端，页面断开不 abort。 */
  private readonly taskRuns = new Map<string, AbortController>();
  /**
   * 流式进度正文（taskId → 最新部分文本，2026-11-03 流式显示）：仅运行中任务持有，
   * 终态即清除。不落任务表——进度只是预览，正式结果仍在成功后一次性落库。
   */
  private readonly taskProgress = new Map<string, string>();

  /** 已装配的可选协作插件引用（见 WritingCollaborators；attachCollaborators 注入）。 */
  private collaborators: WritingCollaborators = {};

  /**
   * 治理栈可选化（governance-optional-official-writing 方案 §3）：装配期一次性
   * 探测出的运行模式与 adapter。工具与页面桥的 actor 派生一律经 `this.governance`
   * 访问，不再读 `ctx.workdsh*`（cordis 规则：未声明 inject 的属性读取会抛错）。
   */
  private governanceAdapter?: OwGovernanceAdapter;

  /** 推理力度探测缓存（provider/model/开关 → 接受的等级；"" = 全被拒，退省略）。 */
  private readonly effortProbeCache = new Map<string, string>();

  /**
   * 单人版「关闭思考」自动登记（provider/model → 进行中的登记任务）：模型登记缺
   * reasoningEfforts 时向官方 settings 热写补齐并验证，每进程每模型只做一次。
   */
  private readonly offRegistration = new Map<string, Promise<boolean>>();

  /** 当前治理 adapter（[Service.init] 探测完成；scope 装配晚于 init，可用）。 */
  get governance(): OwGovernanceAdapter {
    if (this.governanceAdapter === undefined) {
      throw new Error("official-writing governance adapter is not initialized (OfficialWritingService not started).");
    }
    return this.governanceAdapter;
  }

  /** 运行模式（governed | single-user），供 UI 双模式徽标呈现。 */
  get mode(): "governed" | "single-user" {
    return this.governance.mode;
  }

  /** attach scope 注入入口：合并已解析引用；重复注入以最近一次为准（幂等）。 */
  attachCollaborators(parts: WritingCollaborators): void {
    Object.assign(this.collaborators, parts);
  }

  /**
   * 治理桥接（2026-11-23 竞态修正，OCR 治理桥同款双通道之二）：index.ts 的非阻塞
   * 子插件 `workdsh-official-writing-governance-bridge` 经官方 inject 解析
   * workdshIdentity（inject 能跨兄弟插件 scope 解析，而 ctx.reflect.get 不能——
   * 旧 reflect 宽限期轮询在团队部署下可能永远探不到 identity）。single-user 在场
   * 时原位升级 governed（只升不降，不打断已开始的运行）；已 governed 时幂等。
   */
  attachGovernance(identity: IdentityService): void {
    const current = this.governanceAdapter;
    if (current?.mode === "governed") return;
    if (current instanceof SingleUserOwAdapter) {
      current.upgradeTo(new GovernedOwAdapter(identity));
      console.log("[workdsh:official-writing] governed mode attached via inject bridge");
      return;
    }
    this.governanceAdapter = new GovernedOwAdapter(identity);
  }

  /**
   * 材料引用可选协作插件的在场状态（材料引用框按需显示，2026-11-11 需求）：
   * 知识库/资料库缺席时前端隐藏对应来源并在两者皆缺时提示安装——不抛
   * unavailable 错误让用户踩坑。
   */
  collaboratorAvailability(): { knowledge: boolean; library: boolean } {
    return {
      knowledge: this.collaborators.knowledge !== undefined,
      library: this.collaborators.library !== undefined,
    };
  }

  constructor(ctx: Context) {
    super(ctx, "workdshOfficialWriting");
  }

  async [Service.init](): Promise<void> {
    this.store = new WritingStore(await openOfficialWritingDomain(this.ctx));
    this.detectGovernanceMode();
  }

  /**
   * 治理栈可选化探测（母方案 §4 / 子方案 §3.2，双通道之一）：`ctx.reflect.get(name,
   * false)` 一次性快照，identity 在场判 governed，否则 single-user（锚点从存量会话
   * 记录推导，§3.5 存量 owner 兼容）并 warning 指明缺失项；启动日志声明模式。
   * 通道之二：index.ts 的非阻塞子插件 `workdsh-official-writing-governance-bridge`
   * 经官方 inject 跨 scope 解析 identity，到场即 `attachGovernance` 原位升级
   * governed（2026-11-23 替换旧 reflect 宽限期轮询——reflect 看不到兄弟 scope
   * 服务，团队部署下可能永远探不到）。
   */
  private detectGovernanceMode(): void {
    const { adapter, missing } = detectGovernance(this.ctx);
    if (adapter !== undefined) {
      this.governanceAdapter = adapter;
      this.ctx.logger.info("workdsh-official-writing: identity service present, running in governed mode.");
    } else {
      const singleUser = new SingleUserOwAdapter(this.requireStore().singleUserAnchor(), (message) =>
        this.ctx.logger("workdsh-official-writing").info(message),
      );
      singleUser.describeAnchor();
      this.governanceAdapter = singleUser;
      this.ctx.logger.warn(
        `workdsh-official-writing: identity service absent at init (missing: ${missing.join(", ") || "none"}), starting in single-user mode; governance bridge will switch to governed when identity arrives.`,
      );
    }
  }

  private requireStore(): WritingStore {
    if (this.store === undefined) {
      throw new Error("official-writing 服务尚未完成初始化（[Service.init] 未执行）。");
    }
    return this.store;
  }

  // ---- 会话面（页面与工具共用同一业务服务） --------------------------------

  createSession(actor: Parameters<WritingStore["createSession"]>[0], input: Parameters<WritingStore["createSession"]>[1]) {
    return this.requireStore().createSession(actor, input);
  }

  getSession(actor: Parameters<WritingStore["getSession"]>[0], sessionId: string) {
    return this.requireStore().getSession(actor, sessionId);
  }

  listSessions(actor: Parameters<WritingStore["listSessions"]>[0]) {
    return this.requireStore().listSessions(actor);
  }

  /**
   * 删除会话（2026-10-27）= 存储层归档（archivedAt 盖戳，不物理删）：会话从列表
   * 与读取面掩码消失（not-found），提纲/草稿/引用记录与历史修订全部保留在介质上
   * （历史引用不悬空、可审计）。缺失/已归档 → `ow/session-not-found`。
   */
  deleteSession(actor: Parameters<WritingStore["archiveSession"]>[0], sessionId: string): Promise<void> {
    return this.requireStore().archiveSession(actor, sessionId);
  }

  /** 草稿历史（只追加；页面历史视图与工具 prepare 共用）。 */
  listDraftRevisions(actor: Parameters<WritingStore["listDraftRevisions"]>[0], draftId: string) {
    return this.requireStore().listDraftRevisions(actor, draftId);
  }

  /** 按修订号读取历史草稿修订（只读；缺省 = 头修订）。 */
  getDraft(actor: Parameters<WritingStore["getDraft"]>[0], draftId: string, revision?: number) {
    return this.requireStore().getDraft(actor, draftId, revision);
  }

  /** 页面桥接读取（OW-10）：列出会话全部提纲（创建序）。与工具共用同一存储与服务，无第二套状态真源。 */
  listOutlines(actor: Parameters<WritingStore["listOutlines"]>[0], sessionId: string) {
    return this.requireStore().listOutlines(actor, sessionId);
  }

  /** 页面桥接读取（OW-10）：列出会话全部草稿头修订（稿号升序）。 */
  listDrafts(actor: Parameters<WritingStore["listDrafts"]>[0], sessionId: string) {
    return this.requireStore().listDrafts(actor, sessionId);
  }

  // ---- 页面输入快照（2026-11-02 第九轮：用户输入实时保存） ------------------

  /** 读页面输入快照；`sessionId` 缺省读空白页快照，未保存过返回 undefined。 */
  getInputs(actor: Parameters<WritingStore["getInputs"]>[0], sessionId?: string) {
    return this.requireStore().getInputs(actor, sessionId);
  }

  /** 覆盖式保存页面输入快照（同一会话/空白页只有一份最新编辑态）。 */
  saveInputs(
    actor: Parameters<WritingStore["saveInputs"]>[0],
    sessionId: string | undefined,
    snapshot: Parameters<WritingStore["saveInputs"]>[2],
  ) {
    return this.requireStore().saveInputs(actor, sessionId, snapshot);
  }

  // ---- 生成任务（2026-11-02 第十轮：切换/退出不丢结果） ---------------------

  /**
   * 启动一次后台生成任务并立即返回任务投影。生成的所有权在服务端：`AbortController`
   * 由本服务持有，浏览器关闭/刷新不会 abort 进行中的模型调用；页面只轮询
   * `tasks.list`/`tasks.get` 读状态，完成后按结果回执取既有对象（草稿修订 / 记录）。
   *
   * 模型调用仍是官方 `llm` 运行时（`prepareModel` + `streamCompletion`），本方法不新建
   * loop、不做模型路由。改写/检查的 docx 在上游解析为正文后入库，原始字节不落任务表。
   */
  async startGenerationTask(actor: Parameters<WritingStore["createTask"]>[0], input: GenerationTaskInput): Promise<WritingTaskView> {
    const store = this.requireStore();
    // 改写/检查先把输入解析成正文：解析失败是「输入错误」，直接回给调用方，
    // 不生成一条注定失败的任务（用户无需先看失败再重试）。
    let sourceText: string | undefined;
    let sourceWarnings: readonly string[] | undefined;
    if (input.kind === "rewrite" || input.kind === "check") {
      if (input.source === undefined) {
        throw new OfficialWritingError("ow/content-invalid", "缺少待处理正文：请粘贴公文正文或上传 docx 文档。");
      }
      const resolved = await this.resolveDocumentText(actor, input.source);
      sourceText = resolved.content;
      if (resolved.warnings.length > 0) sourceWarnings = resolved.warnings;
    }
    const task = await store.createTask(actor, {
      kind: input.kind,
      label: input.label,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      ...(input.outlineId === undefined ? {} : { outlineId: input.outlineId }),
      ...(input.citations === undefined ? {} : { citations: input.citations }),
      ...(input.materialInstruction === undefined ? {} : { materialInstruction: input.materialInstruction }),
      ...(input.subjectDetail === undefined ? {} : { subjectDetail: input.subjectDetail }),
      ...(input.imitateInstruction === undefined ? {} : { imitateInstruction: input.imitateInstruction }),
      ...(input.draftId === undefined ? {} : { draftId: input.draftId }),
      ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
      ...(input.direction === undefined ? {} : { direction: input.direction }),
      ...(sourceText === undefined ? {} : { sourceText }),
      ...(sourceWarnings === undefined ? {} : { sourceWarnings }),
      ...(input.docType === undefined ? {} : { docType: input.docType }),
      ...(input.recordId === undefined ? {} : { recordId: input.recordId }),
      ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
    });
    void this.runGenerationTask(actor, task);
    return task;
  }

  /** 读一条生成任务（越权 loud 拒绝；不存在 `ow/task-not-found`）。 */
  getGenerationTask(actor: Parameters<WritingStore["getTask"]>[0], taskId: string): Promise<WritingTaskView> {
    return this.requireStore().getTask(actor, taskId).then((task) => this.mergeTaskProgress(task));
  }

  /** 列出当前主体可见的生成任务（新→旧；页面据此恢复进行中/失败任务）。 */
  listGenerationTasks(actor: Parameters<WritingStore["listTasks"]>[0]): Promise<readonly WritingTaskView[]> {
    return this.requireStore().listTasks(actor).then((tasks) => tasks.map((task) => this.mergeTaskProgress(task)));
  }

  /**
   * 合并流式进度（2026-11-03 流式显示）：仅运行中任务附 `progressText`（尾部截断
   * 控制轮询载荷）；进度在内存表，不落库，任务终态后读取即为无进度。
   */
  private mergeTaskProgress(task: WritingTaskView): WritingTaskView {
    if (task.status !== "running") return task;
    const partial = this.taskProgress.get(task.id);
    if (partial === undefined || partial === "") return task;
    const progressText = partial.length > PROGRESS_TEXT_CAP ? partial.slice(-PROGRESS_TEXT_CAP) : partial;
    return { ...task, progressText };
  }

  /**
   * 取消生成任务（用户点「停止」）：abort 服务端模型流并把任务置 cancelled。
   * 输入保留在任务记录上，用户可重新发起；已结束的任务原样返回（幂等）。
   */
  async cancelGenerationTask(actor: Parameters<WritingStore["getTask"]>[0], taskId: string): Promise<WritingTaskView> {
    const store = this.requireStore();
    const task = await store.getTask(actor, taskId);
    if (task.status !== "running") return task;
    this.taskRuns.get(taskId)?.abort();
    return store.markTaskCancelled(actor, taskId);
  }

  /** 任务跑完/失败后的收尾：状态与结果回执落任务表，控制器从在跑表移除。 */
  private async runGenerationTask(actor: Parameters<WritingStore["createTask"]>[0], task: WritingTaskView): Promise<void> {
    const store = this.requireStore();
    const controller = new AbortController();
    this.taskRuns.set(task.id, controller);
    // 单次生成的服务端上限：浏览器断开不再结束任务，但没有上限的挂起流会永远占
    // 「进行中」；超时按失败收尾（保留输入，可重试）。
    const timeout = AbortSignal.timeout(GENERATION_TASK_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, timeout]);
    // 流式进度（2026-11-03）：部分文本只进内存进度表，终态在 finally 清除。
    const onProgress = (partial: string): void => {
      this.taskProgress.set(task.id, partial);
    };
    try {
      const result = await this.executeGenerationTask(actor, task, signal, onProgress);
      await store.markTaskSucceeded(actor, task.id, result);
    } catch (cause) {
      if (controller.signal.aborted) {
        await store.markTaskCancelled(actor, task.id);
      } else if (timeout.aborted) {
        await store.markTaskFailed(
          actor,
          task.id,
          "ow/model-failed",
          `生成超时（超过 ${Math.floor(GENERATION_TASK_TIMEOUT_MS / 60_000)} 分钟）：已保留输入，可重试。`,
        );
      } else if (cause instanceof OfficialWritingError) {
        await store.markTaskFailed(actor, task.id, cause.code, cause.message);
      } else {
        await store.markTaskFailed(
          actor,
          task.id,
          "ow/internal",
          cause instanceof Error ? cause.message : String(cause),
        );
      }
    } finally {
      this.taskRuns.delete(task.id);
      this.taskProgress.delete(task.id);
    }
  }

  /** 按任务类型执行生成：compose/optimize 产草稿修订，rewrite/check 产公文记录。 */
  private async executeGenerationTask(
    actor: Parameters<WritingStore["createTask"]>[0],
    task: WritingTaskView,
    signal: AbortSignal,
    onProgress?: (partial: string) => void,
  ): Promise<{ recordId?: string; draftId?: string; revision?: number }> {
    if (task.kind === "compose") {
      const draft = await this.composeDraft(
        actor,
        task.sessionId as string,
        task.outlineId as string,
        task.citations,
        task.materialInstruction,
        signal,
        task.thinking === true,
        onProgress,
        task.imitateInstruction,
        task.subjectDetail,
      );
      return { draftId: draft.id, revision: draft.revision };
    }
    if (task.kind === "optimize") {
      const draft = await this.optimizeDraft(
        actor,
        task.draftId as string,
        task.expectedRevision as number,
        task.direction as string,
        signal,
        task.thinking === true,
        onProgress,
      );
      return { draftId: draft.id, revision: draft.revision };
    }
    if (task.kind === "rewrite") {
      const result = await this.rewriteFromText(
        actor,
        task.sourceText as string,
        task.sourceWarnings ?? [],
        task.direction as string,
        signal,
        task.recordId,
        task.thinking === true,
        onProgress,
      );
      return result.recordId === undefined ? {} : { recordId: result.recordId };
    }
    const result = await this.checkDocumentText(
      actor,
      task.sourceText as string,
      task.sourceWarnings ?? [],
      task.docType,
      signal,
      task.recordId,
      task.thinking === true,
      onProgress,
    );
    return result.recordId === undefined ? {} : { recordId: result.recordId };
  }

  // ---- 提纲 ----------------------------------------------------------------

  /** 提纲生成指引：docType 决定骨架默认值（文种登记表），hints 原样参与生成。 */
  async outlineGuide(actor: Parameters<WritingStore["getSession"]>[0], sessionId: string, hints?: string): Promise<OutlineGuide> {
    const session = await this.requireStore().getSession(actor, sessionId);
    const spec = getDocTypeSpec(session.docType);
    if (spec === undefined) {
      // 会话 docType 由 createWritingSession 解析登记键产生，此处不可达（防御路径）。
      throw new OfficialWritingError("ow/session-not-found", `会话文种未登记：${session.docType}。`);
    }
    return {
      session,
      docType: { key: spec.key, name: spec.name, scenario: spec.scenario },
      skeleton: spec.skeleton,
      ...(hints === undefined ? {} : { hints }),
    };
  }

  /** 保存提纲修订：OW-05 存储面每次 propose 为新提纲对象（见模块注释的边界说明）。 */
  async proposeOutline(
    actor: Parameters<WritingStore["createOutline"]>[0],
    sessionId: string,
    sections: readonly OutlineSectionInput[],
  ): Promise<Outline> {
    return this.requireStore().createOutline(actor, sessionId, sections);
  }

  // ---- 初稿 ----------------------------------------------------------------

  /** 初稿生成指引：提纲（归属校验）+ 块规范 + 引用占位约定。 */
  async draftGuide(
    actor: Parameters<WritingStore["getSession"]>[0],
    sessionId: string,
    outlineId: string,
  ): Promise<DraftGuide> {
    const store = this.requireStore();
    const session = await store.getSession(actor, sessionId);
    const outline = await store.getOutline(actor, outlineId);
    if (outline.sessionId !== session.id) {
      throw new OfficialWritingError("ow/binding-invalid", `提纲 ${outline.id} 不属于会话 ${session.id}。`, {
        outlineId: outline.id,
        sessionId: session.id,
      });
    }
    return { session, outline, blockKinds: BLOCK_KIND_GUIDANCE, citationPlaceholder: CITATION_PLACEHOLDER };
  }

  /**
   * 生成初稿：模型产出的结构化块 → 规范化为正文 → 规则引擎复检 → 落修订 1
   * （稿号服务端分配）并绑定为会话当前草稿。报告与本草稿修订强绑定。
   */
  async generateDraft(
    actor: Parameters<WritingStore["createDraft"]>[0],
    sessionId: string,
    outlineId: string,
    blocks: readonly GeneratedBlockInput[],
    citations?: readonly KbCitationInput[],
  ): Promise<Draft> {
    const store = this.requireStore();
    const session = await store.getSession(actor, sessionId);
    const outline = await store.getOutline(actor, outlineId);
    if (outline.sessionId !== session.id) {
      throw new OfficialWritingError("ow/binding-invalid", `提纲 ${outline.id} 不属于会话 ${session.id}。`, {
        outlineId: outline.id,
        sessionId: session.id,
      });
    }
    const normalized = assignBlockIds(normalizeGeneratedBlocks(blocks));
    const issues = this.recheck(session.docType, normalized);
    return store.createDraft(actor, sessionId, {
      content: serializeBlocks(normalized),
      ...(citations === undefined ? {} : { citations }),
      normReport: { issues },
    });
  }

  /**
   * 页面按钮生成初稿（compose）：按会话（文种 + 主题）与提纲组装一次性提示词，
   * 经官方 `llm` 运行时调用组织管理-模型配置的默认模型（agentDefaultModel），
   * 产出经同一结构化块规范解析后走 `generateDraft` 落稿（复检 + 引用绑定同链路）。
   * 模型未配置 / 提供方未注册 / 生成失败 / 产出不合规分别以
   * `ow/model-unavailable` / `ow/model-failed` / `ow/generation-empty` /
   * `ow/generation-invalid` 明确失败，不落半成品、不静默重试。
   * 选定材料按同序绑定为草稿引用，正文中的【引用N】占位与之对应。
   * 材料引用说明（materialInstruction，2026-10-27 需求③）随材料注入提示词，
   * 告知模型如何使用知识库材料（引用原文 or 风格仿写）；未选材料时同样透传。
   */
  async composeDraft(
    actor: Parameters<WritingStore["createDraft"]>[0],
    sessionId: string,
    outlineId: string,
    citations?: readonly KbCitationInput[],
    materialInstruction?: string,
    signal?: AbortSignal,
    thinking?: boolean,
    onProgress?: (partial: string) => void,
    imitateInstruction?: string,
    subjectDetail?: string,
  ): Promise<Draft> {
    const store = this.requireStore();
    const session = await store.getSession(actor, sessionId);
    const outline = await store.getOutline(actor, outlineId);
    if (outline.sessionId !== session.id) {
      throw new OfficialWritingError("ow/binding-invalid", `提纲 ${outline.id} 不属于会话 ${session.id}。`, {
        outlineId: outline.id,
        sessionId: session.id,
      });
    }
    const materials = (citations ?? []).map((citation) => validateCitation(citation) as KbCitationInput);
    // 模板指引（2026-10-27 第七轮需求⑤）：客户范文提炼的文种模板要求；未覆盖文种无该字段。
    const spec = getDocTypeSpec(session.docType);
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    // 整篇直引 + 预算拼装（2026-11-04 方案 B）：按 assetId/revisionId 解析整篇全文
    // （KB/资料库同源，正文真源都在 library），超总预算先减篇数不减内容，单篇超预算
    // 关思考结构化压缩（引用→四类要点；仿写→风格总结），压缩失败回落摘录。
    const prompt = buildComposePrompt({
      session,
      outline,
      ...(await this.resolveComposeMaterials(actor, materials, llm, model, signal)),
      ...(materialInstruction === undefined ? {} : { materialInstruction }),
      ...(imitateInstruction === undefined ? {} : { imitateInstruction }),
      ...(subjectDetail === undefined ? {} : { subjectDetail }),
      ...(spec?.templateGuide === undefined ? {} : { templateGuide: spec.templateGuide }),
    });
    const text = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress).then((result) => result.text);
    const blocks = modelTextToBlocks(text);
    return this.generateDraft(actor, sessionId, outlineId, blocks, materials.length > 0 ? materials : undefined);
  }

  /**
   * 材料区总预算（2026-11-04 方案 B）：跟随组织管理-模型配置登记的上下文窗口
   * （公开面 llm.resolveModelInfo → context.contextWindow），公式 materialBudgetChars；
   * 窗口不可读 / 运行时缺席时回落 DEFAULT_MATERIAL_BUDGET_CHARS，不阻塞生成。
   */
  private async materialBudgetChars(): Promise<number> {
    try {
      const { llm, model } = this.prepareModel();
      const info = await (llm as WritingLlmRuntime & {
        resolveModelInfo?: (provider: string, model: string) => Promise<{ context?: { contextWindow: number } }>;
      }).resolveModelInfo?.(model.provider, model.model);
      return materialBudgetChars(info?.context?.contextWindow ?? 0);
    } catch {
      return DEFAULT_MATERIAL_BUDGET_CHARS;
    }
  }

  /**
   * 选定引用 → 注入材料列表（2026-11-04 方案 B）：
   * ① 按 assetId|revisionId 分组（同文档多条 chunk 命中合并为一篇，编号唯一）；
   * ② 每组经公开契约 `library.readText` 取整篇固定修订文本（KB/资料库同源），
   *    读取失败回落该组摘录拼接（≤EXCERPT_MAX_CODE_POINTS），生成不因单篇读取失败中断；
   * ③ 超材料区总预算：单篇自身超预算 → 压缩（role=imitate 风格总结 / 其余四类要点，
   *    关思考；失败回落摘录）；其余按用户顺序贪心装填，装不下的篇目进 omittedMaterials
   *    并在提示词尾部明确告知模型（先减篇数、不减内容，不静默截断）。
   */
  private async resolveComposeMaterials(
    actor: Parameters<WritingStore["createDraft"]>[0],
    materials: readonly KbCitationInput[],
    llm: WritingLlmRuntime,
    model: { provider: string; model: string },
    signal?: AbortSignal,
  ): Promise<{ materials: ComposeMaterial[]; omittedMaterials: string[] }> {
    if (materials.length === 0) return { materials: [], omittedMaterials: [] };
    // ① 分组（保持用户给定顺序；role=imitate 组优先级随组内首条）。
    const groups = new Map<string, { citation: KbCitationInput; excerpts: string[]; role?: "cite" | "imitate" }>();
    for (const citation of materials) {
      const key = `${citation.assetId}|${citation.revisionId}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, {
          citation,
          excerpts: [citation.excerpt],
          ...(citation.role === "imitate" ? { role: "imitate" as const } : {}),
        });
      } else {
        group.excerpts.push(citation.excerpt);
        if (citation.role === "imitate") group.role = "imitate";
      }
    }
    // ② 整篇全文（readText 失败回落摘录）。
    const library = this.library();
    const resolved: ComposeMaterial[] = [];
    for (const group of groups.values()) {
      let content: string;
      try {
        content = await library.readText(actor, group.citation.assetId, group.citation.revisionId, signal);
        if (typeof content !== "string" || content.trim() === "") throw new Error("readText 返回空文本");
      } catch {
        content = group.excerpts.join("\n").slice(0, EXCERPT_MAX_CODE_POINTS);
      }
      resolved.push({ citation: group.citation as KbCitation, content, ...(group.role === undefined ? {} : { compressed: false }) });
    }
    // ③ 预算选择 + 超预算压缩。
    const budget = await this.materialBudgetChars();
    const oversized = resolved.filter((material) => material.content.length > budget);
    if (oversized.length > 0) {
      for (const material of oversized) {
        try {
          const compressPrompt = buildMaterialCompressPrompt({
            name: material.citation.name,
            content: material.content,
            ...(material.citation.role === "imitate" ? { role: "imitate" as const } : {}),
          });
          const compressed = await this.streamCompletion(llm, model, compressPrompt, signal, false).then((r) => r.text);
          if (compressed.trim() === "") throw new Error("压缩产出为空");
          (material as { content: string; compressed: boolean }).content = compressed;
          (material as { content: string; compressed: boolean }).compressed = true;
        } catch {
          (material as { content: string }).content = material.citation.excerpt.slice(0, EXCERPT_MAX_CODE_POINTS);
        }
      }
    }
    const { selected, omitted } = selectMaterialsByBudget(resolved, budget);
    if (omitted.length > 0 && selected.length === 0) {
      // 极端兜底：全部装不下时至少注入一篇摘录，保证生成可进行（信息以摘录为限）。
      const fallback = resolved[0]!;
      selected.push({
        citation: { ...fallback.citation, name: `${fallback.citation.name}（超预算已改用摘录）` },
        content: fallback.citation.excerpt.slice(0, EXCERPT_MAX_CODE_POINTS),
      });
      omitted.length = 0;
    }
    return { materials: selected, omittedMaterials: omitted };
  }

  /**
   * 按优化方向重新优化草稿（2026-10-27 需求④「优化内容」；2026-11-16 需求变更：
   * 优化结果落**新的草稿版本**——新稿号、修订 1，并绑为会话当前草稿——而非当前
   * 版本的新修订，便于版面对比与「由第X版优化而来」来源提示）：以头修订正文 +
   * 用户优化方向组装提示词，经同一官方模型通道产出改写全文；复检与引用沿用，
   * 乐观并发校验来源修订（并发前进时明确失败，不落半成品）。模型不可用/失败/
   * 产出不合规分别以 `ow/model-unavailable` / `ow/model-failed` /
   * `ow/generation-empty` / `ow/generation-invalid` 明确失败。
   */
  async optimizeDraft(
    actor: Parameters<WritingStore["appendDraftRevision"]>[0],
    draftId: string,
    expectedRevision: number,
    direction: string,
    signal?: AbortSignal,
    thinking?: boolean,
    onProgress?: (partial: string) => void,
  ): Promise<Draft> {
    const directionText = direction.trim();
    if (directionText === "") {
      throw new OfficialWritingError("ow/rewrite-invalid", "优化方向不能为空：请填写本次优化的要求。");
    }
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `草稿修订已前进：当前 ${head.revision}，调用方基线 ${String(expectedRevision)}。`,
        { currentRevision: head.revision, expectedRevision },
      );
    }
    const session = await store.getSession(actor, head.sessionId);
    // 第五轮需求①：优化结合最新提纲（无提纲草稿仍可优化，提示词中省略提纲块）。
    const outlines = await store.listOutlines(actor, head.sessionId);
    const latestOutline = outlines.at(-1);
    const prompt = buildOptimizePrompt({
      docType: session.docType,
      subject: session.subject,
      content: head.content,
      direction: directionText,
      ...(latestOutline === undefined ? {} : { outline: latestOutline }),
    });
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    const text = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress).then((result) => result.text);
    const blocks = assignBlockIds(normalizeGeneratedBlocks(modelTextToBlocks(text)));
    const issues = this.recheck(session.docType, blocks);
    return store.createDraft(actor, head.sessionId, {
      content: serializeBlocks(blocks),
      citations: mergeCitations(head.citations),
      normReport: { issues },
      optimizedFrom: head.number,
    });
  }

  // ---- 续写 / 改写 -----------------------------------------------------------

  /** 续写/改写指引：草稿头修订 + 带 ID 块投影（锚点与改写定位以此为准）。 */
  async revisionGuide(actor: Parameters<WritingStore["getDraft"]>[0], draftId: string): Promise<RevisionGuide> {
    const draft = await this.requireStore().getDraft(actor, draftId);
    return { draft, blocks: parseBlocks(draft.content), citationPlaceholder: CITATION_PLACEHOLDER };
  }

  /**
   * 续写：在锚点块之后插入新块（缺省文末），只插入不覆盖；落新修订并复检。
   * 既有引用沿用，新增引用合并去重。
   */
  async continueDraft(
    actor: Parameters<WritingStore["appendDraftRevision"]>[0],
    draftId: string,
    input: ContinueDraftInput,
  ): Promise<Draft> {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const blocks = parseBlocks(head.content);
    const insertion = normalizeGeneratedBlocks(input.blocks);
    const anchor = resolveInsertIndex(blocks, input.afterBlockId);
    const merged = assignBlockIds([...blocks.slice(0, anchor + 1), ...insertion, ...blocks.slice(anchor + 1)]);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, merged);
    return store.appendDraftRevision(actor, draftId, input.expectedRevision, {
      content: serializeBlocks(merged),
      citations: mergeCitations(head.citations, input.citations),
      normReport: { issues },
    });
  }

  /**
   * 改写：scope 定位（sentence/paragraph 单块；section 标题范围），结果落新修订；
   * 历史修订只追加不改写（存储层保证）。目标之外的块逐字节保持不变。
   */
  async rewriteDraft(
    actor: Parameters<WritingStore["appendDraftRevision"]>[0],
    draftId: string,
    input: RewriteDraftInput,
  ): Promise<Draft> {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const blocks = parseBlocks(head.content);
    const replacement = normalizeGeneratedBlocks(input.blocks);
    const merged = applyRewrite(blocks, input, replacement);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, merged);
    return store.appendDraftRevision(actor, draftId, input.expectedRevision, {
      content: serializeBlocks(merged),
      citations: mergeCitations(head.citations),
      normReport: { issues },
    });
  }

  // ---- 规范化与修复（OW-07） -------------------------------------------------

  /**
   * 规范化检查（issue-007 `normalize`）：以**当前规则集**对头修订正文重新执行一次
   * 检查，报告落新修订（内容逐字节不变）。修订记录不可变（只追加），报告要随规则
   * 演进刷新就必须绑定新修订——输入修订与其历史报告保持原样（不改写）。
   * 返回 `{ draft, report }`：`report.draftId/draftRevision` 指向该新修订；
   * 未覆盖文种附 `docTypeNotice`（不以空报告冒充通过）。
   */
  async normalize(actor: Parameters<WritingStore["appendDraftRevision"]>[0], draftId: string): Promise<NormalizeResult> {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, parseBlocks(head.content));
    const draft = await store.appendDraftRevision(actor, draftId, head.revision, {
      content: head.content,
      citations: mergeCitations(head.citations),
      normReport: { issues },
    });
    return {
      draft,
      report: requireReport(draft),
      ...wrapNotice(docTypeNoticeOf(session.docType)),
    };
  }

  /**
   * 选择性修复（issue-007 `applyFixes`）：只应用 `ruleIds` 中 **fixable: true** 且
   * 当前确有违规的规则（引擎类型化修复，幂等、不改写语义），落新修订并对修复后
   * 正文重新执行一次规范化检查（报告绑定新修订）。`expectedRevision` 不匹配
   * （fail-fast，写入时存储层仍会复核）返回 `ow/revision-conflict`。
   * 不可自动修复的规则不会谎报应用，列入 `notApplied` 如实返回。
   */
  async applyFixes(
    actor: Parameters<WritingStore["appendDraftRevision"]>[0],
    draftId: string,
    expectedRevision: number,
    ruleIds: readonly string[],
  ): Promise<ApplyFixesResult> {
    const store = this.requireStore();
    if (!Array.isArray(ruleIds)) {
      throw invalidDraft("applyFixes 的 ruleIds 必须是规则 ID 数组。");
    }
    const ids = [...new Set(ruleIds.map((id) => (typeof id === "string" ? id.trim() : "")))];
    if (ids.length === 0 || ids.some((id) => id === "")) {
      throw invalidDraft("applyFixes 需要至少一个非空规则 ID（来自报告 issues[].rule）。", { ruleIds });
    }
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `草稿修订已前进：当前 ${head.revision}，调用方基线 ${String(expectedRevision)}。`,
        { currentRevision: head.revision, expectedRevision },
      );
    }
    const session = await store.getSession(actor, head.sessionId);
    const blocks = parseBlocks(head.content);
    const current = runNormalization(blocks, { docType: session.docType });
    const fixed = applyEngineFixes(blocks, current, ids);
    const issues = this.recheck(session.docType, fixed.blocks);
    const draft = await store.appendDraftRevision(actor, draftId, expectedRevision, {
      content: serializeBlocks(fixed.blocks),
      citations: mergeCitations(head.citations),
      normReport: { issues },
    });
    const applied = fixed.applied;
    return {
      draft,
      report: requireReport(draft),
      applied,
      notApplied: ids.filter((id) => !applied.includes(id)),
      ...wrapNotice(docTypeNoticeOf(session.docType)),
    };
  }

  /**
   * 导出闸门（issue-007 AC「P0 违规阻断导出」+ issue-009 版式闸门）：OW-09 导出
   * 链路在导出前调用。以头修订绑定的报告 + 版式校验判定：报告缺失 / 报告过期
   * （旧修订报告不作为现状）/ error（P0）未清零 / 版式违规，均以
   * `ow/export-blocked` 结构化拒绝（携带原因码、issues 与 violations），不静默
   * 放过；warn/info 不阻断。
   */
  async assertExportable(
    actor: Parameters<WritingStore["getDraft"]>[0],
    draftId: string,
    overrides?: Gb9704Overrides,
  ): Promise<void> {
    const head = await this.requireStore().getDraft(actor, draftId);
    assertExportReady(head, checkLayoutOf(overrides));
  }

  /**
   * 人工编辑（issue-009 AC1）：与 office `baseRevision` 同口径的乐观并发——
   * `expectedRevision` 不匹配时 fail-fast `ow/revision-conflict`，**永不覆盖他人
   * 编辑**（写入时存储层仍会复核；只追加，修订号服务端计算）。正文经
   * parseBlocks 复检并重新序列化（规范化报告绑定新修订）；既有引用自动沿用。
   */
  async updateDraft(
    actor: Parameters<WritingStore["appendDraftRevision"]>[0],
    draftId: string,
    expectedRevision: number,
    content: string,
  ): Promise<Draft> {
    if (typeof content !== "string" || content.trim() === "") {
      throw invalidDraft("草稿正文不能为空。");
    }
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `草稿修订已前进：当前 ${head.revision}，调用方基线 ${String(expectedRevision)}。`,
        { currentRevision: head.revision, expectedRevision },
      );
    }
    const blocks = parseBlocks(content);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, blocks);
    return store.appendDraftRevision(actor, draftId, expectedRevision, {
      content: serializeBlocks(blocks),
      citations: mergeCitations(head.citations),
      normReport: { issues },
    });
  }

  /**
   * 导出（issue-009 AC3-AC7，方案 §7 `export`）：双闸门（规范化报告 + GB/T 9704
   * 版式）→ 本插件自己的 OOXML 生成器（`renderOfficialDocx`，版式来自
   * `toOfficeLayout`）→ docx 字节 → library 归档（在装时）。
   *
   * 2026-12 改造：不再经 office 工作副本 + 官方 `content_export` 工具往返。理由是
   * 「块 → docx」本就是纯函数，走工具链要多三跳（open 工作副本 / 工具嵌套执行 /
   * 经 fs 读回交付字节），而且把公文导出绑在了一个不在组合里的插件上。
   * 失败路径仍然全部 loud：格式不支持 `ow/export-format-unsupported`，闸门拒绝
   * `ow/export-blocked`（含 issues 与 violations），块数超限 `ow/export-failed`。
   */
  async export(
    actor: Parameters<WritingStore["getDraft"]>[0],
    draftId: string,
    format: WritingExportFormat,
    exec: ToolRunContext,
    options?: ExportOptions,
  ): Promise<WritingExportResult> {
    exec.signal.throwIfAborted();
    if (format !== "docx") {
      throw new OfficialWritingError(
        "ow/export-format-unsupported",
        `导出格式 ${String(format)} 不受支持：首期仅 docx，不降级、不模拟。`,
        { format },
      );
    }
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    // 2026-11-16 公文版式：导出默认走机关模板（上3/下2.5/左2.9/右2.7cm、行距固定
    // 30 磅）；显式 overrides 仍可覆盖。
    const layout = checkLayoutOf(options?.overrides ?? ORG_GB9704_OVERRIDES);
    assertExportReady(head, layout);
    const blocks = parseBlocks(head.content);
    if (blocks.length === 0) {
      throw new OfficialWritingError("ow/export-failed", "草稿正文为空，没有可导出的内容。", { draftId });
    }
    const officeBlocks = toOfficeBlocks(blocks, resolveGb9704Params(options?.overrides ?? ORG_GB9704_OVERRIDES));
    if (officeBlocks.length > OFFICE_IMPORT_BLOCK_LIMIT) {
      throw new OfficialWritingError(
        "ow/export-failed",
        `草稿块数 ${officeBlocks.length} 超过导出上限 ${OFFICE_IMPORT_BLOCK_LIMIT}，无法导出。`,
        { draftId, blocks: officeBlocks.length },
      );
    }
    const session = await store.getSession(actor, head.sessionId);
    const title = (session.subject.trim() || "公文").slice(0, OFFICE_TITLE_MAX_CHARS);
    const rendered = await renderOfficialDocx({ title, blocks: officeBlocks, layout: layout.params });
    exec.signal.throwIfAborted();
    // 归档是加分项而不是交付前提：library 缺席时字节照样回给调用方。
    const archived = this.collaborators.library === undefined
      ? undefined
      : await this.archiveToLibrary(actor, draftId, head.revision, rendered.fileName, rendered.bytes, exec);
    return {
      draftId: head.id,
      draftRevision: head.revision,
      fileName: rendered.fileName,
      mimeType: rendered.mimeType,
      bytes: Buffer.from(rendered.bytes).toString("base64"),
      blocks: officeBlocks.length,
      ...(archived === undefined ? {} : { assetId: archived.assetId, assetName: archived.assetName }),
    };
  }

  /**
   * 页面导出 · 写作页（OW-11）：草稿正文 → docx 字节（base64 直下）。
   *
   * **不做规范闸门**（用户 2026-11-02 明确纠正：「写作页的草稿不是没有进行规范
   * 检查吗？直接导出就可以了」）：不调 `assertExportReady`，只要草稿有正文即
   * 导出；`checkLayout()` 仅取其 `params` 作为公文版式，`ok:false` 的版式违规
   * 不阻断（纯函数，始终返回可用参数）。Agent 工具 `ow_export` 的双闸门语义
   * 保持不变——那是另一条入口（交付到会话 + library 归档）。
   */
  async exportDraftDocument(
    actor: Parameters<WritingStore["getDraft"]>[0],
    draftId: string,
    options?: ExportOptions,
  ): Promise<WritingDocumentExport> {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const blocks = parseBlocks(head.content);
    if (blocks.length === 0) {
      throw new OfficialWritingError("ow/export-failed", "草稿正文为空，没有可导出的内容。", { draftId });
    }
    const session = await store.getSession(actor, head.sessionId);
    const title = (session.subject.trim() || "公文").slice(0, OFFICE_TITLE_MAX_CHARS);
    const officeBlocks = toOfficeBlocks(blocks, resolveGb9704Params(options?.overrides ?? ORG_GB9704_OVERRIDES));
    return this.renderDocument(
      title,
      officeBlocks,
      officeBlocks.length,
      checkLayoutOf(options?.overrides ?? ORG_GB9704_OVERRIDES).params,
    );
  }

  /**
   * 页面导出 · 改写页 / 检查页（OW-11）：按记录类型导出改写结果或检查报告。
   *
   * 改写导出 `rewriteResult.content`（与结果卡正文一致）；检查导出报告——计数
   * 摘要 + 文种覆盖提示（有则含）+ 问题清单 + 模型审读意见，不导出被检查原文。
   * 报告只从既有 `checkResult` 派生，不反向写库、不改修订。报告用国标默认版式
   * （非机关模板）。
   */
  async exportRecordDocument(
    actor: Parameters<WritingStore["getRecord"]>[0],
    recordId: string,
  ): Promise<WritingDocumentExport> {
    const record = stripRecordCitationMarks(await this.requireStore().getRecord(actor, recordId));
    if (record.kind === "rewrite") {
      const content = record.rewriteResult?.content ?? "";
      const blocks = parseBlocks(content);
      if (blocks.length === 0) {
        throw new OfficialWritingError("ow/export-failed", "改写结果为空，没有可导出的内容。", { recordId });
      }
      const officeBlocks = toOfficeBlocks(blocks, resolveGb9704Params());
      return this.renderDocument(
        (record.subject.trim() || "公文改写").slice(0, OFFICE_TITLE_MAX_CHARS),
        officeBlocks,
        officeBlocks.length,
        checkLayoutOf().params,
      );
    }
    const blocks = checkReportShapes(record);
    const officeBlocks = toOfficeBlocks(blocks, resolveGb9704Params());
    return this.renderDocument(
      checkReportTitle(record.subject),
      officeBlocks,
      officeBlocks.length,
      checkLayoutOf().params,
    );
  }

  /**
   * 统一渲染口：唯一生成链是本插件自己的 `renderOfficialDocx`（OOXML 纯函数，
   * 与 office 的 `documentDocx` 同源同版式）。块数上限与 `ow_export` 同一约束，
   * 超限明确报错而非静默截断。
   */
  private async renderDocument(
    title: string,
    blocks: OfficeBlockInput[],
    blockCount: number,
    layout: OfficeDocumentLayout | undefined,
  ): Promise<WritingDocumentExport> {
    if (blockCount > OFFICE_IMPORT_BLOCK_LIMIT) {
      throw new OfficialWritingError(
        "ow/export-failed",
        `文档块数 ${blockCount} 超过上限 ${OFFICE_IMPORT_BLOCK_LIMIT}，无法导出。`,
        { blocks: blockCount },
      );
    }
    const rendered = await renderOfficialDocx({
      title,
      blocks,
      ...(layout === undefined ? {} : { layout }),
    });
    return {
      fileName: rendered.fileName,
      mimeType: rendered.mimeType,
      bytes: Buffer.from(rendered.bytes).toString("base64"),
      blocks: blockCount,
    };
  }

  /** library 公开契约懒解析：缺席 → `ow/library-unavailable`（归档与材料检索无第二归属）。 */
  private library(): LibraryService {
    const library = this.collaborators.library;
    if (library === undefined) {
      throw new OfficialWritingError(
        "ow/library-unavailable",
        "资料库服务不可用：workdshLibrary 未装配（P1-06 library 插件未启用），物料引用与导出归档均不可用。",
      );
    }
    return library;
  }

  /**
   * library 归档（issue-009 AC7）：owner 与组织归属由 library 按 actor 记录。
   * `library/name-conflict` 以 ` (n)` 后缀（扩展名前插入）重试，每次重试同时换
   * operationId（幂等键含 name，沿用会撞 `library/operation-conflict`）；其余
   * 错误原样抛出（不掩码、不降级）。
   */
  private async archiveToLibrary(
    actor: Parameters<WritingStore["getDraft"]>[0],
    draftId: string,
    revision: number,
    path: string,
    bytes: Uint8Array,
    exec: ToolRunContext,
  ): Promise<{ assetId: string; assetName: string }> {
    const library = this.library();
    const baseName = path.split(/[\\/]/).pop() ?? `公文导出-r${revision}.docx`;
    for (let attempt = 1; ; attempt += 1) {
      const name = attempt === 1 ? baseName : suffixedArchiveName(baseName, attempt);
      try {
        const entry = await library.importAsset(
          actor,
          {
            name,
            bytes,
            mediaType: DOCX_MEDIA_TYPE,
            source: "created",
            operationId: `ow-archive-${draftId}-r${revision}-${attempt}`,
          },
          exec.signal,
        );
        return { assetId: entry.asset?.id ?? entry.id, assetName: name };
      } catch (cause) {
        if (attempt >= ARCHIVE_NAME_ATTEMPTS || (cause as Error | undefined)?.message !== "library/name-conflict") {
          throw cause;
        }
      }
    }
  }

  // ---- 知识库材料辅助引用（OW-08） -------------------------------------------

  /**
   * 引用检索候选（只读）：经 D17 公开契约 `KnowledgeService.search` 取材料，
   * 不写库、不落修订。引用面板「候选材料」与 ow_cite prepare 共用本方法。
   * 检索词为空以 `ow/citation-invalid` 明确拒绝；知识库错误按
   * `mapKnowledgeError` 映射为可区分的领域码（不存在 / 无权限 / 检索失败）。
   * `signal` 透传契约第三参，检索中途取消可中断。
   *
   * 单库调用保留原语义：失败即抛出（老调用方与老测试不受影响）。跨库入口见
   * {@link searchMaterialsAcross}。
   */
  async searchMaterials(
    actor: Parameters<WritingStore["getSession"]>[0],
    kbId: string,
    query: string,
    topK?: number,
    signal?: AbortSignal,
  ): Promise<readonly KbCitation[]> {
    const result = await this.searchMaterialsAcross(actor, [kbId], query, { topK, signal });
    // 单库调用：失败不降级——把第一个失败原样抛出（保留 mapKnowledgeError 给的
    // 原始码与 details，调用方的既有断言与文案不变）。
    const failure = result.failures[0];
    if (failure !== undefined) {
      throw new OfficialWritingError(failure.code, failure.message, {
        kbId: failure.kbId,
        ...(failure.knowledgeCode === undefined ? {} : { knowledgeCode: failure.knowledgeCode }),
      });
    }
    // 单库调用者看到的是原样的 `KbCitation`：来源标注（kbId/kbTitle）是跨库合并
    // 才需要的装饰，不在单库契约里出现。
    return result.citations.map(({ kbId: _kbId, kbTitle: _kbTitle, ...citation }) => citation);
  }

  /**
   * 跨库合并检索（M2 优化二）。
   *
   * 并发向选中的每个库发起检索，然后：
   * 1. **按引用键去重**（`documentId|revisionId|chunkId`）——多个库里有同一份材料时
   *    只留分数最高的那条，并保留它来自哪个库；
   * 2. **按 `score` 降序合并**——两库的分数量纲不同，这里只做「同一问题下的相对排序」，
   *    与知识库插件声明的「跨模式分数不可比」不冲突：面板上它就是候选顺序；
   * 3. **单库失败不阻断**——失败的库以 `{kbId, title, code, message}` 记入 `failures`，
   *    其余库照常返回。只有**全部**库都失败时才抛出第一个错误（否则用户会拿到
   *    一份空列表却不知道是没材料还是全挂了）。
   *
   * @param actor 调用主体。
   * @param kbIds 选中的库（字符串视为单库，兼容旧调用）。
   * @param query 检索词；空白以 `ow/citation-invalid` 拒绝。
   * @param options `topK` 按**每个库**生效（单库召回深度），`signal` 透传取消。
   */
  async searchMaterialsAcross(
    actor: Parameters<WritingStore["getSession"]>[0],
    kbIds: string | readonly string[],
    query: string,
    options?: CiteFromOptions,
  ): Promise<MaterialSearchResult> {
    const text = requireNonEmpty(query, "检索词（query）不能为空。");
    const topK = options?.topK;
    if (topK !== undefined && (!Number.isInteger(topK) || topK < 1)) {
      throw new OfficialWritingError("ow/citation-invalid", `topK 必须为正整数，收到 ${String(topK)}。`, { topK });
    }
    const requested = (typeof kbIds === "string" ? [kbIds] : kbIds).map((id) => id.trim()).filter((id) => id !== "");
    if (requested.length === 0) {
      throw new OfficialWritingError("ow/citation-invalid", "至少选择一个知识库（kbIds）才能检索材料。");
    }
    const unique = [...new Set(requested)];
    if (unique.length > 32) {
      throw new OfficialWritingError("ow/citation-invalid", "一次最多同时检索 32 个知识库。", { limit: 32 });
    }
    // 库标题只用于失败提示与卡片标注；取不到不影响检索本身。
    const titles = new Map<string, string>();
    try {
      for (const base of await this.listMaterialBases(actor, options?.signal)) titles.set(base.id, base.title);
    } catch {
      // 标题是装饰信息，拿不到就不标注，绝不因此让整次检索失败。
    }

    const settled = await Promise.allSettled(
      unique.map(async (kbId) => ({
        kbId,
        citations: await this.searchKnowledge(
          actor,
          { kbId, text, ...(topK === undefined ? {} : { topK }) },
          options?.signal,
        ),
      })),
    );

    const failures: MaterialSearchFailure[] = [];
    const merged = new Map<string, MaterialCitation>();
    settled.forEach((outcome, index) => {
      const kbId = unique[index]!;
      if (outcome.status === "rejected") {
        const cause = outcome.reason;
        const code: OfficialWritingErrorCode = cause instanceof OfficialWritingError ? cause.code : "ow/kb-search-failed";
        const message = cause instanceof Error ? cause.message : String(cause);
        const knowledgeCode = (cause as { details?: { knowledgeCode?: unknown } } | undefined)?.details?.knowledgeCode;
        failures.push({
          kbId,
          ...(titles.get(kbId) === undefined ? {} : { title: titles.get(kbId) }),
          code,
          message,
          ...(typeof knowledgeCode === "string" ? { knowledgeCode } : {}),
        });
        return;
      }
      for (const citation of outcome.value.citations) {
        const key = `${citation.documentId}|${citation.revisionId}|${citation.chunkId}`;
        const candidate: MaterialCitation = {
          ...citation,
          kbId,
          ...(titles.get(kbId) === undefined ? {} : { kbTitle: titles.get(kbId) }),
        };
        const existing = merged.get(key);
        if (existing === undefined || candidate.score > existing.score) merged.set(key, candidate);
      }
    });

    // 全挂时才抛：部分失败已经写进 failures，调用方据此提示「哪些库没查到」。
    // 抛的是**第一个库的原始错误**——领域码与 details（含 knowledgeCode）原样保留，
    // 单库调用方的既有断言与文案因此完全不变。
    if (failures.length === unique.length && failures.length > 0) {
      const firstReason = settled.find((outcome) => outcome.status === "rejected");
      if (firstReason !== undefined && firstReason.status === "rejected" && firstReason.reason instanceof OfficialWritingError) {
        throw firstReason.reason;
      }
      const first = failures[0]!;
      throw new OfficialWritingError(first.code, first.message, { kbId: first.kbId, failures });
    }

    const citations = [...merged.values()].sort((left, right) => right.score - left.score);
    return { citations, failures };
  }

  /**
   * 资料库材料检索候选（只读，2026-11-02 需求「引用除知识库外还可引用资料库」）：
   * 经 P1-06 公开契约 `LibraryService.search` 在当前主体可见的资料库内检索，
   * 不写库、不落资产。命中按 `libraryHitToCitation` 映射为与知识库同形的引用，
   * 后续与知识库材料走同一 `bindCitations` 合并去重与绑定链路（无第二套引用模型）。
   * 检索词为空以 `ow/citation-invalid` 明确拒绝（不返回全库列表冒充检索）；
   * 资料库错误按 `mapLibraryError` 映射为可区分的领域码。
   */
  async searchLibraryMaterials(
    actor: Parameters<WritingStore["getSession"]>[0],
    query: string,
    signal?: AbortSignal,
  ): Promise<readonly KbCitation[]> {
    const text = requireNonEmpty(query, "检索词（query）不能为空。");
    const library = this.library();
    try {
      const hits = await library.search(actor, text, {}, signal);
      const citations = hits.map(libraryHitToCitation);
      // 2026-11-04 方案 B 检索展示：资料库候选按「文档名 + 文档前几行」呈现
      // （整篇语义下命中间的 240 字片段不再是主信息）；读取失败保留命中片段。
      await Promise.all(
        citations.map(async (citation) => {
          try {
            const full = await library.readText(actor, citation.assetId, citation.revisionId, signal);
            const head =
              full
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line !== "")
                .slice(0, 3)
                .join("\n") || "";
            if (head !== "") {
              (citation as { excerpt: string }).excerpt = [...head].slice(0, 200).join("");
            }
          } catch {
            // 保留 libraryHitToCitation 的命中片段。
          }
        }),
      );
      return citations;
    } catch (cause) {
      throw mapLibraryError(cause);
    }
  }

  /**
   * 绑定引用为草稿新修订（`citations` 为调用方选定的候选）：正文逐字节不变，
   * 引用沿用合并去重后落新修订并复检（报告绑定新修订）。全部候选均与既有引用
   * 重复时不产生空修订，返回当前头修订且 `added` 为空——不以空引用冒充新绑定。
   * 历史修订与其引用保持原样（只追加）。`expectedRevision` 过期 →
   * `ow/revision-conflict`。
   */
  async bindCitations(
    actor: Parameters<WritingStore["appendDraftRevision"]>[0],
    draftId: string,
    expectedRevision: number,
    citations: readonly unknown[],
  ): Promise<CiteResult> {
    if (!Array.isArray(citations) || citations.length === 0) {
      throw new OfficialWritingError("ow/citation-invalid", "引用绑定需要至少一条引用（来自候选材料）。");
    }
    const additions = citations.map((citation) =>
      // 结构校验在这里统一做（与 ow_draft 的 citations 入口同一 validateCitation），
      // 非法引用以 ow/citation-invalid 拒绝，不静默丢弃。
      validateCitation(citation) as KbCitationInput,
    );
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `草稿修订已前进：当前 ${head.revision}，调用方基线 ${String(expectedRevision)}。`,
        { currentRevision: head.revision, expectedRevision },
      );
    }
    const merged = mergeCitations(head.citations, additions);
    const added = merged.slice(head.citations.length);
    if (added.length === 0) {
      return { draft: head, added: [] };
    }
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, parseBlocks(head.content));
    const draft = await store.appendDraftRevision(actor, draftId, expectedRevision, {
      content: head.content,
      citations: merged,
      normReport: { issues },
    });
    return { draft, added };
  }

  /**
   * 知识库材料辅助引用（方案 §7 `citeFrom`）：`KnowledgeService.search` 检索 →
   * 全部候选绑定为 `KbCitation` 引用 → 落草稿新修订。检索无命中以
   * `ow/citation-no-match` 明确失败（不落空修订冒充成功）；知识库缺席/无授权/
   * 跨组织按 `mapKnowledgeError` 映射拒绝。
   *
   * M2 优化二起接受多库（`kbIds`）：跨库并发检索 → 合并去重 → 按 score 降序绑定；
   * 单库失败不阻断其余库，失败库名随返回值带回（`failures`）。
   */
  async citeFrom(
    actor: Parameters<WritingStore["getDraft"]>[0],
    draftId: string,
    kbIds: string | readonly string[],
    query: string,
    options?: CiteFromOptions,
  ): Promise<CiteResult> {
    const { citations, failures } = await this.searchMaterialsAcross(actor, kbIds, query, options);
    if (citations.length === 0) {
      const names = (typeof kbIds === "string" ? [kbIds] : kbIds).join("、");
      throw new OfficialWritingError(
        "ow/citation-no-match",
        `知识库 ${names} 未检索到与「${query}」相关的材料，未绑定任何引用。`,
        { kbIds: typeof kbIds === "string" ? [kbIds] : [...kbIds], query },
      );
    }
    const head = await this.requireStore().getDraft(actor, draftId);
    const bound = await this.bindCitations(actor, draftId, head.revision, citations);
    return failures.length === 0 ? bound : { ...bound, failures };
  }

  /**
   * 页面材料引用框的知识库枚举（只读）：经 D17 公开契约 `summarizeBases` 取当前
   * 主体可见的 active 库（含 documentCount，供空库提示）；归档库不可选材料。
   * 知识库错误按 `mapKnowledgeError` 映射，不返回伪造空表。
   */
  async listMaterialBases(
    actor: Parameters<WritingStore["getSession"]>[0],
    signal?: AbortSignal,
  ): Promise<readonly MaterialBaseView[]> {
    const kb = this.knowledge();
    try {
      const summaries = await kb.summarizeBases(actor, signal);
      return summaries
        .filter((base) => base.status === "active")
        .map((base) => ({ id: base.id, title: base.title, documentCount: base.documentCount }));
    } catch (cause) {
      throw mapKnowledgeError(cause, "(visible)");
    }
  }

  /** D17 公开契约服务懒解析：缺席 → `ow/knowledge-unavailable`（不回退、不静默）。 */
  private knowledge(): KnowledgeService {
    const knowledge = this.collaborators.knowledge;
    if (knowledge === undefined) {
      throw new OfficialWritingError(
        "ow/knowledge-unavailable",
        "知识库服务不可用：workdshKnowledge 未装配（D17 知识库插件未启用）。引用检索明确失败，不返回空引用。",
      );
    }
    return knowledge;
  }

  /** 检索转发：服务解析在 try 外（ow/knowledge-unavailable 不被二次映射），知识库错误映射后重抛。 */
  private async searchKnowledge(
    actor: Parameters<WritingStore["getSession"]>[0],
    query: { kbId: string; text: string; topK?: number },
    signal?: AbortSignal,
  ): Promise<readonly KbCitation[]> {
    const knowledge = this.knowledge();
    try {
      return await knowledge.search(actor, query, signal);
    } catch (cause) {
      throw mapKnowledgeError(cause, query.kbId);
    }
  }

  // ---- 公文改写 / 公文检查（无状态页面通道，2026-10-27） ---------------------

  /**
   * 输入正文解析（改写/检查共用）：docx 上传走 library 公开契约 `previewConversion`
   * （字节→markdown 只读转换，不落资产），粘贴走纯文本；两者同一码点上限，超出
   * 明确拒绝。docx 解析失败（unsupported-format/conversion-failed 等）统一包装为
   * `ow/content-invalid` 附原始消息，不静默降级。
   */
  private async resolveDocumentText(
    actor: Parameters<WritingStore["getSession"]>[0],
    source: RewriteSourceInput,
    signal?: AbortSignal,
  ): Promise<{ content: string; warnings: readonly string[] }> {
    if (source.bytes !== undefined) {
      const fileName = source.fileName?.trim() ?? "";
      if (fileName === "") {
        throw new OfficialWritingError("ow/content-invalid", "上传文档必须携带文件名（用于识别 docx 类型）。");
      }
      if (source.bytes.byteLength === 0) {
        throw new OfficialWritingError("ow/content-empty", "上传的文档为空。");
      }
      if (source.bytes.byteLength > DOCX_MAX_BYTES) {
        throw new OfficialWritingError(
          "ow/content-too-long",
          `上传文档超过 ${Math.floor(DOCX_MAX_BYTES / 1024 / 1024)} MiB 上限。`,
        );
      }
      let converted: { readonly markdown: string; readonly warnings: readonly string[] };
      try {
        // 解析上传文档用仓库内的共享转换包，而不是 library 服务的 `previewConversion`
        // 扩展方法（本仓库 library 契约没有该方法）：转换逻辑只有一份
        // （`packages/converters`），写作插件因此不依赖 library 也能读入 docx。
        converted = await convertToMarkdown(assetKindOf(fileName), source.bytes, signal);
      } catch (cause) {
        // library 失败语义（library/unsupported-format 等）统一包装为可行动的内容错误。
        if (cause instanceof OfficialWritingError) throw cause;
        const message = cause instanceof Error ? cause.message : String(cause);
        throw new OfficialWritingError("ow/content-invalid", `文档解析失败：${message}`);
      }
      const content = converted.markdown;
      if (content.trim() === "") {
        throw new OfficialWritingError("ow/content-empty", "文档解析结果为空：请确认上传的是含正文的 docx 文档。");
      }
      assertCodePointLimit(content);
      return { content, warnings: converted.warnings };
    }
    const text = source.text?.trim() ?? "";
    if (text === "") {
      throw new OfficialWritingError("ow/content-empty", "请粘贴公文正文或上传 docx 文档。");
    }
    assertCodePointLimit(text);
    return { content: text, warnings: [] };
  }

  /**
   * 公文改写（2026-10-27 需求⑤；2026-10-27 第四轮需求④起成功结果落 `records` 表）：
   * 粘贴正文或 docx 提取 + 用户优化方向 → 官方模型通道改写 → 返回改写后全文。
   * 模型不可用/失败/空产出分别 `ow/model-unavailable` / `ow/model-failed` /
   * `ow/generation-empty`；模型成功而记录落库失败则整体失败（不返回无回执的结果）。
   */
  async rewriteDocument(
    actor: Parameters<WritingStore["getSession"]>[0],
    source: RewriteSourceInput,
    direction: string,
    signal?: AbortSignal,
    recordId?: string,
    thinking?: boolean,
  ): Promise<RewriteResult> {
    const directionText = direction.trim();
    if (directionText === "") {
      throw new OfficialWritingError("ow/rewrite-invalid", "优化方向不能为空：请填写本次改写的要求。");
    }
    const { content, warnings } = await this.resolveDocumentText(actor, source, signal);
    return this.rewriteFromText(actor, content, warnings, directionText, signal, recordId, thinking);
  }

  /**
   * 改写主体（正文已解析）：任务链路（`rewriteDocumentText`）与页面同步链路共用，
   * 避免「解析 → 生成 → 落库」被复制成第二份实现。
   */
  private async rewriteFromText(
    actor: Parameters<WritingStore["getSession"]>[0],
    content: string,
    warnings: readonly string[],
    directionText: string,
    signal?: AbortSignal,
    recordId?: string,
    thinking?: boolean,
    onProgress?: (partial: string) => void,
  ): Promise<RewriteResult> {
    const prompt = buildRewritePrompt({ content, direction: directionText });
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    const { text, truncated } = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress);
    // 2026-11-16：改写结果与写作文稿同一口径——正文不保留「【引用1】」等引用标记
    // （源文带标记时改写输出可能沿用，落库前剥离）。
    const cleanText = stripCitationMarks(text);
    if (cleanText === "") {
      throw new OfficialWritingError("ow/generation-empty", "模型未返回任何改写内容。");
    }
    // 截断降级（2026-11-03）：finish=length 但正文非空时不再整体失败——告警随记录
    // 落库并在页面 warnings 列表展示，用户可自行判断是否重试。
    const resultWarnings = truncated ? [...warnings, TRUNCATION_WARNING] : warnings;
    // 公文记录（2026-10-27 第四轮需求④）：成功结果落库；第十轮需求④——从历史
    // 记录重跑时传 recordId，在原记录上原地更新而非新建条目。回执带 recordId
    // （第十二轮需求②：页面点按钮即成会话，完成后据此刷新对应条目）。
    const patch = {
      subject: recordSubjectOf(cleanText, "公文改写"),
      sourceContent: content,
      warnings: resultWarnings,
      direction: directionText.slice(0, 200),
      rewriteResult: { content: cleanText } as const,
    };
    const saved =
      recordId !== undefined
        ? await this.requireStore().updateRecord(actor, recordId, "rewrite", patch)
        : await this.requireStore().createRecord(actor, { kind: "rewrite", ...patch });
    return { content: cleanText, warnings: resultWarnings, recordId: saved.id };
  }

  /**
   * 公文检查（2026-10-27 需求⑥；2026-10-27 第四轮需求④起成功结果落 `records` 表）：
   * 粘贴正文或 docx 提取 → ①自有规则引擎按文种（可选，未选仅通用规则）做结构规范
   * 检查；②官方模型通道审读错别字/标点/语病/格式。两路结果并列返回，任一路失败
   * 都整体明确失败（不返回半份报告冒充完成）。
   */
  async checkDocument(
    actor: Parameters<WritingStore["getSession"]>[0],
    source: RewriteSourceInput,
    docType: string | undefined,
    signal?: AbortSignal,
    recordId?: string,
    thinking?: boolean,
  ): Promise<CheckResult> {
    const { content, warnings } = await this.resolveDocumentText(actor, source, signal);
    return this.checkDocumentText(actor, content, warnings, docType, signal, recordId, thinking);
  }

  /** 检查主体（正文已解析）：任务链路与页面同步链路共用，规则引擎 + 模型审读同一路径。 */
  private async checkDocumentText(
    actor: Parameters<WritingStore["getSession"]>[0],
    content: string,
    warnings: readonly string[],
    docType: string | undefined,
    signal?: AbortSignal,
    recordId?: string,
    thinking?: boolean,
    onProgress?: (partial: string) => void,
  ): Promise<CheckResult> {
    const blocks = parseBlocks(content);
    const effectiveDocType = docType?.trim() || "general";
    const engineReport = runNormalization(blocks, { docType: effectiveDocType });
    const issues = toIssueInputs(engineReport.issues);
    const summary = { errors: 0, warnings: 0, infos: 0 };
    for (const issue of issues) {
      if (issue.severity === "error") summary.errors += 1;
      else if (issue.severity === "warn") summary.warnings += 1;
      else summary.infos += 1;
    }
    const prompt = buildCheckPrompt({ content });
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    const { text: review, truncated } = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress);
    if (review.trim() === "") {
      throw new OfficialWritingError("ow/generation-empty", "模型审读未返回任何内容。");
    }
    // 截断降级（2026-11-03）：与改写同口径——告警随记录落库，不因截断整体失败。
    const resultWarnings = truncated ? [...warnings, TRUNCATION_WARNING] : warnings;
    // 公文记录（2026-10-27 第四轮需求④）：成功结果落库；第十轮需求④——从历史
    // 记录重跑时传 recordId，在原记录上原地更新而非新建条目。回执带 recordId
    // （第十二轮需求③：页面点按钮即成会话，完成后据此刷新对应条目）。
    const patch = {
      subject: recordSubjectOf(content, "公文检查"),
      sourceContent: content,
      warnings: resultWarnings,
      docType: effectiveDocType,
      checkResult: {
        issues,
        summary,
        ...(engineReport.docTypeNotice === undefined ? {} : { docTypeNotice: engineReport.docTypeNotice }),
        review,
      },
    };
    const saved =
      recordId !== undefined
        ? await this.requireStore().updateRecord(actor, recordId, "check", patch)
        : await this.requireStore().createRecord(actor, { kind: "check", ...patch });
    return {
      issues,
      summary,
      ...(engineReport.docTypeNotice === undefined ? {} : { docTypeNotice: engineReport.docTypeNotice }),
      review,
      warnings: resultWarnings,
      recordId: saved.id,
    };
  }

  // ---- 公文记录（2026-10-27 第四轮需求④）：改写/检查结果回看面 ---------------

  /** 当前主体自己的公文记录列表（摘要投影，新→旧）。 */
  listRecords(actor: Parameters<WritingStore["listRecords"]>[0]) {
    return this.requireStore().listRecords(actor);
  }

  /** 读取一条公文记录（含结果载荷）；缺失 `ow/record-not-found`，越权 `ow/unauthorized`。 */
  async getRecord(actor: Parameters<WritingStore["getRecord"]>[0], recordId: string) {
    return stripRecordCitationMarks(await this.requireStore().getRecord(actor, recordId));
  }

  /** 删除公文记录 = 归档（2026-10-27 第九轮需求⑧）：与 sessions.delete 同款语义。 */
  deleteRecord(actor: Parameters<WritingStore["archiveRecord"]>[0], recordId: string): Promise<void> {
    return this.requireStore().archiveRecord(actor, recordId);
  }

  // ---- 模型调用（页面按钮生成初稿，官方运行时 + 组织默认模型） ----------------

  /** 官方默认模型懒解析：未设置或缺席 → `ow/model-unavailable`（指向组织管理配置入口）。 */
  private defaultModelSelection(): { provider: string; model: string } {
    let selection: { provider: string; model: string } | undefined;
    try {
      selection = this.collaborators.agentDefaultModel?.currentSelection();
    } catch {
      selection = undefined;
    }
    if (selection === undefined || typeof selection.provider !== "string" || selection.provider === "" || typeof selection.model !== "string" || selection.model === "") {
      throw new OfficialWritingError(
        "ow/model-unavailable",
        "尚未配置默认模型：请先在「组织管理 → 模型配置」选择默认模型，再生成初稿。",
      );
    }
    return { provider: selection.provider, model: selection.model };
  }

  /** 官方 llm 运行时懒解析：缺席 → `ow/model-unavailable`（不自带模型传输）。 */
  private writingLlm(): WritingLlmRuntime {
    const llm = this.collaborators.llm;
    if (llm === undefined || typeof llm.stream !== "function" || typeof llm.listProviders !== "function") {
      throw new OfficialWritingError(
        "ow/model-unavailable",
        "官方模型运行时不可用：llm 服务未装配，页面生成初稿明确失败（本插件不自带模型路由）。",
      );
    }
    return llm;
  }

  /**
   * 临时诊断（2026-11-04 探针，材料预算功能前置验证）：公开面 `llm.resolveModelInfo`
   * 是否暴露组织管理-模型配置登记的上下文窗口。只读、不发起模型请求；返回缺省
   * `error` 时记录原因（公开面缺失 / 路由未登记 / 适配器未披露容量）。
   */
  async diagnoseModelInfo(): Promise<{
    provider: string;
    model: string;
    contextWindow?: number;
    defaultMaxTokens?: number;
    error?: string;
  }> {
    const { provider, model } = this.defaultModelSelection();
    const llm = this.writingLlm() as WritingLlmRuntime & {
      resolveModelInfo?: (
        provider: string,
        model: string,
      ) => Promise<{ context?: { contextWindow: number }; defaultMaxTokens?: number }>;
    };
    if (typeof llm.resolveModelInfo !== "function") {
      return { provider, model, error: "resolveModelInfo 不在 llm 运行时上（锁定版本公开面缺失）。" };
    }
    try {
      const info = await llm.resolveModelInfo.call(llm, provider, model);
      return {
        provider,
        model,
        ...(info?.context === undefined ? {} : { contextWindow: info.context.contextWindow }),
        ...(info?.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: info.defaultMaxTokens }),
      };
    } catch (error) {
      return { provider, model, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * 模型通道就绪检查（compose/optimize/rewrite/check 共用）：默认模型已配置、
   * llm 运行时在位且提供方已注册。任一不满足 → `ow/model-unavailable`（指向
   * 组织管理配置入口），调用方拿到的是可行动的失败，不是半成品。
   */
  private prepareModel(): { llm: WritingLlmRuntime; model: { provider: string; model: string } } {
    const model = this.defaultModelSelection();
    const llm = this.writingLlm();
    const registered = new Set(llm.listProviders().map((entry) => entry.id));
    if (!registered.has(model.provider)) {
      throw new OfficialWritingError(
        "ow/model-unavailable",
        `默认模型提供方「${model.provider}」未注册：请在「组织管理 → 模型配置」检查提供方配置后重试。`,
        { provider: model.provider, model: model.model },
      );
    }
    return { llm, model };
  }

  /**
   * 一次性补全（官方流式运行时）：
   * - `reasoningEffort`：深度思考开关映射官方公开参数——开/关均经
   *   `resolveSupportedEffort` 用官方 `resolveCallConfig` 探测模型实际接受的等级
   *   （关=off 优先、开=high 优先）后**显式**传入；省略参数会被运行时用适配器
   *   默认等级补齐导致关思考仍在思考（2026-11-10 用户实测）。被拒时降档重试
   *   （见 streamCompletion / resolveSupportedEffort）。
   * - **不传 `maxTokens`**（2026-11-04 用户决定）：输出上限跟随「组织管理 → 模型配置」
   *   的提供方输出上限登记，业务代码不再硬编码覆盖——此前硬编码 4096/8192 导致
   *   开思考时推理+正文打满预算、正文 0 字失败；
   * - `reasoning-delta`：忽略思考内容但计数，供诊断；
   * - `finish=max-tokens` 降级：正文非空时不再抛 `ow/model-failed`，返回
   *   `{ truncated: true }` 由调用方落告警；正文为空才判失败（等 4 分钟后
   *   失败的最坏路径就此消除）。
   */
  private async streamCompletion(
    llm: WritingLlmRuntime,
    model: { provider: string; model: string },
    prompt: { readonly system: string; readonly user: string },
    signal?: AbortSignal,
    thinking?: boolean,
    onProgress?: (partial: string) => void,
  ): Promise<{ readonly text: string; readonly truncated: boolean }> {
    const effort = await this.resolveSupportedEffort(llm, model, thinking === true);
    try {
      return await this.streamCompletionOnce(llm, model, prompt, signal, effort, onProgress);
    } catch (error) {
      // 兜底重试（探测面缺席或探测后配置变化的竞态）：仅在
      // UNSUPPORTED_REASONING_EFFORT 时降一档重试，其余错误原样抛出。
      if (!reasoningEffortRejected(error)) throw error;
      const fallback = effort === "high" ? "low" : effort === "low" ? "off" : undefined;
      if (fallback === undefined) throw error;
      return this.streamCompletionOnce(llm, model, prompt, signal, fallback, onProgress);
    }
  }

  /**
   * 探测当前模型实际接受的推理力度（结果按 provider/model/开关缓存，探测一次）：
   * - **必须显式选等级**：官方运行时对省略的请求会用适配器默认等级补齐再校验
   *   （`effective = requested ?? reasoning.defaultEffort`），关思考若省略会被
   *   补成思考等级——2026-11-10 用户单人环境实测开/关耗时相同即此因；
   * - 关思考：优先 `off`（真正不思考）；模型不登记 off 时退最低档 `low`
   *   （最小思考，仍优于默认档）；再不可得退省略；
   * - 开思考：优先 `high`，退 `max`/`medium`/`low`（用户显式选择，能思考即可）；
   * - 运行时无 `resolveCallConfig` 探测面（旧版本）或全部被拒：退省略策略。
   */
  private async resolveSupportedEffort(
    llm: WritingLlmRuntime,
    model: { provider: string; model: string },
    thinking: boolean,
  ): Promise<"off" | "minimal" | "low" | "medium" | "high" | "max" | undefined> {
    const probe = llm.resolveCallConfig;
    // 无探测面（旧运行时）：开思考直接传 high（被拒由 stream 兜底降档），关思考省略。
    if (probe === undefined) return thinking ? "high" : undefined;
    const cacheKey = `${model.provider}/${model.model}/${thinking ? "on" : "off"}`;
    const cached = this.effortProbeCache.get(cacheKey);
    if (cached !== undefined) {
      return cached === "" ? undefined : (cached as "off" | "minimal" | "low" | "medium" | "high" | "max");
    }
    const candidates: readonly ("off" | "minimal" | "low" | "medium" | "high" | "max")[] =
      thinking ? ["high", "max", "medium", "low"] : ["off", "minimal", "low"];
    let resolved: "off" | "minimal" | "low" | "medium" | "high" | "max" | undefined = await this.probeEffort(
      llm, model, candidates,
    );
    // 单人版「关闭思考」对齐团队版（2026-11-10 用户指令）：单人设置页手动录入的
    // 模型不声明推理等级，off 被运行时拒绝 → 降档后端点仍思考。此时向官方
    // settings 热写补齐 reasoningEfforts/compat（团队版部署补丁同款），登记生效
    // 后重新探测——off 被接受即与团队版同速（约 20s）。governed 模式模型配置
    // 归组织管理页管，绝不代写。
    if (!thinking && resolved !== "off" && (await this.ensureSingleUserOffRegistration(llm, model))) {
      this.effortProbeCache.delete(cacheKey);
      resolved = await this.probeEffort(llm, model, candidates);
    }
    // 诊断（console 是唯一可观测通道，对齐 knowledge alpha.32 注记）：单人/团队
    // 耗时差异排查的关键证据——模型登记了哪些等级、插件实际选择了哪一档。
    console.log(
      `[workdsh:official-writing] reasoning effort probe ${model.provider}/${model.model} thinking=${thinking}`
        + `: selected=${resolved ?? "omit (all rejected)"} candidates=[${candidates.join(",")}]`,
    );
    this.effortProbeCache.set(cacheKey, resolved ?? "");
    return resolved;
  }

  /** 逐档探测（resolveCallConfig 校验不发起模型请求）；全部被拒返回 undefined。 */
  private async probeEffort(
    llm: WritingLlmRuntime,
    model: { provider: string; model: string },
    candidates: readonly ("off" | "minimal" | "low" | "medium" | "high" | "max")[],
  ): Promise<"off" | "minimal" | "low" | "medium" | "high" | "max" | undefined> {
    const probe = llm.resolveCallConfig;
    if (probe === undefined) return undefined;
    for (const candidate of candidates) {
      try {
        await probe.call(llm, { provider: model.provider, model: model.model, reasoningEffort: candidate });
        return candidate;
      } catch (error) {
        if (!reasoningEffortRejected(error)) throw error;
      }
    }
    return undefined;
  }

  /**
   * 单人版「关闭思考」自动登记：默认模型登记缺 reasoningEfforts 时，向官方
   * settings（llm-pi-ai 用户层，admin 模型配置页同一官方写通道）热写补齐
   * `reasoningEfforts: { off: null, high: high }`（off 留空 = 不发送
   * reasoning_effort）+ Qwen 端点所需 compat（thinkingFormat/thinking 关闭语义、
   * system 不用 developer 角色）。写入后经 resolveCallConfig 复核 off 已被接受，
   * 再以一次极小真实流验证端点确实不再输出思考增量——任一不满足即整体回滚
   * （重写原 models 数组），不留下半套配置。仅 single-user 模式执行，每进程每
   * 模型一次；settingsController 缺席（极简装配）时静默跳过，退回降档策略。
   */
  private ensureSingleUserOffRegistration(
    llm: WritingLlmRuntime,
    model: { provider: string; model: string },
  ): Promise<boolean> {
    if (this.mode !== "single-user") return Promise.resolve(false);
    const key = `${model.provider}/${model.model}`;
    const pending = this.offRegistration.get(key);
    if (pending !== undefined) return pending;
    const task = this.ensureSingleUserOffRegistrationOnce(llm, model).catch((error: unknown) => {
      console.log(
        `[workdsh:official-writing] single-user off-effort registration failed for ${key}:`
          + ` ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    });
    this.offRegistration.set(key, task);
    return task;
  }

  private async ensureSingleUserOffRegistrationOnce(
    llm: WritingLlmRuntime,
    model: { provider: string; model: string },
  ): Promise<boolean> {
    if (llm.resolveCallConfig === undefined) return false;
    const settings = this.ctx.reflect.get("settingsController", false) as WritingSettingsController | undefined;
    if (settings === undefined || typeof settings.describe !== "function" || typeof settings.update !== "function") {
      return false;
    }
    const described = await settings.describe();
    const view = described.namespaces.find((entry) => entry?.ns === "llm-pi-ai");
    const providers = (recordOf(view?.value)?.["providers"] ?? undefined) as
      | Record<string, Record<string, unknown>>
      | undefined;
    const route = providers?.[model.provider];
    if (route === undefined) return false;
    const models = Array.isArray(route["models"]) ? (route["models"] as Record<string, unknown>[]) : [];
    const index = models.findIndex((entry) => entry?.["id"] === model.model);
    if (index < 0) return false;
    const entry = recordOf(models[index]);
    if (entry === undefined) return false;
    const declared = recordOf(entry["reasoningEfforts"]);
    if (declared !== undefined && "off" in declared) return true; // 已登记，竞态无害

    // 整组 models 数组先留档，回滚 = 原样重写（update 是对象合并，数组整体替换）。
    const priorModels = structuredClone(models) as Record<string, unknown>[];
    const priorCompat = recordOf(entry["compat"]) ?? {};
    const registered: Record<string, unknown> = {
      ...entry,
      reasoningEfforts: { off: null, high: "high" },
      compat: {
        ...priorCompat,
        // Qwen3 等端点「不明确关闭就会思考」：off 需要 thinking 关闭语义；推理
        // 模型的 system 不发 developer 角色（团队版部署补丁同款）。
        ...("supportsDeveloperRole" in priorCompat ? {} : { supportsDeveloperRole: false }),
        ...("supportsFinishReason" in priorCompat ? {} : { supportsFinishReason: false }),
        ...("thinkingFormat" in priorCompat ? {} : { thinkingFormat: "qwen-chat-template" }),
      },
    };
    const nextModels = [...priorModels];
    nextModels[index] = registered;
    await settings.update("llm-pi-ai", { providers: { [model.provider]: { models: nextModels } } });

    const reProbe = await this.probeEffort(llm, model, ["off"]).then((r) => r === "off").catch(() => false);
    const nonThinking = reProbe && (await this.verifyNonThinking(llm, model).catch(() => false));
    if (reProbe && nonThinking) {
      console.log(
        `[workdsh:official-writing] single-user off-effort registration applied for`
          + ` ${model.provider}/${model.model} (reasoningEfforts + compat, verified non-thinking).`,
      );
      return true;
    }
    // 复核失败（登记未被运行时接受 / 端点仍思考 / 请求报错）：整体回滚，不留
    // 半套配置；后续生成退回原有降档策略。
    await settings.update("llm-pi-ai", { providers: { [model.provider]: { models: priorModels } } });
    console.log(
      `[workdsh:official-writing] single-user off-effort registration rolled back for`
        + ` ${model.provider}/${model.model} (reProbe=${reProbe} nonThinking=${nonThinking}).`,
    );
    return false;
  }

  /**
   * 极小真实流验证「关思考确实不思考」：首段思考增量出现 → 端点仍思考（失败）；
   * 直出正文增量 → 不思考（成功）。15s 超时兜底，流终止后归还迭代器。
   */
  private async verifyNonThinking(llm: WritingLlmRuntime, model: { provider: string; model: string }): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const stream = llm.stream({
        provider: model.provider,
        model: model.model,
        messages: [{ role: "user", content: [{ type: "text", text: "只回复两个字：收到" }] }],
        reasoningEffort: "off",
        signal: controller.signal,
      });
      try {
        for await (const chunk of stream) {
          if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") return false;
          if (chunk.type === "text-delta") return true;
          if (chunk.type === "finish") return true;
        }
        return true;
      } finally {
        const iterator = (stream as AsyncIterable<unknown> as { return?: () => Promise<unknown> });
        if (typeof iterator.return === "function") await iterator.return.call(stream).catch(() => {});
        controller.abort();
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async streamCompletionOnce(
    llm: WritingLlmRuntime,
    model: { provider: string; model: string },
    prompt: { readonly system: string; readonly user: string },
    signal: AbortSignal | undefined,
    reasoningEffort: "off" | "minimal" | "low" | "medium" | "high" | "max" | undefined,
    onProgress?: (partial: string) => void,
  ): Promise<{ readonly text: string; readonly truncated: boolean }> {
    const stream = llm.stream({
      provider: model.provider,
      model: model.model,
      system: prompt.system,
      messages: [{ role: "user", content: [{ type: "text", text: prompt.user }] }],
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(signal === undefined ? {} : { signal }),
    });
    let text = "";
    let reasoningChars = 0;
    let truncated = false;
    // 进度节流（流式显示）：任务投影按 ~2s 轮询，这里 800ms/256 字粒度足够平滑，
    // 也避免每 token 触发回调。首个增量立即上报，页面不用等第一个 800ms。
    let lastEmitAt = 0;
    let lastEmitLength = -PROGRESS_EMIT_CHARS;
    for await (const chunk of stream) {
      if (chunk.type === "text-delta" && typeof chunk.text === "string") {
        text += chunk.text;
        if (onProgress !== undefined) {
          const now = Date.now();
          if (lastEmitAt === 0 || now - lastEmitAt >= PROGRESS_EMIT_MS || text.length - lastEmitLength >= PROGRESS_EMIT_CHARS) {
            lastEmitAt = now;
            lastEmitLength = text.length;
            onProgress(text);
          }
        }
        continue;
      }
      // 思考增量：不进正文；仅计数（诊断用）。
      if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") {
        reasoningChars += chunk.text.length;
        continue;
      }
      if (chunk.type === "finish" && chunk.reason !== undefined) {
        const kind = chunk.reason.kind;
        if (kind === "stop") continue;
        if (kind === "max-tokens") {
          if (text.trim() !== "") {
            truncated = true;
            continue;
          }
          throw new OfficialWritingError(
            "ow/model-failed",
            `模型输出达到 max-tokens 上限且正文为空（${model.provider}/${model.model}）：请重试，或在「组织管理 → 模型配置」调整输出上限。`,
            { provider: model.provider, model: model.model, reason: kind, reasoningChars },
          );
        }
        const failure = chunk.reason.failure;
        throw new OfficialWritingError(
          "ow/model-failed",
          `模型生成失败（${model.provider}/${model.model}）：${failure?.message ?? kind}（${failure?.code ?? kind}）。`,
          {
            provider: model.provider,
            model: model.model,
            reason: kind,
            ...(failure?.code === undefined ? {} : { failureCode: failure.code }),
          },
        );
      }
    }
    return { text, truncated };
  }

  // ---- 规则复检 -------------------------------------------------------------

  /**
   * 生成/续写/改写/修复后的规则引擎复检（issue-003 `runNormalization`）。引擎报告
   * issues → 契约 NormIssueInput 的映射与空块 location 归一统一走
   * `normalize-service.ts` 的 `toIssueInputs`（issue-007 唯一实现）。docType 覆盖
   * 提示属于引擎层信息，不进入持久报告，由服务返回值透出（OW-07）。
   */
  private recheck(docType: string, blocks: readonly NormBlock[]): NormIssueInput[] {
    return toIssueInputs(runNormalization(blocks, { docType }).issues);
  }
}

/**
 * 判定错误是否为推理力度被路由层拒绝：官方 LlmError 直接携带 `code`；流式路径中
 * 失败以 finish chunk 送达，本服务转抛的 OfficialWritingError 把原始 code 放在
 * `details.failureCode`。两条路径统一在此识别，供 streamCompletion 降级重试判定。
 */
function reasoningEffortRejected(error: unknown): boolean {
  if (error instanceof OfficialWritingError) {
    return error.details["failureCode"] === "UNSUPPORTED_REASONING_EFFORT";
  }
  return (error as { code?: unknown } | null | undefined)?.code === "UNSUPPORTED_REASONING_EFFORT";
}

/** 窄化为对象记录（非对象返回 undefined），供 settings 视图取字段。 */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 修订写入必然携带报告；缺报告即存储层违约（防御式，不静默）。 */
function requireReport(draft: Draft): NormReport {
  const report = draft.normReport;
  if (report === undefined) {
    throw new OfficialWritingError("ow/draft-invalid", `草稿 ${draft.id} 修订 r${draft.revision} 缺少规范化报告。`);
  }
  return report;
}

/** 未覆盖文种提示包装：undefined（已覆盖）省略字段。 */
function wrapNotice(notice: string | undefined): { docTypeNotice?: string } {
  return notice === undefined ? {} : { docTypeNotice: notice };
}

// ---- 导出与归档（issue-009） ------------------------------------------------

/** office 工作副本 import 形态的块数上限（office zod：blocks 1..2000）。 */
const OFFICE_IMPORT_BLOCK_LIMIT = 2000;
/** office 标题长度上限（office zod：trim 后 1..160）。 */
const OFFICE_TITLE_MAX_CHARS = 160;
/** docx 交付字节复核上限（office 侧保证 docx ≤1 MiB，此处留余量复核）。 */
const EXPORT_MAX_BYTES = 8 * 1024 * 1024;
/** docx 资料的 library mediaType。 */
const DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** 同名归档重试上限（与 projects 交付归档同一范式）。 */
const ARCHIVE_NAME_ATTEMPTS = 5;

/** 归档同名冲突后缀：扩展名前插入 ` (n)`（projects deliverable-attribution 同式）。 */
function suffixedArchiveName(name: string, attempt: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${attempt})${name.slice(dot)}` : `${name} (${attempt})`;
}

/**
 * 上传文档 → 共享转换包的资产种类。
 *
 * 只有转换包认识的扩展名才被接受；未知扩展名明确拒绝（`ow/content-invalid`），
 * 不靠猜类型、不静默当纯文本处理。集合与 `packages/converters` 一致。
 */
const SOURCE_DOC_KINDS: Readonly<Record<string, LibraryAssetKind>> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".html": "html",
  ".htm": "html",
  ".pdf": "pdf",
  ".docx": "docx",
  ".pptx": "pptx",
  ".csv": "csv",
  ".xlsx": "xlsx",
};

function assetKindOf(fileName: string): LibraryAssetKind {
  const dot = fileName.lastIndexOf(".");
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
  const kind = SOURCE_DOC_KINDS[extension];
  if (kind === undefined) {
    throw new OfficialWritingError(
      "ow/content-invalid",
      `不支持的文档类型 ${extension || "（无扩展名）"}：可用 md/txt/html/pdf/docx/pptx/csv/xlsx。`,
    );
  }
  return kind;
}

/** 检查报告标题：`<记录主题>-检查报告`（主题已是原文首行，含被检查文种信息）。 */
function checkReportTitle(subject: string): string {
  const base = subject.trim() || "公文";
  return `${base.slice(0, OFFICE_TITLE_MAX_CHARS - 6)}-检查报告`.slice(0, OFFICE_TITLE_MAX_CHARS);
}

/**
 * 公文记录读取投影（2026-11-16）：改写结果不保留「【引用1】」等引用标记——
 * 与草稿同一口径（正文一律无标记，引用只作 citations 元数据）。存量记录
 * （写入层剥离上线前落库）在回看展示与 records.export 导出统一读剥离值；
 * 存储保持只增不改，`sourceContent` 是用户原始输入，不剥。
 * 纯函数：无改写结果或内容无标记时返回原引用。
 */
function stripRecordCitationMarks<T extends WritingRecordRecord>(record: T): T {
  const content = record.rewriteResult?.content;
  if (record.kind !== "rewrite" || content === undefined || !content.includes("【引用")) {
    return record;
  }
  return {
    ...record,
    rewriteResult: { ...record.rewriteResult!, content: stripCitationMarks(content) },
  };
}

/**
 * 检查记录 → 报告块（OW-11 三页导出）。结构固定：
 * 标题 / 计数摘要 / 文种覆盖提示（有则含）/ 问题清单（逐条）/ 模型审读意见。
 * 只读既有 `checkResult` 派生，不重新跑规则引擎、不写库。
 */
function checkReportShapes(record: WritingRecordRecord): BlockShape[] {
  const result = record.checkResult;
  if (result === undefined) {
    throw new OfficialWritingError("ow/export-failed", "检查记录缺少检查结果，无法导出报告。", { recordId: record.id });
  }
  const shapes: BlockShape[] = [{ kind: "title", text: checkReportTitle(record.subject) }];
  const summary = `检查结果：${result.summary.errors} 个错误 · ${result.summary.warnings} 个提醒 · ${result.summary.infos} 个提示`;
  shapes.push({ kind: "paragraph", text: summary });
  if (record.docType !== undefined && record.docType.trim() !== "") {
    shapes.push({ kind: "paragraph", text: `文种：${record.docType}` });
  }
  if (result.docTypeNotice !== undefined) {
    shapes.push({ kind: "paragraph", text: result.docTypeNotice });
  }
  shapes.push({ kind: "heading", level: 1, text: "一、规范检查问题" });
  if (result.issues.length === 0) {
    shapes.push({ kind: "paragraph", text: "规则引擎未发现结构规范问题。" });
  } else {
    for (const issue of result.issues) {
      const fixable = issue.fixable ? "（可自动修复）" : "";
      shapes.push({ kind: "paragraph", text: `[${issue.severity}] ${issue.rule}：${issue.message}${fixable}` });
    }
  }
  if (record.warnings.length > 0) {
    shapes.push({ kind: "heading", level: 1, text: "二、转换提示" });
    for (const warning of record.warnings) {
      shapes.push({ kind: "paragraph", text: warning });
    }
  }
  shapes.push({ kind: "heading", level: 1, text: "三、模型审读意见" });
  const reviewLines = result.review
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  for (const line of reviewLines) {
    shapes.push({ kind: "paragraph", text: line });
  }
  return shapes;
}

/**
 * 规范化块 → office `OfficeBlockInput`（issue-009 AC3 → 2026-11-16 公文版式重排）：
 * `【引用N】` 占位保留在正文文本中，引用随导出件完整保留；公文版式细则见
 * toOfficeBlocks 文档注释。
 */
/** 联系人行（2026-11-16 公文版式：置于落款下方居中）。 */
const CONTACT_RE = /^联\s*系\s*人[:：]/;
/** 抄送行（2026-11-16 公文版式：抄送二字无缩进，续行对齐冒号——「抄送：」3 字悬挂）。 */
const CC_RE = /^抄\s*送[:：]/;
/** 文后附件标题行（单独成行的「附件1」「附件一」，无冒号说明内容）。 */
const AFTER_ATTACHMENT_RE = /^附件\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})$/;

/**
 * 草稿块 → office 导出块（2026-11-16 公文版式重排，用户确认的机关模板）：
 * - 标题前空 4 行；标题居中、方正小标宋二号（`params.titleFont`）；
 * - 一级标题黑体三号、二级标题楷体_GB2312三号、三/四级标题仿宋三号（`params.headingFonts`，
 *   标准不要求加粗；以普通段落 + run 字体落格式，不落 office 通用 Heading 样式——其内置
 *   加粗/字号与公文版式冲突）；标题句与正文同段混排时（首个句号后有内容），标题句落标题
 *   字体、其余正文回落仿宋三号，实现标题与正文的字体区分；
 * - 正文继承 layout 默认字体（仿宋_GB2312 三号）与首行缩进 2 字（office 版式层落）；
 * - 主送机关（salutation）顶格（indentChars: 0 抑制首行缩进）；
 * - 附件说明（attachment 带冒号）正文下空 1 行、左空 2 字符，字体与正文一致；
 * - 文后附件标题行（「附件1」「附件一」单独成行）黑体三号顶格，其下首行按公文标题
 *   格式（居中小标宋）；
 * - 联系人行居中（置于落款下方）；抄送行悬挂缩进 3 字（续行对齐冒号，抄送二字无缩进）。
 * 「最后一页只有落款加一行（此页无正文）」依赖 Word 分页感知，生成期无法判定，未实现。
 */
export function toOfficeBlocks(
  blocks: readonly Pick<NormBlock, "kind" | "text" | "level">[],
  params: Gb9704Params,
): OfficeBlockInput[] {
  const runOf = (text: string, font?: Gb9704Font, bold = false): OfficeRunInput => ({
    text,
    marks: bold ? ["bold"] : [],
    ...(font === undefined ? {} : { style: { fontFamily: font.eastAsia, fontSize: font.sizePt } }),
  });
  const plain = (text: string): OfficeRunInput[] => [{ text, marks: [] }];
  const out: OfficeBlockInput[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    const { kind, text } = block;
    if (kind === "title") {
      // 标题前空 4 行（4 个空段落；行距固定值 30 磅由版式层统一生效）。
      for (let blank = 0; blank < 4; blank += 1) out.push({ type: "paragraph", runs: [{ text: "", marks: [] }] });
      out.push({ type: "paragraph", runs: [runOf(text, params.titleFont)], style: { alignment: "center" } });
      continue;
    }
    if (kind === "salutation") {
      out.push({ type: "paragraph", runs: plain(text), style: { indentChars: 0 } });
      continue;
    }
    if (kind === "heading") {
      const level = block.level ?? 1;
      const fonts = params.headingFonts;
      const font = level === 1 ? fonts.level1 : level === 2 ? fonts.level2 : fonts.level3;
      // 加粗只取字体参数（2026-11-16 修复：此前 level>=3 一律加粗，把「1.……」这类
      // 被分类为三级标题的整句正文也加粗了；三/四级公文标题按仿宋不加粗）。
      const bold = font.bold === true;
      // 标题句与正文同段混排（如「（一）……监测。完成H5亚型……」）：首个句号（含）
      // 之前是标题句，落标题字体；其后回落正文字体（仿宋三号，不带标题加粗）。
      // 整块无句号或句号后无内容则保持纯标题（整段标题字体）。
      const dot = text.indexOf("。");
      const rest = dot >= 0 ? text.slice(dot + 1) : "";
      if (rest.trim() !== "") {
        out.push({
          type: "paragraph",
          runs: [runOf(text.slice(0, dot + 1), font, bold), runOf(rest, params.bodyFont)],
        });
      } else {
        out.push({ type: "paragraph", runs: [runOf(text, font, bold)] });
      }
      continue;
    }
    if (kind === "attachment" && AFTER_ATTACHMENT_RE.test(text)) {
      out.push({ type: "paragraph", runs: [runOf(text, params.headingFonts.level1)], style: { indentChars: 0 } });
      const next = blocks[index + 1];
      if (next !== undefined && (next.kind === "paragraph" || next.kind === "title")) {
        out.push({ type: "paragraph", runs: [runOf(next.text, params.titleFont)], style: { alignment: "center" } });
        index += 1;
      }
      continue;
    }
    if (kind === "attachment") {
      // 附件说明：正文下空 1 行，左空 2 字符（三号仿宋与正文一致，字体走版式默认）。
      out.push({ type: "paragraph", runs: [{ text: "", marks: [] }] });
      out.push({ type: "paragraph", runs: plain(text), style: { indentChars: 2 } });
      continue;
    }
    if (CONTACT_RE.test(text)) {
      out.push({ type: "paragraph", runs: plain(text), style: { alignment: "center" } });
      continue;
    }
    if (CC_RE.test(text)) {
      out.push({ type: "paragraph", runs: plain(text), style: { hangingChars: 3 } });
      continue;
    }
    out.push({ type: "paragraph", runs: plain(text) });
  }
  return out;
}
