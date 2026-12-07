/**
 * 草稿前材料引用框（OW-10 页面入口，需求「知识库材料辅助引用」+ 2026-10-27 第三轮
 * 需求③ + 2026-11-02 需求「除知识库外还可引用资料库」）：生成初稿前可选择材料作为
 * 参考资料——来源可切换为「知识库」或「资料库」，两者均可留空（不一定要引用）；
 * 手动输入检索词检索，或按会话主题自动检索。另提供「材料引用说明」输入框，告知
 * 模型如何使用材料（引用原文内容，还是仅仿写风格），随「生成初稿」一并提交。
 * 组件为纯展示 + 回调注入：知识库枚举、两路检索与选定集合都由宿主（WritingPanel）
 * 注入与持有，选定材料随「生成初稿」一并提交（与 ow_cite 引用绑定共用 KbCitation
 * 契约；资料库命中由服务端映射为同一形态）。组件自身 state 仅为来源/检索词等 UI
 * 状态，不持有第二套状态真源。
 */
import { useEffect, useState } from "react";
import type { KbCitation } from "workdsh-contracts/official-writing";
import type { MaterialBaseView, MaterialsAvailabilityView } from "../management.js";
import { inputStyle } from "../ui.js";

/** 引用键（与服务的合并去重同一键形）：documentId|revisionId|chunkId。 */
export const citationKey = (citation: KbCitation): string =>
  `${citation.documentId}|${citation.revisionId}|${citation.chunkId}`;

/** 材料来源（2026-11-02）：知识库（D17）或资料库（P1-06），候选同形、选定共用。 */
export type MaterialSource = "knowledge" | "library";

export interface MaterialReferencePanelProps {
  /**
   * 知识库/资料库插件在场性（2026-11-11 需求；宿主挂载时探测）：
   * undefined = 尚未探测（保持完整 UI）；两者皆缺 → 只显示安装提示；
   * 单缺 → 隐藏对应来源单选并强制可用来源。
   */
  readonly availability?: MaterialsAvailabilityView;
  /** 可见知识库（active；宿主在会话选定后加载）。空表 → 引导文案。 */
  readonly bases: readonly MaterialBaseView[];
  /** 当前库的检索候选（宿主 searchMaterials 结果；undefined = 尚未检索）。 */
  readonly candidates: readonly KbCitation[] | undefined;
  /** 资料库检索候选（宿主 searchLibraryMaterials 结果；undefined = 尚未检索）。 */
  readonly libraryCandidates: readonly KbCitation[] | undefined;
  /** 已选定材料（生成初稿时按序注入与绑定）。 */
  readonly selected: readonly KbCitation[];
  /** 检索中/生成中等宿主忙态（禁用操作）。 */
  readonly disabled: boolean;
  /** 自动检索词（宿主按会话主题、缺省回退提纲标题组装；空 → 禁用自动检索）。 */
  readonly autoQuery: string;
  /** 清空检索内容（2026-11-04 需求）：复位检索词与候选列表。 */
  readonly onClearSearch: () => void;
  /** 材料引用说明（需求③）：告知模型如何使用材料；空 = 未填写。 */
  readonly materialInstruction: string;
  /** 材料引用说明变更（宿主持有该状态，跨检索/跨会话保留）。 */
  readonly onInstructionChange: (value: string) => void;
  /** 仿写说明（2026-11-04 双模式）：作用于 role=imitate 范文材料；空 = 用默认指令。 */
  readonly imitateInstruction: string;
  readonly onImitateInstructionChange: (value: string) => void;
  /** 来源（2026-11-02 第九轮：提升为受控，纳入页面输入快照自动保存）。 */
  readonly source: MaterialSource;
  readonly onSourceChange: (source: MaterialSource) => void;
  /**
   * 所选知识库（M2 优化二：多选；空数组 = 不引用知识库）。
   *
   * 旧单选下拉换成勾选列表：可同时选多个库，检索结果由 Host 合并去重。
   */
  readonly kbIds: readonly string[];
  readonly onKbIdsChange: (kbIds: readonly string[]) => void;
  /** 本次检索失败的库：页面明确提示「哪些库没查到」，不阻断其余库。 */
  readonly failures?: readonly { readonly kbId: string; readonly title?: string; readonly code: string; readonly message: string }[];
  /** 手动检索词（受控：切换会话/重进模块时按快照恢复）。 */
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  /** 检索回调（宿主绑定 searchMaterialsAcross 同一业务服务）。 */
  readonly onSearch: (kbIds: readonly string[], query: string) => Promise<void>;
  /** 自动检索回调（宿主以组装好的自动检索词发起）。 */
  readonly onAutoSearch: (kbIds: readonly string[]) => Promise<void>;
  /** 资料库检索回调（宿主绑定 searchLibraryMaterials 同一业务服务）。 */
  readonly onLibrarySearch: (query: string) => Promise<void>;
  /** 选定集合变更（宿主持有选定状态，跨检索保留）。 */
  readonly onSelectionChange: (selected: readonly KbCitation[]) => void;
}

/** 提取可读错误文案：领域错误直接用 message，其他错误统一兜底文案。 */
function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message) return cause.message;
  return "检索失败，请稍后重试。";
}

/** 面板浅色局部样式（与 OCR/知识库页一致的浅色基调）。 */
const styles = {
  row: { display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" } as const,
  select: { flex: "1 1 220px", minWidth: 0, boxSizing: "border-box", padding: "6px 8px", borderRadius: 6, border: "1px solid #d0d5dd", background: "#ffffff", color: "#1f2329", fontSize: 13 } as const,
  input: { flex: "1 1 180px", minWidth: 0, boxSizing: "border-box", padding: "6px 8px", borderRadius: 6, border: "1px solid #d0d5dd", background: "#ffffff", color: "#1f2329", fontSize: 13 } as const,
  muted: { color: "#667085", fontSize: 12 } as const,
  candidate: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: "6px 8px",
    borderRadius: 6,
    border: "1px solid #e4e7ec",
    background: "#fafbfc",
  } as const,
  candidateHead: { display: "flex", gap: 8, alignItems: "center" } as const,
  name: { fontSize: 12, fontWeight: 600, color: "#1f2329" } as const,
  score: { fontSize: 11, color: "#667085" } as const,
  excerpt: {
    fontSize: 12,
    color: "#475467",
    lineHeight: 1.5,
    margin: 0,
    wordBreak: "break-word",
    // 2026-11-04 方案 B：资料库候选摘要为「文档前几行」（含换行），保留换行展示。
    whiteSpace: "pre-wrap",
  } as const,
  selectedChip: { fontSize: 11, padding: "1px 8px", borderRadius: 8, background: "#eef4ff", border: "1px solid #c7d7fe", color: "#1d4ed8" } as const,
  // 摘要展开/收起（2026-11-04 需求）：轻链样式，不抢勾选焦点。
  expand: { alignSelf: "flex-start", fontSize: 12, color: "#1d4ed8", cursor: "pointer", userSelect: "none" } as const,
  selectedRow: { display: "flex", gap: 6, alignItems: "center", minWidth: 0 } as const,
  roleName: { flex: "1 1 auto", minWidth: 0, fontSize: 12, color: "#1f2329", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const,
  roleChip: { fontSize: 11, padding: "1px 8px", borderRadius: 8, border: "1px solid #d0d5dd", background: "#ffffff", color: "#667085", cursor: "pointer", whiteSpace: "nowrap" } as const,
  roleChipActive: { fontSize: 11, padding: "1px 8px", borderRadius: 8, border: "1px solid #c7d7fe", background: "#eef4ff", color: "#1d4ed8", cursor: "pointer", whiteSpace: "nowrap" } as const,
  clear: { fontSize: 12, padding: "2px 8px", borderRadius: 6, border: "1px solid #d0d5dd", background: "#ffffff", color: "#344054", cursor: "pointer" } as const,
  error: { margin: 0, fontSize: 12, color: "#c0392b" } as const,
};

export function MaterialReferencePanel(props: MaterialReferencePanelProps): React.JSX.Element {
  // 检索中/错误提示是纯 UI 瞬态，不随会话保存（来源/库/检索词由宿主受控持有）。
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  // 2026-11-04 需求：候选摘要默认只展示前 4 行，点「展开」看全部、再点收起（纯 UI 瞬态）。
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(new Set());

  // 会话切换（自动检索词变化）时清空错误提示（检索词由快照恢复，不在这里清）。
  useEffect(() => {
    setError("");
  }, [props.autoQuery]);

  const source = props.source;
  const kbIds = props.kbIds;
  const query = props.query;

  const selectedKeys = new Set(props.selected.map(citationKey));
  const toggle = (citation: KbCitation): void => {
    const key = citationKey(citation);
    if (selectedKeys.has(key)) {
      props.onSelectionChange(props.selected.filter((item) => citationKey(item) !== key));
    } else {
      props.onSelectionChange([...props.selected, citation]);
    }
  };

  const run = async (action: () => Promise<void>): Promise<void> => {
    setRunning(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setRunning(false);
    }
  };

  const fromLibrary = source === "library";
  // 来源可用性（2026-11-11）：undefined = 未探测（保持完整 UI）；否则按在场性隐藏。
  const availability = props.availability;
  const knowledgeAvailable = availability === undefined || availability.knowledge;
  const libraryAvailable = availability === undefined || availability.library;
  const bothAbsent = availability !== undefined && !availability.knowledge && !availability.library;
  // 被隐藏来源若是当前选中来源，强制切到可用来源（不持第二套状态，回调宿主改受控值）。
  useEffect(() => {
    if (availability === undefined) return;
    if (!availability.knowledge && source === "knowledge") props.onSourceChange("library");
    if (!availability.library && source === "library") props.onSourceChange("knowledge");
    // source 只影响切换方向判定；onSourceChange 为宿主稳定回调。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availability, source]);
  // 资料库来源不需要选库：检索词非空即可检索。
  const canSearch =
    !props.disabled && !running && query.trim() !== "" && (fromLibrary || kbIds.length > 0);
  const canAuto = !props.disabled && !running && props.autoQuery.trim() !== "" && (fromLibrary || kbIds.length > 0);
  // 当前来源的候选：未检索（undefined）与空结果（[]）语义不同，分别呈现。
  const activeCandidates = fromLibrary ? props.libraryCandidates : props.candidates;
  const search = (): Promise<void> =>
    fromLibrary ? props.onLibrarySearch(query.trim()) : props.onSearch(kbIds, query.trim());
  const autoSearch = (): Promise<void> =>
    fromLibrary ? props.onLibrarySearch(props.autoQuery.trim()) : props.onAutoSearch(kbIds);

  if (bothAbsent) {
    // 两者皆缺：只提示安装，隐藏全部检索/选定/说明 UI（需求原文）。
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <span style={styles.muted}>
          材料引用需要「知识库」或「资料库」插件提供材料来源，当前环境两者均未安装。请先在插件管理中安装并启用知识库或资料库插件，再回到这里引用材料。
        </span>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <span style={styles.muted}>
        生成初稿前可选择知识库或资料库材料作为参考资料（可留空，不一定要引用）：手动检索，或按主题「自动检索」。选定材料将注入生成并作为草稿引用。
      </span>
      <div style={{ ...styles.row, gap: 12 }}>
        {knowledgeAvailable ? (
          <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12, color: "#344054" }}>
            <input
              type="radio"
              name="material-source"
              checked={!fromLibrary}
              disabled={props.disabled || running}
              onChange={() => props.onSourceChange("knowledge")}
            />
            知识库
          </label>
        ) : undefined}
        {libraryAvailable ? (
          <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12, color: "#344054" }}>
            <input
              type="radio"
              name="material-source"
              checked={fromLibrary}
              disabled={props.disabled || running}
              onChange={() => props.onSourceChange("library")}
            />
            资料库
          </label>
        ) : undefined}
        <span style={styles.muted}>
          {fromLibrary
            ? "检索当前账号可见的资料库文档（按标题与正文命中）。"
            : "检索所选知识库的切片材料。"}
        </span>
      </div>
      {!fromLibrary && props.bases.length === 0 ? (
        <span style={styles.muted}>
          暂无可用知识库：可在知识库页面创建后回到这里选择材料
          {libraryAvailable ? "；也可切换到「资料库」引用已有文档" : ""}。
        </span>
      ) : (
        <div style={styles.row}>
          {fromLibrary ? undefined : (
            <div style={{ flex: "1 1 100%", display: "flex", flexDirection: "column", gap: 4 }} aria-label="选择知识库">
              <div style={{ ...styles.row, gap: 8 }}>
                <span style={styles.muted}>从哪些库检索（可多选，已选 {kbIds.length} 个）</span>
                <button
                  type="button"
                  style={styles.clear}
                  disabled={props.disabled || running}
                  onClick={() => props.onKbIdsChange(props.bases.map((base) => base.id))}
                >
                  全选
                </button>
                <button
                  type="button"
                  style={styles.clear}
                  disabled={props.disabled || running || kbIds.length === 0}
                  onClick={() => props.onKbIdsChange([])}
                >
                  清空
                </button>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {props.bases.map((base) => {
                  const checked = kbIds.includes(base.id);
                  return (
                    <label
                      key={base.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "2px 8px",
                        borderRadius: 8,
                        border: `1px solid ${checked ? "#c7d7fe" : "#d0d5dd"}`,
                        background: checked ? "#eef4ff" : "#ffffff",
                        color: checked ? "#1d4ed8" : "#344054",
                        fontSize: 12,
                        cursor: props.disabled || running ? "not-allowed" : "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={props.disabled || running}
                        onChange={(event) =>
                          props.onKbIdsChange(
                            event.target.checked
                              ? [...kbIds, base.id]
                              : kbIds.filter((id) => id !== base.id),
                          )
                        }
                      />
                      {base.title}（{base.documentCount} 篇）
                    </label>
                  );
                })}
              </div>
              {(props.failures ?? []).length === 0 ? undefined : (
                <p style={styles.error}>
                  {(props.failures ?? [])
                    .map((failure) => `${failure.title ?? failure.kbId}：${failure.message}`)
                    .join("；")}
                  （其余库的候选已正常返回）
                </p>
              )}
            </div>
          )}
          <input
            style={styles.input}
            value={query}
            placeholder="检索词（留空可用自动检索）"
            disabled={props.disabled || running || (!fromLibrary && kbIds.length === 0)}
            onChange={(event) => props.onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canSearch) void run(search);
            }}
          />
          <button
            type="button"
            style={{ ...styles.clear, padding: "6px 12px" }}
            disabled={!canSearch}
            onClick={() => void run(search)}
          >
            {running ? "检索中…" : "检索材料"}
          </button>
          <button
            type="button"
            style={{ ...styles.clear, padding: "6px 12px" }}
            disabled={!canAuto}
            onClick={() => void run(autoSearch)}
          >
            自动检索
          </button>
          {/* 2026-11-04 需求：清空检索内容——检索词与候选列表一并复位（宿主持有状态）。 */}
          <button
            type="button"
            style={{ ...styles.clear, padding: "6px 12px" }}
            disabled={props.disabled || running || (query === "" && activeCandidates === undefined)}
            onClick={props.onClearSearch}
          >
            清空
          </button>
        </div>
      )}
      {error !== "" ? <p role="alert" style={styles.error}>{error}</p> : null}
      {activeCandidates !== undefined && activeCandidates.length === 0 ? (
        <span style={styles.muted}>
          {fromLibrary
            ? "资料库未检索到相关文档，可调整检索词后重试（仅检索已就绪且未停用的资料）。"
            : "未检索到相关材料，可调整检索词后重试。"}
        </span>
      ) : undefined}
      {activeCandidates === undefined ? undefined : (
        // 候选列表（2026-11-04 需求）：默认可视高度约 5 条，超出部分容器内滚动，不再整页撑长。
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            maxHeight: 430,
            overflowY: "auto",
            padding: 2,
          }}
          aria-label="材料候选列表"
        >
          {(activeCandidates ?? []).map((citation) => {
            const key = citationKey(citation);
            const picked = selectedKeys.has(key);
            // 摘要折叠（2026-11-04 需求）：默认前 4 行；超过 4 行显示「展开/收起」。
            const lines = citation.excerpt.split(/\r?\n/);
            const collapsed = lines.length > 4 && !expandedKeys.has(key);
            const shown = collapsed ? lines.slice(0, 4).join("\n") : citation.excerpt;
            const toggleExpand = (event: React.MouseEvent): void => {
              // 阻止冒泡到 label（否则会切换勾选框）。
              event.preventDefault();
              event.stopPropagation();
              setExpandedKeys((previous) => {
                const next = new Set(previous);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              });
            };
            return (
              <label key={key} style={{ ...styles.candidate, cursor: "pointer", borderColor: picked ? "#c7d7fe" : "#e4e7ec" }}>
                <div style={styles.candidateHead}>
                  <input type="checkbox" checked={picked} disabled={props.disabled} onChange={() => toggle(citation)} />
                  <span style={styles.name}>{citation.name}</span>
                  {citation.location !== undefined ? <span style={styles.muted}>{citation.location}</span> : undefined}
                  <span style={styles.score}>{`相关度 ${citation.score.toFixed(2)}`}</span>
                  {picked ? <span style={styles.selectedChip}>已选</span> : undefined}
                </div>
                <p style={styles.excerpt}>{shown}</p>
                {lines.length > 4 ? (
                  <span
                    role="button"
                    tabIndex={0}
                    style={styles.expand}
                    onClick={toggleExpand}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") toggleExpand(event as unknown as React.MouseEvent);
                    }}
                  >
                    {collapsed ? `展开全部 ${lines.length} 行` : "收起"}
                  </span>
                ) : undefined}
              </label>
            );
          })}
        </div>
      )}
      {props.selected.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={styles.row}>
            <span style={styles.muted}>{`已选 ${props.selected.length} 份材料（按选择顺序编号引用；可逐份切换 引用/仿写）`}</span>
            <button type="button" style={styles.clear} disabled={props.disabled} onClick={() => props.onSelectionChange([])}>
              清空选择
            </button>
          </div>
          {props.selected.map((citation) => {
            const key = citationKey(citation);
            const imitate = citation.role === "imitate";
            const setRole = (role: "cite" | "imitate"): void => {
              props.onSelectionChange(
                props.selected.map((item) => (citationKey(item) === key ? { ...item, role } : item)),
              );
            };
            return (
              <div key={key} style={styles.selectedRow}>
                <span style={styles.roleName}>{citation.name}</span>
                <button type="button" style={imitate ? styles.roleChip : styles.roleChipActive} disabled={props.disabled} onClick={() => setRole("cite")}>
                  引用
                </button>
                <button type="button" style={imitate ? styles.roleChipActive : styles.roleChip} disabled={props.disabled} onClick={() => setRole("imitate")}>
                  仿写
                </button>
                <button
                  type="button"
                  style={styles.clear}
                  disabled={props.disabled}
                  onClick={() => props.onSelectionChange(props.selected.filter((item) => citationKey(item) !== key))}
                >
                  移除
                </button>
              </div>
            );
          })}
        </div>
      ) : undefined}
      {/* 需求③ + 双模式（2026-11-04）：引用/仿写两种模式各有独立说明，随输入快照实时保存。 */}
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={styles.muted}>引用说明（作用于「引用」材料，可选）：留空使用默认——优先引用材料原文数据并把来源信息自然融入正文；正文不出现【引用N】等引用标记。</span>
        <textarea
          style={{ ...inputStyle, flex: "none", minHeight: 48, resize: "vertical", fontSize: 13 }}
          value={props.materialInstruction}
          disabled={props.disabled}
          placeholder="例：仅引用与本月工作相关的数据，其余数据不要使用。"
          onChange={(event) => props.onInstructionChange(event.target.value)}
        />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={styles.muted}>仿写说明（作用于「仿写」范文，可选）：留空使用默认——只仿结构骨架、标题层级、开头结尾、数字与套话表述习惯，禁止沿用范文数据。</span>
        <textarea
          style={{ ...inputStyle, flex: "none", minHeight: 48, resize: "vertical", fontSize: 13 }}
          value={props.imitateInstruction}
          disabled={props.disabled}
          placeholder="例：严格按范文的三段式结构成文，各节标题格式与范文保持一致。"
          onChange={(event) => props.onImitateInstructionChange(event.target.value)}
        />
      </label>
    </div>
  );
}
