/**
 * One praxis Web instance is one organization.
 *
 * The isolation unit is "a process plus a `DSH_HOME`", so the instance owns:
 *
 *   <root>/instance.json      the roster: members, roles, states, the owner
 *   <root>/models.yml         the organization's model policy
 *   <root>/credentials.yaml   the organization's credential store (one copy)
 *   <root>/audit.jsonl        what administrators did to the organization
 *   <root>/members/<id>/home  that member's whole Host home
 *   <root>/logs/<id>.log      that member host's own output
 *
 * Every member profile is materialized from the same bundle list and the same
 * patch chain; only paths inside the member's own home differ, and the model
 * policy rows are identical for everybody.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  credentialsPatchRow,
  instanceFilesOf,
  materializeProfile,
  modelPatchRows,
  profileDirectoryOf,
  readModelPolicy,
} from 'workdsh-instance'
import { assertMemberId, findMember, readRoster } from './roster.mjs'
import { COMPOSITION, MEMBER_BUNDLES, REPOSITORY_ROOT } from './composition.mjs'

export { assertMemberId }
/** The shared composition every member host boots; Desktop ships the same one. */
export { MEMBER_BUNDLES }
/** Profile name inside each member home. */
export const PROFILE_NAME = 'web'

/**
 * Product default patch rows, shared with the Desktop installation.
 *
 * These live in `profiles/shared/praxis-defaults/` because both shells project the
 * same product defaults: Desktop concatenates them into its installation patch
 * chain, Web appends them to every member profile.
 */
export const SHARED_DEFAULTS_DIRECTORY = join(REPOSITORY_ROOT, 'profiles', 'shared', 'praxis-defaults')
/** The defaults, in the order Desktop applies them. */
export const SHARED_DEFAULT_FILES = Object.freeze([
  'praxis-default-sidebar.patch.yml',
  'praxis-default-preset.patch.yml',
  'praxis-default-context.patch.yml',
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
 * The bundles an organization may switch off to save resources.
 *
 * Only the community catalog is switchable: the official bundles and the kaiwu
 * product features are the product, not a resource valve. A deployment that wants a
 * smaller composition builds a smaller installation.
 */
export const SWITCHABLE_BUNDLES = Object.freeze(Object.keys(COMPOSITION.catalogPackages))

/**
 * The bundle list one member host boots right now.
 *
 * The organization's `disabledBundles` are intersected with the switchable set, so a
 * typo in the roster cannot remove an official bundle, and the requested list stays
 * visible next to the effective one in `/health`.
 */
export function instanceBundles(layout) {
  const requested = readRoster(layout).disabledBundles ?? []
  const off = new Set(requested.filter(name => SWITCHABLE_BUNDLES.includes(name)))
  if (off.size === 0) return [...MEMBER_BUNDLES]
  return MEMBER_BUNDLES.filter(name => !off.has(name))
}

/** What the deployment provides and what the organization switched off, for the ops surface. */
export function capabilityReport(layout) {
  const roster = readRoster(layout)
  const requested = roster.disabledBundles ?? []
  const live = instanceBundles(layout)
  const recorded = roster.capabilities?.bundles
  return {
    recorded: roster.capabilities ?? null,
    effective: { dshVersion: COMPOSITION.dshVersion, bundles: live },
    // What an administrator may switch off, so a client never has to hard-code it.
    switchable: [...SWITCHABLE_BUNDLES],
    // Names that were asked for but are not switchable: a typo, or a real feature
    // somebody tried to remove. Either way it must be visible, not silently ignored.
    ignored: requested.filter(name => !SWITCHABLE_BUNDLES.includes(name)),
    drift: recorded === undefined ? [] : recorded.filter(name => !live.includes(name)),
  }
}

/**
 * Loader entries that are not part of *any* Web member's process.
 *
 * The organization's model configuration lives in the admin console, not in a DSH
 * settings page, and the plugin set is a deployment concern. Leaving those panels
 * in place would mean two places that appear to configure the same thing, one of
 * which is silently reverted on the next boot — so they are absent instead.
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
  'ui-plugin-manager',
  'ui-settings-plugins',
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
    auditFile: join(instanceRoot, 'audit.jsonl'),
    memberRoot,
    memberHome: memberId => join(memberRoot(memberId), 'home'),
    memberProfile: memberId => profileDirectoryOf(join(memberRoot(memberId), 'home'), PROFILE_NAME),
    memberLog: memberId => join(instanceRoot, 'logs', `${assertMemberId(memberId)}.log`),
    memberDocuments: memberId => join(memberRoot(memberId), 'home', 'documents'),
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
 * The patch chain every member host applies.
 *
 * Three things are projected here and nothing else: the one credential store, a
 * first-use Workspace inside the member's own home, and the organization's model
 * policy. The policy is emitted as loader rows because that is the same
 * representation the official settings service persists into when someone edits a
 * live form — one meaning, two writers, no translation layer to get wrong.
 *
 * @param layout - from `instanceLayout`.
 * @param memberId - the member.
 * @param policy - a normalized model policy (`readModelPolicy`).
 * @param role - the member's role; decides whether the organization-owned panels
 *   exist in this process at all.
 */
export function organizationPatch(layout, memberId, policy, role = 'member') {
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
    '- insert:',
    '    - id: workdsh-audit',
    '      name: workdsh-plugin-audit',
    '    - id: workdsh-access',
    '      name: workdsh-plugin-access',
    '    - id: workdsh-session-access',
    '      name: workdsh-plugin-access/session',
    '    - id: workdsh-tool-access',
    '      name: workdsh-plugin-access/tool',
    '      config:',
    '        autoBindPersonalSessions: true',
    '# The 开物Praxis shell: product title and favicon, the sidebar brand lockup, shell',
    '# appearance and the shared client components. Desktop mounts this same row; it is',
    '# the package whose client half makes a member page look like the product.',
    '- insert:',
    '    - id: workdsh-installation-probe',
    '      name: workdsh-bundle',
    '',
    '# The organization owns the credential store; every member host reads it.',
    credentialsPatchRow(layout.credentialsFile).trimEnd(),
    '',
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
 * The patch chain this member would get right now.
 *
 * Pure: nothing is written, so the supervisor can hash it to decide whether a
 * running host is still current without touching the filesystem.
 */
export function memberComposition(layout, memberId) {
  return organizationPatch(layout, memberId, readModelPolicy(layout.modelsFile), roleOf(layout, memberId))
}

/**
 * Materialize everything one member host needs before it can boot.
 *
 * The organization owns the whole patch chain, so it is rewritten on every boot
 * rather than left alone: a policy change must not depend on a file the previous
 * boot left behind.
 *
 * @returns `{ home, profile, patch }`.
 */
export function prepareMemberInstance(layout, memberId) {
  const home = layout.memberHome(memberId)
  const profile = layout.memberProfile(memberId)
  // The first-use Workspace root exists up front: the controller creates its leaf
  // directory lazily, but the root is this member's, never the host account's.
  mkdirSync(layout.memberDocuments(memberId), { recursive: true })
  const patch = memberComposition(layout, memberId)
  const bundles = instanceBundles(layout)
  materializeProfile(profile, {
    name: `dsh-profile-${PROFILE_NAME}`,
    bundles,
    patch,
    overwrite: true,
  })
  return { home, profile, patch, bundles }
}
