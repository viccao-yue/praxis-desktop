/**
 * 公文 UI 语义配色表：直接基于 DSH 官方 `--dsw-alias-*` 亮/暗色原生 Token 与 `color-mix`。
 *
 * 不再依赖 JS 猜主题（避免 oklch/color() 格式或挂载时序导致暗色误判为亮色）：
 * - 所有容器/徽章/横幅背景均由当前主题的 `--dsw-alias-bg-layer-1` 混合语义色派生，亮色自动浅底、暗色自动深底；
 * - 所有文字色均走 `--dsw-alias-label-*` / `--dsw-alias-state-*`，亮暗色下对比度始终一致；
 * - 预览区公文纸面（`.wd-ow-paper`）在 `paper.tsx` 内显式锁定 `#ffffff` 白纸与 `#000000` 黑字。
 */
export const owThemeVarsCss = `
.wd-ow-wb,.wd-ow-card,.wd-ow-modal{
  --ow-accent:var(--dsw-alias-state-error-primary,#dc2626);
  --ow-accent-fg:var(--dsw-alias-state-error-primary,#dc2626);
  --ow-accent-bg:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 14%,var(--dsw-alias-bg-layer-1,transparent));
  --ow-accent-border:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 40%,var(--dsw-alias-border-l2,transparent));
  --ow-primary-bg:#dc2626;
  --ow-primary-hover:#b91c1c;
  --ow-ok-fg:var(--dsw-alias-state-success-primary,#10b981);
  --ow-ok-bg:var(--dsw-alias-state-success-tertiary,color-mix(in srgb,var(--dsw-alias-state-success-primary,#10b981) 14%,var(--dsw-alias-bg-layer-1,transparent)));
  --ow-warn-fg:var(--dsw-alias-state-warn-primary,#d97706);
  --ow-warn-bg:var(--dsw-alias-state-warn-tertiary,color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 16%,var(--dsw-alias-bg-layer-1,transparent)));
  --ow-warn-border:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 38%,var(--dsw-alias-border-l2,transparent));
  --ow-err-fg:var(--dsw-alias-state-error-primary,#dc2626);
  --ow-err-bg:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 16%,var(--dsw-alias-bg-layer-1,transparent));
  --ow-paper-backdrop:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-0,#e5e7eb));
  --ow-muted:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#6b7280));
}
`;
