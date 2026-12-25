#!/usr/bin/env node
/**
 * Independent interactive-first offline migration helper for `praxis_web` -> `praxis-neo`.
 *
 * Strictly read-only on legacy sources (`DSH_HOME` and `~/.agents`), requires a clean
 * non-overlapping target `<instance>` directory, creates a verified cold backup first,
 * and saves declarative `migration-plan.json` for auditability and `--plan --yes` replay.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createColdBackup } from './migration/backup.mjs'
import { assertSafePaths, createReportTracker, renderMigrationReport, writeFileAtomic } from './migration/common.mjs'
import {
  migrateAccountsAndInstance,
  migrateKnowledgeBases,
  migrateModelsCredentialsAndProfile,
  resolveAccountLookup,
} from './migration/migrate-core.mjs'
import { migrateAllMemberDomains } from './migration/migrate-domains.mjs'
import { repairInstanceWorkspacePaths } from './migration/repair-workspace-paths.mjs'
import { buildDefaultPlan, loadPlanFile, parseAccountsMapFile, savePlanFile, validatePlan } from './migration/plan.mjs'
import { formatScanSummary, scanLegacyEnvironment } from './migration/scan.mjs'
import { runInteractiveWizard } from './migration/wizard.mjs'

const USAGE = `kaiwu 老版 Web (praxis_web) 离线迁移工具

用法:
  node scripts/migrate-legacy-web.mjs --source <old-dsh-home> --target <new-instance> [选项]

必选参数:
  --source <dir>                 老版 DSH_HOME 目录（例如 /home/kaiwu/dsh-home，全程保持只读不动）
  --target <dir>                 新版实例空目录（例如 /home/kaiwu-neo/instance，禁止覆盖老目录）

常用选项:
  --agents-home <dir>            老版运行用户的 ~/.agents 目录（默认 $DSH_AGENTS_HOME 或 ~/.agents）
  --backup-dir <dir>             冷备份目录（默认 /home/kaiwu-neo/backups/<timestamp> 或目标旁 backups/<ts>）
  --scan                         仅做只读盘点并打印摘要，不进入问答、不写任何文件
  --plan <file>                  读取预先导出的 migration-plan.json
  --yes                          非交互执行（配合 --plan 或默认策略）；非 TTY 必须显式传入此项
  --orphan-owner <owner|skip|id> 孤儿知识库与孤儿会话默认归属（默认 owner）
  --private-kb-mode <mode>       personal 库策略：include-all（默认）| shared-only
  --accounts-map <file>          JSON 账号映射表（{ "oldId": "newId" }）
  --official-doc-template <id>   公文默认模板：gb9704（默认）| gddf-internal
  --runtime-root <dir>           运行时容器/进程看到的实例根路径（默认与 --target 相同；宿主机迁移给 Docker 挂载时传 /var/lib/kaiwu-instance）
  --enable-mineru                不在 disabledBundles 默认关闭 dsh-mineru
  --installation <dir>           已构建的 kaiwu 运行时安装根路径（容器内按此加载插件模块）
  --help, -h                     显示帮助
`

export function parseCliArgs(argv) {
  const opts = {
    scan: false,
    yes: false,
    orphanOwner: undefined,
    privateKbMode: undefined,
    officialDocTemplate: undefined,
    disableDshMineru: true,
    agentsHome: undefined,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const nextVal = () => {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} 需要参数值`)
      i += 1
      return next
    }
    if (flag === '--help' || flag === '-h') opts.help = true
    else if (flag === '--scan') opts.scan = true
    else if (flag === '--yes' || flag === '-y') opts.yes = true
    else if (flag === '--enable-mineru') opts.disableDshMineru = false
    else if (flag === '--source') opts.source = nextVal()
    else if (flag === '--agents-home') opts.agentsHome = nextVal()
    else if (flag === '--target') opts.target = nextVal()
    else if (flag === '--backup-dir') opts.backupDir = nextVal()
    else if (flag === '--plan') opts.planFile = nextVal()
    else if (flag === '--orphan-owner') opts.orphanOwner = nextVal()
    else if (flag === '--private-kb-mode') opts.privateKbMode = nextVal()
    else if (flag === '--accounts-map') opts.accountsMapFile = nextVal()
    else if (flag === '--official-doc-template') opts.officialDocTemplate = nextVal()
    else if (flag === '--runtime-root') opts.runtimeRoot = nextVal()
    else if (flag === '--installation') opts.installation = nextVal()
    else throw new Error(`未知参数：${flag}\n\n${USAGE}`)
  }
  return opts
}

function defaultBackupDir(targetInstance) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return join(resolve(targetInstance, '..'), 'backups', ts)
}

export async function migrateLegacyWeb(options) {
  const sourceDshHome = options.source ? resolve(options.source) : ''
  const defaultAgents = process.env.DSH_AGENTS_HOME || join(homedir(), '.agents')
  const sourceAgentsHome = options.agentsHome ? resolve(options.agentsHome) : existsSync(defaultAgents) ? defaultAgents : undefined
  const targetInstance = options.target ? resolve(options.target) : ''
  const backupDir = options.backupDir ? resolve(options.backupDir) : targetInstance ? defaultBackupDir(targetInstance) : ''

  assertSafePaths({
    sourceDshHome,
    sourceAgentsHome,
    backupDir,
    targetInstance,
    dryRun: Boolean(options.scan),
  })

  // Phase 1: Pure read-only inventory (identical for --scan, wizard, and --yes).
  const inventory = await scanLegacyEnvironment({ sourceDshHome, sourceAgentsHome })
  if (options.scan) {
    return {
      mode: 'scan',
      inventory,
      summaryText: formatScanSummary(inventory),
    }
  }

  // Decide plan: --plan file, --yes headless defaults, or TTY interactive wizard.
  const stdin = options.stdin ?? process.stdin
  const stdout = options.stdout ?? process.stdout
  const isTTY = Boolean(options.forceInteractive ?? stdin.isTTY)

  let plan
  if (options.planFile) {
    plan = loadPlanFile(resolve(options.planFile), inventory)
  } else {
    const accountsMap = options.accountsMapFile ? parseAccountsMapFile(resolve(options.accountsMapFile)) : undefined
    plan = buildDefaultPlan(inventory, {
      accountsMap,
      orphanOwner: options.orphanOwner,
      privateKbMode: options.privateKbMode,
      officialDocTemplate: options.officialDocTemplate,
      disableDshMineru: options.disableDshMineru,
    })
  }

  if (!options.yes) {
    if (!isTTY) {
      throw new Error(
        '当前为非交互终端且未指定 --yes。交互向导请使用 `docker run --rm -it ...`，无头批处理请传 `--plan <file> --yes` 或 `--yes`。',
      )
    }
    const wizardResult = await runInteractiveWizard({
      inventory,
      initialPlan: plan,
      paths: { sourceDshHome, sourceAgentsHome, backupDir, targetInstance },
      input: stdin,
      output: stdout,
    })
    if (!wizardResult.confirmed) {
      return { mode: 'aborted', inventory, plan: wizardResult.plan }
    }
    plan = validatePlan(wizardResult.plan, inventory)
  } else {
    plan = validatePlan(plan, inventory)
  }

  const report = createReportTracker()
  report.sourceDshHome = sourceDshHome
  report.sourceAgentsHome = sourceAgentsHome ?? ''
  report.backupDir = backupDir
  report.targetInstance = targetInstance

  // Phase 2: Cold read-only backup of BOTH legacy directories + persist migration-plan.json
  const backup = createColdBackup({
    sourceDshHome,
    sourceAgentsHome,
    backupDir,
    onWarning: msg => report.addWarning('备份', msg),
  })
  const savedPlanPath = savePlanFile(join(backupDir, 'migration-plan.json'), plan)

  // Phase 3: Convert exclusively from the cold backup into empty targetInstance
  const layout = migrateAccountsAndInstance({ inventory, plan, targetInstance, report })
  const accountLookup = resolveAccountLookup(plan)

  await migrateModelsCredentialsAndProfile({ dshHomeCopy: backup.dshHomeCopy, plan, layout, report })
  migrateKnowledgeBases({ dshHomeCopy: backup.dshHomeCopy, inventory, plan, layout, accountLookup, report })
  await migrateAllMemberDomains({
    dshHomeCopy: backup.dshHomeCopy,
    agentsHomeCopy: backup.agentsHomeCopy,
    plan,
    layout,
    accountLookup,
    installationDir: options.installation ?? process.env.WORKDSH_WEB_INSTALLATION,
    report,
  })

  if (options.runtimeRoot && options.runtimeRoot !== layout.root) {
    const repaired = repairInstanceWorkspacePaths({
      instanceDir: layout.root,
      targetRoot: options.runtimeRoot,
      dryRun: false,
    })
    report.addMigrated(
      '运行时路径规范化',
      `已将成员工作区与会话 cwd 规范化至运行根 ${repaired.targetRoot}（workspace.json ${repaired.workspaceFilesRewritten} 份、会话 ${repaired.sessionsRewritten} 份、projcache ${repaired.projCacheRewritten} 份）`,
    )
    for (const w of repaired.warnings) report.addWarning('路径规范化', w)
    for (const e of repaired.errors) report.addWarning('路径规范化错误', e)
  }

  report.finishedAt = new Date().toISOString()
  const reportMarkdown = renderMigrationReport(report)
  const reportPath = join(layout.root, 'migration-report.md')
  writeFileAtomic(reportPath, reportMarkdown)

  return {
    mode: 'migrated',
    inventory,
    plan,
    planPath: savedPlanPath,
    backup,
    report,
    reportPath,
    reportMarkdown,
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }
  const result = await migrateLegacyWeb(opts)
  if (result.mode === 'scan') {
    process.stdout.write(`${result.summaryText}\n`)
    return
  }
  if (result.mode === 'aborted') {
    process.stdout.write('\n已取消迁移，未向目标目录或备份目录写入任何数据。\n')
    process.exitCode = 1
    return
  }
  process.stdout.write(`\n✅ 迁移完成！\n`)
  process.stdout.write(`- 冷备份目录 : ${result.backup.backupDir} (${result.backup.fileCount} 个文件)\n`)
  process.stdout.write(`- 决策计划   : ${result.planPath}\n`)
  process.stdout.write(`- 新实例目录 : ${result.report.targetInstance}\n`)
  process.stdout.write(`- 迁移报告   : ${result.reportPath}\n`)
  if (result.report.warnings.length > 0) {
    process.stdout.write(`- 告警条数   : ${result.report.warnings.length} 条（请核对报告第六节）\n`)
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  main().catch(error => {
    process.stderr.write(`迁移失败：${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
