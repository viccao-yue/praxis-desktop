import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { load } from 'js-yaml'
import { desktopEnterprisePatch, enterpriseEnvironment, enterpriseSpace, fixMineruDropSession, hideEmailWorkbench, materializeRuntimeProfile, markProfileUpdated, officialLauncher, officialHostLauncher } from '../src/local-runtime.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-profile-')); roots.push(root)
  const source = join(root, 'bundle', 'profiles', 'kaiwu'), home = join(root, 'home')
  mkdirSync(join(source, 'node_modules/@deepseek-ai/dsh/lib'), { recursive: true })
  mkdirSync(join(source, 'node_modules/pnpm/bin'), { recursive: true })
  writeFileSync(join(source, 'node_modules/@deepseek-ai/dsh/package.json'), JSON.stringify({ version: '0.2.0-rc.2' }))
  writeFileSync(join(source, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '')
  writeFileSync(join(source, 'node_modules/@deepseek-ai/dsh/lib/profile-boot.js'), '')
  mkdirSync(join(source, 'node_modules/@deepseek-ai/dsh-app-boot/lib'), { recursive: true })
  writeFileSync(join(source, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'), '')
  writeFileSync(join(source, 'node_modules/pnpm/bin/pnpm.cjs'), '')
  writeFileSync(join(source, 'node_modules/pnpm/package.json'), JSON.stringify({ name: 'pnpm', version: '11.7.0' }))
  const base = { packageManager: 'pnpm@11.7.0', dependencies: { '@deepseek-ai/dsh': '0.2.0-rc.2', 'workdsh-plugin-skills': '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills'] } } }
  writeFileSync(join(source, 'package.json'), JSON.stringify(base))
  writeFileSync(join(source, 'profile-installation.json'), JSON.stringify(base))
  return { root, source, home, base }
}
function plantMnemonDefaults(source: string): void {
  // Same shared default the packaged profile ships: both shells read one file.
  writeFileSync(join(source, 'praxis-default-mnemon.patch.yml'), readFileSync(new URL('../../../profiles/shared/praxis-defaults/praxis-default-mnemon.patch.yml', import.meta.url)))
}
it('uses official installation anchoring without a shared writable module symlink, and preserves user changes', () => {
  const { source, home, base } = fixture()
  const first = materializeRuntimeProfile(source, home)
  expect(existsSync(join(first.profile, 'node_modules'))).toBe(false)
  expect(JSON.parse(readFileSync(join(home, 'integrations/dsh-im/sidebar-settings.json'), 'utf8'))).toEqual({ version: 1, mode: 'hide' })
  const manifest = join(first.profile, 'package.json')
  expect(JSON.parse(readFileSync(manifest, 'utf8')).dependencies).toEqual({})
  const user = { ...JSON.parse(readFileSync(manifest, 'utf8')), dependencies: { 'user-plugin': 'file:custom.tgz' } }
  writeFileSync(manifest, JSON.stringify(user)); writeFileSync(join(first.profile, 'cordis.patch.yml'), '# user configuration\n[]\n')
  const lock = join(first.profile, 'pnpm-lock.yaml'); writeFileSync(lock, 'user lock')
  materializeRuntimeProfile(source, home)
  expect(readFileSync(manifest, 'utf8')).toBe(JSON.stringify(user))
  expect(readFileSync(lock, 'utf8')).toBe('user lock')
  expect(readFileSync(join(first.profile, 'cordis.patch.yml'), 'utf8')).toContain('user configuration')
  base.dependencies['workdsh-plugin-skills'] = '1.0.1'; writeFileSync(join(source, 'package.json'), JSON.stringify(base))
  expect(materializeRuntimeProfile(source, home).changed).toBe(false)
  expect(JSON.parse(readFileSync(manifest, 'utf8')).dependencies).toEqual({ 'user-plugin': 'file:custom.tgz' })
  markProfileUpdated(source, first.profile)
  expect(materializeRuntimeProfile(source, home).changed).toBe(false)
})
it('resolves bundled optional enterprise-connection from installation anchor without per-Home install', () => {
  const { root, source, home, base } = fixture()
  const filename = 'workdsh-enterprise-connection-0.1.0-alpha.2.tgz'
  const releaseCache = join(root, 'bundle', 'package-cache')
  mkdirSync(releaseCache, { recursive: true })
  writeFileSync(join(releaseCache, filename), 'enterprise-bytes')
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    optionalDependencies: { 'workdsh-enterprise-connection': `file:../../package-cache/${filename}` },
  }))
  const first = materializeRuntimeProfile(source, home)
  expect(first.changed).toBe(false)
  expect(existsSync(join(first.profile, 'node_modules'))).toBe(false)
  expect(existsSync(join(home, 'package-cache'))).toBe(false)
  expect(JSON.parse(readFileSync(join(first.profile, 'package.json'), 'utf8')).dependencies).toEqual({})
  expect(JSON.parse(readFileSync(join(first.profile, 'package.json'), 'utf8')).dsh.profile.bundles).toContain('workdsh-enterprise-connection')
  expect(JSON.parse(readFileSync(join(first.profile, 'package.json'), 'utf8')).dsh.profile.bundles).not.toContain('workdsh-provider-identity-enterprise')
})

it('migrates legacy Homes carrying workdsh-enterprise-connection without scheduling pnpm install', () => {
  const { source, home, base } = fixture()
  const spec = 'file:../../package-cache/workdsh-enterprise-connection-0.1.0-alpha.2.tgz'
  const legacyBase = {
    name: 'workdsh-member-profile',
    private: true,
    type: 'module',
    packageManager: base.packageManager,
    dependencies: { 'workdsh-enterprise-connection': spec },
    dsh: { profile: { bundles: [...base.dsh.profile.bundles, 'workdsh-enterprise-connection'] } },
  }
  const profileDir = join(home, 'profiles', 'kaiwu')
  mkdirSync(join(profileDir, 'node_modules', 'workdsh-enterprise-connection'), { recursive: true })
  writeFileSync(join(profileDir, 'node_modules', 'workdsh-enterprise-connection', 'package.json'), JSON.stringify({ name: 'workdsh-enterprise-connection' }))
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify(legacyBase))
  writeFileSync(join(profileDir, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(profileDir, '.workdsh-desktop-base.json'), JSON.stringify({ digest: 'legacy-digest', base: legacyBase }))
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    optionalDependencies: { 'workdsh-enterprise-connection': spec },
  }))

  const upgraded = materializeRuntimeProfile(source, home)
  expect(upgraded.changed).toBe(false)
  expect(existsSync(join(profileDir, 'node_modules', 'workdsh-enterprise-connection'))).toBe(false)
  const next = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  expect(next.dependencies).toEqual({})
  expect(next.dsh.profile.bundles).toContain('workdsh-enterprise-connection')
})

it('on overlay upgrade replaces dsh-living-memory with dsh-mnemon in personal and enterprise Homes', () => {
  const { source, home, base } = fixture()
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills', 'dsh-living-memory'] } },
  }))
  const first = materializeRuntimeProfile(source, home)
  const manifest = join(first.profile, 'package.json')
  const user = JSON.parse(readFileSync(manifest, 'utf8'))
  user.dependencies = { ...(user.dependencies ?? {}), 'dsh-living-memory': '0.2.10', 'user-plugin': 'file:custom.tgz' }
  user.dsh.profile.bundles = ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills', 'dsh-living-memory', 'user-plugin']
  writeFileSync(manifest, JSON.stringify(user))
  mkdirSync(join(first.profile, 'node_modules', 'dsh-living-memory'), { recursive: true })
  writeFileSync(join(first.profile, 'node_modules', 'dsh-living-memory', 'package.json'), JSON.stringify({ name: 'dsh-living-memory', version: '0.2.10' }))
  markProfileUpdated(source, first.profile)

  plantMnemonDefaults(source)
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills', 'dsh-mnemon'] } },
  }))
  const upgraded = materializeRuntimeProfile(source, home)
  expect(upgraded.changed).toBe(true)
  const next = JSON.parse(readFileSync(manifest, 'utf8'))
  expect(next.dsh.profile.bundles).toContain('dsh-mnemon')
  expect(next.dsh.profile.bundles).toContain('user-plugin')
  expect(next.dsh.profile.bundles).not.toContain('dsh-living-memory')
  expect(next.dependencies['dsh-living-memory']).toBeUndefined()
  expect(next.dependencies['user-plugin']).toBe('file:custom.tgz')

  // Enterprise Home uses the same materializeRuntimeProfile path.
  const enterpriseHome = join(home, '..', 'enterprise-home')
  mkdirSync(join(enterpriseHome, 'profiles', 'kaiwu'), { recursive: true })
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills', 'dsh-living-memory'] } },
  }))
  const enterpriseFirst = materializeRuntimeProfile(source, enterpriseHome)
  const enterpriseManifest = join(enterpriseFirst.profile, 'package.json')
  const enterpriseUser = JSON.parse(readFileSync(enterpriseManifest, 'utf8'))
  enterpriseUser.dsh.profile.bundles.push('dsh-living-memory')
  writeFileSync(enterpriseManifest, JSON.stringify(enterpriseUser))
  markProfileUpdated(source, enterpriseFirst.profile)
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills', 'dsh-mnemon'] } },
  }))
  materializeRuntimeProfile(source, enterpriseHome)
  const enterpriseNext = JSON.parse(readFileSync(enterpriseManifest, 'utf8'))
  expect(enterpriseNext.dsh.profile.bundles).toContain('dsh-mnemon')
  expect(enterpriseNext.dsh.profile.bundles).not.toContain('dsh-living-memory')
})

it('seeds Memory System defaults in both spaces without overwriting saved mnemon settings', () => {
  const { source, home, base } = fixture()
  plantMnemonDefaults(source)
  const homes = [home, join(home, '..', 'enterprise-home')]
  const userPatch = '- id: mnemon\n  config:\n    confirmWrites: false\n'
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills', 'dsh-mnemon'] } },
  }))
  for (const [index, space] of homes.entries()) {
    const first = materializeRuntimeProfile(source, space)
    const seeded = readFileSync(join(first.profile, 'cordis.patch.yml'), 'utf8')
    expect(seeded).toContain('strategyTypeId: default-three-tier')
    expect(seeded).toContain('mnemon-strategy-auto-capture')
    expect(seeded).toContain('confirmWrites: true')
    writeFileSync(join(first.profile, 'cordis.patch.yml'), index === 0 ? userPatch : '- id: better-sidebar\n  config:\n    tabsEnabled:\n      git: true\n')
    markProfileUpdated(source, first.profile)
    const again = materializeRuntimeProfile(source, space)
    const current = readFileSync(join(again.profile, 'cordis.patch.yml'), 'utf8')
    if (index === 0) expect(current).toBe(userPatch)
    else {
      expect(current).toContain('strategyTypeId: default-three-tier')
      expect(current).toContain('git: true')
    }
  }
})

it('seeds editable context defaults in both spaces without overwriting existing context settings', () => {
  const { source, home, base } = fixture()
  const homes = [home, join(home, '..', 'enterprise-home')]
  const userPatch = '- id: dsh-context\n  config:\n    defaultPlacement: sidebar\n'
  for (const [index, space] of homes.entries()) {
    const { profile } = materializeRuntimeProfile(source, space)
    writeFileSync(join(profile, 'cordis.patch.yml'), index === 0 ? userPatch : '- id: better-sidebar\n  disabled: !!js "false"\n')
  }

  base.dsh.profile.bundles.push('dsh-context')
  writeFileSync(join(source, 'package.json'), JSON.stringify(base))
  const defaultsFile = 'praxis-default-context.patch.yml'
  // The product defaults live in the shared composition, not in this package's
  // scripts directory: both shells read the same files.
  writeFileSync(join(source, defaultsFile), readFileSync(new URL(`../../../profiles/shared/praxis-defaults/${defaultsFile}`, import.meta.url)))
  for (const [index, space] of homes.entries()) {
    const upgraded = materializeRuntimeProfile(source, space)
    const fresh = materializeRuntimeProfile(source, `${space}-new`)
    const currentPatch = readFileSync(join(upgraded.profile, 'cordis.patch.yml'), 'utf8')
    if (index === 0) expect(currentPatch).toBe(userPatch)
    else {
      expect(currentPatch).toContain('defaultPlacement: tab')
      expect(currentPatch).toMatch(/(?:!!js|!<tag:yaml.org,2002:js>) ['"]?false/)
    }
    expect(readFileSync(join(fresh.profile, 'cordis.patch.yml'), 'utf8')).toContain("overviewAutoSteps: '100'")
    for (const { profile, changed } of [upgraded, fresh]) {
      const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
      expect(manifest.dsh.profile.bundles.filter((name: string) => name === 'dsh-context')).toEqual(['dsh-context'])
      expect(manifest.dependencies['dsh-context']).toBeUndefined()
      expect(changed).toBe(false)
    }
    writeFileSync(join(fresh.profile, 'cordis.patch.yml'), '[]\n')
    materializeRuntimeProfile(source, `${space}-new`)
    expect(readFileSync(join(fresh.profile, 'cordis.patch.yml'), 'utf8')).toBe('[]\n')
  }
})

it('remounts dsh-session-cleaner and heals broken archive shadows in personal and enterprise Homes', () => {
  const { source, home, base } = fixture()
  const pin = 'github:jackxiao17/dsh-session-cleaner#v0.7.9'
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    ...base,
    dependencies: { ...base.dependencies, 'dsh-session-cleaner': pin },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'workdsh-plugin-skills', 'dsh-session-cleaner'] } },
  }))
  const homes = [home, join(home, '..', 'enterprise-home')]
  for (const space of homes) {
    const first = materializeRuntimeProfile(source, space)
    markProfileUpdated(source, first.profile)
    const manifest = join(first.profile, 'package.json')
    const user = JSON.parse(readFileSync(manifest, 'utf8'))
    user.dependencies = {
      ...(user.dependencies ?? {}),
      'dsh-session-cleaner': 'file:/tmp/plugin-archives/broken-session-cleaner.tgz',
    }
    user.dsh.profile.bundles = (user.dsh.profile.bundles ?? []).filter((name: string) => name !== 'dsh-session-cleaner')
    writeFileSync(manifest, JSON.stringify(user))
    const brokenRoot = join(first.profile, 'node_modules', 'dsh-session-cleaner')
    mkdirSync(join(brokenRoot, 'package'), { recursive: true })
    writeFileSync(join(brokenRoot, 'package.json'), JSON.stringify({ _pnpmPlaceholder: true }))
    writeFileSync(join(brokenRoot, 'package', 'package.json'), JSON.stringify({
      name: 'dsh-session-cleaner', version: '0.7.7', main: './lib/index.js',
    }))

    const healed = materializeRuntimeProfile(source, space)
    expect(healed.changed).toBe(true)
    const next = JSON.parse(readFileSync(manifest, 'utf8'))
    expect(next.dsh.profile.bundles).toContain('dsh-session-cleaner')
    expect(next.dependencies['dsh-session-cleaner']).toBe(pin)
  }
})

it('strips dsh-email sidebar/workbench registration while keeping 设置', () => {
  const { home } = fixture()
  const client = join(home, 'profiles/kaiwu/node_modules/dsh-email/lib/client.js')
  mkdirSync(join(home, 'profiles/kaiwu/node_modules/dsh-email/lib'), { recursive: true })
  const sidebar = "ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id, order, label }, function WorkbenchIcon({ size }) { return h(Icon, { name: icon, size }); }));"
  const workbench = "W.register(ctx,{id:'dsh-email.workbench',label:()=>dt('邮件','Email'),icon:'mail',component:EmailSettingsSection,order:54});"
  writeFileSync(client, `${sidebar}\n${workbench}\nctx.slots.inject("settings.section", () => null);\n`)
  hideEmailWorkbench(home)
  const next = readFileSync(client, 'utf8')
  expect(next).toContain('settings.section')
  expect(next).not.toContain('dsh-email.workbench')
  expect(next).not.toContain("ctx.slots.inject('sidebar.panellist'")
  hideEmailWorkbench(home)
  expect(readFileSync(client, 'utf8')).toBe(next)
})

it('rewrites MinerU drag-drop session lookup to mainView retention', () => {
  const { home, source } = fixture()
  const broken = 'var currentSession = function () { return ctx.sessions.list.getSnapshot().current; };'
  for (const root of [join(home, 'profiles/kaiwu'), source]) {
    const client = join(root, 'node_modules/dsh-mineru/lib/client.js')
    mkdirSync(dirname(client), { recursive: true })
    writeFileSync(client, `prefix\n${broken}\nsuffix\n`)
  }
  fixMineruDropSession(home, source)
  for (const root of [join(home, 'profiles/kaiwu'), source]) {
    const next = readFileSync(join(root, 'node_modules/dsh-mineru/lib/client.js'), 'utf8')
    expect(next).toContain('retainedBy.mainView')
    expect(next).not.toContain('getSnapshot().current; };')
  }
  fixMineruDropSession(home, source)
  expect(readFileSync(join(home, 'profiles/kaiwu/node_modules/dsh-mineru/lib/client.js'), 'utf8')).toContain('retainedBy.mainView')
})

it('isolates account/backend directories, device records and credential/skill environments', () => {
  const { root } = fixture()
  const actor = { id: 'A', organizationId: 'org', organizationName: 'Company', email: 'a@test', displayName: 'A', role: 'MEMBER' as const, mustChangePassword: false }
  const a = enterpriseSpace(root, 'https://company.test', actor)
  expect(enterpriseSpace(root, 'https://company.test', actor).deviceId).toBe(a.deviceId)
  expect(enterpriseSpace(root, 'https://other.test', actor).root).not.toBe(a.root)
  expect(enterpriseSpace(root, 'https://company.test', { ...actor, id: 'B' }).root).not.toBe(a.root)
  expect(JSON.parse(readFileSync(join(a.home, 'integrations/dsh-im/sidebar-settings.json'), 'utf8'))).toEqual({ version: 1, mode: 'hide' })
  writeFileSync(join(a.home, 'integrations/dsh-im/sidebar-settings.json'), JSON.stringify({ version: 1, mode: 'show' }))
  enterpriseSpace(root, 'https://company.test', actor)
  expect(JSON.parse(readFileSync(join(a.home, 'integrations/dsh-im/sidebar-settings.json'), 'utf8')).mode).toBe('hide')
  const env = enterpriseEnvironment(a.root, '/runtime/node', { PATH: '/usr/bin', DEEPSEEK_API_KEY: 'personal', DSH_AGENTS_HOME: '/personal/skills', NODE_OPTIONS: '--inspect', WORKDSH_SERVICE_KEY: 'server' })
  expect(env.DEEPSEEK_API_KEY).toBeUndefined(); expect(env.WORKDSH_SERVICE_KEY).toBeUndefined(); expect(env.NODE_OPTIONS).toBeUndefined()
  expect(env.DSH_AGENTS_HOME).toBe(join(a.root, 'agents')); expect(env.HOME).toBe(join(a.root, 'home'))
  const bridge = desktopEnterprisePatch(a.home, { url: 'http://127.0.0.1:12345', key: 'capability', close: async () => {} }, actor, 'https://company.test', a.deviceId)
  expect(readFileSync(bridge.patch, 'utf8')).toContain('workdsh-provider-identity-enterprise/desktop')
  expect(readFileSync(bridge.patch, 'utf8')).not.toContain('workdsh-enterprise-account-client')
  expect(readFileSync(bridge.patch, 'utf8')).not.toContain('id: workdsh-identity-enterprise\n  disabled: true')
  expect(readFileSync(bridge.patch, 'utf8')).not.toContain('capability')
  expect(JSON.parse(readFileSync(bridge.authFile, 'utf8')).principalId).toBe('A')
})
it('delegates startup and plugin installation to official runCli using one packaged Node and pnpm', () => {
  const { source, home } = fixture(); materializeRuntimeProfile(source, home)
  const launcher = readFileSync(officialLauncher(source, home, '/runtime/node', join(source, 'node_modules/pnpm/bin/pnpm.cjs')), 'utf8')
  expect(launcher).toContain('runCli({ manageDesktopProfile: true, packageManager:'); expect(launcher).toContain('.workdsh-package-manager.mjs'); expect(readFileSync(join(home, '.workdsh-package-manager.mjs'), 'utf8')).toContain(JSON.stringify(join(source, 'node_modules/pnpm/bin/pnpm.cjs')))
  expect(launcher).not.toContain('token'); expect(launcher).not.toContain('createHost')
  const hostPath = officialHostLauncher(source, home, '/runtime/node', join(source, 'node_modules/pnpm/bin/pnpm.cjs'), ['/user/patch.yml'])
  const host = readFileSync(hostPath, 'utf8')
  expect(hostPath).toMatch(/[/\\]bin\.js$/)
  expect(JSON.parse(readFileSync(join(home, '.workdsh-host', 'package.json'), 'utf8')).type).toBe('module')
  expect(host).toContain("process.argv[2] === 'plugin'")
  expect(host).toContain('await runCli({ manageDesktopProfile: true, packageManager })')
  expect(host).toContain('hideEmailWorkbench()')
  expect(host).toContain('fixMineruDropSession()')
  expect(host).toContain('dsh-email.workbench')
  expect(host).toContain('retainedBy.mainView')
  expect(host).toContain('runProfile({ environment: loadLayeredEnv')
  expect(host).toContain('flushCompileCache')
  expect(host).toContain('resolvedProfile: { profile, installAnchor }')
  expect(host).toContain(JSON.stringify(join(source, 'profile-installation.json')))
  expect(host).toContain('patchFiles: ["/user/patch.yml"]')
})
it('keeps user install policies while updating the product-owned official version overrides', () => {
  const { source, home } = fixture()
  writeFileSync(join(source, 'pnpm-workspace.yaml'), 'autoInstallPeers: true\noverrides:\n  "@deepseek-ai/dsh": "0.2.0-rc.2"\nstrictPeerDependencies: false\n')
  const { profile } = materializeRuntimeProfile(source, home)
  const policy = join(profile, 'pnpm-workspace.yaml')
  expect(readFileSync(policy, 'utf8')).toContain('autoInstallPeers: false')
  expect(readFileSync(join(source, 'pnpm-workspace.yaml'), 'utf8')).toContain('autoInstallPeers: true')
  mkdirSync(join(profile, 'node_modules'))
  writeFileSync(policy, 'overrides:\n  "@deepseek-ai/dsh": "0.1.7-rc.2"\n  "user-lib": "1.0.0"\nstrictPeerDependencies: true\n')
  expect(materializeRuntimeProfile(source, home).changed).toBe(true)
  expect(readFileSync(policy, 'utf8')).toContain("'@deepseek-ai/dsh': 0.2.0-rc.2")
  expect(readFileSync(policy, 'utf8')).toContain('user-lib: 1.0.0')
  expect(readFileSync(policy, 'utf8')).toContain('strictPeerDependencies: true')
  markProfileUpdated(source, profile)
  expect(materializeRuntimeProfile(source, home).changed).toBe(false)
})
it('keeps enterprise archive file overrides pinned above product-owned registry overrides', () => {
  const { source, home } = fixture()
  writeFileSync(join(source, 'pnpm-workspace.yaml'), 'overrides:\n  "@deepseek-ai/dsh": "0.2.0-rc.2"\n  "@deepseek-ai/schemastery": "3.18.5"\n')
  const { profile } = materializeRuntimeProfile(source, home)
  mkdirSync(join(profile, 'node_modules'))
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'overrides:\n  "@deepseek-ai/dsh": "0.1.7-rc.2"\n  "@deepseek-ai/schemastery": "file:./enterprise-plugin-archives/deepseek-ai-schemastery-3.18.5.tgz"\n')
  expect(materializeRuntimeProfile(source, home).changed).toBe(true)
  const overrides = (load(readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8')) as { overrides: Record<string, string> }).overrides
  expect(overrides['@deepseek-ai/dsh']).toBe('0.2.0-rc.2')
  expect(overrides['@deepseek-ai/schemastery']).toBe('file:./enterprise-plugin-archives/deepseek-ai-schemastery-3.18.5.tgz')
})
it('clears composed enterprise archives and pins when the DSH digest changes', () => {
  const { source, home } = fixture()
  const { profile } = materializeRuntimeProfile(source, home)
  const manifestFile = join(profile, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  manifest.dependencies['workdsh-provider-identity-enterprise'] = 'file:./enterprise-plugin-archives/identity.tgz'
  manifest.dependencies['@deepseek-ai/schemastery'] = 'file:./enterprise-plugin-archives/deepseek-ai-schemastery-3.18.5.tgz'
  manifest.dsh.profile.bundles.push('workdsh-provider-identity-enterprise')
  writeFileSync(manifestFile, JSON.stringify(manifest))
  mkdirSync(join(profile, 'enterprise-plugin-archives'), { recursive: true })
  writeFileSync(join(profile, 'enterprise-plugin-archives', 'identity.tgz'), 'old')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'overrides:\n  "@deepseek-ai/schemastery": "file:./enterprise-plugin-archives/deepseek-ai-schemastery-3.18.5.tgz"\n')
  const dsh = JSON.parse(readFileSync(join(source, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
  dsh.version = '0.2.1-rc.2'
  writeFileSync(join(source, 'node_modules/@deepseek-ai/dsh/package.json'), JSON.stringify(dsh))
  expect(materializeRuntimeProfile(source, home).changed).toBe(true)
  const updated = JSON.parse(readFileSync(manifestFile, 'utf8'))
  expect(updated.dependencies).toEqual({})
  expect(updated.dsh.profile.bundles).not.toContain('workdsh-provider-identity-enterprise')
  expect(existsSync(join(profile, 'enterprise-plugin-archives'))).toBe(false)
  const overrides = (load(readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8')) as { overrides?: Record<string, string> }).overrides ?? {}
  expect(overrides['@deepseek-ai/schemastery']).toBeUndefined()
})
it('keeps a user overrides table when the installation owns none instead of refusing the Home', () => {
  const { source, home } = fixture()
  // A release packed without its official-version pins writes a bare `overrides:`
  // key, which YAML reads as null. That is a thinner policy, not a broken Home.
  writeFileSync(join(source, 'pnpm-workspace.yaml'), 'autoInstallPeers: true\noverrides:\n')
  const { profile } = materializeRuntimeProfile(source, home)
  const policy = join(profile, 'pnpm-workspace.yaml')
  mkdirSync(join(profile, 'node_modules'))
  const userPolicy = 'overrides:\n  "@deepseek-ai/dsh": "0.2.2-rc.5"\n  "user-lib": "1.0.0"\n'
  writeFileSync(policy, userPolicy)
  expect(() => materializeRuntimeProfile(source, home)).not.toThrow()
  expect(readFileSync(policy, 'utf8')).toBe(userPolicy)
})
it('refuses a Home whose own overrides block is not a table', () => {
  const { source, home } = fixture()
  writeFileSync(join(source, 'pnpm-workspace.yaml'), 'autoInstallPeers: true\noverrides:\n  "@deepseek-ai/dsh": "0.2.0-rc.2"\n')
  const { profile } = materializeRuntimeProfile(source, home)
  mkdirSync(join(profile, 'node_modules'))
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'overrides: not-a-table\n')
  expect(() => materializeRuntimeProfile(source, home)).toThrow(/包版本约束无效/)
})
it('retries a failed version-policy installation after restart until official installation succeeds', () => {
  const { source, home } = fixture()
  const policy = join(source, 'pnpm-workspace.yaml')
  writeFileSync(policy, 'overrides:\n  "@deepseek-ai/dsh": "0.2.0-rc.1"\n')
  const { profile } = materializeRuntimeProfile(source, home)
  mkdirSync(join(profile, 'node_modules'))
  writeFileSync(policy, 'overrides:\n  "@deepseek-ai/dsh": "0.2.0-rc.2"\n')
  expect(materializeRuntimeProfile(source, home).changed).toBe(true)
  // The policy file is already current, but the preceding install failed and was never marked successful.
  expect(materializeRuntimeProfile(source, home).changed).toBe(true)
  expect(materializeRuntimeProfile(source, home).changed).toBe(true)
  markProfileUpdated(source, profile)
  expect(materializeRuntimeProfile(source, home).changed).toBe(false)
})

it('migrates an unchanged platform package manager and retains a pending install until success', () => {
  const { source, home, base } = fixture()
  const { profile } = materializeRuntimeProfile(source, home)
  const manifest = join(profile, 'package.json'), state = join(profile, '.workdsh-desktop-base.json')
  const user = JSON.parse(readFileSync(manifest, 'utf8'))
  user.dependencies['user-plugin'] = 'file:custom.tgz'
  writeFileSync(manifest, JSON.stringify(user))
  writeFileSync(join(profile, 'pnpm-lock.yaml'), 'user lock remains owned')
  const previous = JSON.parse(readFileSync(state, 'utf8'))
  previous.pendingInstallation = true
  writeFileSync(state, JSON.stringify(previous))
  base.packageManager = 'pnpm@11.28.5'
  writeFileSync(join(source, 'package.json'), JSON.stringify(base))
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(materializeRuntimeProfile(source, home).changed).toBe(true)
    const migrated = JSON.parse(readFileSync(manifest, 'utf8'))
    expect(migrated.packageManager).toBe('pnpm@11.28.5')
    expect(migrated.dependencies).toEqual({ 'user-plugin': 'file:custom.tgz' })
    expect(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')).toBe('user lock remains owned')
    expect(JSON.parse(readFileSync(state, 'utf8')).pendingInstallation).toBe(true)
  }
  markProfileUpdated(source, profile)
  expect(materializeRuntimeProfile(source, home).changed).toBe(false)
  expect(JSON.parse(readFileSync(state, 'utf8')).base.packageManager).toBe('pnpm@11.28.5')
})

it.each(['pnpm@10.34.5', 'yarn@4.18.0', undefined])('keeps a user-owned package manager declaration or removal (%s)', custom => {
  const { source, home, base } = fixture()
  const { profile } = materializeRuntimeProfile(source, home)
  const manifest = join(profile, 'package.json')
  const user = JSON.parse(readFileSync(manifest, 'utf8'))
  if (custom === undefined) delete user.packageManager
  else user.packageManager = custom
  writeFileSync(manifest, JSON.stringify(user))
  base.packageManager = 'pnpm@11.28.5'
  writeFileSync(join(source, 'package.json'), JSON.stringify(base))
  expect(materializeRuntimeProfile(source, home).changed).toBe(false)
  expect(JSON.parse(readFileSync(manifest, 'utf8')).packageManager).toBe(custom)
  expect(materializeRuntimeProfile(source, home).changed).toBe(false)
  expect(JSON.parse(readFileSync(manifest, 'utf8')).packageManager).toBe(custom)
})

it('seeds compact ui-chat defaults once into the Home patch and preserves user overrides', () => {
  const { source, home } = fixture()
  writeFileSync(
    join(source, 'praxis-default-chat.patch.yml'),
    readFileSync(new URL('../../../profiles/shared/praxis-defaults/praxis-default-chat.patch.yml', import.meta.url)),
  )
  const { profile } = materializeRuntimeProfile(source, home)
  const patchPath = join(profile, 'cordis.patch.yml')
  const rows = load(readFileSync(patchPath, 'utf8')) as Array<{ id?: string; config?: Record<string, unknown> }>
  const chatRow = rows.find(row => row?.id === 'ui-chat')
  expect(chatRow?.config).toEqual({ transcriptView: 'compact', performanceUsage: 'compact' })

  // User switches back to detailed in Settings: next materialize must NOT overwrite it.
  const edited = readFileSync(patchPath, 'utf8').replace('transcriptView: compact', 'transcriptView: detailed')
  writeFileSync(patchPath, edited)
  materializeRuntimeProfile(source, home)
  const after = load(readFileSync(patchPath, 'utf8')) as Array<{ id?: string; config?: Record<string, unknown> }>
  expect(after.find(row => row?.id === 'ui-chat')?.config).toEqual({
    transcriptView: 'detailed',
    performanceUsage: 'compact',
  })
})
