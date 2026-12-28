import { load as loadYaml, dump as dumpYaml, Type as YamlType, DEFAULT_SCHEMA } from 'js-yaml'
import { ENTERPRISE_PACKAGES, PERSONAL_DEFAULT_EXTRA_BUNDLES, PRODUCT_PACKAGES, RELEASE_PACKAGES } from './workdsh-package-boundary.mjs'
import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

export function verifyReleaseArchives(manifest, directory) {
  for (const item of manifest.packages ?? []) {
    if (!/^[a-z0-9][a-z0-9.-]*\.tgz$/u.test(item.filename) || !/^[a-f0-9]{64}$/u.test(item.sha256 ?? '')) {
      throw new Error('Invalid owned archive metadata: ' + item.name)
    }
    if (createHash('sha256').update(readFileSync(join(directory, item.filename))).digest('hex') !== item.sha256) {
      throw new Error('Owned archive digest mismatch: ' + item.name)
    }
  }
}

/** Check transitive pnpm instances too, not just the root package symlinks. */
export function verifyInstalledDshVersions(profile, expectedDshVersion) {
  const modules = join(profile, 'node_modules')
  const store = join(modules, '.pnpm')
  const scopes = [join(modules, '@deepseek-ai')]
  if (existsSync(store)) for (const entry of readdirSync(store)) scopes.push(join(store, entry, 'node_modules', '@deepseek-ai'))
  const instances = new Set()
  for (const scope of scopes) {
    if (!existsSync(scope)) continue
    for (const name of readdirSync(scope).filter(name => name === 'dsh' || name.startsWith('dsh-'))) {
      const path = realpathSync(join(scope, name, 'package.json'))
      if (instances.has(path)) continue
      instances.add(path)
      const pkg = JSON.parse(readFileSync(path, 'utf8'))
      if (pkg.version !== expectedDshVersion) throw new Error(`Installed ${pkg.name} is ${pkg.version}; expected ${expectedDshVersion}`)
    }
  }
  if (!instances.size) throw new Error('Installation has no official DSH packages')
  return instances.size
}

export function verifyOfficialWebPackages(manifest, profile, config) {
  const roster = manifest.officialWeb
  if (!roster?.clients?.length || roster.sources?.length !== 2) throw new Error('Missing shared official Web roster')
  for (const source of roster.sources) {
    if (!['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'].includes(source.package) || source.file !== 'cordis.patch.yml') throw new Error('Invalid official composition source')
    const patch = readFileSync(join(profile, 'node_modules', source.package, source.file))
    if (createHash('sha256').update(patch).digest('hex') !== source.sha256) throw new Error('Official Web composition differs from the shared exporter: ' + source.package)
  }
  const seen = new Set()
  for (const client of roster.clients) {
    if (seen.has(client.package)) throw new Error('Duplicate official Web client: ' + client.package)
    seen.add(client.package)
    if (config !== undefined && (!config.includes('id: ' + client.id) || !config.includes(client.package))) throw new Error('Official Web client missing from composition: ' + client.package)
  }
}

export function verifyDefaultProfile(manifest) {
  const bundles = manifest.dsh?.profile?.bundles ?? []
  // 企业连接 is the default personal entry for 设置 → 企业账号. Identity and
  // collaboration stay out of this list until the member logs in.
  if (!bundles.includes('workdsh-enterprise-connection')) {
    throw new Error('Desktop personal default bundle missing: workdsh-enterprise-connection')
  }
  const selected = bundles.filter(name => name.startsWith('workdsh-') && name !== 'workdsh-enterprise-connection').sort()
  const direct = Object.keys(manifest.dependencies ?? {}).filter(name => name.startsWith('workdsh-')).sort()
  const optional = Object.keys(manifest.optionalDependencies ?? {}).filter(name => name.startsWith('workdsh-')).sort()
  // Enterprise connection may ship as optional install media; identity/collaboration stay out of the base Profile.
  for (const name of ENTERPRISE_PACKAGES) {
    if (direct.includes(name)) throw new Error('Desktop must not require enterprise package: ' + name)
    if (name !== 'workdsh-enterprise-connection' && optional.includes(name)) {
      throw new Error('Desktop must not optionally install enterprise package: ' + name)
    }
  }
  const installed = [...direct, ...optional].sort()
  const expectedClosure = [...RELEASE_PACKAGES]
  if (optional.includes('workdsh-enterprise-connection')) expectedClosure.push('workdsh-enterprise-connection')
  expectedClosure.sort()
  for (const [kind, actual, expected] of [
    // `selected` / `direct` are alphabetical (that is how the installed tree reads
    // back), so the reviewed inventory is sorted too. Comparing an alphabetical
    // list against a hand-ordered one only happened to pass while the six original
    // features were already alphabetical.
    ['selected features', selected, [...PRODUCT_PACKAGES].sort()],
    ['direct features', direct, [...PRODUCT_PACKAGES].sort()],
    ['owned dependency closure', installed, expectedClosure],
  ]) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`Desktop ${kind} changed: expected ${expected.join(', ')}, found ${actual.join(', ')}`)
    }
  }
  for (const name of PERSONAL_DEFAULT_EXTRA_BUNDLES) {
    if (!(manifest.dsh?.profile?.bundles ?? []).includes(name)) {
      throw new Error('Desktop personal default bundle missing: ' + name)
    }
  }
}

/** Personal composition may load the 企业连接 client. Identity and collaboration stay inactive until login. */
export function verifyDefaultComposition(config) {
  for (const name of ENTERPRISE_PACKAGES) {
    if (name === 'workdsh-enterprise-connection') continue
    if (config.includes(name)) throw new Error('Enterprise package is active in the default personal composition: ' + name)
  }
}

/**
 * The installation owns one pinned official version. A release that carries no
 * override table silently loses that guarantee, so an empty table fails closed
 * instead of making the single-version gate below check nothing.
 */
export function verifyRuntimeOverrides(overrides, expectedDshVersion, installedOfficialNames) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) || Object.keys(overrides).length === 0) {
    throw new Error('kaiwu release carries no product-owned runtime overrides')
  }
  if (overrides['@deepseek-ai/dsh'] !== expectedDshVersion) {
    throw new Error(`kaiwu release does not pin @deepseek-ai/dsh to ${expectedDshVersion}`)
  }
  for (const [name, version] of Object.entries(overrides)) {
    if ((name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) && version !== expectedDshVersion) {
      throw new Error(`kaiwu release overrides ${name} to ${version}; expected ${expectedDshVersion}`)
    }
  }
  // A newly published official package must be pinned too, or the member graph can
  // resolve a second DSH version the moment a plugin asks for it.
  for (const name of installedOfficialNames ?? []) {
    if (name !== '@deepseek-ai/dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue
    if (overrides[name] === undefined) throw new Error(`kaiwu release does not pin installed official package ${name}`)
  }
}

export function verifyProfileRelease(manifest, expectedDshVersion, expectedPackages) {
  if (manifest?.harness !== expectedDshVersion) {
    throw new Error(`kaiwu release targets DSH ${manifest?.harness ?? 'unknown'}, but Desktop pins ${expectedDshVersion}`)
  }
  verifyRuntimeOverrides(manifest.runtimeOverrides, expectedDshVersion)
  if (expectedPackages) {
    const actual = (manifest.packages ?? []).map(item => item.name).sort()
    const expected = [...expectedPackages].sort()
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`kaiwu release package set changed: expected ${expected.join(', ')}, found ${actual.join(', ')}`)
    }
  }
}

export function verifyPackageDshReferences(manifest, expectedDshVersion) {
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, version] of Object.entries(manifest[field] ?? {})) {
      if ((name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) && version !== expectedDshVersion) {
        throw new Error(`${manifest.name ?? 'kaiwu package'} references ${name}@${version} in ${field}; expected ${expectedDshVersion}`)
      }
    }
  }
}

/** Export maps include conditional targets and locale patterns, not only literal files. */
export function verifyBuiltPackageExports(pkg, directory) {
  function verify(target) {
    if (typeof target === 'string') {
      const present = target.includes('*') ? globSync(target, { cwd: directory }).length > 0 : existsSync(join(directory, target))
      if (!present) throw new Error(`Missing built export ${target} in ${pkg.name}`)
    } else if (target && typeof target === 'object') {
      for (const value of Object.values(target)) verify(value)
    }
  }
  verify(pkg.exports)
}

// Preserve Harness expressions as opaque data; composition must not evaluate them.
class ProfileExpression { constructor(source) { this.source = source } }
const PROFILE_PATCH_SCHEMA = DEFAULT_SCHEMA.extend(new YamlType('tag:yaml.org,2002:js', {
  kind: 'scalar', construct: value => new ProfileExpression(value),
  instanceOf: ProfileExpression, represent: value => value.source,
}))

export function verifyContextComposition(config, defaults) {
  const expected = loadYaml(defaults)[0].config
  const matches = []
  function collect(value) {
    if (!value || typeof value !== 'object') return
    if (value.id === 'dsh-context' && value.name === 'dsh-context') matches.push(value)
    for (const child of Object.values(value)) collect(child)
  }
  collect(loadYaml(config, { schema: PROFILE_PATCH_SCHEMA }))
  if (matches.length !== 1 || matches[0].disabled === true) {
    throw new Error('Expected exactly one enabled dsh-context entry in the Desktop composition')
  }
  for (const [key, value] of Object.entries(expected)) {
    if (matches[0].config?.[key] !== value) throw new Error('Missing Desktop dsh-context default: ' + key)
  }
}

/** Verify kaiwu product composition invariants on the parsed YAML dump. */
export function verifyKaiwuPolicyComposition(config) {
  const rows = loadYaml(config, { schema: PROFILE_PATCH_SCHEMA })
  if (!Array.isArray(rows)) throw new Error('Parsed DSH composition must be a YAML sequence')
  const byId = new Map()
  for (const row of rows) {
    if (row && typeof row === 'object' && typeof row.id === 'string') byId.set(row.id, row)
  }
  for (const disabledId of ['office-kit', 'skill-office', 'preset-ptc', 'preset-minimal', 'preset-cordis']) {
    if (byId.get(disabledId)?.disabled !== true) {
      throw new Error(`Composition row "${disabledId}" must remain disabled in kaiwu composition`)
    }
  }
  const standard = byId.get('preset-standard')
  if (!standard || standard.disabled === true) {
    throw new Error('Official preset-standard must remain enabled in kaiwu composition')
  }
  const readExpr = value => (value instanceof ProfileExpression ? value.source : String(value ?? ''))
  if (!readExpr(byId.get('sandbox-policy')?.config?.mode).includes('danger-full-access')) {
    throw new Error('sandbox-policy mode must default to danger-full-access in kaiwu composition')
  }
  if (!readExpr(byId.get('approval')?.config?.policy).includes('danger-full-access')) {
    throw new Error('approval policy must default to never (danger-full-access) in kaiwu composition')
  }
  if (!readExpr(byId.get('permission')?.config?.defaultPreset).includes('danger-full-access')) {
    throw new Error('permission defaultPreset must default to danger-full-access in kaiwu composition')
  }
}

/** Compose owned overlay documents as YAML values, including empty overlays. */
export function composeProfilePatches(documents) {
  const operations = documents.flatMap(document => {
    const parsed = loadYaml(document, { schema: PROFILE_PATCH_SCHEMA })
    if (parsed == null) return []
    if (!Array.isArray(parsed)) throw new Error('Owned Profile patch must be an array')
    return parsed
  })
  return dumpYaml(operations, { schema: PROFILE_PATCH_SCHEMA, noRefs: true, lineWidth: -1 })
}

/** Loader patch rows can reference dependencies as well as service peers. */
export function requiredRuntimeDependencies(pkg) {
  return { ...pkg.dependencies, ...Object.fromEntries(Object.entries(pkg.peerDependencies ?? {}).filter(([name]) => !pkg.peerDependenciesMeta?.[name]?.optional)) }
}
