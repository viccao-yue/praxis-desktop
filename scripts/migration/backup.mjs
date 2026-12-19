/**
 * Cold read-only backup of both legacy directories (`DSH_HOME` and `~/.agents`)
 * into an isolated destination under a timestamped directory before any writes occur.
 */
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { copyDirectorySafe, sha256File, writeJsonAtomic } from './common.mjs'

function buildChecksums(baseDir, area) {
  const entries = []
  if (!existsSync(baseDir)) return { entries, totalBytes: 0 }
  let totalBytes = 0
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        const size = statSync(full).size
        totalBytes += size
        entries.push({
          area,
          path: relative(baseDir, full).replaceAll('\\', '/'),
          size,
          sha256: sha256File(full),
        })
      }
    }
  }
  walk(baseDir)
  return { entries, totalBytes }
}

/**
 * Cold-copy `sourceDshHome` and `sourceAgentsHome` into `backupDir`.
 * Subsequent migration steps read EXCLUSIVELY from the returned backup paths.
 */
export function createColdBackup({ sourceDshHome, sourceAgentsHome, backupDir, onWarning }) {
  mkdirSync(backupDir, { recursive: true })
  const dshHomeCopy = join(backupDir, 'dsh-home')
  const agentsHomeCopy = join(backupDir, 'agents-home')

  copyDirectorySafe(sourceDshHome, dshHomeCopy, onWarning)
  const hasAgents = Boolean(sourceAgentsHome && existsSync(sourceAgentsHome))
  if (hasAgents) {
    copyDirectorySafe(sourceAgentsHome, agentsHomeCopy, onWarning)
  }

  const dshSums = buildChecksums(dshHomeCopy, 'dsh-home')
  const agentsSums = hasAgents ? buildChecksums(agentsHomeCopy, 'agents-home') : { entries: [], totalBytes: 0 }
  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    sources: {
      dshHome: sourceDshHome,
      agentsHome: hasAgents ? sourceAgentsHome : null,
    },
    fileCount: dshSums.entries.length + agentsSums.entries.length,
    totalBytes: dshSums.totalBytes + agentsSums.totalBytes,
    files: [...dshSums.entries, ...agentsSums.entries],
  }
  const manifestPath = join(backupDir, 'backup-manifest.json')
  writeJsonAtomic(manifestPath, manifest)

  return {
    backupDir,
    dshHomeCopy,
    agentsHomeCopy: hasAgents ? agentsHomeCopy : undefined,
    manifestPath,
    fileCount: manifest.fileCount,
    totalBytes: manifest.totalBytes,
  }
}
