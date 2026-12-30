/**
 * The administration console page.
 *
 * This is a *client* of the control plane, and it is served by the front door
 * rather than composed into anyone's DSH profile. That choice is deliberate: a
 * member's process is theirs, so anything injected there is at best a convenience
 * for them. A page only the front door serves is unreachable for a member by
 * construction — there is no plugin to remove and no button to disable.
 *
 * The page carries no authority of its own: every action is one request to
 * `/admin/*`, and the answer is decided by the caller's role in the roster.
 */

import { escapeHtml } from './http.mjs'

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;font:14px/1.6 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#0f1115;color:#e9edf5}
header{display:flex;gap:1rem;align-items:baseline;padding:1rem 1.4rem;border-bottom:1px solid #222839;position:sticky;top:0;background:#0f1115f2;backdrop-filter:blur(6px);z-index:2}
header h1{font-size:1rem;margin:0}
header .who{color:#93a0b8;font-size:.85rem}
header .spacer{flex:1}
nav{display:flex;gap:.4rem;padding:.8rem 1.4rem 0}
nav button{background:none;border:1px solid transparent;border-bottom:none;border-radius:8px 8px 0 0;padding:.45rem .9rem;color:#93a0b8;cursor:pointer;font:inherit}
nav button[aria-selected=true]{color:#e9edf5;border-color:#2a3040;background:#151924}
main{padding:1.2rem 1.4rem 4rem;max-width:64rem}
section{display:none}
#capabilityRows{display:flex;flex-direction:column;gap:1rem;margin:.8rem 0}
.cap-group{border:1px solid #222839;border-radius:12px;padding:.85rem 1rem;background:#121722}
.cap-group h3{margin:0 0 .2rem;font-size:.9rem;color:#e9edf5}
.cap-group .cap-group-hint{margin:0 0 .7rem;font-size:.8rem;color:#7d8798}
.cap-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:.55rem .8rem}
label.cap-item{display:flex;flex-direction:row;gap:.65rem;align-items:flex-start;padding:.6rem .75rem;border:1px solid #1e2433;border-radius:9px;background:#0f131d;cursor:pointer;transition:border-color .15s}
label.cap-item:hover{border-color:#34405c}
label.cap-item input[type=checkbox]{width:auto;min-width:auto;margin:.22rem 0 0;cursor:pointer;flex:none}
.cap-body{display:flex;flex-direction:column;gap:.18rem;min-width:0;flex:1}
.cap-head{display:flex;flex-wrap:wrap;align-items:center;gap:.35rem;font-size:.86rem;color:#e9edf5;font-weight:500}
.cap-id{font-family:ui-monospace,Consolas,monospace;font-size:.73rem;color:#6f7b91;word-break:break-all}
.cap-desc{font-size:.78rem;color:#93a0b8;line-height:1.45}
.cap-tags{display:flex;flex-wrap:wrap;gap:.25rem;margin-top:.15rem}
.cap-tag{font-size:.7rem;padding:.02rem .4rem;border-radius:999px;border:1px solid #2a3040;color:#8fa0bc;background:#151a27}
.cap-tag.warn{color:#ffd479;border-color:#4a3d1d;background:#241c07}
.cap-tag.default-off{color:#9ca6b8;border-color:#2a3040;background:#161b26}
.cap-tag.override{color:#8fb6ff;border-color:#20304f;background:#0d1626}
.cap-toolbar{display:flex;align-items:center;justify-content:space-between;gap:.6rem;flex-wrap:wrap;margin:.2rem 0 .6rem}
section[data-active=true]{display:block}
table{width:100%;border-collapse:collapse;font-size:.9rem}
th,td{text-align:left;padding:.5rem .6rem;border-bottom:1px solid #1d2230;vertical-align:middle}
th{color:#93a0b8;font-weight:600;font-size:.8rem;text-transform:uppercase;letter-spacing:.04em}
tr.self td{background:#141a26}
.pill{display:inline-block;padding:.05rem .5rem;border-radius:999px;font-size:.75rem;border:1px solid #2a3040;color:#93a0b8}
.pill.owner{color:#ffd479;border-color:#4a3a12;background:#241c07}
.pill.admin{color:#8fb6ff;border-color:#20304f;background:#0d1626}
.pill.suspended{color:#ff9b9b;border-color:#4a2020;background:#260d0d}
.pill.active{color:#8fe0b0;border-color:#1d4a33;background:#0a2018}
button.act{background:#1b2231;border:1px solid #2a3040;color:#cfd8ea;border-radius:7px;padding:.25rem .6rem;font:inherit;font-size:.82rem;cursor:pointer;margin:0 .3rem .3rem 0}
button.act:hover{border-color:#3c73e0}
button.act.primary{background:#2f6fed;border-color:#2f6fed;color:#fff}
button.act.danger{color:#ffb4b4;border-color:#4a2020}
button.act:disabled{opacity:.4;cursor:not-allowed}
form.inline{display:flex;gap:.5rem;flex-wrap:wrap;align-items:flex-end;margin:1rem 0 1.6rem;padding:1rem;border:1px solid #222839;border-radius:12px;background:#121722}
label{display:flex;flex-direction:column;gap:.25rem;font-size:.8rem;color:#93a0b8}
input,select{background:#0f1115;border:1px solid #2a3040;color:#e9edf5;border-radius:8px;padding:.42rem .55rem;font:inherit;min-width:9rem}
h2{font-size:.95rem;margin:1.6rem 0 .2rem}
p.hint{color:#7d8798;font-size:.82rem;margin:.2rem 0 .8rem}
#error{margin:0 0 1rem;color:#ff8a8a;font-size:.85rem;min-height:1.2rem;white-space:pre-wrap}
#toast{position:fixed;right:1.2rem;bottom:1.2rem;background:#16281c;border:1px solid #1d4a33;color:#a9f0c4;padding:.6rem .9rem;border-radius:10px;opacity:0;transition:opacity .2s;pointer-events:none}
#toast[data-show=true]{opacity:1}
.card{border:1px solid #222839;border-radius:12px;padding:.9rem 1rem;margin:.7rem 0;background:#121722}
.card h3{margin:0 0 .2rem;font-size:.92rem}
.card dl{display:grid;grid-template-columns:auto 1fr;gap:.15rem .8rem;margin:.5rem 0 0;font-size:.83rem}
.card dt{color:#7d8798}
.card dd{margin:0;word-break:break-all}
.card .row{display:flex;gap:.4rem;flex-wrap:wrap;margin-top:.7rem}
dialog.otp,dialog.modal{border:1px solid #2a3040;border-radius:14px;background:#151924;color:#e9edf5;padding:1.25rem 1.35rem;min-width:min(88vw,22rem);max-width:32rem;box-shadow:0 20px 56px rgba(0,0,0,.5)}
dialog.otp::backdrop,dialog.modal::backdrop{background:#0009}
.otp-title,.modal-title{margin:0 0 .65rem;font-size:1rem;font-weight:600}
.otp-line,.modal-line{margin:.3rem 0;font-size:.86rem;color:#c7d0e0;line-height:1.55}
.modal-detail{margin:.6rem 0;padding:.65rem .8rem;border:1px solid #222839;border-radius:9px;background:#0f1115;font-size:.83rem;color:#93a0b8}
.modal-detail div{margin:.18rem 0;word-break:break-all}
.modal-warn{margin:.65rem 0;padding:.6rem .8rem;border:1px solid #593b14;border-radius:9px;background:#241908;color:#ffd479;font-size:.83rem;line-height:1.5}
.modal-danger-note{margin:.65rem 0;padding:.6rem .8rem;border:1px solid #5a2424;border-radius:9px;background:#260f10;color:#ffb4b4;font-size:.83rem;line-height:1.5}
.modal-status{display:flex;align-items:center;gap:.55rem;margin:.75rem 0 .2rem;padding:.65rem .8rem;border:1px solid #222839;border-radius:9px;background:#0f1115;font-size:.84rem;color:#cfd8ea}
.modal-status[data-state=ready]{border-color:#1d4a33;background:#0c2117;color:#8fe0b0}
.modal-status[data-state=error]{border-color:#5a2424;background:#260f10;color:#ffb4b4}
.modal-spinner{width:14px;height:14px;border-radius:50%;border:2px solid #3c73e044;border-top-color:#6ca0ff;flex:none;animation:admin-spin .85s linear infinite}
.modal-status[data-state=ready] .modal-spinner,.modal-status[data-state=error] .modal-spinner{display:none}
@keyframes admin-spin{to{transform:rotate(360deg)}}
.modal-actions{display:flex;justify-content:flex-end;gap:.5rem;margin-top:1rem}
button.act.danger-solid{background:#b4232c;border-color:#b4232c;color:#fff}
button.act.danger-solid:hover{background:#cc2c36;border-color:#cc2c36}
code.otp-code{display:block;margin:.7rem 0;padding:.6rem .8rem;border:1px solid #2a3040;border-radius:9px;background:#0f1115;font:600 1.05rem/1.4 ui-monospace,Consolas,monospace;letter-spacing:.06em;user-select:all}
/* Route mode: two seat-shaped buttons, one form underneath. */
.segmented{display:inline-flex;gap:.2rem;padding:.2rem;margin:.4rem 0 .2rem;border:1px solid #222839;border-radius:10px;background:#0f1115}
button.seg{background:transparent;border:0;color:#93a0b8;padding:.35rem .85rem;border-radius:8px;font:inherit;font-size:.82rem;cursor:pointer}
button.seg[aria-pressed=true]{background:#1b2231;color:#e9edf5;box-shadow:inset 0 0 0 1px #2a3040}
button.seg:disabled{opacity:.45;cursor:not-allowed}
form[data-mode=preset] [data-mode-only=custom],form[data-mode=custom] [data-mode-only=preset]{display:none}
span.readonly{display:inline-block;padding:.42rem .55rem;border:1px dashed #2a3040;border-radius:8px;color:#93a0b8;font-size:.82rem;min-width:9rem}
.modelRows{display:flex;flex-direction:column;gap:.35rem;flex-basis:100%}
.modelRow{display:flex;gap:.35rem;align-items:center}
.modelRow input{min-width:14rem}
#baseUrlInput{min-width:22rem}
#secretInput{min-width:18rem}
.modelRow button.act{margin:0}
.chip{display:inline-block;margin-left:.45rem;padding:.05rem .45rem;border-radius:999px;border:1px solid #2a3040;color:#93a0b8;font-size:.72rem;vertical-align:middle}
.chip.override{color:#ffd479;border-color:#4a3d1d}
/* The error belongs beside the button that produced it, not at the top of the page. */
p.formError{flex-basis:100%;margin:.2rem 0 0;color:#ff8a8a;font-size:.85rem;white-space:pre-wrap}
p.formError:empty{display:none}
input.invalid{outline:1px solid #8a3a3a;outline-offset:1px}
span.keyState{margin-left:.4rem;color:#7d8798;font-size:.75rem}
`

const SCRIPT = String.raw`
const ROLE_RANK = { member: 1, admin: 2, owner: 3 }
const state = { self: null, owner: null, members: [], models: { providers: [], defaultModel: null }, ocr: null, catalog: { generatedFrom: null, providers: {} } }

const byId = id => document.getElementById(id)
const errorBox = byId('error')

async function api(path, init) {
  const options = Object.assign({ credentials: 'same-origin' }, init)
  options.headers = Object.assign({ 'content-type': 'application/json' }, init && init.headers)
  const response = await fetch(path, options)
  let body = {}
  try { body = await response.json() } catch { body = {} }
  if (!response.ok) {
    const code = body.error || 'failed'
    const detail = body.message ? '：' + body.message : ''
    throw new Error(code + detail)
  }
  return body
}

let toastTimer
function toast(text) {
  const node = byId('toast')
  node.textContent = text
  node.dataset.show = 'true'
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { node.dataset.show = 'false' }, 2400)
}

function el(tag, attrs) {
  const node = document.createElement(tag)
  const extra = Array.prototype.slice.call(arguments, 2)
  const attributes = attrs || {}
  Object.keys(attributes).forEach(function (key) {
    const value = attributes[key]
    if (value === undefined || value === null) return
    if (key === 'onClick') node.addEventListener('click', value)
    else if (key === 'className') node.className = value
    else node.setAttribute(key, String(value))
  })
  // A child list is flattened: passing an array must append its nodes, never
  // stringify it. That is how a button ends up rendered as [object
  // HTMLButtonElement] in a table cell.
  const children = []
  extra.forEach(function (child) { children.push.apply(children, Array.isArray(child) ? child : [child]) })
  children.forEach(function (child) {
    if (child === undefined || child === null) return
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  })
  return node
}

const pill = (text, kind) => el('span', { className: 'pill ' + kind }, text)

function canManage(target) {
  if (!state.self || target.id === state.self.id) return false
  if (target.role === 'owner') return false
  return ROLE_RANK[state.self.role] > ROLE_RANK[target.role]
}

function memberLabel(member) {
  return member.name ? member.name + ' (' + member.id + ')' : member.id
}

function memberButtons(member) {
  const buttons = []
  const isSelf = Boolean(state.self && state.self.id === member.id)
  if (canManage(member) || isSelf) {
    buttons.push(el('button', { className: 'act', onClick: () => renameMember(member) }, '改用户名'))
  }
  if (!canManage(member)) return buttons
  const base = '/admin/members/' + encodeURIComponent(member.id)
  const send = (path, method, body, message) => act(function () {
    return api(path, { method: method, body: JSON.stringify(body) })
  }, message)
  if (member.state === 'active') {
    const flipped = member.role === 'admin' ? 'member' : 'admin'
    buttons.push(el('button', {
      className: 'act',
      onClick: () => send(base, 'PATCH', { role: flipped }, '角色已更新'),
    }, flipped === 'admin' ? '升为 admin' : '降为 member'))
  }
  const nextState = member.state === 'active' ? 'suspended' : 'active'
  buttons.push(el('button', {
    className: 'act',
    onClick: () => send(base, 'PATCH', { state: nextState }, nextState === 'suspended' ? '已停用（Host 已停止）' : '已启用'),
  }, nextState === 'suspended' ? '停用' : '启用'))
  buttons.push(el('button', { className: 'act', onClick: () => reissuePassword(member) }, '重签口令'))
  if (member.state !== 'active') {
    buttons.push(el('button', {
      className: 'act danger',
      onClick: () => removeMember(member),
    }, '删除'))
  }
  return buttons
}

/** The account cell: show human-readable username when present alongside immutable id. */
function memberCell(member) {
  const children = [el('strong', {}, member.name || member.id)]
  if (member.name) {
    children.push(el('span', { style: 'color:#7d8798;font-size:.8rem;margin-left:.5rem' }, member.id))
  }
  if (member.pendingActivation) {
    children.push(el('div', { style: 'color:#ffd479;font-size:.8rem' },
      '待激活 · 口令至 ' + (member.otpExpiresAt ? new Date(member.otpExpiresAt).toLocaleString('zh-CN') : '未知')))
  }
  return el('td', {}, children)
}

function renderMembers() {
  const rows = byId('memberRows')
  rows.replaceChildren()
  state.members.forEach(function (member) {
    const isSelf = Boolean(state.self && state.self.id === member.id)
    const when = member.createdAt ? new Date(member.createdAt).toLocaleString('zh-CN') : '—'
    rows.append(el('tr', { className: isSelf ? 'self' : '' },
      memberCell(member),
      el('td', {}, pill(member.role, member.role)),
      el('td', {}, pill(member.state, member.state)),
      el('td', { style: 'color:#7d8798;font-size:.8rem' }, when),
      el('td', {}, memberButtons(member))))
  })

  const select = byId('transferTarget')
  const targets = state.members.filter(member => !state.self || member.id !== state.self.id)
  const activeTargets = targets.filter(member => member.state === 'active' && !member.pendingActivation)
  select.replaceChildren.apply(select, activeTargets.map(function (member) {
    return el('option', { value: member.id }, memberLabel(member))
  }))
  const submit = byId('transferOwner').querySelector('button')
  submit.disabled = !(state.self && state.self.role === 'owner') || activeTargets.length === 0
}

const ADMIN_VIEW_ONLY_FIELDS = ['route', 'catalog', 'credentialRef', 'credentialSet', 'displayName', 'api', 'baseURL', 'models', 'apiKeyEnv']

function providerMap() {
  const map = {}
  state.models.providers.forEach(function (provider) {
    const entry = {}
    Object.keys(provider).forEach(function (key) {
      if (ADMIN_VIEW_ONLY_FIELDS.indexOf(key) < 0 && provider[key] !== undefined && provider[key] !== null) {
        entry[key] = provider[key]
      }
    })
    entry.apiKeyEnv = provider.credentialRef
    if (provider.displayName && provider.displayName !== provider.route) entry.displayName = provider.displayName
    if (provider.api) entry.api = provider.api
    if (provider.baseURL) entry.baseURL = provider.baseURL
    if (provider.models) entry.models = provider.models
    map[provider.route] = entry
  })
  return map
}

/** The built-in catalog, as the server validated it; the console only renders it. */
const catalogEntry = route => (state.catalog && state.catalog.providers ? state.catalog.providers[route] : undefined)
const catalogRoutes = () => Object.keys((state.catalog && state.catalog.providers) || {}).sort()

/** A route's credential reference: the same derivation the server uses. */
const credentialRefFor = route => 'LLM_' + String(route).toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY'

/** How this route came to exist: built in, built in with overrides, or hand declared. */
function routeChip(provider) {
  if (provider.catalog === null) return el('span', { className: 'chip' }, '自定义')
  if (provider.api || provider.baseURL || provider.models) return el('span', { className: 'chip override' }, '覆写内置')
  return el('span', { className: 'chip' }, '预设')
}

function apiText(provider) {
  if (provider.api) return provider.api
  const apis = provider.catalog ? provider.catalog.apis : []
  return apis.length > 0 ? '跟随目录：' + apis.join(' / ') : '跟随目录'
}

function baseText(provider) {
  if (provider.baseURL) return provider.baseURL
  const urls = provider.catalog ? provider.catalog.baseURLs : []
  if (urls.length === 0) return '目录没给默认 endpoint'
  if (urls.length === 1) return '目录默认：' + urls[0]
  return '按模型不同：' + urls[0] + ' 等 ' + urls.length + ' 个'
}

function modelsText(provider) {
  if (provider.models) return provider.models.length > 0 ? provider.models.map(model => model.id).join('、') : '（空）'
  const count = provider.catalog ? provider.catalog.modelCount : 0
  return count > 0 ? '目录全部 ' + count + ' 个' : '（该提供商没有模型）'
}

function providerCard(provider) {
  const row = el('div', { className: 'row' })
  const keyed = provider.credentialSet
  row.append(el('button', { className: 'act', onClick: () => loadRoute(provider.route) }, '编辑'))
  row.append(el('button', { className: 'act primary', onClick: () => setKey(provider) }, keyed ? '轮换密钥' : '设置密钥'))
  if (keyed) {
    row.append(el('button', {
      className: 'act danger',
      onClick: () => clearKey(provider),
    }, '清除密钥'))
  }
  row.append(el('button', { className: 'act danger', onClick: () => removeProvider(provider) }, '移除提供商'))

  const extras = []
  if (provider.compat && Object.keys(provider.compat).length > 0) extras.push('compat')
  if (provider.defaultContextWindow) extras.push('默认上下文 ' + provider.defaultContextWindow)
  if (provider.defaultMaxTokens) extras.push('默认上限 ' + provider.defaultMaxTokens)
  const facts = el('dl', {},
    el('dt', {}, '提供商'), el('dd', {}, provider.route),
    el('dt', {}, 'API 类型'), el('dd', {}, apiText(provider)),
    el('dt', {}, 'baseURL'), el('dd', {}, baseText(provider)),
    el('dt', {}, '模型'), el('dd', {}, modelsText(provider)),
    extras.length > 0 ? [el('dt', {}, '高级参数'), el('dd', {}, extras.join(' · '))] : null,
    el('dt', {}, '密钥引用'), el('dd', {}, provider.credentialRef),
    el('dt', {}, '密钥'), el('dd', {}, pill(keyed ? '已配置' : '未配置', keyed ? 'active' : 'suspended')))

  return el('div', { className: 'card' }, el('h3', {}, provider.displayName, routeChip(provider)), facts, row)
}

function renderModels() {
  const host = byId('modelCards')
  host.replaceChildren()
  if (state.models.providers.length === 0) {
    host.append(el('p', { className: 'hint' }, '还没有配置任何模型。成员登录后看不到可用模型，也就无法发起会话。'))
  }
  state.models.providers.forEach(provider => host.append(providerCard(provider)))

  const select = byId('defaultProvider')
  const previous = select.value
  select.replaceChildren.apply(select, state.models.providers.map(function (provider) {
    return el('option', { value: provider.route }, provider.displayName + '（' + provider.route + '）')
  }))
  if (state.models.providers.some(provider => provider.route === previous)) select.value = previous

  const modelsOf = route => {
    const found = state.models.providers.find(provider => provider.route === route)
    return found && found.models ? found.models.map(model => model.id) : []
  }
  byId('defaultModel').value = (state.models.defaultModel && state.models.defaultModel.model) || modelsOf(select.value)[0] || ''
  select.onchange = () => {
    byId('defaultModel').value = modelsOf(select.value)[0] || ''
  }
  fillPresetOptions()
  syncForm()
}

// ---- the provider form: one form, two modes, one explicit edit state -------

let formMode = 'preset'
/**
 * The provider being edited, or null when the form adds a new one.
 *
 * This is state, not something re-derived from the model list on every render: the
 * form used to infer "editing" from whether the current id existed, so any refresh
 * that happened to look at a different id silently turned 保存修改 back into 添加.
 * While it is set, the id is the identity of what is being edited and cannot change.
 */
let editing = null

function setMode(mode) {
  if (editing !== null) return
  formMode = mode
  byId('addProvider').dataset.mode = mode
  document.querySelectorAll('#routeMode button.seg').forEach(function (button) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode))
  })
  syncForm()
}

/** The provider id the form currently points at. */
function formRoute() {
  if (editing !== null) return editing
  return formMode === 'preset' ? byId('presetRoute').value : byId('routeInput').value.trim()
}

function fillPresetOptions() {
  const select = byId('presetRoute')
  const previous = select.value
  const routes = catalogRoutes()
  select.replaceChildren.apply(select, routes.map(function (route) {
    const entry = catalogEntry(route)
    return el('option', { value: route }, route + '（' + entry.modelCount + ' 个模型）')
  }))
  if (routes.indexOf(previous) >= 0) select.value = previous
  else if (routes.length > 0) select.value = routes.indexOf('deepseek') >= 0 ? 'deepseek' : routes[0]
}

/** Put a message under the submit button, and point at the field it is about. */
function showFormError(message, fieldId) {
  byId('formError').textContent = message
  document.querySelectorAll('#addProvider .invalid').forEach(node => node.classList.remove('invalid'))
  if (fieldId !== undefined) byId(fieldId).classList.add('invalid')
  byId('formError').scrollIntoView({ block: 'nearest' })
  if (fieldId !== undefined) byId(fieldId).focus()
}

function clearFormError() {
  byId('formError').textContent = ''
  document.querySelectorAll('#addProvider .invalid').forEach(node => node.classList.remove('invalid'))
}

/** Leave edit mode and empty the form — used by 取消编辑 and after a successful save. */
function resetForm() {
  editing = null
  byId('baseUrlInput').value = ''
  byId('secretInput').value = ''
  byId('modelRows').replaceChildren()
  clearFormError()
  syncForm()
}

/** Keep the read-only fields and the placeholders honest for this mode and provider. */
function syncForm() {
  if (byId('addProvider') === null) return
  const route = formRoute()
  const existing = route === '' ? undefined : state.models.providers.find(provider => provider.route === route)
  const entry = catalogEntry(route)
  const base = byId('baseUrlInput')
  const secret = byId('secretInput')
  const isEdit = editing !== null

  if (formMode === 'preset') {
    const apis = entry ? entry.apis : []
    byId('presetApi').textContent = apis.length > 0 ? '跟随目录：' + apis.join(' / ') : '跟随目录'
    const urls = entry ? entry.baseURLs : []
    base.placeholder = urls.length === 0
      ? '留空 = 由账号/目录决定'
      : urls.length === 1
        ? '留空 = ' + urls[0]
        : '留空 = ' + urls[0] + '（按模型不同，共 ' + urls.length + ' 个）'
    byId('routeHint').textContent = entry
      ? '协议与模型由内置目录决定；0 个模型 = 用目录里的全部 ' + entry.modelCount + ' 个。'
      : '内置目录里没有这个提供商。'
  } else {
    base.placeholder = '必填：https://…'
    byId('routeHint').textContent = entry === undefined
      ? '自定义提供商：协议必须四选一、baseURL 必填——内置目录里没有它，没有默认值可依靠。'
      : '这个 ID 与内置提供商重名：保存后即为「覆写内置提供商」，你填的协议与 endpoint 生效，没填的仍来自目录。'
  }

  const keyed = existing !== undefined && existing.credentialSet === true
  secret.placeholder = isEdit || keyed
    ? '留空 = 保持现有密钥不变'
    : '可选：本地免密接口可留空；需要鉴权请填写（不回显）'
  byId('keyState').textContent = existing === undefined
    ? ''
    : keyed ? '已配置' : '未配置（可留空先保存，之后在卡片上补）'
  byId('saveRoute').textContent = isEdit ? '保存修改' : '添加提供商'
  byId('cancelEdit').hidden = !isEdit
  byId('formTitle').textContent = isEdit ? '正在编辑提供商：' + editing : '添加 / 更新提供商'
  // The id is the key of the policy document: changing it mid-edit would silently
  // create a second provider instead of updating this one.
  byId('presetRoute').disabled = isEdit
  byId('routeInput').disabled = isEdit
  document.querySelectorAll('#routeMode button.seg').forEach(function (button) {
    button.disabled = isEdit
  })
}

function modelMetaSummary(model) {
  if (!model || typeof model !== 'object') return ''
  const parts = []
  if (model.name && model.name !== model.id) parts.push(model.name)
  if (model.contextWindow) parts.push('ctx ' + model.contextWindow)
  if (model.maxTokens) parts.push('max ' + model.maxTokens)
  if (model.input && model.input.length > 0) parts.push(model.input.join('+'))
  if (model.compat && Object.keys(model.compat).length > 0) parts.push('compat')
  if (model.reasoningEfforts && Object.keys(model.reasoningEfforts).length > 0) parts.push('efforts')
  return parts.join(' · ')
}

function addModelRow(modelOrId) {
  const model = typeof modelOrId === 'string'
    ? { id: modelOrId }
    : (modelOrId && typeof modelOrId === 'object' ? Object.assign({}, modelOrId) : { id: '' })
  const id = model.id || ''
  const row = el('div', { className: 'modelRow' })
  row._modelMeta = model
  const input = el('input', { placeholder: '模型 id，如 deepseek-flash', autocapitalize: 'none', spellcheck: 'false' })
  input.value = id
  const summary = modelMetaSummary(model)
  const remove = el('button', { className: 'act danger', type: 'button', onClick: () => row.remove() }, '移除')
  if (summary) row.append(input, el('span', { className: 'hint', style: 'margin:0;white-space:nowrap' }, summary), remove)
  else row.append(input, remove)
  byId('modelRows').append(row)
  if (!id) input.focus()
}

function collectModels(existingModels) {
  const seen = {}
  const models = []
  const existingById = {}
  ;(existingModels || []).forEach(function (item) {
    if (item && item.id) existingById[item.id] = item
  })
  byId('modelRows').querySelectorAll('.modelRow').forEach(function (row) {
    const input = row.querySelector('input')
    const id = input ? input.value.trim() : ''
    if (!id || seen[id]) return
    seen[id] = true
    const meta = row._modelMeta && Object.keys(row._modelMeta).length > 1 ? row._modelMeta : existingById[id]
    models.push(meta ? Object.assign({}, meta, { id: id }) : { id: id })
  })
  return models
}

/** Load an existing provider into the form, and stay in edit mode until it is saved. */
function loadRoute(route) {
  const provider = state.models.providers.find(candidate => candidate.route === route)
  if (provider === undefined) return
  editing = route
  formMode = provider.catalog !== null ? 'preset' : 'custom'
  byId('addProvider').dataset.mode = formMode
  clearFormError()
  if (formMode === 'preset') byId('presetRoute').value = route
  else {
    byId('routeInput').value = route
    if (provider.api) byId('apiSelect').value = provider.api
  }
  byId('baseUrlInput').value = provider.baseURL || ''
  byId('secretInput').value = ''
  byId('modelRows').replaceChildren()
  ;(provider.models || []).forEach(model => addModelRow(model))
  syncForm()
  byId('addProvider').scrollIntoView({ block: 'center' })
}

function renderAudit(entries) {
  const rows = byId('auditRows')
  rows.replaceChildren()
  entries.forEach(function (entry) {
    if (entry.unreadable) return
    const ignore = ['at', 'actor', 'action', 'target']
    const detail = Object.keys(entry)
      .filter(key => ignore.indexOf(key) < 0)
      .map(key => key + '=' + JSON.stringify(entry[key]))
      .join(' ')
    const when = entry.at ? new Date(entry.at).toLocaleString('zh-CN') : '—'
    rows.append(el('tr', {},
      el('td', { style: 'color:#7d8798;font-size:.8rem' }, when),
      el('td', {}, entry.actor || '—'),
      el('td', {}, entry.action || '—'),
      el('td', { style: 'color:#7d8798;font-size:.8rem' }, (entry.target || '') + (detail ? ' · ' + detail : ''))))
  })
}

function renderCapabilityCard(item, onToggle) {
  const box = el('input', { type: 'checkbox' })
  box.checked = Boolean(item.enabled)
  box.onchange = function () { return onToggle(item, box.checked, box) }
  const tags = []
  ;(item.tags || []).forEach(function (t) {
    const isWarn = /外网|外部|桥接|HTTPS/.test(t)
    tags.push(el('span', { className: 'cap-tag' + (isWarn ? ' warn' : '') }, t))
  })
  tags.push(el('span', { className: 'cap-tag default-off' }, item.defaultEnabled ? '出厂默认启用' : '出厂默认关闭'))
  if (item.source === 'override') {
    tags.push(el('span', { className: 'cap-tag override' }, '管理员已覆盖'))
  }
  return el('label', { className: 'cap-item', 'data-cap-id': item.name || item.id },
    box,
    el('span', { className: 'cap-body' },
      el('span', { className: 'cap-head' }, item.title || item.name || item.id),
      el('span', { className: 'cap-id' }, item.name || item.id),
      item.description ? el('span', { className: 'cap-desc' }, item.description) : null,
      el('span', { className: 'cap-tags' }, tags)))
}

function renderCapabilities() {
  const capabilities = state.capabilities
  if (!capabilities) return
  const running = capabilities.effective.bundles || []
  const totalShipped = capabilities.totalShippedBundles || running.length
  const mandatoryCount = (capabilities.mandatoryBundles || []).length
  const hasOverrides = Object.keys(capabilities.bundleOverrides || {}).length > 0
    || Object.keys(capabilities.featureOverrides || {}).length > 0
  byId('capabilitySummary').textContent = '运行中 ' + running.length + ' / ' + totalShipped + ' 个预装插件包（核心必装 ' + mandatoryCount + ' 个） · DSH ' + capabilities.effective.dshVersion
    + (capabilities.drift && capabilities.drift.length > 0 ? ' · 与创建时记录差异：' + capabilities.drift.join('、') : ' · 状态正常')
  const resetBtn = byId('capabilityReset')
  if (resetBtn) resetBtn.disabled = !hasOverrides
  const host = byId('capabilityRows')
  host.replaceChildren()
  const bundles = capabilities.bundles || []
  const productBundles = bundles.filter(function (b) { return b.category === 'product' })
  const communityBundles = bundles.filter(function (b) { return b.category !== 'product' })
  const featurePacks = capabilities.featurePacks || []

  if (productBundles.length > 0) {
    host.append(el('div', { className: 'cap-group' },
      el('h3', {}, '可选产品能力'),
      el('p', { className: 'cap-group-hint' }, '随安装包携带、出厂默认关闭；管理员启用后全组织立即可用，后续升级发版保留管理员选择。'),
      el('div', { className: 'cap-grid' }, productBundles.map(function (item) {
        return renderCapabilityCard(item, toggleBundle)
      }))))
  }

  if (featurePacks.length > 0) {
    host.append(el('div', { className: 'cap-group' },
      el('h3', {}, '可选内置技能与模板套件'),
      el('p', { className: 'cap-group-hint' }, '控制是否向成员暴露特定内置技能与默认数字员工模板（默认关闭，保护政企现场洁净度）。'),
      el('div', { className: 'cap-grid' }, featurePacks.map(function (pack) {
        return renderCapabilityCard(pack, toggleFeaturePack)
      }))))
  }

  if (communityBundles.length > 0) {
    host.append(el('div', { className: 'cap-group' },
      el('h3', {}, '社区扩展插件'),
      el('p', { className: 'cap-group-hint' }, '关闭后成员 Host 不加载该包（零内存、零入口、零外网请求）；需要时可随时重新启用。'),
      el('div', { className: 'cap-grid' }, communityBundles.map(function (item) {
        return renderCapabilityCard(item, toggleBundle)
      }))))
  }
}

async function applyCapabilityMutation(payload, label, checkbox) {
  errorBox.textContent = ''
  if (checkbox) checkbox.disabled = true
  try {
    const baseline = await readCurrentHostBaseline()
    const result = await api('/admin/capabilities', { method: 'PUT', body: JSON.stringify(payload) })
    await refresh()
    const replaced = Number(result && result.hostsReplaced || 0)
    if (replaced > 0) {
      notifyOuterShellRestarting(label, replaced)
      showRestartModal({
        actionLabel: label,
        changeKind: '能力与插件配置',
        hostsReplaced: replaced,
        memberRestarting: Boolean(result.memberHostRestarting || (baseline && baseline.hadHost)),
        baseline: baseline,
      })
    } else {
      toast(label + '（已保存，将在成员下次进入时生效）')
    }
  } catch (error) {
    errorBox.textContent = error && error.message ? error.message : String(error)
    await refresh().catch(function () {})
  } finally {
    if (checkbox) checkbox.disabled = false
  }
}

async function toggleBundle(item, enabled, checkbox) {
  const stateValue = enabled ? 'enabled' : 'disabled'
  const label = (enabled ? '已启用「' : '已关闭「') + (item.title || item.name) + '」'
  await applyCapabilityMutation({ bundleOverrides: { [item.name]: stateValue } }, label, checkbox)
}

async function toggleFeaturePack(pack, enabled, checkbox) {
  const stateValue = enabled ? 'enabled' : 'disabled'
  const label = (enabled ? '已启用套件「' : '已关闭套件「') + (pack.title || pack.id) + '」'
  await applyCapabilityMutation({ featureOverrides: { [pack.id]: stateValue } }, label, checkbox)
}

async function refresh() {
  const results = await Promise.all([
    api('/admin/self'), api('/admin/members'), api('/admin/models'),
    api('/admin/capabilities'), api('/admin/plugins'), api('/admin/model-catalog'),
    api('/admin/ocr').catch(() => null),
  ])
  const self = results[0]
  const members = results[1]
  const models = results[2]
  state.self = self.member
  state.owner = members.owner
  state.members = members.members
  state.models = models
  state.capabilities = results[3]
  state.plugins = results[4]
  state.catalog = results[5]
  state.ocr = results[6]
  const whoName = byId('whoName')
  if (whoName) whoName.textContent = memberLabel(self.member)
  const rolePill = byId('rolePill')
  rolePill.textContent = self.member.role
  rolePill.className = 'pill ' + self.member.role
  renderMembers()
  renderModels()
  renderOcr()
  renderCapabilities()
  renderPlugins()
  renderAudit((await api('/admin/audit?limit=50')).entries)
}

function renderOcr() {
  const cfg = state.ocr
  if (!cfg) return
  byId('ocrEnabled').checked = cfg.enabled !== false
  byId('ocrProvider').value = cfg.provider || 'paddleocr-vl'
  byId('ocrEndpoint').value = cfg.endpoint || ''
  byId('ocrConcurrency').value = String(cfg.maxConcurrency || 2)
  byId('ocrBatchPages').value = String(cfg.pdfBatchPages || 10)
  byId('ocrTimeoutSec').value = String(Math.round((cfg.timeoutMs || 180000) / 1000))
  const opts = cfg.options || {}
  byId('ocrOptSeal').checked = opts.useSealRecognition !== false
  byId('ocrOptChart').checked = opts.useChartRecognition !== false
  byId('ocrOptMergeTables').checked = opts.mergeTables !== false
  byId('ocrOptRelevelTitles').checked = opts.relevelTitles !== false
  byId('ocrOptImageBlock').checked = opts.useOcrForImageBlock === true
  byId('ocrOptOrient').checked = opts.useDocOrientationClassify === true
  byId('ocrOptUnwarp').checked = opts.useDocUnwarping === true
  byId('ocrKeyState').textContent = cfg.credentialSet ? '（已设置密钥）' : '（未设置，可选）'
  byId('ocrClearKey').disabled = !cfg.credentialSet
  renderOcrQueue(cfg.queue)
}

function renderOcrQueue(q) {
  const box = byId('ocrQueueStatus')
  if (!box) return
  if (!q) { box.textContent = '队列信息暂不可用'; return }
  const p = q.byPriority || {}
  box.textContent =
    '状态：' + (state.ocr && state.ocr.configured ? '已启用' : '未配置服务地址')
    + ' · 运行中 ' + String(q.running || 0) + '/' + String(q.maxConcurrency || 2)
    + ' · 排队 ' + String(q.queued || 0)
    + '（对话 P0=' + String(p[0] || 0) + '，面板 P1=' + String(p[1] || 0) + '，知识库 P2=' + String(p[2] || 0) + '）'
    + ' · 累计完成 ' + String(q.totalCompleted || 0) + ' / 失败 ' + String(q.totalFailed || 0)
}

function collectOcrPayload() {
  return {
    enabled: byId('ocrEnabled').checked,
    provider: byId('ocrProvider').value || 'paddleocr-vl',
    endpoint: byId('ocrEndpoint').value.trim(),
    maxConcurrency: Math.max(1, Math.min(8, Number(byId('ocrConcurrency').value) || 2)),
    pdfBatchPages: Math.max(1, Math.min(100, Number(byId('ocrBatchPages').value) || 10)),
    timeoutMs: Math.max(5000, Math.min(600000, Math.round((Number(byId('ocrTimeoutSec').value) || 180) * 1000))),
    options: {
      useLayoutDetection: true,
      useSealRecognition: byId('ocrOptSeal').checked,
      useChartRecognition: byId('ocrOptChart').checked,
      mergeTables: byId('ocrOptMergeTables').checked,
      relevelTitles: byId('ocrOptRelevelTitles').checked,
      restructurePages: true,
      prettifyMarkdown: true,
      useOcrForImageBlock: byId('ocrOptImageBlock').checked,
      useDocOrientationClassify: byId('ocrOptOrient').checked,
      useDocUnwarping: byId('ocrOptUnwarp').checked,
    },
  }
}

/**
 * The plugin ops page: what boots, what each member mounted, and the history a
 * rollback can use. Read-only apart from the three recovery actions.
 */
function renderPlugins() {
  const plugins = state.plugins
  byId('pluginDigest').textContent = '组合摘要 ' + plugins.digest
    + ' · 启动 ' + plugins.bundles.length + ' 个包'
    + (plugins.installed.length > 0 ? ' · 额外安装 ' + plugins.installed.join('、') : ' · 没有额外安装的包')
    + (plugins.latestSnapshot ? ' · 最近快照 ' + plugins.latestSnapshot.id : ' · 还没有快照')

  const breaker = byId('pluginBreaker')
  breaker.replaceChildren()
  if (plugins.breaker) {
    breaker.append(el('p', { className: 'hint', style: 'color:#ff8a8a' },
      '熔断记录：组合 ' + plugins.breaker.digest + ' 启动失败（' + plugins.breaker.member + '），已自动回滚到 '
      + plugins.breaker.restoredFrom + '。原因：' + plugins.breaker.reason))
  }

  const memberRows = byId('pluginMemberRows')
  memberRows.replaceChildren()
  plugins.members.forEach(function (row) {
    const skipped = row.skipped || []
    memberRows.append(el('tr', {},
      el('td', {}, row.member),
      el('td', {}, row.booted ? '已启动' : '未启动'),
      el('td', {}, row.booted ? String(row.mounted) : '—'),
      el('td', { style: 'color:' + (skipped.length > 0 ? '#ff8a8a' : '#7d8798') },
        skipped.length > 0
          ? skipped.map(entry => entry.packageName + ': ' + entry.reason).join('; ')
          : row.booted ? '无' : '还没有启动过')))
  })

  const snapshotRows = byId('pluginSnapshotRows')
  snapshotRows.replaceChildren()
  if (plugins.snapshots.length === 0) {
    snapshotRows.append(el('tr', {}, el('td', { colspan: '4', className: 'hint' }, '还没有快照：任何成员 Host 成功启动后会自动留一份，也可以现在手动保存。')))
  }
  plugins.snapshots.forEach(function (entry) {
    snapshotRows.append(el('tr', {},
      el('td', {}, entry.id),
      el('td', {}, entry.reason || ''),
      el('td', {}, entry.actor || ''),
      el('td', {}, el('button', { className: 'act', type: 'button', onclick: function () { return rollbackToSnapshot(entry.id) } }, '回滚到这一份'))))
  })
}

async function rollbackToSnapshot(id) {
  if (!window.confirm('把全组织组合回滚到 ' + id + '？所有成员 Host 会被替换。')) return
  await act(function () {
    return api('/admin/plugins/rollback', { method: 'POST', body: JSON.stringify({ id: id }) })
  }, '已回滚到 ' + id)
}

async function act(operation, message) {
  errorBox.textContent = ''
  try {
    await operation()
    if (message) toast(message)
    await refresh()
  } catch (error) {
    errorBox.textContent = error && error.message ? error.message : String(error)
  }
}

/**
 * Show a one-time password, once.
 *
 * This is the only moment it exists in plaintext: the roster keeps a hash, the
 * console never asks for it back, and closing this dialog is the end of it. That
 * is why closing asks first, and why the text is selectable in one click.
 */
function showOtp(payload) {
  const dialog = document.createElement('dialog')
  dialog.className = 'otp'
  const title = document.createElement('p')
  title.className = 'otp-title'
  title.textContent = '一次性口令（只显示这一次）'
  const account = document.createElement('p')
  account.className = 'otp-line'
  account.textContent = '账号：' + payload.member
  const code = document.createElement('code')
  code.className = 'otp-code'
  code.textContent = payload.oneTimePassword
  const expiry = document.createElement('p')
  expiry.className = 'otp-line'
  expiry.textContent = '有效期至 ' + (payload.expiresAt ? new Date(payload.expiresAt).toLocaleString('zh-CN') : '未知')
  const hint = document.createElement('p')
  hint.className = 'hint'
  hint.textContent = '当面或经可靠渠道转达给本人：对方用它登录后必须先设定自己的密码，设定成功时这枚口令立即作废。'
  const actions = el('div', { className: 'row' })
  actions.append(
    el('button', { className: 'act primary', type: 'button', onClick: () => copyOtp(payload) }, '复制口令'),
    el('button', { className: 'act', type: 'button', onClick: () => dialog.close() }, '我已转达'),
  )
  dialog.append(title, account, code, expiry, hint, actions)
  document.body.append(dialog)
  dialog.addEventListener('close', () => dialog.remove())
  dialog.addEventListener('cancel', function (event) {
    event.preventDefault()
    if (window.confirm('关掉之后这枚口令就再也看不到了。确定？')) dialog.close()
  })
  dialog.showModal()
}

function copyOtp(payload) {
  const text = payload.member + ' 的一次性口令：' + payload.oneTimePassword + '（有效期至 ' + payload.expiresAt + '）'
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast('口令已复制'), () => toast('复制失败，请手动选取'))
  } else {
    toast('请手动选取上面的口令')
  }
}

async function renameMember(member) {
  const next = window.prompt('设置 ' + member.id + ' 的用户名（允许中文与重名；留空清除）', member.name || '')
  if (next === null) return
  await act(function () {
    return api('/admin/members/' + encodeURIComponent(member.id), {
      method: 'PATCH',
      body: JSON.stringify({ name: next }),
    })
  }, '用户名已更新')
}

async function reissuePassword(member) {
  if (!window.confirm('为 ' + memberLabel(member) + ' 重新签发一次性口令？旧密码和该成员的全部会话会立即失效。')) return
  errorBox.textContent = ''
  try {
    const result = await api('/admin/members/' + encodeURIComponent(member.id) + '/otp', { method: 'POST' })
    await refresh()
    showOtp({ member: memberLabel(member), oneTimePassword: result.oneTimePassword, expiresAt: result.expiresAt })
  } catch (error) {
    errorBox.textContent = error && error.message ? error.message : String(error)
  }
}

async function removeMember(member) {
  if (!window.confirm('删除成员 ' + memberLabel(member) + '？其 home 目录默认保留。')) return
  await act(function () {
    return api('/admin/members/' + encodeURIComponent(member.id), { method: 'DELETE' })
  }, '已删除')
}

function confirmModal(options) {
  return new Promise(function (resolve) {
    const dialog = document.createElement('dialog')
    dialog.className = 'modal'
    dialog.setAttribute('data-admin-modal', options.kind || 'confirm')
    let settled = false
    const finish = function (accepted) {
      if (settled) return
      settled = true
      dialog.close()
      dialog.remove()
      resolve(accepted)
    }
    dialog.append(el('p', { className: 'modal-title' }, options.title))
    ;(options.lines || []).forEach(function (line) {
      if (line) dialog.append(el('p', { className: 'modal-line' }, line))
    })
    if (options.details && options.details.length > 0) {
      dialog.append(el('div', { className: 'modal-detail' }, options.details.map(function (item) {
        return el('div', {}, item)
      })))
    }
    if (options.warning) {
      dialog.append(el('div', { className: 'modal-warn' }, options.warning))
    }
    if (options.dangerNote) {
      dialog.append(el('div', { className: 'modal-danger-note' }, options.dangerNote))
    }
    const cancelBtn = el('button', { className: 'act', type: 'button', onClick: function () { finish(false) } }, options.cancelLabel || '取消')
    const confirmBtn = el('button', {
      className: options.danger ? 'act danger-solid' : 'act primary',
      type: 'button',
      onClick: function () { finish(true) },
    }, options.confirmLabel || '确认')
    dialog.append(el('div', { className: 'modal-actions' }, cancelBtn, confirmBtn))
    document.body.append(dialog)
    dialog.addEventListener('cancel', function (event) { event.preventDefault(); finish(false) })
    dialog.addEventListener('click', function (event) { if (event.target === dialog) finish(false) })
    dialog.showModal()
    cancelBtn.focus()
  })
}

async function readCurrentHostBaseline() {
  try {
    const response = await fetch('/whoami', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
    if (!response.ok) return null
    const body = await response.json().catch(() => null)
    if (!body) return null
    const memberId = (body.member && body.member.id) || body.id
    const fromHosts = Array.isArray(body.hosts) ? body.hosts.find(item => item.member === memberId) : null
    const hs = body.hostState || null
    return {
      memberId: memberId,
      port: (hs && hs.port) || (fromHosts && fromHosts.port) || null,
      revision: (hs && hs.revision) || (fromHosts && fromHosts.revision) || null,
      hadHost: Boolean((hs && hs.phase === 'ready') || (fromHosts && fromHosts.ready)),
    }
  } catch {
    return null
  }
}

function notifyOuterShellRestarting(actionLabel, hostsReplaced) {
  if (window.parent && window.parent !== window) {
    try {
      window.parent.postMessage({
        type: 'workdsh:host-restarting',
        reason: 'models',
        action: actionLabel,
        hostsReplaced: hostsReplaced,
      }, window.location.origin)
    } catch {
      // Ignore cross-origin or detached parent errors.
    }
  }
}

function showRestartModal(options) {
  const hostsReplaced = Number(options.hostsReplaced || 0)
  const memberRestarting = options.memberRestarting === true
  const baseline = options.baseline || null
  const changeKind = options.changeKind || '模型配置'
  const dialog = document.createElement('dialog')
  dialog.className = 'modal'
  dialog.setAttribute('data-admin-modal', 'host-restart')

  const title = el('p', { className: 'modal-title' }, '服务正在重启')
  const summary = el('p', { className: 'modal-line' },
    (options.actionLabel || (changeKind + '已更新')) + '。' + changeKind + '变更会立即重启受影响的 ' + hostsReplaced + ' 个在线工作台服务（通常需要约 15–40 秒），期间正在进行的对话会短暂中断并自动重连。')
  const extraNode = options.extraNote ? el('div', { className: 'modal-warn' }, options.extraNote) : null
  const spinner = el('span', { className: 'modal-spinner', 'aria-hidden': 'true' })
  const statusText = el('span', {}, memberRestarting
    ? '正在重启当前工作台服务，请稍候…'
    : '已触发在线成员的工作台服务重启，对方页面将在重连后自动加载最新' + changeKind + '。')
  const statusBox = el('div', { className: 'modal-status', 'data-state': memberRestarting ? 'restarting' : 'ready', role: 'status' }, spinner, statusText)
  const closeBtn = el('button', { className: 'act primary', type: 'button', onClick: function () { dialog.close() } }, '知道了')

  dialog.append(title, summary)
  if (extraNode) dialog.append(extraNode)
  dialog.append(statusBox, el('div', { className: 'modal-actions' }, closeBtn))
  document.body.append(dialog)

  let stopped = false
  let pollTimer = null
  const startedAt = Date.now()
  let sawTransition = false

  const cleanup = function () {
    stopped = true
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
    dialog.remove()
  }
  dialog.addEventListener('close', cleanup)

  const poll = async function () {
    if (stopped || !memberRestarting) return
    const elapsedSec = Math.max(1, Math.floor((Date.now() - startedAt) / 1000))
    try {
      const response = await fetch('/whoami', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
      if (stopped) return
      if (response.status === 401 || response.status === 403) {
        location.replace('/login')
        return
      }
      if (response.ok) {
        const body = await response.json().catch(() => null)
        const hs = body && body.hostState ? body.hostState : null
        const memberId = (body && body.member && body.member.id) || (baseline && baseline.memberId)
        const hostRow = body && Array.isArray(body.hosts) ? body.hosts.find(item => item.member === memberId) : null
        const phase = hs ? hs.phase : (hostRow ? (hostRow.stale ? 'restarting' : (hostRow.ready ? 'ready' : 'starting')) : 'stopped')
        const portNow = (hs && hs.port) || (hostRow && hostRow.port) || null
        const revNow = (hs && hs.revision) || (hostRow && hostRow.revision) || null

        if (phase === 'restarting' || phase === 'starting' || phase === 'stopped') {
          sawTransition = true
          statusBox.dataset.state = 'restarting'
          statusText.textContent = phase === 'starting'
            ? '新工作台服务正在启动中（已等待 ' + elapsedSec + ' 秒）…'
            : '正在停止旧服务并准备重启（已等待 ' + elapsedSec + ' 秒）…'
        } else if (phase === 'error') {
          title.textContent = '服务重启失败'
          statusBox.dataset.state = 'error'
          statusText.textContent = '工作台服务重启失败：' + ((hs && hs.error) || '未知错误') + '，请稍后刷新重试。'
          return
        } else if (phase === 'ready') {
          const changed = Boolean(
            sawTransition ||
            (baseline && baseline.port && portNow && portNow !== baseline.port) ||
            (baseline && baseline.revision && revNow && revNow !== baseline.revision) ||
            elapsedSec >= 4
          )
          if (changed) {
            title.textContent = '服务已重启就绪'
            statusBox.dataset.state = 'ready'
            statusText.textContent = '当前工作台服务已重启完成（耗时约 ' + elapsedSec + ' 秒），现在可以正常使用最新' + changeKind + '。'
            return
          }
          statusText.textContent = '正在等待旧工作台排空并重启（已等待 ' + elapsedSec + ' 秒）…'
        }
      }
    } catch {
      if (stopped) return
      statusText.textContent = '正在等待工作台服务恢复连接（已等待 ' + elapsedSec + ' 秒）…'
    }
    if (!stopped && elapsedSec < 180) {
      pollTimer = setTimeout(poll, 1200)
    } else if (!stopped) {
      statusText.textContent = '重启耗时较长，你可以关闭弹窗稍后刷新工作台查看状态。'
    }
  }

  dialog.showModal()
  closeBtn.focus()
  if (memberRestarting) {
    pollTimer = setTimeout(poll, 700)
  }
}

async function clearKey(provider) {
  const confirmed = await confirmModal({
    kind: 'clear-key',
    title: '确认清除「' + (provider.displayName || provider.route) + '」的密钥？',
    lines: ['确认后将立即从组织凭据库移除该提供商的 API Key，使用该提供商的模型请求将无法通过鉴权。'],
    details: [
      '提供商：' + provider.route,
      '密钥引用：' + provider.credentialRef,
    ],
    warning: '此操作只清除凭据，不会重启工作台服务；之后可在卡片上重新设置密钥。',
    confirmLabel: '确认清除密钥',
    danger: true,
  })
  if (!confirmed) return
  await act(function () {
    return api('/admin/models/credential?route=' + encodeURIComponent(provider.route), { method: 'DELETE' })
  }, '密钥已清除')
}

async function setKey(provider) {
  const secret = window.prompt('输入 ' + provider.route + ' 的 API Key（写入组织凭据库，不会回显）')
  if (secret === null || secret === '') return
  await act(function () {
    return api('/admin/models/credential', { method: 'PUT', body: JSON.stringify({ route: provider.route, secret: secret }) })
  }, '密钥已保存')
}

async function removeProvider(provider) {
  const current = state.models.defaultModel
  const clearsDefault = Boolean(current && current.provider === provider.route)
  const confirmed = await confirmModal({
    kind: 'remove-provider',
    title: '确认移除提供商「' + (provider.displayName || provider.route) + '」？',
    lines: ['移除后该提供商及其模型配置将从组织策略中删除，所有成员将不再看到该提供商的模型。'],
    details: [
      '提供商 ID：' + provider.route,
      '包含模型：' + modelsText(provider),
      'API 类型：' + apiText(provider),
    ],
    warning: clearsDefault ? '注意：当前默认模型（' + current.provider + ' / ' + current.model + '）归属于此提供商，移除后默认模型将被清空！' : null,
    dangerNote: '服务重启提醒：确认移除后将立即重启所有在线成员的工作台服务（预计约 15–40 秒），正在进行的对话会短暂中断并自动重连。',
    confirmLabel: '确认移除并重启服务',
    danger: true,
  })
  if (!confirmed) return

  const providers = providerMap()
  delete providers[provider.route]
  const nextDefault = clearsDefault ? null : current
  // Removing the provider the form is editing would leave it editing something that
  // no longer exists; drop back to the add form in that case.
  if (editing === provider.route) resetForm()
  errorBox.textContent = ''
  try {
    const baseline = await readCurrentHostBaseline()
    const result = await api('/admin/models', { method: 'PUT', body: JSON.stringify({ providers: providers, defaultModel: nextDefault }) })
    await refresh()
    const replaced = Number(result && result.hostsReplaced || 0)
    if (replaced > 0) {
      notifyOuterShellRestarting('移除提供商 ' + provider.route, replaced)
      showRestartModal({
        actionLabel: '提供商「' + (provider.displayName || provider.route) + '」已移除',
        hostsReplaced: replaced,
        memberRestarting: Boolean(result.memberHostRestarting || (baseline && baseline.hadHost)),
        baseline: baseline,
      })
    } else {
      toast('提供商已移除（当前无在线工作台服务需要重启）')
    }
  } catch (error) {
    errorBox.textContent = error && error.message ? error.message : String(error)
  }
}

const TABS = document.querySelectorAll('nav button')
TABS.forEach(function (button) {
  button.addEventListener('click', function () {
    TABS.forEach(other => other.setAttribute('aria-selected', String(other === button)))
    document.querySelectorAll('section').forEach(function (section) {
      section.dataset.active = String(section.dataset.tab === button.dataset.tab)
    })
  })
})

byId('createMember').addEventListener('submit', function (event) {
  event.preventDefault()
  // Capture the element: currentTarget is only valid during dispatch, and this
  // handler awaits before it resets.
  const formElement = event.currentTarget
  const form = new FormData(formElement)
  const payload = { id: form.get('id'), role: form.get('role') }
  const nameVal = String(form.get('name') || '').trim()
  if (nameVal) payload.name = nameVal
  errorBox.textContent = ''
  api('/admin/members', { method: 'POST', body: JSON.stringify(payload) })
    .then(function (created) {
      formElement.reset()
      showOtp({ member: memberLabel(created.member), oneTimePassword: created.oneTimePassword, expiresAt: created.expiresAt })
      return refresh()
    })
    .catch(function (error) { errorBox.textContent = error && error.message ? error.message : String(error) })
})

byId('transferOwner').addEventListener('submit', function (event) {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  const target = form.get('memberId')
  if (!window.confirm('把所有权转让给 ' + target + '？你会降为 admin。')) return
  act(function () {
    return api('/admin/ownership', { method: 'POST', body: JSON.stringify({ memberId: target }) })
  }, '所有权已转让')
})

byId('routeMode').addEventListener('click', function (event) {
  const button = event.target.closest('button.seg')
  if (button !== null) setMode(button.dataset.mode)
})
byId('presetRoute').addEventListener('change', syncForm)
byId('routeInput').addEventListener('input', syncForm)
byId('addModel').addEventListener('click', function () { addModelRow('') })
byId('cancelEdit').addEventListener('click', function () { resetForm() })

/**
 * Save one provider, and its key in the same gesture.
 *
 * Two requests because the credential store is not part of the policy document, and
 * the spec keeps it that way (a rotation must not need a host restart). If the key
 * write fails, the provider is already saved: say so instead of pretending nothing
 * happened, and let the card's own button retry it.
 */
byId('addProvider').addEventListener('submit', async function (event) {
  event.preventDefault()
  clearFormError()
  const isEdit = editing !== null
  const route = formRoute()
  if (!route) {
    showFormError(formMode === 'preset' ? '请选择一个内置提供商' : '提供商 ID 不能为空', formMode === 'preset' ? 'presetRoute' : 'routeInput')
    return
  }
  const baseURL = byId('baseUrlInput').value.trim()
  if (formMode === 'custom' && !baseURL) {
    showFormError('自定义提供商必须填写 baseURL', 'baseUrlInput')
    return
  }
  const secret = byId('secretInput').value
  const existing = state.models.providers.find(provider => provider.route === route)

  const providers = providerMap()
  const entry = Object.assign({}, providers[route] || { apiKeyEnv: credentialRefFor(route) })
  if (formMode === 'preset') {
    // The catalog decides the protocol; overriding it is custom mode's job.
    delete entry.api
    if (baseURL) entry.baseURL = baseURL
    else delete entry.baseURL
  } else {
    entry.api = byId('apiSelect').value
    entry.baseURL = baseURL
  }
  const models = collectModels(existing && existing.models)
  if (models.length > 0) entry.models = models
  else delete entry.models
  providers[route] = entry
  byId('saveRoute').disabled = true
  try {
    const baseline = await readCurrentHostBaseline()
    const savedResult = await api('/admin/models', {
      method: 'PUT',
      body: JSON.stringify({ providers: providers, defaultModel: state.models.defaultModel }),
    })
    if (secret !== '') {
      try {
        await api('/admin/models/credential', { method: 'PUT', body: JSON.stringify({ route: route, secret: secret }) })
      } catch (error) {
        // The provider is saved; only the key did not land. Keep the edit state so
        // the admin can simply press 保存修改 again after the cause is fixed.
        showFormError('提供商已保存，但密钥写入失败：' + (error && error.message ? error.message : String(error)), 'secretInput')
        await refresh()
        return
      }
    }
    const saved = route
    const keptOrUnset = secret === ''
    const hasKeyNow = !keptOrUnset || (existing !== undefined && existing.credentialSet === true) || Boolean(entry.headers && entry.headers.Authorization)
    const isLoopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(baseURL || '')
    resetForm()
    await refresh()
    const keyNote = keptOrUnset && !hasKeyNow
      ? (isLoopback
        ? '未填密钥：若使用本地无鉴权接口（如 vLLM）请确保服务端免鉴权或已配置占位头。'
        : '尚未配置 API Key，远端服务请在上方提供商卡片上补填密钥。')
      : null
    const replaced = Number(savedResult && savedResult.hostsReplaced || 0)
    if (replaced > 0) {
      notifyOuterShellRestarting('保存提供商 ' + saved, replaced)
      showRestartModal({
        actionLabel: (keptOrUnset ? '提供商「' + saved + '」已保存' : '提供商「' + saved + '」与密钥已保存'),
        hostsReplaced: replaced,
        memberRestarting: Boolean(savedResult.memberHostRestarting || (baseline && baseline.hadHost)),
        baseline: baseline,
        extraNote: keyNote,
      })
    } else {
      toast(keptOrUnset
        ? (hasKeyNow
          ? '提供商 ' + saved + ' 已保存（密钥未改动）'
          : isLoopback
            ? '提供商 ' + saved + ' 已保存（未填密钥；若使用本地无鉴权接口如 vLLM 需确保服务不需要或已配占位头）'
            : '提供商 ' + saved + ' 已保存（未配置 API Key，远端服务请在卡片上补填密钥）')
        : '提供商 ' + saved + ' 与密钥已保存')
    }
  } catch (error) {
    showFormError(error && error.message ? error.message : String(error))
  } finally {
    byId('saveRoute').disabled = false
  }
})

byId('setDefault').addEventListener('submit', function (event) {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  // Re-read the policy first: this PUT replaces the whole document, and sending the
  // provider map from whatever this tab last rendered would silently undo a route
  // saved a moment ago (for example the baseURL typed into the form above).
  void (async function () {
    errorBox.textContent = ''
    try {
      const baseline = await readCurrentHostBaseline()
      const current = await api('/admin/models')
      state.models = current
      const nextProvider = form.get('provider')
      const nextModel = form.get('model')
      const result = await api('/admin/models', {
        method: 'PUT',
        body: JSON.stringify({
          providers: providerMap(),
          defaultModel: { provider: nextProvider, model: nextModel },
        }),
      })
      await refresh()
      const replaced = Number(result && result.hostsReplaced || 0)
      if (replaced > 0) {
        notifyOuterShellRestarting('更新默认模型', replaced)
        showRestartModal({
          actionLabel: '默认模型已切换为 ' + nextProvider + ' / ' + nextModel,
          hostsReplaced: replaced,
          memberRestarting: Boolean(result.memberHostRestarting || (baseline && baseline.hadHost)),
          baseline: baseline,
        })
      } else {
        toast('默认模型已保存')
      }
    } catch (error) {
      errorBox.textContent = error && error.message ? error.message : String(error)
    }
  })()
})

byId('pluginSnapshot').addEventListener('click', function () {
  act(function () {
    return api('/admin/plugins/snapshot', { method: 'POST', body: '{}' })
  }, '已保存一份组合快照')
})

byId('pluginRollback').addEventListener('click', function () {
  if (!window.confirm('把全组织组合回滚到上一份快照？所有成员 Host 会被替换。')) return
  act(function () {
    return api('/admin/plugins/rollback', { method: 'POST', body: '{}' })
  }, '已回滚到上一份快照')
})

byId('pluginRotate').addEventListener('click', function () {
  act(function () {
    return api('/admin/plugins/rotate', { method: 'POST', body: '{}' })
  }, '已标记轮换：成员 Host 会在空闲时被替换')
})

byId('pluginClearBreaker').addEventListener('click', function () {
  act(function () {
    return api('/admin/plugins/breaker', { method: 'DELETE' })
  }, '熔断记录已清除，下一次启动失败会再自动回滚一次')
})

byId('capabilityReset').addEventListener('click', function () {
  if (!window.confirm('恢复全部插件与内置套件为出厂默认状态？已运行的成员 Host 将重启生效。')) return
  void applyCapabilityMutation({ resetDefaults: true }, '已恢复全部能力为出厂默认')
})

byId('ocrForm').addEventListener('submit', async function (event) {
  event.preventDefault()
  const statusEl = byId('ocrTestResult')
  statusEl.textContent = ''
  errorBox.textContent = ''
  const payload = collectOcrPayload()
  const secret = byId('ocrSecret').value.trim()
  try {
    state.ocr = await api('/admin/ocr', { method: 'PUT', body: JSON.stringify(payload) })
    if (secret) {
      state.ocr = await api('/admin/ocr/credential', { method: 'PUT', body: JSON.stringify({ secret: secret }) })
      byId('ocrSecret').value = ''
    }
    renderOcr()
    toast('OCR 配置已保存并实时生效（无需重启工作台服务）')
  } catch (error) {
    errorBox.textContent = error && error.message ? error.message : String(error)
  }
})

byId('ocrTestBtn').addEventListener('click', async function () {
  const statusEl = byId('ocrTestResult')
  const btn = byId('ocrTestBtn')
  btn.disabled = true
  statusEl.style.color = '#93a0b8'
  statusEl.textContent = '正在探测 OCR 服务连通性…'
  try {
    const payload = collectOcrPayload()
    const secret = byId('ocrSecret').value.trim()
    if (secret) payload.secret = secret
    const res = await api('/admin/ocr/test', { method: 'POST', body: JSON.stringify(payload) })
    if (res.ok) {
      statusEl.style.color = '#8fe0b0'
      statusEl.textContent = '连通成功（耗时 ' + String(res.latencyMs || 0) + ' ms）'
    } else {
      statusEl.style.color = '#ff8a8a'
      statusEl.textContent = '连通失败：' + String(res.error || '未知错误')
    }
  } catch (error) {
    statusEl.style.color = '#ff8a8a'
    statusEl.textContent = '探测异常：' + (error && error.message ? error.message : String(error))
  } finally {
    btn.disabled = false
  }
})

byId('ocrClearKey').addEventListener('click', async function () {
  if (!window.confirm('确认清除 OCR 服务的访问密钥？')) return
  await act(function () { return api('/admin/ocr/credential', { method: 'DELETE' }) }, 'OCR 密钥已清除')
})

byId('ocrRefreshQueue').addEventListener('click', async function () {
  try {
    const res = await api('/admin/ocr/queue')
    renderOcrQueue(res.queue)
  } catch (error) {
    errorBox.textContent = error && error.message ? error.message : String(error)
  }
})

byId('signOut').addEventListener('click', async function () {
  await fetch('/logout', { method: 'POST' })
  location.replace('/login')
})

refresh().catch(function (error) {
  errorBox.textContent = error && error.message ? error.message : String(error)
})
`

const SHELL = (member, organization) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(organization)} — 组织管理</title><style>${STYLE}</style></head><body>
<header>
  <h1>${escapeHtml(organization)}</h1>
  <span class="who"><span id="whoName">${escapeHtml(member.name ? `${member.name} (${member.id})` : member.id)}</span> · <span id="rolePill" class="pill">${escapeHtml(member.role)}</span></span>
  <span class="spacer"></span>
  <button class="act" id="signOut">退出</button>
</header>
<nav role="tablist">
  <button role="tab" aria-selected="true" data-tab="members">成员</button>
  <button role="tab" aria-selected="false" data-tab="models">模型</button>
  <button role="tab" aria-selected="false" data-tab="ocr">文档解析 / OCR</button>
  <button role="tab" aria-selected="false" data-tab="capabilities">能力</button>
  <button role="tab" aria-selected="false" data-tab="plugins">插件</button>
  <button role="tab" aria-selected="false" data-tab="audit">审计</button>
</nav>
<main>
  <div id="error" role="alert"></div>

  <section data-tab="members" data-active="true">
    <h2>成员</h2>
    <p class="hint">底层账号 ID 唯一且不可变（拼音、小写，如 xiaochen），决定成员主目录与审计主体；「用户名」支持中文、允许重名且可随时修改——组织内不重名时可直接用用户名登录。
      角色层级 owner &gt; admin &gt; member。同级不能互管；所有权只能转让。</p>
    <table><thead><tr><th>用户名 / 账号 ID</th><th>角色</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody id="memberRows"></tbody></table>
    <form class="inline" id="createMember">
      <label>账号 ID（唯一）<input name="id" required pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*" placeholder="如 lisan" autocapitalize="none" spellcheck="false"></label>
      <label>用户名（可选，支持中文）<input name="name" maxlength="64" placeholder="如 李三"></label>
      <label>角色<select name="role"><option value="member">member</option><option value="admin">admin</option></select></label>
      <button class="act primary" type="submit">添加</button>
    </form>
    <p class="hint">添加后系统给出一枚一次性口令，只显示一次；对方用它登录后必须先设定自己的密码。管理员从不知道任何人的密码。
      大小写不影响：输入 XiaoChen 会存成 xiaochen（名册里 tolower 后不许重复）。</p>
    <h2>所有权</h2>
    <p class="hint">组织有且只有一个 owner。转让后，原 owner 降为 admin。</p>
    <form class="inline" id="transferOwner">
      <label>新 owner<select name="memberId" id="transferTarget"></select></label>
      <button class="act danger" type="submit">转让所有权</button>
    </form>
  </section>

  <section data-tab="models">
    <h2>模型</h2>
    <p class="hint">组织级配置：写进每个成员 Host 的补丁链，密钥写入组织唯一凭据库，成员的 home 里只会出现密钥引用名。
      保存后成员 Host <strong>立即</strong>轮换（正在生成的回答会中断一次，页面自己重连）；只换密钥不需要轮换。</p>
    <div id="modelCards"></div>

    <h2 id="formTitle">添加 / 更新提供商</h2>
    <div class="segmented" id="routeMode" role="group" aria-label="提供商类型">
      <button type="button" class="seg" data-mode="preset" aria-pressed="true">用预设提供商</button>
      <button type="button" class="seg" data-mode="custom" aria-pressed="false">自定义提供商</button>
    </div>
    <form class="inline" id="addProvider" data-mode="preset">
      <label data-mode-only="preset">内置提供商<select name="preset" id="presetRoute"></select></label>
      <label data-mode-only="custom">提供商 ID<input name="route" id="routeInput" pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="my-gateway" autocapitalize="none" spellcheck="false"></label>
      <label data-mode-only="preset">API 类型<span class="readonly" id="presetApi">跟随内置目录</span></label>
      <label data-mode-only="custom">API 类型<select name="api" id="apiSelect">
        <option value="openai-completions">openai-completions</option>
        <option value="openai-responses">openai-responses</option>
        <option value="anthropic-messages">anthropic-messages</option>
        <option value="google-generative-ai">google-generative-ai</option>
      </select></label>
      <label>baseURL<input name="baseURL" id="baseUrlInput" placeholder=""></label>
      <label>API Key<span class="keyState" id="keyState"></span><input name="secret" id="secretInput" type="password" autocomplete="new-password" placeholder=""></label>
      <div class="modelRows" id="modelRows"></div>
      <button class="act" type="button" id="addModel">＋ 加一个模型</button>
      <button class="act primary" type="submit" id="saveRoute">添加提供商</button>
      <button class="act" type="button" id="cancelEdit" hidden>取消编辑</button>
      <p class="formError" id="formError" role="alert"></p>
    </form>
    <p class="hint" id="routeHint"></p>

    <h2>默认模型</h2>
    <p class="hint">新会话的起点，用「提供商 + 模型 id」表示。切换它同样是一次策略变更，成员 Host 会立即轮换。</p>
    <form class="inline" id="setDefault">
      <label>提供商<select name="provider" id="defaultProvider"></select></label>
      <label>模型 id<input name="model" id="defaultModel" placeholder="deepseek-flash"></label>
      <button class="act primary" type="submit">保存默认模型</button>
    </form>
  </section>

  <section data-tab="ocr">
    <h2>离线文档解析与 OCR 服务</h2>
    <p class="hint">组织级统一配置，由前台门集中实施三级优先级排队（对话 P0 &gt; 识别中心 P1 &gt; 知识库批量入库 P2）。保存后<strong>立即热生效，无需重启任何成员工作台服务</strong>；服务地址留空或宕机时自动故障开放，绝不阻塞发消息。</p>
    <div class="card">
      <h3>实时队列状态</h3>
      <p class="hint" id="ocrQueueStatus" style="margin:.4rem 0 0">正在读取…</p>
      <div class="row">
        <button class="act" type="button" id="ocrRefreshQueue">刷新队列</button>
      </div>
    </div>
    <form class="inline" id="ocrForm">
      <label style="flex-direction:row;align-items:center;gap:.45rem;flex-basis:100%">
        <input type="checkbox" id="ocrEnabled" style="width:auto;min-width:auto" checked>
        <span>启用离线 OCR（对话图片/扫描 PDF 自动识别 + 资料与知识库后台低优入库）</span>
      </label>
      <label>引擎类型<select id="ocrProvider"><option value="paddleocr-vl">PaddleOCR-VL（离线版面解析）</option></select></label>
      <label>服务地址（endpoint）<input id="ocrEndpoint" placeholder="如 http://127.0.0.1:8118" style="min-width:22rem" spellcheck="false"></label>
      <label>访问密钥（可选）<span class="keyState" id="ocrKeyState"></span><input id="ocrSecret" type="password" autocomplete="new-password" placeholder="无鉴权可留空" style="min-width:14rem"></label>
      <label>最大并发（1–8）<input id="ocrConcurrency" type="number" min="1" max="8" value="2" style="min-width:6rem;width:6.5rem"></label>
      <label>PDF 批页数<input id="ocrBatchPages" type="number" min="1" max="100" value="10" style="min-width:6rem;width:6.5rem"></label>
      <label>超时（秒）<input id="ocrTimeoutSec" type="number" min="5" max="600" value="180" style="min-width:6rem;width:6.5rem"></label>
      <div style="flex-basis:100%;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:.35rem .8rem;margin:.4rem 0">
        <label style="flex-direction:row;align-items:center;gap:.4rem"><input type="checkbox" id="ocrOptSeal" style="width:auto;min-width:auto" checked><span>印章识别（useSealRecognition）</span></label>
        <label style="flex-direction:row;align-items:center;gap:.4rem"><input type="checkbox" id="ocrOptChart" style="width:auto;min-width:auto" checked><span>图表识别（useChartRecognition）</span></label>
        <label style="flex-direction:row;align-items:center;gap:.4rem"><input type="checkbox" id="ocrOptMergeTables" style="width:auto;min-width:auto" checked><span>跨页表格合并（mergeTables）</span></label>
        <label style="flex-direction:row;align-items:center;gap:.4rem"><input type="checkbox" id="ocrOptRelevelTitles" style="width:auto;min-width:auto" checked><span>标题层级重构（relevelTitles）</span></label>
        <label style="flex-direction:row;align-items:center;gap:.4rem"><input type="checkbox" id="ocrOptImageBlock" style="width:auto;min-width:auto"><span>内嵌图片块文字识别</span></label>
        <label style="flex-direction:row;align-items:center;gap:.4rem"><input type="checkbox" id="ocrOptOrient" style="width:auto;min-width:auto"><span>方向矫正（需服务端启用预处理器）</span></label>
        <label style="flex-direction:row;align-items:center;gap:.4rem"><input type="checkbox" id="ocrOptUnwarp" style="width:auto;min-width:auto"><span>弯曲展平（需服务端启用预处理器）</span></label>
      </div>
      <div class="row" style="flex-basis:100%;align-items:center">
        <button class="act primary" type="submit" id="ocrSaveBtn">保存配置（实时生效）</button>
        <button class="act" type="button" id="ocrTestBtn">测试连通性</button>
        <button class="act danger" type="button" id="ocrClearKey">清除密钥</button>
        <span id="ocrTestResult" style="font-size:.84rem;margin-left:.4rem"></span>
      </div>
    </form>
  </section>

  <section data-tab="capabilities">
    <h2>能力与插件开关</h2>
    <p class="hint">核心底座与资料/公文/技能/连接器/协同空间始终保持启用；下方为随包携带的可选产品能力、内置技能/模板套件与社区扩展插件。<strong>默认关闭项只有在管理员亲自启用后才会加载</strong>；凡管理员手动切换过的项，后续升级新版镜像时均永久保留。</p>
    <div class="cap-toolbar">
      <p class="hint" id="capabilitySummary" style="margin:0"></p>
      <button class="act" type="button" id="capabilityReset" disabled>恢复出厂默认</button>
    </div>
    <div id="capabilityRows"></div>
  </section>

  <section data-tab="plugins">
    <h2>组织插件</h2>
    <p class="hint">全组织共用一份组合：装、卸、启停都在 DSH 自己的「插件」页与「插件广场」里做，任何成员都可以。
      这里只看和救：组合摘要、每个成员 Host 上一次真正挂载了什么、快照历史，以及三个急救动作。</p>
    <p class="hint" id="pluginDigest"></p>
    <div id="pluginBreaker"></div>
    <div class="row" id="pluginActions">
      <button class="act" type="button" id="pluginSnapshot">保存快照</button>
      <button class="act" type="button" id="pluginRollback">回滚到上一份快照</button>
      <button class="act" type="button" id="pluginRotate">立即轮换全部 Host</button>
      <button class="act danger" type="button" id="pluginClearBreaker">解除熔断</button>
    </div>
    <h2>成员 Host 健康</h2>
    <table><thead><tr><th>成员</th><th>上次启动</th><th>挂载</th><th>跳过（原因）</th></tr></thead><tbody id="pluginMemberRows"></tbody></table>
    <h2>快照</h2>
    <p class="hint">每次有成员 Host 成功启动都会留一份；回滚只恢复组合与锁文件，不删已下载的包。</p>
    <table><thead><tr><th>快照</th><th>来源</th><th>记录者</th><th>操作</th></tr></thead><tbody id="pluginSnapshotRows"></tbody></table>
  </section>

  <section data-tab="audit">
    <h2>管理动作审计</h2>
    <p class="hint">只含管理动作与对象，不含密钥、口令或对话内容。</p>
    <table><thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>对象</th></tr></thead><tbody id="auditRows"></tbody></table>
  </section>
</main>
<div id="toast"></div>
<script>${SCRIPT}</script></body></html>`

/**
 * Render the console.
 * @param options - `{ member, organization }`, used for the header only.
 */
export const adminConsolePage = options => SHELL(options.member, options.organization)

/** The inline client script, so a test can prove it parses. */
export const adminConsoleScript = () => SCRIPT
