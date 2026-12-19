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

/**
 * Read and validate the shared composition.
 *
 * @param root - repository root; defaults to this shell's own checkout.
 * @returns `{ dshVersion, officialBundles, productBundles, catalogPackages, catalogInstallSpecs, extraBundles, desktopOnlyBundles }`.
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
  // Install specs exist only for catalog entries that do not install from their
  // npm name and version, and they must still name a catalog package: a spec for
  // something outside the composition would be a package nobody boots.
  const specs = document.catalogInstallSpecs ?? {}
  if (specs === null || typeof specs !== 'object' || Array.isArray(specs)) fail('catalogInstallSpecs must be an object')
  for (const [name, spec] of Object.entries(specs)) {
    if (typeof spec !== 'string' || spec === '') fail(`catalog install spec ${name} must be a non-empty string`)
    if (!(name in catalog)) fail(`catalog install spec ${name} names a package outside catalogPackages`)
  }
  return {
    dshVersion: document.dshVersion,
    officialBundles: listOf(document.officialBundles, 'officialBundles'),
    productBundles: listOf(document.productBundles, 'productBundles'),
    catalogPackages: { ...catalog },
    catalogInstallSpecs: { ...specs },
    extraBundles: listOf(document.extraBundles, 'extraBundles'),
    desktopOnlyBundles: listOf(document.desktopOnlyBundles, 'desktopOnlyBundles'),
  }
}

/**
 * The ordered bundle list one member host boots.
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

/** What every member host boots, read once from the checked-in composition. */
export const MEMBER_BUNDLES = Object.freeze(memberBundles(COMPOSITION))
