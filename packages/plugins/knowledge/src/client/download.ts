/** 页面侧「保存到本机」：Blob + 临时 `<a download>`，不依赖任何外壳文件能力。 */
export function saveBlob(parts: BlobPart[], fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob(parts, { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // 交给浏览器接管下载后再回收，避免部分浏览器读到已吊销的 URL。
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 原件下载应答（`documents.download`）。 */
export interface DownloadedFile {
  readonly file_name: string;
  readonly media_type: string;
  readonly base64: string;
}

export function saveDownloadedFile(file: DownloadedFile): void {
  const binary = atob(file.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  saveBlob([bytes], file.file_name, file.media_type);
}
