/**
 * Interactive terminal wizard (native `node:readline/promises`, no TUI deps).
 * Runs read-only over the inventory, collects user decisions for accounts,
 * orphans, personal knowledge bases, endpoints, and intranet capability toggles,
 * and requires an explicit `[y/N]` confirmation before any files are written.
 */
import readline from 'node:readline/promises'
import { isValidMemberId, normalizeMemberIdCandidate } from './common.mjs'
import { formatScanSummary } from './scan.mjs'

function createLineReader(rl, output) {
  const iterator = rl[Symbol.asyncIterator]()
  return async (promptText, defaultAnswer = '') => {
    output.write(promptText)
    const next = await iterator.next()
    if (next.done) {
      throw new Error('输入流已提前结束（EOF），请重试或使用 --yes / --plan <file> --yes 非交互运行。')
    }
    const trimmed = String(next.value ?? '').trim()
    return trimmed === '' ? defaultAnswer : trimmed
  }
}

function resolveValidMembers(plan) {
  return plan.accounts.filter(a => a.action !== 'skip').map(a => a.newMemberId)
}

/**
 * Guide the operator through all decisions without mutating the filesystem.
 *
 * @returns `{ confirmed: boolean, plan }`
 */
export async function runInteractiveWizard({
  inventory,
  initialPlan,
  paths,
  input = process.stdin,
  output = process.stdout,
}) {
  const rl = readline.createInterface({ input, output })
  const ask = createLineReader(rl, output)
  const write = text => {
    output.write(`${text}\n`)
  }

  try {
    write('================ kaiwu 老版数据交互式离线迁移向导 ================')
    write(`源 DSH_HOME  : ${paths.sourceDshHome}`)
    write(`源 ~/.agents : ${paths.sourceAgentsHome ?? '(未提供)'}`)
    write(`冷备份目录   : ${paths.backupDir}`)
    write(`新实例目录   : ${paths.targetInstance} (老目录将全程保持只读不动)`)
    write('')
    write(formatScanSummary(inventory))
    write('')

    const plan = structuredClone(initialPlan)

    // Step 1: Account mapping & lowercasing / renaming
    write('【步骤 1/5】账号 ID 规范化确认：')
    for (let i = 0; i < plan.accounts.length; i += 1) {
      const acc = plan.accounts[i]
      write(`  ${i + 1}. 原=${acc.oldPrincipalId} (${acc.displayName}) [${acc.role}/${acc.status}] -> 新=${acc.newMemberId}`)
    }
    const needRename = plan.accounts.some(a => !isValidMemberId(a.newMemberId)) || inventory.collisions.length > 0
    if (needRename) {
      write('检测到账号存在大写冲突或非法字符，需要逐个确认目标 ID：')
    }
    const wantEditAccounts = needRename
      ? 'y'
      : (await ask('是否需要调整任何账号的新 ID 或跳过某账号？[y/N] ', 'n')).toLowerCase()

    if (wantEditAccounts === 'y' || wantEditAccounts === 'yes') {
      for (const acc of plan.accounts) {
        while (true) {
          const reply = await ask(
            `  原 ${acc.oldPrincipalId} (${acc.displayName}) -> 输入新 ID [回车保留 ${acc.newMemberId}，输入 skip 跳过]: `,
            acc.newMemberId,
          )
          if (reply.toLowerCase() === 'skip') {
            if (acc.role === 'owner') {
              write('  ! owner 账号不能跳过，请指定合法新 ID。')
              continue
            }
            acc.action = 'skip'
            break
          }
          const normalized = normalizeMemberIdCandidate(reply)
          if (!isValidMemberId(normalized)) {
            write('  ! 非法 ID：仅允许小写字母、数字和 . _ -，且须以字母或数字开头。')
            continue
          }
          const dup = plan.accounts.find(other => other !== acc && other.action !== 'skip' && other.newMemberId === normalized)
          if (dup) {
            write(`  ! 与 ${dup.oldPrincipalId} 的新 ID "${normalized}" 冲突，请换一个。`)
            continue
          }
          acc.action = 'migrate'
          acc.newMemberId = normalized
          break
        }
      }
    }

    // Step 2: Orphan assets
    const orphanKbs = inventory.knowledge.bases.filter(kb => !kb.ownerExists)
    const orphanSessionCount = inventory.sessions.orphans.length
    if (orphanKbs.length > 0 || orphanSessionCount > 0) {
      write('')
      write(`【步骤 2/5】检测到孤儿资产：知识库 ${orphanKbs.length} 个、历史会话 ${orphanSessionCount} 个（原创建者已不存在或无绑定）：`)
      for (const kb of orphanKbs) {
        write(`  - 孤儿知识库 ${kb.id} 《${kb.title}》 (原 owner=${kb.ownerPrincipalId}, 文档=${kb.docCount})`)
      }
      write('  1) 全部转归组织 owner（默认，推荐）')
      write('  2) 转给其他指定成员')
      write('  3) 全部跳过不迁移')
      const validMembers = resolveValidMembers(plan)
      while (true) {
        const choice = await ask('请选择孤儿资产归属 [1/2/3，默认 1]: ', '1')
        if (choice === '1') {
          plan.orphanOwner = 'owner'
          break
        }
        if (choice === '3') {
          plan.orphanOwner = 'skip'
          break
        }
        if (choice === '2') {
          const target = normalizeMemberIdCandidate(
            await ask(`请输入目标成员新 ID (${validMembers.join(', ')}): `, ''),
          )
          if (validMembers.includes(target)) {
            plan.orphanOwner = target
            break
          }
          write(`  ! 无效成员 ID，请从 ${validMembers.join(', ')} 中选择。`)
          continue
        }
        write('  ! 请输入 1、2 或 3。')
      }
    } else {
      write('')
      write('【步骤 2/5】未发现孤儿知识库或无绑定孤儿会话，跳过。')
    }

    // Step 3: Personal KBs (batch or per-KB interactive review)
    const activePersonalKbs = inventory.knowledge.bases.filter(kb => kb.status === 'active' && kb.scope === 'personal')
    if (activePersonalKbs.length > 0) {
      write('')
      write(`【步骤 3/5】共有 ${activePersonalKbs.length} 个旧版 scope="personal" 知识库：`)
      write('  （说明：新版 web 采用组织全员共享知识库，支持全员读写；私密库可降级归档至个人资料库与备份目录。）')
      for (const kb of activePersonalKbs) {
        const orphanTag = kb.ownerExists ? '' : ', 孤儿库'
        write(
          `  - ${kb.id} 《${kb.title}》 | 原创建者=${kb.ownerPrincipalId} | 文档=${kb.docCount} | 跨人授权=${kb.crossUserGrants.length}${orphanTag}`,
        )
      }
      write('  1) 全部并入新版组织共享知识库（默认；无授权者也会对全员可见）')
      write('  2) 仅将已有跨人授权的库并入共享区，纯个人库降级导出到创建者个人资料库')
      write('  3) 逐库逐个选择处理方式（共享 / 个人资料库备份 / 跳过）')
      while (true) {
        const choice = await ask('请选择个人知识库处理方式 [1/2/3，默认 1]: ', '1')
        if (choice === '1') {
          plan.privateKbMode = 'include-all'
          for (const kb of activePersonalKbs) {
            if (!kb.ownerExists && plan.orphanOwner === 'skip') plan.kbDecisions[kb.id] = { action: 'skip' }
            else plan.kbDecisions[kb.id] = { action: 'share' }
          }
          break
        }
        if (choice === '2') {
          plan.privateKbMode = 'shared-only'
          for (const kb of activePersonalKbs) {
            if (!kb.ownerExists && plan.orphanOwner === 'skip') plan.kbDecisions[kb.id] = { action: 'skip' }
            else plan.kbDecisions[kb.id] = kb.crossUserGrants.length > 0 ? { action: 'share' } : { action: 'personal-backup' }
          }
          break
        }
        if (choice === '3') {
          plan.privateKbMode = 'per-kb'
          for (const kb of activePersonalKbs) {
            while (true) {
              const ans = await ask(
                `  库《${kb.title}》(${kb.id}, 创建者=${kb.ownerPrincipalId}, 文档=${kb.docCount}, 跨人授权=${kb.crossUserGrants.length}) -> [1]并入共享 [2]转个人资料库备份 [3]跳过 (默认 1): `,
                '1',
              )
              if (ans === '1') {
                plan.kbDecisions[kb.id] = { action: 'share' }
                break
              }
              if (ans === '2') {
                plan.kbDecisions[kb.id] = { action: 'personal-backup' }
                break
              }
              if (ans === '3') {
                plan.kbDecisions[kb.id] = { action: 'skip' }
                break
              }
              write('  ! 请输入 1、2 或 3。')
            }
          }
          break
        }
        write('  ! 请输入 1、2 或 3。')
      }
    } else {
      write('')
      write('【步骤 3/5】未发现 active personal 知识库，跳过。')
    }

    // Step 4: Models, Embedding & Intranet switches
    write('')
    write('【步骤 4/5】模型端点、Embedding 与内网插件默认策略：')
    for (const [route, cfg] of Object.entries(inventory.models.providers ?? {})) {
      if (!cfg?.baseURL) continue
      const nextUrl = await ask(`  提供商 [${route}] baseURL [回车保留 ${cfg.baseURL}]: `, cfg.baseURL)
      if (nextUrl && nextUrl !== cfg.baseURL) plan.models.overrideBaseUrls[route] = nextUrl
    }
    if (inventory.models.embeddingEndpoint) {
      const nextEmbed = await ask(
        `  知识库 Embedding 端点 [回车保留 ${inventory.models.embeddingEndpoint}]: `,
        inventory.models.embeddingEndpoint,
      )
      plan.models.embeddingEndpoint = nextEmbed
    }
    const mineruAns = (await ask('是否默认禁用外网风险插件 dsh-mineru？（内网建议禁用，后续可在 /admin 重开）[Y/n] ', 'y')).toLowerCase()
    plan.models.disableDshMineru = mineruAns !== 'n' && mineruAns !== 'no'
    const tplAns = await ask(
      `老公文草稿默认转换模板 [1] gb9704（党政机关） [2] gddf-internal（省动防内部）(默认 ${plan.officialDocTemplate === 'gddf-internal' ? '2' : '1'}): `,
      plan.officialDocTemplate === 'gddf-internal' ? '2' : '1',
    )
    plan.officialDocTemplate = tplAns === '2' ? 'gddf-internal' : 'gb9704'

    // Step 5: Disclose known downgrades & unmigratable items before final [y/N]
    write('')
    write('【步骤 5/5】迁移前置告知与最终确认：')
    if (inventory.knowledge.missingOriginalDocs.length > 0) {
      write(`  ⚠️  ${inventory.knowledge.missingOriginalDocs.length} 篇知识库文档缺失 library/objects 原件，将保留索引文本与向量、置空原件下载路径（不会中止迁移）。`)
    }
    if (inventory.officialWriting.totalSessions > 0) {
      write(
        `  ℹ️  公文仅转换最新草稿与改写正文至结构化公文库（并附 .md 备份）；提纲(${inventory.officialWriting.droppedCount.outlines})/引用(${inventory.officialWriting.droppedCount.citations})/检查报告(${inventory.officialWriting.droppedCount.checkRecords}) 不迁移。`,
      )
    }
    if (inventory.retired.officeCount > 0 || inventory.retired.ocrResultsCount > 0) {
      write(`  ℹ️  已下线插件数据（office=${inventory.retired.officeCount}, ocr=${inventory.retired.ocrResultsCount}）将抢救导出为 .md 至成员工作区。`)
    }
    if (inventory.domains.suspiciousConnectors.length > 0) {
      write(`  ⚠️  存在 ${inventory.domains.suspiciousConnectors.length} 个 stdio 本地命令连接器，迁移后需在目标 Linux 容器内复核路径。`)
    }
    write('  ℹ️  老账号登录 session 与 ocr-mcp 令牌在新架构下作废，老用户首次访问需使用原账号+原密码重登（未激活账号将签发新一次性口令）。')
    write(`  ✅  老路径 ${paths.sourceDshHome} 将始终保持只读不动；所有产出写入 ${paths.backupDir} 与 ${paths.targetInstance}。`)
    write('')

    const confirm = (await ask('确认按以上决策执行冷备份并开始迁移吗？[y/N] ', 'n')).toLowerCase()
    return {
      confirmed: confirm === 'y' || confirm === 'yes',
      plan,
    }
  } finally {
    rl.close()
  }
}
