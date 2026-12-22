import { describe, expect, it } from 'vitest'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, type Stats } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { normalizeAsarEntry, packagedNodeInvocation, verifyPackagedOwnedExports } from '../scripts/verify-workdsh-carrier.ts'

// Use electron-builder's real matcher without importing its unrelated target
// declaration graph (the published SnapOptions declaration has a missing file).
const { FileMatcher } = createRequire(import.meta.url)('app-builder-lib/out/fileMatcher.js') as {
  FileMatcher: new (from: string, to: string, expand: (pattern: string) => string, patterns: string[]) => {
    createFilter(): (path: string, stat: Stats) => boolean
  }
}

describe('ASAR inventory paths', () => {
  it('recognizes the Electron entry point on Windows and macOS', () => {
    expect(normalizeAsarEntry('\\lib\\workdsh-main.js')).toBe('lib/workdsh-main.js')
    expect(normalizeAsarEntry('/lib/workdsh-main.js')).toBe('lib/workdsh-main.js')
    expect(normalizeAsarEntry('\\node_modules\\@deepseek-ai\\dsh\\package.json'))
      .toBe('node_modules/@deepseek-ai/dsh/package.json')
  })
})

describe('packaged Node Hardened Runtime entitlements', () => {
  it('includes allow-unsigned-executable-memory for Intel V8 under Hardened Runtime', () => {
    const plist = readFileSync(new URL('../scripts/node-runtime-entitlements.plist', import.meta.url), 'utf8')
    expect(plist).toContain('com.apple.security.cs.allow-jit')
    expect(plist).toContain('com.apple.security.cs.allow-unsigned-executable-memory')
    expect(plist).toContain('com.apple.security.cs.disable-library-validation')
  })
})

describe('packaged Node cross-arch invocation', () => {
  it('wraps x64 Node with arch -x86_64 and extends timeouts on arm64 macOS hosts', () => {
    const node = '/tmp/packaged-node'
    const same = packagedNodeInvocation(node, ['--version'], {
      expectedArch: 'arm64',
      hostArch: 'arm64',
      platform: 'darwin',
      timeout: 30_000,
    })
    expect(same).toEqual({ command: node, argv: ['--version'], timeout: 30_000 })

    const cross = packagedNodeInvocation(node, ['--version'], {
      expectedArch: 'x64',
      hostArch: 'arm64',
      platform: 'darwin',
      timeout: 30_000,
      archHelperExists: true,
    })
    expect(cross).toEqual({
      command: '/usr/bin/arch',
      argv: ['-x86_64', node, '--version'],
      timeout: 180_000,
    })
  })
})

describe('final copied public SDK exports', () => {
  it('uses the real resource filter to drop runtime-only extras, preserve owned SDK declarations, and reject a missing copied SDK type', () => {
    const root = mkdtempSync(join(tmpdir(), 'workdsh-copied-sdk-'))
    const source = join(root, 'build/workdsh-runtime')
    const resources = join(root, 'kaiwu.app/Contents/Resources/workdsh-runtime')
    const relativeProfile = 'profiles/kaiwu'
    const sdk = 'workdsh-plugin-workbenches'
    const relativePackage = join(relativeProfile, 'node_modules', sdk)
    try {
      const files: Record<string, string> = {
        'package.json': JSON.stringify({ name: sdk, exports: {
          '.': { types: './dist/index.d.ts', default: './dist/index.js' },
          './client': { types: './dist/client.d.mts', default: './dist/client.browser.js' },
          './compat': { types: './dist/compat.d.cts', default: './dist/compat.cjs' },
        } }),
        'dist/index.d.ts': 'export interface Host {}',
        'dist/index.js': 'export {};',
        'dist/client.d.mts': 'export interface Client {}',
        'dist/client.browser.js': '',
        'dist/compat.d.cts': 'export interface Compat {}',
        'dist/compat.cjs': 'module.exports={};',
      }
      for (const [file, text] of Object.entries(files)) {
        const target = join(source, relativePackage, file)
        mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, text)
      }
      const officialType = join(relativeProfile, 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/index.d.ts')
      mkdirSync(dirname(join(source, officialType)), { recursive: true })
      writeFileSync(join(source, officialType), 'export interface OfficialConversation {}')
      const officialMap = join(relativeProfile, 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/index.js.map')
      mkdirSync(dirname(join(source, officialMap)), { recursive: true })
      writeFileSync(join(source, officialMap), '{}')
      const officialJs = join(relativeProfile, 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/index.js')
      writeFileSync(join(source, officialJs), 'export {}')
      const storeFile = join(relativeProfile, 'node_modules/.pnpm/js-yaml@4.1.0/node_modules/js-yaml/index.js')
      mkdirSync(dirname(join(source, storeFile)), { recursive: true })
      writeFileSync(join(source, storeFile), 'module.exports = {}')
      const nestedOwnedType = join(relativeProfile, 'node_modules/workdsh-enterprise-connection/node_modules/workdsh-provider-identity-enterprise/index.d.ts')
      mkdirSync(dirname(join(source, nestedOwnedType)), { recursive: true })
      writeFileSync(join(source, nestedOwnedType), 'export interface Identity {}')
      const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
        build: { extraResources: Array<{ from: string; filter?: string[] }> }
      }
      const patterns = manifest.build.extraResources.find(item => item.from === 'build/workdsh-runtime')?.filter
      expect(patterns).toBeDefined()
      const filter = new FileMatcher(source, resources, pattern => pattern, patterns!).createFilter()
      cpSync(source, resources, { recursive: true, filter: path => path === source || filter(path, lstatSync(path)) })
      const copiedProfile = join(resources, relativeProfile)
      expect(() => verifyPackagedOwnedExports(copiedProfile, [sdk])).not.toThrow()
      expect(readFileSync(join(resources, nestedOwnedType), 'utf8')).toContain('Identity')
      expect(readFileSync(join(resources, officialJs), 'utf8')).toContain('export')
      expect(() => readFileSync(join(resources, officialType))).toThrow()
      expect(() => readFileSync(join(resources, officialMap))).toThrow()
      expect(() => readFileSync(join(resources, storeFile))).toThrow()
      rmSync(join(resources, relativePackage, 'dist/index.d.ts'))
      expect(() => verifyPackagedOwnedExports(copiedProfile, [sdk])).toThrow('Missing built export ./dist/index.d.ts')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
