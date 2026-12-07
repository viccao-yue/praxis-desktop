/**
 * 公文检查页（2026-10-27 需求⑥ + 第十二轮需求③）：上传 docx 或粘贴正文 →
 * 服务端生成任务：①自有规则引擎按文种（可选，未选仅通用规则）检查结构规范；②官方
 * 模型审读错别字/标点/语病/格式。结果在服务端 `records` 表落库（第四轮需求④）。
 *
 * 2026-11-02 第十轮：生成任务的所有权移到服务端（`tasks.start`）——点「开始检查」
 * 立即返回任务投影，模型在 Host 侧继续跑；页面切页签/切模块/关闭或刷新浏览器都
 * 不会中断。重进模块后由 `tasks.list` 恢复「进行中」条目与结果；任务失败时保留
 * 输入快照并显示原因，点「重试」用同一份输入重新发起。
 *
 * 保留：结构化审读渲染、历史回看（recordEpoch 驱动回填）、原地重跑、检查页不展示
 * 「原始输入」卡片。
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { OfficialWritingClient, WritingRecordView } from "../management.js";
import { OFFICIAL_DOC_TYPES } from "../../domain/doc-type.js";
import {
  buttonStyle,
  inputStyle,
  mutedStyle,
  BusyHint,
  ErrorModal,
  ProgressPreview,
  SectionCard,
  severityColor,
  toPanelError,
  type PanelError,
  CopyButton,
  ExportButton,
  ModelReviewBody,
} from "../ui.js";
import { DocSourceInput, type DocSourceState } from "./DocSourceInput.js";
import { owTaskCancel, owTaskDismiss, owTaskRetry, owTaskStart, owTasksSnapshot, owTasksSubscribe, type OwTask } from "../task-store.js";

/** 一个检查任务的组件视图（自任务投影派生；快照字段从 OwTask.snapshot 展开）。 */
interface CheckTaskState {
  readonly id: string;
  readonly status: "running" | "failed";
  readonly docType: string;
  readonly source: DocSourceState;
  readonly rerunRecordId?: string;
  /** 任务真实开始时间戳：计时提示跨页面/模块切换不重置。 */
  readonly startedAt: number;
  readonly errorMessage?: string;
  /** 流式进度正文快照（仅运行中任务）。 */
  readonly progressText?: string;
}

/** store 任务 → 组件视图（展开输入快照）。 */
const toTaskState = (task: OwTask): CheckTaskState => ({
  id: task.id,
  status: task.status,
  docType: task.snapshot?.docType ?? "",
  source: task.snapshot?.source ?? { text: "" },
  ...(task.snapshot?.rerunRecordId === undefined ? {} : { rerunRecordId: task.snapshot.rerunRecordId }),
  startedAt: task.startedAt,
  ...(task.errorMessage === undefined ? {} : { errorMessage: task.errorMessage }),
  ...(task.progressText === undefined ? {} : { progressText: task.progressText }),
});

export function CheckPage(props: {
  readonly management: OfficialWritingClient;
  /** 「历史记录」显式点开的检查记录（全量）；经 recordEpoch 驱动回填（后台完成不回填）。 */
  readonly record?: WritingRecordView;
  /** 记录视图纪元：父面板显式打开历史条目时递增（回填输入/文种/来源记录）。 */
  readonly recordEpoch?: number;
  /** 聚焦任务（点侧栏「进行中」/失败条目）——按 epoch 恢复该任务输入快照。 */
  readonly focusTask?: { id: string; epoch: number };
  /** 页签空白信号（第九轮需求⑤）：递增时清空输入与结果展示；后台任务不受影响。 */
  readonly resetKey?: number;
}): React.JSX.Element {
  const { management, record, recordEpoch, focusTask, resetKey } = props;
  const [source, setSource] = useState<DocSourceState>({ text: "" });
  const [docType, setDocType] = useState("");
  // 深度思考开关（2026-11-03 耗时优化）：默认关，检查审读建议开启以换取准确度。
  const [thinking, setThinking] = useState(false);
  const [starting, setStarting] = useState(false);
  // 任务列表从服务端任务投影派生（kind 过滤）——跨面板卸载/刷新存活。
  const allTasks = useSyncExternalStore(owTasksSubscribe, owTasksSnapshot);
  const tasks = useMemo(() => allTasks.filter((task) => task.kind === "check").map(toTaskState), [allTasks]);
  // 单任务聚焦视图：发起后自动聚焦新任务（按钮变「检查中…」+ 计时提示），点侧栏
  // 条目切换聚焦；点页签新建空白页则解除聚焦并清空输入（后台任务继续运行）。
  const [focusedTaskId, setFocusedTaskId] = useState<string | undefined>(undefined);
  const [originRecordId, setOriginRecordId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<PanelError | undefined>(undefined);
  const focusedTask = focusedTaskId === undefined ? undefined : tasks.find((task) => task.id === focusedTaskId);
  const focusing = focusedTask !== undefined;
  const canRun = !focusing && !starting && (source.text.trim() !== "" || source.fileBase64 !== undefined);

  // 历史回看（仅显式点开历史条目时，recordEpoch 驱动）：文种/原始输入回填，重跑原地更新。
  useEffect(() => {
    if (recordEpoch === undefined || record === undefined || record.checkResult === undefined) return;
    // 点开历史记录即解除聚焦——历史视图不残留「检查中…」运行态。
    setFocusedTaskId(undefined);
    setDocType(record.docType ?? "");
    setSource({ text: record.sourceContent ?? "" });
    setOriginRecordId(record.id);
    // recordEpoch 变化驱动（record 为纪元对应快照）。
  }, [recordEpoch]); // eslint-disable-line react-hooks/exhaustive-deps -- record 随纪元一同更新

  // 页签点击 → 清空输入与结果视图；后台任务不受影响。
  useEffect(() => {
    setSource({ text: "" });
    setDocType("");
    setOriginRecordId(undefined);
    setFocusedTaskId(undefined);
  }, [resetKey]);

  // 聚焦任务——恢复该任务的输入快照（输入框 + 按钮态同屏）。
  useEffect(() => {
    if (focusTask === undefined) return;
    const task = tasks.find((entry) => entry.id === focusTask.id);
    if (task === undefined) return;
    setFocusedTaskId(task.id);
    setSource(task.source);
    setDocType(task.docType);
    setOriginRecordId(task.rerunRecordId);
    // focusTask.epoch 变化驱动（tasks 为聚焦时快照）。
  }, [focusTask?.epoch]); // eslint-disable-line react-hooks/exhaustive-deps -- focusTask/tasks 按纪元读取

  /** 开始一次检查：服务端建任务 → 立即返回投影 → 轮询带回结果（页面可随时离开）。 */
  const startRun = (): void => {
    const chosenDocType = docType;
    const capturedSource = source;
    const rerunRecordId = originRecordId;
    const label = OFFICIAL_DOC_TYPES.find((spec) => spec.key === chosenDocType)?.name ?? "通用规则";
    setStarting(true);
    void owTaskStart({
      kind: "check",
      label,
      ...(capturedSource.fileBase64 !== undefined
        ? { fileName: capturedSource.fileName, fileBase64: capturedSource.fileBase64 }
        : { text: capturedSource.text }),
      ...(chosenDocType === "" ? {} : { docType: chosenDocType }),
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
      <SectionCard title="公文检查" hint={originRecordId !== undefined ? "将在原历史记录上更新结果" : "上传 docx 或粘贴正文，检查规范与错别字"}>
        <DocSourceInput
          value={source}
          onChange={(next) => {
            setSource(next);
            setOriginRecordId(undefined);
          }}
          disabled={focusing}
          textPlaceholder="粘贴公文正文……"
        />
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={mutedStyle}>文种（可选）</span>
          <select
            style={{ ...inputStyle, flex: "0 1 200px" }}
            value={docType}
            disabled={focusing}
            onChange={(event) => setDocType(event.target.value)}
          >
            <option value="">通用规则（不限定文种）</option>
            {OFFICIAL_DOC_TYPES.map((spec) => (
              <option key={spec.key} value={spec.key}>
                {spec.name}
              </option>
            ))}
          </select>
        </div>
        <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12, cursor: "pointer" }}>
          <input type="checkbox" checked={thinking} disabled={focusing} onChange={(event) => setThinking(event.target.checked)} />
          深度思考（更严谨，耗时明显更长；检查审读建议开启）
        </label>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button type="button" style={buttonStyle} disabled={!canRun} onClick={startRun}>
            {focusing && focusedTask.status === "running" ? "检查中…" : starting ? "提交中…" : "开始检查"}
          </button>
          {focusing && focusedTask.status === "running" ? (
            <button type="button" style={buttonStyle} onClick={() => owTaskCancel(focusedTask.id)}>
              停止
            </button>
          ) : undefined}
          {!focusing ? <span style={mutedStyle}>点「开始检查」立即生成会话，可同时运行多个检查任务。</span> : undefined}
        </div>
        {focusing && focusedTask.status === "running" ? (
          <>
            <BusyHint label="正在检查" startedAt={focusedTask.startedAt} />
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
            <span style={{ color: "#c0392b", fontSize: 12 }}>{`检查失败：${focusedTask.errorMessage ?? "未知原因"}`}</span>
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
      {/* 检查页不展示「原始输入」卡片（原始正文只留在输入框与历史记录里）。
          聚焦任务时不渲染历史/后台完成的结果卡。 */}
      {focusing || record?.checkResult === undefined ? undefined : (
        <>
          <SectionCard
            title="规范检查"
            hint={`检查完成 · ${record.checkResult.summary.errors} 个错误 · ${record.checkResult.summary.warnings} 个提醒 · ${record.checkResult.summary.infos} 个提示`}
            actions={
              <ExportButton
                label="导出报告"
                onExport={() => management.recordsExport(record.id)}
                onError={(cause) => setError(toPanelError(cause))}
              />
            }
          >
            {record.checkResult.docTypeNotice === undefined ? undefined : <span style={mutedStyle}>{record.checkResult.docTypeNotice}</span>}
            {record.checkResult.issues.length === 0 ? (
              <span style={{ color: "#188038", fontSize: 12 }}>规则引擎未发现结构规范问题。</span>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
                {record.checkResult.issues.map((issue, index) => (
                  <li key={`${issue.rule}-${index}`} style={{ fontSize: 12, color: severityColor(issue.severity) }}>
                    {`[${issue.severity}] ${issue.rule}：${issue.message}`}
                  </li>
                ))}
              </ul>
            )}
            {record.warnings.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: 18, color: "var(--dsw-text-secondary, #667085)", fontSize: 12 }}>
                {record.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            ) : undefined}
          </SectionCard>
          <SectionCard title="模型审读" hint="错别字 / 标点 / 语病 / 格式">
            {/* 审读结果卡片化——问题类型彩色徽标 + 位置/原文/修改建议分行。 */}
            <ModelReviewBody text={record.checkResult.review} actions={<CopyButton text={record.checkResult.review} />} />
          </SectionCard>
        </>
      )}
    </>
  );
}
