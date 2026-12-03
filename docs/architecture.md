# 架构盘点（2026-12-03）

> review 用。每条都带证据文件；标「实测」的是本机真跑出来的。
> 结论先给：**共享的是「组合 + 安装根 + 产品行 + 六个业务插件 + 治理栈」，不共享的是「载体、打包、安装根构建、行集合、前台/组织数据」。**
> 最容易出问题的地方是第 6 节 R1/R2：两端各有一套 patch 拼装方式，已经造成过一次「装上但不在场」。

## 0. 一个模型，两个壳

| 事实 | Desktop | Web |
|---|---|---|
| 隔离单位 | 1 个进程 + 1 个 `DSH_HOME` | **1 个成员 = 1 个进程 + 1 个 `DSH_HOME`**，前台做身份与路由 |
| bundle 列表 | 25（组合的 24 + `workdsh-enterprise-connection`） | 24（与 Desktop 同一份 `composition.json`） |
| profile 依赖 | 安装根自带 `node_modules` | **0 dependencies**，靠安装根锚点解析（实测 boot receipt `mounted 24 / skipped 0`） |
| 组织边界 | 单用户，无组织层 | 一个组织 = 一个实例：一份 `credentials.yaml`、一份 `models.yml`、一份组合 |
| 身份来源 | `workdsh-provider-identity-local`（`local-user` / `local-personal` / 本地个人空间） | 同一个 provider，值来自名册：`<memberId>` / `<orgId>` / `role` / `organizationKind: team` |

证据：`profiles/shared/composition.json`、`apps/desktop/build/workdsh-runtime/profiles/kaiwu/{package.json,cordis.patch.yml}`、`.praxis-web/members/<id>/home/profiles/web/{package.json,cordis.patch.yml}`、`apps/web/src/instance.mjs:177`。

## 0.5 物理边界（Web 的硬事实，先同意这六条再谈功能）

Web 是**服务器上的 harness**，员工只开网页、不装东西。因此：

| # | 事实 | 证据 |
|---|---|---|
| 1 | 成员 Host 进程跑在**服务器**上，文件读写、命令、浏览器全在服务器。员工本机的磁盘对 Web **不可达** | `supervisor.mjs:173-181`（`spawn(node, [launcher], { cwd: home, env: { DSH_HOME: home } })`） |
| 2 | 浏览器只提供了一个**上传**通道：用户选文件 → 浏览器读字节 → 传到服务器。那是**拷贝**，不是访问 | `file-upload` / `ui-file-drag` 行 |
| 3 | 「添加工作区」在服务器上会挂成**浏览服务器文件系统**的对话框，不是本机文件夹对话框 | `dsh-web-app` 补丁 `directory-picker: @deepseek-ai/dsh-host-directory-picker-auto`（有显示器挂 `-native`，无显示器/SSH 挂 `-browse`） |
| 4 | 沙箱根 = 该成员的 home；默认工作区 = `<home>/documents` | `dsh-base` 补丁 `sandbox-policy: { workspaceRoot: process.cwd() }` + `supervisor.mjs` 的 `cwd: home`；`instance.mjs` 的 `workspace-controller.documentsDirectory` |
| 5 | **所有成员 host 以同一个操作系统用户运行**。一人一 home 是**文件层面的约定**，不是 OS 边界；成员自己起的 shell 能读到别的成员 home | `supervisor.mjs` 只设 `DSH_HOME`，不改用户；`sandbox` 是工具层策略（`workspace-write` + `ask`），不是 OS 隔离 |
| 6 | `open-in-app`（VS Code / Finder / 资源管理器）在 Web 上等于「在**服务器**上打开」，对员工无意义 | `dsh-web-app` 补丁 `open-in-app` 行 |

### 三个「Desktop 行」在 Web 上的真实语义

| 行 | Desktop | Web |
|---|---|---|
| `computer-use` + `cua-driver-native` | 操作**员工本机**桌面 | 只能操作**服务器**桌面；无显示器时无意义（需 Xvfb / RDP 会话） |
| `browser-use` + `playwright-mcp` | 员工本机的浏览器 | 服务器上的 headless 浏览器：**服务器 IP**、服务器资源，和员工本机无关 |
| `workdsh-browser-session` | 复用 Electron 的浏览器会话 | **不可能**：整行被 `DSH_ELECTRON_EXECUTABLE` 反选 |

结论：这些行不是「Web 还没打通」，而是**用途变了**。要接就是「服务器侧自动化」，不接也完全合理。



| 路径 | 归属 | 干什么 |
|---|---|---|
| `apps/desktop/src/` | Desktop | Electron 载体（21 个文件：主进程、连接入口/预加载/传输、自有进程管理、端口、诊断、命令管理） |
| `apps/desktop/scripts/` | Desktop | 安装根构建、打包发布、验收脚本（40+ 个） |
| `apps/web/src/` | Web | 前台（身份/路由/授权）、成员 host supervisor、launcher、名册、审计、控制面 |
| `packages/bundle/` | **两端** | 产品行 `workdsh-bundle`：品牌、标题、侧栏 lockup、外观、导航、社区市场、诊断、客户端 harness（组织管理入口 + 身份卡） |
| `packages/instance/` | **两端** | profile 物化、模型下发、revision |
| `packages/ui/` | 两端（产品插件用） | 共享组件与样式（Controls / Modal / Navigation / tokens） |
| `packages/tabular/`、`contracts/`、`tooling/`、`test-support/` | 两端 | 表格读写、契约、构建脚本、测试支撑 |
| `packages/plugins/*` | 两端 | 业务插件（6 个随包，见 §2.4；其余见 §6 R4） |
| `packages/providers/*` | 视情况 | identity-local / identity-oidc / identity-enterprise / library-team / runtime-isolated / browser-session |
| `profiles/shared/` | **两端唯一真源** | `composition.json` + `praxis-defaults/` 三个默认补丁 |
| `apps/desktop/scripts/praxis/patch-*.mjs` → 实际在 `scripts/praxis/` | Desktop 构建期 | 对官方/社区包源码打的 14 个补丁，**写进安装根，所以 Web 也吃到**（§3.3） |

## 2. 已经共享的（业务逻辑主体）

### 2.1 组合与默认

- 一份组合：`profiles/shared/composition.json`（2 官方 + 6 产品 + 15 社区目录 + 1 extra）。**顺序即 patch 链顺序**，是契约的一部分。
- 三个产品默认补丁：`profiles/shared/praxis-defaults/`（侧栏 Git/Diff 默认关、新会话标准模式、上下文面板落地方式），两端都读。
- 守卫：`scripts/composition-parity.test.mjs` **4/4**（与 Desktop 边界常量一致、与已建安装根一致、DSH 版本一致）。

### 2.2 安装根

`apps/desktop/build/workdsh-runtime/profiles/kaiwu` 是**唯一**安装根：Desktop 打包时带上它，Web 直接 `WEB_INSTALLATION` 指向它。所以「Web 上看到的产品」= Desktop 安装根里的包 + 成员自己的 patch 行。

### 2.3 产品行 `workdsh-bundle`

两端都以**插件行**形式挂载，id 相同（`workdsh-installation-probe`），提供：产品标题/favicon、侧栏 lockup、shell 外观、导航位置、社区市场、诊断面板、浏览器视图，以及客户端 harness（`sidebar.panellist` 的组织管理入口、`sidebar.footer.action` 的身份卡）。

### 2.4 六个业务插件 + 治理栈 —— 「业务逻辑已共享」的主体

| 插件 | 服务端 | 客户端 |
|---|---|---|
| `workdsh-plugin-connectors` | 连接器配置与调用 | 面板 |
| `workdsh-plugin-experts` | 专家/团队、草稿、发布 | 面板 + 弹窗 |
| `workdsh-plugin-library` | 资料库 | 面板 + 选择器 |
| `workdsh-plugin-projects` | 项目 | 面板 |
| `workdsh-plugin-skills` | 技能草稿/发布 | 面板 |
| `workdsh-plugin-workbenches` | 工作台宿主 | 面板 |

这六个**硬注入**治理三件套（`workdsh-plugin-audit` / `-access` / `-access/session` / `-access/tool`），两端补丁都插了这四行——少一行，六个插件就只是「装上但 pending、不在场」（曾经踩过，见 §6 R1）。

### 2.5 同一份代码、不同所有者的部分

| 能力 | Desktop | Web |
|---|---|---|
| 身份 provider | `identity-local`，单人 | `identity-local`，org + role |
| 模型配置 | 自己的 key，自己在设置里改 | **组织一份**：`credentials.yaml` + `models.yml`，成员只读、由 `/admin` 改 |
| 会话/工作区/终端 | 自己的 | 自己的（每人 home） |
| 企业登录与协作 | 有（`workdsh-enterprise-connection`） | 无（前台只有本地身份） |

> Web 侧的口径必须守住：组织**供给**插件集与模型策略，**不强制**。成员拥有进程即可自装。

### 2.6 共享库的一个偏差

`packages/instance` 名义上「两壳共用」，实际调用方式不同：Web 作为包依赖 `workdsh-instance`，Desktop 在构建脚本里**相对路径 import 源码**：
`apps/desktop/scripts/prepare-workdsh-runtime.mjs:7` → `import { materializeProfile, writeProfileManifest } from '../../../packages/instance/src/index.mjs'`。
功能上没错，但违反「壳不以源码方式伸手拿兄弟包」的规则，打包时容易漏。

## 3. Desktop 特有

### 3.1 Electron 载体

`apps/desktop/src/`：`workdsh-main.ts`（入口）、`local-runtime.ts`（起本地 DSH host）、`connection-{entry,preload,transport,mode,brand-logo}.ts`（企业连接窗口）、`owned-process.ts`、`runtime-{port,compatibility,diagnostics}.ts`、`command-{cli,management}.ts`、`plugin-archive-cache.ts`、`deployment-config.ts`、`enterprise-{auth,connection-file,plugins}.ts`。

### 3.2 打包与发布

`apps/desktop/scripts/`：`package-win{,-portable}.ts`、`release-mac.ts`、`release-preflight.ts`、`verify-{win-installer,win-portable,mac-release,electron-fuses,workdsh-carrier,installation-anchor,product-plugin-inventory}.ts`、`official-desktop-release.mjs`（7z/归档/校验）、图标生成、entitlements、`accept-*.mjs`、`smoke-windows-installer-upgrade.ps1`（手动：上一版安装包 + 本版安装包验升级路径）。2026-12-03 删掉了 NSIS A/B 装置（7 个文件 / 128 KB，CI 只跑过它自己的单测）。

### 3.3 安装根构建 + 官方源码补丁

`prepare-workdsh-runtime.mjs` 一次做完：pnpm 装安装根 → 提升官方 peer 闭包 → 装企业连接归档 → **把 release 包里每个 `cordis.patch.yml` 拼成一份安装根 patch**（`:283-296`）→ 物化 profile（走 `workdsh-instance`）→ 打 14 个源码补丁。

14 个源码补丁（`scripts/praxis/patch-*.mjs`）：账号菜单、登录等待、欢迎语、技能广场、侧栏图标、插件显示名、侧栏开关、深色弹窗、Remotion ×3、邮件 ×2、设置导航图标。

**关键结论**：这些补丁改的是安装根里的包，Web 也从同一个安装根起，所以**两端 UI 补丁是一致的**——不等于「Desktop 独有」。

### 3.4 只出现在 Desktop 的 loader 行

| 行 | 为什么只在 Desktop | Web 上的语义 |
|---|---|---|
| `workdsh-enterprise-connection`（bundle） | Desktop 的个人模式企业入口 | Web 用前台身份 |
| `computer-use` / `computer-use-cua-driver-native` | 操控员工本机桌面 | 只能操控**服务器**桌面（见 §0.5） |
| `browser-use` / `browser-use-playwright-mcp` | 本机浏览器 | 服务器 headless 浏览器 |
| `workdsh-browser-session` | 依赖 `DSH_ELECTRON_EXECUTABLE` | **物理不可能** |
| `workspace-dependencies` / `skill-office` | 官方行按 `profileContext.name === 'desktop'` 自门控 | **并非不可能**：只是 Web 没有「服务器上的主运行时」这个目录，且官方行按 profile 名门控。要让 Web 也有 Office，需要 Web 自己插一行指向服务器运行时 |
| `ui-sidebar-browser`（`disabled: false`） | 官方行只在 desktop 打开 | Web 无右侧栏浏览器标签 |
| `account` / 账号面板 | — | Web 对成员**关命名空间 + 关 entry**（`policy.mjs` / `instance.mjs:123`） |

证据：`apps/desktop/build/workdsh-runtime/profiles/kaiwu/cordis.patch.yml`。

### 3.5 企业连接

`packages/enterprise-connection`（bundle）+ `workdsh-provider-identity-enterprise` + `workdsh-plugin-enterprise-collaboration`。**页面上是默认安装的，功能要登录后才激活。**

## 4. Web 特有

| 模块 | 文件 | 职责 |
|---|---|---|
| 前台 | `src/server.mjs`（418 行） | `/setup` `/login` `/logout` `/whoami` `/health` `/admin/*`，其余转发给成员 host |
| 授权 | `src/policy.mjs` | 全员禁：`credentials/*`（除 `describe`）、`pluginManager/*`、`pluginMarket/*`、`llm/listConfigurableProviders`；成员额外禁 `dynamicCordisRunner`、`account`；设置写入按命名空间判 `llm*` / `agent-default-model` / `credentials` |
| 会话 | `src/login-sessions.mjs`、`src/cookie.mjs` | 口令会话，cookie 不到成员 host |
| 名册 | `src/roster.mjs` | `instance.json`（角色/状态/转移所有权的约束都在这里） |
| 审计 | `src/audit.mjs` | `audit.jsonl`：管理动作，无口令无会话内容 |
| 成员 host | `src/supervisor.mjs`、`src/launcher.mjs` | 端口分配（39400+）、空闲停、revision 变化重启、生成 `.praxis-host/host.mjs` 与 `boot.json` |
| 组织 patch | `src/instance.mjs` | 每个成员的 `profiles/web/{package.json,cordis.patch.yml}` |
| 控制面 | `src/admin.mjs`、`src/admin-console.mjs` | 成员管理、组织模型、能力开关；控制台是 API 的客户端 |
| 能力阀 | `instance.mjs:67,76` | 只允许关 15 个社区目录包，官方与产品不可关 |

## 5. 尚未打通

> 2026-12-03 拍板后的状态见 §5.1；下表是当时盘点时的事实。

| # | 项 | 现状 | 卡点 |
|---|---|---|---|
| 1 | **共享内容根 + 发布 API**（§16.4，第 4 步） | 未开始 | 依赖 §4 的 grant 模型；共享根怎么在成员 UI 里出现还没定 |
| 2 | ~~工作区只能选服务器目录~~ | **已收敛**：一个成员一个工作区，前台拒绝 `workspace/create` | 见 §5.1 |
| 3 | `computer-use` / `browser-use` | Web 无这些行 | 不是缺口，是**语义改变**（服务器侧自动化）。要接需先决定：服务器要不要虚拟桌面/headless 浏览器池 |
| 4 | `workdsh-browser-session` | Web 无 | **物理不可能**（Electron 专用） |
| 5 | `workspace-dependencies` / `skill-office` | Web 用**服务器的系统 Python**；官方行把 `pythonEnvironment` 落到 `'user'` | 要自带 payload 就得先有服务器平台的运行时（官方只发 mac/win 桌面归档，**没有 Linux**）。**专项推迟** |
| 6 | `dsh plugin` 与成员自装 | 不支持 | Web 不传 `packageManager`，写了也不知道写哪儿 |
| 7 | 企业身份进 Web | 未接线 | 前台只有 `identity-local`；`identity-oidc` / `identity-enterprise` 已存在但无入口 |
| 8 | Desktop「不再可用」 | 未定位 | 用户要求先只看 Web；home 状态看起来完好 |
| 9 | ~~双语文档门槛~~ | **已删除**（2026-12-03） | 实测抓不到被改坏的 hash（输出恒为 `1 records and 2 documents are consistent`），且全仓库只有 2 对中英文文件；实现、测试与两个 `README.i18n.yaml` 一并删除，不再假装有这个闸门 |
| 10 | Desktop 测试 6 红 | 既有 | Windows symlink EPERM（`tests/materialize-profile-modules.spec.ts`） |
| 11 | 身份卡确认框 | 已实现 | 用原生 `<dialog>`，没复用 `workdsh-ui` 的 `Modal`（要加依赖），记一致性债 |
| 12 | 成员磁盘配额 | 没有 | 成员能把任意大的文件传上服务器；运维缺口，未做 |

### 5.1 2026-12-03 拍板与落地

| 决定 | 落地 | 证据 |
|---|---|---|
| R6 **轻量化**：不做 OS 级隔离，改口径 | AGENTS.md、`apps/web/README{,.zh}.md`、本文件 §0.5 全部写明「同一 OS 账户，起个 shell 就能读别人」 | `AGENTS.md`「Personal and enterprise product boundary」 |
| R7 **一个成员一个工作区** | 前台拒绝 `workspace/create`（任何角色、`403` + `audit.jsonl` 记 `request.denied`）；`/whoami` 回 `workspaces: 'single'`；`open-in-app`、`ui-open-in-app`、`directory-picker` 三行在成员 patch 里 `disabled` | `apps/web/src/policy.mjs`、`server.mjs`、`instance.mjs`、两个单测 |
| 侧栏只显示会话 | 客户端插件读 `/whoami` 后给 `<html>` 加 `data-workdsh-workspaces="single"`，用三段 CSS 隐藏 `工作区` 标签、header 动作簇、工作区行；**搜索框保留**（它渲染在同一行里，藏了就没搜索） | `packages/bundle/src/client/harness/single-workspace.ts` |
| computer-use / browser-use / browser-session / 右侧栏浏览器 | **不对 Web 启用**（不是待办） | 成员 patch 不含这些行 |
| workspace-dependencies / skill-office | **专项推迟**（服务器平台待定；官方无 Linux 归档） | 见上表第 5 项 |

实测（真实浏览器）：`workspaces='single'` 生效；`工作区` 标签、动作簇、工作区行均 `hidden`；会话行 `visible`；搜索框可见、点开 200px 并聚焦；`POST /api/workspace/create` → **403** `forbidden-endpoint`；无页面报错。


## 6. 结构性风险（建议 review 重点）

**R1｜patch 链两套，已经出过一次事。**
- Desktop：`prepare-workdsh-runtime.mjs:283-296` 遍历 release 包里的 `cordis.patch.yml` 自动拼。
- Web：`instance.mjs:177-242` **手写**（身份行、治理四行、产品行、凭据、workspace、模型、禁用项、三个默认）。
- 后果：任何包新增一条 patch 行，Web 都**不会**自动拿到；治理四行漏掉时，六个产品插件曾经「装上但 pending、不在场」。注意 §0.5 里那三行**不该**靠这条修复——它们缺是刻意的，缺的是「服务器侧运行时/桌面」而不是链条。
- 建议：Web 的 patch 也从「安装根里每个包自己的 `cordis.patch.yml`」拼，再按白名单**剔除**服务器上无意义的行（computer-use / browser-session / open-in-app），而不是手写一份清单。

**R2｜`workdsh-bundle` 是双身份，只用了一半。**
它有 `dsh.bundle.patch`（`packages/bundle/cordis.patch.yml`：computer-use ×2、browser-use ×2、browser-session、auto-review），但两端的 `dsh.profile.bundles` 列表里**都没有它**——都只当插件行挂。于是它的 bundle patch 只有 Desktop 构建时被 `composeProfilePatches` 顺手拼进去，Web 永远拿不到。要么把它写进 `composition.json` 的 bundles（两端自动一致），要么把这份 patch 明确归到「安装根构建」并删掉 bundle 声明，别留两可。

**R3｜`auto-review` 双来源，可能双挂。**
`composition.json` 的 `extraBundles` 里有它，Desktop 安装根 patch 里又显式 `- id: auto-review` 插了一次。没开 Desktop 验证，所以只标「待确认」。

**R4｜8 个空骨架目录。**
`packages/plugins/{admin,applications,automations,identity,model-policy,pages,tables,usage}` 只有 `.gitkeep`，但 `pnpm-workspace.yaml` 的 `packages/plugins/*` 包含它们。要么删，要么补 manifest，别让 glob 指着空壳。

**R5｜Desktop 以源码相对路径 import 共享包。**
见 §2.6。打包时若漏拷 `packages/instance`，构建期才炸。

**R6｜「一人一 home 物理隔离」目前只是约定。**
所有成员 host 用**同一个 OS 用户**起进程，只差 `DSH_HOME`。`workspace-write` + `ask` 是工具层策略：它挡的是「agent 乱写」，挡不住「成员自己起的 pwsh 去读别人的 home」。AGENTS.md 里「Members are therefore separated by the operating system, not by a policy layer」这句话，**只有在每个成员用不同 OS 账户（或容器/单元）时才成立**。
- 选项：① 承认并改口径（写进文档：同一台机、同一用户，隔离靠约定）；② 每成员一个 OS 用户（Windows 本地账户 / Linux `systemd` `User=`）；③ 每成员一个容器。
- 这不是「以后再说」的问题：它决定 R7 的严重程度。

**R7｜「添加工作区」没有限根。**
Web 挂的是 `-browse`（浏览服务器文件系统）。沙箱根 = 工作区根，所以一个成员把工作区指到 `<instance>/members/别人/home` 之后，agent 的 `workspace-write` 就在别人的家目录里生效。必须做的至少一条：在成员 patch 里把可选项收在组织给的根下（例如 `<home>/workspaces`、`<instance>/shared`），并在门口对 `workspaceController` 的建/改请求校验路径前缀。


## 7. 验收基线（本机实测）

> 「本轮」= 写这份文档时重跑过；其余是前次会话的实测值，改代码后需重跑。

| 项 | 结果 |
|---|---|
| Web 单测 | **85 pass / 1 skipped**（`apps/web/tests`，本轮） |
| 组合一致性 | **4/4**（`scripts/composition-parity.test.mjs`，本轮） |
| Web 全链路验收 | **1/1**（`WORKDSH_WEB_ACCEPTANCE=1`） |
| Desktop | 188 pass，6 个既有 Windows symlink EPERM |
| DSH 版本对齐 | `check:web-dsh-alignment` 394 declarations 通过（本轮） |
| 成员 host 冷起 | 24.9 s（超时 240 s；两成员并发时见过 ~100 s） |
| 客户端改动快环路 | **~25 s**（tsc 4s + client build 1s + 重起前台 4s + host 冷起可见 3~13s） |
