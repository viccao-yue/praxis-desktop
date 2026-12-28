/**
 * The bundle composition a Web member host boots.
 *
 * One composition is shared with Desktop (`profiles/shared/composition.json`), so
 * "what a member has" and "what the Desktop app has" is one list with one meaning.
 * The shell contributes no features of its own; it only decides what it excludes.
 *
 * A member profile carries no dependencies of its own. The official resolver reads
 * `dsh.profile.bundles`, resolves each name from the installation anchor first and
 * from the profile second, so an installation that contains the whole composition
 * serves every member at zero per-member cost.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Repository root, from `apps/web/src`. */
export const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../..')
/** Where the shell installs its front door by default. */
export const WEB_INSTALLATION = join(REPOSITORY_ROOT, 'apps', 'desktop', 'build', 'workdsh-runtime', 'profiles', 'kaiwu')

const fail = message => {
  throw new Error(`web/composition: ${message}`)
}

const listOf = (value, field) => {
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string' || entry === '')) {
    fail(`${field} must be a list of package names`)
  }
  return [...value]
}

const optionalListOf = (value, field) => (value === undefined ? [] : listOf(value, field))

const parseFeaturePacks = raw => {
  if (raw === undefined) return {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('optionalFeaturePacks must be an object')
  }
  const packs = {}
  for (const [id, entry] of Object.entries(raw)) {
    if (!id || entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      fail(`optionalFeaturePacks.${id} must be an object`)
    }
    const title = typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : id
    const description = typeof entry.description === 'string' ? entry.description.trim() : ''
    const defaultEnabled = entry.defaultEnabled === true
    const tags = optionalListOf(entry.tags, `optionalFeaturePacks.${id}.tags`)
    const skills = optionalListOf(entry.skills, `optionalFeaturePacks.${id}.skills`)
    const experts = optionalListOf(entry.experts, `optionalFeaturePacks.${id}.experts`)
    packs[id] = Object.freeze({
      id,
      title,
      description,
      defaultEnabled,
      tags: Object.freeze(tags),
      skills: Object.freeze(skills),
      experts: Object.freeze(experts),
    })
  }
  return packs
}

/** Human-readable Chinese metadata for administrator-switchable bundles in `/admin`. */
export const BUNDLE_METADATA = Object.freeze({
  'workdsh-plugin-experts': Object.freeze({
    title: '数字员工与编队',
    description: '自定义数字员工角色、方法论、召唤入口与多智能体编队协同。',
    category: 'product',
    tags: Object.freeze(['可选产品能力']),
  }),
  'workdsh-plugin-workbenches': Object.freeze({
    title: '应用工作台框架',
    description: '用于开发、离线导入与运行定制业务工作台的平台底座。',
    category: 'product',
    tags: Object.freeze(['可选产品能力', '较重']),
  }),
  '@cocofhu/skillhub': Object.freeze({
    title: 'SkillHub 在线技能广场',
    description: '在对话中联网搜索、安装与管理 SkillHub 社区技能。',
    category: 'community',
    tags: Object.freeze(['需外网']),
  }),
  dshmarket: Object.freeze({
    title: 'DSH 社区插件市场',
    description: '可视化浏览、搜索并一键安装社区第三方 DSH 插件。',
    category: 'community',
    tags: Object.freeze(['需外网']),
  }),
  'dsh-better-sidebar': Object.freeze({
    title: '增强右侧栏',
    description: '按会话独立展示工作区文件树、文档预览与代码编辑侧栏。',
    category: 'community',
    tags: Object.freeze(['本地运行']),
  }),
  '@xmanrui/dsh-im': Object.freeze({
    title: 'IM 机器人接入',
    description: '将企微、飞书、钉钉、微信、QQ 等 IM 及邮件接入工作台。',
    category: 'community',
    tags: Object.freeze(['需外网']),
  }),
  'dsh-mnemon': Object.freeze({
    title: '长期记忆系统',
    description: '跨会话分层记忆与自动回忆，支持在设置中微调策略。',
    category: 'community',
    tags: Object.freeze(['本地运行']),
  }),
  'dsh-remotion': Object.freeze({
    title: 'Remotion 视频生成',
    description: '基于 React 编排与渲染演示视频的创作技能。',
    category: 'community',
    tags: Object.freeze(['需外网', '生视频']),
  }),
  'dsh-comfyui': Object.freeze({
    title: 'ComfyUI 图像工作流',
    description: '驱动本地或远端 ComfyUI 服务生成图片与管理工作流。',
    category: 'community',
    tags: Object.freeze(['需外部服务']),
  }),
  '@bittersmilezzz/dsh-asr-voice': Object.freeze({
    title: '语音输入与语音对话',
    description: '在输入框提供麦克风语音转写与实时语音对话能力。',
    category: 'community',
    tags: Object.freeze(['需外网/HTTPS']),
  }),
  'dsh-free-search': Object.freeze({
    title: '联网多引擎搜索',
    description: '接入 Bing、DuckDuckGo、Baidu、SearXNG 等联网搜索引擎。',
    category: 'community',
    tags: Object.freeze(['需外网']),
  }),
  'dsh-context': Object.freeze({
    title: '上下文消耗洞察',
    description: '查看每轮上下文 Token 构成与演化曲线（折叠在次级标签栏内）。',
    category: 'community',
    tags: Object.freeze(['本地运行']),
  }),
  'dsh-connect-workbuddy': Object.freeze({
    title: 'WorkBuddy 模型桥接',
    description: '复用本机登录的 WorkBuddy 客户端模型目录与积分概览。',
    category: 'community',
    tags: Object.freeze(['需外网', '本机桥接']),
  }),
  'dsh-session-cleaner': Object.freeze({
    title: '会话回收站',
    description: '支持将历史会话与子代理树原子移入回收站、搜索恢复或彻底清理。',
    category: 'community',
    tags: Object.freeze(['本地运行']),
  }),
})

/**
 * Read and validate the shared composition.
 *
 * @param root - repository root; defaults to this shell's own checkout.
 */
export function readComposition(root = REPOSITORY_ROOT) {
  const file = join(root, 'profiles', 'shared', 'composition.json')
  let document
  try {
    document = JSON.parse(readFileSync(file, 'utf8'))
  } catch (cause) {
    fail(`cannot read the shared composition at ${file}: ${cause.message}`)
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) fail('the shared composition must be an object')
  if (document.schemaVersion !== 1) fail(`unsupported schemaVersion ${String(document.schemaVersion)}`)
  if (typeof document.dshVersion !== 'string' || document.dshVersion === '') fail('dshVersion must be a version string')
  const catalog = document.catalogPackages
  if (catalog === null || typeof catalog !== 'object' || Array.isArray(catalog)) fail('catalogPackages must be an object')
  for (const [name, version] of Object.entries(catalog)) {
    if (typeof version !== 'string' || version === '') fail(`catalog package ${name} needs an exact version`)
  }
  const specs = document.catalogInstallSpecs ?? {}
  if (specs === null || typeof specs !== 'object' || Array.isArray(specs)) fail('catalogInstallSpecs must be an object')
  for (const [name, spec] of Object.entries(specs)) {
    if (typeof spec !== 'string' || spec === '') fail(`catalog install spec ${name} must be a non-empty string`)
    if (!(name in catalog)) fail(`catalog install spec ${name} names a package outside catalogPackages`)
  }
  const officialBundles = listOf(document.officialBundles, 'officialBundles')
  const productBundles = listOf(document.productBundles, 'productBundles')
  const extraBundles = listOf(document.extraBundles, 'extraBundles')
  const desktopOnlyBundles = listOf(document.desktopOnlyBundles, 'desktopOnlyBundles')
  const allMemberBundles = [...officialBundles, ...productBundles, ...Object.keys(catalog), ...extraBundles]
  const optionalBundles = document.optionalBundles === undefined
    ? Object.keys(catalog)
    : listOf(document.optionalBundles, 'optionalBundles')
  for (const name of optionalBundles) {
    if (!allMemberBundles.includes(name)) fail(`optionalBundles entry ${name} is not in memberBundles`)
    if (officialBundles.includes(name)) fail(`optionalBundles entry ${name} cannot include an official bundle`)
  }
  const defaultDisabledBundles = optionalListOf(document.defaultDisabledBundles, 'defaultDisabledBundles')
  for (const name of defaultDisabledBundles) {
    if (!optionalBundles.includes(name)) fail(`defaultDisabledBundles entry ${name} must be listed in optionalBundles`)
  }
  const retiredBundles = optionalListOf(document.retiredBundles, 'retiredBundles')
  for (const name of retiredBundles) {
    if (allMemberBundles.includes(name)) fail(`retiredBundles entry ${name} must not still be in memberBundles`)
  }
  const optionalFeaturePacks = parseFeaturePacks(document.optionalFeaturePacks)
  return {
    dshVersion: document.dshVersion,
    officialBundles,
    productBundles,
    catalogPackages: { ...catalog },
    catalogInstallSpecs: { ...specs },
    extraBundles,
    desktopOnlyBundles,
    optionalBundles,
    defaultDisabledBundles,
    retiredBundles,
    optionalFeaturePacks,
  }
}

/**
 * The ordered bundle list shipped in the shared installation for Web member hosts.
 *
 * Same order as the Desktop installation so both shells build the same patch chain;
 * only `desktopOnlyBundles` are dropped.
 */
export function memberBundles(composition) {
  return [
    ...composition.officialBundles,
    ...composition.productBundles,
    ...Object.keys(composition.catalogPackages),
    ...composition.extraBundles,
  ]
}

/** The composition this deployment runs, read once from the checked-in file. */
export const COMPOSITION = Object.freeze(readComposition())

/** Every bundle shipped for Web member hosts (before applying defaults/overrides). */
export const MEMBER_BUNDLES = Object.freeze(memberBundles(COMPOSITION))

/** Switchable bundles an administrator may toggle in `/admin`. */
export const OPTIONAL_BUNDLES = Object.freeze([...COMPOSITION.optionalBundles])

/** Switchable bundles disabled by default out of the box (B8-002). */
export const DEFAULT_DISABLED_BUNDLES = Object.freeze([...COMPOSITION.defaultDisabledBundles])

/** Bundles permanently retired from the product (B8-001). */
export const RETIRED_BUNDLES = Object.freeze([...COMPOSITION.retiredBundles])

/** Optional built-in skill & expert preset packs (B8-003). */
export const OPTIONAL_FEATURE_PACKS = Object.freeze({ ...COMPOSITION.optionalFeaturePacks })
