/**
 * Declarative `migration-plan.json` construction and validation.
 * Shared between interactive TTY wizard decisions and `--plan <file> --yes` replay.
 */
import { readFileSync } from 'node:fs'
import { isRecord, isValidMemberId, normalizeMemberIdCandidate, writeJsonAtomic } from './common.mjs'

export const PLAN_VERSION = 1

export function parseAccountsMapFile(filePath) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'))
  if (!isRecord(raw)) throw new Error(`--accounts-map 文件必须是 JSON 对象：${filePath}`)
  return raw
}

/**
 * Derive a complete, reviewable migration plan from read-only inventory + CLI overrides.
 */
export function buildDefaultPlan(inventory, overrides = {}) {
  const accountOverrideMap = isRecord(overrides.accountsMap) ? overrides.accountsMap : {}
  const accounts = inventory.accounts.map(acc => {
    const mapped = typeof accountOverrideMap[acc.principalId] === 'string'
      ? normalizeMemberIdCandidate(accountOverrideMap[acc.principalId])
      : acc.suggestedId
    return {
      oldPrincipalId: acc.principalId,
      newMemberId: mapped,
      displayName: acc.displayName,
      role: acc.role,
      status: acc.status,
      mustChangeSecret: acc.mustChangeSecret,
      action: 'migrate',
      otpDays: overrides.otpDays ?? 30,
    }
  })

  const orphanOwner = overrides.orphanOwner ?? 'owner'
  const privateKbMode = overrides.privateKbMode ?? 'include-all'
  const kbDecisions = {}
  for (const kb of inventory.knowledge.bases) {
    if (kb.status !== 'active') {
      kbDecisions[kb.id] = { action: 'share' } // Archived KBs stay in shared KB store as archived unless skipped.
      continue
    }
    if (!kb.ownerExists && orphanOwner === 'skip') {
      kbDecisions[kb.id] = { action: 'skip' }
      continue
    }
    const isPersonalOnly = kb.scope === 'personal' && kb.crossUserGrants.length === 0
    if (privateKbMode === 'shared-only' && isPersonalOnly) {
      kbDecisions[kb.id] = { action: 'personal-backup' }
    } else {
      kbDecisions[kb.id] = { action: 'share' }
    }
  }

  const disableDshMineru = overrides.disableDshMineru ?? true
  const workspaceDirsToImport = inventory.sessions.workspaceDirs
    .filter(ws => ws.exists && ws.entryCount > 0 && ws.path !== '/' && !/^\/(bin|boot|dev|etc|lib|proc|root|sbin|sys|usr|var)\b/.test(ws.path))
    .map(ws => ({ sourcePath: ws.path, title: ws.title, targetMember: 'owner', include: true }))

  return {
    version: PLAN_VERSION,
    organizationId: inventory.organizationId,
    accounts,
    orphanOwner,
    privateKbMode,
    kbDecisions,
    models: {
      overrideBaseUrls: { ...(overrides.overrideBaseUrls ?? {}) },
      embeddingEndpoint: overrides.embeddingEndpoint ?? inventory.models.embeddingEndpoint ?? '',
      embeddingModel: overrides.embeddingModel ?? inventory.models.embeddingModel ?? '',
      disableDshMineru,
    },
    officialDocTemplate: overrides.officialDocTemplate ?? 'gb9704',
    workspaceDirsToImport,
  }
}

export function validatePlan(plan, inventory) {
  if (!isRecord(plan) || plan.version !== PLAN_VERSION) {
    throw new Error(`migration-plan.json 版本无效，期望 version=${PLAN_VERSION}`)
  }
  if (!Array.isArray(plan.accounts) || plan.accounts.length === 0) {
    throw new Error('迁移计划至少需要 1 个账号')
  }
  const seenIds = new Set()
  let activeOwnerCount = 0
  for (const acc of plan.accounts) {
    if (acc.action === 'skip') continue
    const id = normalizeMemberIdCandidate(acc.newMemberId)
    if (!isValidMemberId(id)) {
      throw new Error(`账号 "${acc.oldPrincipalId}" 的目标 ID "${acc.newMemberId}" 不符合小写 ASCII 规范（^[a-z0-9][a-z0-9._-]*$），请改名后重试。`)
    }
    if (seenIds.has(id)) {
      throw new Error(`账号映射存在冲突：多个源账号映射到同一目标 ID "${id}"，请在交互向导或 --accounts-map 中调整。`)
    }
    seenIds.add(id)
    if (acc.role === 'owner' && acc.status === 'active') activeOwnerCount += 1
  }
  if (activeOwnerCount !== 1) {
    throw new Error(`组织必须有且仅有 1 个 active owner，当前计划检测到 ${activeOwnerCount} 个。`)
  }
  if (!['gb9704', 'gddf-internal'].includes(plan.officialDocTemplate ?? 'gb9704')) {
    throw new Error(`不支持的公文默认模板：${plan.officialDocTemplate}`)
  }
  if (plan.orphanOwner !== 'owner' && plan.orphanOwner !== 'skip' && !seenIds.has(normalizeMemberIdCandidate(plan.orphanOwner))) {
    throw new Error(`--orphan-owner 指定的目标成员 "${plan.orphanOwner}" 不在已迁移成员中。`)
  }
  for (const kb of inventory?.knowledge?.bases ?? []) {
    const decision = plan.kbDecisions?.[kb.id]
    if (decision && !['share', 'personal-backup', 'skip'].includes(decision.action)) {
      throw new Error(`知识库 ${kb.id} 决策无效：${JSON.stringify(decision.action)}`)
    }
  }
  return plan
}

export function savePlanFile(filePath, plan) {
  writeJsonAtomic(filePath, plan)
  return filePath
}

export function loadPlanFile(filePath, inventory) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'))
  return validatePlan(raw, inventory)
}
