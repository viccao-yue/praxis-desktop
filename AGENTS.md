# kaiwu 仓库规则

本仓库是 kaiwu Web 与 Desktop。**同一套**官方 DSH 发布包、**同一份**组合、**同一批** kaiwu 功能包，被两个外壳承载：Desktop 跑 1 份进程，Web 跑 N 份成员进程 + 一个前台门。分叉的只有「份数」和「谁证明身份」。

开工前看 `docs/`：[README](docs/README.md) 文档规则 · [ARCHITECTURE](docs/ARCHITECTURE.md) 现在系统长什么样 · [adr/batch1](docs/adr/batch1) 为什么这么做 · [ROADMAP](docs/proj/ROADMAP.md) 现在做到哪了。

## 红线

1. **一个载体里不得有第二个 DSH 安装实例**：官方源码不得被克隆、引入或编译进产品构建。版本以 `upstream.json` 为唯一真值；改它必须跑 `check:desktop-dsh-alignment` 与 `check:web-dsh-alignment`。macOS Intel 归档沿用 `0.2.1-rc.1`，只提供运行时依赖与命令辅助工具，不得改标记为当前版本，也不得实现自动回退。
2. **共享包只以打包产物（tarball）被外壳消费**，绝不跨边界引兄弟包源码；不建嵌套工作区、不建第二个 lockfile。
3. **成员 home 内不出现 `node_modules`**；额外装的包只落在共享 profile。
4. **不得往官方页面文档里写任何内容**。身份信息、管理入口、退出确认都是 `packages/bundle` 的客户端插件槽位，两个外壳共用同一份实现。
5. **客户端 UI 只走稳定 `data-slot` / `data-*` 属性 + CSS**：不新增组件、不复制官方 markup、故障开放（属性被改名就退回官方外观，不许坏掉）。
6. **补丁只允许官方 `native-workbench-frame-patch` 的两处外框接缝**，按精确版本与校验和锁定；`scripts/praxis/patch-*.mjs` 遇到未知字节 fail closed，保留精确回滚。未授权修改任何其他官方文件。
7. **不得宣称操作系统级隔离**：所有成员 Host 跑在同一 OS 账户下，成员在自己 Host 里起 shell 就能读别人的 home。同理不得宣称「可审计的他人会话」——没有任何界面、API 或代理会替一个成员读别人目录。
8. **组织只是「提供」插件集与模型策略，不实施强制管控**。成员拥有带 shell 的进程，可以给 profile 装东西。措辞一律用「组织提供」。
9. **模型与凭据只在 `/admin`**：组织一份 `models.yml` + `credentials.yaml`，经门层投影；DSH 侧的模型配置面对所有角色关闭。
10. **一个成员一个工作区**：前台拒 `workspace/create`。门只绑 loopback，不要为「方便访问」把 `--bind` 改成对外地址。
11. **直接调 `pnpm`，永不使用 `corepack`**：`COREPACK_ROOT` 残留会让被它启动的生命周期脚本重入版本校验并失败。
12. **组合是单一真源**：`profiles/shared/composition.json` 的列表顺序即 patch 链顺序；改它要过 `check:composition`。组织可在 `optionalBundles`（可选产品包与社区目录包）与 `optionalFeaturePacks` 上按需启停（默认长关项由管理员在 `/admin` 启用）。
13. **验收必须是真的**：界面改动用真实浏览器确认；打包改动用真正的打包运行时跑一遍；构建通过、断言通过、`curl 200` 都不算验收。有未完成的验收项要明说，不得把候选版本宣称已完成。
14. **文档的事实源顺序**：当前代码 > `ARCHITECTURE.md` > 最新有效批次 ADR > `proj/`。计划无权覆盖事实；发现不一致就修平其中之一，不许两边都留着。

## 环境与命令

- Node.js `>=24.9.0`、pnpm `11.28.5`（根 `packageManager`）；`pnpm install --frozen-lockfile`。
- `pnpm dev`（桌面开发）· `pnpm build` · `pnpm test` · `pnpm typecheck` · `pnpm check`（完整无头门禁）· `pnpm run build:packages` / `typecheck:packages`。
- 图形化应用启动必须显式触发；构建、类型检查、单测与 Loader 冒烟必须保持无头安全（headless-safe）。

## Web 快速启动

- 一键：根目录 `启动网页版.bat`（Windows）/ `start-web.sh`（macOS/Linux）。Web 两档：无参起门并开浏览器、`check`（或 `检查`）只查环境。Desktop 开发版（`pnpm dev`，不打包）由根目录 `启动桌面版.bat` 单独拉起；两者与 `无需点我_启动器公用代码.bat` 均统一委托给 `scripts/start-launcher.mjs`（全部中文文案、环境检查、依赖安装、同步安装根与控制台 Raw Mode 拦截单次 Ctrl+C 优雅退出；缺少 Node 时走 `scripts/no-node-hint.ps1`），不得互相调用。`start-web.sh` 仍保留 `desktop` 档。**Windows `.bat` 文件名可用中文，但文件内容必须严格纯 ASCII + CRLF（且仅含 `@echo off`、`chcp 65001 >nul` 及纯 ASCII 引导）**——Windows `cmd.exe` 在 `chcp 65001` 下解析含多字节 UTF-8 的 `.bat` 会发生 512 字节块偏移错位，把注释/文案拆成无效命令报错。`start-web.sh` 只写过、未在 macOS 实机验证。
- 手动等价：`pnpm install --frozen-lockfile` → `pnpm web --port 39077 --bind 127.0.0.1`（先同步安装根再起门）。给脚本传参**不要**加 `--`。
- 安装根只有一个：`apps/desktop/build/workdsh-runtime/profiles/kaiwu`，只由 `pnpm runtime`（`scripts/sync-runtime.mjs`）从当前源码同步；`启动*.bat`、`pnpm web`、`pnpm dev` 启动前都会跑它。按内容指纹只编改过的包、只重打变了的包、只换装变了的包（无变化不到 1 秒，改一个插件约一分钟），最后核对安装根里每个自有包都是当前源码打出的那个，对不上就失败。要换包时 Desktop 或 Web 成员 Host 正在用安装根会直接报错，先关掉。依赖声明或官方版本变了自动全量重装；`WORKDSH_PREPARE_FULL=1 pnpm runtime` 强制全量。`prepare:workdsh-runtime` 不再有默认发布目录，发布候选走 `pnpm release:pack`。
- 实例目录默认 `.praxis-web`（已 gitignore）：首次启动由进程播种 `owner` 并把一次性口令打到控制台、写进 `<instance>/bootstrap.txt`（没有 `/setup`，页面不发所有权）；用它登录后必须先设自己的密码。之后成员用「账号 + 口令」登录，新账号由 owner/admin 在 `/admin` 签发一次性口令。
- 判断门活着：`GET http://127.0.0.1:39077/health` 返回 200 且带 `dshVersion` / `bundles`；`/admin/self` 的 200 与 403 是「我能否管理」的权威探针。
- 改了任何 kaiwu 包：停门 → 重新起门（自动同步）。成员 Host 冷启动要几十秒；门重启会连带结束所有成员 Host。
- 清理残留：`Stop-Process -Force` 关掉门会把成员 `host.mjs` 留在 39400 起的端口上，用 `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'praxis-host\\host\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }` 收掉。

## 分支与发布

- 只保留**一条**长期产品分支：GitHub 默认分支（当前 `main`）。不维护 `main`/`master` 并行线。
- 开发与迁移分支都是临时的。每一项被接受的变更都要经评审的 Pull Request 合回默认分支；检查全绿且提交已合入之前，不得视为已交付。
- 发布 tag 只能从默认分支可达的提交创建；每个 tag 必须有非空的 `.github/release-notes/desktop-v<TAG>.md`。
- 临时分支在合并且于默认分支上验证通过后删除；仅在工作仍在评审时保留，切勿删除独有的提交历史。
- 需要重命名默认分支时，先同步 GitHub 设置、CI、网站部署、发布触发与文档，再删旧分支。

## 提交内容

- `apps/desktop/` 是唯一的 Desktop 源码与发布工作区；`apps/web/` 是唯一的 Web 外壳。不要重新引入复制版包或第二个应用。
- 保留面向用户的 README 内容，新增内容整理进对应章节。开发日志、原始验收证据、凭据与生成的安装包不属于提交内容。
