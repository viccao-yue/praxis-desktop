import * as React from 'react';

/**
 * 可关闭提示条（2026-11-18 用户指令）：知识库页面的成功/失败提示改为可手动关闭。
 * 此前上传失败汇总与「已创建知识库」等提示只有写入路径、没有清除入口，会一直停在顶部。
 * 配色沿用既有 `.wd-kb-ok` / `.wd-kb-error`，只追加右侧 × 按钮；点击由上层清空对应状态。
 */
export function Notice({ tone, onClose, children }: {
  tone: 'ok' | 'error';
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <p className={`wd-kb-${tone} wd-kb-notice`} role={tone === 'error' ? 'alert' : 'status'}>
      <span className="wd-kb-notice-text">{children}</span>
      <button type="button" className="wd-kb-notice-close" aria-label="关闭提示" title="关闭" onClick={onClose}>×</button>
    </p>
  );
}
