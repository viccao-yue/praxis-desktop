import {composeInstalledEnterprisePlugins,enterprisePluginsHostReady,resolveEnterprisePluginSource} from './enterprise-plugins.ts'
/** Minimal Electron carrier for the bundled 开物Praxis release profile. */

import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectionEntryHtml, enterpriseLoginHtml, connectionLoadingHtml, type ConnectionLoadingKind, type ConnectionLoadingStep } from './connection-entry.ts'
import { connectionPartition, enterpriseConnection, isReturnToEntryUrl, type DesktopConnection } from './connection-mode.ts'
import { clearRememberedPassword, readBackendPreference, readEnterpriseConnectionFile, readRememberedCredential, shouldRememberManualBackend, writeBackendPreference, writeRememberedCredential, type BackendPreference, type CredentialCipher } from './enterprise-connection-file.ts'
import { createPinnedEnterpriseRequest, probeEnterpriseConnection } from './enterprise-transport.ts'
import { parseDeploymentConfig } from './deployment-config.ts'
import { EnterpriseAuthError, EnterpriseLogin, startEnterpriseAuthority, type Authority } from './enterprise-auth.ts'
import { applyOrganizationPlugins, loadCompositionPolicy, organizationPluginFingerprint, parseOrganizationPlugins, pruneRetiredBundles } from './enterprise-tooling-plugins.ts'
import { desktopEnterprisePatch, enterpriseEnvironment, enterpriseSpace, hideEmailWorkbench, materializeRuntimeProfile, markProfileUpdated, officialLauncher, officialHostLauncher } from './local-runtime.ts'
import { manageCommand } from './command-management.ts'
import { createRuntimeOutputRedactor, redactRuntimeOutput, runtimeFailureDetail, runtimeFailureLog } from './runtime-diagnostics.ts'
import { cleanOwnedProcessTree, stopOwnedProcess, trackOwnedProcess } from './owned-process.ts'
import { prepareRuntimePort, runtimePortConflict } from './runtime-port.ts'
import { runOfficialCommand } from './official-command.ts'

/** DSH logical profile and materialized user-home directory (`profiles/<name>`). */
const PROFILE_NAME = 'kaiwu'
/** Immutable bundled Profile directory under `workdsh-runtime` (prepared + packed). */
const BUNDLED_PROFILE_NAME = 'kaiwu'
const READY_PATTERN = /dsh web:\s+(http:\/\/127\.0\.0\.1:\d+\/?\?token=[^\s]+)/u

let runtime: ChildProcess | undefined
let runtimeStarting = false
let window: BrowserWindow | undefined
let quitting = false
let switching = false
let quitRequested = false
let returnRequested = false
let installer: ChildProcess | undefined
const enterpriseWindows = new Set<BrowserWindow>()
let enterprisePortal = process.env.WORKDSH_ENTERPRISE_PORTAL ?? ''
let managedBackend: string | undefined
let backendPreference: BackendPreference | undefined
let entrySurface = false
let pendingConnection: ReturnType<typeof enterpriseConnection> | undefined
let enterprise: { login: EnterpriseLogin, root: string, home: string, deviceId: string, authority?: Authority, authFile?: string, pluginFingerprint?: string, promptedPluginFingerprint?: string, connection?: DesktopConnection, patch?: string } | undefined
let verifyTimer: ReturnType<typeof setInterval> | undefined
let verifying = false

function bundledProfileDirectory(): string {
  const overridden = process.env.WORKDSH_BUNDLED_PROFILE
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(process.resourcesPath, 'workdsh-runtime', 'profiles', BUNDLED_PROFILE_NAME)
}

function runtimeHome(): string {
  const overridden = process.env.WORKDSH_DSH_HOME
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(app.getPath('userData'), 'dsh-home')
}

function bundledNodeExecutable(): string {
  const overridden = process.env.WORKDSH_NODE_EXECUTABLE
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(
    bundledPrimaryRuntime(),
    'dependencies',
    'node',
    'bin',
    process.platform === 'win32' ? 'node.exe' : 'node',
  )
}

function bundledPrimaryRuntime(): string {
  const overridden = process.env.WORKDSH_PRIMARY_RUNTIME
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(process.resourcesPath, 'workdsh-runtime', 'primary-runtime')
}

function browserWorkerRequest(): { port: number, profile: string } | undefined {
  const portArg = process.argv.find(arg => arg.startsWith('--workdsh-browser-worker-port='))
  if (portArg === undefined) return undefined
  const port = Number(portArg.slice('--workdsh-browser-worker-port='.length))
  const profile = process.argv.find(arg => arg.startsWith('--workdsh-browser-worker-profile='))
    ?.slice('--workdsh-browser-worker-profile='.length)
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !profile || !isAbsolute(profile) || !existsSync(profile)) {
    throw new Error('Invalid 开物Praxis browser worker arguments')
  }
  return { port, profile }
}

function startBrowserWorker(request: { port: number, profile: string }): void {
  // Set this before Electron becomes ready: hiding the Dock afterwards briefly
  // registers every task's browser worker as another foreground application.
  // Accessory permits the hidden browser window without a Dock icon or menu bar.
  if (process.platform === 'darwin') app.setActivationPolicy('accessory')
  app.setPath('userData', request.profile)
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1')
  app.commandLine.appendSwitch('remote-debugging-port', String(request.port))
  void app.whenReady().then(async () => {
    const page = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: {
        offscreen: true,
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    })
    page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await page.loadURL('about:blank')
    process.stdout.write('WORKDSH_BROWSER_WORKER_READY\n')
  }).catch(error => {
    process.stderr.write(`开物Praxis browser worker failed: ${String(error)}\n`)
    app.exit(1)
  })
}

function openWindow(url: string, connection: DesktopConnection = { mode: 'personal' }, carrier = false): void {
  const previous = window
  const previousEntrySurface = entrySurface
  const icon = fileURLToPath(new URL('../build/app-icon.png', import.meta.url))
  window = new BrowserWindow({
    width: 1440,
    height: 960,
    ...(previous && typeof previous.getBounds === 'function' ? previous.getBounds() : {}),
    minWidth: 960,
    minHeight: 640,
    title: '开物Praxis',
    icon,
    backgroundColor: carrier ? '#F3F7FF' : '#111113',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(carrier ? { preload: fileURLToPath(new URL('./connection-preload.cjs', import.meta.url)) } : {}),
      ...(connectionPartition(connection) === undefined ? {} : { partition: connectionPartition(connection)! }),
    },
  })
  const page = window
  entrySurface = carrier
  window.on('page-title-updated', (event, title) => {
    event.preventDefault()
    const next = title.replace(/WorkDSH|kaiwu|workdsh/giu, '开物Praxis')
    page.setTitle(next.length > 0 ? next : '开物Praxis')
  })
  if (connection.mode === 'enterprise') enterpriseWindows.add(page)
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https://') || target.startsWith('http://')) void shell.openExternal(target)
    return { action: 'deny' }
  })
  if (!carrier) {
    const origin = new URL(url).origin
    page.webContents.on('will-navigate', (event, target) => {
      if (isReturnToEntryUrl(target) && window === page && !switching) {
        event.preventDefault()
        if (!enterprisePluginAvailable()) { dialog.showErrorBox('企业连接不可用', '本安装包缺少可用的企业连接组件，请联系管理员更换完整安装包。'); return }
        void returnToEntry()
        return
      }
      try { if (new URL(target).origin === origin) return } catch { /* invalid navigation is refused */ }
      event.preventDefault()
    })
  }
  void page.loadURL(url).then(() => {
    if (page.isDestroyed()) return
    page.show()
    if (previous && !previous.isDestroyed()) previous.destroy()
  }).catch(() => {
    if (!page.isDestroyed()) page.destroy()
    if (previous && !previous.isDestroyed()) { window = previous; entrySurface = previousEntrySurface }
    dialog.showErrorBox('无法打开工作区', '请检查企业地址、网络或本地运行状态。')
    if (runtime) void returnToEntry()
  })
  page.on('closed', () => { enterpriseWindows.delete(page); if (window === page) window = undefined })
}

function runtimeEnvironment(home: string): NodeJS.ProcessEnv {
  const compileCache = enterprise
    ? join(enterprise.root, 'localappdata', 'node-compile-cache')
    : join(app.getPath('userData'), 'node-compile-cache')
  return {
    ...(enterprise ? enterpriseEnvironment(enterprise.root, bundledNodeExecutable(), process.env) : process.env),
    DSH_HOME: home,
    DSH_AGENTS_HOME: enterprise ? join(enterprise.root, 'agents') : join(home, 'agents'),
    DSH_BUNDLED_PRIMARY_RUNTIME: bundledPrimaryRuntime(),
    DSH_ELECTRON_EXECUTABLE: process.execPath,
    WORKDSH_ELECTRON_APP: app.isPackaged ? undefined : app.getAppPath(),
    NODE_COMPILE_CACHE: compileCache,
    ELECTRON_RUN_AS_NODE: undefined,
  }
}

async function officialCommand(home: string, args: string[], timeoutMs = 240_000): Promise<void> {
  const executable = bundledNodeExecutable()
  const launcher = officialLauncher(bundledProfileDirectory(), home, executable, join(bundledPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'))
  await runOfficialCommand({ executable, launcher, args, home, env: runtimeEnvironment(home), timeoutMs,
    logDirectory: join(app.getPath('userData'), 'logs'), cancelled: () => quitRequested,
    onProcess: child => { installer = child },
  })
}

function localOnlyInstall(profileDir: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    const specs = [
      ...Object.values(manifest.dependencies ?? {}),
      ...Object.values(manifest.optionalDependencies ?? {}),
    ].filter((value): value is string => typeof value === 'string')
    return specs.every(spec => spec.startsWith('file:'))
  } catch {
    return false
  }
}

function updateLoadingStep(page: BrowserWindow | undefined, kind: ConnectionLoadingKind, step: ConnectionLoadingStep): void {
  if (!page || page.isDestroyed()) return
  const contents = page.webContents as { send?: (channel: string, ...args: unknown[]) => void }
  contents.send?.('kaiwu:loading-step', { kind, step })
}

async function prepareProfile(home: string): Promise<{ profile: string, existingHome: boolean }> {
  // Capture this before materialization creates the new Home's Profile files.
  const existingHome = [join(home, 'profiles', PROFILE_NAME, 'package.json'), join(home, 'profiles', PROFILE_NAME, 'cordis.yml'), join(home, 'cordis.yml'), join(home, '.workdsh-host.mjs'), join(home, '.workdsh-host', 'bin.js')].some(existsSync)
  const source = bundledProfileDirectory()
  const result = materializeRuntimeProfile(source, home)
  if (result.changed) {
    const entry = window
    updateLoadingStep(entry, 'plugins', 'plugins')
    const installArgs = ['plugin', '--profile', PROFILE_NAME, 'install', ...(localOnlyInstall(result.profile) ? ['--ignore-scripts', '--offline'] : [])]
    await officialCommand(home, installArgs)
    // npm reinstall restores dsh-email's sidebar workbench; strip again after install.
    hideEmailWorkbench(home)
    markProfileUpdated(source, result.profile)
    updateLoadingStep(entry, enterprise ? 'enterprise' : 'personal', 'plugins')
  }
  return { profile: result.profile, existingHome }
}

function rememberCommandSpace(home?: string): void {
  const active = home ? { mode: enterprise ? 'enterprise' : 'personal', home, ...(enterprise ? { root: enterprise.root } : {}), label: enterprise ? `${enterprise.login.actor.organizationName ?? '企业'} / ${enterprise.login.actor.displayName}` : '个人工作区' } : undefined
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(join(app.getPath('userData'), 'command-context.json'), JSON.stringify({ personalHome: runtimeHome(), active }), { mode: 0o600 })
}

async function startRuntime(home: string, connection: DesktopConnection, patches: string[] = [], existingHome = false): Promise<void> {
  rememberCommandSpace(home)
  if (quitRequested) throw new Error('启动已取消')
  const executable = bundledNodeExecutable()
  if (!existsSync(executable)) throw new Error(`Bundled Node.js runtime is missing: ${executable}`)
  const basePatch = join(bundledProfileDirectory(), 'cordis.patch.yml')
  const port = await prepareRuntimePort(home, [join(home, 'profiles', PROFILE_NAME, 'cordis.yml'), join(home, 'profiles', PROFILE_NAME, 'cordis.patch.yml'), join(home, 'cordis.yml'), join(home, 'cordis.patch.yml'), ...patches], { existingHome })
  if (quitRequested) throw new Error('启动已取消')
  const layers = [...(existsSync(basePatch) ? [basePatch] : []), ...patches, ...(port.managed ? [port.patch] : [])]
  const launcher = officialHostLauncher(bundledProfileDirectory(), home, executable, join(bundledPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'), layers)
  const loadingPage = window
  const loadingKind = connection.mode === 'enterprise' ? 'enterprise' : 'personal'
  updateLoadingStep(loadingPage, loadingKind, 'plugins')
  const startedAt = Date.now()
  const child = spawn(executable, [launcher, '--no-open'], {
    env: runtimeEnvironment(home),
    cwd: enterprise ? join(enterprise.root, 'workspace') : home,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  trackOwnedProcess(child, startedAt)
  runtime = child
  runtimeStarting = true
  let ready = false
  let output = ''
  let diagnosticOutput = ''
  const recordOutput = (safe: string): void => {
    diagnosticOutput = `${diagnosticOutput}${safe}`.slice(-16_384)
    process.stderr.write(safe)
  }
  const stdoutRedactor = createRuntimeOutputRedactor(recordOutput)
  const stderrRedactor = createRuntimeOutputRedactor(recordOutput)
  const consume = (chunk: Buffer): void => {
    const text = chunk.toString('utf8')
    stdoutRedactor.push(chunk)
    if (ready || switching || runtime !== child) return
    output = `${output}${text}`.slice(-16_384)
    const match = READY_PATTERN.exec(output)
    if (match?.[1] !== undefined) {
      ready = true
      runtimeStarting = false
      if (window === loadingPage) updateLoadingStep(loadingPage, loadingKind, 'start')
      openWindow(match[1], connection)
    }
  }
  const failureDetail = (code: number | null, cleanupFailed = false): string => {
    const detail = [!ready ? runtimePortConflict(port, diagnosticOutput) : undefined, runtimeFailureDetail(ready, code, diagnosticOutput, cleanupFailed)].filter(Boolean).join('\n\n')
    try {
      const directory = join(app.getPath('userData'), 'logs')
      mkdirSync(directory, { recursive: true })
      const path = join(directory, 'runtime-failure.log')
      writeFileSync(path, runtimeFailureLog(ready, code, diagnosticOutput, cleanupFailed), { mode: 0o600 })
      return `${detail}\n\n错误记录：${path}`
    } catch { return detail }
  }
  child.stdout.on('data', consume)
  child.stdout.once('end', () => stdoutRedactor.end())
  child.stderr.on('data', chunk => stderrRedactor.push(chunk))
  child.stderr.once('end', () => stderrRedactor.end())
  child.once('error', cause => {
    if (!quitting && runtime === child) { dialog.showErrorBox('启动失败', redactRuntimeOutput(cause.message)); void returnToEntry() }
  })
  child.once('exit', code => {
    if (runtime !== child) return
    void cleanOwnedProcessTree(child).then(() => {
      if (runtime === child) { runtime = undefined; runtimeStarting = false }
      if (!quitting && !switching) {
        dialog.showErrorBox('本机运行已停止', failureDetail(code))
        void returnToEntry()
      }
    }).catch(() => {
      runtimeStarting = false
      dialog.showErrorBox('本机运行失败，进程清理未确认', failureDetail(code, true))
    })
  })
  // Match Web's READY_TIMEOUT_MS (240s): first-ever cold boot on low-RAM HDD/AV machines
  // scans hundreds of packages before emitting the first line of output.
  const readyTimeout = setTimeout(() => { if (!ready && runtime === child) { dialog.showErrorBox('启动超时', `官方 DSH 尚未就绪，已停止本机进程\n\n${failureDetail(null)}`); void returnToEntry() } }, 240_000)
  child.once('exit', () => clearTimeout(readyTimeout))
}

function stopRuntime(): void {
  quitting = true
  if (runtime !== undefined) void cleanOwnedProcessTree(runtime)
  runtime = undefined
  runtimeStarting = false
}

async function leaveWorkspace(): Promise<void> {
  const page = window
  if (verifyTimer) { clearInterval(verifyTimer); verifyTimer = undefined }
  const session = enterprise
  // Shut admission before waiting for any graceful process exit.
  await session?.authority?.close()
  session?.login.cancelRequests()
  const child = runtime
  let processError: unknown
  if (child) {
    try { await stopOwnedProcess(child) }
    catch (error) { processError = error }
    finally { if (runtime === child) { runtime = undefined; runtimeStarting = false } }
  }
  enterprise = undefined
  rememberCommandSpace()
  if (session) {
    if (session.authFile) rmSync(session.authFile, { force: true })
    const revoked = await session.login.logout()
    if (!revoked) dialog.showErrorBox('本机已退出', '本机企业运行和登录已停止；后台连接失败，远端撤销尚未确认。')
    if (page && !page.isDestroyed()) {
      await page.webContents.session.closeAllConnections()
      await page.webContents.session.clearStorageData()
      await page.webContents.session.clearCache()
    }
  }
  for (const enterprisePage of [...enterpriseWindows]) if (!enterprisePage.isDestroyed()) enterprisePage.destroy()
  enterpriseWindows.clear()
  if (page && !page.isDestroyed()) page.destroy()
  pendingConnection = undefined; entrySurface = false
  if (processError) throw processError
}

async function returnToEntry(): Promise<void> {
  if (quitting) return
  if (switching) { returnRequested = true; return }
  switching = true
  try { await leaveWorkspace(); showConnectionEntry() }
  catch (error) { dialog.showErrorBox('暂时无法切换', error instanceof Error ? error.message : '请稍后重试') }
  finally { endSwitch() }
}

function endSwitch(): void {
  switching = false
  if (quitRequested) app.quit()
  else if (returnRequested) { returnRequested = false; void returnToEntry() }
}

function savedBackendFile(): string { return join(app.getPath('userData'), 'enterprise-backend.json') }
function savedAccountsFile(): string { return join(app.getPath('userData'), 'enterprise-accounts.json') }
function osCredentialCipher(): CredentialCipher | undefined {
  try {
    if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) {
      return undefined
    }
    return {
      encrypt: plain => safeStorage.encryptString(plain).toString('base64'),
      decrypt: cipher => safeStorage.decryptString(Buffer.from(cipher, 'base64')),
    }
  } catch {
    return undefined
  }
}
function saveBackend(preference: BackendPreference): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeBackendPreference(savedBackendFile(), preference)
  backendPreference = preference
}

function showConnectionEntry(): void {
  openWindow('data:text/html;charset=utf-8,' + encodeURIComponent(connectionEntryHtml(enterprisePortal, managedBackend !== undefined, enterprisePluginAvailable())), { mode: 'personal' }, true)
  connectEntryNavigation(window!)
}

function showEnterpriseLogin(backend: string): void {
  const connection = enterpriseConnection(backend)
  pendingConnection = connection
  enterprisePortal = connection.portalOrigin
  const remembered = readRememberedCredential(savedAccountsFile(), enterprisePortal, osCredentialCipher())
  openWindow('data:text/html;charset=utf-8,' + encodeURIComponent(enterpriseLoginHtml(enterprisePortal, remembered.account, Boolean(remembered.password))), { mode: 'personal' }, true)
  connectEntryNavigation(window!)
}

function connectEntryNavigation(entry: BrowserWindow): void {
  entry.webContents.on('will-navigate', (event, target) => {
    event.preventDefault()
    if (switching || window !== entry || !entrySurface) return
    void (async () => {
      switching = true
      try {
        const command = new URL(target)
        if (command.protocol !== 'praxis:') return
        if (command.hostname === 'enterprise') {
          if (enterprise) throw new Error('请先退出当前企业账号再修改后台地址')
          const connection = enterpriseConnection(managedBackend ?? command.searchParams.get('portal') ?? '')
          if (shouldRememberManualBackend(connection.portalOrigin, backendPreference, managedBackend)) saveBackend({ backend: connection.portalOrigin })
          showEnterpriseLogin(connection.portalOrigin)
        } else if (command.hostname === 'enterprise-import') {
          if (enterprise || pendingConnection || !enterprisePluginAvailable()) return
          const selected = await dialog.showOpenDialog(entry, {
            title: '导入企业连接文件',
            properties: ['openFile'],
            filters: [{ name: '企业连接文件', extensions: ['praxis'] }],
          })
          if (selected.canceled || !selected.filePaths[0]) return
          const trust = readEnterpriseConnectionFile(selected.filePaths[0])
          if (managedBackend && trust.backendUrl !== managedBackend)
            throw new Error('连接文件地址与公司预置地址不一致，请联系管理员')
          const confirmation = await dialog.showMessageBox(entry, {
            type: 'question', title: '确认企业连接', buttons: ['取消', '确认并验证'], defaultId: 0, cancelId: 0,
            message: trust.backendUrl,
            detail: '只导入由管理员通过可信渠道发来的文件。确认后会验证后台身份，验证成功才替换已有配置。',
            noLink: true,
          })
          if (confirmation.response !== 1 || quitRequested) return
          await probeEnterpriseConnection(trust)
          if (quitRequested || window !== entry || entry.isDestroyed()) return
          saveBackend({ backend: trust.backendUrl, trust })
          showEnterpriseLogin(trust.backendUrl)
        } else if (command.hostname === 'personal') {
          if (enterprise) await leaveWorkspace()
          const home = runtimeHome()
          await entry.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(connectionLoadingHtml('personal')))
          const prepared = await prepareProfile(home)
          entrySurface = false
          await startRuntime(home, { mode: 'personal' }, [], prepared.existingHome)
        } else if (command.hostname === 'entry') {
          await leaveWorkspace(); showConnectionEntry()
        }
      } catch (error) {
        dialog.showErrorBox('无法进入', error instanceof Error ? error.message : '请检查入口配置')
        showConnectionEntry()
      } finally { endSwitch() }
    })()
  })
}

function dshVersion(): string {
  return JSON.parse(readFileSync(join(bundledProfileDirectory(), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version
}

/** Prefer the personal Profile; fall back to the bundled 企业连接 media shipped in the installer. */
function enterprisePluginSource(): string | undefined {
  return resolveEnterprisePluginSource(join(runtimeHome(), 'profiles', PROFILE_NAME), bundledProfileDirectory(), dshVersion())
}

function enterprisePluginAvailable(): boolean {
  return enterprisePluginSource() !== undefined
}

async function fetchMemberTooling(login: EnterpriseLogin): Promise<unknown | undefined> {
  const response = await login.request('/api/member/tooling')
  if (response.status === 404 || response.status === 501) return undefined
  if (!response.ok) {
    throw new Error(`无法拉取企业工具配置 (${response.status})`)
  }
  return response.json()
}

async function applyMemberOrganizationPlugins(session: NonNullable<typeof enterprise>): Promise<string | undefined> {
  const bundled = bundledProfileDirectory()
  const composition = loadCompositionPolicy(bundled)
  const profile = join(session.home, 'profiles', PROFILE_NAME)
  // Always strip retired bundles even when the enterprise server does not serve plugin distribution.
  pruneRetiredBundles(profile, composition, bundled)
  const payload = await fetchMemberTooling(session.login)
  if (payload === undefined) return undefined
  const plugins = parseOrganizationPlugins(payload)
  if (!plugins) return undefined
  const result = await applyOrganizationPlugins({
    home: session.home,
    profile,
    plugins,
    bundledProfile: bundled,
    composition,
    downloadArchive: id => session.login.downloadPluginArchive(id),
    installArchive: async (archivePath) => {
      await officialCommand(session.home, ['plugin', '--profile', PROFILE_NAME, 'add', archivePath])
    },
  })
  return result.fingerprint
}

async function restartEnterpriseForPlugins(): Promise<void> {
  const session = enterprise
  if (!session?.connection || switching || quitting) return
  switching = true
  try {
    const child = runtime
    if (child) {
      await stopOwnedProcess(child)
      if (runtime === child) { runtime = undefined; runtimeStarting = false }
    }
    if (quitRequested || enterprise !== session) return
    try {
      const pluginFingerprint = await applyMemberOrganizationPlugins(session)
      if (pluginFingerprint) {
        session.pluginFingerprint = pluginFingerprint
        delete session.promptedPluginFingerprint
      }
    } catch (error) {
      // Never kick the user out of enterprise mode when a plugin update fails;
      // keep the last-known-good profile and resume the workspace.
      dialog.showErrorBox(
        '企业插件更新失败',
        `${error instanceof Error ? error.message : '拉取或校验失败'}\n\n将继续使用上次已生效的插件配置启动企业工作区。`,
      )
    }
    if (quitRequested || enterprise !== session) return
    if (window) await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(connectionLoadingHtml('enterprise')))
    await startRuntime(session.home, session.connection, session.patch ? [session.patch] : [], true)
  } catch (error) {
    dialog.showErrorBox('企业工作区重启失败', error instanceof Error ? error.message : '请重新登录后再试')
    void returnToEntry()
  } finally { endSwitch() }
}

async function activateEnterprise(existingHome: boolean): Promise<void> {
  const session = enterprise
  if (!session) throw new Error('请重新登录企业账号')
  await session.login.verify()
  if (quitRequested) throw new Error('启动已取消')
  const source = enterprisePluginSource()
  if (!source) throw new Error('安装包缺少可用的企业连接组件，请使用含企业连接的完整安装包')
  const pluginNames = await composeInstalledEnterprisePlugins(
    source,
    join(session.home, 'profiles', PROFILE_NAME),
    dshVersion(),
    bundledNodeExecutable(),
    join(bundledPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'),
    {
      // Enterprise HOME/LOCALAPPDATA/TEMP override the process values so the pnpm
      // store matches prepareProfile; pluginInstallEnv still strips Electron vars.
      env: { ...process.env, ...enterpriseEnvironment(session.root, bundledNodeExecutable(), process.env) },
      logDirectory: join(app.getPath('userData'), 'logs'),
    },
  )
  if(quitRequested||enterprise!==session)throw new Error('企业启动已取消')
  const manifest = join(session.home, 'profiles', PROFILE_NAME, 'package.json')
  const selected = JSON.parse(readFileSync(manifest, 'utf8')) as { dsh?: { profile?: { bundles?: string[] } } }
  selected.dsh ??= {}; selected.dsh.profile ??= {}; selected.dsh.profile.bundles ??= []
  const bundles = selected.dsh.profile.bundles
  const hasConnectionBundle = bundles.includes('workdsh-enterprise-connection')
  // Disable personal identity at composition, rather than allow an identity fallback.
  // workdsh-enterprise-connection already embeds the enterprise account client companion;
  // listing workdsh-provider-identity-enterprise as a bundle too registers settings.section twice.
  selected.dsh.profile.bundles = bundles.filter(name =>
    name !== 'workdsh-provider-identity-local'
    && !(hasConnectionBundle && name === 'workdsh-provider-identity-enterprise'))
  for (const name of pluginNames) {
    if (hasConnectionBundle && name === 'workdsh-provider-identity-enterprise') continue
    if (!selected.dsh.profile.bundles.includes(name)) selected.dsh.profile.bundles.push(name)
  }
  writeFileSync(manifest, JSON.stringify(selected, null, 2) + '\n', { mode: 0o600 })
  try {
    const pluginFingerprint = await applyMemberOrganizationPlugins(session)
    if (pluginFingerprint) session.pluginFingerprint = pluginFingerprint
  } catch (error) {
    // Fail open on transient tooling sync errors so a broken plugin distribution
    // never locks members out of logging into enterprise mode.
    console.warn(`[enterprise] organization plugin sync skipped at login: ${error instanceof Error ? error.message : String(error)}`)
  }
  session.authority = await startEnterpriseAuthority(session.login, session.deviceId, () => { void returnToEntry() }, reason => {
    dialog.showErrorBox('企业认证不可用', reason || '企业账号已过期、被撤销或权限已变更。本机企业运行将停止，请检查后重新登录。')
    void returnToEntry()
  })
  // Record before writing either file, so a partial patch failure is also cleaned.
  session.authFile = join(session.home, 'enterprise-auth.json')
  const patch = desktopEnterprisePatch(session.home, session.authority, session.login.actor, session.login.backendUrl, session.deviceId, pluginNames.includes('workdsh-plugin-enterprise-collaboration'))
  session.authFile = patch.authFile
  const connection: DesktopConnection = { mode: 'enterprise', portalOrigin: session.login.backendUrl, organizationId: session.login.actor.organizationId, principalId: session.login.actor.id }
  session.connection = connection
  session.patch = patch.patch
  if (window) await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(connectionLoadingHtml('enterprise')))
  entrySurface = false
  await startRuntime(session.home, connection, [patch.patch], existingHome)
  let transientFailures = 0
  verifyTimer = setInterval(() => {
    if (verifying || switching) return
    verifying = true
    void (async () => {
      await session.login.renewIfDue()
      await session.login.verify()
      // Plugins were installed into this enterprise Home. The personal Home
      // only records the connection package and does not carry its node_modules.
      if (!enterprisePluginsHostReady(join(session.home, 'profiles', PROFILE_NAME), dshVersion())) {
        throw new EnterpriseAuthError('企业插件已卸载，请重新安装后登录', 401, true)
      }
      try {
        const payload = await fetchMemberTooling(session.login)
        const plugins = payload === undefined ? undefined : parseOrganizationPlugins(payload)
        if (plugins) {
          const policy = loadCompositionPolicy(bundledProfileDirectory())
          const retired = new Set(policy.retiredBundles)
          const effective = plugins.filter(p => !retired.has(p.id) && !retired.has(p.packageName))
          const fingerprint = organizationPluginFingerprint(effective)
          if (
            session.pluginFingerprint !== undefined
            && fingerprint !== session.pluginFingerprint
            && fingerprint !== session.promptedPluginFingerprint
            && !switching
            && !quitting
          ) {
            session.promptedPluginFingerprint = fingerprint
            const choice = window && !window.isDestroyed()
              ? await dialog.showMessageBox(window, {
                  type: 'info',
                  title: '企业插件配置已更新',
                  message: '管理员已更新企业插件配置，需要重启当前企业工作区以应用变更。',
                  detail: '如当前有进行中的对话或任务，可选择「稍后应用」，下次重新进入企业工作区时会自动生效。',
                  buttons: ['立即重启应用', '稍后应用'],
                  defaultId: 1,
                  cancelId: 1,
                })
              : { response: 1 }
            if (choice.response === 0 && enterprise === session && !quitting) {
              await restartEnterpriseForPlugins()
              return
            }
          } else if (session.pluginFingerprint === undefined) {
            // Backend enabled plugin distribution after login; record baseline without disrupting active work.
            session.pluginFingerprint = fingerprint
          }
        }
      } catch { /* Keep the last applied organization plugins if the pull fails. */ }
      transientFailures = 0
    })().catch(error => {
      if (error instanceof EnterpriseAuthError && !error.authoritative && ++transientFailures < 3) return
      const detail = error instanceof EnterpriseAuthError && error.authoritative && error.message ? `${error.message}\n\n` : ''
      dialog.showErrorBox('企业认证不可用', `${detail}企业账号已过期、被撤销、后台不可达或企业插件已卸载。本机企业运行将停止，请检查后重新登录。`)
      void returnToEntry()
    }).finally(() => { verifying = false })
  }, 30_000)
}

function installLoginHandlers(): void {
  ipcMain.handle('kaiwu:enterprise-login', async (event, input: unknown) => {
    if (!entrySurface || event.sender !== window?.webContents || switching || !pendingConnection || enterprise) return { error: '此页面不能发起企业登录' }
    switching = true
    let admittedLogin: EnterpriseLogin | undefined
    let usedSavedPassword = false
    const origin = pendingConnection.portalOrigin
    try {
      const value = input as { account?: unknown, password?: unknown, useSavedPassword?: unknown, rememberAccount?: unknown }
      if (!value || typeof value.account !== 'string' || typeof value.password !== 'string') throw new Error('请输入账号和密码')
      const cipher = osCredentialCipher()
      let resolvedPassword = value.password
      if (value.useSavedPassword === true && !resolvedPassword) {
        const saved = readRememberedCredential(savedAccountsFile(), origin, cipher)
        if (!saved.password || saved.account !== value.account.trim()) {
          return { error: '已保存的密码不可用，请重新输入密码', clearSavedPassword: true }
        }
        resolvedPassword = saved.password
        usedSavedPassword = true
      }
      if (!value.account.trim() || !resolvedPassword) throw new Error('请输入账号和密码')
      const trust = backendPreference?.trust
      const transport = trust?.backendUrl === origin ? createPinnedEnterpriseRequest(trust) : undefined
      const login = await EnterpriseLogin.login(origin, value.account, resolvedPassword, transport)
      admittedLogin = login
      try {
        mkdirSync(app.getPath('userData'), { recursive: true })
        writeRememberedCredential(
          savedAccountsFile(),
          origin,
          value.rememberAccount === false ? undefined : { account: value.account, password: resolvedPassword },
          cipher,
        )
      } catch { /* non-fatal preference persistence */ }
      const space = enterpriseSpace(app.getPath('userData'), login.backendUrl, login.actor)
      enterprise = { login, ...space }
      const prepared = await prepareProfile(space.home)
      await activateEnterprise(prepared.existingHome)
      return {}
    } catch (error) {
      const message = error instanceof Error ? error.message : '企业登录失败'
      const invalidSavedPassword = usedSavedPassword && error instanceof EnterpriseAuthError && error.status === 401
      if (invalidSavedPassword) {
        try { clearRememberedPassword(savedAccountsFile(), origin) } catch { /* ignore */ }
      }
      if (enterprise) { await leaveWorkspace(); showConnectionEntry(); dialog.showErrorBox('无法进入企业', message) }
      else if (admittedLogin && !await admittedLogin.logout()) dialog.showErrorBox('企业启动未完成', '本机未进入企业运行；后台连接失败，远端登录撤销尚未确认。')
      return invalidSavedPassword
        ? { error: '已保存的密码已失效，请重新输入密码', clearSavedPassword: true }
        : { error: message }
    } finally { endSwitch() }
  })
}

function installConnectionMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: '工作区', submenu: [{ label: '切换使用方式／退出企业', click: () => { void returnToEntry() } }] },
    { label: '工具', submenu: [{ label: '终端命令 dsh（可选）…', click: () => { void manageCommand(join(process.resourcesPath, 'workdsh-runtime'), enterprise ? `${enterprise.login.actor.organizationName ?? '企业'} / ${enterprise.login.actor.displayName}` : '个人工作区') } }] },
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]))
}

const worker = browserWorkerRequest()
if (worker !== undefined) {
  startBrowserWorker(worker)
} else {
// The native bundle starts without a Dock icon so spawned browser workers cannot
// flash one before JavaScript runs. Only the primary application becomes foreground.
if (process.platform === 'darwin') app.setActivationPolicy('regular')
const desktopUserData = process.env.WORKDSH_DESKTOP_USER_DATA
if (desktopUserData) {
  if (!isAbsolute(desktopUserData)) throw new Error('Desktop user data override must be absolute')
  app.setPath('userData', desktopUserData)
}
// Product binary is kaiwu; menus show 开物Praxis. Prefer the kaiwu userData
// directory so packaged installs do not keep a WorkDSH data folder name.
if (!desktopUserData) {
  app.setPath('userData', process.platform === 'win32'
    ? join(process.env.APPDATA ?? '', 'kaiwu')
    : join(homedir(), 'Library/Application Support/kaiwu'))
}
app.setName('开物Praxis')
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window === undefined) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  app.on('before-quit', event => {
    if (quitting) { stopRuntime(); return }
    event.preventDefault()
    if (switching) {
      quitRequested = true
      if (installer) void stopOwnedProcess(installer).catch(() => dialog.showErrorBox('进程清理失败', '插件安装进程停止尚未确认，请稍后检查。'))
      return
    }
    switching = true
    void leaveWorkspace().then(() => {
      quitting = true
      app.quit()
    }).catch(error => {
      // Do not leave a half-dead Host behind a blocked quit; force exit after best-effort cleanup.
      dialog.showErrorBox('退出时进程清理未确认', `${error instanceof Error ? error.message : '请稍后检查'}。应用将退出；若仍有残留进程，请在任务管理器中结束开物相关进程后再开。`)
      stopRuntime()
      quitting = true
      app.quit()
    }).finally(() => { switching = false })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !switching) app.quit()
  })
  app.on('activate', () => {
    // The entry closes before the official Host is ready. Activating the app
    // during that window must not relaunch and cancel the pending workspace.
    if (switching || runtimeStarting || installer || quitting || quitRequested) return
    if (window === undefined) {
      // A healthy runtime always owns a window. Relaunching keeps the profile
      // lifecycle simple after the last macOS window was closed.
      app.relaunch()
      app.quit()
    }
  })
  void app.whenReady().then(() => {
    const deploymentFile = join(process.resourcesPath ?? '', 'workdsh-config.json')
    if (existsSync(deploymentFile)) {
      managedBackend = parseDeploymentConfig(JSON.parse(readFileSync(deploymentFile, 'utf8'))).enterprise?.backendUrl
      if (managedBackend) enterprisePortal = managedBackend
    }
    if (existsSync(savedBackendFile())) {
      try {
        backendPreference = readBackendPreference(savedBackendFile())
        if (!enterprisePortal) enterprisePortal = backendPreference.backend
      } catch { /* stale invalid preference is not trusted */ }
    }
    installConnectionMenu()
    installLoginHandlers()
    showConnectionEntry()
  }).catch(cause => {
    process.stderr.write(`开物Praxis failed to start: ${cause instanceof Error ? cause.stack ?? cause.message : String(cause)}\n`)
    app.quit()
  })
}
}
