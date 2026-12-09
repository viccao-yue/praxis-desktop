/**
 * 面板共享 UI（2026-10-27 三页面改版 + 第三轮样式对齐）：色彩全部跟随官方
 * `--dsw-alias-*` 语义令牌（OCR/知识库页同款），浅色值兜底；按钮/输入框基调
 * 与 OCR 面板一致（描边中性按钮，不再使用蓝色实心主按钮）。公文写作/公文改写/
 * 公文检查三页共用同一组样式与错误呈现，不另起视觉风格（UI-DESIGN 第 2/3 节）。
 */
import { useCallback, useEffect, useRef, useState } from "react";

// 浅色基调（与 OCR/知识库页面一致）：平台令牌存在时跟随令牌，否则落浅色兜底。
export const COLOR_TEXT = "var(--dsw-alias-label-primary, #1f2329)";
export const COLOR_MUTED = "var(--dsw-alias-label-tertiary, #667085)";
export const COLOR_CANVAS = "var(--dsw-alias-bg-base, #ffffff)";
export const COLOR_CARD = "var(--dsw-alias-bg-layer-1, #f5f6f8)";
export const COLOR_FIELD = "var(--dsw-alias-bg-layer-1, #ffffff)";
export const COLOR_BORDER = "var(--dsw-alias-border-l2, #e2e4ea)";
export const COLOR_HOVER = "var(--dsw-alias-interactive-bg-hover, #eceef1)";
export const COLOR_ACCENT = "#2563eb";
export const COLOR_OK = "#188038";

export const cardStyle: React.CSSProperties = {
  border: `1px solid ${COLOR_BORDER}`,
  borderRadius: 10,
  padding: 16,
  background: COLOR_CANVAS,
  boxShadow: "0 1px 3px rgba(16, 24, 40, 0.05)",
  display: "flex",
  flexDirection: "column",
  gap: 10,
};

export const sectionTitleStyle: React.CSSProperties = {
  margin: 0,
  fontSize: 14,
  fontWeight: 600,
  display: "flex",
  alignItems: "center",
  gap: 8,
};

/** 分区标题左侧的强调条（第五轮需求③：提升视觉层级，小面积主题色）。 */
export const titleAccentStyle: React.CSSProperties = {
  width: 3,
  height: 14,
  borderRadius: 2,
  background: COLOR_ACCENT,
  flexShrink: 0,
};

export const mutedStyle: React.CSSProperties = {
  color: COLOR_MUTED,
  fontSize: 12,
};

/** 按钮基调与 OCR 面板一致（.wd-ocr-actions button）：描边 + layer-2 底、中性色。 */
export const buttonStyle: React.CSSProperties = {
  alignSelf: "flex-start",
  padding: "7px 13px",
  borderRadius: 7,
  border: `1px solid ${COLOR_BORDER}`,
  cursor: "pointer",
  fontSize: 13,
  background: "var(--dsw-alias-bg-layer-2, #ffffff)",
  color: "inherit",
};

export const secondaryButtonStyle: React.CSSProperties = {
  alignSelf: "flex-start",
  padding: "7px 13px",
  borderRadius: 7,
  cursor: "pointer",
  fontSize: 13,
  border: `1px solid ${COLOR_BORDER}`,
  background: "var(--dsw-alias-bg-layer-2, #ffffff)",
  color: "inherit",
};

export const inputStyle: React.CSSProperties = {
  flex: "1 1 160px",
  minWidth: 0,
  boxSizing: "border-box",
  padding: "7px 10px",
  borderRadius: 7,
  border: `1px solid ${COLOR_BORDER}`,
  background: COLOR_FIELD,
  color: "inherit",
  font: "inherit",
  fontSize: 13,
};

export const errorStyle: React.CSSProperties = {
  border: "1px solid #f2c1c1",
  background: "#fdf0ef",
  color: "#c0392b",
  borderRadius: 8,
  padding: "8px 10px",
  fontSize: 12,
  whiteSpace: "pre-wrap",
  display: "flex",
  flexDirection: "column",
  gap: 4,
};

/** 领域错误的结构化明细（如冲突修订号、知识库检索码），消息不足以表达。 */
export const errorDetailStyle: React.CSSProperties = {
  ...mutedStyle,
  fontSize: 11,
  wordBreak: "break-word",
};

/** 面板错误：message 给人读，detail 承载领域错误的 `details`（无内容时不显示）。 */
export interface PanelError {
  readonly message: string;
  readonly detail?: string;
}

export const formatDetails = (details: unknown): string | undefined => {
  if (details === null || typeof details !== "object" || Array.isArray(details)) return undefined;
  const entries = Object.entries(details as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  return entries
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" · ");
};

export const toPanelError = (cause: unknown): PanelError => {
  if (cause instanceof Error) {
    return { message: cause.message, detail: formatDetails((cause as { details?: unknown }).details) };
  }
  return { message: String(cause) };
};

export const severityColor = (severity: string): string => {
  if (severity === "error" || severity === "P0") return "#c0392b";
  if (severity === "warn" || severity === "P1") return "#b45309";
  return COLOR_MUTED;
};

export function SectionCard(props: {
  title: string;
  hint?: string;
  /** 标题行右侧操作区（OW-11 导出按钮）；不传则不占位。 */
  actions?: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <section style={cardStyle}>
      <h3 style={sectionTitleStyle}>
        <span aria-hidden style={titleAccentStyle} />
        {props.title}
        {props.hint ? <span style={{ ...mutedStyle, fontWeight: 400 }}>{props.hint}</span> : undefined}
        {props.actions ? <span style={{ marginLeft: "auto" }}>{props.actions}</span> : undefined}
      </h3>
      {props.children}
    </section>
  );
}

/** 错误横幅（各页面自持 runner 的错误呈现；与全局横幅同款样式）。 */
export function ErrorBanner(props: { readonly error: PanelError }): React.JSX.Element {
  return (
    <div style={errorStyle} role="alert">
      <span>{props.error.message}</span>
      {props.error.detail ? <span style={errorDetailStyle}>{props.error.detail}</span> : undefined}
    </div>
  );
}

/**
 * 错误弹窗（2026-10-27 第十一轮追加需求）：模型生成/改写/检查失败时居中弹窗呈现，
 * 替代置顶横幅——生成结果区可能很长，横幅滚动出视口后用户看不到失败原因。
 * 复用 .wd-ow-modal 系列样式（优化弹框同款），点遮罩或「知道了」关闭。
 */
export function ErrorModal(props: { readonly error: PanelError; readonly onClose: () => void }): React.JSX.Element {
  return (
    <div className="wd-ow-modal" role="alertdialog" aria-modal onClick={props.onClose}>
      <div className="wd-ow-modal-card" onClick={(event) => event.stopPropagation()}>
        <h4>操作失败</h4>
        <div style={errorStyle} role="alert">
          <span>{props.error.message}</span>
          {props.error.detail ? <span style={errorDetailStyle}>{props.error.detail}</span> : undefined}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" style={buttonStyle} onClick={props.onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 运行中计时提示（2026-10-27 第四轮需求③）：模型生成为分钟级耗时，静态「检查中…」
 * 无法区分「进行中」与「卡死」；实时用时计数给用户明确的进行中反馈。
 */
/** 忙碌提示（第十五轮修正）：计时基于任务真实开始时间戳（startedAt）——聚焦切换、
 * 页面切换导致的重挂不重置秒数；任务结束后本组件卸载（停止计时），由完成提示接棒。
 * 未传 startedAt 时退化为挂载起自增（兼容旧调用）。 */
export function BusyHint(props: { readonly label: string; readonly startedAt?: number }): React.JSX.Element {
  const startedAt = props.startedAt;
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (startedAt === undefined) return;
    const tick = (): void => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [startedAt]);
  return <span style={mutedStyle}>{`${props.label}…（已用时 ${seconds} 秒）`}</span>;
}

/**
 * 流式进度预览（2026-11-03 流式显示，2026-11-03 第二轮）：运行中任务的部分正文
 * 实时预览。只展示尾部（服务端已截断到 4000 字），滚动跟随最新输出；纯展示、
 * 不参与编辑/导出——正式结果仍以任务成功后的落库内容为准。text 为空不渲染。
 */
export function ProgressPreview(props: { readonly text?: string }): React.JSX.Element | undefined {
  const text = props.text ?? "";
  if (text === "") return undefined;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={mutedStyle}>{`正在生成…（已出 ${text.length} 字预览）`}</span>
      <div
        style={{
          ...inputStyle,
          minHeight: 72,
          maxHeight: 160,
          overflowY: "auto",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontSize: 12,
          color: "inherit",
        }}
      >
        {text}
      </div>
    </div>
  );
}

/** 判定一次失败是否为用户主动停止（停止按钮 abort / 页面卸载），不当作错误呈现。 */
export const isAbortError = (cause: unknown): boolean =>
  cause instanceof DOMException
    ? cause.name === "AbortError"
    : cause instanceof Error && (cause.name === "AbortError" || /aborted|abort/i.test(cause.message));

/** 复制文本（http 非 localhost 源无 navigator.clipboard，textarea + execCommand 兜底）。 */
async function copyText(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard !== undefined && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.appendChild(helper);
  helper.select();
  try {
    document.execCommand("copy");
  } finally {
    document.body.removeChild(helper);
  }
}

/** 复制按钮（2026-10-27 第九轮需求②）：点击复制目标文本，短暂显示「已复制」反馈。 */
export function CopyButton(props: { readonly text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      style={{ ...buttonStyle, padding: "4px 10px", fontSize: 12 }}
      onClick={() => {
        void copyText(props.text).then(() => {
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1600);
        });
      }}
    >
      {copied ? "已复制" : "复制"}
    </button>
  );
}

/** 导出回执的最小形状（与 `WritingDocumentExportView` 结构一致，此处不引入桥模块）。 */
export interface ExportPayload {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: string;
}

/** base64 → 字节（`atob` 逐字节填充；同资料库页面 `decodeBase64`）。 */
const decodeBase64 = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

/**
 * 导出按钮（OW-11 三页导出）：Host 侧生成 docx 字节（office `renderDocx`），
 * 页面只做 Blob 直下——不在浏览器生成 OOXML，也不落工作副本。
 */
export function ExportButton(props: {
  readonly label?: string;
  readonly onExport: () => Promise<ExportPayload>;
  readonly onError?: (cause: unknown) => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      style={{ ...buttonStyle, padding: "4px 10px", fontSize: 12 }}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void props
          .onExport()
          .then((payload) => {
            const url = URL.createObjectURL(new Blob([decodeBase64(payload.bytes)], { type: payload.mimeType }));
            const link = document.createElement("a");
            link.href = url;
            link.download = payload.fileName;
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
          })
          .catch((cause) => props.onError?.(cause))
          .finally(() => setBusy(false));
      }}
    >
      {busy ? "导出中…" : (props.label ?? "导出")}
    </button>
  );
}

/**
 * 结果正文卡（2026-10-27 第九轮需求②③）：与草稿展示框同款视觉（仿宋 15px/2、
 * 描边圆角卡），右上角复制按钮；不再用灰底 textarea 呈现改写/审读结果。
 */
export function ResultBody(props: {
  readonly text: string;
  readonly minHeight?: number;
  readonly actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div style={{ position: "relative" }}>
      <div style={{ position: "absolute", top: 6, right: 8, zIndex: 1, display: "flex", gap: 6 }}>{props.actions}</div>
      <div
        style={{
          border: "1px solid var(--dsw-alias-border-l2, #e2e4ea)",
          borderRadius: 8,
          background: "var(--dsw-alias-bg-layer-1, #fafbfc)",
          padding: "18px 20px",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          font: '15px/2 "FangSong", "仿宋", "FangSong_GB2312", "PingFang SC", serif',
          minHeight: props.minHeight,
        }}
      >
        {props.text}
      </div>
    </div>
  );
}

/**
 * 模型审读正文渲染（2026-10-27 第九轮需求③）：审读结果是模型输出的结构化文本
 * （小节标题、编号条目、要点），逐行投影为可扫读的版式而非一整段灰字——
 * 「# / 一、 / 1.」开头行作小节标题，「- / • / 数字)」行作条目，其余为段落。
 */
export function ProseBody(props: { readonly text: string; readonly actions?: React.ReactNode }): React.JSX.Element {
  const lines = props.text.split("\n");
  const heading = /^\s*(#{1,6}\s+|【.*】\s*$|[一二三四五六七八九十]+、|[0-9]+\.\s|（[一二三四五六七八九十]+）)/;
  const bullet = /^\s*([-•*]|\([0-9]+\)|[0-9]+[)）、])\s*/;
  return (
    <div style={{ position: "relative" }}>
      <div style={{ position: "absolute", top: 6, right: 8, zIndex: 1 }}>{props.actions}</div>
      <div
        style={{
          border: "1px solid var(--dsw-alias-border-l2, #e2e4ea)",
          borderRadius: 8,
          background: COLOR_CANVAS,
          padding: "14px 16px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
          minHeight: 120,
        }}
      >
        {lines.map((line, index) => {
          const trimmed = line.trim();
          if (trimmed === "") return <div key={index} style={{ height: 4 }} />;
          if (heading.test(trimmed)) {
            return (
              <div
                key={index}
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: COLOR_TEXT,
                  borderLeft: `3px solid ${COLOR_ACCENT}`,
                  paddingLeft: 8,
                }}
              >
                {trimmed.replace(/^#{1,6}\s+/, "")}
              </div>
            );
          }
          if (bullet.test(trimmed)) {
            return (
              <div key={index} style={{ display: "flex", gap: 6, fontSize: 13, lineHeight: 1.7 }}>
                <span aria-hidden style={{ color: COLOR_ACCENT, flexShrink: 0 }}>
                  •
                </span>
                <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{trimmed.replace(bullet, "")}</span>
              </div>
            );
          }
          return (
            <div key={index} style={{ fontSize: 13, lineHeight: 1.7, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {trimmed}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 模型审读单条问题的字段（与 buildCheckPrompt 输出格式一一对应）。 */
interface ReviewIssue {
  readonly location?: string;
  readonly original?: string;
  readonly type?: string;
  readonly suggestion?: string;
  /** 块内未识别为字段行、也无对应字段的行（容错保留展示）。 */
  readonly extraLines: readonly string[];
}

/** 问题类型 → 徽标配色（前景/底/描边），未知类型走中性灰。 */
const REVIEW_TYPE_COLORS: Record<string, { fg: string; bg: string; border: string }> = {
  错别字: { fg: "#c0392b", bg: "#fdf0ef", border: "#f2c4bd" },
  标点: { fg: "#b45309", bg: "#fdf6ec", border: "#eed3ac" },
  语病: { fg: "#7c3aed", bg: "#f4f1fd", border: "#d9cdf5" },
  格式: { fg: "#0f766e", bg: "#ecf7f6", border: "#bce0dc" },
};
const REVIEW_TYPE_DEFAULT = { fg: "#57606a", bg: "#f4f6f8", border: "#dbe0e6" };
const REVIEW_FIELD = /^(位置|原文|问题类型|修改建议)\s*[：:]\s*/;

/** 解析审读文本：一条问题一个块（按空行分隔），块内识别「位置/原文/问题类型/
 * 修改建议」字段行（≥2 个字段判定为问题块）；识别不出字段的整体回退段落渲染。 */
function parseReviewIssues(text: string): { issues: readonly ReviewIssue[]; fallback: readonly string[]; okOnly: boolean } {
  const trimmedText = text.trim();
  if (trimmedText === "" || trimmedText === "未发现明显问题") return { issues: [], fallback: [], okOnly: true };
  const issues: ReviewIssue[] = [];
  const fallback: string[] = [];
  for (const block of trimmedText.split(/\n{2,}/)) {
    const lines = block.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    if (lines.length === 0) continue;
    const fields = new Map<string, string>();
    const extra: string[] = [];
    for (const line of lines) {
      const match = REVIEW_FIELD.exec(line);
      if (match === null) {
        extra.push(line);
        continue;
      }
      fields.set(match[1], line.slice(match[0].length));
    }
    if (fields.size >= 2) {
      issues.push({
        ...(fields.has("位置") ? { location: fields.get("位置") } : {}),
        ...(fields.has("原文") ? { original: fields.get("原文") } : {}),
        ...(fields.has("问题类型") ? { type: fields.get("问题类型") } : {}),
        ...(fields.has("修改建议") ? { suggestion: fields.get("修改建议") } : {}),
        extraLines: extra,
      });
    } else {
      fallback.push(...lines);
    }
  }
  return { issues, fallback, okOnly: false };
}

/**
 * 模型审读结构化渲染（第十七轮需求②）：每条问题一张卡——问题类型彩色徽标 +
 * 左侧同色描边便于区分问题类别，「位置」定位短语、「原文」引用底纹、「修改建议」
 * 箭头引导分行展示，便于扫读；模型未按格式输出时回退 ProseBody 段落排版。
 */
export function ModelReviewBody(props: { readonly text: string; readonly actions?: React.ReactNode }): React.JSX.Element {
  const { issues, fallback, okOnly } = parseReviewIssues(props.text);
  const labelStyle: React.CSSProperties = { flexShrink: 0, width: 56, fontSize: 11, color: COLOR_MUTED, paddingTop: 2 };
  const valueStyle: React.CSSProperties = { fontSize: 13, lineHeight: 1.7, whiteSpace: "pre-wrap", wordBreak: "break-word", color: COLOR_TEXT };
  return (
    <div style={{ position: "relative" }}>
      <div style={{ position: "absolute", top: 6, right: 8, zIndex: 1 }}>{props.actions}</div>
      {okOnly ? (
        <div
          style={{
            border: `1px solid ${COLOR_BORDER}`,
            borderRadius: 8,
            background: COLOR_CANVAS,
            padding: "14px 16px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            minHeight: 64,
          }}
        >
          <span style={{ color: COLOR_OK, fontSize: 13 }}>✓</span>
          <span style={{ fontSize: 13, color: COLOR_TEXT }}>未发现明显问题。</span>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, minHeight: 64 }}>
          {issues.map((issue, index) => {
            const colors = issue.type === undefined ? REVIEW_TYPE_DEFAULT : (REVIEW_TYPE_COLORS[issue.type] ?? REVIEW_TYPE_DEFAULT);
            return (
              <div
                key={index}
                style={{
                  border: `1px solid ${COLOR_BORDER}`,
                  borderLeft: `3px solid ${colors.fg}`,
                  borderRadius: 8,
                  background: COLOR_CANVAS,
                  padding: "10px 14px 10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", paddingRight: 96 }}>
                  {issue.type !== undefined ? (
                    <span
                      style={{
                        flexShrink: 0,
                        fontSize: 11,
                        fontWeight: 600,
                        lineHeight: 1.5,
                        color: colors.fg,
                        background: colors.bg,
                        border: `1px solid ${colors.border}`,
                        borderRadius: 999,
                        padding: "1px 9px",
                      }}
                    >
                      {issue.type}
                    </span>
                  ) : undefined}
                  {issue.location !== undefined ? (
                    <span style={{ fontSize: 12, color: COLOR_MUTED, wordBreak: "break-all" }}>{`位置 · ${issue.location}`}</span>
                  ) : undefined}
                </div>
                {issue.original !== undefined ? (
                  <div style={{ display: "flex", gap: 8 }}>
                    <span style={labelStyle}>原文</span>
                    <span style={{ ...valueStyle, background: COLOR_CARD, borderRadius: 4, padding: "1px 6px", flex: 1 }}>
                      {issue.original}
                    </span>
                  </div>
                ) : undefined}
                {issue.suggestion !== undefined ? (
                  <div style={{ display: "flex", gap: 8 }}>
                    <span style={labelStyle}>修改建议</span>
                    <span style={{ ...valueStyle, flex: 1, display: "flex", gap: 6 }}>
                      <span aria-hidden style={{ color: colors.fg, flexShrink: 0 }}>→</span>
                      <span>{issue.suggestion}</span>
                    </span>
                  </div>
                ) : undefined}
                {issue.extraLines.map((line, extraIndex) => (
                  <div key={`${index}-${extraIndex}`} style={{ fontSize: 12, color: COLOR_MUTED, lineHeight: 1.6 }}>
                    {line}
                  </div>
                ))}
              </div>
            );
          })}
          {fallback.map((line, index) => (
            <div
              key={`fallback-${index}`}
              style={{
                border: `1px solid ${COLOR_BORDER}`,
                borderRadius: 8,
                background: COLOR_CANVAS,
                padding: "8px 14px",
                fontSize: 13,
                lineHeight: 1.7,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                color: COLOR_TEXT,
              }}
            >
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 页面级运行面：run 统一 busy 标签与错误呈现；每页独立持有 → 三页互不阻塞。
 * 支持停止（2026-10-27 第九轮需求④）：action 收到本次运行的 AbortSignal，
 * `stop()` 中止后呈现「已停止」提示而非红色错误。 */
export function useRunner(): {
  run: (label: string, action: (signal: AbortSignal) => Promise<void>) => Promise<void>;
  stop: () => void;
  busy: string | undefined;
  notice: string | undefined;
  error: PanelError | undefined;
  clearError: () => void;
} {
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<PanelError | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  const run = useCallback(async (label: string, action: (signal: AbortSignal) => Promise<void>): Promise<void> => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setBusy(label);
    setError(undefined);
    setNotice(undefined);
    try {
      await action(next.signal);
    } catch (cause) {
      if (!alive.current) return;
      if (isAbortError(cause)) {
        setNotice("已停止。");
      } else {
        setError(toPanelError(cause));
      }
    } finally {
      if (alive.current && controller.current === next) {
        controller.current = undefined;
        setBusy(undefined);
      }
    }
  }, []);
  const stop = useCallback((): void => {
    controller.current?.abort();
  }, []);
  const clearError = useCallback((): void => setError(undefined), []);
  return { run, stop, busy, notice, error, clearError };
}
