import { afterEach, expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyBundledOrganizationPlugins,
  applyOrganizationPlugins,
  organizationPluginFingerprint,
  parseOrganizationPlugins,
  pluginArchiveApiPath,
} from '../src/enterprise-tooling-plugins.ts'

const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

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

test('member tooling plugin payload parses bundled and uploaded rows', () => {
  const plugins = parseOrganizationPlugins({
    fingerprint: 'abc',
    plugins: [
      { id: 'dsh-mineru', source: 'bundled', packageName: 'dsh-mineru', version: '0.1.15' },
      { id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', version: '1.0.0', sha256: 'a'.repeat(64) },
    ],
  })
  expect(plugins).toEqual([
    { id: 'dsh-mineru', source: 'bundled', packageName: 'dsh-mineru', version: '0.1.15' },
    { id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', version: '1.0.0', sha256: 'a'.repeat(64) },
  ])
  expect(parseOrganizationPlugins({ fingerprint: 'abc', mcps: [], skills: [] })).toBeUndefined()
  expect(() => parseOrganizationPlugins({ plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes' }] })).toThrow(/invalid/)
  expect(pluginArchiveApiPath('dsh-mineru')).toBe('/api/member/tooling/plugins/dsh-mineru/archive')
  expect(organizationPluginFingerprint(plugins!)).toHaveLength(64)
})

test('bundled organization plugins toggle Profile bundles and leave marketplace plugins alone', () => {
  const { profile } = profileHome([
    '@deepseek-ai/dsh-base',
    'workdsh-plugin-connectors',
    'workdsh-plugin-skills',
    'workdsh-plugin-experts',
    'dsh-mineru',
    'workdsh-enterprise-connection',
    'member-market-plugin',
  ])
  applyBundledOrganizationPlugins(profile, [
    { id: 'workdsh-plugin-experts', source: 'bundled', packageName: 'workdsh-plugin-experts' },
  ])
  expect(bundlesOf(profile)).toEqual([
    '@deepseek-ai/dsh-base',
    'workdsh-plugin-connectors',
    'workdsh-plugin-skills',
    'workdsh-plugin-experts',
    'workdsh-enterprise-connection',
    'member-market-plugin',
  ])
  applyBundledOrganizationPlugins(profile, [
    { id: 'workdsh-plugin-experts', source: 'bundled', packageName: 'workdsh-plugin-experts' },
    { id: 'dsh-mineru', source: 'bundled', packageName: 'dsh-mineru' },
  ])
  expect(bundlesOf(profile)).toContain('dsh-mineru')
  expect(bundlesOf(profile)).toContain('member-market-plugin')
})

test('uploaded plugin hash mismatch refuses install and keeps previous bundles', async () => {
  const { home, profile } = profileHome(['@deepseek-ai/dsh-base', 'member-market-plugin'])
  const archive = Buffer.from('plugin-bytes')
  const digest = createHash('sha256').update(archive).digest('hex')
  let installs = 0
  await expect(applyOrganizationPlugins({
    home,
    profile,
    plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', sha256: 'b'.repeat(64) }],
    downloadArchive: async () => archive,
    installArchive: async () => { installs++ },
  })).rejects.toThrow('插件包校验失败：acme-notes')
  expect(installs).toBe(0)
  expect(bundlesOf(profile)).toEqual(['@deepseek-ai/dsh-base', 'member-market-plugin'])

  await applyOrganizationPlugins({
    home,
    profile,
    plugins: [{ id: 'acme-notes', source: 'uploaded', packageName: 'acme-notes', sha256: digest }],
    downloadArchive: async () => archive,
    installArchive: async () => { installs++ },
  })
  expect(installs).toBe(1)
  expect(bundlesOf(profile)).toContain('acme-notes')
  expect(bundlesOf(profile)).toContain('member-market-plugin')

  await applyOrganizationPlugins({
    home,
    profile,
    plugins: [],
    downloadArchive: async () => archive,
    installArchive: async () => { installs++ },
  })
  expect(bundlesOf(profile)).not.toContain('acme-notes')
  expect(bundlesOf(profile)).toContain('member-market-plugin')
})
