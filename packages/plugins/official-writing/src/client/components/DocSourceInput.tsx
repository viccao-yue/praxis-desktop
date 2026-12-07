/**
 * 改写/检查页共享的输入区（2026-10-27）：上传 docx 或粘贴正文，二选一。
 * 文件被选中时禁用粘贴框（服务端 bytes 形态优先，UI 与之对齐避免歧义）；
 * 文件字节在浏览器侧转 canonical base64 后随页面桥 JSON 上送。
 */
import { useCallback, useRef } from "react";
import { inputStyle, mutedStyle } from "../ui.js";

/** 上传/粘贴的输入状态（与页面桥 `DocSourceInputView` 对齐）。 */
export interface DocSourceState {
  readonly text: string;
  readonly fileName?: string;
  readonly fileBase64?: string;
}

/** docx 字节 → canonical base64（分块 btoa，避开 String.fromCharCode 参数上限）。 */
export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

const rowStyle: React.CSSProperties = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" };

/** 上传 docx 或粘贴正文：文件选中后显示文件名与清除按钮，粘贴框随之禁用。 */
export function DocSourceInput(props: {
  value: DocSourceState;
  onChange: (next: DocSourceState) => void;
  disabled: boolean;
  textPlaceholder?: string;
}): React.JSX.Element {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const hasFile = props.value.fileBase64 !== undefined;
  const pickFile = useCallback(
    async (file: File | undefined) => {
      if (file === undefined) return;
      props.onChange({ text: "", fileName: file.name, fileBase64: await fileToBase64(file) });
    },
    [props],
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={rowStyle}>
        <label className={`wd-ow-file${props.disabled ? " disabled" : ""}`}>
          选择文件（.docx）
          <input
            ref={fileRef}
            type="file"
            accept=".docx"
            disabled={props.disabled}
            onChange={(event) => {
              void pickFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </label>
        {hasFile ? (
          <span className="wd-ow-chip" title={props.value.fileName}>
            <span>{props.value.fileName}</span>
            <button
              type="button"
              disabled={props.disabled}
              onClick={() => props.onChange({ text: props.value.text })}
              aria-label="清除文件"
            >
              ✕
            </button>
          </span>
        ) : (
          <span style={mutedStyle}>或直接在下方粘贴公文正文</span>
        )}
      </div>
      <textarea
        style={{ ...inputStyle, flex: "none", minHeight: 132, resize: "vertical" }}
        value={props.value.text}
        disabled={props.disabled || hasFile}
        placeholder={props.textPlaceholder ?? "粘贴公文正文……"}
        onChange={(event) => props.onChange({ ...props.value, text: event.target.value })}
      />
    </div>
  );
}
