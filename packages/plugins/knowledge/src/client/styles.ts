import { controlsCss, modalCss } from 'workdsh-ui';

/**
 * Knowledge panel styles (KB-06). Token-driven, following the shared UI-DESIGN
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
/* 已归档分组（v9）：归档库从正常列表收进独立目录，行内提供「恢复」 */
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
.wd-kb-tabs{display:flex;gap:6px;margin-bottom:18px;flex-wrap:wrap}
.wd-kb-tabs button{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:7px 13px;color:inherit}
.wd-kb-tabs button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-tabs button.active{background:var(--dsw-alias-interactive-bg-selected);border-color:var(--dsw-alias-border-l1)}
.wd-kb-head{display:flex;align-items:center;gap:12px;margin-bottom:18px}
.wd-kb-head span{margin-right:auto;color:var(--dsw-alias-label-tertiary)}
/* 库描述（v11）：内容头下方的库元数据，弱化展示，不参与检索 */
.wd-kb-desc{margin:-10px 0 18px;padding:10px 14px;border-left:2px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);font-size:13px;white-space:pre-wrap;word-break:break-word;max-width:860px}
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
/* 可关闭提示条（2026-11-18 用户指令）：提示文字与 × 同行，长文案自动换行 */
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
/* 单人模式 MCP 接入信息（2026-11-05 用户指令）：端点/鉴权/工具/指纹键值行 + 主按钮样式 */
.wd-kb-mcp-info{display:grid;gap:8px;margin:0}
.wd-kb-mcp-row{display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:start}
.wd-kb-mcp-row dt{font-size:12px;color:var(--dsw-alias-label-secondary);padding-top:2px}
.wd-kb-mcp-row dd{margin:0;font-size:12px;color:var(--dsw-alias-label-primary);min-width:0}
.wd-kb-mcp-row code{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:5px;padding:1px 6px;font-size:11px}
.wd-kb-mcp-endpoint{word-break:break-all;display:inline-block;max-width:100%}
/* 可复制行（alpha.18 用户指令）：值 + 复制小按钮同行 */
.wd-kb-mcp-copyable{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.wd-kb-mcp-copy{flex:none;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:6px;padding:3px 10px;color:inherit;font:inherit;font-size:12px}
.wd-kb-mcp-copy:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-mcp-copy:disabled{opacity:.5;cursor:default}
.wd-kb-mcp-tools{display:flex;flex-wrap:wrap;gap:6px}
.wd-kb-mcp-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.wd-kb-mcp-rotate{justify-self:start;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:7px 16px;color:inherit;font:inherit;font-size:13px}
.wd-kb-mcp-rotate:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-mcp-rotate:disabled{opacity:.6;cursor:default}
.wd-kb-mcp-revoke{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:transparent;border-radius:7px;padding:7px 16px;color:inherit;font:inherit;font-size:13px}
.wd-kb-mcp-revoke:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-mcp-revoke:disabled{opacity:.6;cursor:default}
.wd-kb-form{display:flex;gap:8px;margin-bottom:16px;max-width:640px}
/* 必填元数据输入与元数据过滤行（alpha.36-39）：按钮行下方的弱化辅助行，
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
/* 文档行元数据 chip：与 wd-kb-status / wd-kb-grants-badge 徽标同语言 */
.wd-kb-meta-tag{flex:none;font-style:normal;font-size:11px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:1px 8px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 侧栏建库/设置/删除按钮行（v11 三按钮）：与列表左右内边距对齐，建库按钮略宽 */
.wd-kb-sidebar>.wd-kb-form{padding:0 10px;margin-bottom:8px;max-width:none}
.wd-kb-sidebar>.wd-kb-form button{flex:1;padding:7px 6px}
.wd-kb-sidebar>.wd-kb-form button:first-child{flex:1.4}
.wd-kb-form input[type="text"],.wd-kb-form input[type="search"]{flex:1;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:8px 10px;font:inherit}
.wd-kb-form button{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:7px 13px;color:inherit;white-space:nowrap}
.wd-kb-form button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-kb-form button:disabled{opacity:.6;cursor:default}
/* 批量上传进度（v12）：条 + 计数文案，沿用表单宽度与令牌色；不再伪造字节级进度 */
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
/* 登记选择器（v10）：保留资料库目录层级 + 文件复选 + 批量登记。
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
/* 成员授权面板（IA-09）：成员行 + 权限勾选，沿用列表行的令牌与圆角语言 */
.wd-kb-grants{display:grid;gap:8px;max-width:860px}
.wd-kb-grants-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:8px 12px}
.wd-kb-grants-name{margin-right:auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wd-kb-grants-name small{display:block;color:var(--dsw-alias-label-tertiary)}
.wd-kb-grants-row label{display:flex;align-items:center;gap:5px;font-size:13px;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.wd-kb-grants-row input:disabled{cursor:not-allowed}
.wd-kb-grants-badge{flex:none;font-style:normal;font-size:12px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:1px 8px}
.wd-kb-grants-note{color:var(--dsw-alias-label-tertiary);font-size:12px}
@media(max-width:760px){.wd-kb{grid-template-columns:1fr}.wd-kb-sidebar{display:none}.wd-kb-nav-toggle{display:block}}
`;
