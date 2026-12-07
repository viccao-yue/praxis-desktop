/**
 * Knowledge panel URL helpers (KB-06). The knowledge page is an addressable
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
