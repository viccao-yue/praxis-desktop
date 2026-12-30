import { expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectionEntryHtml, connectionLoadingHtml, enterpriseLoginHtml } from '../src/connection-entry.ts'
import { clearRememberedPassword, readRememberedCredential, writeRememberedCredential, type CredentialCipher } from '../src/enterprise-connection-file.ts'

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

it('styles the enterprise login surface with the shared employee brand shell and escapes remembered account without embedding passwords', () => {
  const html = enterpriseLoginHtml('https://company.test:8443/path', 'alice" onclick="evil()', true)
  expect(html).toContain('id="enterprise-login"')
  expect(html).toContain('id="status"')
  expect(html).toContain('id="remember-account"')
  expect(html).toContain('<span>记住账号和密码</span>')
  expect(html).toContain('>登 录</button>')
  expect(html).not.toContain('系统加密保存')
  expect(html).not.toContain('登录并在本机运行')
  expect(html).toContain('data-saved="1"')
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

it('persists OS-encrypted credentials per backend origin, never writes plaintext passwords, and supports password-only clear on 401', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workdsh-remember-account-'))
  const file = join(dir, 'enterprise-accounts.json')
  const cipher: CredentialCipher = {
    encrypt: plain => Buffer.from(`sealed:${plain}`, 'utf8').toString('base64'),
    decrypt: b64 => {
      const decoded = Buffer.from(b64, 'base64').toString('utf8')
      if (!decoded.startsWith('sealed:')) throw new Error('bad cipher')
      return decoded.slice('sealed:'.length)
    },
  }
  try {
    expect(readRememberedCredential(file, 'https://a.example', cipher)).toEqual({ account: '' })
    writeRememberedCredential(file, 'https://a.example', { account: '  alice@a.example  ', password: 'SuperSecret#123' }, cipher)
    writeRememberedCredential(file, 'https://b.example', { account: 'bob', password: 'BobPassword#456' }, cipher)
    // Disk file must never contain plaintext passwords.
    const rawOnDisk = readFileSync(file, 'utf8')
    expect(rawOnDisk).not.toContain('SuperSecret#123')
    expect(rawOnDisk).not.toContain('BobPassword#456')
    expect(readRememberedCredential(file, 'https://a.example', cipher)).toEqual({ account: 'alice@a.example', password: 'SuperSecret#123' })
    expect(readRememberedCredential(file, 'https://b.example', cipher)).toEqual({ account: 'bob', password: 'BobPassword#456' })
    // Clearing only the stale password keeps account remembered.
    clearRememberedPassword(file, 'https://a.example')
    expect(readRememberedCredential(file, 'https://a.example', cipher)).toEqual({ account: 'alice@a.example' })
    // Unchecking clears both account and password for that origin without affecting others.
    writeRememberedCredential(file, 'https://a.example', undefined, cipher)
    expect(readRememberedCredential(file, 'https://a.example', cipher)).toEqual({ account: '' })
    expect(readRememberedCredential(file, 'https://b.example', cipher)).toEqual({ account: 'bob', password: 'BobPassword#456' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
