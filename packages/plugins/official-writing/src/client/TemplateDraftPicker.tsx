import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { DocTemplate } from '../types.js';
import { listTemplates, templateRedHeaderLabel } from '../templates/index.js';
import { TemplateThumbnail } from './TemplateThumbnail.js';

export interface TemplateDraftPickerProps {
  readonly sessionId?: unknown;
  readonly onPickTemplate: (template: DocTemplate, mode: 'append' | 'replace', sessionId?: string) => void;
  readonly onOpenWorkbench: () => void;
}

const css = `
.wd-ow-picker{position:relative;display:inline-flex;align-items:center;flex:0 0 auto}
.wd-ow-picker-trigger{display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:transparent;color:var(--dsw-alias-label-secondary,#888);font:inherit;cursor:pointer}
.wd-ow-picker-trigger:hover,.wd-ow-picker-trigger[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#111)}
.wd-ow-pop{position:absolute;left:0;bottom:calc(100% + 10px);z-index:90;width:416px;max-width:calc(100vw - 24px);max-height:min(480px,68vh);display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:var(--dsw-elevation-panel,0 8px 28px rgba(0,0,0,.16));font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary,#111827);overflow:hidden}
.wd-ow-pop-head{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-ow-pop-head strong{font-size:13px;font-weight:600}
.wd-ow-pop-mode{margin-left:auto;display:inline-flex;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:7px;overflow:hidden}
.wd-ow-pop-mode button{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font:inherit;font-size:11px;padding:2px 8px;cursor:pointer}
.wd-ow-pop-mode button[aria-pressed="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16));color:var(--dsw-alias-label-primary,#111827);font-weight:600}
.wd-ow-pop-list{flex:1 1 auto;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:6px}
.wd-ow-pop-item{width:100%;text-align:left;border:1px solid transparent;border-radius:10px;background:transparent;color:inherit;font:inherit;padding:9px 10px;cursor:pointer;display:flex;flex-direction:row;align-items:flex-start;gap:12px}
.wd-ow-pop-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.10));border-color:var(--dsw-alias-border-l1,rgba(127,127,127,.14))}
.wd-ow-pop-thumb{margin-top:1px}
.wd-ow-pop-info{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px}
.wd-ow-pop-title{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:13px;font-weight:600}
.wd-ow-pop-badge{font-size:10px;font-weight:500;padding:1px 6px;border-radius:999px;background:rgba(180,35,24,.08);color:#b42318;white-space:nowrap}
.wd-ow-pop-badge[data-electronic="false"]{background:rgba(107,114,128,.12);color:var(--dsw-alias-label-secondary,#4b5563)}
.wd-ow-pop-desc{font-size:12px;color:var(--dsw-alias-label-secondary,#4b5563);line-height:17px}
.wd-ow-pop-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-ow-pop-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.wd-ow-pop-link{border:0;background:transparent;color:var(--dsw-alias-label-primary,#111827);font:inherit;font-size:12px;font-weight:500;cursor:pointer;padding:2px 4px;border-radius:6px}
.wd-ow-pop-link:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
@media(max-width:640px){.wd-ow-pop{position:fixed;left:12px;right:12px;bottom:86px;width:auto}}
`;

export function TemplateDraftPicker(
  { sessionId, onPickTemplate, onOpenWorkbench }: TemplateDraftPickerProps,
): React.ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [insertMode, setInsertMode] = useState<'append' | 'replace'>('append');
  const templates = listTemplates();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <>
      <style>{css}</style>
      <div className="wd-ow-picker" ref={rootRef} data-slot="workdsh-official-writing-templates">
        <button
          ref={triggerRef}
          type="button"
          className="wd-ow-picker-trigger"
          aria-label="插入公文模板起草配方"
          aria-haspopup="dialog"
          aria-expanded={open}
          title="公文模板（直接写入当前会话）"
          onClick={() => setOpen((value) => !value)}
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 3.5h8.5L19 8v12.5H6z" />
            <path d="M14.5 3.5V8H19" />
            <path d="M10 11.5h4" />
            <path d="M9 14.5h6M9 17.5h6" />
          </svg>
        </button>

        {open ? (
          <div className="wd-ow-pop" role="dialog" aria-label="选择公文模板">
            <div className="wd-ow-pop-head">
              <strong>公文模板</strong>
              <div className="wd-ow-pop-mode" role="group" aria-label="写入方式">
                <button
                  type="button"
                  aria-pressed={insertMode === 'append'}
                  onClick={() => setInsertMode('append')}
                  title="已有草稿时在末尾换行追加（默认）"
                >
                  追加
                </button>
                <button
                  type="button"
                  aria-pressed={insertMode === 'replace'}
                  onClick={() => setInsertMode('replace')}
                  title="用所选模板配方替换当前输入框草稿"
                >
                  替换
                </button>
              </div>
            </div>

            <div className="wd-ow-pop-list">
              {templates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className="wd-ow-pop-item"
                  data-template-id={template.id}
                  onClick={() => {
                    setOpen(false);
                    onPickTemplate(template, insertMode, sessionId ? String(sessionId) : undefined);
                  }}
                >
                  <TemplateThumbnail template={template} width={54} height={76} className="wd-ow-pop-thumb" />
                  <span className="wd-ow-pop-info">
                    <span className="wd-ow-pop-title">
                      <span>{template.name}</span>
                      <span
                        className="wd-ow-pop-badge"
                        data-electronic={template.electronicHeader ? 'true' : 'false'}
                      >
                        {template.electronicHeader ? '电子红头' : '套红头留白'}
                      </span>
                    </span>
                    <span className="wd-ow-pop-desc">{template.draftRecipe.scenario}</span>
                    <span className="wd-ow-pop-meta">{templateRedHeaderLabel(template)}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="wd-ow-pop-foot">
              <span>{insertMode === 'append' ? '已有草稿将保留并换行追加' : '将替换当前输入框文本'}</span>
              <button
                type="button"
                className="wd-ow-pop-link"
                onClick={() => {
                  setOpen(false);
                  onOpenWorkbench();
                }}
              >
                去工作台预览 ↗
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
