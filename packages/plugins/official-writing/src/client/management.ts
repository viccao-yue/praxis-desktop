/**
 * 页面桥接层（OW-10）：浏览器侧对 `/api/workdsh-official-writing` 的唯一通道。
 *
 * - 与工具层对应同一 Host 业务服务（OfficialWritingService），无第二套状态真源；
 * - wire 协议与 knowledge/ocr 一致：请求 `{ endpoint, payload }`，回包 `{ ok, value }` 或
 *   `{ error: { code, message, details? } }`（领域错误码原样透出，不吞）。
 */
import type { Context } from "@deepseek-ai/cordis";
import type {
  Draft,
  KbCitation,
  Outline,
  OfficialDocType,
  WritingSession,
} from "workdsh-contracts/official-writing";

/** 页面桥接端点路径（与 Host 侧 `registerOfficialWritingConnection` 对应）。 */
export const OFFICIAL_WRITING_MANAGEMENT_PATH = "/api/workdsh-official-writing";

/** 提纲章节输入（页面编辑用；`outlines.propose` 的 sections 载荷）。 */
export interface OutlineSectionInputView {
  readonly title: string;
  readonly points: readonly string[];
}

/** 提纲生成指引（Host `outlineGuide` 投影；骨架来自文种登记表）。 */
export interface OutlineGuideView {
  readonly docType: OfficialDocType;
  readonly skeleton: readonly { readonly title: string; readonly points?: readonly string[] }[];
  readonly hints?: string;
}

/** 材料引用框的知识库条目（`materials.bases`；仅可见 active 库）。 */
/** 跨库检索回执（M2 优化二）：合并后的候选 + 失败库清单。 */
export interface MaterialSearchView {
  readonly citations: readonly (KbCitation & { readonly kbId?: string; readonly kbTitle?: string })[];
  readonly failures: readonly {
    readonly kbId: string;
    readonly title?: string;
    readonly code: string;
    readonly message: string;
  }[];
}

export interface MaterialBaseView {
  readonly id: string;
  readonly title: string;
  readonly documentCount: number;
}

/** 材料引用来源可用性（`materials.availability`；知识库/资料库插件在场检测）。 */
export interface MaterialsAvailabilityView {
  readonly knowledge: boolean;
  readonly library: boolean;
}

/** 页面会话创建输入（`sessions.create`）。 */
export interface CreateWritingSessionInputView {
  readonly docType: string;
  readonly subject: string;
}

/** 改写/检查输入（2026-10-27）：粘贴正文或上传 docx（fileName + fileBase64），二选一。 */
export interface DocSourceInputView {
  readonly text?: string;
  readonly fileName?: string;
  readonly fileBase64?: string;
}

/** 改写结果投影（`rewrites.run`，无状态）。recordId：落库记录 ID（第十二轮需求②）。 */
export interface RewriteResultView {
  readonly content: string;
  readonly warnings: readonly string[];
  readonly recordId?: string;
}

/** 检查结果投影（`checks.run`）：规则引擎问题 + 模型审读。 */
export interface CheckResultView {
  readonly issues: readonly {
    readonly rule: string;
    readonly severity: "info" | "warn" | "error";
    readonly message: string;
    readonly fixable: boolean;
  }[];
  readonly summary: { readonly errors: number; readonly warnings: number; readonly infos: number };
  readonly docTypeNotice?: string;
  readonly review: string;
  readonly warnings: readonly string[];
  /** 落库记录 ID（第十二轮需求③：点检查即成会话，完成后回填）。 */
  readonly recordId?: string;
}

/** 公文记录摘要（`records.list`，2026-10-27 第四轮需求④；不含结果载荷）。 */
export interface WritingRecordSummaryView {
  readonly id: string;
  readonly kind: "rewrite" | "check";
  readonly subject: string;
  readonly docType?: string;
  readonly direction?: string;
  readonly createdAt: string;
}

/** 公文记录全量（`records.get`）：改写结果或检查结果 + 转换告警。 */
export interface WritingRecordView extends WritingRecordSummaryView {
  readonly rewriteResult?: { readonly content: string };
  readonly checkResult?: {
    readonly issues: readonly {
      readonly rule: string;
      readonly severity: "info" | "warn" | "error";
      readonly message: string;
      readonly fixable: boolean;
    }[];
    readonly summary: { readonly errors: number; readonly warnings: number; readonly infos: number };
    readonly docTypeNotice?: string;
    readonly review: string;
  };
  readonly warnings: readonly string[];
  /** 原始输入正文（2026-10-27 第八轮需求②；历史记录回看输入+结果，旧记录缺省）。 */
  readonly sourceContent?: string;
}

interface ManagementWireOk<T> {
  readonly ok: true;
  readonly value: T;
}

interface ManagementWireFailure {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string; readonly details?: unknown };
}

type ManagementWireResult<T> = ManagementWireOk<T> | ManagementWireFailure;

/** 页面桥错误：保留领域错误码与结构化 details，供面板呈现（不吞、不造假成功）。 */
export interface OfficialWritingBridgeError extends Error {
  readonly code: string;
  readonly details?: unknown;
}

/** 单次桥调用超时：挂死请求不得让页面 `busy` 永久卡住（OCR 页面桥同款 60s）。 */
const OFFICIAL_WRITING_TIMEOUT_MS = 60_000;
/** 生成初稿（模型一次性补全）的超时：正文生成可远超普通请求，放宽到 5 分钟。 */
const COMPOSE_TIMEOUT_MS = 300_000;

async function callOfficialWriting(
  signal: AbortSignal | undefined,
  endpoint: string,
  payload: Record<string, unknown>,
  timeoutMs: number = OFFICIAL_WRITING_TIMEOUT_MS,
  callSignal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  // 单次调用中止（停止按钮）与生命周期 signal、超时三方合并。
  const merged =
    signal || callSignal ? AbortSignal.any([timeout, ...(signal ? [signal] : []), ...(callSignal ? [callSignal] : [])]) : timeout;
  const response = await fetch(OFFICIAL_WRITING_MANAGEMENT_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint, payload }),
    credentials: "same-origin",
    signal: merged,
  });
  let wire: unknown;
  try {
    wire = await response.json();
  } catch {
    throw new Error(`官方写作页面通道响应异常（HTTP ${response.status}）。`);
  }
  const result = wire as ManagementWireResult<unknown>;
  if (result.ok === true) {
    return result.value;
  }
  const code = result.error?.code ?? "ow/unknown";
  const message = result.error?.message ?? "未知错误";
  const failure: OfficialWritingBridgeError = Object.assign(new Error(`${code}: ${message}`), {
    code,
    details: result.error?.details,
  });
  throw failure;
}

/** 官方写作页面客户端：每个方法对应一个 Host 端点（同 OfficialWritingService 一一透传）。 */
export interface OfficialWritingClient {
  sessionsList(): Promise<readonly WritingSession[]>;
  sessionsCreate(input: CreateWritingSessionInputView): Promise<WritingSession>;
  sessionsGet(sessionId: string): Promise<WritingSession>;
  sessionsDelete(sessionId: string): Promise<void>;
  outlinesGuide(sessionId: string, hints?: string): Promise<OutlineGuideView>;
  outlinesList(sessionId: string): Promise<readonly Outline[]>;
  outlinesPropose(sessionId: string, sections: readonly OutlineSectionInputView[]): Promise<Outline>;
  draftsList(sessionId: string): Promise<readonly Draft[]>;
  draftsGet(draftId: string, revision?: number): Promise<Draft>;
  draftsCompose(
    sessionId: string,
    outlineId: string,
    citations?: readonly KbCitation[],
    materialInstruction?: string,
    signal?: AbortSignal,
    thinking?: boolean,
    imitateInstruction?: string,
    subjectDetail?: string,
  ): Promise<Draft>;
  draftsUpdate(draftId: string, expectedRevision: number, content: string): Promise<Draft>;
  draftsOptimize(draftId: string, expectedRevision: number, direction: string, signal?: AbortSignal, thinking?: boolean): Promise<Draft>;
  /** 页面导出草稿正文为 docx（OW-11）：不做规范闸门，字节以 base64 回传。 */
  draftsExport(draftId: string): Promise<WritingDocumentExportView>;
  /**
   * 跨库合并检索（M2 优化二）。
   *
   * 发送选中的全部 kbIds，Host 并发检索后按 citationKey 去重、按 score 降序合并；
   * 失败的库以 `failures` 带回（不阻断其余库的结果）。
   */
  citationsSearch(kbIds: readonly string[], query: string, topK?: number): Promise<MaterialSearchView>;
  materialsBases(): Promise<readonly MaterialBaseView[]>;
  /** 材料引用来源可用性（2026-11-11）：知识库/资料库插件在场检测。 */
  materialsAvailability(): Promise<MaterialsAvailabilityView>;
  /** 资料库材料检索（2026-11-02）：候选与知识库同为 `KbCitation` 形态，共用选定与绑定链路。 */
  materialsLibrarySearch(query: string): Promise<readonly KbCitation[]>;
  rewritesRun(
    input: DocSourceInputView & { readonly direction: string; readonly recordId?: string; readonly thinking?: boolean },
    signal?: AbortSignal,
  ): Promise<RewriteResultView>;
  checksRun(
    input: DocSourceInputView & { readonly docType?: string; readonly recordId?: string; readonly thinking?: boolean },
    signal?: AbortSignal,
  ): Promise<CheckResultView>;
  recordsList(): Promise<readonly WritingRecordSummaryView[]>;
  recordsGet(recordId: string): Promise<WritingRecordView>;
  recordsDelete(recordId: string): Promise<void>;
  /** 页面导出改写结果 / 检查报告为 docx（OW-11）：检查导出的是报告而非原文。 */
  recordsExport(recordId: string): Promise<WritingDocumentExportView>;
  /** 读页面输入快照（2026-11-02 第九轮）：`sessionId` 缺省读空白页快照；未保存过返回 null。 */
  inputsGet(sessionId?: string): Promise<SessionInputSnapshotView | null>;
  /** 覆盖式保存页面输入快照（自动保存用；同一会话/空白页只有一份最新编辑态）。 */
  inputsSave(sessionId: string | undefined, snapshot: SessionInputSnapshotViewInput): Promise<SessionInputSnapshotView>;
  /** 启动后台生成任务（2026-11-02 第十轮）：立即返回 running 投影，页面轮询读状态。 */
  tasksStart(input: GenerationTaskStartView): Promise<GenerationTaskView>;
  tasksGet(taskId: string): Promise<GenerationTaskView>;
  /** 当前主体可见任务（新→旧）：页面重进时据此恢复进行中/失败任务。 */
  tasksList(): Promise<readonly GenerationTaskView[]>;
  /** 取消任务（用户点「停止」）：abort 服务端模型流，输入保留可重试。 */
  tasksCancel(taskId: string): Promise<GenerationTaskView>;
}

/** 页面输入快照载荷（`inputs.save`）：用户手填内容的原样编辑态，允许空串/空标题。 */
export interface SessionInputSnapshotViewInput {
  readonly docType: string;
  readonly subject: string;
  readonly outlineEditing: boolean;
  readonly sections: readonly { readonly title: string; readonly points: string }[];
  readonly materialInstruction: string;
  /** 详细内容（事由，2026-11-04）：主题装不下的完整背景说明；缺省不注入提示词。 */
  readonly subjectDetail?: string;
  /** 仿写说明（2026-11-04 双模式）：作用于 role=imitate 范文材料；缺省用默认指令。 */
  readonly imitateInstruction?: string;
  readonly selectedMaterials: readonly KbCitation[];
  readonly materialSource: MaterialSourceView;
  /** 选中的知识库（M2 优化二：多选）。旧快照只有 `materialKbId`，读取时由页面回落。 */
  readonly materialKbIds?: readonly string[];
  /** 单库时代字段（只读兼容）：新页面只发 `materialKbIds`。 */
  readonly materialKbId?: string;
  readonly materialQuery: string;
  readonly optimizeDirection: string;
  /** 深度思考开关（2026-11-03 耗时优化）：缺省 = 关。 */
  readonly thinking?: boolean;
}

/** 页面输入快照回读（`inputs.get`）：载荷 + 服务端记录的更新时间。 */
export interface SessionInputSnapshotView extends SessionInputSnapshotViewInput {
  readonly sessionId?: string;
  readonly updatedAt: string;
}

/**
 * 生成任务投影（2026-11-02 第十轮）：服务的任务状态 + 输入快照 + 结果回执。
 * 结果正文不在此处——成功后用 `resultDraftId`/`resultRecordId` 取既有对象。
 */
export interface GenerationTaskView {
  readonly id: string;
  readonly kind: "compose" | "optimize" | "rewrite" | "check";
  readonly status: "running" | "succeeded" | "failed" | "cancelled";
  readonly label: string;
  readonly sessionId?: string;
  readonly outlineId?: string;
  readonly citations?: readonly KbCitation[];
  readonly materialInstruction?: string;
  /** 详细内容（事由，2026-11-04）：仅 compose 任务消费。 */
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
  /** 流式进度正文快照（仅运行中任务；尾部截断，终态即无）。 */
  readonly progressText?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string;
}

/** 任务启动载荷（`tasks.start`）：按 kind 只填对应字段。 */
export interface GenerationTaskStartView {
  readonly kind: GenerationTaskView["kind"];
  readonly label: string;
  readonly sessionId?: string;
  readonly outlineId?: string;
  readonly citations?: readonly KbCitation[];
  readonly materialInstruction?: string;
  /** 详细内容（事由，2026-11-04）：仅 compose 任务消费。 */
  readonly subjectDetail?: string;
  /** 仿写说明（2026-11-04 双模式）：仅 compose 任务消费。 */
  readonly imitateInstruction?: string;
  readonly draftId?: string;
  readonly expectedRevision?: number;
  readonly direction?: string;
  readonly docType?: string;
  readonly recordId?: string;
  readonly thinking?: boolean;
  readonly text?: string;
  readonly fileName?: string;
  readonly fileBase64?: string;
}

/** 材料来源（与 MaterialReferencePanel 的 MaterialSource 同值域）。 */
export type MaterialSourceView = "knowledge" | "library";

/**
 * 页面导出回执（OW-11，`drafts.export` / `records.export`）：docx 字节以 canonical
 * base64 回传，页面直接 `Blob` 下载；不落工作副本、不产生归档。
 */
export interface WritingDocumentExportView {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: string;
  readonly blocks: number;
}

/** 创建页面客户端（OW-10）。`signal` 归 Client 侧 AbortController 生命周期（`ctx.effect` 拥有）。 */
export function createOfficialWritingClient(_ctx: Context, signal?: AbortSignal): OfficialWritingClient {
  const call = (endpoint: string, payload: Record<string, unknown>, timeoutMs?: number, callSignal?: AbortSignal) =>
    callOfficialWriting(signal, endpoint, payload, timeoutMs, callSignal);
  return {
    async sessionsList() {
      return (await call("sessions.list", {})) as readonly WritingSession[];
    },
    async sessionsCreate(input) {
      return (await call("sessions.create", { ...input })) as WritingSession;
    },
    async sessionsGet(sessionId) {
      return (await call("sessions.get", { sessionId })) as WritingSession;
    },
    async sessionsDelete(sessionId) {
      await call("sessions.delete", { sessionId });
    },
    async outlinesGuide(sessionId, hints) {
      return (await call("outlines.guide", { sessionId, hints })) as OutlineGuideView;
    },
    async outlinesList(sessionId) {
      return (await call("outlines.list", { sessionId })) as readonly Outline[];
    },
    async outlinesPropose(sessionId, sections) {
      return (await call("outlines.propose", { sessionId, sections })) as Outline;
    },
    async draftsList(sessionId) {
      return (await call("drafts.list", { sessionId })) as readonly Draft[];
    },
    async draftsGet(draftId, revision) {
      return (await call("drafts.get", { draftId, revision })) as Draft;
    },
    async draftsCompose(sessionId, outlineId, citations, materialInstruction, signal, thinking, imitateInstruction, subjectDetail) {
      return (await call(
        "drafts.compose",
        {
          sessionId,
          outlineId,
          ...(citations === undefined ? {} : { citations }),
          ...(materialInstruction === undefined ? {} : { materialInstruction }),
          ...(imitateInstruction === undefined ? {} : { imitateInstruction }),
          ...(subjectDetail === undefined ? {} : { subjectDetail }),
          ...(thinking === undefined ? {} : { thinking }),
        },
        COMPOSE_TIMEOUT_MS,
        signal,
      )) as Draft;
    },
    async draftsUpdate(draftId, expectedRevision, content) {
      return (await call("drafts.update", { draftId, expectedRevision, content })) as Draft;
    },
    async draftsOptimize(draftId, expectedRevision, direction, signal, thinking) {
      return (await call("drafts.optimize", { draftId, expectedRevision, direction, ...(thinking === undefined ? {} : { thinking }) }, COMPOSE_TIMEOUT_MS, signal)) as Draft;
    },
    async draftsExport(draftId) {
      // docx 生成在 Host 侧完成（office `renderDocx`），与模型无关，用普通超时。
      return (await call("drafts.export", { draftId })) as WritingDocumentExportView;
    },
    async citationsSearch(kbIds, query, topK) {
      return (await call("citations.search", { kbIds, query, topK })) as MaterialSearchView;
    },
    async materialsBases() {
      return (await call("materials.bases", {})) as readonly MaterialBaseView[];
    },
    async materialsAvailability() {
      return (await call("materials.availability", {})) as MaterialsAvailabilityView;
    },
    async materialsLibrarySearch(query) {
      return (await call("materials.librarySearch", { query })) as readonly KbCitation[];
    },
    async rewritesRun(input, signal) {
      return (await call("rewrites.run", { ...input }, COMPOSE_TIMEOUT_MS, signal)) as RewriteResultView;
    },
    async checksRun(input, signal) {
      return (await call("checks.run", { ...input }, COMPOSE_TIMEOUT_MS, signal)) as CheckResultView;
    },
    async recordsList() {
      return (await call("records.list", {})) as readonly WritingRecordSummaryView[];
    },
    async recordsGet(recordId) {
      return (await call("records.get", { recordId })) as WritingRecordView;
    },
    async recordsDelete(recordId) {
      await call("records.delete", { recordId });
    },
    async recordsExport(recordId) {
      return (await call("records.export", { recordId })) as WritingDocumentExportView;
    },
    async inputsGet(sessionId) {
      return (await call("inputs.get", sessionId === undefined ? {} : { sessionId })) as SessionInputSnapshotView | null;
    },
    async inputsSave(sessionId, snapshot) {
      return (await call("inputs.save", { ...(sessionId === undefined ? {} : { sessionId }), snapshot })) as SessionInputSnapshotView;
    },
    async tasksStart(input) {
      return (await call("tasks.start", { ...input })) as GenerationTaskView;
    },
    async tasksGet(taskId) {
      return (await call("tasks.get", { taskId })) as GenerationTaskView;
    },
    async tasksList() {
      return (await call("tasks.list", {})) as readonly GenerationTaskView[];
    },
    async tasksCancel(taskId) {
      return (await call("tasks.cancel", { taskId })) as GenerationTaskView;
    },
  };
}
