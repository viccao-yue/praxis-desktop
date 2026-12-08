import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
/** Build one external delivery archive; never add it to the base Desktop manifest. */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'

// Windows' own bsdtar: Git's GNU tar on PATH reads "C:\..." as a remote host.
const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
const root = resolve(import.meta.dirname, '../../..')
// Run the workspace-pinned pnpm through the current Node binary. Going through
// `corepack pnpm` would re-enter corepack from a nested script and fail the
// packageManager version gate.
const pnpmManifest = createRequire(import.meta.url).resolve('pnpm')
const pnpmCli = join(dirname(pnpmManifest), JSON.parse(readFileSync(pnpmManifest, 'utf8')).bin.pnpm)
function runPnpm(args, options = {}) {
  return execFileSync(process.execPath, [pnpmCli, ...args], options)
}

const source = resolve(import.meta.dirname, '../../../packages/enterprise-connection')
const output = resolve(process.argv[2] ?? '/private/tmp/workdsh-enterprise-delivery')
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(tmpdir(), 'enterprise-delivery-'))
cpSync(source, stage, { recursive: true, filter: p => !p.includes('/node_modules') && !p.includes('\\node_modules') })
const packages = {
  'workdsh-provider-identity-enterprise': '../../../packages/providers/identity-enterprise',
  'workdsh-plugin-enterprise-collaboration': '../../../packages/plugins/enterprise-collaboration',
}
for (const [name, path] of Object.entries(packages)) {
  runPnpm(['--filter', name, 'build'], { cwd: root, stdio: 'pipe' })
  const directory = resolve(import.meta.dirname, path)
  const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  runPnpm(['--filter', name, 'pack', '--pack-destination', stage], { cwd: root, stdio: 'pipe' })
  const target = join(stage, 'node_modules', name)
  mkdirSync(target, { recursive: true })
  execFileSync(tar, ['-xzf', join(stage, name + '-' + pkg.version + '.tgz'), '--strip-components=1', '-C', target])
}
const browser = readFileSync(resolve(import.meta.dirname, packages['workdsh-provider-identity-enterprise'], 'dist/client.browser.js'), 'utf8')
writeFileSync(join(stage, 'client.browser.js'), browser.replace('id: "workdsh-provider-identity-enterprise"', 'id: "workdsh-enterprise-connection"'))
writeFileSync(join(stage, 'pnpm-workspace.yaml'), 'nodeLinker: hoisted\n')
runPnpm(['pack', '--pack-destination', output], { cwd: stage, stdio: 'inherit' })

const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
const filename = pkg.name + '-' + pkg.version + '.tgz'
const archive = readFileSync(join(output, filename))
const metadata = {
  kind: 'workdsh-enterprise-plugin',
  name: pkg.name,
  version: pkg.version,
  dshVersion: pkg.peerDependencies['@deepseek-ai/dsh'],
  sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim(),
  filename,
  bytes: archive.length,
  sha256: createHash('sha256').update(archive).digest('hex'),
  components: pkg.dependencies,
}
writeFileSync(join(output, 'enterprise-plugin-manifest.json'), JSON.stringify(metadata, null, 2) + '\n')