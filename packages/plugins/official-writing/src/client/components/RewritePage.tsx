/**
 * 公文改写页（2026-10-27 需求⑤ + 第十二轮需求②）：上传 docx 或粘贴正文 + 优化方向 →
 * 服务端生成任务（官方模型通道，组织默认模型）→ 服务端 `records` 表落库。
 *
 * 2026-11-02 第十轮：生成任务的所有权移到服务端（`tasks.start`）——点「开始改写」
 * 立即返回任务投影，模型在 Host 侧继续跑；页面切页签/切模块/关闭或刷新浏览器都
 * 不会中断。重进模块后由 `tasks.list` 恢复「进行中」条目与结果；任务失败时保留
 * 输入快照并显示原因，点「重试」用同一份输入重新发起。
 *
 * 历史回看（第九/十轮保留）：点开历史记录才回填输入框（后台任务完成不回填，避免
 * 覆盖用户正在输入的下一单）；从历史记录重跑在原记录上原地更新（originRecordId）。
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { OfficialWritingClient, WritingRecordView } from "../management.js";
import {
  buttonStyle,
  inputStyle,
  mutedStyle,
  BusyHint,
  ErrorModal,
  ProgressPreview,
  SectionCard,
  toPanelError,
  type PanelError,
  CopyButton,
  ExportButton,
  ResultBody,
} from "../ui.js";
import { DocSourceInput, type DocSourceState } from "./DocSourceInput.js";
import { owTaskCancel, owTaskDismiss, owTaskRetry, owTaskStart, owTasksSnapshot, owTasksSubscribe, type OwTask } from "../task-store.js";

/** 一个改写任务的组件视图（自任务投影派生；快照字段从 OwTask.snapshot 展开）。 */
interface RewriteTaskState {
  readonly id: string;
  readonly status: "running" | "failed";
  readonly direction: string;
  readonly source: DocSourceState;
  readonly rerunRecordId?: string;
  /** 任务真实开始时间戳：计时提示跨页面/模块切换不重置。 */
  readonly startedAt: number;
  readonly errorMessage?: string;
  /** 流式进度正文快照（仅运行中任务）。 */
  readonly progressText?: string;
}

/** store 任务 → 组件视图（展开输入快照）。 */
const toTaskState = (task: OwTask): RewriteTaskState => ({
  id: task.id,
  status: task.status,
  direction: task.snapshot?.direction ?? "",
  source: task.snapshot?.source ?? { text: "" },
  ...(task.snapshot?.rerunRecordId === undefined ? {} : { rerunRecordId: task.snapshot.rerunRecordId }),
  startedAt: task.startedAt,
  ...(task.errorMessage === undefined ? {} : { errorMessage: task.errorMessage }),
  ...(task.progressText === undefined ? {} : { progressText: task.progressText }),
});

export function RewritePage(props: {
  readonly management: OfficialWritingClient;
  /** 「历史记录」显式点开的改写记录（全量）；经 recordEpoch 驱动回填（后台完成不回填）。 */
  readonly record?: WritingRecordView;
  /** 记录视图纪元：父面板显式打开历史条目时递增（回填输入/优化方向/来源记录）。 */
  readonly recordEpoch?: number;
  /** 聚焦任务（点侧栏「进行中」/失败条目）——按 epoch 恢复该任务输入快照。 */
  readonly focusTask?: { id: string; epoch: number };
  /** 页签空白信号（第九轮需求⑤）：递增时清空输入与结果展示（会话独立）；后台任务不受影响。 */
  readonly resetKey?: number;
}): React.JSX.Element {
  const { management, record, recordEpoch, focusTask, resetKey } = props;
  const [source, setSource] = useState<DocSourceState>({ text: "" });
  const [direction, setDirection] = useState("");
  // 深度思考开关（2026-11-03 耗时优化）：默认关，随任务快照重试还原。
  const [thinking, setThinking] = useState(false);
  const [starting, setStarting] = useState(false);
  // 任务列表从服务端任务投影派生（kind 过滤）——跨面板卸载/刷新存活。
  const allTasks = useSyncExternalStore(owTasksSubscribe, owTasksSnapshot);
  const tasks = useMemo(() => allTasks.filter((task) => task.kind === "rewrite").map(toTaskState), [allTasks]);
  // 单任务聚焦视图：发起后自动聚焦新任务（按钮变「改写中…」+ 计时提示），点侧栏
  // 条目切换聚焦；点页签新建空白页则解除聚焦并清空输入（后台任务继续运行）。
  const [focusedTaskId, setFocusedTaskId] = useState<string | undefined>(undefined);
  const [originRecordId, setOriginRecordId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<PanelError | undefined>(undefined);
  const focusedTask = focusedTaskId === undefined ? undefined : tasks.find((task) => task.id === focusedTaskId);
  const focusing = focusedTask !== undefined;
  const canRun =
    !focusing && !starting && direction.trim() !== "" && (source.text.trim() !== "" || source.fileBase64 !== undefined);

  // 历史回看（仅显式点开历史条目时，recordEpoch 驱动）：优化方向/原始输入回填到
  // 上方输入框，重跑在原记录上原地更新。后台任务完成不触发本 effect（不覆盖输入）。
  useEffect(() => {
    if (recordEpoch === undefined || record === undefined || record.rewriteResult === undefined) return;
    // 点开历史记录即解除聚焦——历史视图不残留「改写中…」运行态。
    setFocusedTaskId(undefined);
    setDirection(record.direction ?? "");
    setSource({ text: record.sourceContent ?? "" });
    setOriginRecordId(record.id);
    // recordEpoch 变化驱动（record 为纪元对应快照）。
  }, [recordEpoch]); // eslint-disable-line react-hooks/exhaustive-deps -- record 随纪元一同更新

  // 页签点击 → 清空输入与结果视图（历史内容不带入新会话）；后台任务不受影响。
  useEffect(() => {
    setSource({ text: "" });
    setDirection("");
    setOriginRecordId(undefined);
    setFocusedTaskId(undefined);
    // resetKey 变化驱动。
  }, [resetKey]);

  // 聚焦任务——恢复该任务的输入快照（输入框 + 按钮态同屏）。
  useEffect(() => {
    if (focusTask === undefined) return;
    const task = tasks.find((entry) => entry.id === focusTask.id);
    if (task === undefined) return;
    setFocusedTaskId(task.id);
    setSource(task.source);
    setDirection(task.direction);
    setOriginRecordId(task.rerunRecordId);
    // focusTask.epoch 变化驱动（tasks 为聚焦时快照）。
  }, [focusTask?.epoch]); // eslint-disable-line react-hooks/exhaustive-deps -- focusTask/tasks 按纪元读取

  /** 开始一次改写：服务端建任务 → 立即返回投影 → 轮询带回结果（页面可随时离开）。 */
  const startRun = (): void => {
    const chosenDirection = direction.trim();
    const capturedSource = source;
    const rerunRecordId = originRecordId;
    setStarting(true);
    void owTaskStart({
      kind: "rewrite",
      label: chosenDirection,
      direction: chosenDirection,
      ...(capturedSource.fileBase64 !== undefined
        ? { fileName: capturedSource.fileName, fileBase64: capturedSource.fileBase64 }
        : { text: capturedSource.text }),
      ...(rerunRecordId === undefined ? {} : { recordId: rerunRecordId }),
      ...(thinking ? { thinking: true } : {}),
    })
      .then((task) => setFocusedTaskId(task.id))
      .catch((cause) => setError(toPanelError(cause)))
      .finally(() => setStarting(false));
  };

  /** 一键重试（失败任务）：复用服务端保存的输入快照重新发起。 */
  const retry = (taskId: string): void => {
    void owTaskRetry(taskId)
      .then((task) => setFocusedTaskId(task.id))
      .catch((cause) => setError(toPanelError(cause)));
  };

  return (
    <>
      {error ? <ErrorModal error={error} onClose={() => setError(undefined)} /> : undefined}
      <SectionCard title="公文改写" hint={originRecordId !== undefined ? "将在原历史记录上更新结果" : "上传 docx 或粘贴正文，按优化方向改写"}>
        <DocSourceInput
          value={source}
          onChange={(next) => {
            setSource(next);
            setOriginRecordId(undefined);
          }}
          disabled={focusing}
          textPlaceholder="粘贴公文正文……"
        />
        <textarea
          style={{ ...inputStyle, flex: "none", minHeight: 44, resize: "vertical" }}
          value={direction}
          disabled={focusing}
          placeholder="优化方向（例：压缩篇幅、语气更正式、补充数据支撑）"
          onChange={(event) => setDirection(event.target.value)}
        />
        <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12, cursor: "pointer" }}>
          <input type="checkbox" checked={thinking} disabled={focusing} onChange={(event) => setThinking(event.target.checked)} />
          深度思考（更严谨，耗时明显更长）
        </label>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button type="button" style={buttonStyle} disabled={!canRun} onClick={startRun}>
            {focusing && focusedTask.status === "running" ? "改写中…" : starting ? "提交中…" : "开始改写"}
          </button>
          {focusing && focusedTask.status === "running" ? (
            <button type="button" style={buttonStyle} onClick={() => owTaskCancel(focusedTask.id)}>
              停止
            </button>
          ) : undefined}
          {!focusing ? <span style={mutedStyle}>点「开始改写」立即生成会话，可同时运行多个改写任务。</span> : undefined}
        </div>
        {focusing && focusedTask.status === "running" ? (
          <>
            <BusyHint label="正在改写" startedAt={focusedTask.startedAt} />
            <ProgressPreview text={focusedTask.progressText} />
          </>
        ) : undefined}
        {/* 失败不丢输入：服务端任务保留输入快照与错误原因，可就地重试或放弃。 */}
        {focusing && focusedTask.status === "failed" ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              border: "1px solid #e6b8b2",
              borderRadius: 8,
              background: "#fdf3f2",
              padding: "10px 12px",
            }}
            role="alert"
          >
            <span style={{ color: "#c0392b", fontSize: 12 }}>{`改写失败：${focusedTask.errorMessage ?? "未知原因"}`}</span>
            <span style={mutedStyle}>输入已保留，可一键重试。</span>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" style={buttonStyle} onClick={() => retry(focusedTask.id)}>
                重试
              </button>
              <button
                type="button"
                style={buttonStyle}
                onClick={() => {
                  owTaskDismiss(focusedTask.id);
                  setFocusedTaskId(undefined);
                }}
              >
                放弃
              </button>
            </div>
          </div>
        ) : undefined}
      </SectionCard>
      {/* 聚焦任务时不渲染历史/后台完成的结果卡——运行视图只含本任务内容。 */}
      {focusing || record?.rewriteResult === undefined ? undefined : (
        <SectionCard title="改写结果">
          <ResultBody
            text={record.rewriteResult.content}
            minHeight={320}
            actions={
              <>
                <CopyButton text={record.rewriteResult.content} />
                <ExportButton
                  onExport={() => management.recordsExport(record.id)}
                  onError={(cause) => setError(toPanelError(cause))}
                />
              </>
            }
          />
          {record.warnings.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--dsw-text-secondary, #667085)", fontSize: 12 }}>
              {record.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : (
            <span style={mutedStyle}>改写完成。如需继续修改，可调整优化方向再次改写。</span>
          )}
        </SectionCard>
      )}
    </>
  );
}
