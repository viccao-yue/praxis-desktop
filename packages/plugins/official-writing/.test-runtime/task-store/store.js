// src/client/task-store.ts
var PAGE_KIND = {
  compose: "write",
  optimize: "write",
  rewrite: "rewrite",
  check: "check"
};
var client;
var views = /* @__PURE__ */ new Map();
var dismissed = /* @__PURE__ */ new Set();
var snapshotCache = [];
var listeners = /* @__PURE__ */ new Set();
var pollTimer;
var pulling = false;
var POLL_MS = 2e3;
var toSnapshot = (view) => {
  if (view.kind !== "rewrite" && view.kind !== "check") return void 0;
  return {
    ...view.direction === void 0 ? {} : { direction: view.direction },
    ...view.docType === void 0 ? {} : { docType: view.docType },
    ...view.sourceText === void 0 ? {} : { source: { text: view.sourceText } },
    ...view.recordId === void 0 ? {} : { rerunRecordId: view.recordId }
  };
};
var toTask = (view) => {
  if (view.status === "succeeded" || view.status === "cancelled") return void 0;
  if (dismissed.has(view.id)) return void 0;
  const startedAt = Date.parse(view.createdAt);
  const snapshot = toSnapshot(view);
  return {
    id: view.id,
    kind: PAGE_KIND[view.kind],
    label: view.label,
    startedAt: Number.isNaN(startedAt) ? Date.now() : startedAt,
    status: view.status === "failed" ? "failed" : "running",
    ...view.sessionId === void 0 ? {} : { sessionId: view.sessionId },
    ...snapshot === void 0 ? {} : { snapshot },
    ...view.errorCode === void 0 ? {} : { errorCode: view.errorCode },
    ...view.errorMessage === void 0 ? {} : { errorMessage: view.errorMessage },
    ...view.progressText === void 0 ? {} : { progressText: view.progressText }
  };
};
var emit = () => {
  snapshotCache = [...views.values()].map(toTask).filter((task) => task !== void 0).sort((a, b) => a.startedAt === b.startedAt ? a.id.localeCompare(b.id) : a.startedAt < b.startedAt ? 1 : -1);
  for (const listener of listeners) listener();
};
var supersedeFailedWrites = () => {
  for (const view of views.values()) {
    if (PAGE_KIND[view.kind] !== "write" || view.sessionId === void 0) continue;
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
var settledListener;
function owOnTaskSettled(listener) {
  settledListener = listener;
}
var schedule = () => {
  const running = [...views.values()].some((view) => view.status === "running");
  if (!running) {
    if (pollTimer !== void 0) clearInterval(pollTimer);
    pollTimer = void 0;
    return;
  }
  if (pollTimer !== void 0) return;
  pollTimer = setInterval(() => void owTasksRefresh(), POLL_MS);
};
async function owTasksRefresh() {
  if (client === void 0 || pulling) return;
  pulling = true;
  try {
    const list = await client.tasksList();
    const seen = /* @__PURE__ */ new Set();
    for (const view of list) {
      seen.add(view.id);
      const previous = views.get(view.id);
      views.set(view.id, view);
      if (previous?.status === "running" && view.status !== "running") {
        settledListener?.(view);
      }
    }
    for (const id of [...views.keys()]) if (!seen.has(id)) views.delete(id);
    supersedeFailedWrites();
    emit();
  } catch {
  } finally {
    pulling = false;
    schedule();
  }
}
var owTasksSubscribe = (listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
var owTasksSnapshot = () => snapshotCache;
function owTasksBind(management) {
  client = management;
  void owTasksRefresh();
}
async function owTaskStart(input) {
  if (client === void 0) throw new Error("\u516C\u6587\u4EFB\u52A1\u901A\u9053\u5C1A\u672A\u7ED1\u5B9A\u3002");
  const view = await client.tasksStart(input);
  views.set(view.id, view);
  supersedeFailedWrites();
  emit();
  schedule();
  return view;
}
function owTaskCancel(taskId) {
  void client?.tasksCancel(taskId).then(
    (view) => {
      views.set(view.id, view);
      emit();
      schedule();
    },
    () => void 0
  );
}
function owTaskAbortWriteSession(sessionId) {
  for (const view of views.values()) {
    if (view.status !== "running") continue;
    if (PAGE_KIND[view.kind] !== "write" || view.sessionId !== sessionId) continue;
    owTaskCancel(view.id);
  }
}
async function owTaskRetry(taskId) {
  const view = views.get(taskId);
  if (view === void 0) throw new Error("\u627E\u4E0D\u5230\u8981\u91CD\u8BD5\u7684\u4EFB\u52A1\u3002");
  const next = await owTaskStart({
    kind: view.kind,
    label: view.label,
    ...view.sessionId === void 0 ? {} : { sessionId: view.sessionId },
    ...view.outlineId === void 0 ? {} : { outlineId: view.outlineId },
    ...view.citations === void 0 ? {} : { citations: view.citations },
    ...view.materialInstruction === void 0 ? {} : { materialInstruction: view.materialInstruction },
    ...view.subjectDetail === void 0 ? {} : { subjectDetail: view.subjectDetail },
    ...view.imitateInstruction === void 0 ? {} : { imitateInstruction: view.imitateInstruction },
    ...view.draftId === void 0 ? {} : { draftId: view.draftId },
    ...view.expectedRevision === void 0 ? {} : { expectedRevision: view.expectedRevision },
    ...view.direction === void 0 ? {} : { direction: view.direction },
    ...view.docType === void 0 ? {} : { docType: view.docType },
    ...view.recordId === void 0 ? {} : { recordId: view.recordId },
    ...view.sourceText === void 0 ? {} : { text: view.sourceText },
    ...view.thinking === void 0 ? {} : { thinking: view.thinking }
  });
  dismissed.add(taskId);
  emit();
  return next;
}
function owTaskDismiss(taskId) {
  dismissed.add(taskId);
  emit();
}
export {
  owOnTaskSettled,
  owTaskAbortWriteSession,
  owTaskCancel,
  owTaskDismiss,
  owTaskRetry,
  owTaskStart,
  owTasksBind,
  owTasksRefresh,
  owTasksSnapshot,
  owTasksSubscribe
};
