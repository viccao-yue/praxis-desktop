/**
 * Knowledge panel URL helpers. The knowledge page is an addressable
 * `main` panel keyed `workdsh-knowledge`; a base focus is carried in the `kb`
 * query parameter so a reload restores the page (same convention as the OCR
 * panel's `ocr` param). Kept as pure string helpers so the URL lifecycle is
 * unit-testable without a DOM.
 */
export function kbBaseFromUrl(href: string): string | undefined {
  try {
    const value = new URL(href).searchParams.get('kb');
    return value === null || value === '' ? undefined : value;
  } catch {
    return undefined;
  }
}

export function withKbBase(href: string, kbId: string): string {
  const url = new URL(href);
  url.searchParams.set('kb', kbId);
  return url.toString();
}

/**
 * 当前浏览路径（M2ex）：`path` 参数存的是文件夹 id，不是路径字符串。
 *
 * 存 id 而不是 `动物防疫/2026`：文件夹改名之后旧链接仍然指向同一个文件夹，
 * 而存路径字符串的话刷新就会落回根目录（或落到已被别人占用的同名目录里）。
 */
export function kbPathFromUrl(href: string): string | undefined {
  try {
    const value = new URL(href).searchParams.get('path');
    return value === null || value === '' ? undefined : value;
  } catch {
    return undefined;
  }
}

/** 写入浏览路径；`folderId` 缺省表示根目录（此时删掉参数，URL 保持干净）。 */
export function withKbPath(href: string, folderId?: string): string {
  const url = new URL(href);
  if (folderId === undefined) url.searchParams.delete('path');
  else url.searchParams.set('path', folderId);
  return url.toString();
}
