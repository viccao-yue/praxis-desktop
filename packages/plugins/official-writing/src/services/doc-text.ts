/**
 * 改写/检查页的输入文本解析辅助（2026-10-27 增量需求，纯函数、无 IO）。
 *
 * docx 上传走 library 公开契约 `previewConversion`（字节→markdown 只读转换，
 * 不落资产、不落修订）；粘贴走纯文本。两条链都受同一码点上限约束：超出明确
 * 拒绝（ow/content-too-long），不静默截断改写/检查的输入。
 */
import { OfficialWritingError } from "../domain/errors.js";

/** 输入正文的码点上限（≈ 20 万字，远超常规公文篇幅）。 */
export const DOC_TEXT_MAX_CODE_POINTS = 200_000;
/** docx 上传字节上限（原始字节，base64 解码前声明、解码后复核）。 */
export const DOCX_MAX_BYTES = 20 * 1024 * 1024;

/**
 * 严格 canonical base64 解码（knowledge 插件 remote 同范式）：`Buffer.from`
 * 的宽松模式会静默接受外来字符，这里回读比对拒绝一切非 canonical 输入。
 * 空串返回 undefined（按缺参处理，不冒充空文件）。
 */
export function decodeCanonicalBase64(value: string): Uint8Array | undefined {
  if (value === "") return undefined;
  const bytes = Buffer.from(value, "base64");
  return bytes.length > 0 && bytes.toString("base64") === value ? new Uint8Array(bytes) : undefined;
}

/** 码点上限校验（按 code point 计数，不吃 surrogate 截半）。 */
export function assertCodePointLimit(content: string): void {
  if ([...content].length > DOC_TEXT_MAX_CODE_POINTS) {
    throw new OfficialWritingError(
      "ow/content-too-long",
      `正文过长（超过 ${DOC_TEXT_MAX_CODE_POINTS} 字），请拆分后再试。`,
    );
  }
}
