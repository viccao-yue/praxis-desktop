/** Carrier connection UI only; login and all product features remain in the Profile/server. */
import { brandLogoDataUri } from './connection-brand-logo.ts'
import { shellCss } from './connection-ui/shell-css.ts'

export type ConnectionLoadingKind = 'personal' | 'enterprise' | 'plugins'
export type ConnectionLoadingStep = 'prepare' | 'plugins' | 'start'

export const loadingStepOrder: readonly ConnectionLoadingStep[] = ['prepare', 'plugins', 'start']
const loadingStepLabels: Record<ConnectionLoadingStep, string> = {
  prepare: '准备运行环境',
  plugins: '装载内置插件',
  start: '启动工作区',
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as const)[char as '&' | '<' | '>' | '"' | "'"]!)

export const loadingCopy: Record<ConnectionLoadingKind, { title: string, description: string }> = {
  personal: {
    title: '正在启动个人工作区',
    description: '正在准备运行环境与内置插件，请稍候。运行环境和内置插件已随安装包提供。',
  },
  enterprise: {
    title: '正在启动企业工作区',
    description: '正在校验企业身份并同步工作区配置，请稍候。运行环境和内置插件已随安装包提供。',
  },
  plugins: {
    title: '正在更新工作区插件依赖',
    description: '正在准备工作区并安装插件依赖，请稍候。运行环境和内置插件已随安装包提供。',
  },
}

function backendHost(backend: string): string {
  try {
    const url = new URL(backend)
    return url.host || backend
  } catch {
    return backend
  }
}

function documentShell(title: string, csp: string, stage: string): string {
  return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>${shellCss}</style>
</head><body>
<main class="shell">
  <section class="brand-panel">
    <div class="ring ring-1"></div>
    <div class="ring ring-2"></div>
    <div class="lockup"><img class="brand-logo" src="${brandLogoDataUri()}" alt="开物 Praxis"></div>
    <div class="copy">
      <div class="eyebrow"><i></i>员工端</div>
      <h1>开物成务</h1>
      <p class="slogan">洞察事物之理，成就企业之务。</p>
      <ul class="feat">
        <li>个人空间与企业空间相互隔离</li>
        <li>连接企业账号与同事协作</li>
        <li>Agent 与工作区在本机运行</li>
      </ul>
    </div>
    <div class="brand-foot">
      <span>KAIWU PRAXIS</span>
      <span><span class="dot"></span>本机就绪</span>
    </div>
  </section>
  <section class="stage-side"><div class="stage">${stage}</div></section>
</main>
</body></html>`
}

const entryCsp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action praxis:; base-uri 'none'"
const loginCsp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
const loadingCsp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'"

export function connectionEntryHtml(portal: string, managed: boolean = false, enterpriseAvailable = true): string {
  const escaped = escapeHtml(portal)
  const portalField = managed
    ? `<div class="field" id="server-field"><label>企业后台</label><p class="managed-portal">${escaped}</p></div>`
    : `<div class="field" id="server-field"><label for="portal">企业后台地址</label><div class="control"><input class="mono" id="portal" name="portal" type="url" required placeholder="https://企业地址" value="${escaped}" autocomplete="url" spellcheck="false"></div></div>`
  const enterpriseAction = enterpriseAvailable
    ? `<form class="enterprise-continue" action="praxis://enterprise" method="get">${portalField}<button class="submit" type="submit">下一步</button><a class="back" href="praxis://enterprise-import">导入企业连接文件</a></form>`
    : `<div class="enterprise-continue">${portalField}<button class="submit" type="button" disabled>企业连接不可用</button><p class="plugin-hint">完整安装包已内置企业连接。若此处仍不可用，请联系管理员更换安装包；独立企业连接归档仅用于应急补装。</p></div>`
  const enterpriseOption = enterpriseAvailable
    ? `<label class="option" data-mode="enterprise"><input type="radio" name="mode" value="enterprise"><span class="txt"><strong>企业登录</strong><small>连接企业后台，使用企业空间与统一权限</small></span><span class="radio" aria-hidden="true"></span></label>`
    : `<label class="option is-disabled" data-mode="enterprise" aria-disabled="true"><input type="radio" name="mode" value="enterprise" disabled><span class="txt"><strong>企业登录</strong><small>本安装包缺少可用的企业连接组件</small></span><span class="radio" aria-hidden="true"></span></label>`

  const stage = `
      <div class="screen is-active" id="s-mode">
        <div class="head">
          <h2>选择使用方式</h2>
          <p>官方 DSH 在本机运行。个人与企业使用独立空间。</p>
        </div>
        <div class="options" role="radiogroup" aria-label="使用方式">
          <label class="option" data-mode="personal">
            <input type="radio" name="mode" value="personal" checked>
            <span class="txt">
              <strong>个人使用</strong>
              <small>直接在本机启动个人工作区，无需账号</small>
            </span>
            <span class="radio" aria-hidden="true"></span>
          </label>
          ${enterpriseOption}
        </div>
        <a class="submit personal-continue" href="praxis://personal">继 续</a>
        ${enterpriseAction}
      </div>`

  return documentShell('开物Praxis', entryCsp, stage)
}

export function enterpriseLoginHtml(backend: string, rememberedAccount = '', hasSavedPassword = false): string {
  const escaped = escapeHtml(backend)
  const host = escapeHtml(backendHost(backend))
  const escapedAccount = escapeHtml(rememberedAccount.trim())
  const savedAttr = hasSavedPassword && escapedAccount ? ' data-saved="1"' : ''
  const passwordPlaceholder = hasSavedPassword && escapedAccount ? '已加密保存密码，可直接登录或输入新密码' : '请输入登录密码'
  const stage = `
      <div class="screen is-active" id="s-login">
        <div class="head">
          <h2>登录企业 Desktop</h2>
          <p>使用企业账号登录，账号权限与企业后台保持一致。</p>
        </div>
        <div class="server">
          <span class="lamp" aria-hidden="true"></span>
          <code title="${escaped}">${host}</code>
          <a class="switch" href="praxis://entry">切换</a>
        </div>
        <form id="enterprise-login" novalidate>
          <div class="field" id="f-account">
            <label for="account">账号</label>
            <div class="control">
              <input id="account" name="account" type="text" placeholder="企业邮箱或登录用户名" value="${escapedAccount}" autocomplete="username" spellcheck="false" required maxlength="254">
            </div>
          </div>
          <div class="field" id="f-password">
            <label for="password">密码</label>
            <div class="control has-action">
              <input id="password" name="password" type="password" placeholder="${passwordPlaceholder}"${savedAttr} autocomplete="current-password" required maxlength="512">
              <button class="reveal" type="button" id="reveal" aria-label="显示密码" aria-pressed="false">
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M2 10s2.9-5 8-5 8 5 8 5-2.9 5-8 5-8-5-8-5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>
                  <circle cx="10" cy="10" r="2.3" stroke="currentColor" stroke-width="1.4"/>
                  <path id="slash" d="M4 16 16 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" hidden/>
                </svg>
              </button>
            </div>
          </div>
          <label class="remember" for="remember-account" style="display:flex;align-items:center;gap:8px;margin:-4px 0 14px;font-size:13px;color:#5b667a;cursor:pointer;user-select:none">
            <input id="remember-account" name="rememberAccount" type="checkbox" checked style="width:15px;height:15px;margin:0;accent-color:#2563eb;cursor:pointer">
            <span>记住账号和密码（使用系统加密保存）</span>
          </label>
          <div class="status" id="status-box" role="status">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4"/>
              <path d="M8 4.6v4.2M8 11.4v.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
            </svg>
            <span id="status"></span>
          </div>
          <button class="submit" type="submit">登录并在本机运行</button>
        </form>
        <a class="back" href="praxis://entry">返回使用方式</a>
      </div>`
  return documentShell('开物Praxis', loginCsp, stage)
}

/** Trusted carrier loading surface; no remote content or credentials are embedded. */
export function connectionLoadingHtml(kind: ConnectionLoadingKind, title?: string, step: ConnectionLoadingStep = 'prepare'): string {
  const copy = loadingCopy[kind]
  const escapedTitle = escapeHtml(title ?? copy.title)
  const activeIndex = loadingStepOrder.indexOf(step)
  const steps = loadingStepOrder.map((item, index) => {
    const stateClass = index < activeIndex ? 'is-done' : index === activeIndex ? 'is-active' : ''
    return `<li data-step="${item}"${stateClass ? ` class="${stateClass}"` : ''}><span class="d"></span>${loadingStepLabels[item]}</li>`
  }).join('\n          ')
  const stage = `
      <div class="screen is-active" id="s-launch" aria-busy="true">
        <div class="head">
          <h2 id="launch-title" role="status">${escapedTitle}</h2>
          <p id="launch-desc">${copy.description}</p>
        </div>
        <div class="track" aria-hidden="true"></div>
        <ul class="steps" id="steps">
          ${steps}
        </ul>
      </div>`
  return documentShell('开物Praxis', loadingCsp, stage)
}
