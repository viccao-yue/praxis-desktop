/**
 * One Host instance is "a `DSH_HOME` plus the profile it boots". Both shells use
 * exactly that shape: Desktop materializes one instance for its single user, Web
 * materializes one per member. This module owns the layout so neither shell
 * invents it again.
 *
 * A profile directory holds three contract files:
 *   - `package.json` with `dsh.profile.bundles` — the ordered bundle list;
 *   - `cordis.yml` — the profile root entry list, always `[]` by contract;
 *   - `cordis.patch.yml` — the patch chain applied on top of the bundles.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The profile root file name; its content is always an empty entry list. */
export const ENTRY_FILE = 'cordis.yml'
/** The patch chain file name applied over the bundle layers. */
export const PATCH_FILE = 'cordis.patch.yml'
/** The manifest file name carrying `dsh.profile.bundles`. */
export const MANIFEST_FILE = 'package.json'

/** Where a profile lives inside an instance home. */
export const profileDirectoryOf = (home, name) => join(home, 'profiles', name)

const fail = message => {
  throw new Error(`instance/profile: ${message}`)
}

/** Read a profile manifest, or undefined when the directory has none yet. */
export function readProfileManifest(directory) {
  try {
    return JSON.parse(readFileSync(join(directory, MANIFEST_FILE), 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Write a profile manifest, preserving fields this function does not own.
 *
 * A packaged Desktop profile already carries `dependencies` written by its
 * installer; only `dsh.profile.bundles` is ours to set there. Web starts from an
 * empty manifest and passes `dependencies` explicitly.
 *
 * @param directory - profile directory.
 * @param options - `{ name, bundles, dependencies, manifest }`.
 */
export function writeProfileManifest(directory, options = {}) {
  const existing = readProfileManifest(directory) ?? {}
  const next = { ...existing, ...(options.manifest ?? {}) }
  if (typeof options.name === 'string') next.name = options.name
  else if (typeof next.name !== 'string') fail('a profile manifest needs a name')
  if (next.private === undefined) next.private = true
  if (options.dependencies !== undefined) next.dependencies = { ...(existing.dependencies ?? {}), ...options.dependencies }
  if (options.bundles !== undefined) {
    if (!Array.isArray(options.bundles) || options.bundles.some(name => typeof name !== 'string' || !name)) {
      fail('bundles must be a list of package names')
    }
    next.dsh = { ...(existing.dsh ?? {}), profile: { ...(existing.dsh?.profile ?? {}), bundles: [...options.bundles] } }
  }
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, MANIFEST_FILE), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

/** Write the profile root entry list. Its content is `[]` by contract. */
export function writeProfileEntryFile(directory) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, ENTRY_FILE), '[]\n')
}

/** Write the patch chain. `patch` is the composed YAML list. */
export function writeProfilePatch(directory, patch) {
  if (typeof patch !== 'string') fail('patch must be YAML text')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, PATCH_FILE), patch.endsWith('\n') ? patch : `${patch}\n`)
}

/**
 * The entry ids a default row list declares, in file order.
 *
 * Read with a scanner for the same reason the Web shell scans rather than parses:
 * the patch layer may carry official `!!js` expressions, and this only has to answer
 * "is this default already here".
 */
function defaultIdsOf(text) {
  const ids = []
  for (const match of String(text).matchAll(/^- id:[ \t]*(.+?)[ \t]*$/gmu)) {
    ids.push(match[1].replace(/^["']|["']$/gu, ''))
  }
  return ids
}

/**
 * Seed one product default into a patch chain, once.
 *
 * Two shapes, one meaning — the default is applied exactly once and the layer's owner
 * keeps the last word:
 *
 *   - a **pristine** chain (the empty list materialization writes, comments allowed)
 *     is replaced by the rows: an empty flow list cannot take appended block rows;
 *   - a chain that already has rows somebody else wrote is **appended to**, keeping
 *     every byte of it. Appending is what makes an existing Home or instance pick up a
 *     default that shipped later, which is exactly what Desktop does to a Home.
 *
 * Either way, a layer that already names any of the default's ids is left untouched:
 * that copy belongs to whoever edited it, and seeding again would overwrite a setting.
 *
 * Rows are written as text rather than parsed and re-dumped, so official `!!js`
 * expressions survive byte for byte.
 *
 * @param directory - profile directory.
 * @param rows - the product default's YAML row list.
 * @returns `true` when the rows were written.
 */
export function seedProfileDefaults(directory, rows) {
  if (typeof rows !== 'string' || rows.trim() === '') fail('default rows must be YAML text')
  const ids = defaultIdsOf(rows)
  if (ids.length === 0) fail('default rows must declare at least one entry id')
  const path = join(directory, PATCH_FILE)
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const lines = text.split('\n')
  const body = lines.filter(line => !line.trimStart().startsWith('#') && line.trim() !== '').join('\n').trim()
  const pristine = body === '[]' || body === ''
  const present = new Set(defaultIdsOf(text))
  if (!pristine && ids.some(id => present.has(id))) return false
  const header = lines.filter(line => line.trimStart().startsWith('#')).join('\n').trimEnd()
  const head = pristine ? (header === '' ? '' : `${header}\n`) : `${text.trimEnd()}\n`
  mkdirSync(directory, { recursive: true })
  writeFileSync(path, `${head}${rows.trimEnd()}\n`)
  return true
}

/**
 * Materialize one profile directory.
 *
 * Files that already exist are left untouched unless `overwrite` is set, so a
 * running instance keeps an operator's edits and a packaged profile keeps the
 * manifest its installer wrote.
 *
 * @param directory - profile directory, normally `<home>/profiles/<name>`.
 * @param options - `{ name, bundles, dependencies, patch, extraFiles, overwrite }`.
 * @returns `{ directory, written }` naming the files actually written.
 */
export function materializeProfile(directory, options = {}) {
  const overwrite = options.overwrite === true
  const written = []
  const write = (file, text) => {
    const path = join(directory, file)
    if (!overwrite && existsSync(path)) return
    mkdirSync(directory, { recursive: true })
    writeFileSync(path, text)
    written.push(file)
  }

  write(ENTRY_FILE, '[]\n')
  if (overwrite || !existsSync(join(directory, MANIFEST_FILE))) {
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, MANIFEST_FILE), `${JSON.stringify(manifestFor(directory, options), null, 2)}\n`)
    written.push(MANIFEST_FILE)
  } else if (options.bundles !== undefined || options.dependencies !== undefined) {
    writeProfileManifest(directory, options)
    written.push(MANIFEST_FILE)
  }
  if (typeof options.patch === 'string') write(PATCH_FILE, options.patch.endsWith('\n') ? options.patch : `${options.patch}\n`)
  for (const [file, text] of Object.entries(options.extraFiles ?? {})) write(file, text)

  return { directory, written }
}

function manifestFor(directory, options) {
  const existing = readProfileManifest(directory) ?? {}
  const name = options.name ?? existing.name
  if (typeof name !== 'string' || !name) fail('a profile manifest needs a name')
  if (options.bundles !== undefined && (!Array.isArray(options.bundles) || options.bundles.some(entry => typeof entry !== 'string' || !entry))) {
    fail('bundles must be a list of package names')
  }
  const next = {
    ...existing,
    name,
    private: true,
    dependencies: { ...(existing.dependencies ?? {}), ...(options.dependencies ?? {}) },
  }
  const bundleList = options.bundles ?? existing.dsh?.profile?.bundles
  if (bundleList !== undefined) next.dsh = { ...(existing.dsh ?? {}), profile: { bundles: [...bundleList] } }
  return next
}
