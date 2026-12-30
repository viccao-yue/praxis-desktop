import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BLOCK_KIND_LABELS,
  DOC_TYPE_LABELS,
  docTypeLabel,
  type DocBlock,
  type DocBlockKind,
  type DocTemplate,
  type OfficialDoc,
  type OfficialDocType,
} from '../types.js';
import { buildTemplateSampleDoc, listTemplates, resolveTemplate } from '../templates/index.js';
import {
  consumePendingOpenDocId,
  consumePendingOpenTemplates,
  downloadBase64Docx,
  officialDocApi,
  OPEN_DOC_EVENT,
  OPEN_TEMPLATES_EVENT,
  peekPendingWorkbenchTab,
  readFileAsBase64,
} from './api.js';
import { OfficialDocPaper } from './paper.js';
import { TemplateThumbnail } from './TemplateThumbnail.js';
import { owThemeVarsCss } from './theme.js';

export interface WorkbenchPanelProps {
  readonly openChatWithDoc?: (doc: OfficialDoc) => Promise<void> | void;
  readonly startDraftWithTemplate?: (template: DocTemplate) => Promise<void> | void;
}

const workbenchCss = `${owThemeVarsCss}
.wd-ow-wb{display:flex;height:100%;width:100%;background:var(--dsw-alias-bg-layer-0,#f9fafb);color:var(--dsw-alias-label-primary,#111827);font:13px/20px "PingFang SC","Microsoft YaHei",sans-serif;overflow:hidden}
.wd-ow-wb-side{width:288px;flex:0 0 288px;border-right:1px solid var(--dsw-alias-border-l2,#e5e7eb);display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1,#fff)}
.wd-ow-wb-tabs{display:flex;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);padding:8px 10px 0;gap:4px}
.wd-ow-wb-tab{flex:1;padding:7px 8px;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--ow-muted);font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.wd-ow-wb-tab[data-active="true"]{color:var(--ow-accent);border-bottom-color:var(--ow-accent)}
.wd-ow-wb-side-head{padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);display:flex;align-items:center;justify-content:space-between;gap:6px}
.wd-ow-wb-list{flex:1 1 auto;overflow:auto;padding:8px}
.wd-ow-wb-item{padding:10px 12px;border-radius:8px;cursor:pointer;margin-bottom:6px;border:1px solid transparent;background:transparent}
.wd-ow-wb-item-tpl{display:flex;align-items:flex-start;gap:10px}
.wd-ow-wb-item-tpl-info{flex:1 1 auto;min-width:0}
.wd-ow-wb-item:hover{background:rgba(127,127,127,0.08)}
.wd-ow-wb-item[data-active="true"]{background:var(--ow-accent-bg);border-color:var(--ow-accent-border)}
.wd-ow-wb-item-title{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-ow-wb-item-meta{font-size:11px;color:var(--ow-muted);margin-top:3px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.wd-ow-wb-main{flex:1 1 auto;display:flex;flex-direction:column;min-width:0;overflow:hidden}
.wd-ow-wb-bar{padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-1,#fff);display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.wd-ow-wb-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;background:var(--ow-accent-bg);color:var(--ow-accent-fg);border:1px solid var(--ow-accent-border)}
.wd-ow-wb-body{flex:1 1 auto;overflow:auto;min-height:0}
.wd-ow-wb-btn{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2937);font:inherit;font-size:12px;padding:5px 11px;border-radius:7px;cursor:pointer}
.wd-ow-wb-btn:hover{background:rgba(127,127,127,0.12)}
.wd-ow-wb-btn-primary{background:var(--ow-primary-bg);border-color:var(--ow-primary-bg);color:#ffffff}
.wd-ow-wb-btn-primary:hover{background:var(--ow-primary-hover)}
.wd-ow-wb-btn-danger{color:var(--ow-accent-fg);background:var(--ow-accent-bg);border-color:var(--ow-accent-border);font-weight:600}
.wd-ow-wb-select,.wd-ow-wb-input,.wd-ow-wb-textarea{border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:6px;padding:5px 8px;font:inherit;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111827)}
.wd-ow-wb-editor{max-width:860px;margin:16px auto;padding:0 16px 40px;display:flex;flex-direction:column;gap:12px}
.wd-ow-wb-block{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:8px;padding:10px;background:var(--dsw-alias-bg-layer-1,#fff);display:flex;flex-direction:column;gap:8px}
.wd-ow-wb-block-head{display:flex;align-items:center;gap:8px}
.wd-ow-wb-empty{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--ow-muted);gap:10px;padding:24px;text-align:center}
.wd-ow-wb-banner{padding:8px 16px;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.wd-ow-wb-banner-ok{background:var(--ow-ok-bg);color:var(--ow-ok-fg)}
.wd-ow-wb-banner-warn{background:var(--ow-warn-bg);color:var(--ow-warn-fg);border-bottom-color:var(--ow-warn-border)}
.wd-ow-tpl-spec{padding:12px 16px;background:var(--dsw-alias-bg-layer-1,#fff);border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px 16px;font-size:12px}
.wd-ow-tpl-spec-item strong{color:var(--ow-muted);font-weight:600;margin-right:4px}
`;

/** 汇总模板涉及的专用中文字体名（静态说明，不做易误判的浏览器本地字体探测）。 */
function requiredFontNames(template: DocTemplate): string[] {
  const names = new Set<string>([
    template.fonts.title.eastAsia,
    template.fonts.body.eastAsia,
    template.fonts.heading2.eastAsia,
  ]);
  if (template.electronicHeader) {
    names.add(template.electronicHeader.orgFont.eastAsia);
  }
  return [...names];
}

export function WorkbenchPanel({ openChatWithDoc, startDraftWithTemplate }: WorkbenchPanelProps): React.ReactElement {
  const [sideTab, setSideTab] = useState<'docs' | 'templates'>(() =>
    peekPendingWorkbenchTab() === 'templates' ? 'templates' : 'docs',
  );
  const [docs, setDocs] = useState<OfficialDoc[]>([]);
  const [templates, setTemplates] = useState<DocTemplate[]>(() => [...listTemplates()]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(() => listTemplates()[0]?.id ?? 'gb9704');
  const [importTemplateId, setImportTemplateId] = useState<string>(() => listTemplates()[0]?.id ?? 'gb9704');
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [editDraft, setEditDraft] = useState<OfficialDoc | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadAll = useCallback(async (focusId?: string) => {
    try {
      const [docList, tplList] = await Promise.all([officialDocApi.listDocs(), officialDocApi.listTemplates()]);
      setDocs(docList);
      if (tplList.length > 0) setTemplates(tplList);
      setSelectedId((prev) => {
        if (focusId && docList.some((d) => d.id === focusId)) return focusId;
        if (prev && docList.some((d) => d.id === prev)) return prev;
        return docList[0]?.id ?? null;
      });
      if (focusId) setSideTab('docs');
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '加载公文列表失败');
    }
  }, []);

  useEffect(() => {
    const pendingTpl = consumePendingOpenTemplates();
    if (pendingTpl.openTemplates) {
      setSideTab('templates');
      if (pendingTpl.templateId) setSelectedTemplateId(pendingTpl.templateId);
    }
    void loadAll(consumePendingOpenDocId());
  }, [loadAll]);

  useEffect(() => {
    const onOpenDoc = (event: Event) => {
      const docId = (event as CustomEvent<{ docId?: string }>).detail?.docId;
      void loadAll(docId);
    };
    const onOpenTemplates = (event: Event) => {
      const templateId = (event as CustomEvent<{ templateId?: string }>).detail?.templateId;
      consumePendingOpenTemplates();
      setSideTab('templates');
      if (templateId) setSelectedTemplateId(templateId);
    };
    window.addEventListener(OPEN_DOC_EVENT, onOpenDoc);
    window.addEventListener(OPEN_TEMPLATES_EVENT, onOpenTemplates);
    return () => {
      window.removeEventListener(OPEN_DOC_EVENT, onOpenDoc);
      window.removeEventListener(OPEN_TEMPLATES_EVENT, onOpenTemplates);
    };
  }, [loadAll]);

  const currentDoc = docs.find((d) => d.id === selectedId) ?? null;

  useEffect(() => {
    if (currentDoc) setEditDraft(currentDoc);
    else setEditDraft(null);
  }, [currentDoc?.id, currentDoc?.version]);

  const activeDoc = mode === 'edit' && editDraft ? editDraft : currentDoc;
  const activeTemplate = activeDoc
    ? templates.find((t) => t.id === activeDoc.templateId) ?? resolveTemplate(activeDoc.templateId)
    : templates[0] ?? resolveTemplate();

  const inspectedTemplate =
    templates.find((t) => t.id === selectedTemplateId) ?? templates[0] ?? resolveTemplate();
  const sampleDoc = useMemo(() => buildTemplateSampleDoc(inspectedTemplate), [inspectedTemplate]);
  const templateFonts = useMemo(() => requiredFontNames(inspectedTemplate), [inspectedTemplate]);

  const handleSave = async (docToSave: OfficialDoc, successText = '已保存新版本') => {
    setBusy(true);
    setNotice('');
    try {
      const saved = await officialDocApi.saveDoc({
        docId: docToSave.id,
        title: docToSave.title,
        docType: docToSave.docType,
        reserveHeaderSpace: docToSave.reserveHeaderSpace,
        blocks: docToSave.blocks,
      });
      setDocs((prev) => [saved, ...prev.filter((d) => d.id !== saved.id)]);
      setEditDraft(saved);
      setNotice(`${successText}（v${saved.version}）`);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCheck = async () => {
    if (!currentDoc) return;
    setBusy(true);
    setNotice('');
    try {
      const checked = await officialDocApi.checkDoc(currentDoc.id);
      setDocs((prev) => prev.map((d) => (d.id === checked.id ? checked : d)));
      const { errors, warnings, infos } = checked.checkReport.summary;
      setNotice(`检查完成：${errors} 错误 / ${warnings} 警告 / ${infos} 提示`);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '检查失败');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async () => {
    if (!currentDoc) return;
    setBusy(true);
    setNotice('');
    try {
      const res = await officialDocApi.exportDoc(currentDoc.id);
      downloadBase64Docx(res);
      setNotice(`已导出 ${res.fileName}`);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '导出失败');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setNotice('');
    try {
      const base64 = await readFileAsBase64(file);
      const created = await officialDocApi.importDocx(file.name, base64, importTemplateId);
      setDocs((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setSideTab('docs');
      setMode('preview');
      setNotice(`已按「${resolveTemplate(created.templateId).name}」导入「${created.title}」（${created.blocks.length} 块）`);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '导入 .docx 失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      setTimeout(() => setConfirmDeleteId((cur) => (cur === id ? null : cur)), 4000);
      return;
    }
    setConfirmDeleteId(null);
    setBusy(true);
    try {
      await officialDocApi.deleteDoc(id);
      const next = docs.filter((d) => d.id !== id);
      setDocs(next);
      setSelectedId(next[0]?.id ?? null);
      setNotice('已删除公文');
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  const updateBlock = (index: number, patch: Partial<DocBlock>) => {
    if (!editDraft) return;
    const next = editDraft.blocks.map((b, i) => (i === index ? { ...b, ...patch } : b));
    setEditDraft({ ...editDraft, blocks: next });
  };

  const addBlock = (afterIndex: number) => {
    if (!editDraft) return;
    const newBlock: DocBlock = {
      id: `b_manual_${Date.now().toString(36)}`,
      kind: 'paragraph',
      text: '',
    };
    const next = [...editDraft.blocks];
    next.splice(afterIndex + 1, 0, newBlock);
    setEditDraft({ ...editDraft, blocks: next });
  };

  const removeBlock = (index: number) => {
    if (!editDraft) return;
    setEditDraft({ ...editDraft, blocks: editDraft.blocks.filter((_, i) => i !== index) });
  };

  return (
    <div className="wd-ow-wb" data-source="official-doc-workbench">
      <style>{workbenchCss}</style>

      <aside className="wd-ow-wb-side">
        <div className="wd-ow-wb-tabs">
          <button
            type="button"
            className="wd-ow-wb-tab"
            data-active={sideTab === 'docs' ? 'true' : 'false'}
            onClick={() => setSideTab('docs')}
          >
            公文库 ({docs.length})
          </button>
          <button
            type="button"
            className="wd-ow-wb-tab"
            data-active={sideTab === 'templates' ? 'true' : 'false'}
            onClick={() => setSideTab('templates')}
          >
            模板库 ({templates.length})
          </button>
        </div>

        {sideTab === 'docs' ? (
          <>
            <div className="wd-ow-wb-side-head">
              <select
                className="wd-ow-wb-select"
                style={{ maxWidth: '132px', fontSize: '11px' }}
                value={importTemplateId}
                title="导入 .docx 时绑定的目标模板"
                onChange={(e) => setImportTemplateId(e.target.value)}
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <button type="button" className="wd-ow-wb-btn" onClick={() => fileInputRef.current?.click()} disabled={busy}>
                导入
              </button>
              <button type="button" className="wd-ow-wb-btn" onClick={() => void loadAll()} disabled={busy}>
                刷新
              </button>
              <input ref={fileInputRef} type="file" accept=".docx" style={{ display: 'none' }} onChange={(e) => void handleImport(e)} />
            </div>

            <div className="wd-ow-wb-list">
              {docs.length === 0 ? (
                <div style={{ padding: '20px 10px', color: '#6b7280', fontSize: '12px', textAlign: 'center' }}>
                  暂无公文。可切到「模板库」预览版式并发起对话起草，或点击上方「导入」上传已有 `.docx`。
                </div>
              ) : (
                docs.map((item) => {
                  const { errors, warnings } = item.checkReport.summary;
                  const tpl = templates.find((t) => t.id === item.templateId) ?? resolveTemplate(item.templateId);
                  return (
                    <div
                      key={item.id}
                      className="wd-ow-wb-item"
                      data-active={item.id === selectedId ? 'true' : 'false'}
                      onClick={() => {
                        setSelectedId(item.id);
                        setMode('preview');
                      }}
                    >
                      <div className="wd-ow-wb-item-title">{item.title.replace(/\\r\\n|\\n|\r?\n/g, '')}</div>
                      <div className="wd-ow-wb-item-meta">
                        <span>{docTypeLabel(item.docType)}</span>
                        <span>· {tpl.name}</span>
                        <span>· v{item.version}</span>
                        <span style={{ color: errors > 0 ? 'var(--ow-err-fg)' : warnings > 0 ? 'var(--ow-warn-fg)' : 'var(--ow-ok-fg)' }}>
                          {errors > 0 ? `${errors}错` : warnings > 0 ? `${warnings}提醒` : '通过'}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="wd-ow-wb-list">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="wd-ow-wb-item wd-ow-wb-item-tpl"
                data-active={tpl.id === inspectedTemplate.id ? 'true' : 'false'}
                onClick={() => setSelectedTemplateId(tpl.id)}
              >
                <TemplateThumbnail template={tpl} width={34} height={48} />
                <div className="wd-ow-wb-item-tpl-info">
                  <div className="wd-ow-wb-item-title">{tpl.name}</div>
                  <div className="wd-ow-wb-item-meta">
                    <span>{tpl.electronicHeader ? '含电子红头' : '无电子红头（实体红头留白）'}</span>
                    <span>· 行距 {tpl.lineSpacingPt}pt</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </aside>

      <main className="wd-ow-wb-main">
        {sideTab === 'templates' ? (
          <>
            <div className="wd-ow-wb-bar">
              <span className="wd-ow-wb-pill">{inspectedTemplate.name}</span>
              <span style={{ fontSize: '12px', color: '#6b7280' }}>
                ID: <code>{inspectedTemplate.id}</code>
              </span>
              {startDraftWithTemplate ? (
                <button
                  type="button"
                  className="wd-ow-wb-btn wd-ow-wb-btn-primary"
                  style={{ marginLeft: 'auto' }}
                  onClick={() => {
                    void startDraftWithTemplate(inspectedTemplate);
                    setNotice(`已将「${inspectedTemplate.name}」起草配方填入当前会话输入框`);
                  }}
                >
                  用此模板去对话起草
                </button>
              ) : null}
            </div>

            <div className="wd-ow-tpl-spec">
              <div className="wd-ow-tpl-spec-item">
                <strong>页边距：</strong>上{inspectedTemplate.marginMm.top} / 下{inspectedTemplate.marginMm.bottom} / 左
                {inspectedTemplate.marginMm.left} / 右{inspectedTemplate.marginMm.right} mm
              </div>
              <div className="wd-ow-tpl-spec-item">
                <strong>行距与字号：</strong>固定 {inspectedTemplate.lineSpacingPt}pt · 标题 {inspectedTemplate.fonts.title.eastAsia}{' '}
                {inspectedTemplate.fonts.title.sizePt}pt · 正文 {inspectedTemplate.fonts.body.eastAsia}{' '}
                {inspectedTemplate.fonts.body.sizePt}pt
              </div>
              <div className="wd-ow-tpl-spec-item">
                <strong>红头模式：</strong>
                {inspectedTemplate.electronicHeader
                  ? '电子红头（红头发文机关 + 发文字号 + 红线，可选密级/签发人）'
                  : `无电子红头（发文类标题前空 ${inspectedTemplate.titleBlankLinesBefore} 行套实体红头纸）`}
              </div>
              <div className="wd-ow-tpl-spec-item">
                <strong>支持板块：</strong>
                {inspectedTemplate.allowedBlocks.map((k) => BLOCK_KIND_LABELS[k]).join('、')}
              </div>
              <div className="wd-ow-tpl-spec-item">
                <strong>字体说明：</strong>
                导出 `.docx` 使用 {templateFonts.join('、')}，本机安装对应公文字体后在 WPS / Word 中可精确还原版式。
              </div>
            </div>

            <div className="wd-ow-wb-body">
              <OfficialDocPaper doc={sampleDoc} template={inspectedTemplate} />
            </div>
          </>
        ) : activeDoc ? (
          <>
            <div className="wd-ow-wb-bar">
              <span className="wd-ow-wb-pill" title="公文创建后模板即锁定，不可切换">
                模板：{activeTemplate.name}
              </span>

              {activeTemplate.titleBlankLinesBefore > 0 ? (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px' }}>
                  <input
                    type="checkbox"
                    checked={activeDoc.reserveHeaderSpace}
                    disabled={busy}
                    onChange={(e) => {
                      const updated: OfficialDoc = { ...activeDoc, reserveHeaderSpace: e.target.checked };
                      setEditDraft(updated);
                      if (mode === 'preview') void handleSave(updated, e.target.checked ? '已开启红头留白' : '已关闭红头留白');
                    }}
                  />
                  套红头留白（空{activeTemplate.titleBlankLinesBefore}行）
                </label>
              ) : null}

              <button
                type="button"
                className="wd-ow-wb-btn"
                onClick={() => setMode((m) => (m === 'preview' ? 'edit' : 'preview'))}
              >
                {mode === 'preview' ? '人工编辑' : '返回预览'}
              </button>

              {mode === 'edit' && editDraft ? (
                <button
                  type="button"
                  className="wd-ow-wb-btn wd-ow-wb-btn-primary"
                  disabled={busy}
                  onClick={() => void handleSave(editDraft)}
                >
                  保存新版本
                </button>
              ) : null}

              <button type="button" className="wd-ow-wb-btn" disabled={busy} onClick={() => void handleCheck()}>
                规范检查
              </button>

              <button type="button" className="wd-ow-wb-btn wd-ow-wb-btn-primary" disabled={busy} onClick={() => void handleExport()}>
                导出 .docx
              </button>

              {openChatWithDoc ? (
                <button
                  type="button"
                  className="wd-ow-wb-btn"
                  onClick={() => {
                    void openChatWithDoc(activeDoc);
                    setNotice(`已切回对话，可引用公文 ID：${activeDoc.id} 继续让 AI 修改`);
                  }}
                >
                  在对话中继续修改
                </button>
              ) : null}

              <button
                type="button"
                className="wd-ow-wb-btn wd-ow-wb-btn-danger"
                style={{ marginLeft: 'auto' }}
                disabled={busy}
                onClick={() => void handleDelete(activeDoc.id)}
              >
                {confirmDeleteId === activeDoc.id ? '确认删除' : '删除'}
              </button>
            </div>

            {notice ? (
              <div className="wd-ow-wb-banner wd-ow-wb-banner-ok">
                {notice}
              </div>
            ) : null}

            {activeDoc.checkReport.issues.length > 0 ? (
              <div className="wd-ow-wb-banner wd-ow-wb-banner-warn">
                <strong>
                  规范检查（{activeDoc.checkReport.summary.errors} 错 / {activeDoc.checkReport.summary.warnings} 提醒 /{' '}
                  {activeDoc.checkReport.summary.infos} 提示）：
                </strong>
                {activeDoc.checkReport.issues.slice(0, 4).map((i, idx) => (
                  <span key={idx} style={{ marginLeft: '10px' }}>
                    [{i.rule}] {i.message}
                  </span>
                ))}
              </div>
            ) : null}

            <div className="wd-ow-wb-body">
              {mode === 'preview' ? (
                <OfficialDocPaper doc={activeDoc} template={activeTemplate} />
              ) : editDraft ? (
                <div className="wd-ow-wb-editor">
                  <div className="wd-ow-wb-block">
                    <div className="wd-ow-wb-block-head">
                      <strong>标题与文种</strong>
                      <select
                        className="wd-ow-wb-select"
                        value={editDraft.docType}
                        onChange={(e) => setEditDraft({ ...editDraft, docType: e.target.value as OfficialDocType })}
                      >
                        {Object.entries(DOC_TYPE_LABELS).map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <span style={{ fontSize: '11px', color: '#6b7280', marginLeft: 'auto' }}>
                        ID: {editDraft.id} · 模板已锁定（{activeTemplate.name}）
                      </span>
                    </div>
                    <textarea
                      className="wd-ow-wb-textarea"
                      rows={2}
                      value={editDraft.title}
                      placeholder="输入公文标题（换行表示双行标题）"
                      onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                    />
                  </div>

                  {editDraft.blocks.map((block, index) => (
                    <div key={block.id} className="wd-ow-wb-block">
                      <div className="wd-ow-wb-block-head">
                        <select
                          className="wd-ow-wb-select"
                          value={block.kind}
                          onChange={(e) => {
                            const kind = e.target.value as DocBlockKind;
                            updateBlock(index, { kind, level: kind === 'heading' ? block.level ?? 1 : undefined });
                          }}
                        >
                          {activeTemplate.allowedBlocks.map((k) => (
                            <option key={k} value={k}>
                              {BLOCK_KIND_LABELS[k]}
                            </option>
                          ))}
                        </select>

                        {block.kind === 'heading' ? (
                          <select
                            className="wd-ow-wb-select"
                            value={block.level ?? 1}
                            onChange={(e) => updateBlock(index, { level: Number(e.target.value) as 1 | 2 | 3 | 4 })}
                          >
                            <option value={1}>一级（一、）</option>
                            <option value={2}>二级（（一））</option>
                            <option value={3}>三级（1.）</option>
                            <option value={4}>四级（（1））</option>
                          </select>
                        ) : null}

                        <span style={{ fontSize: '11px', color: '#9ca3af' }}>{block.id}</span>
                        <button type="button" className="wd-ow-wb-btn" style={{ marginLeft: 'auto' }} onClick={() => addBlock(index)}>
                          + 下方加段
                        </button>
                        <button type="button" className="wd-ow-wb-btn wd-ow-wb-btn-danger" onClick={() => removeBlock(index)}>
                          删除块
                        </button>
                      </div>

                      {block.kind === 'table' ? (
                        <div style={{ fontSize: '12px', color: '#6b7280' }}>
                          表格块（{block.table?.headers.length ?? 0} 列 × {block.table?.rows.length ?? 0} 行；可在对话中让 AI 按 blockId{' '}
                          <code>{block.id}</code> 精确编辑）
                        </div>
                      ) : (
                        <textarea
                          className="wd-ow-wb-textarea"
                          rows={block.kind === 'paragraph' ? 3 : 2}
                          value={block.text}
                          onChange={(e) => updateBlock(index, { text: e.target.value })}
                        />
                      )}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <div className="wd-ow-wb-empty">
            <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--dsw-alias-label-primary,#111827)' }}>
              公文工作台（模板预览 · 纸面预览 · 人工精修 · 导出）
            </div>
            <div>点击左侧「模板库」查看各类公文版式样例，或在对话中让 AI 起草公文后于此统一管理。</div>
          </div>
        )}
      </main>
    </div>
  );
}
