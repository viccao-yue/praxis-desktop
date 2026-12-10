import { controlsCss, modalCss } from 'workdsh-ui';

/**
 * Knowledge panel styles. Token-driven, following the shared UI-DESIGN
 * convention: every colour is a `--dsw-alias-*` semantic token so the panel
 * inherits light/dark and never ships a second visual language (the OCR panel
 * is the structural precedent; class prefix differs so the two never collide).
 */
export const kbCss = `${modalCss}
${controlsCss}

.wd-kb{display:grid;grid-template-columns:320px minmax(0,1fr);height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.5 "PingFang SC","Microsoft YaHei",sans-serif}
.wd-kb *{box-sizing:border-box}
.wd-kb-sidebar{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dsw-alias-border-l2)}
.wd-kb-sidebar>header{display:flex;align-items:center;gap:10px;height:70px;padding:0 18px}
.wd-kb-sidebar h1{margin:0;font-size:24px}
/* 单人模式徽标（governance-optional §5 UI 行）：常驻、可悬停查看语义说明 */
.wd-kb-mode-badge{margin-left:10px;font-size:11px;font-weight:500;color:var(--dsw-alias-label-tertiary);border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px 8px;vertical-align:middle;white-space:nowrap}
.wd-kb-nav-toggle{display:none}
.wd-kb-list{flex:1;min-height:0;overflow:auto;padding:0 10px 20px;display:grid;gap:4px;align-content:start}
.wd-kb-item{display:grid;gap:4px;width:100%;text-align:left;cursor:pointer;border:0;border-radius:8px;background:transparent;padding:10px 12px;color:inherit}
.wd-kb-item:hover,.wd-kb-item.selected{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-item strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-kb-item small{color:var(--dsw-alias-label-tertiary)}
/* 已归档分组：归档库从正常列表收进独立目录，行内提供「恢复」 */
.wd-kb-group{display:grid;gap:4px;margin-top:10px;border-top:1px solid var(--dsw-alias-border-l2);padding-top:8px}
.wd-kb-group>summary{display:flex;align-items:center;gap:8px;padding:6px 12px;cursor:pointer;list-style:none;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wd-kb-group>summary::-webkit-details-marker{display:none}
.wd-kb-group>summary::before{content:"▸";font-size:10px}
.wd-kb-group[open]>summary::before{content:"▾"}
.wd-kb-group>summary small{margin-left:auto}
.wd-kb-item-archived{display:flex;align-items:center;gap:6px;padding:0 6px 0 0;cursor:default}
.wd-kb-item-archived .wd-kb-item-main{flex:1;min-width:0;display:grid;gap:4px;text-align:left;border:0;border-radius:8px;background:transparent;padding:8px 12px;color:inherit;font:inherit;cursor:pointer}
.wd-kb-item-archived .wd-kb-item-main:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-item-archived .wd-kb-item-main strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-kb-item-archived .wd-kb-item-main small{color:var(--dsw-alias-label-tertiary)}
.wd-kb-restore{flex:none;font-size:12px;padding:3px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-kb-restore:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.wd-kb-restore:disabled{opacity:.5;cursor:not-allowed}
.wd-kb-status{font-style:normal;border-radius:10px;padding:1px 8px;font-size:12px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.wd-kb-status.ready{color:#4bbf82;border-color:#2f6b4a}
.wd-kb-status.failed{color:#ff7979;border-color:#7a3b3b}
.wd-kb-status.pending,.wd-kb-status.parsing,.wd-kb-status.indexing{color:#e9ad5e;border-color:#72552c}
.wd-kb-content{min-width:0;min-height:0;overflow:auto;padding:30px clamp(20px,3vw,48px)}
.wd-kb-content h2{margin:0 0 18px;font-size:24px}
.wd-kb-head{display:flex;align-items:baseline;gap:12px;margin-bottom:14px;flex-wrap:wrap}
.wd-kb-head h2{margin:0;font-size:22px;font-weight:600;letter-spacing:-.01em}
.wd-kb-head span{margin-right:auto;font-size:12px;color:var(--dsw-alias-label-tertiary)}
/* 库描述：内容头下方的库元数据，弱化展示，不参与检索 */
.wd-kb-desc{margin:0 0 16px;padding:10px 14px;border-left:2px solid var(--dsw-alias-border-l2);border-radius:0 8px 8px 0;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:13px;white-space:pre-wrap;word-break:break-word;max-width:860px}
/* 页签栏：底部分割线 + 胶囊态激活 */
.wd-kb-tabs{display:flex;gap:4px;margin-bottom:18px;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l2);flex-wrap:wrap}
.wd-kb-tabs button{cursor:pointer;border:1px solid transparent;background:transparent;border-radius:8px;padding:6px 14px;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;font-weight:500;transition:background .15s ease,color .15s ease}
.wd-kb-tabs button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-kb-tabs button.active{background:var(--dsw-alias-interactive-bg-selected);border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font-weight:600}
.wd-kb-actions{display:flex;gap:8px;margin-bottom:18px;flex-wrap:wrap}
.wd-kb-actions button{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:7px 13px;color:inherit}
.wd-kb-actions button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-actions button:disabled{opacity:.6;cursor:default}
.wd-kb-doc{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;margin-bottom:10px;display:grid;gap:6px}
.wd-kb-doc header{display:flex;align-items:center;gap:10px}
.wd-kb-doc header strong{min-width:0;flex:1 1 auto;margin-right:auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-kb-doc header .wd-kb-status,.wd-kb-doc header .wd-kb-preview-toggle{flex-shrink:0}
.wd-kb-doc small{color:var(--dsw-alias-label-tertiary)}
.wd-kb-failure{color:#ff9d9d;font-size:12px}
.wd-kb-warning{color:#e9ad5e;font-size:12px}
.wd-kb-cite{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;margin-bottom:10px;display:grid;gap:6px}
.wd-kb-cite header{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wd-kb-cite header strong{margin-right:auto;color:var(--dsw-alias-label-primary);font-size:14px}
.wd-kb-cite blockquote{margin:0;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary)}
.wd-kb-answer{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:18px;white-space:pre-wrap;word-break:break-word;margin-bottom:14px}
.wd-kb-state{max-width:640px;margin:40px auto;padding:32px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;text-align:center;color:var(--dsw-alias-label-tertiary)}
.wd-kb-error{padding:11px 16px;border-radius:8px;background:#452424;color:#ffb0b0;margin-bottom:16px}
/* 可关闭提示条：提示文字与 × 同行，长文案自动换行 */
.wd-kb-notice{display:flex;align-items:flex-start;gap:10px;margin-bottom:16px}
.wd-kb-notice-text{flex:1 1 auto;min-width:0;white-space:pre-wrap;word-break:break-word}
.wd-kb-notice-close{flex:none;cursor:pointer;border:0;background:none;padding:0 2px;font:inherit;font-size:15px;line-height:1.2;color:inherit;opacity:.75}
.wd-kb-notice-close:hover{opacity:1}
.wd-kb-card{max-width:720px;margin:0 auto;padding:4px 0}
.wd-kb-card h2{margin:0 0 8px;font-size:20px}
.wd-kb-card h3{margin:18px 0 10px;font-size:16px}
.wd-kb-card p{margin:0 0 12px;color:var(--dsw-alias-label-tertiary)}
.wd-kb-card code{padding:2px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}
.wd-kb-field{display:grid;gap:6px;margin-bottom:14px}
.wd-kb-field>span{font-size:12px;color:var(--dsw-alias-label-secondary)}
.wd-kb-field input,.wd-kb-field select,.wd-kb-field textarea{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:8px 10px;font:inherit;max-width:420px}
.wd-kb-field textarea{max-width:none;min-height:90px;resize:vertical}
.wd-kb-field input:disabled,.wd-kb-field select:disabled,.wd-kb-field textarea:disabled{opacity:.6}
.wd-kb-switch{display:flex;align-items:center;gap:8px;margin-bottom:14px;font-size:13px;color:var(--dsw-alias-label-primary)}
.wd-kb-save{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:7px 13px;color:inherit}
.wd-kb-save:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-save:disabled{opacity:.6;cursor:default}
.wd-kb-link{cursor:pointer;border:0;background:none;padding:0;color:var(--dsw-alias-label-primary);text-decoration:underline;font:inherit;font-size:12px}
.wd-kb-ok{color:#4bbf82;font-size:12px}
.wd-kb-muted{color:var(--dsw-alias-label-tertiary);font-size:12px}
.wd-kb-hint{display:grid;gap:4px;padding:10px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;color:var(--dsw-alias-label-tertiary);font-size:12px;margin-bottom:12px}
.wd-kb-form{display:flex;gap:8px;margin-bottom:16px;max-width:640px}
/* 必填元数据输入与元数据过滤行：按钮行下方的弱化辅助行，
   控件与 .wd-kb-field 同一令牌语言（边框/圆角/背景/字号），不再内联样式突兀呈现；
   不换行（2026-11-11 用户指令）：过滤时「填写元数据/清除过滤」与控件保持同一水平线 */
.wd-kb-meta{display:flex;align-items:center;flex-wrap:nowrap;gap:8px;margin:-6px 0 16px}
.wd-kb-meta>label{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);min-width:0}
.wd-kb-meta input,.wd-kb-meta select{min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:6px 10px;font:inherit;font-size:12px}
.wd-kb-meta input{width:150px;min-width:90px}
.wd-kb-meta select{max-width:170px}
.wd-kb-meta input:disabled,.wd-kb-meta select:disabled{opacity:.6}
.wd-kb-meta button{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:5px 12px;color:inherit;font:inherit;font-size:12px;white-space:nowrap}
.wd-kb-meta button:hover{background:var(--dsw-alias-interactive-bg-hover)}
/* 元数据填写弹窗：复用 .wd-kb-modal 体系；键名带必填/选填徽标 */
.wd-kb-meta-modal{min-width:380px;max-width:520px}
.wd-kb-meta-modal .wd-kb-modal-list{display:flex;flex-direction:column;gap:10px;max-height:52vh;overflow:auto}
.wd-kb-meta-modal .wd-kb-field span{display:flex;align-items:center;gap:8px}
.wd-kb-meta-badge{font-style:normal;font-size:11px;border-radius:9px;padding:0 7px;line-height:17px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-3);border:1px solid var(--dsw-alias-border-l2)}
.wd-kb-meta-badge.required{color:var(--dsw-alias-status-danger-label,#b3261e);border-color:currentColor}
/* 文档行元数据 chip：与 wd-kb-status 徽标同语言 */
.wd-kb-meta-tag{flex:none;font-style:normal;font-size:11px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:1px 8px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 侧栏建库/设置/删除按钮行（v11 三按钮）：与列表左右内边距对齐，建库按钮略宽 */
.wd-kb-sidebar>.wd-kb-form{padding:0 10px;margin-bottom:8px;max-width:none}
.wd-kb-sidebar>.wd-kb-form button{flex:1;padding:7px 6px}
.wd-kb-sidebar>.wd-kb-form button:first-child{flex:1.4}
.wd-kb-form input[type="text"],.wd-kb-form input[type="search"]{flex:1;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:8px 10px;font:inherit}
.wd-kb-form button{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:7px 13px;color:inherit;white-space:nowrap}
.wd-kb-form button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-form button:disabled{opacity:.6;cursor:default}
/* 批量上传进度：条 + 计数文案，沿用表单宽度与令牌色；不再伪造字节级进度 */
.wd-kb-progress{display:grid;gap:6px;max-width:640px;margin-bottom:12px}
.wd-kb-progress-bar{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.wd-kb-progress-bar>i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-label-primary);transition:width .2s ease}
.wd-kb-progress>span{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wd-kb-session{display:flex;flex-direction:column;gap:6px;max-width:640px;margin-bottom:10px}
.wd-kb-session>span{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wd-kb-chunk{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;margin-bottom:10px}
.wd-kb-chunk small{display:block;color:var(--dsw-alias-label-tertiary);margin-bottom:6px}
.wd-kb-chunk pre{margin:0;white-space:pre-wrap;word-break:break-word;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}
.wd-kb-preview-toggle{flex:none;font-size:12px;padding:2px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-kb-preview-toggle:hover{background:var(--dsw-alias-bg-layer-2)}
.wd-kb-preview{border-top:1px solid var(--dsw-alias-border-l2);padding-top:10px;display:grid;gap:8px}
/* 登记选择弹框：遮罩 + 居中受限高对话框，Escape/点击遮罩关闭 */
.wd-kb-modal-mask{position:fixed;inset:0;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;z-index:60}
.wd-kb-modal{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:16px;color:var(--dsw-alias-label-primary);width:min(560px,calc(100vw - 32px));max-height:min(720px,calc(100vh - 48px));display:flex;flex-direction:column;padding:18px 20px;gap:10px;overflow-y:auto}
/* 内容超高时操作行保持在可视弹窗内（alpha.18 用户指令：取消/保存落在弹窗上） */
.wd-kb-modal-actions{display:flex;justify-content:flex-end;gap:8px;position:sticky;bottom:-18px;margin:2px -20px -18px;padding:10px 20px 16px;background:var(--dsw-alias-bg-layer-1);border-top:1px solid var(--dsw-alias-border-l2)}
.wd-kb-modal header{display:flex;align-items:center;gap:10px}
.wd-kb-modal header h3{margin:0;font-size:16px;font-weight:600;margin-right:auto}
.wd-kb-modal-close{border:none;background:transparent;color:var(--dsw-alias-label-secondary);font-size:18px;cursor:pointer;padding:4px 8px;border-radius:8px}
.wd-kb-modal-close:hover{background:var(--dsw-alias-bg-layer-2)}
.wd-kb-modal-list{overflow:auto;display:grid;gap:6px;min-height:0}
.wd-kb-modal-row{display:flex;align-items:center;gap:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:8px 12px}
.wd-kb-modal-row .wd-kb-modal-name{margin-right:auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-kb-modal-row small{color:var(--dsw-alias-label-tertiary);flex:none}
.wd-kb-modal-row button{flex:none;font-size:12px;padding:3px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-kb-modal-row button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.wd-kb-modal-row button:disabled{opacity:.5;cursor:not-allowed}
.wd-kb-modal-row input{flex:1;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:8px 10px;font:inherit}
.wd-kb-modal-row input:disabled{opacity:.6}
/* 登记选择器：保留资料库目录层级 + 文件复选 + 批量登记。
   文件夹行用 disclosure + 级联复选；文件行是 label，整行可点选。 */
.wd-kb-picker{width:min(640px,calc(100vw - 32px));max-height:min(680px,calc(100vh - 48px))}
.wd-kb-picker-bar{display:flex;align-items:center;gap:12px;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.wd-kb-picker-bar .wd-kb-muted{margin-left:auto}
.wd-kb-picker-all{display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer}
.wd-kb-modal-file{cursor:pointer}
.wd-kb-modal-file.disabled{cursor:not-allowed;opacity:.55}
.wd-kb-modal-folder{background:var(--dsw-alias-bg-layer-2)}
.wd-kb-modal-row input[type="checkbox"]{flex:none;width:15px;height:15px;min-width:0;margin:0;padding:0;border:0;background:none;accent-color:var(--dsw-alias-label-primary);cursor:inherit}
.wd-kb-modal-row .wd-kb-modal-disclosure{flex:none;width:20px;height:20px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1;cursor:pointer;border-radius:4px}
.wd-kb-modal-row .wd-kb-modal-disclosure:hover{background:var(--dsw-alias-interactive-bg-hover)}
/* 删除确认弹框：动作行右对齐；危险按钮与行内删除按钮共用 wd-kb-danger 危险色 */
.wd-kb-modal-actions button{font-size:13px;padding:7px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-kb-modal-actions button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-modal-actions button:disabled{opacity:.5;cursor:not-allowed}
.wd-kb-danger{color:#ff9d9d}
/* 行内删除按钮（恢复旁）：与恢复按钮同款，仅文字红色，悬停背景保持恢复按钮一致 */
.wd-kb-restore.wd-kb-danger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.wd-kb-danger:hover:not(:disabled){background:#452424}
.wd-kb-danger:disabled{cursor:not-allowed}
/* 成员授权面板：成员行 + 权限勾选，沿用列表行的令牌与圆角语言 */
/* 文件管理器视图（M2ex 界面优化）：顶部操作栏 + 一体化浏览容器 */
.wd-kb-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px}
.wd-kb-toolbar-group{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wd-kb-btn{display:inline-flex;align-items:center;gap:6px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:8px;padding:6px 12px;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.3;white-space:nowrap;transition:background .15s ease,border-color .15s ease}
.wd-kb-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-btn:disabled{opacity:.5;cursor:not-allowed}
.wd-kb-btn.primary{background:var(--dsw-alias-interactive-bg-selected);border-color:var(--dsw-alias-border-l1);font-weight:600}
.wd-kb-btn.primary:hover:not(:disabled){filter:brightness(1.06)}
.wd-kb-select{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:6px 10px;font:inherit;font-size:13px;cursor:pointer}
.wd-kb-explorer{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.wd-kb-explorer-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 14px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-kb-crumbs{display:flex;align-items:center;flex-wrap:wrap;gap:3px;min-width:0;font-size:13px;color:var(--dsw-alias-label-secondary)}
.wd-kb-crumbs button{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:4px 7px;border-radius:6px;max-width:18em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:background .12s ease,color .12s ease}
.wd-kb-crumbs button:hover:not([data-current]){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-kb-crumbs button[data-current]{color:var(--dsw-alias-label-primary);font-weight:600;cursor:default}
.wd-kb-crumbs .sep{opacity:.45;font-size:12px;user-select:none}
.wd-kb-crumbs-up{margin-left:4px;border:1px solid var(--dsw-alias-border-l2)!important;background:var(--dsw-alias-bg-layer-1)!important;font-size:12px!important;padding:3px 8px!important}
.wd-kb-explorer-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto}
.wd-kb-toggle{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;user-select:none}
.wd-kb-toggle input[type="checkbox"]{margin:0;accent-color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-kb-search-box{position:relative;display:inline-flex;align-items:center}
.wd-kb-search-box svg{position:absolute;left:9px;color:var(--dsw-alias-label-tertiary);pointer-events:none}
.wd-kb-search-box input{width:190px;padding:5px 10px 5px 28px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;transition:border-color .15s ease,width .2s ease}
.wd-kb-search-box input:focus{outline:none;border-color:var(--dsw-alias-border-l1);width:220px}
.wd-kb-batch{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 14px;background:var(--dsw-alias-interactive-bg-selected);border-bottom:1px solid var(--dsw-alias-border-l2);font-size:12px}
.wd-kb-batch strong{font-weight:600;margin-right:4px}
.wd-kb-batch button{padding:4px 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.wd-kb-batch button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-batch button:disabled{opacity:.45;cursor:not-allowed}
.wd-kb-batch button.wd-kb-danger{color:#ff7979;border-color:rgba(255,121,121,.35)}
.wd-kb-batch-clear{margin-left:auto;border:0!important;background:transparent!important;color:var(--dsw-alias-label-secondary)!important;text-decoration:underline}
.wd-kb-explorer-head{display:flex;align-items:center;gap:12px;padding:7px 14px;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:12px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-1);user-select:none}
.wd-kb-explorer-head label{display:inline-flex;align-items:center;gap:8px;cursor:pointer;color:var(--dsw-alias-label-secondary)}
.wd-kb-explorer-head input[type="checkbox"]{margin:0;accent-color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-kb-explorer-head .wd-kb-head-count{margin-left:auto}
.wd-kb-explorer-list{display:flex;flex-direction:column}
.wd-kb-item-wrap{border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-kb-item-wrap:last-child{border-bottom:0}
.wd-kb-item-row{display:flex;align-items:center;gap:10px;padding:10px 14px;transition:background .12s ease}
.wd-kb-item-row.is-folder{cursor:pointer}
.wd-kb-item-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-item-row[data-picked]{background:var(--dsw-alias-interactive-bg-selected)}
.wd-kb-item-row input[type="checkbox"]{flex:none;width:15px;height:15px;margin:0;accent-color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-kb-row-icon{flex:none;width:28px;height:28px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.wd-kb-row-icon.folder{color:#e0a444;background:rgba(224,164,68,.12)}
.wd-kb-row-icon.file{color:var(--dsw-alias-label-secondary)}
.wd-kb-row-main{flex:1 1 auto;min-width:0;display:grid;gap:2px}
.wd-kb-row-title{display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:wrap}
.wd-kb-row-title strong{font-size:13.5px;font-weight:500;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-kb-item-row.is-folder .wd-kb-row-title strong{font-weight:600}
.wd-kb-row-sub{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wd-kb-row-pill{font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2);white-space:nowrap}
.wd-kb-row-pill.bad{color:#ff7979;border-color:rgba(255,121,121,.4);background:rgba(255,121,121,.08)}
.wd-kb-row-pill.archived{color:var(--dsw-alias-label-secondary);border-style:dashed}
.wd-kb-row-actions{flex:none;display:inline-flex;align-items:center;gap:5px;margin-left:auto}
.wd-kb-row-btn{font-size:12px;padding:4px 9px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}
.wd-kb-row-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.wd-kb-row-btn:disabled{opacity:.45;cursor:not-allowed}
.wd-kb-row-btn.wd-kb-danger{color:#ff7979}
.wd-kb-row-btn.wd-kb-danger:hover:not(:disabled){background:rgba(255,121,121,.12);border-color:rgba(255,121,121,.4)}
.wd-kb-row-alerts{padding:0 14px 10px 52px;display:grid;gap:3px}
.wd-kb-item-wrap .wd-kb-preview{margin:0 14px 12px 52px;border-top:1px solid var(--dsw-alias-border-l2);padding-top:10px}
.wd-kb-search-banner{display:flex;align-items:center;justify-content:space-between;padding:8px 14px;background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l2);font-size:12px;color:var(--dsw-alias-label-secondary)}
.wd-kb-empty{padding:44px 20px;color:var(--dsw-alias-label-tertiary);font-size:13px;text-align:center;display:grid;gap:8px;justify-items:center}
@media(max-width:760px){.wd-kb{grid-template-columns:1fr}.wd-kb-sidebar{display:none}.wd-kb-nav-toggle{display:block}.wd-kb-item-row{flex-wrap:wrap}.wd-kb-row-actions{width:100%;justify-content:flex-end;margin-left:38px}.wd-kb-row-alerts,.wd-kb-item-wrap .wd-kb-preview{padding-left:14px;margin-left:14px}}
`;
