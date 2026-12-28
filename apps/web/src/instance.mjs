/**
 * One praxis Web instance is one organization.
 *
 * The isolation unit is "a process plus a `DSH_HOME`", so the instance owns:
 *
 *   <root>/instance.json      the roster: members, roles, states, the owner
 *   <root>/models.yml         the organization's model policy
 *   <root>/credentials.yaml   the organization's credential store (one copy)
 *   <root>/audit.jsonl        what administrators did to the organization
 *   <root>/profile/           the one profile every member host boots (shared)
 *   <root>/members/<id>/home  that member's whole Host home
 *   <root>/logs/<id>.log      that member host's own output
 *
 * Two layers, and the difference between them is the whole design:
 *
 *   - the **shared profile** holds everything the organization is (bundle list,
 *     plugin enable/disable, plugin config, MCP servers, theme and locale). Any
 *     member may write it through the official surfaces — plugin page, plugin
 *     market, settings — and everyone sees one composition, because there is
 *     exactly one profile. It is written once and then owned by those surfaces;
 *     the front door only reconciles the base bundle list into it.
 *   - the **door layer** is one patch per member, written into that member's home
 *     before launch and applied *above* the shared profile. It carries what no
 *     member may set for themselves: the member's identity, this member's
 *     workspace root, the organization's credential store and model policy, the
 *     panels the organization closes, and the product defaults. The front door
 *     rewrites it on every boot, so a member editing their own copy changes
 *     nothing beyond the process they already own.
 *
 * Sessions, files, attachments, storage and skills stay in each member's home;
 * the profile never holds them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  ENTRY_FILE,
  PATCH_FILE,
  credentialsPatchRow,
  instanceFilesOf,
  modelPatchRows,
  readModelPolicy,
  readProfileManifest,
  seedProfileDefaults,
  writeProfileEntryFile,
  writeProfileManifest,
  writeProfilePatch,
} from 'workdsh-instance'
import { assertMemberId, findMember, readRoster } from './roster.mjs'
import {
  BUNDLE_METADATA,
  COMPOSITION,
  DEFAULT_DISABLED_BUNDLES,
  MEMBER_BUNDLES,
  OPTIONAL_BUNDLES,
  OPTIONAL_FEATURE_PACKS,
  REPOSITORY_ROOT,
  RETIRED_BUNDLES,
} from './composition.mjs'
import {
  memberNeedsWorkspacePathRepair,
  repairMemberWorkspacePaths,
} from '../../../scripts/migration/repair-workspace-paths.mjs'

export { assertMemberId }
/** All bundles shipped for Web member hosts (before defaults/overrides). */
export { MEMBER_BUNDLES, DEFAULT_DISABLED_BUNDLES, RETIRED_BUNDLES, OPTIONAL_FEATURE_PACKS }
/** Profile name the loader reports for the shared profile. */
export const PROFILE_NAME = 'web'

/**
 * The one profile directory every member host boots.
 *
 * Not per member: plugins and their configuration belong to the organization, and a
 * profile is the only place DSH's plugin manager writes. One profile therefore means
 * one composition for everybody — and one lock, so two members installing at the same
 * time queue instead of racing.
 */
export const sharedProfileOf = layout => join(layout.root, 'profile')

/** The door patch one member host applies above the shared profile. */
export const doorLayerOf = (layout, memberId) =>
  join(layout.memberHome(assertMemberId(memberId)), '.praxis-host', 'door.patch.yml')

/**
 * What the shared profile's own patch file starts as.
 *
 * `[]` and not a prose header: the loader parses this file as a patch operation list,
 * and an empty list is the one spelling that cannot be misread. Everything else in it
 * is written by the official surfaces (plugin page, plugin market, settings).
 */
const SHARED_PROFILE_PATCH = `# The organization's shared patch layer. Written by the official plugin page, the
# plugin market and the settings forms — one composition for every member host.
# The front door does not rewrite this file: doing so once erased every setting,
# plugin toggle and MCP server a member had saved.
[]

`

/**
 * Product default patch rows, shared with the Desktop installation.
 *
 * These live in `profiles/shared/praxis-defaults/` because both shells project the
 * same product defaults: Desktop concatenates them into its installation patch
 * chain, Web projects them into every member's door layer.
 */
export const SHARED_DEFAULTS_DIRECTORY = join(REPOSITORY_ROOT, 'profiles', 'shared', 'praxis-defaults')
/** The defaults, in the order Desktop applies them. */
export const SHARED_DEFAULT_FILES = Object.freeze([
  'praxis-default-sidebar.patch.yml',
  'praxis-default-preset.patch.yml',
  'praxis-default-permission.patch.yml',
  'praxis-default-context.patch.yml',
])

/**
 * Product defaults seeded once into the shared profile instead of forced by the door.
 *
 * The files above are re-applied on every boot, which is the right shape for rows the
 * organization owns and no member may change. The Memory System is not one of those: a
 * member is expected to tune it in Settings. So its rows are written into the shared
 * profile's own patch — the same thing Desktop does to a Home — and from then on the
 * file belongs to the members who edit it: once a row of the default is present, the
 * seed leaves the layer alone.
 */
export const SEEDED_DEFAULT_FILES = Object.freeze([
  'praxis-default-mnemon.patch.yml',
  'praxis-default-chat.patch.yml',
])

/** Read one shared default patch, refusing a missing file rather than silently dropping it. */
function sharedDefault(file) {
  try {
    return readFileSync(join(SHARED_DEFAULTS_DIRECTORY, file), 'utf8').trim()
  } catch (cause) {
    throw new Error(`instance: shared product default ${file} is unreadable: ${cause.message}`)
  }
}

/**
 * The bundles an organization administrator may switch on or off (B8-002).
 *
 * Includes optional product features (e.g. `workdsh-plugin-experts`,
 * `workdsh-plugin-workbenches`) and all community catalog packages; official DSH
 * core and mandatory kaiwu product bundles remain always-on.
 */
export const SWITCHABLE_BUNDLES = Object.freeze([...OPTIONAL_BUNDLES])

/**
 * Merge legacy `disabledBundles` and tri-state `bundleOverrides` into one map.
 * Explicit `bundleOverrides` always wins over legacy `disabledBundles`.
 */
export function effectiveBundleOverrides(roster) {
  const map = {}
  for (const name of roster?.disabledBundles ?? []) map[name] = 'disabled'
  for (const [name, state] of Object.entries(roster?.bundleOverrides ?? {})) map[name] = state
  return map
}

/** Whether a bundle is enabled under tri-state rules: explicit override > factory default. */
export function isBundleEnabled(roster, name) {
  if (!MEMBER_BUNDLES.includes(name)) return false
  if (!SWITCHABLE_BUNDLES.includes(name)) return true
  const overrides = effectiveBundleOverrides(roster)
  if (overrides[name] === 'enabled') return true
  if (overrides[name] === 'disabled') return false
  return !DEFAULT_DISABLED_BUNDLES.includes(name)
}

/**
 * The bundle list one member host boots right now.
 *
 * Explicit administrator overrides always take precedence over `defaultDisabledBundles`,
 * while untouched entries automatically track the image's factory defaults across upgrades.
 */
export function instanceBundles(layout) {
  const roster = readRoster(layout)
  return MEMBER_BUNDLES.filter(name => isBundleEnabled(roster, name))
}

/** Evaluate every optional built-in skill / expert preset pack (B8-003). */
export function effectiveFeaturePacks(roster) {
  const overrides = roster?.featureOverrides ?? {}
  return Object.values(OPTIONAL_FEATURE_PACKS).map(pack => {
    const override = overrides[pack.id] ?? null
    const enabled = override === 'enabled' ? true : override === 'disabled' ? false : pack.defaultEnabled === true
    return {
      id: pack.id,
      title: pack.title,
      description: pack.description,
      tags: [...pack.tags],
      skills: [...pack.skills],
      experts: [...pack.experts],
      defaultEnabled: pack.defaultEnabled === true,
      enabled,
      override,
      source: override !== null ? 'override' : 'default',
    }
  })
}

/** Sorted list of optional built-in skill names currently enabled for this instance. */
export function enabledOptionalSkills(layout) {
  const skills = new Set()
  for (const pack of effectiveFeaturePacks(readRoster(layout))) {
    if (!pack.enabled) continue
    for (const skill of pack.skills) skills.add(skill)
  }
  return [...skills].sort()
}

/** Sorted list of optional built-in default expert ids currently enabled for this instance. */
export function enabledOptionalExperts(layout) {
  const experts = new Set()
  for (const pack of effectiveFeaturePacks(readRoster(layout))) {
    if (!pack.enabled) continue
    for (const expertId of pack.experts) experts.add(expertId)
  }
  return [...experts].sort()
}

/** What the deployment provides, what is default-off, and what the admin overrode. */
export function capabilityReport(layout) {
  const roster = readRoster(layout)
  const overrides = effectiveBundleOverrides(roster)
  const live = MEMBER_BUNDLES.filter(name => isBundleEnabled(roster, name))
  const recorded = roster.capabilities?.bundles
  const retiredSet = new Set(RETIRED_BUNDLES)
  const defaultDisabledSet = new Set(DEFAULT_DISABLED_BUNDLES)
  const bundles = SWITCHABLE_BUNDLES.map(name => {
    const meta = BUNDLE_METADATA[name] ?? {
      title: name,
      description: '',
      category: COMPOSITION.productBundles.includes(name) ? 'product' : 'community',
      tags: [],
    }
    const defaultEnabled = !defaultDisabledSet.has(name)
    const override = overrides[name] ?? null
    const enabled = override === 'enabled' ? true : override === 'disabled' ? false : defaultEnabled
    return {
      name,
      title: meta.title,
      description: meta.description,
      category: meta.category,
      tags: [...meta.tags],
      defaultEnabled,
      enabled,
      override,
      source: override !== null ? 'override' : 'default',
    }
  })
  const featurePacks = effectiveFeaturePacks(roster)
  const ignored = Object.keys(overrides).filter(name => !SWITCHABLE_BUNDLES.includes(name) && !retiredSet.has(name))
  return {
    recorded: roster.capabilities ?? null,
    effective: { dshVersion: COMPOSITION.dshVersion, bundles: live },
    // What an administrator may switch on/off, so a client never has to hard-code it.
    switchable: [...SWITCHABLE_BUNDLES],
    defaultDisabled: [...DEFAULT_DISABLED_BUNDLES],
    retired: [...RETIRED_BUNDLES],
    bundleOverrides: Object.fromEntries(
      Object.entries(overrides).filter(([name]) => SWITCHABLE_BUNDLES.includes(name)),
    ),
    featureOverrides: { ...(roster.featureOverrides ?? {}) },
    bundles,
    featurePacks,
    totalShippedBundles: MEMBER_BUNDLES.length,
    mandatoryBundles: MEMBER_BUNDLES.filter(name => !SWITCHABLE_BUNDLES.includes(name)),
    // Names that were asked for but are neither switchable nor retired: a typo, or a
    // mandatory feature somebody tried to remove. Stay visible instead of silent.
    ignored,
    // Retired bundles dropped across upgrades are pruned automatically and do not count as drift.
    drift: recorded === undefined ? [] : recorded.filter(name => !live.includes(name) && !retiredSet.has(name)),
  }
}

/**
 * Loader entries that are not part of *any* Web member's process.
 *
 * The organization's model configuration lives in the admin console, not in a DSH
 * settings page: one Host carries one provider set, and in a shared profile that set
 * is the organization's. The model settings page is therefore absent from every
 * member host, and the door layer also outranks anything a member writes into the
 * shared profile about providers.
 *
 * The plugin manager and the plugin settings page are deliberately **not** here:
 * installing, removing, enabling and configuring plugins is something every member
 * may do, through DSH's own surfaces (`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`).
 *
 * `open-in-app` is closed for the same reason the workspace picker is: it hands a
 * path to the operating system's own applications, and this Host runs on a
 * server. "Open in VS Code" about a file the member cannot see is a dead end.
 *
 * `directory-picker` is closed because a member has exactly one workspace and the
 * door refuses `workspace/create` (see `policy.mjs`); its `browse` backend would
 * otherwise list this server's file system for no legal purpose.
 */
export const ORGANIZATION_DISABLED_ENTRIES = Object.freeze([
  'ui-settings-models',
  'open-in-app',
  'ui-open-in-app',
  'directory-picker',
])

/**
 * Loader entries a plain member's profile also disables.
 *
 * The front door already refuses these namespaces, so this is not the lock — it is
 * the reason a member never meets it. Leaving the entries in place would mean an
 * official panel that boots, calls a refused endpoint and paints an error; turning
 * them off means the panel is simply not part of that process.
 */
export const MEMBER_DISABLED_ENTRIES = Object.freeze([
  'cordis-host-runner',
  'cordis-client-runner',
  'cordis-inspect-providers',
  'ui-cordis',
  'ui-settings-account',
  'ui-account-notifications',
])

/** Paths of one instance. */
export function instanceLayout(root) {
  const instanceRoot = resolve(root)
  const files = instanceFilesOf(instanceRoot)
  const memberRoot = memberId => join(instanceRoot, 'members', assertMemberId(memberId))
  return {
    root: instanceRoot,
    rosterFile: join(instanceRoot, 'instance.json'),
    modelsFile: files.models,
    credentialsFile: files.credentials,
    ocrFile: files.ocr,
    auditFile: join(instanceRoot, 'audit.jsonl'),
    memberRoot,
    memberHome: memberId => join(memberRoot(memberId), 'home'),
    memberLog: memberId => join(instanceRoot, 'logs', `${assertMemberId(memberId)}.log`),
    memberDocuments: memberId => join(memberRoot(memberId), 'home', 'documents'),
    /** Instance-wide knowledge store; kept for M6->M7 migrator compatibility. */
    sharedKnowledge: join(instanceRoot, 'shared', 'knowledge'),
    /** Instance-wide unified M7 `team` asset space root (B5-001). */
    sharedAssets: join(instanceRoot, 'shared', 'assets'),
    /** Instance-wide sha256 immutable derived cache root (shared across members, write-once atomic rename). */
    assetsCache: join(instanceRoot, 'shared', 'assets-cache'),
  }
}

/**
 * The role this member holds right now.
 *
 * An id that is not in the roster still gets a profile when something asks for one,
 * so the lookup falls back to the least privileged role: a missing role must never
 * widen what a process carries.
 */
export function roleOf(layout, memberId) {
  return findMember(readRoster(layout), memberId)?.role ?? 'member'
}

/**
 * The door layer one member host applies above the shared profile.
 *
 * This is everything no member may decide for themselves: identity, the one
 * credential store, this member's workspace root, the organization's model policy,
 * the panels the organization closes, and the product defaults. It is handed to the
 * loader as a `--patch` overlay, which the loader applies *after* the profile's own
 * patch file — so a member writing `llm`, an identity row or a re-enabled panel into
 * the shared profile cannot override what is written here.
 *
 * The model policy is emitted as loader rows because that is the same representation
 * the official settings service persists into when someone edits a live form — one
 * meaning, two writers, no translation layer to get wrong.
 *
 * @param layout - from `instanceLayout`.
 * @param memberId - the member.
 * @param policy - a normalized model policy (`readModelPolicy`).
 * @param role - the member's role; decides whether the developer surfaces exist in
 *   this process at all.
 */
export function doorPatch(layout, memberId, policy, role = 'member') {
  const roster = readRoster(layout)
  const rows = [
    '# This member host is one member of one team organization. The organization owns',
    '# the identity; the Home only reports it. Desktop writes the same rows from its',
    '# installation patch file; the values differ because the shells differ.',
    '- insert:',
    '    - id: workdsh-identity-local',
    '      name: workdsh-provider-identity-local',
    '      config:',
    `        principalId: ${JSON.stringify(memberId)}`,
    `        organizationId: ${JSON.stringify(roster.id)}`,
    `        organizationName: ${JSON.stringify(roster.id)}`,
    `        role: ${JSON.stringify(role)}`,
    "        organizationKind: 'team'",
    '# Governance stack. experts, projects, library, connectors and workbenches hard-inject',
    '# these services, so a member host without them boots with those plugins merely',
    '# pending — present in the composition and absent from the product.',
    '#',
    '# This process IS one member, so its Sessions may be bound to that member as owner;',
    '# without `autoBindFixedMemberSessions` every tool call is denied (access/runtime-unbound).',
    '- insert:',
    '    - id: workdsh-audit',
    '      name: workdsh-plugin-audit',
    '    - id: workdsh-access',
    '      name: workdsh-plugin-access',
    '    - id: workdsh-session-access',
    '      name: workdsh-plugin-access/session',
    '      config:',
    '        autoBindFixedMemberSessions: true',
    '    - id: workdsh-tool-access',
    '      name: workdsh-plugin-access/tool',
    '      config:',
    '        autoBindPersonalSessions: true',
    '        autoBindFixedMemberSessions: true',
    '# The 开物Praxis shell: product title and favicon, the sidebar brand lockup, shell',
    '# appearance and the shared client components. Desktop mounts this same row; it is',
    '# the package whose client half makes a member page look like the product.',
    '- insert:',
    '    - id: workdsh-installation-probe',
    '      name: workdsh-bundle',
    '      config:',
    '        frontDoor: true',
    '',
    '# The organization owns the credential store; every member host reads it.',
    credentialsPatchRow(layout.credentialsFile).trimEnd(),
    '',
    '# Shared asset space & derived cache roots are passed via WORKDSH_ASSETS_SHARED_ROOT / WORKDSH_ASSETS_CACHE_ROOT in supervisor env',
    '# (do not set them in door.patch.yml, as applyPatches shallow-replaces plugin config blocks).',
    '# Keep the first-use Workspace inside this member home.',
    '- id: workspace-controller',
    "  name: '@deepseek-ai/dsh-api-workspace-controller'",
    '  config:',
    `    documentsDirectory: ${JSON.stringify(layout.memberDocuments(memberId))}`,
    '',
  ]
  const models = modelPatchRows(policy).trimEnd()
  if (models) rows.push('# Organization model policy: one projection, every member host.', models, '')
  rows.push('# Panels whose configuration belongs to the admin console, not to DSH.')
  for (const entry of ORGANIZATION_DISABLED_ENTRIES) rows.push(`- id: ${entry}`, '  disabled: true')
  rows.push('')
  rows.push('# Product defaults: the same rows the Desktop installation carries.')
  for (const file of SHARED_DEFAULT_FILES) rows.push(`# ${file}`, sharedDefault(file), '')
  if (role === 'member') {
    rows.push('# Surfaces the organization keeps to itself: absent, not disabled.')
    for (const entry of MEMBER_DISABLED_ENTRIES) rows.push(`- id: ${entry}`, '  disabled: true')
    rows.push('')
  }
  return rows.join('\n')
}

/**
 * The door layer this member would get right now.
 *
 * Pure: nothing is written, so the supervisor can hash it to decide whether a
 * running host is still current without touching the filesystem.
 */
export function doorComposition(layout, memberId) {
  return doorPatch(layout, memberId, readModelPolicy(layout.modelsFile), roleOf(layout, memberId))
}

/**
 * Create or reconcile the one profile every member host boots.
 *
 * Two writers, and they own different fields:
 *
 *   - the front door owns the **base** bundle list, because switching a catalog
 *     bundle off in `/admin` is a deployment decision;
 *   - the official surfaces own everything else in the profile — the bundles a
 *     member installed, their dependencies, the lockfile, and the patch file.
 *
 * So this reconciles rather than overwrites: base bundles follow the roster,
 * bundles the roster does not know about are kept, the patch file is only created
 * when it is missing. Rewriting the patch here would erase every plugin toggle,
 * every plugin config form and every MCP server a member ever saved — which is
 * exactly what the per-member materializer used to do on every boot.
 *
 * The one addition is `SEEDED_DEFAULT_FILES`: rows a member is meant to own are added
 * to that patch once (an existing instance picks them up too), and never again once the
 * layer names them. That is how the Memory System starts configured instead of at the
 * plugin's factory state without also being something a member cannot change.
 *
 * @param layout - from `instanceLayout`.
 * @returns the shared profile directory.
 */
export function ensureSharedProfile(layout) {
  const directory = sharedProfileOf(layout)
  mkdirSync(directory, { recursive: true })
  const existing = readProfileManifest(directory)
  const base = instanceBundles(layout)
  if (existing === undefined) {
    writeProfileEntryFile(directory)
    writeProfileManifest(directory, { name: `dsh-profile-${PROFILE_NAME}`, bundles: base })
    writeProfilePatch(directory, SHARED_PROFILE_PATCH)
  } else {
    // Keep what members installed: a bundle outside our managed and retired lists is
    // theirs, not a typo to be pruned; retired product/catalog bundles are pruned cleanly
    // so upgrading an existing instance never leaves broken skippedBundles behind (B8-001).
    const managedOrRetired = new Set([...MEMBER_BUNDLES, ...RETIRED_BUNDLES])
    const installed = (existing.dsh?.profile?.bundles ?? []).filter(name => !managedOrRetired.has(name))
    const next = [...base, ...installed]
    const current = existing.dsh?.profile?.bundles ?? []
    if (current.length !== next.length || current.some((name, index) => name !== next[index])) {
      writeProfileManifest(directory, { bundles: next })
    }
    if (!existsSync(join(directory, ENTRY_FILE))) writeProfileEntryFile(directory)
    if (!existsSync(join(directory, PATCH_FILE))) writeProfilePatch(directory, SHARED_PROFILE_PATCH)
  }
  // The one write this function makes into the patch file: product defaults a member is
  // supposed to own afterwards. `seedProfileDefaults` appends only when the layer does
  // not name them yet, so a member's own copy always wins.
  for (const file of SEEDED_DEFAULT_FILES) seedProfileDefaults(directory, sharedDefault(file))
  return directory
}

/**
 * Materialize everything one member host needs before it can boot.
 *
 * The door layer is rewritten on every boot rather than left alone: a policy change
 * must not depend on a file the previous boot left behind. The shared profile is
 * only reconciled — see `ensureSharedProfile` for why it must not be rewritten.
 *
 * @returns `{ home, profile, doorLayer, patch, bundles }`.
 */
export function prepareMemberInstance(layout, memberId) {
  const home = layout.memberHome(memberId)
  // The first-use Workspace root exists up front: the controller creates its leaf
  // directory lazily, but the root is this member's, never the host account's.
  mkdirSync(layout.memberDocuments(memberId), { recursive: true })
  mkdirSync(join(layout.memberDocuments(memberId), 'deepseek-harness', 'default-workspace'), { recursive: true })
  // Self-heal stale member workspace / session cwd prefixes (e.g. after moving an
  // instance directory or upgrading an instance migrated with an old target prefix).
  // Fast O(1) check returns immediately when paths already match `home`.
  if (memberNeedsWorkspacePathRepair(home, memberId, home)) {
    repairMemberWorkspacePaths({ memberHome: home, memberId, targetMemberHome: home })
  }
  // Each member gets an isolated DSH_AGENTS_HOME inside their own home.
  mkdirSync(join(home, 'agents'), { recursive: true })
  // The shared asset space & immutable derived cache exist before any member host opens them.
  mkdirSync(layout.sharedKnowledge, { recursive: true })
  mkdirSync(layout.sharedAssets, { recursive: true })
  mkdirSync(layout.assetsCache, { recursive: true })
  const profile = ensureSharedProfile(layout)
  const patch = doorComposition(layout, memberId)
  const doorLayer = doorLayerOf(layout, memberId)
  mkdirSync(dirname(doorLayer), { recursive: true })
  writeFileSync(doorLayer, patch.endsWith('\n') ? patch : `${patch}\n`)
  return { home, profile, doorLayer, patch, bundles: instanceBundles(layout) }
}
