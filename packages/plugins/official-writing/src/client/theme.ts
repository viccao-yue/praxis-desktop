import { useEffect, useState, type RefObject } from 'react';

function parseOpaqueLuminance(color: string): number | undefined {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i.exec(color);
  if (!match) return undefined;
  const alpha = match[4] !== undefined ? Number(match[4]) : 1;
  if (!Number.isFinite(alpha) || alpha < 0.1) return undefined;
  return (Number(match[1]) * 299 + Number(match[2]) * 587 + Number(match[3]) * 114) / 1000;
}

/**
 * 可靠检测当前节点是否处于暗色主题：
 * 1) 优先读取自身及祖先节点的真实计算背景色（由 DSH `--dsw-alias-bg-layer-*` 决定）；
 * 2) 其次检查 `color-scheme` 与 `[data-theme]` / `.dark`；
 * 3) 最后回退 `prefers-color-scheme`。
 */
export function detectDarkMode(element?: Element | null): boolean {
  if (typeof document === 'undefined') return false;

  // 1) 沿当前元素向上找第一个不透明计算背景色，直接按亮度判定（最可靠，不依赖主题属性名）
  let cursor: Element | null = element ?? document.body;
  while (cursor) {
    const cs = getComputedStyle(cursor);
    const lum = parseOpaqueLuminance(cs.backgroundColor);
    if (lum !== undefined) {
      return lum < 128;
    }
    const scheme = cs.colorScheme?.toLowerCase() ?? '';
    if (scheme === 'dark') return true;
    if (scheme === 'light') return false;
    cursor = cursor.parentElement;
  }

  // 2) 检查属性与类名
  const themedEl = element?.closest?.('[data-theme], [data-color-scheme], .dark') ?? document.documentElement;
  const attr = (
    themedEl.getAttribute('data-theme') ??
    themedEl.getAttribute('data-color-scheme') ??
    document.documentElement.getAttribute('data-theme') ??
    document.body?.getAttribute('data-theme') ??
    ''
  ).toLowerCase();
  if (attr.includes('dark')) return true;
  if (attr.includes('light')) return false;
  if (themedEl.classList.contains('dark') || document.documentElement.classList.contains('dark')) return true;

  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

/** 响应式主题 hook：绑定容器 ref，实时感知 DSH 亮/暗色切换。 */
export function useOwTheme(ref?: RefObject<HTMLElement | null>): 'dark' | 'light' {
  const [dark, setDark] = useState<boolean>(() => detectDarkMode(ref?.current));

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => setDark(detectDarkMode(ref?.current));
    sync();
    // 首次挂载后下一帧复测（等待 DSH 主题样式应用完成）
    const raf = window.requestAnimationFrame(sync);

    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      subtree: false,
      attributeFilter: ['data-theme', 'data-color-scheme', 'class', 'style'],
    });
    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        subtree: false,
        attributeFilter: ['data-theme', 'data-color-scheme', 'class', 'style'],
      });
    }
    // 同时监听直接包裹宿主容器的主题属性变化
    const themedAncestor = ref?.current?.closest?.('[data-theme], [data-color-scheme]');
    if (themedAncestor && themedAncestor !== document.documentElement && themedAncestor !== document.body) {
      observer.observe(themedAncestor, { attributes: true, attributeFilter: ['data-theme', 'data-color-scheme', 'class', 'style'] });
    }
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', sync);
    return () => {
      window.cancelAnimationFrame(raf);
      observer.disconnect();
      media?.removeEventListener?.('change', sync);
    };
  }, [ref]);

  return dark ? 'dark' : 'light';
}

/** 公文 UI 亮/暗色语义变量表（暗色使用实底高对比配色；预览区纸面本身固定白纸黑字）。 */
export const owThemeVarsCss = `
[data-ow-theme="light"]{
  --ow-accent:#b91c1c;
  --ow-accent-fg:#991b1b;
  --ow-accent-bg:#fef2f2;
  --ow-accent-border:rgba(185,28,28,0.28);
  --ow-primary-bg:#b91c1c;
  --ow-primary-hover:#991b1b;
  --ow-ok-fg:#065f46;
  --ow-ok-bg:#ecfdf5;
  --ow-warn-fg:#92400e;
  --ow-warn-bg:#fef3c7;
  --ow-warn-border:#f59e0b;
  --ow-err-fg:#b91c1c;
  --ow-err-bg:#fee2e2;
  --ow-paper-backdrop:#e5e7eb;
  --ow-muted:#6b7280;
}
[data-ow-theme="dark"]{
  --ow-accent:#f87171;
  --ow-accent-fg:#fecaca;
  --ow-accent-bg:#3b1a1a;
  --ow-accent-border:rgba(248,113,113,0.48);
  --ow-primary-bg:#dc2626;
  --ow-primary-hover:#ef4444;
  --ow-ok-fg:#6ee7b7;
  --ow-ok-bg:#0d2f24;
  --ow-warn-fg:#fde68a;
  --ow-warn-bg:#3b2a08;
  --ow-warn-border:#b45309;
  --ow-err-fg:#fca5a5;
  --ow-err-bg:#451a1a;
  --ow-paper-backdrop:#1f2430;
  --ow-muted:#9ca3af;
}
`;
