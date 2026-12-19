# praxis Web

一次 praxis Web 部署**就是**一个组织。组织内每个成员是一个独立的操作系统进程，各自拥有
`DSH_HOME`，所以会话、文件、附件、凭据和日志彼此不相遇。

```
<instance>/
├── instance.json          名册：成员、角色、状态、唯一 owner
├── models.yml             组织的模型策略
├── credentials.yaml       组织唯一的凭据存储
├── audit.jsonl            管理员对组织做过什么
├── logs/<member>.log      该成员 host 自己的输出
└── members/<member>/home  该成员的整个 DSH_HOME
```

## 一个执行模型，复制 N 份

隔离单元永远是「一个进程 + 一个 `DSH_HOME`」。Desktop 为它的单用户跑恰好一份；Web 在
一个前台后面为每个成员跑一份。两个壳只有两处不同：**多少份**，以及**谁证明身份**。

| 层 | 归属 | 隔离 |
|---|---|---|
| 组织 | 本次部署 | 有且仅有一个，没有多组织模式 |
| 成员 | 一个 Host 进程 + 一个 `DSH_HOME` | 进程与目录各自独立；**不是**操作系统级隔离（见下） |
| 共享 | 插件组合与模型策略 | 同一份来源投影到每个 host |

> **口径要说准**：每个成员的 Host 进程跑在**同一台服务器、同一个操作系统账户**下，只差
> `DSH_HOME`。所以「产品上没有入口读到别人的会话」成立，但「同一台机器上起个 pwsh 就能读到
> 别人的 home」也成立。需要更强的隔离，得由部署方给每个成员独立的操作系统账户或容器。
>
> 同理，成员浏览器**碰不到自己本机的磁盘**：工作区永远是**服务器上的目录**，上传是唯一通道。

插件集是**组织提供**，不是组织控制：成员拥有一个带 shell 的进程，因此他可以往自己的
profile 里装东西。组织保证的是「一套经过验证的组合 + 一条升级路径」。

## 角色

| | member | admin | owner |
|---|---|---|---|
| 官方 UI、自己的会话与文件 | ✅ | ✅ | ✅ |
| 成员列表 | ✅ | ✅ | ✅ |
| 增删成员、改名、停用、改角色 | ❌ | 仅 `member` | 除自己 |
| 重置他人口令 | ❌ | 仅 `member` | 除自己 |
| 模型策略与密钥 | ❌ | ✅（在 `/admin`） | ✅（在 `/admin`） |
| 转让所有权 | ❌ | ❌ | ✅ |
| 读他人会话 | ❌ | ❌ | ❌ |

组织有且仅有一个 owner。所有权**不是**可授予的角色：它只能显式转让，转让时原 owner 在同
一次写里降为 admin。任何人不能对自己执行成员动作，同级不能互管——那是
`409 self-action-forbidden` 与 `409 peer-action-forbidden`，不是被藏起来的按钮。

## 判定发生在哪里

前台。不是为了整洁，而是因为只有它能做：

> 成员拥有自己那个 Host 进程，所以在进程**内部**他就是 owner。DSH 侧的任何策略都拦不住
> 成员修改「他自己的」模型设置——那些设置本来就属于那个进程。

界线画在**归属**上，而且对每个角色是同一条线。成员自己的会话、工作区、终端都是他的，照常可写；
组织那**一份共享 profile**（插件、MCP 服务、插件配置）也是他的，因为组合只有一套、全员共用。
组织拥有、且谁都不能从 DSH 侧改写的东西在前台就被拒（`403 forbidden-endpoint`），请求根本到不了 Host：

| 被拒 | 对谁 | 理由 |
|---|---|---|
| `credentials/set` · `credentials/unset` | 所有角色 | 只有一份凭据存储，写它等于同时改所有人的密钥解析 |
| `settings/mutate` · `replace` · `update` 且 `ns` 为 `llm*` / `agent-default-model` / `credentials` | 所有角色 | 那是 provider 配置与默认模型 |
| `llm/listConfigurableProviders` | 所有角色 | 它编辑 provider 配置 |
| `dynamicCordisRunner/*` · `account/*` | `member` | 开发者检查器与桌面账号面 |

`pluginManager/*` 与 `pluginMarket/*` **不再是禁止项**：一份共享 profile 意味着只有一套组合，装/卸/配插件
是全员在 DSH 官方插件页与插件广场里的事（见 `docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`）。

`credentials/describe` 保留：它只回答「某个路由配了密钥没有」，改不了任何东西，官方界面渲染时
要问它。前台读不出命名空间的设置写也一并拒绝——fail closed 不会削掉任何人应得的东西。

**为什么 owner 也被墙住。** 属于实例的配置只有一个家：`/admin`。在 DSH 里加的模型会落进那**唯一一份**
共享 profile，对所有人都是同一个值，下一次投影又会被覆盖掉。与其留两个看起来在配同一件事的地方，
不如对每个角色都关掉 DSH 那一面。而且组织策略是投影进**门层**的，Loader 把它排在共享 profile 之后，
所以成员就算手写共享补丁也改不了任何人的模型。

**是"不存在"，不是"被禁用"。** 这个壳兑现不了的面板在门层被关掉，所以没人会先去撞一次拒绝：
模型设置页、桌面账号面、Cordis 检查器（对普通成员）都不存在。**插件管理器与插件设置页相反**——
它们就是全员干活的地方，所以留着。这也是为什么升/降级是一次组合变更，会替换该成员的 Host。

## 我是谁，以及怎么退出

官方壳自己的账号区是 DeepSeek 账号（官方 API），跟「你是这个组织的成员」没关系。所以身份牌由
kaiwu 客户端插件挂在侧边栏页脚的插槽里（`packages/bundle/src/client/harness/`），数据来自前台的
`/whoami`：

```
xiaochen  member  退出          ← 页脚；owner/admin 会多一个「管理」
```

前台**一字节都不改**官方文档：转发的页面就是 Host 自己送出的原始字节。这张卡的显示名就是账号
本身（名册只有一个身份字段），所以它显示的是 `xiaochen` 而不是中文昵称。

## 它做三件事

1. **身份**：`/login`、`/password`（首次设定或改密）、`/logout`、`/whoami`、`/health`。
   没有 `/setup`：第一个 owner 由进程播种（见下），不由页面发放。
2. **管理**：`/admin`（控制台页面）与 `/admin/*`（它的 API），一律按名册里的角色判定。
   这些路由只存在于前台，所以成员遇到的不是"按钮被禁用"，而是"这个命名空间不存在"。
3. **路由**：用前台自己的 cookie 解析出成员，确保该成员的 Host 在跑，然后转发 HTTP
   **以及 WebSocket upgrade**。官方客户端的实时通道全部在这一条 socket 上，所以升级
   不是可选项。

转发时只重写三个头：`host`、`origin` 改成成员 host 自己的 loopback origin，`cookie`
换成该 host 自己的登录凭据。成员 cookie 永远不会到达 Host 进程，Host 进程也永远不知道
门后面是哪个浏览器。成员 host 只绑 loopback，端口对外不可达。

## 启动

```bash
pnpm --filter workdsh-web start          # 或：node apps/web/scripts/start.mjs
```

打开 `http://127.0.0.1:39077/`。

仓库根目录的 `启动网页版.bat`（Windows）与 `start-web.sh`（macOS/Linux）一次点击就做同样的事：
检查 Node 与 pnpm、跑 `pnpm install --frozen-lockfile`、同步安装根（`pnpm runtime`，只处理改过的包）、
再启动这个前台并打开浏览器，按一次 Ctrl+C 即可直接安全退出。`启动网页版.bat check`（或 `检查`）只检查环境，`start-web.sh desktop` 改为启动 Electron 外壳。`start-web.sh` 目前只写过、**未在 macOS 实机验证**；在那之前请用上面的
手动命令。

- **首次启动**：名册为空，进程自己播种一个 `owner` 账号，把一次性口令打在控制台并写进
  `<instance>/bootstrap.txt`（`0600`）。用它登录后**必须先设定自己的密码**，设定成功即作废、
  文件被删除。没有"谁先打开页面谁就是 owner"这回事。
- **之后每次启动**：`/login` 用账号 + 口令登录（不列出成员名单）。owner / admin 在
  `/admin` 成员页只填账号与角色，系统给出一枚一次性口令，只显示一次。
- 口令丢了或过期：`node apps/web/scripts/start.mjs --rotate-owner-otp` 重签 owner 的；
  其他成员由 owner / admin 在成员页"重签口令"。

参数：`--port`、`--bind`、`--instance <dir>`、`--installation <dir>`（成员 host 启动所依据的
安装根，即带 `profile-installation.json` 的目录，默认取 Desktop 构建产出的那一个）、
`--idle <minutes>`（0 = 不回收）、`--host-port <n>`（成员 host 可用的第一个 loopback 端口，
占用的会被跳过）。每个成员 host 都从这同一个安装根装载全套组合，自己不持有任何依赖，所以增加成员
不占磁盘。成员第一次请求会拉起他的 host，挂载全部插件需要几十秒；之后一直热着，直到空闲超时。

同一台机器跑两个实例没关系：成员 host 端口先探测再用，另一个部署遗留的 host 不会让新实例起不来。

## 配置模型（owner 或 admin）

成员不能录入公司密钥，任何人也都不在 DSH 里配模型——这正是设计意图。组织在 `/admin` → 模型 里做一次：

1. 添加 `deepseek` 路由（内置目录提供端点与型号），或用 `api` + `baseURL` + 型号自己描述
   一条路由。
2. 设置密钥。它写进 `<instance>/credentials.yaml`；成员 home 里只会出现**引用名**。
3. 设定默认模型，新会话才有可路由的起点。

策略被投影成 loader 补丁行写进每个成员 profile（`llm-pi-ai` 承载路由，`agent-default-model`
承载默认模型），所以改策略是一次部署变更：正在跑的成员 host 会在空闲时被替换。密钥不同——
凭据存储自己热加载，轮换后下一次请求就生效，不会重启任何人。

## 关掉占资源较重的社区插件

每个成员 host 挂的是整套组合：官方组件、开物功能、以及社区目录。小机器吃不消的通常是目录
那一部分——`/admin` → **能力** 会把它列出来，可以按组织关掉其中某个包。关掉一次会重写每个成员的
bundle 列表，正在跑的 host 会在空闲时被替换。

只有社区目录可关。官方组件与开物功能是产品本身，不是阀门；想要更少就构建更小的安装根。第一次
创建 owner 时会把这套组合记进 `instance.json` 的 `capabilities`，`/health` 会把"记录的"和
"正在运行的"并排报出来，这样组合哪天缩水了会以 drift 露出来，而不是变成某个成员少了功能。

## UI 里能得到什么

原样的官方 Web UI，只有一处 Web 专属的收敛：**一个成员只有一个工作区**。

原因是物理的——Host 跑在服务器上，所以「添加工作区」只能意味着「在服务器上再登记一个目录」，
而那台机器是所有成员共用的。于是：

- 前台拒绝 `workspace/create`（任何角色，`403`），侧边栏里对应的入口也一并隐藏；
- 每个成员的默认工作区落在自己的 home 里，会话列表直接铺在侧边栏，不再有 `工作区` 分组标题；
- 会话搜索还在（官方那个搜索框，仍是 `Control+Alt+K`）。

「一成员一进程」仍然是这套设计的核心：官方客户端不需要任何 shim。

谁的「设置 → 模型」页都不在了（对所有角色都关掉），模型只在 `/admin` 配一次。这是预期行为。
还有一条与服务器语义冲突的官方入口也关掉了：`open-in-app`——把路径交给「本机的应用」打开，
而那个「本机」是服务器。

## 组织共享的那部分

- `models.yml` 只有一份策略，被渲染进每个成员 profile 的补丁链，所有人路由同一批 provider
  与同一个默认模型。
- `credentials.yaml` 只有一个文件，每个成员 profile 的 `credentials` 条目都指向它，所以轮换
  密钥只写一次。
- 两者在 revision 上的位置是刻意区分的：**部署方写的内容**参与 revision，**host 自己可能
  改写过的文件**不参与。正是这条界线止住了「存一次密钥就把 host 在请求中途重启」的老问题。

## 浏览器之外的三条运维路径

1. **重建 owner**：唯一 owner 账号丢失时，改 `<instance>/instance.json`（把某成员 `role`
   改成 `owner`、用 `hashSecret` 写新的 `secretHash`，或直接删掉该文件让实例重新走首启页），
   然后重启。这类动作属于"能上机器的人"的动作，必须留痕。
2. **安装/卸载插件**：插件升级改变组合，revision 变化会让每个成员 host 在空闲时逐个被替换。
3. **导出/迁移成员 home**：`members/<id>/home` 就是一个完整 `DSH_HOME`，在该成员 host 停止
   时整体拷走即可。

## 测试

```bash
pnpm --filter workdsh-web test                                  # 单元 + 控制面
WORKDSH_WEB_ACCEPTANCE=1 node --test apps/web/tests/acceptance.test.mjs
```

验收会起一个真实实例，断言包括：全新实例只要求一次 owner；成员碰不到组织的写面且 Host 从未
收到该请求；成员保留自己的设置命名空间、失去组织的；管理员两边都能到；层级关系拦住自己/同级/
下级；停用立刻掐掉进程与 cookie；所有权转让后原 owner 失去 owner 专属路由；每个管理动作都进
审计且不含密钥；两名成员两个 host 且端口不同、各自只看到自己的会话；`/api/remote.mux` 经前台
升级成功；组织的模型路由对成员可路由且能列出所配型号；模型策略变更会替换成员 host；空闲 host
会被回收。

再加上 `WORKDSH_WEB_ACCEPTANCE_KEY=<deepseek key>`，它还会真的发一条 prompt 并等模型回答。

## 尚未完成

- 自助改口令。只有"比你高的管理员"能重置你的口令，因为权能表里还没有「自己的账号」这一列。
- 共享对象的对象级 grant（`read ⊂ edit ⊂ manage`）与技能面板已写进规格但未实现；名册、
  角色、状态与模型这一格已经落地。
- 后端转发 + 每成员令牌可以进一步让公司密钥完全不进入成员凭据解析路径；目前它仍是每个成员
  host 都能读到的同一份凭据存储。
- 空闲 host 被停掉即忘记，没有热池，因此回收后的第一次请求要再付一次冷启动。
- 跨成员功能（共享资料库、团队项目）属于后端工作，不能再靠共享 `DSH_HOME`。
- 成员 host 里没有那些依赖 Electron 的行（computer use、browser use、workspace
  dependencies）：它们由 Desktop 专属的 bundle 补丁插入，所以这些工具目前在 Web 侧是缺席的。
