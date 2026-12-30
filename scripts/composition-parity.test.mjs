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
  CATALOG_PACKAGE_INSTALL_SPECS,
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
  // `deepEqual` ignores key order, but a member host derives its bundle list from
  // key order and that order is the patch-chain order, so compare it directly.
  assert.deepEqual(Object.keys(composition.catalogPackages), Object.keys(CATALOG_PACKAGES))
  // A catalog entry that installs from something other than its npm name+version
  // is part of the same contract: both shells must agree on where it comes from.
  assert.deepEqual(composition.catalogInstallSpecs, { ...CATALOG_PACKAGE_INSTALL_SPECS })
  assert.deepEqual(composition.extraBundles, [...PERSONAL_DEFAULT_EXTRA_BUNDLES])
  // Desktop personal mode also carries the enterprise connection entry point.
  assert.deepEqual(composition.desktopOnlyBundles, ['workdsh-enterprise-connection'])
})

test('Web boots the Desktop composition minus the Desktop-only entry point', () => {
  const bundles = memberBundles(composition)
  // Counted from the Desktop boundary rather than from a hand-kept number, so a
  // catalog entry that never becomes a bundle fails here instead of shipping.
  const expected = 2 + PRODUCT_PACKAGES.length + Object.keys(CATALOG_PACKAGES).length + PERSONAL_DEFAULT_EXTRA_BUNDLES.length
  assert.equal(bundles.length, expected, `a member host boots ${String(bundles.length)} bundles, expected ${String(expected)}`)
  for (const name of composition.desktopOnlyBundles) assert.ok(!bundles.includes(name), `${name} must not reach a member host`)
  // Order is the patch-chain order, so it is part of the contract.
  assert.deepEqual(bundles.slice(0, 2), ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
  // Optional, default-disabled and retired declarations stay internally consistent (B8-001/B8-002).
  for (const name of composition.optionalBundles) {
    assert.ok(bundles.includes(name), `optional bundle ${name} must be in memberBundles`)
    assert.ok(!composition.officialBundles.includes(name), `official bundle ${name} cannot be optional`)
  }
  for (const name of Object.keys(composition.catalogPackages)) {
    assert.ok(composition.optionalBundles.includes(name), `catalog package ${name} must be optional`)
  }
  for (const name of composition.defaultDisabledBundles) {
    assert.ok(composition.optionalBundles.includes(name), `defaultDisabledBundle ${name} must be optional`)
  }
  for (const name of composition.retiredBundles) {
    assert.ok(!bundles.includes(name), `retired bundle ${name} must not remain in memberBundles`)
  }
  const activeByDefault = bundles.filter(name => !composition.defaultDisabledBundles.includes(name))
  assert.equal(activeByDefault.length, 11, `expected 11 default-active bundles, got ${activeByDefault.join(', ')}`)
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
  assert.deepEqual(
    bundles,
    [...memberBundles(composition), ...composition.desktopOnlyBundles],
    'the installation root is stale: sync it with `pnpm runtime`',
  )
})
