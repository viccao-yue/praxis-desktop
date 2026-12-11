import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { docTypeLabel, type OfficialDoc } from '../types.js';
import { resolveTemplate } from '../templates/index.js';
import { dispatchOpenDocInWorkbench, downloadBase64Docx, officialDocApi } from './api.js';
import { OfficialDocPaper } from './paper.js';
import { owThemeVarsCss, useOwTheme } from './theme.js';

export interface FenceLayerProps {
  readonly lang?: string;
  readonly code: string;
  readonly streaming?: boolean;
  readonly children?: React.ReactNode;
}

const docCache = new Map<string, OfficialDoc>();

const docCardCss = `${owThemeVarsCss}
.wd-ow-card{margin:12px 0;border:1px solid var(--ow-accent-border);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);overflow:hidden;font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 2px 10px rgba(0,0,0,0.08)}
.wd-ow-card-head{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--ow-accent-bg)}
.wd-ow-card-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#111827);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-ow-badge{font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;white-space:nowrap}
.wd-ow-badge-type{background:var(--ow-accent-bg);color:var(--ow-accent-fg);border:1px solid var(--ow-accent-border)}
.wd-ow-badge-ok{background:var(--ow-ok-bg);color:var(--ow-ok-fg)}
.wd-ow-badge-warn{background:var(--ow-warn-bg);color:var(--ow-warn-fg)}
.wd-ow-badge-err{background:var(--ow-err-bg);color:var(--ow-err-fg)}
.wd-ow-card-meta{margin-left:auto;font-size:11px;color:var(--ow-muted);white-space:nowrap}
.wd-ow-card-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px 14px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-1,#fff)}
.wd-ow-btn{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:transparent;color:var(--dsw-alias-label-primary,#1f2937);font:inherit;font-size:12px;font-weight:500;padding:4px 11px;border-radius:7px;cursor:pointer}
.wd-ow-btn:hover{background:rgba(127,127,127,0.12)}
.wd-ow-btn-primary{background:var(--ow-primary-bg);border-color:var(--ow-primary-bg);color:#ffffff}
.wd-ow-btn-primary:hover{background:var(--ow-primary-hover)}
.wd-ow-btn:disabled{opacity:0.55;cursor:not-allowed}
.wd-ow-issues{padding:8px 14px;border-top:1px solid var(--ow-warn-border);background:var(--ow-warn-bg);font-size:12px;color:var(--ow-warn-fg)}
.wd-ow-issues ul{margin:4px 0 0;padding-left:18px}
.wd-ow-modal{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(15,23,42,0.72);backdrop-filter:blur(3px);font:12px/18px "PingFang SC","Microsoft YaHei",sans-serif}
.wd-ow-modal-panel{width:min(960px,100%);height:92vh;display:flex;flex-direction:column;border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff);overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4)}
.wd-ow-modal-body{flex:1 1 auto;overflow:auto;min-height:0}
`;

export function createDocRefFenceLayer(openWorkbench: (docId: string) => void): React.ComponentType<FenceLayerProps> {
  return function DocRefFenceLayer({ code, streaming, children }: FenceLayerProps): React.ReactNode {
    const cardRef = useRef<HTMLElement | null>(null);
    const theme = useOwTheme(cardRef);
    const id = code.trim().split(/\s+/)[0] ?? '';
    const [doc, setDoc] = useState<OfficialDoc | undefined>(() => (id ? docCache.get(id) : undefined));
    const [failed, setFailed] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const [showIssues, setShowIssues] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');

    useEffect(() => {
      if (!id || streaming) return;
      let cancelled = false;
      void officialDocApi
        .getDoc(id)
        .then((fetched) => {
          if (cancelled) return;
          docCache.set(id, fetched);
          setDoc(fetched);
          setFailed(false);
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
      return () => {
        cancelled = true;
      };
    }, [id, streaming]);

    const handleExport = async () => {
      if (!doc) return;
      setExporting(true);
      setErrorMsg('');
      try {
        const res = await officialDocApi.exportDoc(doc.id);
        downloadBase64Docx(res);
      } catch (cause) {
        setErrorMsg(cause instanceof Error ? cause.message : '导出失败');
      } finally {
        setExporting(false);
      }
    };

    const handleRefresh = async () => {
      if (!id) return;
      try {
        const fetched = await officialDocApi.getDoc(id);
        docCache.set(id, fetched);
        setDoc(fetched);
      } catch {
        // 保持当前视图
      }
    };

    if (doc) {
      const template = resolveTemplate(doc.templateId);
      const { errors, warnings } = doc.checkReport.summary;
      const statusBadge =
        errors > 0 ? (
          <span className="wd-ow-badge wd-ow-badge-err">{errors} 项格式错误</span>
        ) : warnings > 0 ? (
          <span className="wd-ow-badge wd-ow-badge-warn">{warnings} 项提醒</span>
        ) : (
          <span className="wd-ow-badge wd-ow-badge-ok">规范通过</span>
        );

      return (
        <section ref={cardRef} className="wd-ow-card" data-source="official-doc-card" data-doc-id={doc.id} data-ow-theme={theme}>
          <style>{docCardCss}</style>
          <header className="wd-ow-card-head">
            <span className="wd-ow-badge wd-ow-badge-type">{docTypeLabel(doc.docType)}</span>
            <span className="wd-ow-card-title" title={doc.title.replace(/\\r\\n|\\n|\r?\n/g, '')}>
              {doc.title.replace(/\\r\\n|\\n|\r?\n/g, '')}
            </span>
            {statusBadge}
            <span className="wd-ow-card-meta">
              {template.name} · v{doc.version}
            </span>
          </header>

          <OfficialDocPaper doc={doc} template={template} compact />

          {showIssues && doc.checkReport.issues.length > 0 ? (
            <div className="wd-ow-issues">
              <strong>规范检查详情（v{doc.checkReport.docVersion}）：</strong>
              <ul>
                {doc.checkReport.issues.map((issue, idx) => (
                  <li key={idx}>
                    [{issue.severity}] {issue.rule}：{issue.message}
                    {issue.suggestion ? `（建议：${issue.suggestion}）` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <footer className="wd-ow-card-toolbar">
            <button type="button" className="wd-ow-btn wd-ow-btn-primary" onClick={() => void handleExport()} disabled={exporting}>
              {exporting ? '导出中…' : '导出 .docx'}
            </button>
            <button type="button" className="wd-ow-btn" onClick={() => setFullscreen(true)}>
              放大预览
            </button>
            <button
              type="button"
              className="wd-ow-btn"
              onClick={() => {
                dispatchOpenDocInWorkbench(doc.id);
                openWorkbench(doc.id);
              }}
            >
              在工作台打开
            </button>
            {doc.checkReport.issues.length > 0 ? (
              <button type="button" className="wd-ow-btn" onClick={() => setShowIssues((v) => !v)}>
                {showIssues ? '收起检查项' : `查看检查项 (${doc.checkReport.issues.length})`}
              </button>
            ) : null}
            <button type="button" className="wd-ow-btn" onClick={() => void handleRefresh()}>
              刷新
            </button>
            {errorMsg ? <span style={{ color: 'var(--ow-err-fg)', marginLeft: 'auto' }}>{errorMsg}</span> : null}
          </footer>

          {fullscreen && typeof document !== 'undefined'
            ? createPortal(
                <div className="wd-ow-modal" data-ow-theme={theme} onClick={() => setFullscreen(false)}>
                  <div className="wd-ow-modal-panel" onClick={(e) => e.stopPropagation()}>
                    <header className="wd-ow-card-head">
                      <span className="wd-ow-badge wd-ow-badge-type">{docTypeLabel(doc.docType)}</span>
                      <span className="wd-ow-card-title">{doc.title.replace(/\\r\\n|\\n|\r?\n/g, '')}</span>
                      {statusBadge}
                      <span className="wd-ow-card-meta">
                        {template.name} · v{doc.version}
                      </span>
                      <button type="button" className="wd-ow-btn wd-ow-btn-primary" onClick={() => void handleExport()} disabled={exporting}>
                        {exporting ? '导出中…' : '导出 .docx'}
                      </button>
                      <button type="button" className="wd-ow-btn" onClick={() => setFullscreen(false)}>
                        关闭
                      </button>
                    </header>
                    <div className="wd-ow-modal-body">
                      <OfficialDocPaper doc={doc} template={template} />
                    </div>
                  </div>
                </div>,
                document.body,
              )
            : null}
        </section>
      );
    }

    if (streaming || (!failed && id !== '')) {
      return (
        <section ref={cardRef} className="wd-ow-card" data-source="official-doc-card" data-state="loading" data-ow-theme={theme}>
          <style>{docCardCss}</style>
          <div className="wd-ow-card-head">
            <span className="wd-ow-card-title">正在加载公文预览…</span>
          </div>
        </section>
      );
    }

    return <>{children}</>;
  };
}
