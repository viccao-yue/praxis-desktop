#!/usr/bin/env node
/**
 * Windows / CLI 统一启动器（供「启动网页版.bat」「启动桌面版.bat」与「无需点我_启动器公用代码.bat」调用）。
 *
 * 为什么所有中文文案与流程控制都放在这个 Node.js 脚本里，而 .bat 本身保持纯 ASCII？
 * Windows cmd.exe 在 chcp 65001 (UTF-8) 模式下解析含多字节中文的 .bat 文件时，
 * 存在字节偏移错位 Bug，会把注释或 echo 行截断成不存在的命令（如 '8.5。' is not recognized）。
 * 因此 .bat 仅保留极简纯 ASCII 引导（chcp 65001 + 检查 node + 调用本脚本），
 * 所有面向政企用户的中文提示、环境检查、依赖安装、组件同步与单次 Ctrl+C 优雅退出均由本脚本完成。
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createConnection } from 'node:net'
import { resolve } from 'node:path'

const repositoryRoot = resolve(import.meta.dirname, '..')
const desktopRoot = resolve(repositoryRoot, 'apps/desktop')
const isWin = process.platform === 'win32'

let rawModeEnabled = false
const enableRawMode = () => {
  if (rawModeEnabled) return
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
    try {
      process.stdin.setRawMode(true)
      process.stdin.resume()
      process.stdin.unref()
      rawModeEnabled = true
    } catch {
      // 无法启用 Raw Mode 时回退到标准信号处理。
    }
  }
}

const restoreTerminal = () => {
  if (!rawModeEnabled) return
  rawModeEnabled = false
  try {
    process.stdin.setRawMode(false)
  } catch {
    // 忽略退出时的终端恢复异常。
  }
  try {
    process.stdin.pause()
  } catch {
    // 忽略。
  }
}

const waitForAnyKey = async () => {
  if (!process.stdin.isTTY || process.env.PRAXIS_NO_PAUSE === '1') return
  process.stdout.write('\n按任意键关闭窗口...')
  enableRawMode()
  process.stdin.ref()
  await new Promise(resolveKey => {
    process.stdin.once('data', () => resolveKey())
  })
  process.stdout.write('\n')
}

const setWindowTitle = title => {
  if (process.stdout.isTTY) {
    process.stdout.write(`\x1b]0;${title}\x07`)
  }
}

let activeChild = null
let activeGraceful = false
let stopRequested = false
let forceKilled = false
let abortPoller = null

const killTree = child => {
  const pid = child?.pid
  if (!pid) return
  if (isWin) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 3_000,
    })
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // 进程已结束。
  }
}

const requestStop = () => {
  if (abortPoller) {
    abortPoller.abort()
    abortPoller = null
  }
  if (stopRequested) {
    // 用户在优雅退出期间再次按 Ctrl+C：立即强制结束。
    if (!forceKilled && activeChild?.pid) {
      forceKilled = true
      killTree(activeChild)
    }
    return
  }
  stopRequested = true

  if (!activeChild) return

  const child = activeChild
  if (activeGraceful && child.connected) {
    process.stdout.write('\n正在停止服务并清理进程，请稍候...\n')
    try {
      child.send({ type: 'shutdown' })
    } catch {
      killTree(child)
      return
    }
    const timer = setTimeout(() => {
      if (activeChild === child && child.pid) {
        killTree(child)
      }
    }, 5_000)
    timer.unref()
  } else {
    process.stdout.write('\n正在取消并退出...\n')
    killTree(child)
  }
}

enableRawMode()
process.stdin.on('data', chunk => {
  if (chunk.includes(0x03)) {
    requestStop()
  }
})

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => requestStop())
}

const quoteCmdArg = arg => {
  if (!/[\s"&<>|^()]/.test(arg)) return arg
  return `"${arg.replace(/"/g, '""')}"`
}

const runCmdSync = (command, args, cwd = repositoryRoot) => {
  if (isWin) {
    const comspec = process.env.ComSpec || 'cmd.exe'
    const line = `"${quoteCmdArg(command)} ${args.map(quoteCmdArg).join(' ')}"`
    return spawnSync(comspec, ['/d', '/s', '/c', line], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      windowsVerbatimArguments: true,
    })
  }
  return spawnSync(command, args, { cwd, encoding: 'utf8' })
}

const spawnCommand = (command, args, { cwd = repositoryRoot, ipc = false, shellCmd = false } = {}) =>
  new Promise((resolveExit, rejectError) => {
    if (stopRequested) {
      resolveExit(130)
      return
    }
    const stdio = ipc ? ['ignore', 'inherit', 'inherit', 'ipc'] : ['ignore', 'inherit', 'inherit']
    let child
    if (shellCmd && isWin) {
      const comspec = process.env.ComSpec || 'cmd.exe'
      const line = `"${quoteCmdArg(command)} ${args.map(quoteCmdArg).join(' ')}"`
      child = spawn(comspec, ['/d', '/s', '/c', line], {
        cwd,
        stdio,
        windowsHide: false,
        windowsVerbatimArguments: true,
      })
    } else {
      child = spawn(command, args, {
        cwd,
        stdio,
        windowsHide: false,
      })
    }

    activeChild = child
    activeGraceful = ipc

    child.once('error', error => {
      if (activeChild === child) activeChild = null
      rejectError(error)
    })

    child.once('exit', (code, signal) => {
      if (activeChild === child) activeChild = null
      if (stopRequested) {
        resolveExit(130)
        return
      }
      if (signal) {
        resolveExit(1)
        return
      }
      resolveExit(code ?? 0)
    })
  })

const checkEnvironment = () => {
  process.stdout.write('正在检查 Node.js 和 pnpm 运行环境...\n')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (!(major > 24 || (major === 24 && minor >= 9))) {
    process.stderr.write(
      `\n[错误] 当前 Node.js 版本（v${process.versions.node}）过低，本系统要求 24.9.0 或更高版本。\n`
      + '       请升级 Node.js 后重新运行。\n',
    )
    return { ok: false, pnpmPath: null }
  }
  process.stdout.write(`  Node.js 版本：v${process.versions.node}\n`)

  let pnpmPath = null
  const whereCmd = isWin ? 'where' : 'which'
  const found = spawnSync(whereCmd, ['pnpm'], { encoding: 'utf8', windowsHide: true })
  if (found.status === 0) {
    pnpmPath = 'pnpm'
  } else {
    const localPnpm = resolve(repositoryRoot, 'node_modules', '.bin', isWin ? 'pnpm.cmd' : 'pnpm')
    if (existsSync(localPnpm)) pnpmPath = localPnpm
  }

  if (!pnpmPath) {
    process.stderr.write(
      '\n[错误] 未检测到 pnpm 包管理工具。\n'
      + '       请打开命令提示符，执行以下命令安装指定版本：\n'
      + '         npm i -g pnpm@11.28.5\n'
      + '       提示：请勿使用 corepack 包装 pnpm，以免触发版本校验冲突。\n',
    )
    return { ok: false, pnpmPath: null }
  }

  const ver = runCmdSync(pnpmPath, ['-v'])
  const pnpmVersion = (ver.stdout ?? '').trim().split(/\r?\n/)[0]
  if (pnpmVersion) {
    process.stdout.write(`  pnpm 版本：   ${pnpmVersion}\n`)
  }
  return { ok: true, pnpmPath }
}

const probeHealth = async url => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) })
    return response.ok
  } catch {
    return false
  }
}

const probePortBusy = (host, port) =>
  new Promise(resolveBusy => {
    const socket = createConnection({ host, port })
    const done = busy => {
      socket.destroy()
      resolveBusy(busy)
    }
    socket.setTimeout(1_500, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })

const openBrowser = url => {
  if (process.env.PRAXIS_NO_OPEN === '1') return
  if (isWin) {
    spawn('cmd.exe', ['/d', '/c', 'start', '', url], {
      stdio: 'ignore',
      windowsHide: true,
      detached: true,
    }).unref()
    return
  }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
  spawn(opener, [url], { stdio: 'ignore', detached: true }).unref()
}

const startBrowserPoller = (healthUrl, pageUrl) => {
  if (process.env.PRAXIS_NO_OPEN === '1') return
  const controller = new AbortController()
  abortPoller = controller
  ;(async () => {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (controller.signal.aborted) return
      if (await probeHealth(healthUrl)) {
        if (!controller.signal.aborted) openBrowser(pageUrl)
        return
      }
      await new Promise(resolveWait => {
        const timer = setTimeout(resolveWait, 500)
        timer.unref()
        controller.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolveWait()
        }, { once: true })
      })
    }
  })()
}

const runInstall = async pnpmPath => {
  process.stdout.write('正在检查并安装依赖包（首次运行可能耗时几分钟）...\n')
  const code = await spawnCommand(pnpmPath, ['install', '--frozen-lockfile'], { shellCmd: isWin })
  if (stopRequested) {
    process.stdout.write('已取消启动。\n')
    return 130
  }
  if (code !== 0) {
    process.stderr.write(
      '\n[错误] 依赖包安装失败，请查看上方报错信息。\n'
      + '       如刚刚修改过 package.json，请先在项目根目录执行一次 pnpm install。\n',
    )
  }
  return code
}

const runSync = async () => {
  process.stdout.write('正在同步运行环境与功能组件（仅更新有变动的部分）...\n')
  const code = await spawnCommand(process.execPath, [resolve(repositoryRoot, 'scripts/sync-runtime.mjs')])
  if (stopRequested) {
    process.stdout.write('已取消启动。\n')
    return 130
  }
  if (code !== 0) {
    process.stderr.write(
      '\n[错误] 运行环境同步失败，请查看上方报错信息。\n'
      + '       如桌面版或网页版正在运行，请先全部关闭后重试。\n',
    )
  }
  return code
}

const parseWebArgs = args => {
  let port = 39_077
  let bind = '127.0.0.1'
  let checkOnly = false
  let skipPrep = false
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (token === '--port' && args[i + 1]) {
      port = Number(args[i + 1])
      i += 1
    } else if (token === '--bind' && args[i + 1]) {
      bind = args[i + 1]
      i += 1
    } else if (token === '--skip-prep') {
      skipPrep = true
    } else if (token.toLowerCase() === 'check' || token === '检查') {
      checkOnly = true
    }
  }
  return { port, bind, checkOnly, skipPrep }
}

const runWeb = async args => {
  const { port, bind, checkOnly, skipPrep } = parseWebArgs(args)
  setWindowTitle('开物Praxis 网页版')

  if (!skipPrep) {
    process.stdout.write('\n============================================================\n')
    process.stdout.write('  开物Praxis 网页版\n')
    process.stdout.write(`  工作目录：${repositoryRoot}\n`)
    process.stdout.write('============================================================\n\n')

    process.stdout.write('[1/3] 检查运行环境\n')
    const env = checkEnvironment()
    if (!env.ok) {
      await waitForAnyKey()
      return 1
    }
    if (checkOnly) {
      process.stdout.write('\n环境检查通过！双击「启动网页版.bat」即可启动网页版服务。\n')
      return 0
    }

    process.stdout.write('\n[2/3] 准备依赖与运行组件\n')
    const installCode = await runInstall(env.pnpmPath)
    if (installCode === 130) return 0
    if (installCode !== 0) {
      await waitForAnyKey()
      return installCode
    }

    const syncCode = await runSync()
    if (syncCode === 130) return 0
    if (syncCode !== 0) {
      await waitForAnyKey()
      return syncCode
    }

    process.stdout.write('\n[3/3] 启动网页版服务\n\n')
  }

  const hostForUrl = bind.includes(':') ? `[${bind}]` : bind
  const pageUrl = `http://${hostForUrl}:${String(port)}/`
  const healthUrl = `${pageUrl}health`

  if (await probeHealth(healthUrl)) {
    process.stdout.write(`网页版服务已在运行（${pageUrl}），正在为您打开浏览器...\n`)
    openBrowser(pageUrl)
    return 0
  }

  if (await probePortBusy(bind, port)) {
    process.stderr.write(
      `\n[错误] 端口 ${String(port)} 已被其他程序占用，无法启动开物Praxis 网页版。\n`
      + '       请先关闭占用该端口的程序，或右键编辑「启动网页版.bat」修改顶部的 PORT 端口号。\n',
    )
    await waitForAnyKey()
    return 1
  }

  process.stdout.write(`正在启动开物Praxis 网页版：${pageUrl}\n`)
  process.stdout.write('服务就绪后会自动打开浏览器。按一次 Ctrl+C 即可直接退出。\n\n')
  startBrowserPoller(healthUrl, pageUrl)

  const code = await spawnCommand(
    process.execPath,
    [resolve(repositoryRoot, 'apps/web/scripts/start.mjs'), '--port', String(port), '--bind', bind],
    { ipc: true },
  )

  if (abortPoller) {
    abortPoller.abort()
    abortPoller = null
  }

  if (stopRequested) {
    process.stdout.write('网页版服务已安全退出。\n')
    return 0
  }
  if (code !== 0) {
    process.stderr.write(`\n[错误] 网页版服务异常退出（错误码：${String(code)}），请查看上方提示信息。\n`)
    await waitForAnyKey()
  }
  return code
}

const runDesktop = async args => {
  const checkOnly = args.some(token => token.toLowerCase() === 'check' || token === '检查')
  setWindowTitle('开物Praxis 桌面版')

  process.stdout.write('\n============================================================\n')
  process.stdout.write('  开物Praxis 桌面版\n')
  process.stdout.write(`  工作目录：${repositoryRoot}\n`)
  process.stdout.write('============================================================\n\n')

  process.stdout.write('[1/3] 检查运行环境\n')
  const env = checkEnvironment()
  if (!env.ok) {
    await waitForAnyKey()
    return 1
  }
  if (checkOnly) {
    process.stdout.write('\n环境检查通过！双击「启动桌面版.bat」即可启动桌面版。\n')
    return 0
  }

  process.stdout.write('\n[2/3] 准备依赖包\n')
  const installCode = await runInstall(env.pnpmPath)
  if (installCode === 130) return 0
  if (installCode !== 0) {
    await waitForAnyKey()
    return installCode
  }

  process.stdout.write('\n[3/3] 同步组件并启动桌面客户端\n')

  const steps = [
    {
      label: '正在构建桌面端程序...',
      run: () => spawnCommand(env.pnpmPath, ['--filter', 'dsh-plugin-desktop', 'run', 'build'], { shellCmd: isWin }),
    },
    {
      label: '正在同步运行环境与功能组件...',
      run: () => spawnCommand(process.execPath, [resolve(repositoryRoot, 'scripts/sync-runtime.mjs')]),
    },
    {
      label: '正在准备桌面端基础运行时...',
      run: () => spawnCommand(process.execPath, [resolve(desktopRoot, 'scripts/prepare-workdsh-primary-runtime.mjs')], { cwd: desktopRoot }),
    },
    {
      label: '正在准备桌面端命令辅助工具...',
      run: () => spawnCommand(process.execPath, [resolve(desktopRoot, 'scripts/prepare-workdsh-command.mjs')], { cwd: desktopRoot }),
    },
    {
      label: '正在启动开物Praxis 桌面端（按一次 Ctrl+C 即可直接退出）...',
      run: () => spawnCommand(process.execPath, [resolve(desktopRoot, 'scripts/start-workdsh.mjs')], { cwd: desktopRoot, ipc: true }),
    },
  ]

  for (let i = 0; i < steps.length; i += 1) {
    if (stopRequested) {
      process.stdout.write('已取消启动。\n')
      return 0
    }
    const step = steps[i]
    process.stdout.write(`\n(${String(i + 1)}/${String(steps.length)}) ${step.label}\n`)
    const code = await step.run()
    if (stopRequested) {
      process.stdout.write('桌面版已退出。\n')
      return 0
    }
    if (code !== 0) {
      process.stderr.write(`\n[错误] 桌面版启动失败或异常退出（错误码：${String(code)}），请查看上方提示信息。\n`)
      await waitForAnyKey()
      return code
    }
  }
  return 0
}

const runDirectCommon = async () => {
  setWindowTitle('开物Praxis 启动器公用代码')
  process.stdout.write(
    '\n============================================================\n'
    + '  此文件为启动器公用代码，无需单独运行。\n'
    + '  请返回文件夹，直接双击以下任意脚本启动：\n'
    + '    - 启动网页版.bat ：启动网页版服务并自动打开浏览器\n'
    + '    - 启动桌面版.bat ：启动本地桌面客户端\n'
    + '============================================================\n',
  )
  await waitForAnyKey()
  return 2
}

const main = async () => {
  const [mode, ...rest] = process.argv.slice(2)
  let exitCode = 0
  try {
    if (mode === 'env') {
      const env = checkEnvironment()
      if (!env.ok) await waitForAnyKey()
      exitCode = env.ok ? 0 : 1
    } else if (mode === 'install') {
      exitCode = await runInstall(rest[0] || 'pnpm')
    } else if (mode === 'sync') {
      exitCode = await runSync()
    } else if (mode === 'web') {
      exitCode = await runWeb(rest)
    } else if (mode === 'desktop') {
      exitCode = await runDesktop(rest)
    } else if (mode === 'direct-common') {
      exitCode = await runDirectCommon()
    } else {
      process.stderr.write(`未知启动模式：${mode ?? '(空)'}\n`)
      exitCode = 2
    }
  } catch (error) {
    process.stderr.write(`\n[错误] 启动器执行异常：${error instanceof Error ? error.message : String(error)}\n`)
    await waitForAnyKey()
    exitCode = 1
  } finally {
    restoreTerminal()
  }
  process.exit(exitCode)
}

main()
