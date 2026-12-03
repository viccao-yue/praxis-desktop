/**
 * One number that says what a Host instance is running.
 *
 * An instance changes in exactly two ways the deployment owns: the composition
 * it composes (bundle list plus the whole projected patch chain) and the
 * installed plugin tree (the workspace lock file). A member host records the
 * revision it booted at; a supervisor replaces it when the current revision
 * differs. That single rule covers plugin upgrades, model policy changes, crash
 * recovery and idle recycling — all of them are "start that host again".
 *
 * Everything a *member host* writes itself is deliberately outside the revision.
 * An earlier version hashed the model files, and because a settings write and a
 * credential write both land in files a host owns, every key save looked like a
 * deployment change and the supervisor replaced the host in the middle of the
 * request — the member saw a 502 while the key was stored anyway. The revision
 * therefore takes the *projected text* the deployment would write, never a file
 * a host may have rewritten since.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The profile contract files whose bytes define the composition of a profile. */
export const REVISION_FILES = ['package.json', 'cordis.yml', 'cordis.patch.yml']

const digest = parts => {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(String(part)).update('\u0000')
  return hash.digest('hex').slice(0, 16)
}

const readOrMark = path => (existsSync(path) ? readFileSync(path, 'utf8') : '\u0001absent')

/**
 * Revision of some deployment-owned content.
 *
 * The caller names every part, so the revision covers exactly what it claims and
 * nothing is discovered implicitly.
 *
 * @param parts - strings; a missing part is the caller's problem to mark.
 */
export function contentRevision(...parts) {
  return digest(parts)
}

/**
 * Revision of one profile directory's contract files.
 * @param profileDirectory - the directory holding the contract files.
 */
export function profileRevision(profileDirectory) {
  return digest(REVISION_FILES.map(file => readOrMark(join(profileDirectory, file))))
}

/**
 * Revision of a profile directory plus extra files.
 * @param options - `{ profileDirectory, files }`; `files` are absolute paths.
 */
export function instanceRevision(options = {}) {
  const parts = []
  if (typeof options.profileDirectory === 'string') parts.push(profileRevision(options.profileDirectory))
  for (const file of options.files ?? []) parts.push(readOrMark(file))
  return digest(parts)
}
