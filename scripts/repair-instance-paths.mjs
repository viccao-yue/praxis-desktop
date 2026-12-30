#!/usr/bin/env node
/**
 * Standalone, idempotent ops repair tool for stale member workspace & session cwd paths.
 *
 * Typical use cases:
 *   1. Repair an instance migrated with an old `--target` prefix (e.g. `/var/lib/kaiwu-neo/instance`
 *      when the runtime container mounts `/var/lib/kaiwu-instance`).
 *   2. Repair an instance whose host/container mount path changed.
 *
 * IMPORTANT: Stop the running kaiwu Web / Docker service before repairing so no active
 * member host overwrites `workspace.json` or `session_projcache` from in-memory state.
 *
 * Usage:
 *   node scripts/repair-instance-paths.mjs --instance <dir> [--target-root <runtime-dir>] [--dry-run] [--json]
 *
 * Docker example (stopped service, uid 1000):
 *   docker run --rm --user 1000:1000 \
 *     -v /home/kaiwu-neo/instance:/var/lib/kaiwu-instance:Z \
 *     kaiwu-praxis-web:1.0.0 \
 *     node scripts/repair-instance-paths.mjs --instance /var/lib/kaiwu-instance [--dry-run]
 */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repairInstanceWorkspacePaths } from './migration/repair-workspace-paths.mjs'

const USAGE = `kaiwu 实例工作区与会话路径修复工具（幂等、原子写入）

用法:
  node scripts/repair-instance-paths.mjs --instance <实例目录> [选项]

选项:
  --instance <dir>       磁盘上待检查/修复的实际实例目录（例如 /var/lib/kaiwu-instance 或 /home/kaiwu-neo/instance）
  --target-root <dir>    运行时进程/容器内看到的实例根路径（默认与 --instance 相同；宿主机修复容器卷时请传 /var/lib/kaiwu-instance）
  --dry-run              仅只读扫描并报告需要修复的条目，不修改任何文件
  --json                 以 JSON 格式输出完整报告
  --help, -h             显示帮助

注意：执行写入修复前请先停止运行中的 kaiwu Web 服务，避免运行中成员 Host 用内存缓存回写覆盖。
`

export function parseCliArgs(argv) {
  const opts = {
    instanceDir: undefined,
    targetRoot: undefined,
    dryRun: false,
    json: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const nextVal = () => {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) throw new Error(`${arg} 需要参数值`)
      i += 1
      return v
    }
    if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--instance') opts.instanceDir = nextVal()
    else if (arg === '--target-root') opts.targetRoot = nextVal()
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--json') opts.json = true
    else throw new Error(`未知参数：${arg}\n\n${USAGE}`)
  }
  return opts
}

function formatSummary(report) {
  const mode = report.dryRun ? '只读预检（--dry-run，未写入）' : '已执行修复'
  const lines = [
    `kaiwu 工作区与会话路径修复结果 [${mode}]`,
    `  物理实例目录 : ${report.instanceDir}`,
    `  目标运行根   : ${report.targetRoot}`,
    `  扫描成员数   : ${report.membersScanned}（涉及变更 ${report.membersChanged}）`,
    `  workspace.json : ${report.workspaceFilesRewritten} 份文件 / ${report.workspaceEntriesRewritten} 条工作区路径`,
    `  会话 zstd 头部 : ${report.sessionsRewritten} 份重写 / ${report.sessionDirsMoved} 个会话目录迁移`,
    `  projcache 缓存 : ${report.projCacheRewritten} 份重写`,
    `  数字员工绑定   : ${report.expertBindingsRewritten} 份重写`,
    `  补建默认工作区 : ${report.defaultWorkspacesEnsured} 个`,
  ]
  if (report.warnings.length > 0) {
    lines.push('', `告警（${report.warnings.length} 条）：`)
    for (const w of report.warnings) lines.push(`  - ${w}`)
  }
  if (report.errors.length > 0) {
    lines.push('', `错误（${report.errors.length} 条）：`)
    for (const e of report.errors) lines.push(`  - ${e}`)
  }
  return lines.join('\n')
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }
  if (!opts.instanceDir) {
    process.stderr.write(`缺少必选参数 --instance\n\n${USAGE}`)
    process.exitCode = 1
    return
  }
  const report = repairInstanceWorkspacePaths({
    instanceDir: opts.instanceDir,
    targetRoot: opts.targetRoot,
    dryRun: opts.dryRun,
  })
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(`${formatSummary(report)}\n`)
  }
  if (report.errors.length > 0) {
    process.exitCode = 1
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  try {
    main()
  } catch (err) {
    process.stderr.write(`修复失败：${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
}
