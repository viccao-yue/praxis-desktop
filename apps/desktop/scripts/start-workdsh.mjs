#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const runtime = join(root, 'build', 'workdsh-runtime')
const profile = join(runtime, 'profiles', 'kaiwu')
const primary = join(runtime, 'primary-runtime')
const node = join(primary, 'dependencies', 'node', 'bin', process.platform === 'win32' ? 'node.exe' : 'node')
for (const path of [join(root, 'lib', 'workdsh-main.js'), profile, node, primary]) {
  if (!existsSync(path)) throw new Error(`kaiwu development runtime is missing: ${path}. Run pnpm dev first.`)
}

const require = createRequire(import.meta.url)
const electron = require('electron')
const child = spawn(electron, [root], {
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: undefined,
    WORKDSH_BUNDLED_PROFILE: profile,
    WORKDSH_NODE_EXECUTABLE: node,
    WORKDSH_PRIMARY_RUNTIME: primary,
  },
  stdio: process.stdin.isTTY ? 'inherit' : ['ignore', 'inherit', 'inherit'],
  windowsHide: false,
})

let stopping = false
const stopChild = () => {
  if (stopping) return
  stopping = true
  if (process.connected) process.disconnect()
  if (child.exitCode === null && child.pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 3_000,
      })
    }
    try {
      child.kill('SIGTERM')
    } catch {
      // Already exited.
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stopChild)
process.on('message', message => {
  if (message === 'shutdown' || message?.type === 'shutdown') stopChild()
})

child.on('error', error => {
  console.error(error)
  process.exitCode = 1
})
child.on('exit', code => {
  process.exitCode = stopping ? 0 : (code ?? 1)
})
