/**
 * One composition, two shells.
 *
 * `profiles/shared/composition.json` is what Web boots and what Desktop ships. The
 * Desktop release boundary (`apps/desktop/scripts/workdsh-package-boundary.mjs`) is
 * the carrier's own inventory and stays where it is; this test is what makes the
 * two agree, so adding a plugin to one and forgetting the other fails here instead
 * of shipping a Web instance that is quietly missing a feature.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CATALOG_PACKAGES,
  PERSONAL_DEFAULT_EXTRA_BUNDLES,
  PRODUCT_PACKAGES,
} from '../apps/desktop/scripts/workdsh-package-boundary.mjs'
import { memberBundles, readComposition, REPOSITORY_ROOT } from '../apps/web/src/composition.mjs'

const composition = readComposition()

test('the shared composition matches the Desktop release boundary', () => {
  assert.deepEqual(composition.officialBundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
  assert.deepEqual(composition.productBundles, [...PRODUCT_PACKAGES])
  assert.deepEqual(composition.catalogPackages, { ...CATALOG_PACKAGES })
  assert.deepEqual(composition.extraBundles, [...PERSONAL_DEFAULT_EXTRA_BUNDLES])
  // Desktop personal mode also carries the enterprise connection entry point.
  assert.deepEqual(composition.desktopOnlyBundles, ['workdsh-enterprise-connection'])
})

test('Web boots the Desktop composition minus the Desktop-only entry point', () => {
  const bundles = memberBundles(composition)
  assert.equal(bundles.length, 24)
  for (const name of composition.desktopOnlyBundles) assert.ok(!bundles.includes(name), `${name} must not reach a member host`)
  // Order is the patch-chain order, so it is part of the contract.
  assert.deepEqual(bundles.slice(0, 2), ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
  assert.deepEqual(bundles.slice(-1), ['@deepseek-ai/dsh-experimental-auto-review'])
})

test('the composition names the same DSH version as the locked upstream release', () => {
  const upstream = JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'upstream.json'), 'utf8'))
  assert.equal(composition.dshVersion, upstream.version)
})

test('a built installation matches the composition it would serve', t => {
  const profile = join(REPOSITORY_ROOT, 'apps', 'desktop', 'build', 'workdsh-runtime', 'profiles', 'kaiwu')
  const manifest = join(profile, 'package.json')
  if (!existsSync(manifest) || !existsSync(join(profile, 'profile-installation.json'))) {
    // A source checkout has no installation; the desktop build produces it.
    t.skip('no built installation in this checkout')
    return
  }
  const bundles = JSON.parse(readFileSync(manifest, 'utf8')).dsh?.profile?.bundles ?? []
  assert.deepEqual(bundles, [...memberBundles(composition), ...composition.desktopOnlyBundles])
})
