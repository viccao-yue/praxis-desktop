/**
 * Non-invasive live OCR progress pill mounted on `shell.overlay` (B7-002 1B).
 *
 * Surfaces real-time status whenever `agent/pre-step` is synchronously awaiting
 * P0 chat attachment parsing / offline OCR so the user never faces a silent hang.
 * Renders nothing (zero DOM footprint) when idle.
 */
import * as React from 'react';
import { useEffect, useState } from 'react';
import type { AssetsClient, OcrActiveJobDto } from './management.js';

const css = `
.wd-ocr-pill-overlay{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:95;display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;border:1px solid color-mix(in srgb,#3b82f6 42%,var(--dsw-alias-border-l2,#d1d5db));background:var(--dsw-alias-bg-layer-1,#181b24);color:var(--dsw-alias-label-primary,#f3f4f6);box-shadow:0 8px 24px rgba(0,0,0,.18);font:500 12.5px/18px "PingFang SC","Microsoft YaHei",sans-serif;pointer-events:none;max-width:min(540px,90vw)}
.wd-ocr-pill-spin{width:13px;height:13px;border-radius:50%;border:2px solid color-mix(in srgb,#3b82f6 28%,transparent);border-top-color:#3b82f6;flex:none;animation:wd-ocr-spin .85s linear infinite}
.wd-ocr-pill-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@keyframes wd-ocr-spin{to{transform:rotate(360deg)}}
`;

export interface OcrProgressPillProps {
  readonly management: Pick<AssetsClient, 'ocrActive'>;
}

export function OcrProgressPill({ management }: OcrProgressPillProps): React.ReactElement | null {
  const [jobs, setJobs] = useState<readonly OcrActiveJobDto[]>([]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fast = false;

    const poll = async () => {
      if (cancelled) return;
      if (document.visibilityState === 'hidden') {
        timer = setTimeout(poll, 3_000);
        return;
      }
      try {
        const res = await management.ocrActive();
        if (cancelled) return;
        // Surface chat (P0) jobs prominently in the floating top pill.
        const chatJobs = (res.activeJobs ?? []).filter((j) => j.source === 'chat');
        setJobs(chatJobs);
        fast = chatJobs.length > 0;
      } catch {
        fast = false;
      }
      if (!cancelled) {
        timer = setTimeout(poll, fast ? 700 : 2_000);
      }
    };

    timer = setTimeout(poll, 1_200);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [management]);

  if (jobs.length === 0) return null;
  const primary = jobs[0]!;
  const extra = jobs.length > 1 ? `（共 ${jobs.length} 个附件）` : '';

  return (
    <>
      <style>{css}</style>
      <div className="wd-ocr-pill-overlay" role="status" aria-live="polite" data-praxis-ocr-progress="active">
        <span className="wd-ocr-pill-spin" aria-hidden="true" />
        <span className="wd-ocr-pill-text">
          {primary.message}{extra}
        </span>
      </div>
    </>
  );
}
