import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const expected = JSON.parse(readFileSync(join(root, 'upstream.json'), 'utf8')).version
const dependencyFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'resolutions']
const mismatches = []
let checked = 0

function checkManifest(path) {
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  for (const field of dependencyFields) {
    for (const [name, version] of Object.entries(manifest[field] ?? {})) {
      if (!name.startsWith('@deepseek-ai/dsh')) continue
      checked++
      if (version !== expected) {
        mismatches.push(`${relative(root, path)} ${field}.${name}: ${version}`)
      }
    }
  }
}

function visit(directory) {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist' && entry.name !== '.artifacts') visit(path)
      continue
    }
    if (entry.name !== 'package.json') continue
    checkManifest(path)
  }
}

// The shared packages workspace is the single owner of the official DSH
// dependency surface; a shell app adds its own manifests without declaring a
// second DSH version.
visit(join(root, 'packages'))
visit(join(root, 'apps', 'web'))
if (checked === 0) throw new Error('No shared-package DSH dependencies found; alignment check is incomplete')
if (mismatches.length > 0) {
  throw new Error(`Shared package dependencies differ from the locked DSH ${expected}:\n${mismatches.join('\n')}`)
}
console.log(`Shared package dependency declarations match the DSH target ${expected}; checked ${checked}. Desktop packaged-runtime acceptance is checked separately.`)
