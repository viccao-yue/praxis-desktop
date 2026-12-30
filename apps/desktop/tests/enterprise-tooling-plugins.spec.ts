import { afterEach, expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  applyOrganizationPlugins,
  loadCompositionPolicy,
  organizationPluginFingerprint,
  parseOrganizationPlugins,
  pluginArchiveApiPath,
  pruneRetiredBundles,
  readTarballPackageName,
} from '../src/enterprise-tooling-plugins.ts'

const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

function makeTgz(packageName: string, version = '1.0.0'): Buffer {
  const content = Buffer.from(JSON.stringify({ name: packageName, version }), 'utf8')
  const header = Buffer.alloc(512, 0)
  header.write('package/package.json', 0, 'utf8')
  header.write('0000644\0', 100, 'ascii')
  header.write('0000000\0', 108, 'ascii')
  header.write('0000000\0', 116, 'ascii')
  header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
  header.write('00000000000\0', 136, 'ascii')
  header.fill(0x20, 148, 156)
  header[156] = '0'.charCodeAt(0)
  header.write('ustar\0', 257, 'ascii')
  header.write('00', 263, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += header[i]!
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  const padded = Buffer.alloc(Math.ceil(content.length / 512) * 512, 0)
  content.copy(padded)
  const tar = Buffer.concat([header, padded, Buffer.alloc(1024, 0)])
  return gzipSync(tar)
}

function profileHome(bundles: string[]): { home: string, profile: string } {
  const home = mkdtempSync(join(tmpdir(), 'workdsh-org-plugins-'))
  homes.push(home)
  const profile = join(home, 'profiles', 'kaiwu')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    dsh: { profile: { bundles } },
  }, null, 2))
  return { home, profile }
}

function bundlesOf(profile: string): string[] {
  return JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dsh.profile.bundles as string[]
}

function markInstalled(profile: string, packageName: string): void {
  const dir = join(profile, 'node_modules', packageName)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0' }))
}

test('member tooling plugin payload parses bundled and uploaded rows', () => {
  const plugins = parseOrganizationPlugins({
    fingerprint: 'abc',
    plugins: [
      { id: 'dsh-comfyui', source: 'bundled', packageName: 'dsh-comfyui', version: '0.5.5' },
      { id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', version: '1.0.0', sha256: 'a'.repeat(64) },
    ],
  })
  expect(plugins).toEqual([
    { id: 'dsh-comfyui', source: 'bundled', packageName: 'dsh-comfyui', version: '0.5.5' },
    { id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', version: '1.0.0', sha256: 'a'.repeat(64) },
  ])
  expect(parseOrganizationPlugins({ fingerprint: 'abc', mcps: [], skills: [] })).toBeUndefined()
  expect(() => parseOrganizationPlugins({ plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes' }] })).toThrow(/invalid/)
  expect(pluginArchiveApiPath('dsh-comfyui')).toBe('/api/member/tooling/plugins/dsh-comfyui/archive')
  expect(organizationPluginFingerprint(plugins!)).toHaveLength(64)
  expect(readTarballPackageName(makeTgz('acme-notes'))).toBe('acme-notes')
})

test('derives policy from shared composition.json, blocks retired bundles, and protects core product bundles', async () => {
  const policy = loadCompositionPolicy()
  expect(policy.optionalBundles).toContain('workdsh-plugin-experts')
  expect(policy.optionalBundles).toContain('dsh-comfyui')
  expect(policy.retiredBundles.length).toBeGreaterThan(0)
  const retiredSample = policy.retiredBundles[0]!
  const retiredSecond = policy.retiredBundles[1]!

  const { home, profile } = profileHome([
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    'workdsh-plugin-assets',
    'workdsh-plugin-connectors',
    'workdsh-plugin-skills',
    'workdsh-plugin-official-writing',
    'workdsh-plugin-projects',
    'workdsh-plugin-experts',
    'dsh-comfyui',
    retiredSample,
    'workdsh-enterprise-connection',
    'member-market-plugin',
  ])

  const retiredArchive = makeTgz(retiredSecond)
  const retiredSha = createHash('sha256').update(retiredArchive).digest('hex')
  let downloads = 0
  let installs = 0

  const result = await applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [
      { id: 'workdsh-plugin-experts', source: 'bundled', packageName: 'workdsh-plugin-experts' },
      // Retired packages delivered as either bundled or uploaded must be ignored and pruned.
      { id: retiredSample, source: 'bundled', packageName: retiredSample },
      { id: retiredSecond, source: 'uploaded', packageName: retiredSecond, sha256: retiredSha },
    ],
    downloadArchive: async () => { downloads++; return retiredArchive },
    installArchive: async () => { installs++ },
  })

  expect(downloads).toBe(0)
  expect(installs).toBe(0)
  expect(result.skippedRetired).toEqual([retiredSample, retiredSecond])
  const after = bundlesOf(profile)
  expect(after).toContain('workdsh-plugin-assets')
  expect(after).toContain('workdsh-plugin-official-writing')
  expect(after).toContain('workdsh-plugin-projects')
  expect(after).toContain('workdsh-plugin-experts')
  expect(after).toContain('member-market-plugin')
  expect(after).not.toContain('dsh-comfyui')
  expect(after).not.toContain(retiredSample)
  expect(after).not.toContain(retiredSecond)
})

test('pruneRetiredBundles strips retired entries without touching active or user bundles', () => {
  const policy = loadCompositionPolicy()
  const retired = policy.retiredBundles[0]!
  const { profile } = profileHome(['@deepseek-ai/dsh-base', 'workdsh-plugin-assets', retired, 'user-plugin'])
  expect(pruneRetiredBundles(profile, policy)).toBe(true)
  expect(bundlesOf(profile)).toEqual(['@deepseek-ai/dsh-base', 'workdsh-plugin-assets', 'user-plugin'])
  expect(pruneRetiredBundles(profile, policy)).toBe(false)
})

test('deduplicates uploaded plugin downloads/installs, verifies tarball identity, preserves atomicity on error, and cleans stale archives', async () => {
  const policy = loadCompositionPolicy()
  const { home, profile } = profileHome(['@deepseek-ai/dsh-base', 'workdsh-plugin-assets', 'dsh-comfyui', 'member-market-plugin'])
  const v1Archive = makeTgz('acme-notes', '1.0.0')
  const v1Digest = createHash('sha256').update(v1Archive).digest('hex')
  const v2Archive = makeTgz('acme-notes', '2.0.0')
  const v2Digest = createHash('sha256').update(v2Archive).digest('hex')
  const spoofedArchive = makeTgz('workdsh-plugin-assets', '9.9.9')
  const spoofedDigest = createHash('sha256').update(spoofedArchive).digest('hex')

  let downloads = 0
  let installs = 0

  // 1. Hash mismatch fails BEFORE mutating profile bundles (dsh-comfyui remains untouched).
  await expect(applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', sha256: 'b'.repeat(64) }],
    downloadArchive: async () => { downloads++; return v1Archive },
    installArchive: async () => { installs++ },
  })).rejects.toThrow('插件包校验失败：acme-notes')
  expect(installs).toBe(0)
  expect(bundlesOf(profile)).toEqual(['@deepseek-ai/dsh-base', 'workdsh-plugin-assets', 'dsh-comfyui', 'member-market-plugin'])

  // 2. Archive internal package.json mismatch is refused before installArchive runs.
  await expect(applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', sha256: spoofedDigest }],
    downloadArchive: async () => spoofedArchive,
    installArchive: async () => { installs++ },
  })).rejects.toThrow('插件包包名不匹配')
  expect(installs).toBe(0)

  // 3. Direct overwrite of a protected core bundle is refused before download.
  const dlBefore = downloads
  await expect(applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [{ id: 'spoof', source: 'uploaded', packageName: 'workdsh-plugin-assets', sha256: spoofedDigest }],
    downloadArchive: async () => { downloads++; return spoofedArchive },
    installArchive: async () => { installs++ },
  })).rejects.toThrow('拒绝覆盖核心受保护插件')
  expect(downloads).toBe(dlBefore)

  // 4. First valid install downloads once and installs once.
  downloads = 0
  installs = 0
  const first = await applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', sha256: v1Digest }],
    downloadArchive: async () => { downloads++; return v1Archive },
    installArchive: async (_path, pkg) => { installs++; markInstalled(profile, pkg) },
  })
  expect(first.downloadedCount).toBe(1)
  expect(first.installedCount).toBe(1)
  expect(bundlesOf(profile)).toContain('acme-notes')
  expect(bundlesOf(profile)).not.toContain('dsh-comfyui')
  expect(bundlesOf(profile)).toContain('member-market-plugin')

  // 5. Re-applying the exact same uploaded plugin performs ZERO downloads and ZERO installs.
  const second = await applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', sha256: v1Digest }],
    downloadArchive: async () => { downloads++; return v1Archive },
    installArchive: async () => { installs++ },
  })
  expect(second.changed).toBe(false)
  expect(second.downloadedCount).toBe(0)
  expect(second.installedCount).toBe(0)
  expect(downloads).toBe(1)
  expect(installs).toBe(1)

  // 6. Upgrading to v2 installs v2 and garbage-collects the old v1 .tgz archive.
  const archivesDir = join(profile, 'org-plugin-archives')
  expect(existsSync(join(archivesDir, `${v1Digest}.tgz`))).toBe(true)
  const third = await applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', sha256: v2Digest }],
    downloadArchive: async () => { downloads++; return v2Archive },
    installArchive: async (_path, pkg) => { installs++; markInstalled(profile, pkg) },
  })
  expect(third.downloadedCount).toBe(1)
  expect(third.installedCount).toBe(1)
  expect(existsSync(join(archivesDir, `${v1Digest}.tgz`))).toBe(false)
  expect(existsSync(join(archivesDir, `${v2Digest}.tgz`))).toBe(true)

  // 7. Removing uploaded plugin disables it in bundles and cleans up its archive.
  await applyOrganizationPlugins({
    home,
    profile,
    composition: policy,
    plugins: [],
    downloadArchive: async () => v2Archive,
    installArchive: async () => { installs++ },
  })
  expect(bundlesOf(profile)).not.toContain('acme-notes')
  expect(bundlesOf(profile)).toContain('member-market-plugin')
  expect(readdirSync(archivesDir)).toEqual([])
})
