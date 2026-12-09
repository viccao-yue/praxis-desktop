/**
 * 公文模块生成任务投影（2026-11-02 第十轮：生成中切换/退出不丢结果）。
 *
 * 任务的所有权在 **服务端**（`tasks` 表 + 服务端 AbortController）：本模块只是
 * 服务端任务投影的客户端缓存——页面轮询 `tasks.list` 读状态，关闭/刷新页面只结束
 * 轮询，不中断模型生成。这一层不再持有 AbortController，也不发起生成请求本身
 * （生成由 `tasks.start` 在服务端启动）。
 *
 * 展示可见性：进行中（running）与失败（failed）任务进入侧栏；失败任务保留输入快照
 * 与错误文案，供「一键重试」。成功任务的正文走既有对象（草稿修订 / `records`），
 * 本表不存第二份结果。
 *
 * 三类任务同表管理（服务端 kind → 页面 kind）：
 * - write：compose / optimize（sessionId 归集到会话，busyMap 派生）；
 * - rewrite / check：并行任务，snapshot 供聚焦视图恢复与重试。
 */
import type { GenerationTaskStartView, GenerationTaskView, OfficialWritingClient } from "./management.js";

export type OwTaskKind = "write" | "rewrite" | "check";

/** 改写/检查任务的输入快照（聚焦视图恢复：输入框 + 优化方向/文种 + 原地重跑目标）。 */
export interface OwTaskSnapshot {
  readonly direction?: string;
  readonly docType?: string;
  readonly source?: { readonly text: string };
  readonly rerunRecordId?: string;
}

/** 侧栏/页面可见的任务投影（服务端任务 + 页面派生字段）。 */
export interface OwTask {
  readonly id: string;
  readonly kind: OwTaskKind;
  /** 侧栏条目标签（write 为运行标签；rewrite 为优化方向；check 为文种名）。 */
  readonly label: string;
  /** 任务真实开始时间戳：计时提示跨面板卸载/重挂连续。 */
  readonly startedAt: number;
  readonly status: "running" | "failed";
  /** write 专用：任务归属会话（busyMap 按会话归集）。 */
  readonly sessionId?: string;
  /** rewrite/check 专用：输入快照。 */
  readonly snapshot?: OwTaskSnapshot;
  /** 失败原因（标红展示；输入仍在快照里，可重试）。 */
  readonly errorCode?: string;
  readonly errorMessage?: string;
  /** 流式进度正文快照（仅运行中任务；尾部截断，终态即无）。 */
  readonly progressText?: string;
}

const PAGE_KIND: Record<GenerationTaskView["kind"], OwTaskKind> = {
  compose: "write",
  optimize: "write",
  rewrite: "rewrite",
  check: "check",
};

let client: OfficialWritingClient | undefined;
/** 服务端任务投影（id → 最新读取值）。 */
const views = new Map<string, GenerationTaskView>();
/** 用户已关闭的失败任务（本地隐藏；服务端记录保留，重进模块不再打扰）。 */
const dismissed = new Set<string>();
let snapshotCache: readonly OwTask[] = [];
const listeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setInterval> | undefined;
let pulling = false;

/** 轮询间隔：生成是分钟级操作，2 秒足够及时，也不给服务端造成压力。 */
const POLL_MS = 2_000;

const toSnapshot = (view: GenerationTaskView): OwTaskSnapshot | undefined => {
  if (view.kind !== "rewrite" && view.kind !== "check") return undefined;
  return {
    ...(view.direction === undefined ? {} : { direction: view.direction }),
    ...(view.docType === undefined ? {} : { docType: view.docType }),
    ...(view.sourceText === undefined ? {} : { source: { text: view.sourceText } }),
    ...(view.recordId === undefined ? {} : { rerunRecordId: view.recordId }),
  };
};

const toTask = (view: GenerationTaskView): OwTask | undefined => {
  if (view.status === "succeeded" || view.status === "cancelled") return undefined;
  if (dismissed.has(view.id)) return undefined;
  const startedAt = Date.parse(view.createdAt);
  const snapshot = toSnapshot(view);
  return {
    id: view.id,
    kind: PAGE_KIND[view.kind],
    label: view.label,
    startedAt: Number.isNaN(startedAt) ? Date.now() : startedAt,
    status: view.status === "failed" ? "failed" : "running",
    ...(view.sessionId === undefined ? {} : { sessionId: view.sessionId }),
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(view.errorCode === undefined ? {} : { errorCode: view.errorCode }),
    ...(view.errorMessage === undefined ? {} : { errorMessage: view.errorMessage }),
    ...(view.progressText === undefined ? {} : { progressText: view.progressText }),
  };
};

const emit = (): void => {
  snapshotCache = [...views.values()]
    .map(toTask)
    .filter((task): task is OwTask => task !== undefined)
    .sort((a, b) => (a.startedAt === b.startedAt ? a.id.localeCompare(b.id) : a.startedAt < b.startedAt ? 1 : -1));
  for (const listener of listeners) listener();
};

/**
 * 会话失败态归一化（2026-11-04 修复「成功后旧失败横幅残留」）：同一会话存在**更新**的
 * 写作任务（运行中 / 已成功 / 已取消）时，其更早的失败任务视为过期——本地隐藏，不再
 * 出失败徽标与「生成失败」横幅。成功/取消任务本身被 toTask 过滤出投影，若不在此处
 * 归一化，投影里剩下的旧失败条目会冒充「最新状态」永久残留。
 */
const supersedeFailedWrites = (): void => {
  for (const view of views.values()) {
    if (PAGE_KIND[view.kind] !== "write" || view.sessionId === undefined) continue;
    if (view.status !== "succeeded" && view.status !== "running" && view.status !== "cancelled") continue;
    const startedAt = Date.parse(view.createdAt);
    if (Number.isNaN(startedAt)) continue;
    for (const other of views.values()) {
      if (other.id === view.id || other.status !== "failed") continue;
      if (PAGE_KIND[other.kind] !== "write" || other.sessionId !== view.sessionId) continue;
      const otherStartedAt = Date.parse(other.createdAt);
      if (!Number.isNaN(otherStartedAt) && otherStartedAt <= startedAt) dismissed.add(other.id);
    }
  }
};

/** 任务收尾通知面：成功任务交回既有对象刷新（草稿修订 / 记录列表）。 */
let settledListener: ((view: GenerationTaskView) => void) | undefined;

export function owOnTaskSettled(listener: ((view: GenerationTaskView) => void) | undefined): void {
  settledListener = listener;
}

const schedule = (): void => {
  const running = [...views.values()].some((view) => view.status === "running");
  if (!running) {
    if (pollTimer !== undefined) clearInterval(pollTimer);
    pollTimer = undefined;
    return;
  }
  if (pollTimer !== undefined) return;
  pollTimer = setInterval(() => void owTasksRefresh(), POLL_MS);
};

/** 拉取服务端任务列表并广播（失败静默：下一轮自动重试，不打断编辑）。 */
export async function owTasksRefresh(): Promise<void> {
  if (client === undefined || pulling) return;
  pulling = true;
  try {
    const list = await client.tasksList();
    const seen = new Set<string>();
    for (const view of list) {
      seen.add(view.id);
      const previous = views.get(view.id);
      views.set(view.id, view);
      if (previous?.status === "running" && view.status !== "running") {
        settledListener?.(view);
      }
    }
    // 服务端上限 50 条：列表外任务视为已不可见（不保留陈旧投影）。
    for (const id of [...views.keys()]) if (!seen.has(id)) views.delete(id);
    supersedeFailedWrites();
    emit();
  } catch {
    // 轮询失败（网络抖动/服务重启）保留上一次投影，下个周期再试。
  } finally {
    pulling = false;
    schedule();
  }
}

/** React 订阅面（useSyncExternalStore）。 */
export const owTasksSubscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const owTasksSnapshot = (): readonly OwTask[] => snapshotCache;

/** 绑定页面客户端（面板挂载时调用）：立即拉一次并在有进行中任务时开始轮询。 */
export function owTasksBind(management: OfficialWritingClient): void {
  client = management;
  void owTasksRefresh();
}

/** 启动服务端生成任务：立即返回 running 投影，结果由轮询带回。 */
export async function owTaskStart(input: GenerationTaskStartView): Promise<GenerationTaskView> {
  if (client === undefined) throw new Error("公文任务通道尚未绑定。");
  const view = await client.tasksStart(input);
  views.set(view.id, view);
  // 新任务发起即压制同会话更早的失败条目（旧失败不再横幅/徽标残留）。
  supersedeFailedWrites();
  emit();
  schedule();
  return view;
}

/** 取消任务（用户点「停止」）：服务端 abort 模型流，输入保留可重试。 */
export function owTaskCancel(taskId: string): void {
  void client?.tasksCancel(taskId).then(
    (view) => {
      views.set(view.id, view);
      emit();
      schedule();
    },
    () => undefined,
  );
}

/** 「停止」只取消当前选中会话的写作任务（会话独立互不影响）。 */
export function owTaskAbortWriteSession(sessionId: string): void {
  for (const view of views.values()) {
    if (view.status !== "running") continue;
    if (PAGE_KIND[view.kind] !== "write" || view.sessionId !== sessionId) continue;
    owTaskCancel(view.id);
  }
}

/**
 * 一键重试：用服务端任务上保留的输入快照重新发起（失败/取消任务不丢输入）。
 * 旧失败条目在重新发起后本地隐藏——同一份输入只留一个可交互条目。
 */
export async function owTaskRetry(taskId: string): Promise<GenerationTaskView> {
  const view = views.get(taskId);
  if (view === undefined) throw new Error("找不到要重试的任务。");
  const next = await owTaskStart({
    kind: view.kind,
    label: view.label,
    ...(view.sessionId === undefined ? {} : { sessionId: view.sessionId }),
    ...(view.outlineId === undefined ? {} : { outlineId: view.outlineId }),
    ...(view.citations === undefined ? {} : { citations: view.citations }),
    ...(view.materialInstruction === undefined ? {} : { materialInstruction: view.materialInstruction }),
    ...(view.subjectDetail === undefined ? {} : { subjectDetail: view.subjectDetail }),
    ...(view.imitateInstruction === undefined ? {} : { imitateInstruction: view.imitateInstruction }),
    ...(view.draftId === undefined ? {} : { draftId: view.draftId }),
    ...(view.expectedRevision === undefined ? {} : { expectedRevision: view.expectedRevision }),
    ...(view.direction === undefined ? {} : { direction: view.direction }),
    ...(view.docType === undefined ? {} : { docType: view.docType }),
    ...(view.recordId === undefined ? {} : { recordId: view.recordId }),
    ...(view.sourceText === undefined ? {} : { text: view.sourceText }),
    ...(view.thinking === undefined ? {} : { thinking: view.thinking }),
  });
  dismissed.add(taskId);
  emit();
  return next;
}

/** 关闭失败条目（本地隐藏）：用户确认放弃这次结果。 */
export function owTaskDismiss(taskId: string): void {
  dismissed.add(taskId);
  emit();
}
