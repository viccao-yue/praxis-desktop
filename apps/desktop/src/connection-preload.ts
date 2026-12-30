/** Only the carrier's own login/loading documents receive this preload. No member token API. */
import { ipcRenderer } from 'electron'
import { loadingCopy, loadingStepOrder, type ConnectionLoadingKind, type ConnectionLoadingStep } from './connection-entry.ts'

type LoadingUpdate = { kind?: ConnectionLoadingKind, step: ConnectionLoadingStep }

let pendingLoading: LoadingUpdate | undefined
let domReady = false

function applyLoadingUpdate(payload: LoadingUpdate): void {
  const steps = document.querySelector<HTMLElement>('#steps')
  if (!steps) return
  if (payload.kind && loadingCopy[payload.kind]) {
    const title = document.querySelector<HTMLElement>('#launch-title')
    const desc = document.querySelector<HTMLElement>('#launch-desc')
    if (title) title.textContent = loadingCopy[payload.kind].title
    if (desc) desc.textContent = loadingCopy[payload.kind].description
  }
  const activeIndex = loadingStepOrder.indexOf(payload.step)
  if (activeIndex === -1) return
  for (const item of steps.querySelectorAll<HTMLElement>('li[data-step]')) {
    const index = loadingStepOrder.indexOf(item.dataset.step as ConnectionLoadingStep)
    if (index === -1) continue
    item.classList.toggle('is-done', index < activeIndex)
    item.classList.toggle('is-active', index === activeIndex)
  }
}

ipcRenderer.on('kaiwu:loading-step', (_event, payload: LoadingUpdate) => {
  pendingLoading = payload
  if (domReady) applyLoadingUpdate(payload)
})

window.addEventListener('DOMContentLoaded', () => {
  domReady = true
  if (pendingLoading) applyLoadingUpdate(pendingLoading)
  const form = document.querySelector<HTMLFormElement>('#enterprise-login')
  const status = document.querySelector<HTMLElement>('#status')
  const statusBox = document.querySelector<HTMLElement>('#status-box')
  const accountField = document.querySelector<HTMLElement>('#f-account')
  const passwordField = document.querySelector<HTMLElement>('#f-password')
  const account = document.querySelector<HTMLInputElement>('#account')
  const password = document.querySelector<HTMLInputElement>('#password')
  const reveal = document.querySelector<HTMLButtonElement>('#reveal')
  const slash = document.querySelector<SVGElement>('#slash')
  const SAVED_MASK = '••••••••••••'
  const savedAccount = account?.value.trim() ?? ''
  let usingSavedPassword = Boolean(password?.dataset.saved === '1' && savedAccount)
  const syncSavedState = (): void => {
    if (!password) return
    if (usingSavedPassword) {
      password.type = 'password'
      password.value = SAVED_MASK
      if (reveal) {
        reveal.disabled = true
        reveal.title = '密码已通过系统加密保存；输入新密码可替换'
      }
    } else if (reveal) {
      reveal.disabled = false
      reveal.removeAttribute('title')
    }
  }
  syncSavedState()
  if (password && reveal) {
    reveal.addEventListener('click', () => {
      if (usingSavedPassword) return
      const show = password.type === 'password'
      password.type = show ? 'text' : 'password'
      if (slash) slash.toggleAttribute('hidden', !show)
      reveal.setAttribute('aria-pressed', String(show))
      reveal.setAttribute('aria-label', show ? '隐藏密码' : '显示密码')
    })
  }
  if (password) {
    password.addEventListener('focus', () => {
      if (usingSavedPassword) password.select()
    })
    password.addEventListener('input', () => {
      if (usingSavedPassword) {
        usingSavedPassword = false
        syncSavedState()
      }
    })
  }
  if (account) {
    account.addEventListener('input', () => {
      if (usingSavedPassword && account.value.trim() !== savedAccount) {
        usingSavedPassword = false
        if (password) password.value = ''
        syncSavedState()
      }
    })
  }
  if (account && password && account.value.trim() && !usingSavedPassword) {
    password.focus()
  }
  if (!form || !status) return
  let busy = false
  const clearInvalid = (): void => {
    accountField?.classList.remove('is-invalid')
    passwordField?.classList.remove('is-invalid')
  }
  const setStatus = (message: string, kind: 'error' | 'info' | 'clear'): void => {
    status.textContent = message
    if (!statusBox) return
    statusBox.classList.toggle('is-on', kind !== 'clear' && message.length > 0)
    statusBox.classList.toggle('is-error', kind === 'error')
    statusBox.classList.toggle('is-info', kind === 'info')
    if (kind === 'error') {
      accountField?.classList.add('is-invalid')
      passwordField?.classList.add('is-invalid')
    } else {
      clearInvalid()
    }
  }
  for (const input of [account, password]) {
    input?.addEventListener('input', () => {
      if (statusBox?.classList.contains('is-on')) setStatus('', 'clear')
    })
  }
  const perform = async (value: { account: string, password: string, useSavedPassword: boolean, rememberAccount: boolean }): Promise<void> => {
    if (busy) return
    busy = true
    setStatus('正在核验企业账号并准备本机运行…', 'info')
    for (const button of form.querySelectorAll('button')) button.disabled = true
    try {
      const result = await ipcRenderer.invoke('kaiwu:enterprise-login', value) as { error?: string, clearSavedPassword?: boolean }
      if (result.error) {
        if (result.clearSavedPassword) {
          usingSavedPassword = false
          if (password) {
            password.value = ''
            password.placeholder = '请输入新的登录密码'
            password.focus()
          }
        } else if (value.useSavedPassword) {
          usingSavedPassword = true
        }
        setStatus(result.error, 'error')
      } else {
        setStatus('正在启动本机官方 DSH…', 'info')
      }
    } catch {
      if (value.useSavedPassword) usingSavedPassword = true
      setStatus('无法完成操作，请返回入口后重试', 'error')
    }
    finally {
      busy = false
      for (const button of form.querySelectorAll('button')) button.disabled = false
      syncSavedState()
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault()
    const accountInput = document.querySelector<HTMLInputElement>('#account')!
    const nextPassword = document.querySelector<HTMLInputElement>('#password')!
    const hasPassword = usingSavedPassword || nextPassword.value.length > 0
    if (!accountInput.value.trim() || !hasPassword) {
      setStatus('请输入账号和密码', 'error')
      accountField?.classList.toggle('is-invalid', !accountInput.value.trim())
      passwordField?.classList.toggle('is-invalid', !hasPassword)
      return
    }
    const rememberInput = document.querySelector<HTMLInputElement>('#remember-account')
    const value = {
      account: accountInput.value,
      password: usingSavedPassword ? '' : nextPassword.value,
      useSavedPassword: usingSavedPassword,
      rememberAccount: rememberInput ? rememberInput.checked : true,
    }
    if (!usingSavedPassword) nextPassword.value = ''
    void perform(value)
  })
})
