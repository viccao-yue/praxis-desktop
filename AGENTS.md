# DSH Desktop 仓库规则

本仓库归属 kaiwu Web 与 Desktop。Desktop 与 Web 使用完全相同的官方 DSH 发布包版本。Desktop 的二进制依赖项及命令管理辅助工具均从经过校验和锁定的官方发布安装包中提取。

## Git 分支与发布策略

- 仅保留唯一一个长期存在的产品分支：GitHub 默认分支（当前为 `main`）。不要将 `main` 和 `master` 作为并行的产品线或发布线来维护。
- 开发分支与迁移分支均为临时分支。每一项被接受的变更都必须通过经过评审的 Pull Request 合并回默认分支；在确认所需检查全部通过且预期提交已合入默认分支之前，不得将该工作视为已交付。
- 仅可从默认分支可达的提交创建 Desktop 发布标签（release tag）并发布产品构建产物。临时分支上的构建成功仅代表验证通过，而非发布。
- 临时分支在合并且其变更在默认分支上完成验证后，应予以删除。仅在工作仍处于评审阶段时保留未合并分支；切勿删除独有的提交历史。
- 如需重命名默认分支，须在删除旧分支之前，同步更新 GitHub 设置、CI、网站部署、发布触发器及文档。

## 前置条件与环境配置

- 使用 Node.js `>=24.9.0` 与 pnpm `11.28.5`（即根目录 `packageManager` 字段所声明的版本）。
- 在仓库根目录运行 `pnpm install --frozen-lockfile` 安装依赖。
- 直接调用 `pnpm`；切勿使用 `corepack` 包装执行。Corepack 会在子环境中残留 `COREPACK_ROOT`，导致生命周期脚本内调用 `pnpm` 时重新进入 corepack 并触发 `packageManager` 版本校验失败。`pnpm` 同时也是根目录的 devDependency，因此生命周期脚本会通过 `node_modules/.bin` 解析到同一锁定版本。

## 构建、运行与验证

- 使用 `pnpm dev` 启动桌面端开发工作流。
- 使用 `pnpm build` 构建桌面端包。
- 使用 `pnpm test` 运行单元测试。
- 使用 `pnpm typecheck` 运行类型检查。
- 使用 `pnpm check` 运行完整的无头（headless）门禁检查。
- 使用 `pnpm run build:packages` / `pnpm run typecheck:packages` 对所有共享包进行构建或类型检查。
- `apps/desktop/` 是唯一的 Desktop 源码与发布工作区。不要重新引入复制版 Beta 包；可选的发布通道必须基于同一套源码和锁定的 DSH 版本进行构建。
- `upstream.json` 中锁定的官方发布版本是打包后的 kaiwu Profile 所使用的唯一 DSH 版本。Desktop 源码作为 Electron 载体，不直接包含 DSH 依赖。在 `pnpm run check:desktop-dsh-alignment`、Desktop 各项检查以及打包运行时检查全部通过之前，DSH 升级均未完成。完成兼容性验证后，默认使用最新的官方稳定版 DSH 发布；仅在明确的产品决策下才可使用预发布版本。当版本门禁未通过时，严禁打 Desktop 发布标签。该载体中不得包含第二个 DSH 安装实例。
- 根目录 `packages/` 存放两个载体共同使用的共享 kaiwu 功能包；根目录 `profiles/` 负责组合配置。每个包的清单文件（manifest）都必须声明与 `upstream.json` 完全一致的 DSH 版本；任一方发生变更时，须运行 `pnpm run check:web-dsh-alignment`。该工作区保持自包含，不引入也不修改官方源码树。

- `apps/desktop/` 负责 Electron 载体、打包以及发布测试。DSH Host 与 Client 代码来自已发布的官方运行时 Profile；kaiwu 功能归属于 kaiwu Profile 各包。
- `apps/web/` 负责 Web 外壳（shell）：前端入口（front door，负责身份认证与路由）、成员 Host 管理器（supervisor）以及部署。`packages/instance/` 负责两个外壳共用的布局原语——Profile 物化（materialization）、模型配置（provisioning）与实例修订（instance revision）——从而避免两个外壳各自重复实现单个实例的写入方式。
- 仓库根目录仅有一个 pnpm 工作区（workspace），其成员包括 `packages/*`、`packages/plugins/*`、`packages/providers/*`、`apps/desktop` 和 `apps/web`。不要创建嵌套工作区、第二个 lockfile 或使用第二个包管理器；外壳须以打包后的 tarball 形式消费共享包，绝不可直接跨越边界引用同级包的源码。
- 将界面展示与 kaiwu 功能变更保留在 Profile 中，而不是新增第二个 Desktop Host 或 Client 实现。
- 保持图形化应用的启动是显式触发的。构建、类型检查、单元测试以及 Loader 冒烟测试必须保持无头环境安全（headless-safe）。

### 快速启动 Web（开发回路）

- 一键：仓库根目录的 `start-web.bat`（Windows）/ `start-web.sh`（macOS/Linux）（纯 ASCII，别往里写中文——非 UTF-8 控制台下 cmd 会错位重解析自己的批处理并死循环）。它检查 Node/pnpm → `pnpm install --frozen-lockfile` → 确认安装根 → 起门并打开浏览器。`start-web.bat check` 只查环境，`start-web.bat build` 先重建 `workdsh-bundle`，`start-web.bat desktop` 走 `pnpm dev`；`start-web.sh` 参数相同。`start-web.sh` 目前只写过、未在 macOS 实机验证，用之前先按 README 手动等价命令跑通一次。
- 手动等价：`pnpm install --frozen-lockfile`，然后 `pnpm --filter workdsh-web run start --port 39077 --bind 127.0.0.1`（`pnpm web` 是同一件事的别名）。给该脚本传参**不要**加 `--`：pnpm 会原样透传，`start.mjs` 报 `unknown option --`。
- 门只认一个安装根：默认 `apps/desktop/build/workdsh-runtime/profiles/kaiwu`（Desktop 构建产物，带 `profile-installation.json`）。成员 Host 从它装载整套 composition，因此成员 home 内**绝不**再出现 `node_modules`，也不要为 Web 单独打一套。缺它时按 `pnpm run build:packages` → `node apps/desktop/scripts/pack-workdsh-profile.mjs packages` → `pnpm --filter dsh-plugin-desktop run prepare:workdsh-runtime` 生成一次；`pack` 的输出目录必须是全新的（候选归档不可复用）。
- 实例目录默认 `.praxis-web`（已 gitignore）：一个实例就是一个组织，`instance.json` 是名册，`/admin/*` 是控制面。首次启动由进程播种 `owner` 账号并把一次性口令打到控制台、写进 `<instance>/bootstrap.txt`（**没有** `/setup`，页面不发所有权）；用它登录后必须先设自己的密码，否则只能停在 `/password`。之后是 `/login`（账号 + 口令，不列名单），owner/admin 在 `/admin` 里只填账号与角色、由系统签发一次性口令（见 `docs/spec/20261204-web-account-provisioning.md`）。
- 判断门是否真的活着：`GET http://127.0.0.1:39077/health` 返回 200 且带 `dshVersion`/`bundles`。`/admin/self` 的 200 与 403 是“我能否管理”的权威探针。界面改动必须用真实浏览器确认，不要拿断言或构建通过代替。
- 前端快回路（改 `packages/bundle`、`packages/ui`、`packages/plugins/workbench` 的客户端代码）：`pnpm --filter workdsh-bundle build`（tsc + 客户端 bundle）→ 重启门。成员 Host 冷启动要几十秒，热着时改完立刻可见；门重启会连带结束所有成员 Host。
- 清理残留：`Stop-Process -Force` 关掉门会把成员 `host.mjs` 留在 39400 起的端口上，用
  `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'praxis-host\\host\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }` 收掉。
- 门只绑 loopback，且只做身份、授权与路由；调试时不要把 `--bind` 改成对外地址来“方便访问”。Web 预览也不构成 Desktop 打包运行时的验收。

## 当前已授权的 npm 迁移

- 用户明确要求使用最新发布的 DSH 版本，当前为 `0.2.2-rc.5`（2026-11-23 产品决策）。每一个实际的 DSH Host、Client 与 SDK npm 包都必须使用完全相同的此版本。Web 预览与 Desktop 保留完整的原生 Conversation，仅使用公开的 Workspace/Layout API 以及下文经严格限定授权的共享外框补丁，不嵌入自定义会话控件。仅凭构建产物哈希匹配不足以证明 Desktop 打包运行时验收通过；在运行时与 UI 检查全部通过之前，不得发布 Desktop。
- `upstream.json` 分别锁定了每个官方二进制归档包各自的版本、URL、大小与 SHA-512。由于官方未发布 Intel 架构的 `0.2.2-rc.5` 归档包，显式锁定的 macOS Intel 归档包仍沿用官方 `0.2.1-rc.1` 归档包，且仅用于提供 Node、pnpm、Python、Office 资源及预构建命令辅助工具。它不得用于提供 DSH Host、Client 或 SDK 包。须保留其原始的 `runtime.json` 并如实记录来源；不要将其重新标记为 `0.2.2-rc.5`，也不要实现自动回退逻辑。除通用的 npm 版本门禁外，Intel 版本的发布还必须针对其实际打包后的 x64 Resources 运行检查。

## 个人版与企业版产品边界

- 个人版 Desktop 与企业版 Desktop 使用同一套经过验证的官方 DSH 版本及相同的自有功能实现。保留完整的官方界面；切勿复制其设置页、侧边栏或右侧面板。
- 企业版执行环境在一套自有功能集与**单一执行模型**之上提供两个外壳：隔离单元始终是一个进程加上一个 `DSH_HOME`。Desktop 为其单用户运行恰好一个此类实例。Web 为每位成员运行一个实例，部署在负责身份认证与路由的前端入口之后。两个外壳均不携带第二个 DSH 安装实例。
- Web 仅有一个组织，且该组织**就是**实例本身。不存在多组织模式：只有一个前端入口进程、一份 `credentials.yaml`、一份 `models.yml`、一套 bundle 组合，以及每位成员各自拥有独立 `DSH_HOME` 的一个 Host 进程。成员之间通过各自独立的进程与独立主目录进行隔离——这是产品层面的隔离，而非操作系统层面的隔离。每个成员的 Host 均在同一操作系统账户下运行，因此任何已经拥有该账户权限的人（例如在自己的 Host 中启动 shell）都可以读取其他成员的文件。不要将 Web 描述为操作系统级隔离；有此需求的部署必须为每位成员分配独立的操作系统账户或容器。
- 组织所拥有的资源作为单一数据源进行共享，绝不作为共享的运行时对象：每个成员 Host 组合相同的 bundle 列表与补丁链，将其 `credentials` 条目指向组织唯一的凭据存储，并以 loader patch 行的形式接收组织的模型策略。会话、存储、附件、工作副本、文档与日志均保存在每位成员各自的主目录内。
- Web 的**组合本身就是一份**：`<instance>/profile` 是全员共用的 profile（组合、插件启停与配置、MCP 服务、主题/语言），插件由成员经 DSH 官方插件页与插件广场安装（`docs/spec/20261203-web-plugins.md`）。成员身份、文档目录、凭据存储与模型策略不在该 profile 里，而是作为**门层**（`<member home>/.praxis-host/door.patch.yml`，Loader 排在 profile 之后）由前台每次启动重写——所以成员能改组织组合，但改不了自己的身份与组织的模型。成员 home 依旧不出现 `node_modules`：额外装的包只落在共享 profile 的 `node_modules` 里。
- 描述插件集时，应使用**组织提供（organization-provided）**，而非组织控制（organization-controlled）。一旦成员拥有了带 shell 访问权限的进程，成员便可以向 profile 中安装内容；组织负责提供并升级组合配置，但并不实施强制管控。不要在文档或验收说明中声称具有强制管控能力。
- Web 前端入口负责身份认证、授权与路由：它根据自身的 cookie 解析成员身份，决定该成员角色允许请求的内容，确保该成员的 Host 正在运行，并转发 HTTP 与 WebSocket 升级请求。成员 Host 端口仅绑定回环地址（loopback）且绝不对外暴露；成员 cookie 绝不会到达 Host 进程，Host 进程也绝不会直接接触入口背后的浏览器。
- 授权逻辑位于前端入口，因为它无法位于其他任何地方。成员拥有自己的 Host 进程，因此在进程内部按定义他们就是所有者；没有任何 DSH 侧的策略能够阻止成员编辑“他们自己的”模型设置。不被允许使用某 RPC 命名空间的角色会在前端入口处被以 `403` 拒绝，请求不会被转发。在该拒绝机制存在之前，不得声称成员无法更改组织的模型。
- 角色分为 `owner`、`admin` 和 `member`；状态分为 `active` 和 `suspended`。有且仅有一名 owner，且所有权只能通过同一次写入中降级原 owner 的显式转让操作来转移——绝不能通过授予角色来实现。任何人不能对自己的账户执行管理操作，也不能管理同级角色。人员名单读取 `<instance>/instance.json`，控制面走前端入口的 `/admin/*`；管理控制台只是该 API 的客户端，而非权限源头。
- Desktop 保留其自身的模型配置：单用户、单进程、使用该用户自己的密钥。下文的组织级模型规则仅适用于 Web，Web 成员不得各自输入公司密钥。
- 基础 Desktop 安装包只有一个。安装包内嵌了企业连接（Enterprise Connection）组件，因此基础的企业登录无需单独安装归档包；但企业身份与协作功能仍仅在完成企业认证登录后才会激活。个人模式不得激活这些功能。项目（Projects）功能同时包含在 Desktop 和 Web 中。服务端负责管理、授权、协作数据与模型转发；协作功能仅对已认证的企业成员激活；个人模式不得激活该功能。通知与业务应用仍为可选外部插件。独立的企业连接归档包仅用于紧急修复或隔离升级。
- 管理员仅通过 `WORKDSH_DEPLOYMENT_CONFIG` 在打包的 `workdsh-config.json` 中预设公开的后端源地址（origin）。登录凭据与模型密钥不应放入此文件中。
- kaiwu Admin 负责账户、组织、授权以及 Spring AI 内部模型 API。对于 Web，模型凭据是组织级别的：组织拥有一份供每个成员 Host 读取的凭据存储，成员无需自行输入公司密钥即可使用组织的模型。由于一个 Host 进程承载一套 provider 配置，在 Web 中编辑模型设置的任何人实际上都在编辑组织的模型；因此前端入口会对**所有**角色拒绝这些 RPC 命名空间，组织的模型配置单元仅存在于 `/admin` 中。优先通过后端使用单成员令牌进行转发，而非将公司密钥投影到成员主目录中。
- 任何人——包括 owner 在内——都无法**通过产品本身**读取其他成员的会话：没有任何界面、API 或代理会为某个成员解析另一个成员的主目录。这是本外壳所保证的产品事实，任何界面都不得暗示相反的情况。在任何描述隔离性的地方，都必须明确说明这并非操作系统级隔离：在自己 Host 中启动 shell 的成员与所有人运行在相同的操作系统账户下，因此可以直接读取他人的主目录。如果部署确实需要合规审计，它应是一个具备独立授权、独立审计日志链路与独立开关的单独后端通道；管理操作审计（`<instance>/audit.jsonl`，不含密钥，不含会话内容）是另一回事，并不涵盖会话审计。不要将“可审计的成员会话查看”宣称为 Web 外壳的功能。
- Web 前端入口不在官方页面文档内部写入**任何**内容。身份信息、管理后台入口以及退出登录确认均作为 kaiwu Profile 中的客户端插件插槽（`packages/bundle/src/client/harness/`），因此两个外壳通过同一套实现进行渲染，转发的页面也完全保持 Host 自身的原始字节。`apps/web/src/proxy.mjs` 仅出于一个目的保留了一处注入接缝：即用来证明它是惰性（不生效）的。不要重新引入页面注入，也不要把这些插件中的任何一个扩展成状态栏、导航元素或第二个设置界面。
- 经授权的仅限 Web 端的侧边栏偏离规则（2026-12-03）：由于 Web 成员仅有一个工作区且前端入口拒绝 `workspace/create`，当入口返回 `workspaces: 'single'` 时，kaiwu 客户端插件会隐藏工作区分组（`工作区`标签、头部操作按钮组以及单个工作区行），保留会话列表和官方搜索框。该实现基于稳定的 data 属性通过 CSS 完成，不新增组件，不复制官方标记（markup），且采用故障开放（fail open）设计：若后续升级重命名了这些属性，界面会恢复官方外观而不会破坏任何功能。挂载同一插件的 Desktop 端绝不会设置该标志位。任何进一步的侧边栏变更仍须单独获得明确授权。
- 保留面向用户的 README 内容，并将新增内容整理到对应的章节中。开发日志、原始验收证据、凭据以及生成的安装包均不属于提交内容。

- 绝不可将克隆、引入或编译官方 DSH 源码作为产品构建的一部分。`upstream.json` 锁定了已发布的包版本以及 Desktop 归档包的 URL、大小和 SHA-512 哈希值。仅提取运行时依赖、Office 资源与预构建的命令辅助工具；不要携带第二个官方 Electron 应用或 DSH 安装实例。

- 经用户明确授权的例外情况（Web 预览 2026-10-17；Desktop 打包与发布 2026-10-18；DSH 升级 2026-11-23）：用户对最新版本及兼容性适配的授权将这同一处双接缝例外延伸至官方 `0.2.2-rc.5`；Web 与 Desktop 均可应用经过精确版本及校验和锁定的 `native-workbench-frame-patch`，以恢复最右侧完整的原生 Conversation。仅允许变更这两处外框接缝；必须保留原有的页眉、视图、Composer 及右侧边栏归属关系。遇到未知字节时必须故障关闭（fail closed），验证打包结果并保留精确回滚能力。Desktop 发布仍须通过实际的打包运行时与 UI 验收；未授权修改任何其他官方文件。

## 交付回归门禁

- 目录迁移必须同步更新脚本、CI 工作目录、测试匹配规则（glob）以及部署上下文。仅移动源码是不完整的。
- 必需插件的交付必须通过组合检查、归档依赖闭包检查、已安装运行时检查以及实际 UI 检查。仅有构建通过不算完成验收。
- 共享功能的变更必须同时触发 Desktop 与 Web 的 CI。安装企业插件绝不自动授予成员身份；授权校验与个人模式保持未激活状态仍是强制要求。
- 候选版本移交必须具备实际的 Desktop 打包运行结果与后端运行结果。如存在未完成的验收项，须明确上报；在缺失必需插件或入口的情况下，绝不可将候选版本宣称为已完成。
