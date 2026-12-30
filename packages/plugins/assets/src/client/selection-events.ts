/**
 * Lightweight browser event bus keeping `AssetsPicker`, `AssetsSelectionChips`,
 * and the native `@` input trigger synchronized per session.
 */
export const ASSETS_SELECTION_CHANGED_EVENT = 'kaiwu:assets-selection-changed';
export const ASSETS_PICKER_REQUESTED_EVENT = 'kaiwu:assets-picker-requested';

export function notifyAssetsSelectionChanged(sessionId?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(ASSETS_SELECTION_CHANGED_EVENT, { detail: { sessionId } }));
}

export function listenAssetsSelectionChanged(
  sessionId: string | undefined,
  listener: () => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const target = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
    if (!target || !sessionId || target === sessionId) listener();
  };
  window.addEventListener(ASSETS_SELECTION_CHANGED_EVENT, handler);
  return () => window.removeEventListener(ASSETS_SELECTION_CHANGED_EVENT, handler);
}

export function requestAssetsPicker(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(ASSETS_PICKER_REQUESTED_EVENT));
}
