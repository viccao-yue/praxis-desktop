# B1-011 pnpm 单工作区，禁用 corepack

日期 2026-12-04。状态：采纳。

## 背景

根早期是 Yarn 4 workspaces，`apps/web` 同时承担「Web 应用」和「整个 `packages/` 的构建宿主」两个身份：14 个包的 build 脚本指向 `apps/web/node_modules/pnpm/bin/pnpm.cjs`，153 个测试文件用 `createRequire('../../../../apps/web/package.json')` 取工具链，校验脚本硬编码 `apps/web/package.json`。删掉该目录，`packages/*/node_modules` 全变断链、`packages/*/dist` 变旧产物、desktop 打不出包。

corepack 是另一个坑：`corepack pnpm …` 会在子环境残留 `COREPACK_ROOT`，生命周期脚本里再调 `pnpm` 时会重新进入 corepack 并撞 `packageManager` 版本校验而失败。

## 决定

- **根 = 唯一 pnpm 工作区**：成员为 `packages/*`、`packages/plugins/*`、`packages/providers/*`、`apps/desktop`、`apps/web`；`nodeLinker: hoisted`。不建嵌套工作区、不建第二个 lockfile、不引入第二个包管理器。
- **永不使用 `corepack`**：需要 pnpm 时解析工作区自带的 pnpm 入口，用 `node <cli>` 直接调用（`pnpm` 同时是根 devDependency，生命周期脚本经 `node_modules/.bin` 解析到同一锁定版本）。
- 根脚本不依赖 yarn；mac 打包与发布改用 `pnpm` / `pnpm exec`，不再经 `corepack yarn`。
- 包与外壳之间只通过**打包产物**交互，不存在「某个 app 目录是共享包的构建宿主」这种拓扑。

## 为什么不选别的

- **保留 yarn 多根**：共享包的依赖由某个 app 目录提供，删除或重命名该目录就全断；且两个包管理器的 hoisting 规则不同，同一份源码在两个树里解析出不同版本。
- **用 `corepack pnpm`**：见背景，被它启动的生命周期脚本必然重入校验失败，且失败信息（版本不匹配）与真正原因（环境变量泄漏）相距很远。
- **把 desktop 并入共享树**：DSH 依赖树上百个包会污染 Electron 打包，升级风险不可控。

## 代价

- 迁移期改动面很大：14 个包的 build 脚本、153 个测试文件的工具链锚点、CI 工作目录、`.gitattributes`、根脚本。
- 部分测试直接依赖 `.pnpm` 目录布局，拓扑变更后要逐个确认语义没变。
- 禁止 corepack 意味着新机器上必须先有 `pnpm`（或走 `node_modules/.bin`），「开箱即用」需要额外一行前置说明。
