import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const readJson = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'))
const readText = path => readFileSync(resolve(root, path), 'utf8')
const run = (command, args, cwd = root) => execFileSync(command, args, {
  cwd,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim()
const fail = message => { throw new Error(`verify-layout: ${message}`) }

const workspace = readJson('package.json')
const upstream = readJson('upstream.json')
const stablePlugin = readJson('apps/desktop/package.json')

if (stablePlugin.name !== 'dsh-plugin-desktop') fail('the stable Desktop workspace must retain dsh-plugin-desktop')
if (upstream.distribution !== 'published-packages-and-desktop-release' || typeof upstream.version !== 'string') {
  fail('the official release distribution and version must be recorded')
}

// One package manager, one lockfile, one workspace: shared packages and every
// shell are members of the same pnpm workspace.
if (typeof workspace.packageManager !== 'string' || !/^pnpm@\d+\.\d+\.\d+$/u.test(workspace.packageManager)) {
  fail('the product workspace must pin an exact pnpm release')
}
if (!existsSync(resolve(root, 'pnpm-workspace.yaml'))) fail('the product workspace must declare pnpm-workspace.yaml')
if (existsSync(resolve(root, 'pnpm-lock.yaml')) === false) fail('the product workspace must commit pnpm-lock.yaml')
for (const legacy of ['yarn.lock', '.yarnrc.yml', '.yarn', 'apps/desktop/yarn.lock', 'apps/desktop/.yarnrc.yml']) {
  if (existsSync(resolve(root, legacy))) fail(`${legacy} must not exist: the product uses pnpm only`)
}

const memberBlock = readText('pnpm-workspace.yaml').split(/\r?\n/u)
const memberStart = memberBlock.findIndex(line => /^packages:\s*$/u.test(line))
if (memberStart === -1) fail('pnpm-workspace.yaml must declare its members under packages:')
const members = []
for (const line of memberBlock.slice(memberStart + 1)) {
  const match = /^\s+-\s*'([^']+)'\s*$/u.exec(line)
  if (match === null) {
    if (/^\S/u.test(line)) break
    continue
  }
  members.push(match[1])
}
const expectedMembers = ['packages/*', 'packages/plugins/*', 'packages/providers/*', 'apps/desktop', 'apps/web']
for (const expected of expectedMembers) {
  if (!members.includes(expected)) fail(`the workspace must include ${expected}`)
}
for (const member of members) {
  if (!expectedMembers.includes(member)) fail(`the workspace must not include an unreviewed member: ${member}`)
}

for (const [name, manifest] of [['dsh-plugin-desktop', stablePlugin]]) {
  if (manifest.packageManager !== undefined) fail(`${name} must inherit the workspace pnpm release`)
}
const claudePath = resolve(root, 'CLAUDE.md')
const claudeStat = lstatSync(claudePath)
// Windows checkouts materialize the symlink as a regular file holding the
// target name; accept both forms so the pointer stays verified on every host.
const claudeTarget = claudeStat.isSymbolicLink()
  ? readlinkSync(claudePath)
  : readFileSync(claudePath, 'utf8').trim()
if (claudeTarget !== 'AGENTS.md') {
  fail('CLAUDE.md must link to the outer repository AGENTS.md')
}
for (const [owner, manifest] of [
  ['root', workspace],
  ['stable desktop', stablePlugin],
]) {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'resolutions']) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (typeof range !== 'string') continue
      if (/^(?:workspace|portal|link):/u.test(range)
        || (range.startsWith('file:') && range.includes('deepseek-harness'))) {
        fail(`${owner} ${field}.${name} bypasses the published DSH package boundary`)
      }
    }
  }
}

if (run('git', ['ls-files', '--stage', '--', 'deepseek-harness']).startsWith('160000')) fail('Official source must not be a build dependency')
if (Object.keys(stablePlugin.dependencies ?? {}).some(name => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))) {
  fail('the Electron carrier must not directly depend on a second DSH runtime')
}

process.stdout.write(`verify-layout: one pnpm workspace, one Electron carrier and official release ${upstream.version} are consistent\n`)
