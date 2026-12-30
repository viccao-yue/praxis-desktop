import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectionEntryHtml, connectionLoadingHtml, enterpriseLoginHtml } from '../src/connection-entry.ts'
import { readRememberedAccount, writeRememberedAccount } from '../src/enterprise-connection-file.ts'

it('renders separate entry choices without permitting configured address HTML injection', () => {
  const html = connectionEntryHtml('\"><script>attack()</script>')
  expect(html).toContain('praxis://personal')
  expect(html).toContain('praxis://enterprise')
  expect(html).toContain('员工端')
  expect(html).toContain('开物成务')
  expect(html).toContain("default-src 'none'")
  expect(html).toContain("img-src data:")
  expect(html).toContain("form-action praxis:")
  expect(html).not.toContain('<script>')
  expect(html).not.toContain('<script>attack()')
})

it('shows an accessible loading state with reduced-motion support and escaped custom title', () => {
  const html = connectionLoadingHtml('personal', '<script>unsafe()</script>')
  expect(html).toContain('aria-busy="true"')
  expect(html).toContain('role="status"')
  expect(html).toContain('prefers-reduced-motion')
  expect(html).toContain('准备运行环境')
  expect(html).toContain('正在准备运行环境与内置插件')
  expect(html).not.toContain('<script>unsafe()')
  expect(html).not.toContain('<form')
})

it('selects loading copy by explicit kind instead of title heuristics', () => {
  expect(connectionLoadingHtml('enterprise')).toContain('正在启动企业工作区')
  expect(connectionLoadingHtml('enterprise')).toContain('正在校验企业身份')
  expect(connectionLoadingHtml('plugins')).toContain('正在更新工作区插件依赖')
  expect(connectionLoadingHtml('personal')).toContain('正在启动个人工作区')
})

it('highlights active and completed loading steps dynamically via classes', () => {
  const step1 = connectionLoadingHtml('personal', undefined, 'prepare')
  expect(step1).toContain('<li data-step="prepare" class="is-active"><span class="d"></span>准备运行环境</li>')
  expect(step1).toContain('<li data-step="plugins"><span class="d"></span>装载内置插件</li>')

  const step2 = connectionLoadingHtml('personal', undefined, 'plugins')
  expect(step2).toContain('<li data-step="prepare" class="is-done"><span class="d"></span>准备运行环境</li>')
  expect(step2).toContain('<li data-step="plugins" class="is-active"><span class="d"></span>装载内置插件</li>')
  expect(step2).toContain('<li data-step="start"><span class="d"></span>启动工作区</li>')

  const step3 = connectionLoadingHtml('personal', undefined, 'start')
  expect(step3).toContain('<li data-step="prepare" class="is-done"><span class="d"></span>准备运行环境</li>')
  expect(step3).toContain('<li data-step="plugins" class="is-done"><span class="d"></span>装载内置插件</li>')
  expect(step3).toContain('<li data-step="start" class="is-active"><span class="d"></span>启动工作区</li>')
})

it('disables enterprise login when the bundled connection component is unavailable', () => {
  const html = connectionEntryHtml('https://company.example', false, false)
  expect(html).toContain('企业连接不可用')
  expect(html).toContain('完整安装包已内置企业连接')
  expect(html).toContain('type="button" disabled')
  expect(html).toContain('praxis://personal')
  expect(html).not.toContain('action="praxis://enterprise"')
})

it('styles the enterprise login surface with the shared employee brand shell and escapes remembered account', () => {
  const html = enterpriseLoginHtml('https://company.test:8443/path', 'alice" onclick="evil()')
  expect(html).toContain('id="enterprise-login"')
  expect(html).toContain('id="status"')
  expect(html).toContain('id="remember-account"')
  expect(html).toContain('记住账号')
  expect(html).toContain('value="alice&quot; onclick=&quot;evil()"')
  expect(html).not.toContain('onclick="evil()"')
  expect(html).toContain('企业邮箱或登录用户名')
  expect(html).not.toContain('企业邮箱或工号')
  expect(html).toContain('Agent 与工作区在本机运行')
  expect(html).not.toContain('不外传')
  expect(html).toContain('company.test:8443')
  expect(html).toContain('praxis://entry')
  expect(html).toContain("form-action 'none'")
  expect(html).not.toContain('<script>')
})

it('persists and clears remembered enterprise accounts per backend origin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workdsh-remember-account-'))
  const file = join(dir, 'enterprise-accounts.json')
  try {
    expect(readRememberedAccount(file, 'https://a.example')).toBe('')
    writeRememberedAccount(file, 'https://a.example', '  alice@a.example  ')
    writeRememberedAccount(file, 'https://b.example', 'bob')
    expect(readRememberedAccount(file, 'https://a.example')).toBe('alice@a.example')
    expect(readRememberedAccount(file, 'https://b.example')).toBe('bob')
    writeRememberedAccount(file, 'https://a.example', undefined)
    expect(readRememberedAccount(file, 'https://a.example')).toBe('')
    expect(readRememberedAccount(file, 'https://b.example')).toBe('bob')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
