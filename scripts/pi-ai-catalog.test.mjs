/**
 * The checked-in pi-ai catalog snapshot must match the installed catalog.
 *
 * The Web console describes provider routes (preset or custom, default endpoint,
 * offered protocols) from `profiles/shared/pi-ai-catalog.json`, because the front
 * door must not import pi-ai — that is a Host-side library. A snapshot nobody checks
 * is a lie waiting to happen: this test rebuilds it from the installation and fails
 * on any drift, so a DSH or pi-ai upgrade that adds a provider or moves an endpoint
 * is caught here instead of in a conversation that cannot start.
 *
 * A source checkout without a built installation skips: the catalog lives in the
 * installed Profile, and the desktop build produces it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInstalledCatalog } from './build-pi-ai-catalog.mjs'

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))
const snapshotFile = join(repositoryRoot, 'profiles', 'shared', 'pi-ai-catalog.json')
const installation = join(repositoryRoot, 'apps', 'desktop', 'build', 'workdsh-runtime', 'profiles', 'kaiwu')

const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'))

test('the snapshot describes every catalog provider with a usable shape', () => {
  assert.equal(snapshot.generatedFrom.package, '@earendil-works/pi-ai')
  assert.match(snapshot.generatedFrom.version, /^\d+\.\d+\.\d+/u)
  assert.match(snapshot.generatedFrom.dshVersion, /^\d+\.\d+\.\d+/u)
  const ids = Object.keys(snapshot.providers)
  assert.ok(ids.length >= 40, `expected the built-in catalog, got ${String(ids.length)} providers`)
  for (const id of ids) {
    const entry = snapshot.providers[id]
    assert.ok(Array.isArray(entry.apis), `${id}: apis must be a list`)
    assert.ok(Array.isArray(entry.baseURLs), `${id}: baseURLs must be a list`)
    assert.equal(typeof entry.modelCount, 'number', `${id}: modelCount must be a number`)
    for (const url of entry.baseURLs) assert.match(url, /^https:\/\//u, `${id}: endpoint must be https`)
  }
  // The routes the console's preset picker and the server's "is it built in?" rule
  // lean on; a catalog that lost them would break every documented preset.
  for (const id of ['deepseek', 'openai', 'anthropic', 'openrouter']) {
    assert.ok(id in snapshot.providers, `catalog snapshot is missing ${id}`)
  }
})

test('the snapshot matches the catalog installed in this checkout', t => {
  if (!existsSync(join(installation, 'package.json'))) {
    t.skip('no built installation in this checkout')
    return
  }
  return readInstalledCatalog(installation).then(installed => {
    assert.deepEqual(installed.generatedFrom, snapshot.generatedFrom, 'regenerate: node scripts/build-pi-ai-catalog.mjs')
    assert.deepEqual(installed.providers, snapshot.providers, 'regenerate: node scripts/build-pi-ai-catalog.mjs')
  })
})
