/**
 * OW-09 人工编辑面板（issue-009，方案 §9 页面入口）。纯展示 + 回调注入：
 * 保存动作交给宿主注入的 `onSave`（OW-10 起经 Host 桥调用 `updateDraft` 同一
 * 业务服务；ow_export 工具链共用该方法）。组件自身 state 仅为本地草稿文本与
 * 保存中/错误提示的 UI 状态，不持有第二套执行状态，也不自建 docx 编辑器
 * （docx 工作副本编辑归 office 插件；此处编辑的是草稿文本层）。
 *
 * 乐观并发契约：`draft.revision` 即 `expectedRevision`；保存冲突时服务返回
 * `ow/revision-conflict`（message 含当前修订号），组件只展示错误，由宿主以新
 * 修订 DTO 重新传入并**以 `key={draft.revision}` 重挂载本组件**丢弃未保存文本。
 */
import { useState } from "react";
import type { Draft } from "workdsh-contracts/official-writing";

export interface ManualEditPanelProps {
  /** 草稿 DTO（头修订；由宿主从 `getDraft` 传入，不缓存）。null → 空态。 */
  readonly draft: Pick<Draft, "id" | "revision" | "content"> | null;
  /**
   * 保存回调（宿主注入）：以 `draft.revision` 为 `expectedRevision` 调用
   * `updateDraft`。失败时抛错（含 `ow/revision-conflict`），组件展示 message；
   * 成功后宿主以新修订 DTO 重传并以 `key={draft.revision}` 重挂载。
   */
  readonly onSave: (draftId: string, expectedRevision: number, content: string) => Promise<void>;
  /** 宿主侧禁用（如装配中/无权限）。 */
  readonly disabled?: boolean;
}

/** 提取可读错误文案：领域错误直接用 message，其他错误统一兜底文案。 */
function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message) return cause.message;
  return "保存失败，请稍后重试。";
}

const styles = {
  root: { display: "flex", flexDirection: "column", gap: 8, padding: 16 } as const,
  header: { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" } as const,
  title: { margin: 0, fontSize: 14, fontWeight: 600 } as const,
  meta: { fontSize: 12, opacity: 0.7 } as const,
  empty: { margin: 0, fontSize: 13, opacity: 0.7 } as const,
  textarea: { minHeight: 220, padding: 8, fontSize: 13, lineHeight: 1.7, fontFamily: "inherit", resize: "vertical" } as const,
  footer: { display: "flex", alignItems: "center", gap: 8 } as const,
  dirty: { fontSize: 12, color: "#ad6800" } as const,
  error: { margin: 0, fontSize: 12, color: "#e05555" } as const,
  button: { alignSelf: "flex-start", minHeight: 32, padding: "0 16px" } as const,
};

export function ManualEditPanel({ draft, onSave, disabled = false }: ManualEditPanelProps) {
  const [content, setContent] = useState(draft === null ? "" : draft.content);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (draft === null) {
    return (
      <section style={styles.root} aria-label="人工编辑">
        <h3 style={styles.title}>人工编辑</h3>
        <p style={styles.empty}>暂无草稿。先生成或选择一份草稿后再编辑。</p>
      </section>
    );
  }

  const dirty = content !== draft.content;
  const canSave = !disabled && !saving && dirty && content.trim() !== "";

  const handleSave = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      await onSave(draft.id, draft.revision, content);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section style={styles.root} aria-label="人工编辑">
      <header style={styles.header}>
        <h3 style={styles.title}>人工编辑</h3>
        <span style={styles.meta}>{`草稿 ${draft.id} · 修订 r${draft.revision}（保存基线）`}</span>
      </header>

      <label style={{ display: "contents" }}>
        <span style={styles.meta}>草稿全文（逐行块；标题居中、层级标题等版式由导出链路负责）</span>
        <textarea
          style={styles.textarea}
          value={content}
          disabled={disabled || saving}
          spellCheck={false}
          onChange={(event) => setContent(event.target.value)}
        />
      </label>

      {error !== "" ? <p role="alert" style={styles.error}>{error}</p> : null}

      <footer style={styles.footer}>
        <button type="button" style={styles.button} disabled={!canSave} onClick={() => void handleSave()}>
          {saving ? "保存中…" : "保存为新修订"}
        </button>
        {dirty ? <span style={styles.dirty}>有未保存修改（以 r{draft.revision} 为基线，保存后生成 r{draft.revision + 1}）</span> : null}
      </footer>
    </section>
  );
}
