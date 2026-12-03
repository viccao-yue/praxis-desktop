# P0：构建宿主归位

本文件是 P0 的执行清单。P0 只做一件事：让 `packages/` 不再依赖 `apps/web`，
并让 desktop 与未来的 Web 壳消费同一个构建产物。

## 现状（三处红）

| 症状 | 原因 |
|---|---|
| `yarn check:web-dsh-alignment` 直接抛 `ENOENT apps/web/package.json` | 校验脚本硬编码 web 清单 |
| `packages/*/node_modules` 全为断链；`packages/*/dist` 是旧产物 | 依赖与构建由 `apps/web` 的 pnpm 根提供，该目录已清空 |
| desktop 打不出包 | `pack-workdsh-profile.mjs <built-source>` 需要 `<source>/node_modules/pnpm` 与 `<source>/scripts/official-web-clients.mjs` |

也就是说 `apps/web` 曾经既是「Web 应用」又是「整个 packages 的构建宿主」。这就是要拆掉的坏头。

## 目标拓扑（推荐 A）

**A. pnpm 根上移 + yarn 收缩进 `apps/desktop`**

- 仓库根 = pnpm workspace 根，成员 `packages/*`、`apps/web`。
- `apps/desktop` 自带 yarn 工程（`yarn.lock`、`.yarnrc.yml` 随之下移），与 DSH 依赖树彻底隔离。
- 根 `package.json` 的脚本改为转发：`corepack yarn --cwd apps/desktop <script>`。
- profile 安装仍用锁定的 pnpm（`npx pnpm@<version>`），与 workspace 无关。

代价：仓库根脚本入口语义变化，AGENTS.md 与 README 需同步；收益：152+ 个测试锚点只改路径不变语义，
desktop 不受上百个 DSH 包污染。

**B. 全部并入根 yarn workspace**（不推荐）

单一包管理器，但 `yarn.lock` 需大改，`pnpm pack` / `autoInstallPeers` / `overrides` 需替代方案，
且 desktop 与 DSH 依赖树共享 hoisting，升级风险显著上升。

## 机械改动面

### 1. 包清单（14 个 build 脚本指向 `apps/web`）

```
packages/bundle                     packages/plugins/office
packages/plugins/activity           packages/plugins/projects
packages/plugins/connectors         packages/plugins/quality-analysis
packages/plugins/enterprise-collaboration  packages/plugins/skills
packages/plugins/experts            packages/plugins/workbenches
packages/plugins/library            packages/providers/browser-session
packages/tabular                    packages/providers/identity-enterprise
```

每处包含两种引用：`<root>/apps/web/node_modules/pnpm/bin/pnpm.cjs`（改为工作区内的 pnpm）
与 `<root>/apps/web/scripts/build-*.mjs`（移入 `packages/tooling/scripts/`）。

### 2. 测试锚点（153 个文件）

| 包 | 文件数 |
|---|---|
| `packages/plugins/workbenches/tests` | 90 |
| `packages/plugins/quality-analysis/tests` | 54 |
| `packages/plugins/library/tests` | 5 |
| `packages/plugins/office/tests` | 1 |
| `packages/plugins/projects/tests` | 1 |
| `packages/providers/browser-session/tests` | 1 |
| `packages/bundle/tests` | 1 |

统一形态是 `createRequire(new URL('../../../../apps/web/package.json', import.meta.url))`
（用于取 `esbuild`、官方 DSH 包与 `.pnpm` 布局）。替换为唯一的工具链锚点，
并保留 `.pnpm` 相关路径语义（`workbenches` 与 `quality-analysis` 有直接依赖 `.pnpm` 的用例）。

### 3. 根脚本与校验

| 文件 | 需要 |
|---|---|
| `scripts/verify-web-desktop-dsh-alignment.mjs` | web 清单改为工作区成员；缺清单时报错文案指向新位置 |
| `scripts/check-local-web-plan.mjs` | 保持「docs 缺失则跳过」 |
| `scripts/verify-delivery-paths.mjs` | `PACKAGE_DIRECTORIES` 已是 `../../packages/*`，伴随锚点变更同步 |
| `scripts/verify-layout.mjs` | 断言 `workspaces === ['apps/desktop']`，随拓扑变更更新 |
| `apps/desktop/scripts/pack-workdsh-profile.mjs` | `<source>` 参数由 `apps/web` 改为仓库根；`official-web-clients.mjs` 移入 `packages/tooling` |
| `apps/desktop/README*.md` | 三条命令的路径 |

### 4. CI

| Job | 需要 |
|---|---|
| `web-source-check` | `working-directory: apps/web` + `pnpm install` 改为仓库根；测试路径同步 |
| `enterprise-plugin` | 同上；`pack-enterprise-connection.mjs` 路径 |
| `changes` 的路径分类 | `^(apps/web/\|packages/\|profiles/)` 已覆盖，确认不改 |

## 验收

1. `yarn check` 全绿（含 `check:web-dsh-alignment`、`check:layout`）。
2. `packages/*` 全部 `build` + `typecheck` + 全量测试通过。
3. `node scripts/package-desktop-release.mjs --source=local` 能走完打包。
4. desktop 已装用户的 `.workdsh-desktop-*` 标记文件语义不变（升级不触发重装）。

## 风险

- **不可改名**：`.workdsh-host/bin.js`、补丁层顺序、`.workdsh-desktop-base.json` 等标记文件。
- **`.pnpm` 语义**：部分测试依赖 `.pnpm` 目录布局；拓扑变更后需逐个确认。
- **回滚**：P0 落在独立分支，验收未过不合并；desktop 现有 `dist/` 与已装用户不受影响。
