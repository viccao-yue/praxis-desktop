/**
 * 公文写作面板外壳样式（2026-10-27 第三轮需求②）：与 OCR/知识库页同一套
 * `--dsw-alias-*` 语义令牌与布局参数（320px 侧栏栅格、条目按钮、内容区 padding），
 * 不另起视觉风格。面板为自带样式的作用域组件（.wd-ow 前缀，与 .wd-ocr 同款做法）。
 */
export const writingCss = `
.wd-ow{display:grid;grid-template-columns:320px minmax(0,1fr);height:100%;min-height:0;background:var(--dsw-alias-bg-base,#ffffff);color:var(--dsw-alias-label-primary,#1f2329);font:14px/1.5 "PingFang SC","Microsoft YaHei",sans-serif}
.wd-ow *{box-sizing:border-box}
.wd-ow button:disabled{opacity:.55;cursor:default}
.wd-ow button:focus-visible{outline:2px solid rgba(37,99,235,.35);outline-offset:1px}
.wd-ow-sidebar{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dsw-alias-border-l2,#e2e4ea)}
.wd-ow-tabs{display:grid;gap:4px;padding:12px 10px 10px}
.wd-ow-tab{display:block;width:100%;text-align:left;cursor:pointer;border:0;border-radius:8px;background:transparent;padding:10px 12px;color:inherit;font:inherit;transition:background .12s ease}
.wd-ow-tab:hover{background:var(--dsw-alias-interactive-bg-hover,#eceef1)}
.wd-ow-tab.selected{background:var(--dsw-alias-interactive-bg-selected,var(--dsw-alias-interactive-bg-hover,#eceef1));font-weight:600;box-shadow:inset 3px 0 0 #2563eb}
.wd-ow-listlabel{display:block;padding:2px 14px 4px;color:var(--dsw-alias-label-tertiary,#667085);font-size:12px;flex-shrink:0}
.wd-ow-divider{height:1px;margin:0 12px 8px;background:var(--dsw-alias-border-l2,#e2e4ea);flex-shrink:0}
.wd-ow-list{flex:1;min-height:0;overflow:auto;padding:0 10px 20px;display:grid;grid-template-columns:minmax(0,1fr);gap:4px;align-content:start}
.wd-ow-item{display:flex;align-items:center;gap:6px;width:100%;cursor:pointer;border:0;border-radius:8px;background:transparent;padding:10px 12px;color:inherit;text-align:left;transition:background .12s ease}
.wd-ow-item:hover,.wd-ow-item.selected{background:var(--dsw-alias-interactive-bg-hover,#eceef1)}
.wd-ow-item.disabled{pointer-events:none;opacity:.55}
.wd-ow-item>span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-ow-item .del{flex-shrink:0;border:1px solid var(--dsw-alias-border-l2,#e2e4ea);background:var(--dsw-alias-bg-base,#ffffff);color:#c0392b;cursor:pointer;font-size:12px;padding:2px 8px;border-radius:6px}
.wd-ow-item .del:hover{border-color:#c0392b;background:rgba(192,57,43,.06)}
.wd-ow-item .del.armed{background:#c0392b;border-color:#c0392b;color:#ffffff;font-weight:600}
.wd-ow-sidehint{padding:6px 12px;color:var(--dsw-alias-label-tertiary,#667085);font-size:12px}
.wd-ow-content{min-width:0;min-height:0;overflow:auto;padding:28px clamp(20px,3vw,48px) 40px;display:flex;flex-direction:column;gap:16px}
.wd-ow-modal{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.4)}
.wd-ow-modal-card{width:min(520px,calc(100vw - 48px));display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-bg-base,#ffffff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:12px;padding:20px;box-shadow:0 12px 32px rgba(15,23,42,.18)}
.wd-ow-modal-card h4{margin:0;font-size:15px;font-weight:600}
.wd-ow-field select,.wd-ow-field textarea{width:100%;border:1px solid var(--dsw-alias-border-l2,#c9ccd4);border-radius:8px;padding:8px 10px;font:inherit;color:inherit;background:var(--dsw-alias-bg-base,#ffffff);transition:border-color .12s ease,box-shadow .12s ease}
.wd-ow-field select:focus,.wd-ow-field textarea:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.wd-ow-file{display:inline-flex;align-items:center;gap:6px;border:1px dashed var(--dsw-alias-border-l2,#c9ccd4);border-radius:8px;padding:6px 12px;cursor:pointer;font-size:13px;background:var(--dsw-alias-bg-layer-1,#fafbfc);transition:border-color .12s ease,background .12s ease}
.wd-ow-file:hover{border-color:#2563eb;background:#f5f8ff}
.wd-ow-file input{display:none}
.wd-ow-file.disabled{opacity:.55;cursor:default}
.wd-ow-chip{display:inline-flex;align-items:center;gap:6px;background:var(--dsw-alias-interactive-bg-hover,#eceef1);border-radius:999px;padding:3px 4px 3px 10px;font-size:12px;max-width:340px}
.wd-ow-chip>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-ow-chip button{border:0;background:transparent;color:#c0392b;cursor:pointer;font-size:12px;padding:0 6px;border-radius:999px}
.wd-ow-chip button:hover{background:rgba(192,57,43,.1)}
`;

