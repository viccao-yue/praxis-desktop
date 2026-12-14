#!/usr/bin/env node
/**
 * Build & package the offline Linux x86_64 Docker delivery bundle
 * (`kaiwu-praxis-web-v<version>-linux-x64.tar.gz` + optional nginx:stable + compose/nginx templates + SHA256SUMS).
 *
 * Must be executed on an x86_64 Linux build machine (such as 10.10.1.61) because native addons
 * (`node-pty`, `sharp`, `@napi-rs/canvas`, `dsh-mnemon`, `@deepseek-ai/libreoffice-kit-wasm`)
 * must match the customer's Hygon / openEuler Linux x86_64 target architecture.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, chmodSync, createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'apps', 'web', 'package.json'), 'utf8'))
const defaultVersion = pkg.version || '0.2.0'

const USAGE = `kaiwu praxis-neo Linux x86_64 Docker 离线打包脚本

用法（请在同架构 Linux x86_64 如 10.10.1.61 上执行）:
  node scripts/package-web-docker.mjs [选项]

选项:
  --out <dir>              离线交付产物输出目录（默认 release-out/web-docker-v<ver>）
  --tag <name:ver>         业务镜像标签（默认 kaiwu-praxis-web:<ver>）
  --node-image <image>     Dockerfile 构建参数 NODE_IMAGE（如 docker.m.daocloud.io/library/node:24.21.0-bookworm-slim）
  --nginx-image <image>    一并导出的源 nginx 镜像（会重新打标为 nginx:stable，默认 nginx:stable）
  --skip-nginx             仅打包 kaiwu-praxis-web 镜像，不拉取/导出 nginx 镜像
  --skip-build             跳过 docker build，直接对已存在的 --tag 执行 docker save
  --apt-mirror <url>       Dockerfile 构建参数 APT_MIRROR（如 http://mirrors.ustc.edu.cn，不带 /debian 后缀）
  --npm-registry <url>     Dockerfile 构建参数 NPM_REGISTRY（如 https://registry.npmmirror.com）
  --allow-foreign-arch     允许非 linux/x64 主机跳过架构拦截（仅调试用）
  --help, -h               显示帮助
`

function parseArgs(argv) {
  const opts = {
    out: join(ROOT, 'release-out', `web-docker-v${defaultVersion}`),
    tag: `kaiwu-praxis-web:${defaultVersion}`,
    nodeImage: '',
    nginxImage: 'nginx:stable',
    skipNginx: false,
    skipBuild: false,
    aptMirror: '',
    npmRegistry: '',
    allowForeignArch: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const nextVal = () => {
      const val = argv[i + 1]
      if (!val || val.startsWith('--')) throw new Error(`${flag} 需要参数值`)
      i += 1
      return val
    }
    if (flag === '--help' || flag === '-h') opts.help = true
    else if (flag === '--skip-nginx') opts.skipNginx = true
    else if (flag === '--skip-build') opts.skipBuild = true
    else if (flag === '--allow-foreign-arch') opts.allowForeignArch = true
    else if (flag === '--out') opts.out = resolve(nextVal())
    else if (flag === '--tag') opts.tag = nextVal()
    else if (flag === '--node-image') opts.nodeImage = nextVal()
    else if (flag === '--nginx-image') opts.nginxImage = nextVal()
    else if (flag === '--apt-mirror') opts.aptMirror = nextVal()
    else if (flag === '--npm-registry') opts.npmRegistry = nextVal()
    else throw new Error(`未知参数：${flag}\n\n${USAGE}`)
  }
  return opts
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with code ${result.status}`)
}

async function sha256File(path) {
  return await new Promise((res, rej) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => res(hash.digest('hex')))
    stream.on('error', rej)
  })
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }
  if (!opts.allowForeignArch && (process.platform !== 'linux' || process.arch !== 'x64')) {
    throw new Error(
      `当前宿主机为 ${process.platform}/${process.arch}。生产容器镜像包含原生库，必须在同构 Linux x86_64 构建机（如 10.10.1.61）执行此脚本（如确需跳过请加 --allow-foreign-arch）。`,
    )
  }

  mkdirSync(opts.out, { recursive: true })

  if (!opts.skipBuild) {
    const buildArgs = ['build', '-f', 'docker/web/Dockerfile', '-t', opts.tag]
    if (opts.nodeImage) buildArgs.push('--build-arg', `NODE_IMAGE=${opts.nodeImage}`)
    if (opts.aptMirror) buildArgs.push('--build-arg', `APT_MIRROR=${opts.aptMirror}`)
    if (opts.npmRegistry) buildArgs.push('--build-arg', `NPM_REGISTRY=${opts.npmRegistry}`)
    buildArgs.push('.')
    console.log(`[package-web-docker] building ${opts.tag} ...`)
    run('docker', buildArgs)
  }

  const saveTargets = [opts.tag]
  if (!opts.tag.endsWith(':latest')) {
    run('docker', ['tag', opts.tag, 'kaiwu-praxis-web:latest'])
    saveTargets.push('kaiwu-praxis-web:latest')
  }
  const appArchive = `kaiwu-praxis-web-v${defaultVersion}-linux-x64.tar.gz`
  const appArchivePath = join(opts.out, appArchive)
  console.log(`[package-web-docker] exporting ${saveTargets.join(', ')} -> ${appArchivePath} ...`)
  const quotedTargets = saveTargets.map(t => JSON.stringify(t)).join(' ')
  run('sh', ['-c', `docker save ${quotedTargets} | gzip -c > ${JSON.stringify(appArchivePath)}`])

  const exportedArchives = [appArchive]
  if (!opts.skipNginx) {
    const check = spawnSync('docker', ['image', 'inspect', opts.nginxImage], { stdio: 'ignore' })
    if (check.status !== 0) {
      console.log(`[package-web-docker] pulling ${opts.nginxImage} ...`)
      run('docker', ['pull', opts.nginxImage])
    }
    if (opts.nginxImage !== 'nginx:stable') {
      run('docker', ['tag', opts.nginxImage, 'nginx:stable'])
    }
    const nginxArchive = 'kaiwu-nginx-stable-linux-x64.tar.gz'
    const nginxArchivePath = join(opts.out, nginxArchive)
    console.log(`[package-web-docker] exporting nginx:stable -> ${nginxArchivePath} ...`)
    run('sh', ['-c', `docker save nginx:stable | gzip -c > ${JSON.stringify(nginxArchivePath)}`])
    exportedArchives.push(nginxArchive)
  }

  // Bundle deployment templates cleanly alongside the tarballs.
  copyFileSync(join(ROOT, 'deploy/docker/compose.yml'), join(opts.out, 'compose.yml'))
  copyFileSync(join(ROOT, 'deploy/docker/nginx.conf.example'), join(opts.out, 'nginx.conf.example'))
  copyFileSync(join(ROOT, 'deploy/docker/deploy.sh'), join(opts.out, 'deploy.sh'))
  try {
    chmodSync(join(opts.out, 'deploy.sh'), 0o755)
  } catch {
    // Ignore on filesystems without POSIX mode bits.
  }
  copyFileSync(join(ROOT, 'deploy/docker/README.md'), join(opts.out, 'README.md'))
  copyFileSync(join(ROOT, 'deploy/docker/部署与运维指南.md'), join(opts.out, '部署与运维指南.md'))

  const sumLines = []
  for (const name of [...exportedArchives, 'compose.yml', 'nginx.conf.example', 'deploy.sh', 'README.md', '部署与运维指南.md']) {
    const hex = await sha256File(join(opts.out, name))
    sumLines.push(`${hex}  ${name}`)
  }
  writeFileSync(join(opts.out, 'SHA256SUMS'), `${sumLines.join('\n')}\n`)
  console.log(`[package-web-docker] done! Output written to ${opts.out}`)
}

main().catch(error => {
  process.stderr.write(`[package-web-docker] failed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
