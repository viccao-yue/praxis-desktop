const SIDEBAR_SCROLLPORT_SELECTOR = '[data-sidebar-scrollport]';
const SIDEBAR_UPPER_SELECTOR =
  '[data-sidebar-scrollport] > nav, [data-sidebar-scrollport] > [data-praxis-workspace-upper]';

/**
 * Isolate vertical wheel scrolling over the upper sidebar navigation pane so it
 * never leaks to the official scroll-handoff handler or scrolls the session list below.
 *
 * - When the upper pane overflows (compressed by the divider), stop propagation so
 *   native scrolling scrolls only the upper pane; prevent default once it hits its
 *   own top/bottom boundary so nothing behind it moves.
 * - When all upper content is fully exposed (not scrollable), block both handoff
 *   and default scrolling so wheeling over the upper area never scrolls the session
 *   list below. The one exception is non-split mode when the outer scrollport was
 *   already scrolled down from the session list: wheeling up over the partially
 *   visible nav scrolls only the outer scrollport back up to reveal nav without
 *   touching the session list.
 */
export function handleSidebarNavWheel(event: WheelEvent): void {
  if (event.ctrlKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  // Also absorb vertical wheel events on the separator handle itself so drifting
  // just below the last nav item does not unexpectedly scroll the session list.
  if (target.closest('[data-praxis-workspace-resize-handle]')) {
    event.stopPropagation();
    event.preventDefault();
    return;
  }

  const upper = target.closest(SIDEBAR_UPPER_SELECTOR) as HTMLElement | null;
  if (!upper) return;

  const scrollport = upper.closest(SIDEBAR_SCROLLPORT_SELECTOR) as HTMLElement | null;
  const overflowY = typeof getComputedStyle === 'function' ? getComputedStyle(upper).overflowY : '';
  const isScrollableStyle = overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
  const canScrollUpper = isScrollableStyle && upper.scrollHeight > upper.clientHeight + 1;

  // Stop propagation in the capture phase before the bubble-phase official
  // scroll-handoff listener on [data-sidebar-scrollport] can forward the wheel
  // delta to [data-sidebar-list-area].
  event.stopPropagation();

  if (canScrollUpper) {
    const atTop = event.deltaY < 0 && upper.scrollTop <= 0;
    const atBottom = event.deltaY > 0 && upper.scrollTop + upper.clientHeight >= upper.scrollHeight - 1;
    if (atTop || atBottom) event.preventDefault();
    return;
  }

  if (
    scrollport &&
    !scrollport.hasAttribute('data-praxis-workspace-split') &&
    scrollport.scrollTop > 0 &&
    event.deltaY < 0
  ) {
    return;
  }

  event.preventDefault();
}

/**
 * Attach the capture-phase wheel listener directly on `[data-sidebar-scrollport]`
 * hosts (rather than `document`) so the main conversation viewport keeps passive
 * compositor scrolling while upper-nav wheel events are isolated before handoff.
 */
export function installSidebarNavWheelIsolation(): () => void {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
    return () => {};
  }
  const bound = new Set<HTMLElement>();
  const scan = (): void => {
    for (const host of document.querySelectorAll<HTMLElement>(SIDEBAR_SCROLLPORT_SELECTOR)) {
      if (bound.has(host)) continue;
      bound.add(host);
      host.addEventListener('wheel', handleSidebarNavWheel, { capture: true, passive: false });
    }
    for (const host of bound) {
      if (!host.isConnected || !host.hasAttribute('data-sidebar-scrollport')) {
        host.removeEventListener('wheel', handleSidebarNavWheel, { capture: true });
        bound.delete(host);
      }
    }
  };
  scan();
  const observer = typeof MutationObserver === 'function'
    ? new MutationObserver(scan)
    : null;
  observer?.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-sidebar-scrollport'],
  });
  return () => {
    observer?.disconnect();
    for (const host of bound) {
      host.removeEventListener('wheel', handleSidebarNavWheel, { capture: true });
    }
    bound.clear();
  };
}
