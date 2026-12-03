import { afterEach, expect, test, vi } from 'vitest'
import { type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runOfficialCommand } from '../src/official-command.ts'
import * as owned from '../src/owned-process.ts'

const homes: string[] = []
// Windows CI runners are slower to reap killed Node children; keep headroom for
// timeout/stopOwnedProcess cases plus afterEach cleanup of locked temp homes.
const integrationTimeout = process.platform === 'win32' ? 90_000 : 5_000
const hookTimeout = process.platform === 'win32' ? 180_000 : 10_000

/** Windows may keep a handle on the temp home until the spawned CLI fully exits. */
async function removeHome(home: string): Promise<void> {
  let last: unknown
  const attempts = process.platform === 'win32' ? 24 : 8
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      rmSync(home, { recursive: true, force: true })
      return
    } catch (error) {
      last = error
      const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw error
      // Cap total cleanup wait well under hookTimeout (linear backoff, not triangular blow-up).
      await delay(process.platform === 'win32' ? Math.min(1_500, 150 * (attempt + 1)) : 50 * (attempt + 1))
    }
  }
  throw last
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const home of homes.splice(0)) await removeHome(home)
}, hookTimeout)
function fixture(source: string) {
  const home = mkdtempSync(join(tmpdir(), 'workdsh-cli-diagnostic-')); homes.push(home)
  const launcher = join(home, 'cli.mjs'); writeFileSync(launcher, source)
  return { executable: process.execPath, launcher, args: [], home, env: {},
    logDirectory: join(home, 'logs'), cancelled: () => false, onProcess: () => {} }
}

test('retains final CLI errors and redacts credentials split across writes', async () => {
  const options = fixture(`process.stderr.write('Bearer sens'); setTimeout(() => { process.stderr.write('itive-value\\nERR_PNPM_PACKAGE_MANAGER_BAD_VERSION expected 11.7.0\\n'); process.exitCode = 1 }, 10)`)
  await expect(runOfficialCommand(options)).rejects.toThrow('ERR_PNPM_PACKAGE_MANAGER_BAD_VERSION')
  const log = readFileSync(join(options.logDirectory, 'plugin-operation-failure.log'), 'utf8')
  expect(log).toContain('expected 11.7.0')
  expect(log).toContain('[redacted]')
  expect(log).not.toContain('sensitive-value')
}, integrationTimeout)

test('explains modules-dir purge aborted without a TTY', async () => {
  const options = fixture(`console.error('ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY Aborted removal of modules directory due to no TTY'); process.exitCode = 1`)
  await expect(runOfficialCommand(options)).rejects.toThrow(/依赖目录需要重建|node_modules/)
}, integrationTimeout)

test('successful CLI completion does not report an installation failure', async () => {
  await expect(runOfficialCommand(fixture(`console.log('done')`))).resolves.toBeUndefined()
}, integrationTimeout)

test('timeout terminates its owned process and preserves its specific reason', async () => {
  const options = fixture(`console.error('install started'); setInterval(() => {}, 1000)`)
  let tracked: ChildProcess | undefined
  await expect(runOfficialCommand({
    ...options,
    timeoutMs: 150,
    // Keep the first child handle; runOfficialCommand later clears via onProcess(undefined).
    onProcess: child => { if (child) tracked = child },
  })).rejects.toThrow('插件依赖更新超时')
  // Windows can still hold the spawn cwd briefly after taskkill; wait before afterEach rmdir.
  if (tracked && tracked.exitCode === null && tracked.signalCode === null) {
    await Promise.race([
      new Promise<void>(resolve => tracked!.once('close', () => resolve())),
      delay(process.platform === 'win32' ? 30_000 : 1_000),
    ])
  }
  expect(readFileSync(join(options.logDirectory, 'plugin-operation-failure.log'), 'utf8')).toContain('install started')
}, integrationTimeout)

test('retains the owned process handle if timeout cleanup cannot confirm it stopped', async () => {
  vi.spyOn(owned, 'stopOwnedProcess').mockRejectedValue(new Error('not stopped'))
  const options = fixture(`setInterval(() => {}, 1000)`)
  let tracked: ChildProcess | undefined
  try {
    await expect(runOfficialCommand({ ...options, timeoutMs: 150, onProcess: child => { tracked = child } })).rejects.toThrow('停止尚未确认')
    expect(tracked?.pid).toBeTypeOf('number')
    expect(tracked?.exitCode).toBeNull()
  } finally {
    const child = tracked
    if (child) await new Promise<void>(resolve => { child.once('close', resolve); child.kill('SIGKILL') })
  }
  await vi.waitFor(() => expect(tracked).toBeUndefined(), { timeout: process.platform === 'win32' ? 15_000 : 1_000 })
}, integrationTimeout)
