/**
 * 公文写作主面板（OW-10 + 2026-10-27 三页面改版 + 第三～十轮需求）：经官方 `main` +
 * `sidebar.panellist` Slot 配对呈现。
 *
 * 页面与 Agent 工具对应同一业务服务（OfficialWritingService，经页面桥接层
 * `createOfficialWritingClient` 透传），面板状态只是服务端 DTO 的最近读取快照——
 * 会话/提纲/草稿/引用的状态真源始终在 Host 存储域。侧栏顶部三个功能页按钮：
 * 公文写作（提纲/材料引用/草稿/人工编辑/优化）、公文改写（docx/粘贴 + 优化方向）、
 * 公文检查（docx/粘贴 + 规范与错别字）。
 *
 * 第十轮需求：①会话删除按钮可用（官方沙箱 iframe 会静默拦截 window.confirm——
 * 改为两步内联确认：点一次变「确认删除」，4 秒内再点执行）；②点开写作会话时
 * 表单回填该会话的文种与主题，侧栏标签显示「文种·主题」；③知识库列表加载不再
 * 走可中止运行面（此前会中止进行中的生成，导致提纲/材料/草稿不显示）；④从历史
 * 记录重跑改写/检查在原记录上原地更新；写作操作作用于当前选中会话；⑤解除全局
 * 导航锁——生成/改写/检查可并行，随时切换页签与历史记录互不影响（各页常挂载，
 * display 切换；切换不中断运行，写回前按导航纪元与会话归属校验防串页）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type { Draft, KbCitation, Outline, WritingSession } from "workdsh-contracts/official-writing";
import type {
  MaterialBaseView,
  MaterialSearchView,
  MaterialsAvailabilityView,
  OfficialWritingClient,
  OutlineGuideView,
  OutlineSectionInputView,
  SessionInputSnapshotView,
  SessionInputSnapshotViewInput,
  WritingRecordSummaryView,
  WritingRecordView,
} from "./management.js";
import { writingCss } from "./styles.js";
import { OFFICIAL_DOC_TYPES } from "../domain/doc-type.js";
import {
  owOnTaskSettled,
  owTaskAbortWriteSession,
  owTaskDismiss,
  owTaskRetry,
  owTaskStart,
  owTasksBind,
  owTasksSnapshot,
  owTasksSubscribe,
  type OwTask,
} from "./task-store.js";
import { DocTypeSubjectForm } from "./components/DocTypeSubjectForm.js";
import { ManualEditPanel } from "./components/ManualEditPanel.js";
import { MaterialReferencePanel, type MaterialSource } from "./components/MaterialReferencePanel.js";
import { RewritePage } from "./components/RewritePage.js";
import { CheckPage } from "./components/CheckPage.js";
import {
  buttonStyle,
  inputStyle,
  mutedStyle,
  secondaryButtonStyle,
  toPanelError,
  type PanelError,
  BusyHint,
  CopyButton,
  ErrorModal,
  ExportButton,
  ProgressPreview,
  SectionCard,
} from "./ui.js";

/** 面板注入面（src/client.tsx 的 mainInject 提供）。 */
export interface WritingPanelFace {
  management: OfficialWritingClient;
}

/** 侧栏功能页：公文写作（主链路）/ 公文改写 / 公文检查（2026-10-27 需求①）。 */
type PageKey = "write" | "rewrite" | "check";

const PAGE_TABS: readonly { readonly key: PageKey; readonly label: string }[] = [
  { key: "write", label: "公文写作" },
  { key: "rewrite", label: "公文改写" },
  { key: "check", label: "公文检查" },
];

const FIRST_DOC_TYPE = OFFICIAL_DOC_TYPES[0]?.key ?? "";

/** 输入快照键：归属（会话/空白页）+ 全部输入内容，用于判断是否有实际变化（跳过重复写）。 */
function snapshotKey(sessionId: string | undefined, data: SessionInputSnapshotViewInput): string {
  return JSON.stringify([
    sessionId ?? null,
    data.docType,
    data.subject,
    data.subjectDetail ?? "",
    data.outlineEditing,
    data.sections,
    data.materialInstruction,
    data.imitateInstruction ?? "",
    data.selectedMaterials,
    data.materialSource,
    (data.materialKbIds ?? (data.materialKbId === "" ? [] : [data.materialKbId])).join("\u0000"),
    data.materialQuery,
    data.optimizeDirection,
    data.thinking === true,
  ]);
}

/** 改写/检查「进行中」条目（第十二轮需求②③，第十八轮改由模块级任务注册表派生）：
 * 任务已在后台运行、服务端记录尚未落库（成功才落库），先以占位条目出现在历史记录
 * 列表——类型见 task-store.ts 的 OwTask。 */

/**
 * 「历史记录」合并列表条目（2026-10-27 第六轮需求②）：写作会话 + 改写/检查记录，
 * 按时间倒序（新→旧）；写作会话标签带文种名（第十轮需求②）。
 */
type HistoryListItem =
  | { readonly key: string; readonly kind: "write"; readonly label: string; readonly createdAt: string; readonly session: WritingSession }
  | { readonly key: string; readonly kind: "rewrite" | "check"; readonly label: string; readonly createdAt: string; readonly record: WritingRecordSummaryView }
  | { readonly key: string; readonly kind: "pending"; readonly label: string; readonly createdAt: string; readonly pending: OwTask };

/**
 * 成文时间显示格式（2026-11-16 需求①：历史记录每条完成后展示完成日期时间，
 * YYYY-MM-DD HH:mm 本地时区）；无效时间戳返回 undefined。
 */
function formatStamp(iso: string): string | undefined {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 草稿版本中文序数（2026-11-16 版面需求）：稿号 → 第一版/第二版…；支持到九十九。 */
const CN_DIGITS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
function cnVersionLabel(number: number): string {
  if (number <= 0 || !Number.isInteger(number)) return `第 ${number} 版`;
  if (number < 10) return `第${CN_DIGITS[number]}版`;
  const tens = Math.floor(number / 10);
  const ones = number % 10;
  return `第${tens === 1 ? "十" : CN_DIGITS[tens] + "十"}${ones === 0 ? "" : CN_DIGITS[ones]}版`;
}

/** 提纲编辑行：标题 + 每行一个要点。 */
function SectionEditor(props: {
  index: number;
  title: string;
  points: string;
  onTitle: (value: string) => void;
  onPoints: (value: string) => void;
  onRemove: () => void;
}): React.JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <span style={{ ...mutedStyle, whiteSpace: "nowrap" }}>{`第 ${props.index + 1} 节`}</span>
        <input
          style={inputStyle}
          value={props.title}
          placeholder="章节标题"
          onChange={(event) => props.onTitle(event.target.value)}
        />
        <button
          type="button"
          style={{ ...buttonStyle, padding: "4px 8px", fontSize: 12, whiteSpace: "nowrap" }}
          onClick={props.onRemove}
        >
          删除
        </button>
      </div>
      <textarea
        style={{ ...inputStyle, flex: "none", minHeight: 48, resize: "vertical" }}
        value={props.points}
        placeholder={"每行一个要点"}
        onChange={(event) => props.onPoints(event.target.value)}
      />
    </div>
  );
}

/**
 * 主面板：公文写作页 = 类型/主题（受控表单，自动建会话）、提纲、材料引用、
 * 草稿（人工编辑 + 优化）；另设公文改写/公文检查两个子页（各自独立运行面，可并行）。
 */
export function WritingPanel(props: PropsRuntime<"main"> & WritingPanelFace): React.JSX.Element {
  // InjectFace 成员直接展开在 props 上（无 .inject 包装，OCR 面板同款）。
  const { management } = props;
  const [page, setPage] = useState<PageKey>("write");
  const [activeTab, setActiveTab] = useState<PageKey | undefined>("write");
  const [sessions, setSessions] = useState<readonly WritingSession[]>([]);
  const [session, setSession] = useState<WritingSession | undefined>(undefined);
  // 第十轮需求②：表单受控值随选中会话回填（文种/主题显示用户输入的内容）。
  const [formDocType, setFormDocType] = useState(FIRST_DOC_TYPE);
  const [formSubject, setFormSubject] = useState("");
  const [outlines, setOutlines] = useState<readonly Outline[]>([]);
  const [outlineId, setOutlineId] = useState<string | undefined>(undefined);
  const [guide, setGuide] = useState<OutlineGuideView | undefined>(undefined);
  const [sections, setSections] = useState<readonly { title: string; points: string }[]>([]);
  // 需求④：提纲编辑器默认隐藏，经「载入文种骨架/编辑当前提纲」打开，「保存提纲」后收起。
  const [outlineEditing, setOutlineEditing] = useState(false);
  const [drafts, setDrafts] = useState<readonly Draft[]>([]);
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  // 需求⑥：草稿默认只读展示，点「人工编辑」后才进入编辑态。
  const [manualEditing, setManualEditing] = useState(false);
  const [candidates, setCandidates] = useState<readonly KbCitation[] | undefined>(undefined);
  // 2026-11-02：材料引用新增资料库来源（与知识库候选同形，共用选定与绑定链路）。
  const [libraryCandidates, setLibraryCandidates] = useState<readonly KbCitation[] | undefined>(undefined);
  const [materialBases, setMaterialBases] = useState<readonly MaterialBaseView[]>([]);
  // 材料引用来源可用性（2026-11-11）：undefined = 尚未探测；探测后按在场性显示来源。
  const [materialAvailability, setMaterialAvailability] = useState<MaterialsAvailabilityView | undefined>(undefined);
  const [selectedMaterials, setSelectedMaterials] = useState<readonly KbCitation[]>([]);
  // 需求③：材料引用说明（告知模型如何使用材料——引用原文 or 风格仿写）。
  const [materialInstruction, setMaterialInstruction] = useState("");
  /** 仿写说明（2026-11-04 双模式）：作用于 role=imitate 范文材料，随快照实时保存。 */
  const [imitateInstruction, setImitateInstruction] = useState("");
  /** 详细内容（事由，2026-11-04）：主题装不下的完整背景说明，随快照实时保存。 */
  const [subjectDetail, setSubjectDetail] = useState("");
  // 2026-11-02 第九轮：来源/所选库/检索词由面板提升到宿主受控，随输入快照自动保存。
  const [materialSource, setMaterialSource] = useState<MaterialSource>("knowledge");
  // 多库（M2 优化二）：选中的知识库列表，与检索失败的库。
  const [materialKbIds, setMaterialKbIds] = useState<readonly string[]>([]);
  const [materialFailures, setMaterialFailures] = useState<MaterialSearchView["failures"]>([]);
  const [materialQuery, setMaterialQuery] = useState("");
  const [optimizeDirection, setOptimizeDirection] = useState("");
  // 深度思考开关（2026-11-03 耗时优化）：默认关——实测关思考 95s → 21s；随输入快照保存。
  const [thinking, setThinking] = useState(false);
  const [loading, setLoading] = useState(true);
  // 写作页运行面（生成/优化/提纲）独立于改写/检查——三页并行互不阻塞（第十轮需求⑤）。
  // 第十八轮：任务注册表提升为模块级单例（task-store.ts）——切到其他模块（面板
  // 卸载）后运行提示、计时秒数、按钮态与侧栏「进行中」条目全部恢复，任务不中断。
  const allTasks = useSyncExternalStore(owTasksSubscribe, owTasksSnapshot);
  const writeBusyMap = useMemo(() => {
    const map: Record<string, { label: string; startedAt: number; progressText?: string }> = {};
    for (const task of allTasks) {
      if (task.kind === "write" && task.status === "running" && task.sessionId !== undefined) {
        map[task.sessionId] = {
          label: task.label,
          startedAt: task.startedAt,
          ...(task.progressText === undefined ? {} : { progressText: task.progressText }),
        };
      }
    }
    return map;
  }, [allTasks]);
  /** 写作会话的失败态（侧栏「失败」徽标）：只看该会话**最新一次**写作任务——
   * allTasks 按开始时间倒序，首个命中即最新；旧失败记录在新任务成功后视为过期，
   * 不再显示失败徽标/横幅（2026-11-04 修复：成功生成后旧失败提示残留）。 */
  const latestWriteTaskBySession = useMemo(() => {
    const map: Record<string, OwTask> = {};
    for (const task of allTasks) {
      if (task.kind === "write" && task.sessionId !== undefined && map[task.sessionId] === undefined) {
        map[task.sessionId] = task;
      }
    }
    return map;
  }, [allTasks]);
  const writeFailedMap = useMemo(() => {
    const map: Record<string, true> = {};
    for (const [sessionId, task] of Object.entries(latestWriteTaskBySession)) {
      if (task.status === "failed") map[sessionId] = true;
    }
    return map;
  }, [latestWriteTaskBySession]);
  const [error, setError] = useState<PanelError | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // 第六轮需求②：历史记录列表（写作会话 + 改写/检查记录）与点开的记录全量。
  const [records, setRecords] = useState<readonly WritingRecordSummaryView[]>([]);
  const [rewriteRecord, setRewriteRecord] = useState<WritingRecordView | undefined>(undefined);
  const [checkRecord, setCheckRecord] = useState<WritingRecordView | undefined>(undefined);
  // 第六轮需求①：优化方向弹框。
  const [optimizeOpen, setOptimizeOpen] = useState(false);
  // 第七轮需求④：页签空白视图的递增信号（子页据此清空输入与结果展示；运行中自行忽略）。
  const [viewEpoch, setViewEpoch] = useState(0);
  // 第九轮需求⑦：改写/检查记录的选中效果（第十一轮⑤：与写作会话高亮共用「互斥单选」语义）。
  const [activeRecordId, setActiveRecordId] = useState<string | undefined>(undefined);
  // activeRecordId 镜像：refreshRecords 写回前判断用户是否正在查看其他记录（防抢屏）。
  const activeRecordIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    activeRecordIdRef.current = activeRecordId;
  }, [activeRecordId]);
  // 第十一轮②⑤：写作会话条目的高亮独立于 session 视图状态——点页签即清空高亮，
  // 避免页签与历史条目同时出现选中阴影。
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(undefined);
  // 第十轮需求①：两步内联确认（官方沙箱 iframe 拦截 window.confirm——点一次武装，
  // 4 秒内再点执行；用条目 key 区分目标）。
  const [confirmKey, setConfirmKey] = useState<string | undefined>(undefined);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 第八轮需求③：导航纪元——页签/历史记录切换递增，未完成的异步加载写回前校验。
  const navEpoch = useRef(0);
  const alive = useRef(true);
  // 会话最新值镜像：compose/optimize 完成回写时校验用户是否已切走会话（防串页）。
  const sessionRef = useRef<WritingSession | undefined>(undefined);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // 第十七/十八轮：切到其他模块（面板卸载）不中止任何运行中任务（写作/改写/
      // 检查一致）——任务注册表在模块级单例中继续存活；仅清理定时器。
      clearTimeout(confirmTimer.current);
    };
  }, []);

  /** 两步确认武装：首次点击只点亮「确认删除」，4 秒未确认自动复位。 */
  const armConfirm = useCallback((key: string): void => {
    setConfirmKey(key);
    clearTimeout(confirmTimer.current);
    confirmTimer.current = setTimeout(() => setConfirmKey(undefined), 4000);
  }, []);

  /**
   * 写作页运行面（2026-11-02 第十轮改版）：模型生成（compose/optimize）的所有权在
   * 服务端任务表——`writeBusyMap` 从任务投影派生，面板卸载/刷新后按钮态与计时自动
   * 恢复。`prepBusy` 只承担「生成前的会话/提纲准备」与提纲骨架等轻量操作（毫秒级，
   * 不跑模型），不再持有 AbortController，也不再吞掉卸载后的错误。
   */
  const [prepBusy, setPrepBusy] = useState<string | undefined>(undefined);
  const prepStartedAt = useRef(0);

  /** 前置准备（建会话 / 建骨架提纲 / 载入骨架）：不跑模型，失败直接弹窗。 */
  const prepRun = useCallback(async (label: string, action: () => Promise<void>): Promise<void> => {
    prepStartedAt.current = Date.now();
    setPrepBusy(label);
    try {
      await action();
    } catch (cause) {
      if (alive.current) setError(toPanelError(cause));
    } finally {
      if (alive.current) setPrepBusy(undefined);
    }
  }, []);

  /** 「停止」只中止当前选中会话的任务（第十二轮需求①：会话独立互不影响）。 */
  const stopWrite = useCallback((): void => {
    const sessionId = sessionRef.current?.id;
    if (sessionId === undefined) return;
    owTaskAbortWriteSession(sessionId);
  }, []);

  /** 当前选中会话的运行标签与开始时间（派生：跨会话并行时互不占用按钮）。 */
  const writeBusyEntry = session === undefined ? undefined : writeBusyMap[session.id];
  const writeBusy = writeBusyEntry?.label ?? prepBusy;
  const writeBusyStartedAt = writeBusyEntry?.startedAt ?? (prepBusy === undefined ? undefined : prepStartedAt.current);
  const writeBusyProgress = writeBusyEntry?.progressText;

  /** 当前会话失败待重试的写作任务（输入仍在表单与已保存快照里，可一键重试）：
   * 只取该会话最新一次写作任务且为失败态——旧失败在后续成功后不再横幅残留。 */
  const writeFailedEntry = useMemo(() => {
    if (session === undefined) return undefined;
    const latest = latestWriteTaskBySession[session.id];
    return latest !== undefined && latest.status === "failed" ? latest : undefined;
  }, [latestWriteTaskBySession, session]);

  /** 轻量异步操作面（选择会话/删除/刷新等）：不置忙、不可中止、互不取消，只上报错误。 */
  const lightRun = useCallback(async (action: () => Promise<void>): Promise<void> => {
    try {
      await action();
    } catch (cause) {
      if (alive.current) setError(toPanelError(cause));
    }
  }, []);

  // ---- 页面输入快照（2026-11-02 第九轮：用户输入实时保存） -------------------
  // 用户手填内容（文种/主题、提纲编辑草稿、材料引用说明/选定材料/检索条件、优化
  // 方向）按「会话 + 空白页」各存一份：编辑后防抖自动保存，重进模块或点开历史
  // 会话时恢复；点页签仍是全新空白模板（不自动回填上次编辑的会话）。
  const snapshotTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const snapshotPending = useRef<
    { readonly sessionId: string | undefined; readonly data: SessionInputSnapshotViewInput } | undefined
  >(undefined);
  /** 恢复中：暂停自动保存，避免清空/回填的中间态覆盖已存内容（用 ref 同步生效）。 */
  const restoring = useRef(true);
  const restoreSeq = useRef(0);
  /** 最近一次已落盘（或已由恢复写入）的快照键：内容未变不再重复写。 */
  const lastPersisted = useRef<string | undefined>(undefined);
  /** 空白模板输入态（点页签清空时用作「已落盘」基准，不把清空写入空白页快照）。 */
  const blankInputs = useMemo<SessionInputSnapshotViewInput>(
    () => ({
      docType: FIRST_DOC_TYPE,
      subject: "",
      subjectDetail: "",
      outlineEditing: false,
      sections: [],
      materialInstruction: "",
      imitateInstruction: "",
      selectedMaterials: [],
      materialSource: "knowledge",
      materialKbIds: [],
      materialQuery: "",
      optimizeDirection: "",
      thinking: false,
    }),
    [],
  );

  /** 自动保存失败的重试计数（每次编辑重置；最多重试 3 次，避免服务异常时无限轮询）。 */
  const saveRetries = useRef(0);

  /** 立即落盘待保存的输入快照（防抖到期/卸载）；失败只提示并退避重试，不阻断编辑。 */
  const flushInputs = useCallback(async (): Promise<void> => {
    clearTimeout(snapshotTimer.current);
    snapshotTimer.current = undefined;
    const pending = snapshotPending.current;
    snapshotPending.current = undefined;
    if (pending === undefined) return;
    try {
      await management.inputsSave(pending.sessionId, pending.data);
      saveRetries.current = 0;
    } catch {
      if (saveRetries.current < 3) {
        saveRetries.current += 1;
        snapshotPending.current = pending;
        snapshotTimer.current = setTimeout(() => void flushInputs(), 2000 * saveRetries.current);
        return;
      }
      if (alive.current) setNotice("输入未能自动保存，请稍后重试。");
    }
  }, [management]);

  /** 丢弃待保存内容（会话已删除：该会话键不再可写）。 */
  const discardInputs = useCallback((): void => {
    clearTimeout(snapshotTimer.current);
    snapshotTimer.current = undefined;
    snapshotPending.current = undefined;
  }, []);

  /** 覆盖式恢复输入快照：空串/空标题原样保留（编辑器半成品同样是用户输入）。 */
  const applyInputs = useCallback((snapshot: SessionInputSnapshotView): void => {
    setFormDocType(snapshot.docType === "" ? FIRST_DOC_TYPE : snapshot.docType);
    setFormSubject(snapshot.subject);
    setSubjectDetail(snapshot.subjectDetail ?? "");
    setOutlineEditing(snapshot.outlineEditing);
    setSections(snapshot.sections.map((section) => ({ title: section.title, points: section.points })));
    setMaterialInstruction(snapshot.materialInstruction);
    setImitateInstruction(snapshot.imitateInstruction ?? "");
    setSelectedMaterials(snapshot.selectedMaterials);
    setMaterialSource(snapshot.materialSource);
    setMaterialKbIds(
      snapshot.materialKbIds
        ?? (typeof snapshot.materialKbId === "string" && snapshot.materialKbId !== "" ? [snapshot.materialKbId] : []),
    );
    setMaterialQuery(snapshot.materialQuery);
    setOptimizeDirection(snapshot.optimizeDirection);
    setThinking(snapshot.thinking === true);
  }, []);

  /** 读取并恢复指定输入快照（会话或空白页）；恢复期间暂停自动保存。 */
  const restoreInputs = useCallback(
    async (sessionId: string | undefined, epoch: number): Promise<void> => {
      const seq = ++restoreSeq.current;
      restoring.current = true;
      discardInputs();
      try {
        const snapshot = await management.inputsGet(sessionId);
        if (seq !== restoreSeq.current || !alive.current || navEpoch.current !== epoch) return;
        if (snapshot === null) {
          // 该归属尚无快照：当前是清空后的空态，记为基准，避免把空模板写成记录。
          lastPersisted.current = snapshotKey(sessionId, blankInputs);
          return;
        }
        const docType = snapshot.docType === "" ? FIRST_DOC_TYPE : snapshot.docType;
        applyInputs({ ...snapshot, docType });
        lastPersisted.current = snapshotKey(sessionId, { ...snapshot, docType });
      } catch {
        // 读取失败保留当前空态：用户继续输入会重新自动保存，不阻断编辑。
      } finally {
        if (seq === restoreSeq.current) restoring.current = false;
      }
    },
    [applyInputs, blankInputs, discardInputs, management],
  );

  /** 当前编辑态快照（自动保存载荷）。 */
  const inputSnapshot = useMemo<SessionInputSnapshotViewInput>(
    () => ({
      docType: formDocType,
      subject: formSubject,
      subjectDetail,
      outlineEditing,
      sections: sections.map((section) => ({ title: section.title, points: section.points })),
      materialInstruction,
      imitateInstruction,
      selectedMaterials,
      materialSource,
      materialKbIds,
      materialQuery,
      optimizeDirection,
      thinking,
    }),
    [
      formDocType,
      formSubject,
      subjectDetail,
      outlineEditing,
      sections,
      materialInstruction,
      imitateInstruction,
      selectedMaterials,
      materialSource,
      materialKbIds,
      materialQuery,
      optimizeDirection,
      thinking,
    ],
  );

  // 防抖自动保存：任一输入变化 900ms 后写回当前编辑态归属（会话 / 空白页）。
  useEffect(() => {
    if (loading || restoring.current) return;
    const key = snapshotKey(session?.id, inputSnapshot);
    if (key === lastPersisted.current) return;
    lastPersisted.current = key;
    snapshotPending.current = { sessionId: session?.id, data: inputSnapshot };
    clearTimeout(snapshotTimer.current);
    snapshotTimer.current = setTimeout(() => flushInputs(), 900);
  }, [inputSnapshot, session?.id, loading, flushInputs]);

  // 面板卸载（切到其他模块/离开页面）时落盘，未到防抖时间的编辑也不丢。
  useEffect(() => () => {
    void flushInputs();
  }, [flushInputs]);

  /**
   * 读取会话的提纲与草稿头（快照刷新；真源在 Host 存储域）。写回前校验导航纪元。
   * 2026-11-16 修复：会话当前草稿指针必须从服务端**重读**——入参 target 是客户端
   * 旧快照，生成/优化落稿后服务端已把 currentDraftId 绑到新稿，用旧指针会选中旧
   * 版本（生成完成后页面停留在旧稿的 bug 根因）。返回选中草稿供结算提示使用。
   */
  const loadSessionObjects = useCallback(
    async (target: WritingSession): Promise<{ preferred: Draft | undefined; draftList: readonly Draft[] }> => {
      const epoch = navEpoch.current;
      const [outlineList, draftList, sessionList] = await Promise.all([
        management.outlinesList(target.id),
        management.draftsList(target.id),
        management.sessionsList(),
      ]);
      if (!alive.current || navEpoch.current !== epoch) return { preferred: undefined, draftList: [] };
      const fresh = sessionList.find((item) => item.id === target.id) ?? target;
      setOutlines(outlineList);
      setDrafts(draftList);
      const preferredDraft =
        (fresh.currentDraftId ? draftList.find((item) => item.id === fresh.currentDraftId) : undefined) ?? draftList.at(-1);
      setDraft(preferredDraft);
      setOutlineId(outlineList.at(-1)?.id);
      // 2026-11-02 第九轮：不再清空检索候选/已选材料——它们是用户输入，刷新服务端
      // 派生视图（提纲/草稿）不应让用户重选材料。
      return { preferred: preferredDraft, draftList };
    },
    [management],
  );

  /** 启动加载：会话列表（缺省选中最近一份并回填表单）与历史记录列表。轻量、不置忙。 */
  useEffect(() => {
    void lightRun(async () => {
      const list = await management.sessionsList();
      if (!alive.current) return;
      setSessions(list);
      // 第十九轮需求②：进入公文模块默认空白——不自动选中最近会话、不回填表单；
      // 会话经侧栏点选后回填（openSessionItem），与页签空白语义一致。
      const recordList = await management.recordsList();
      if (alive.current) setRecords(recordList);
    }).finally(() => {
      if (!alive.current) return;
      setLoading(false);
      // 2026-11-02 第九轮：进入模块即恢复空白页未完成的输入（上次编辑未保存就离开
      // 页面时，回来继续写而不是重写）。会话内容仍只在点开该会话时恢复。
      void restoreInputs(undefined, navEpoch.current);
    });
    // management 由宿主注入，生命周期内稳定。
  }, [management, loadSessionObjects, lightRun, restoreInputs]);

  /**
   * 会话选定后加载可见知识库（材料引用框选项）：挂载时加载一次即可（可见性按
   * actor 判定，不依赖会话）。此前经 writeRun 会中止进行中的生成（新会话创建后
   * 本 effect 立即触发），导致提纲/材料/草稿永远不显示——教训保留：任何后台
   * 加载禁止走可中止运行面。
   * 2026-11-11：先探测知识库/资料库插件在场性——缺席的来源不加载、UI 隐藏；
   * 两者皆缺时材料引用框只显示安装提示，不再把 unavailable 错误抛给用户。
   */
  useEffect(() => {
    let cancelled = false;
    management
      .materialsAvailability()
      .then((availability) => {
        if (cancelled || !alive.current) return;
        setMaterialAvailability(availability);
        if (!availability.knowledge) return;
        return management
          .materialsBases()
          .then((bases) => {
            if (!cancelled && alive.current) setMaterialBases(bases);
          })
          .catch((cause) => {
            if (!cancelled && alive.current) setError(toPanelError(cause));
          });
      })
      .catch((cause) => {
        if (!cancelled && alive.current) setError(toPanelError(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [management]);

  /**
   * 重置服务端派生视图（新建/删除会话时）：只清提纲/草稿等由服务端派生的展示，
   * 用户手填内容（提纲编辑草稿、材料引用说明、选定材料、检索条件）保留——它们已
   * 随输入快照迁移到新会话，清掉等于让用户重写（2026-11-02 第九轮）。
   */
  const resetWorkspace = (): void => {
    setOutlines([]);
    setDrafts([]);
    setDraft(undefined);
    setOutlineId(undefined);
    setGuide(undefined);
    setManualEditing(false);
    setCandidates(undefined);
    setLibraryCandidates(undefined);
  };

  /**
   * 按受控表单确保存在目标会话（第九轮需求⑨ + 第十轮需求④）：表单主题与当前会话
   * 一致（或为空）→ 沿用当前会话原地操作（历史会话上继续写作不另立新会话）；
   * 主题为空且无会话 → 明确报错；主题被修改 → 创建独立新会话。
   */
  const ensureSession = async (): Promise<WritingSession> => {
    const subject = formSubject.trim();
    if (session !== undefined && (subject === "" || subject === session.subject)) return session;
    if (subject === "") {
      throw new Error("请先填写主题（事由），点「生成初稿」将自动创建独立写作会话。");
    }
    const created = await management.sessionsCreate({ docType: formDocType, subject });
    const list = await management.sessionsList();
    if (!alive.current) return created;
    // 新会话继承当前手填内容：先按旧归属落盘，再切归属（切后自动保存写到新会话键）。
    // 输入被会话接管后空白页回到空模板，否则重进模块会恢复一份「主题在、提纲为空」
    // 的残缺快照。
    await flushInputs();
    restoring.current = false;
    lastPersisted.current = snapshotKey(undefined, blankInputs);
    void management.inputsSave(undefined, blankInputs).catch(() => undefined);
    setSessions(list);
    setSession(created);
    resetWorkspace();
    return created;
  };

  /**
   * 确保目标会话有可用提纲：已有提纲沿用；否则按文种骨架自动保存一份
   * （第九轮需求⑨：填表单 → 生成初稿的一键链路）。
   */
  const ensureOutline = async (target: WritingSession, existing: Outline | undefined): Promise<Outline> => {
    if (existing !== undefined) return existing;
    const skeleton = await management.outlinesGuide(target.id);
    const payload: OutlineSectionInputView[] = skeleton.skeleton
      .map((section) => ({
        title: section.title.trim(),
        points: (section.points ?? []).map((point) => point.trim()).filter((point) => point !== ""),
      }))
      .filter((section) => section.title !== "");
    if (payload.length === 0) {
      throw new Error("该文种暂无骨架结构，请先手动编写并保存提纲。");
    }
    return management.outlinesPropose(target.id, payload);
  };

  /** 删除会话（第十轮需求①：两步内联确认；轻量异步，不阻塞其他页面操作）。 */
  const deleteSession = (target: WritingSession): void => {
    const key = `session-${target.id}`;
    if (confirmKey !== key) {
      armConfirm(key);
      return;
    }
    setConfirmKey(undefined);
    void lightRun(async () => {
      await management.sessionsDelete(target.id);
      const list = await management.sessionsList();
      if (!alive.current) return;
      setSessions(list);
      if (sessionRef.current?.id !== target.id) return;
      // 该会话已归档：待保存内容不能再写入其快照键。
      discardInputs();
      navEpoch.current += 1;
      restoreSeq.current += 1;
      restoring.current = false;
      setSession(undefined);
      setActiveSessionId(undefined);
      setFormDocType(FIRST_DOC_TYPE);
      setFormSubject("");
      setSubjectDetail("");
      resetWorkspace();
    });
  };

  /** 删除改写/检查记录（第九轮需求⑧ + 第十轮需求①：两步确认；删除 = 服务端归档）。 */
  const deleteRecordItem = (target: WritingRecordSummaryView): void => {
    const key = `record-${target.id}`;
    if (confirmKey !== key) {
      armConfirm(key);
      return;
    }
    setConfirmKey(undefined);
    void lightRun(async () => {
      await management.recordsDelete(target.id);
      const recordList = await management.recordsList();
      if (!alive.current) return;
      setRecords(recordList);
      if (activeRecordId === target.id) {
        setActiveRecordId(undefined);
        setRewriteRecord(undefined);
        setCheckRecord(undefined);
      }
    });
  };

  /** 选中写作会话（第十轮需求②④）：表单回填该会话文种与主题；后续操作原地作用于它。 */
  const selectSession = (target: WritingSession): void => {
    navEpoch.current += 1;
    const epoch = navEpoch.current;
    // 切走前先把上一归属（会话/空白页）未落盘的编辑写入，避免切换丢字；落盘完成
    // 后再读目标会话快照（同一会话重选时两者是同一个键，必须串行）。
    restoring.current = true;
    void (async () => {
      await flushInputs();
      await restoreInputs(target.id, epoch);
    })();
    setSession(target);
    setActiveSessionId(target.id);
    setActiveRecordId(undefined);
    setFormDocType(OFFICIAL_DOC_TYPES.find((spec) => spec.key === target.docType)?.key ?? target.docType);
    setFormSubject(target.subject);
    setGuide(undefined);
    setSections([]);
    setOutlineEditing(false);
    setManualEditing(false);
    setOptimizeOpen(false);
    setOptimizeDirection("");
    setCandidates(undefined);
    setLibraryCandidates(undefined);
    setSelectedMaterials([]);
    setMaterialInstruction("");
    setMaterialSource("knowledge");
    setMaterialKbIds([]);
    setMaterialQuery("");
    void lightRun(async () => {
      // 2026-11-16：currentDraftId 从服务端重读（点开时列表里的 target 可能是旧快照，
      // 上次优化的是旧版本时旧指针会选中错版本）。
      const [outlineList, draftList, sessionList] = await Promise.all([
        management.outlinesList(target.id),
        management.draftsList(target.id),
        management.sessionsList(),
      ]);
      if (!alive.current || navEpoch.current !== epoch) return;
      const fresh = sessionList.find((item) => item.id === target.id) ?? target;
      setOutlines(outlineList);
      setDrafts(draftList);
      const preferredDraft =
        (fresh.currentDraftId ? draftList.find((item) => item.id === fresh.currentDraftId) : undefined) ?? draftList.at(-1);
      setDraft(preferredDraft);
      setOutlineId(outlineList.at(-1)?.id);
    });
  };

  /** 载入文种骨架，作为提纲编辑种子（同时打开编辑器）；无会话时按表单自动创建。 */
  const loadGuide = (): void => {
    void prepRun("载入骨架", async () => {
      const target = await ensureSession();
      const nextGuide = await management.outlinesGuide(target.id);
      if (!alive.current) return;
      setGuide(nextGuide);
      setSections(
        nextGuide.skeleton.map((section) => ({
          title: section.title,
          points: (section.points ?? []).join("\n"),
        })),
      );
      setOutlineEditing(true);
    });
  };

  /** 把当前提纲载入编辑器（单一副本：只编辑/保存最新一份；同时打开编辑器）。 */
  const editSelectedOutline = (): void => {
    if (selectedOutline === undefined) return;
    setSections(
      selectedOutline.sections.map((section) => ({
        title: section.title,
        points: section.points.join("\n"),
      })),
    );
    setOutlineEditing(true);
  };

  /** 提纲新增一节（追加空白节；在编辑器内最后一节之后）。 */
  const addSection = (): void => {
    setSections((previous) => [...previous, { title: "", points: "" }]);
  };

  /** 保存提纲（单一副本语义：服务端归档旧提纲；保存成功后收起编辑器——需求④）。 */
  const proposeOutline = (): void => {
    void prepRun("保存提纲", async () => {
      const target = await ensureSession();
      const payload: OutlineSectionInputView[] = sections
        .map((section) => ({
          title: section.title.trim(),
          points: section.points
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== ""),
        }))
        .filter((section) => section.title !== "");
      const outline = await management.outlinesPropose(target.id, payload);
      if (alive.current && sessionRef.current?.id === target.id) {
        await loadSessionObjects(target);
        setOutlineId(outline.id);
        setOutlineEditing(false);
      }
    });
  };

  /**
   * 人工编辑保存（updateDraft 同一业务服务）：错误直接抛出，由 ManualEditPanel
   * 就地展示并保留未保存文本（保存失败不得丢失编辑内容、也不得退出编辑态）。
   */
  const saveDraft = async (draftId: string, expectedRevision: number, content: string): Promise<void> => {
    await management.draftsUpdate(draftId, expectedRevision, content);
    if (session) await loadSessionObjects(session);
  };

  /**
   * 刷新历史记录列表（第六轮需求② + 第十轮需求④ + 第十二轮需求②③）：携带
   * recordId 表示该记录被原地更新或新落库——仅在用户未查看其他记录（或正在查看
   * 该记录）时同步子页记录视图，并行任务完成不互相抢屏；其余情况仅刷新侧栏。
   */
  const refreshRecords = useCallback(
    (recordId?: string): void => {
      void lightRun(async () => {
        const recordList = await management.recordsList();
        if (!alive.current) return;
        setRecords(recordList);
        if (recordId === undefined) return;
        const viewing = activeRecordIdRef.current;
        if (viewing !== undefined && viewing !== recordId) return;
        const epoch = navEpoch.current;
        const full = await management.recordsGet(recordId);
        if (!alive.current || navEpoch.current !== epoch) return;
        if (full.kind === "rewrite") setRewriteRecord(full);
        else setCheckRecord(full);
      });
    },
    [management],
  );

  // 第十九轮需求①（第十轮改版）：绑定服务端任务投影——面板挂载即拉取一次任务列表
  // （重进模块恢复「进行中」/失败任务），任务结算时刷新既有对象：改写/检查刷新记录
  // 列表与结果视图，写作（compose/optimize）刷新当前会话的提纲与草稿。卸载即注销。
  useEffect(() => {
    owTasksBind(management);
    owOnTaskSettled((view) => {
      if (view.kind === "rewrite" || view.kind === "check") {
        refreshRecords(view.resultRecordId);
        return;
      }
      // compose/optimize：compose 落新版本草稿，optimize 落新版本草稿（2026-11-16
      // 需求变更）——结算后按服务端 currentDraftId 自动跳转到最新版，不显示顶部提示。
      const target = sessionRef.current;
      if (target === undefined || view.sessionId !== target.id) return;
      void loadSessionObjects(target).then(() => {
        if (!alive.current) return;
        setManualEditing(false);
        setOptimizeDirection("");
        // 2026-11-17：生成/优化完成后不在顶部显示提示文案（「草稿已生成：第X版。」
        // 与「优化完成：由第X版优化而来。」均由用户要求去除）。
        setNotice(undefined);
      });
    });
    return () => {
      owOnTaskSettled(undefined);
    };
  }, [management, refreshRecords, loadSessionObjects]);

  // 第十二轮需求②③（第十八轮改由模块级任务注册表派生）：改写/检查任务由子页
  // 直接登记进 task-store——侧栏「进行中」条目从 allTasks 派生；完成回执经
  // onResultSaved（refreshRecords）刷新列表与视图，失败/停止仅移除任务（无记录落库）。

  // 第十二轮：记录视图纪元——仅在显式点开历史条目时递增（子页据此回填输入）；
  // 后台任务完成不递增，不覆盖用户正在输入的下一单。
  const [rewriteRecordEpoch, setRewriteRecordEpoch] = useState(0);
  const [checkRecordEpoch, setCheckRecordEpoch] = useState(0);
  // 第十三轮需求②：进行中任务聚焦——点侧栏「进行中」占位条目切页并恢复任务输入快照。
  const focusTaskSeq = useRef(0);
  const [focusRewriteTask, setFocusRewriteTask] = useState<{ id: string; epoch: number } | undefined>(undefined);
  const [focusCheckTask, setFocusCheckTask] = useState<{ id: string; epoch: number } | undefined>(undefined);

  /**
   * 页签点击（第十一轮③：点击任一页签一律进入全新空白模板——重复点当前页签同样
   * 清空，历史内容不残留；第十一轮②⑤：清空页签与历史条目的选中高亮）。公文写作
   * 清空会话与表单；改写/检查的清空经 viewEpoch 通知子页（子页运行中自行忽略，
   * 不中断运行）。运行中的操作不被打断：写回前按导航纪元与会话归属校验。
   */
  const openPage = (key: PageKey): void => {
    setActiveTab(key);
    setPage(key);
    setActiveRecordId(undefined);
    setActiveSessionId(undefined);
    setRewriteRecord(undefined);
    setCheckRecord(undefined);
    if (key === "write") {
      // 切页签前先落盘当前归属的未保存编辑（不丢字），随后按空白模板清空。
      flushInputs();
      navEpoch.current += 1;
      restoreSeq.current += 1;
      restoring.current = false;
      setSession(undefined);
      setFormDocType(FIRST_DOC_TYPE);
      setFormSubject("");
      setSubjectDetail("");
      setOutlines([]);
      setOutlineId(undefined);
      setGuide(undefined);
      setSections([]);
      setOutlineEditing(false);
      setDrafts([]);
      setDraft(undefined);
      setManualEditing(false);
      setCandidates(undefined);
      setLibraryCandidates(undefined);
      setSelectedMaterials([]);
      setMaterialInstruction("");
      setMaterialSource("knowledge");
      setMaterialKbIds([]);
      setMaterialQuery("");
      setOptimizeOpen(false);
      setOptimizeDirection("");
      // 空白模板是显式清空：不把清空写入空白页快照（保护上次未完成的空白页输入，
      // 重进模块时仍可恢复）。
      lastPersisted.current = snapshotKey(undefined, blankInputs);
    }
    setViewEpoch((previous) => previous + 1);
  };

  /**
   * 历史记录条目点开（第十轮需求⑤：任何时刻可点，运行不被打断）：写作会话切写作
   * 页但不点亮页签（第八轮需求①）；改写/检查记录点亮选中效果；异步拉取全量记录
   * 写回前校验纪元。
   */
  const openRecordItem = (item: HistoryListItem): void => {
    setActiveTab(undefined);
    if (item.kind === "write") {
      selectSession(item.session);
      setPage("write");
      return;
    }
    // 第十三轮需求②：进行中占位条目可点开——切到对应功能页并恢复该任务的输入
    // 快照（输入框 + 任务卡同屏），不是只有新建空白页里能看到任务。
    if (item.kind === "pending") {
      setActiveSessionId(undefined);
      setActiveRecordId(undefined);
      // 第十六轮需求①：清空残留的历史记录视图——聚焦运行中任务时不携带上一个
      // 历史会话的结果卡；任务完成由 recordId 回执刷新出真正的结果。
      setRewriteRecord(undefined);
      setCheckRecord(undefined);
      if (item.pending.kind === "rewrite") {
        setPage("rewrite");
        setFocusRewriteTask({ id: item.pending.id, epoch: ++focusTaskSeq.current });
      } else {
        setPage("check");
        setFocusCheckTask({ id: item.pending.id, epoch: ++focusTaskSeq.current });
      }
      return;
    }
    setActiveSessionId(undefined);
    navEpoch.current += 1;
    const epoch = navEpoch.current;
    setActiveRecordId(item.record.id);
    void lightRun(async () => {
      const full = await management.recordsGet(item.record.id);
      if (!alive.current || navEpoch.current !== epoch) return;
      if (full.kind === "rewrite") {
        setRewriteRecord(full);
        setRewriteRecordEpoch((previous) => previous + 1);
        setPage("rewrite");
      } else {
        setCheckRecord(full);
        setCheckRecordEpoch((previous) => previous + 1);
        setPage("check");
      }
    });
  };

  /**
   * 按优化方向重新优化（第六轮需求①「优化」弹框）：前置校验后把模型调用交给
   * 服务端任务（`tasks.start`，kind=optimize）——切页签/切模块/关闭页面都不中断；
   * 结果由轮询回执刷新草稿修订。
   */
  const optimizeCurrent = (): void => {
    if (!draft) return;
    const direction = optimizeDirection.trim();
    const target = session;
    if (target === undefined) return;
    setOptimizeOpen(false);
    setNotice(undefined);
    void owTaskStart({
      kind: "optimize",
      label: "正在优化",
      sessionId: target.id,
      draftId: draft.id,
      expectedRevision: draft.revision,
      direction,
      ...(thinking ? { thinking: true } : {}),
    }).catch((cause) => {
      if (!alive.current) return;
      setError(toPanelError(cause));
      setOptimizeOpen(true);
    });
  };

  /**
   * 引用检索（searchMaterialsAcross 同一业务服务；与 ow_cite 检索候选共用）。
   * 多库（M2 优化二）：一次带上全部选中的库，Host 合并去重后返回；失败库随结果
   * 带回，页面提示「哪些库没查到」，不阻断其余库的候选。
   * 走轻量异步面（不占用可中止写作运行面——后台加载禁止中止进行中的生成）。
   */
  const searchCitations = (kbIds: readonly string[], query: string): Promise<void> =>
    lightRun(async () => {
      const found = await management.citationsSearch(kbIds, query);
      if (!alive.current) return;
      setCandidates(found.citations);
      setMaterialFailures(found.failures);
    });

  /** 资料库材料检索（2026-11-02）：同一业务服务 searchLibraryMaterials，候选与
   * 知识库同为 `KbCitation` 形态，选定后共用绑定与【引用N】编号链路。 */
  const searchLibraryCitations = (query: string): Promise<void> =>
    lightRun(async () => {
      const found = await management.materialsLibrarySearch(query);
      if (alive.current) setLibraryCandidates(found);
    });

  /** 自动检索词：优先会话主题，缺省回退表单主题/提纲各节标题串联。 */
  const autoQuery = (): string => {
    const subject = (session?.subject ?? formSubject).trim();
    if (subject !== "") return subject;
    return (selectedOutline?.sections.map((section) => section.title).filter((title) => title !== "") ?? []).join(" ");
  };

  /**
   * 页面按钮生成初稿（composeDraft 同一业务服务）：第十轮需求④——表单主题与当前
   * 会话一致时原地生成（历史会话上继续写作）；主题被修改或无会话时自动创建独立
   * 会话与骨架提纲。
   *
   * 2026-11-02 第十轮：「建会话/建骨架提纲」是毫秒级前置准备，仍在页面侧完成；
   * 模型生成改为服务端任务（`tasks.start`，kind=compose）——切页签/切模块/关闭
   * 或刷新浏览器都不中断，重进模块由 `tasks.list` 恢复「进行中」与结果。
   */
  const composeDraft = (): void => {
    const instruction = materialInstruction.trim();
    const imitate = imitateInstruction.trim();
    // 详细内容（事由，2026-11-04）：主题装不下的完整背景说明；空 = 不随任务提交。
    const detail = subjectDetail.trim();
    const fromSession = session;
    const citations = selectedMaterials.length > 0 ? selectedMaterials : undefined;
    void prepRun("正在生成", async () => {
      const target = await ensureSession();
      const targetOutline = await ensureOutline(target, target.id === fromSession?.id ? selectedOutline : undefined);
      const view = await owTaskStart({
        kind: "compose",
        label: "正在生成",
        sessionId: target.id,
        outlineId: targetOutline.id,
        ...(citations === undefined ? {} : { citations }),
        ...(instruction === "" ? {} : { materialInstruction: instruction }),
        ...(imitate === "" ? {} : { imitateInstruction: imitate }),
        ...(detail === "" ? {} : { subjectDetail: detail }),
        ...(thinking ? { thinking: true } : {}),
      });
      if (!alive.current) return;
      setOutlineId(targetOutline.id);
      setManualEditing(false);
      // 生成已在服务端排队：立即结束前置忙态，运行提示交给任务投影与 BusyHint。
      setNotice(`已提交生成任务（${view.id.slice(-6)}），可切换到其他页面等待。`);
    });
  };

  const selectedOutline = outlines.find((item) => item.id === outlineId) ?? outlines.at(-1);

  /** 「历史记录」合并列表（第六轮需求② + 第十轮需求②）：写作会话标签带文种名。 */
  const historyItems: readonly HistoryListItem[] = [
    ...sessions.map(
      (item): HistoryListItem => ({
        key: `session-${item.id}`,
        kind: "write",
        label: `[写作] ${OFFICIAL_DOC_TYPES.find((spec) => spec.key === item.docType)?.name ?? item.docType}·${item.subject}`,
        createdAt: item.createdAt,
        session: item,
      }),
    ),
    ...records.map(
      (item): HistoryListItem => ({
        key: `record-${item.id}`,
        kind: item.kind,
        label: `[${item.kind === "rewrite" ? "改写" : "检查"}] ${item.subject}`,
        createdAt: item.createdAt,
        record: item,
      }),
    ),
    // 第十二轮需求②③（第十八轮：从模块级任务注册表派生）：进行中的改写/检查
    // 任务占位条目——面板卸载重进后依然显示，点开恢复聚焦与计时。
    ...allTasks
      .filter((task) => task.kind !== "write")
      .map((task): HistoryListItem => ({
        key: task.id,
        kind: "pending",
        label: `[${task.kind === "rewrite" ? "改写" : "检查"}] ${task.label}`,
        createdAt: new Date(task.startedAt).toISOString(),
        pending: task,
      })),
  ].sort((a, b) => (a.createdAt === b.createdAt ? a.key.localeCompare(b.key) : a.createdAt < b.createdAt ? 1 : -1));

  return (
    <div className="wd-ow">
      <style>{writingCss}</style>
      <aside className="wd-ow-sidebar">
        {/* 第十轮需求⑤：页签随时可点——切换不中断任何页面的运行。 */}
        <div className="wd-ow-tabs">
          {PAGE_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`wd-ow-tab${tab.key === activeTab ? " selected" : ""}`}
              onClick={() => openPage(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="wd-ow-listlabel">历史记录</span>
        <div className="wd-ow-divider" role="separator" />
        <div className="wd-ow-list">
          {historyItems.length === 0 ? (
            <span className="wd-ow-sidehint">暂无历史记录：填写主题生成初稿或完成改写/检查后显示在这里。</span>
          ) : (
            historyItems.map((item) => {
              // 第十一轮②⑤：高亮互斥单选——写作会话看 activeSessionId，记录看
              // activeRecordId；点页签即清空两者。待定条目不参与选中。
              const selected =
                item.kind === "write"
                  ? item.session.id === activeSessionId
                  : item.kind === "pending"
                    ? false
                    : item.record.id === activeRecordId;
              // 第十三轮需求①：三页进行中样式统一——写作会话运行中同样显示
              // 「进行中…」徽标（替换删除按钮，防止误删运行中的会话）。
              const runningWrite = item.kind === "write" && writeBusyMap[item.session.id] !== undefined;
              const failedWrite = item.kind === "write" && writeFailedMap[item.session.id] === true;
              const pendingRunning = item.kind === "pending" && item.pending.status === "running";
              const pendingFailed = item.kind === "pending" && item.pending.status === "failed";
              const showRunning = pendingRunning || runningWrite || pendingFailed || failedWrite;
              const armed = !showRunning && confirmKey === item.key;
              // 2026-11-16 需求①：成文时间——写作会话取 updatedAt（草稿落定时刷新），
              // 改写/检查记录取 createdAt（完成落库时间）；进行中/失败条目不显示，
              // 完成后由记录条目展示完成日期时间。
              const stamp =
                item.kind !== "pending" && !showRunning && !pendingFailed && !failedWrite
                  ? formatStamp(item.kind === "write" ? item.session.updatedAt : item.record.createdAt)
                  : undefined;
              return (
                <div key={item.key} className={`wd-ow-item${selected ? " selected" : ""}`}>
                  <div
                    style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2, cursor: "pointer" }}
                    onClick={() => openRecordItem(item)}
                  >
                    <span
                      style={{
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        color: pendingFailed || failedWrite ? "#c0392b" : showRunning ? "var(--dsw-text-secondary, #667085)" : undefined,
                      }}
                    >
                      {item.label}
                    </span>
                    {stamp !== undefined ? (
                      <span
                        title="成文时间"
                        style={{ fontSize: 11, lineHeight: "18px", color: "var(--dsw-alias-label-tertiary, #a5a5a5)", whiteSpace: "nowrap" }}
                      >
                        {stamp}
                      </span>
                    ) : undefined}
                  </div>
                  {/* 第十二轮需求②③：待定条目无删除按钮——运行中显示「进行中…」，
                      失败显示「失败」徽标（点开可就地重试或放弃）。 */}
                  {pendingFailed || failedWrite ? (
                    <span style={{ flexShrink: 0, fontSize: 12, color: "#c0392b", whiteSpace: "nowrap" }}>失败</span>
                  ) : showRunning ? (
                    <span style={{ flexShrink: 0, fontSize: 12, color: "#1a73e8", whiteSpace: "nowrap" }}>进行中…</span>
                  ) : (
                    <button
                      type="button"
                      style={{
                        flexShrink: 0,
                        border: armed ? "1px solid #c0392b" : "1px solid var(--dsw-alias-border-l2, #e2e4ea)",
                        background: armed ? "#c0392b" : "var(--dsw-alias-bg-base, #ffffff)",
                        color: armed ? "#ffffff" : "#c0392b",
                        cursor: "pointer",
                        fontSize: 12,
                        lineHeight: 1.4,
                        padding: "2px 8px",
                        borderRadius: 6,
                        fontWeight: armed ? 600 : 400,
                      }}
                      title={item.kind === "write" ? "删除会话（归档）" : "删除记录（归档）"}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (item.kind === "write") deleteSession(item.session);
                        else if (item.kind === "rewrite" || item.kind === "check") deleteRecordItem(item.record);
                      }}
                    >
                      {armed ? "确认删除" : "删除"}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>
      <main className="wd-ow-content">
        {/* 第十一轮追加：报错改居中弹窗（置顶横幅会随长结果滚出视口），点遮罩/「知道了」关闭。 */}
        {error ? <ErrorModal error={error} onClose={() => setError(undefined)} /> : undefined}
        {notice ? <span style={mutedStyle}>{notice}</span> : undefined}
        {/* 需求②：三个功能页常挂载（display 切换），切页不卸载组件——生成/改写/检查
            可并行进行，切页不中断、结果不丢失。 */}
        <div style={{ display: page === "write" ? "contents" : "none" }}>
          {loading ? (
            <span style={mutedStyle}>正在加载写作会话…</span>
          ) : (
            <>
              {/* 2026-11-17：不再显示「当前会话：…」提示（用户要求），保留未建会话时的引导。 */}
              <SectionCard
                title="类型与主题"
                hint={session ? undefined : "填写后点「生成初稿」自动创建独立写作会话"}
              >
                <DocTypeSubjectForm
                  docType={formDocType}
                  onDocTypeChange={setFormDocType}
                  subject={formSubject}
                  onSubjectChange={setFormSubject}
                  subjectDetail={subjectDetail}
                  onSubjectDetailChange={setSubjectDetail}
                  disabled={false}
                />
              </SectionCard>
              {/* 第十一轮④：提纲/材料引用/草稿三框常显——未选会话时展示空态，操作
                  （载入骨架/生成初稿）按表单自动创建会话，无需先建会话。 */}
              <>
                {/* 2026-11-17：不再显示「当前提纲（仅保存最新一份）」提示（用户要求）。 */}
                <SectionCard
                  title="提纲"
                  hint={selectedOutline ? undefined : "空——可载入文种骨架开始编写"}
                >
                  {selectedOutline ? (
                    <ol style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
                      {selectedOutline.sections.map((section, index) => (
                        <li key={`${section.title}-${index}`} style={{ fontSize: 12 }}>
                          <span>{section.title}</span>
                          {section.points.length > 0 ? (
                            <span style={mutedStyle}>{`（${section.points.join("；")}）`}</span>
                          ) : undefined}
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <span style={mutedStyle}>会话内由 ow_outline 生成的提纲会出现在这里；也可载入文种骨架手动编写。保存后覆盖旧提纲，仅保留最新一份。</span>
                  )}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" style={secondaryButtonStyle} onClick={loadGuide} disabled={writeBusy !== undefined}>
                      载入文种骨架
                    </button>
                    <button
                      type="button"
                      style={secondaryButtonStyle}
                      onClick={editSelectedOutline}
                      disabled={writeBusy !== undefined || selectedOutline === undefined}
                    >
                      编辑当前提纲
                    </button>
                    {outlineEditing ? (
                      <button
                        type="button"
                        style={buttonStyle}
                        onClick={proposeOutline}
                        disabled={writeBusy !== undefined || sections.every((section) => section.title.trim() === "")}
                      >
                        保存提纲
                      </button>
                      ) : undefined}
                    </div>
                    {/* 需求④：编辑器默认隐藏；「添加一节」位于编辑框内各节之后。 */}
                    {outlineEditing ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {sections.map((section, index) => (
                          <SectionEditor
                            key={index}
                            index={index}
                            title={section.title}
                            points={section.points}
                            onTitle={(title) =>
                              setSections((previous) => previous.map((item, i) => (i === index ? { ...item, title } : item)))
                            }
                            onPoints={(points) =>
                              setSections((previous) => previous.map((item, i) => (i === index ? { ...item, points } : item)))
                            }
                            onRemove={() => setSections((previous) => previous.filter((_, i) => i !== index))}
                          />
                        ))}
                        <button
                          type="button"
                          style={secondaryButtonStyle}
                          onClick={addSection}
                          disabled={writeBusy !== undefined}
                        >
                          添加一节
                        </button>
                      </div>
                    ) : undefined}
                  </SectionCard>
                  <SectionCard
                    title="材料引用"
                    hint={
                      selectedMaterials.length > 0
                        ? `已选 ${selectedMaterials.length} 份材料`
                        : "可选——知识库/资料库均可留空，不一定要引用"
                    }
                  >
                    <MaterialReferencePanel
                      availability={materialAvailability}
                      bases={materialBases}
                      candidates={candidates}
                      libraryCandidates={libraryCandidates}
                      selected={selectedMaterials}
                      disabled={writeBusy !== undefined}
                      autoQuery={autoQuery()}
                      onClearSearch={() => {
                        setMaterialQuery("");
                        setCandidates(undefined);
                        setLibraryCandidates(undefined);
                      }}
                      materialInstruction={materialInstruction}
                      onInstructionChange={setMaterialInstruction}
                      imitateInstruction={imitateInstruction}
                      onImitateInstructionChange={setImitateInstruction}
                      source={materialSource}
                      onSourceChange={setMaterialSource}
                      kbIds={materialKbIds}
                      onKbIdsChange={setMaterialKbIds}
                      failures={materialFailures}
                      query={materialQuery}
                      onQueryChange={setMaterialQuery}
                      onSearch={searchCitations}
                      onLibrarySearch={searchLibraryCitations}
                      onAutoSearch={(pickerKbIds) => searchCitations(pickerKbIds, autoQuery())}
                      onSelectionChange={setSelectedMaterials}
                    />
                  </SectionCard>
                  <SectionCard
                    title="草稿"
                    hint={
                      draft
                        ? `${cnVersionLabel(draft.number)} · 修订 ${draft.revision}${
                            draft.optimizedFrom === undefined ? "" : `（由${cnVersionLabel(draft.optimizedFrom)}优化而来）`
                          }`
                        : "尚未生成"
                    }
                  >
                    {/* 第六轮需求①：提示文案删除；人工编辑/优化按钮仅在生成初稿后可点。
                        第九轮需求④：生成/优化运行中提供「停止」。 */}
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        style={buttonStyle}
                        onClick={composeDraft}
                        disabled={writeBusy !== undefined}
                      >
                        {writeBusy === "正在生成" ? "生成中…" : "生成初稿"}
                      </button>
                      {/* 深度思考开关（2026-11-03）：默认关——关闭思考实测快 3~5 倍；
                          开启更严谨但明显更慢。生成与优化共用。 */}
                      <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={thinking}
                          disabled={writeBusy !== undefined}
                          onChange={(event) => setThinking(event.target.checked)}
                        />
                        深度思考
                      </label>
                      {writeBusyEntry !== undefined ? (
                        <button type="button" style={buttonStyle} onClick={stopWrite}>
                          停止
                        </button>
                      ) : undefined}
                      <button
                        type="button"
                        style={secondaryButtonStyle}
                        disabled={writeBusy !== undefined || draft === undefined}
                        onClick={() => setManualEditing((previous) => !previous)}
                      >
                        {manualEditing ? "完成编辑" : "人工编辑"}
                      </button>
                      <button
                        type="button"
                        style={secondaryButtonStyle}
                        disabled={writeBusy !== undefined || draft === undefined}
                        onClick={() => {
                          setOptimizeDirection("");
                          setOptimizeOpen(true);
                        }}
                      >
                        优化
                      </button>
                    </div>
                    {/* 版面切换（2026-11-16 需求）：生成初稿每次落新版本草稿（存储层
                        本就不覆盖），这里列出会话全部版本（第一版…）供点击切换展示；
                        人工编辑与优化作用于当前选中版本。按钮样式与「人工编辑/优化」
                        一致（同 secondaryButtonStyle），选中态用页签同款底色 + 加粗。 */}
                    {drafts.length > 0 ? (
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        {drafts.map((item) => {
                          const selected = item.id === draft?.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              style={
                                selected
                                  ? {
                                      ...secondaryButtonStyle,
                                      background: "var(--dsw-alias-interactive-bg-selected, var(--dsw-alias-interactive-bg-hover, #eceef1))",
                                      fontWeight: 600,
                                    }
                                  : secondaryButtonStyle
                              }
                              onClick={() => {
                                setDraft(item);
                                setManualEditing(false);
                              }}
                            >
                              {cnVersionLabel(item.number)}
                            </button>
                          );
                        })}
                      </div>
                    ) : undefined}
                    {/* 生成失败不丢输入（2026-11-02 第十轮）：服务端任务保留输入快照与
                        失败原因，表单内容与已保存快照原样在，可就地重试或放弃。 */}
                    {writeFailedEntry === undefined ? undefined : (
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
                        <span style={{ color: "#c0392b", fontSize: 12 }}>
                          {`${writeFailedEntry.label === "正在优化" ? "优化" : "生成"}失败：${writeFailedEntry.errorMessage ?? "未知原因"}`}
                        </span>
                        <span style={mutedStyle}>输入已保留，可一键重试。</span>
                        <div style={{ display: "flex", gap: 8 }}>
                          <button
                            type="button"
                            style={buttonStyle}
                            onClick={() => {
                              void owTaskRetry(writeFailedEntry.id).catch((cause) => setError(toPanelError(cause)));
                            }}
                          >
                            重试
                          </button>
                          <button type="button" style={buttonStyle} onClick={() => owTaskDismiss(writeFailedEntry.id)}>
                            放弃
                          </button>
                        </div>
                      </div>
                    )}
                    {/* 第四轮需求①：去掉草稿空态提示文案。 */}
                    {draft === undefined ? undefined : (
                      <>
                        {/* 需求⑥：默认只读展示正文；点「人工编辑」后才出现编辑框。 */}
                        {manualEditing ? (
                          <ManualEditPanel key={`${draft.id}-${draft.revision}`} draft={draft} onSave={saveDraft} />
                        ) : (
                          /* 第十七轮需求③：草稿右上角复制按钮；OW-11 并排导出按钮。
                             写作页草稿不做规范检查，导出直接依正文生成 docx。 */
                          <div style={{ position: "relative" }}>
                            <div style={{ position: "absolute", top: 6, right: 8, zIndex: 1, display: "flex", gap: 6 }}>
                              <CopyButton text={draft.content} />
                              <ExportButton
                                onExport={() => management.draftsExport(draft.id)}
                                onError={(cause) => setError(toPanelError(cause))}
                              />
                            </div>
                            <div
                              style={{
                                border: "1px solid var(--dsw-alias-border-l2, #e2e4ea)",
                                borderRadius: 8,
                                background: "var(--dsw-alias-bg-layer-1, #fafbfc)",
                                padding: "18px 20px",
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                                font: '15px/2 "FangSong", "仿宋", "FangSong_GB2312", "PingFang SC", serif',
                              }}
                            >
                              {draft.content}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </SectionCard>
              </>
            </>
          )}
          {/* 第九轮需求①：写作页运行中计时提示（正在生成/优化）。 */}
          {writeBusy ? <BusyHint label={writeBusy} startedAt={writeBusyStartedAt} /> : undefined}
          {writeBusy !== undefined ? <ProgressPreview text={writeBusyProgress} /> : undefined}
        </div>
        <div style={{ display: page === "rewrite" ? "contents" : "none" }}>
          <RewritePage
            management={management}
            record={rewriteRecord}
            recordEpoch={rewriteRecordEpoch}
            focusTask={focusRewriteTask}
            resetKey={viewEpoch}
          />
        </div>
        <div style={{ display: page === "check" ? "contents" : "none" }}>
          <CheckPage
            management={management}
            record={checkRecord}
            recordEpoch={checkRecordEpoch}
            focusTask={focusCheckTask}
            resetKey={viewEpoch}
          />
        </div>
      </main>
      {/* 第六轮需求①：优化方向弹框——点「优化」后弹出，填写方向后点「优化」提交；
          服务端结合最新提纲组装提示词，落新修订。 */}
      {optimizeOpen ? (
        <div
          className="wd-ow-modal"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target === event.currentTarget && writeBusy === undefined) setOptimizeOpen(false);
          }}
        >
          <div className="wd-ow-modal-card">
            <h4>优化公文</h4>
            <textarea
              autoFocus
              style={{ ...inputStyle, flex: "none", minHeight: 96, resize: "vertical" }}
              value={optimizeDirection}
              disabled={writeBusy !== undefined}
              placeholder="填写优化方向（例：压缩篇幅、加强数据支撑、语气更正式）"
              onChange={(event) => setOptimizeDirection(event.target.value)}
            />
            <span style={mutedStyle}>{draft ? `将优化当前选中的${cnVersionLabel(draft.number)}（修订 ${draft.revision}）并落为新的草稿版本。` : "将结合最新提纲与优化方向生成新的草稿版本。"}</span>
            <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={thinking}
                disabled={writeBusy !== undefined}
                onChange={(event) => setThinking(event.target.checked)}
              />
              深度思考（更严谨，耗时明显更长）
            </label>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" style={secondaryButtonStyle} disabled={writeBusy !== undefined} onClick={() => setOptimizeOpen(false)}>
                取消
              </button>
              <button
                type="button"
                style={buttonStyle}
                disabled={writeBusy !== undefined || optimizeDirection.trim() === ""}
                onClick={optimizeCurrent}
              >
                {writeBusy === "正在优化" ? "优化中…" : "优化"}
              </button>
            </div>
          </div>
        </div>
      ) : undefined}
    </div>
  );
}
