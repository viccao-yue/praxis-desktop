# kaiwu 架构

同一套官方 DSH 发布包（`0.2.2-rc.5`）、同一份组合、同一批 kaiwu 功能包，被两个外壳承载：**Desktop 跑 1 份进程，Web 跑 N 份进程 + 一个前台门**。分叉的只有「份数」和「谁证明身份」，不是运行时。

| 目录 | 职责 |
| --- | --- |
| [`apps/desktop`](../apps/desktop) | Electron 载体（`src/` 20 个文件）、安装根构建、打包与发布、打包运行时验收。 |
| [`apps/web`](../apps/web) | Web 外壳：前台门（身份/授权/路由）、成员 Host supervisor、共享 profile 与门层、控制面 `/admin`。 |
| [`packages/bundle`](../packages/bundle) | 产品行 `workdsh-bundle`：品牌、外观、导航、社区市场、诊断，以及客户端 harness（身份卡、组织管理入口）。 |
| [`packages/instance`](../packages/instance) | 两个外壳共用的落盘原语：profile 物化、模型策略渲染、凭据引用、实例 revision。 |
| [`packages/plugins/*`](../packages/plugins) | 业务插件（随包 8 个）+ 治理栈（`audit` / `access` / `access/session` / `access/tool`）。 |
| [`packages/providers/*`](../packages/providers) | 身份 provider（local / oidc / enterprise）、`library-team`、`runtime-isolated`、`browser-session`。 |
| [`packages/ui`](../packages/ui) · [`tabular`](../packages/tabular) · [`converters`](../packages/converters) · [`contracts`](../packages/contracts) · [`tooling`](../packages/tooling) · [`test-support`](../packages/test-support) | 组件与样式、表格读写、文档 → Markdown 转换、契约、构建脚本、测试支撑。 |
| [`packages/enterprise-connection`](../packages/enterprise-connection) | 企业登录与协作的 bundle（随包出厂，登录后才激活）。 |
| `profiles/shared/` | **两端唯一真源**：`composition.json`、`pi-ai-catalog.json`、`praxis-defaults/` 四个默认补丁、官方客户端清单与 runtime overrides。 |
| `scripts/praxis/` | 20 个官方包/社区包源码补丁（构建期应用到安装根，两端都吃到）。 |
| [`scripts/`](../scripts) 根 | 门禁：layout、组合对账、catalog 漂移、DSH 版本对齐、桌面发布编排。 |

## 一次请求的路径（Web）

```mermaid
flowchart LR
    B[浏览器] -->|cookie| D[前台门 apps/web/src/server.mjs]
    D -->|认身份| R[名册 instance.json]
    D -->|端点策略| P[policy.mjs]
    P -->|放行| S[supervisor]
    S -->|按需拉起 / 空闲轮换| H[成员 Host 进程<br/>DSH_HOME = 成员 home]
    H -->|官方 UI 原始字节| D
    D -->|只重写 host/origin/cookie| B
```

- 门**只做三件事**：身份（`/login` `/logout` `/whoami` `/health` `/password`）、管理（`/admin*` 按角色判定）、路由与判定（其余全部转发）。成员 Host 只绑 loopback，成员 cookie 永远不到达 Host。
- 被拒绝的请求**不转发**：判据是「这份配置归谁」，不是「读还是写」。归属组织的端点对所有角色 `403`，包括 owner。
- WebSocket 升级也过门（`/api/remote.mux`），门不解帧。过期 Host 在**没有请求在飞**时才被替换。

理由见 [B1-004](adr/batch1/B1-004：判定在前台，按归属划线.md)、[B1-014](adr/batch1/B1-014：过期Host在空闲时轮换.md)。

## 组合与安装根

- **一份组合**：`profiles/shared/composition.json`（`schemaVersion 1`）= 官方 2 + 产品 8 + 社区目录 17 + extra 1 = **28 个成员 bundle**，另加 `desktopOnlyBundles` 的 `workdsh-enterprise-connection`（安装里共 29 个）。**列表顺序即 patch 链顺序**，是契约的一部分。
- **一份安装根**：`apps/desktop/build/workdsh-runtime/profiles/kaiwu`。Desktop 打包带上它，Web 用 `WEB_INSTALLATION` 指向它。成员 profile **零 dependencies**，靠官方的安装根锚点解析 bundle，所以 2 GB 级安装树一个字节都不复制。
- **同步**：开发时只有 `pnpm runtime`（`scripts/sync-runtime.mjs`）写安装根：按内容指纹只编、只打、只换改过的包，最后核对安装根里每个自有包都是当前源码打出的那个。发布候选走 `pnpm release:pack`，两者不共用发布目录。
- **对账闸门**：`scripts/composition-parity.test.mjs` 断言组合与 Desktop 边界常量、与已建安装根、与 DSH 版本三者一致。它同时是「装上了但不在场」的事故防线。
- 组织只能在 17 个社区目录包上做取舍（`SWITCHABLE_BUNDLES`）；官方组件与 kaiwu 产品是产品本身，要更小就构建更小安装根。

理由见 [B1-006](adr/batch1/B1-006：安装根优先解析，成员profile零依赖.md)、[B1-011](adr/batch1/B1-011：pnpm单工作区，禁用corepack.md)、[B1-012](adr/batch1/B1-012：组合单一来源加对账闸门.md)。

## 补丁与三层叠加

Loader 合成顺序（低 → 高）：**安装树 bundle 层 → 共享 profile 层 → 门层 overlay**。

| 层 | 文件 | 谁写 | 内容 |
| --- | --- | --- | --- |
| 门层 | `<member home>/.praxis-host/door.patch.yml` | **只有前台**，每次启动重写 | 成员身份、治理栈、凭据引用、文档目录、组织模型策略、组织关闭的面板、产品默认 |
| 共享层 | `<instance>/profile/cordis.patch.yml` | 任何成员（官方插件页、插件广场、设置页） | 插件启停与配置、MCP 服务、主题/语言 |
| 安装树 | 各包自己的 `cordis.patch.yml` | 构建产物 | 官方与 kaiwu 产品行 |

门层永远最高，所以成员写不动自己的身份与组织模型——这是结构保证，不是藏按钮。前台**永不重写共享层**（首次创建与组合对账除外）；重写它一次就抹掉了全员设置、插件启停与 MCP 配置。

`scripts/praxis/patch-*.mjs` 的 20 个补丁直接改安装根里的包源码，**两端都吃到**（不是 Desktop 独有）。每个补丁带字节级校验，遇到未知输入 fail closed，绝不猜。

理由见 [B1-005](adr/batch1/B1-005：一份共享profile，每人一份门层.md)、[B1-010](adr/batch1/B1-010：补丁只许两处外框，未知字节即失败.md)。

## 共享知识库

`workdsh-plugin-knowledge` 的数据**不在**成员私有 home 里：索引状态与原件都落在
一个共享存储根，Web 由门层把它指到 `<instance>/shared/knowledge`，Desktop 留空即
本机 `DSH_HOME/knowledge`。两侧同一套代码、同一套语义。

| 路径 | 内容 |
| --- | --- |
| `<storageRoot>/index/<table>.json` | 小表整表一个对象：`bases` / `rules` / `sessions` / `selections` / `defaults`。 |
| `<storageRoot>/index/<table>/<key>.json` | 一条一个文件：`documents` / `folders` / `chunks` / `vectors` / `standalone`。 |
| `<storageRoot>/objects/<docId>/<revId>/original.<ext>` | 上传原件，只写不改。 |
| `<storageRoot>/locks/<table>.lock` | 表级跨进程互斥。 |
| `<storageRoot>/locks/structure-<kbId>.lock` | 库级结构锁：文件夹增删改移与上传的重名判定都在它之内。 |

三条语义是这块目录存在的理由，改任何一个都要先改这里：

1. **读先比指纹**：每次读都比 `mtimeMs:size`，变了就重读——别的成员进程写的记录，
   下一条请求就能看见。
2. **锁内重读再写**：拿 lockfile → 重读最新 → 只改这一条 → 同目录临时文件
   `rename` 原子替换。两个成员并发上传是「各加一条」，不是互相覆盖。
3. **原件自持**：上传的字节留在共享 `objects/`，不再复制进上传者的
   `DSH_HOME/library`。成员 A 上传、成员 B 下载是「全员共库」的最低条件。

### 文件夹是一等对象，路径是投影

`folders` 表存 `{ id, kbId, parentId?, name }`，文档只记 `folderId`。DTO 上的
`relativePath` 是读取时沿 `parentId` 链算出来的**投影**，不落盘——因此：

- 空文件夹可以存在（它就是一行，没有任何文档引用它也照样在）；
- 重命名/移动文件夹只写 **1 条记录**，子树里几百篇文档一条不动，天然原子；
- 旧字段 `relativePath` 保留不删，只作为回滚保险，不再被读取。

同级不允许重名（文档×文档、文档×文件夹、文件夹×文件夹都算）。写操作可以带
`onConflict: replace | abort | suffix`；不带而撞名则回 `KB_NAME_CONFLICT` 并附冲突
摘要，页面据此弹「使用新的 / 使用已有的 / 共存」。冲突判定在库级结构锁内完成。

文档有独立的「已归档」态（`archivedAt`）：从列表默认结果与 BM25 建索引里排除，
chunks 与原件保留，可恢复。删除非空文件夹 = 归档其中全部文档后删除整棵子树。

理由见 [B2-001](adr/batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md)、
[B2-002](adr/batch2/B2-002：知识库原件自持，脱离成员私有library.md)、
[B2-004](adr/batch2/B2-004：文件夹是一等对象，路径是投影.md)。

这不是操作系统级隔离的替代品：所有成员 Host 仍跑在同一 OS 账户下（见下文硬约束）。

理由见 [B2-001](adr/batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md)、
[B2-002](adr/batch2/B2-002：知识库原件自持，脱离成员私有library.md)、
[B2-004](adr/batch2/B2-004：文件夹是一等对象，路径是投影.md)。

## 两个壳的差异

| 维度 | Desktop | Web |
| --- | --- | --- |
| 隔离单位 | 1 个进程 + 1 个 `DSH_HOME` | 1 个成员 = 1 个进程 + 1 个 `DSH_HOME`，前台做身份与路由 |
| 组合归属 | 自己的 profile | **一份共享 profile**（`<instance>/profile`）+ 每人一份门层 |
| 身份来源 | `identity-local`，单人 | 同一个 provider，值来自名册（id / role / organizationKind） |
| 模型与凭据 | 自己的 key，自己在设置里改 | **组织一份**（`models.yml` + `credentials.yaml`），只在 `/admin` 改 |
| 企业连接 | 有（`workdsh-enterprise-connection`） | 无（前台只有本地身份） |
| 授权 | 不需要 | 前台按角色判定，被拒请求不转发 |

**Web 不是操作系统级隔离**：所有成员 Host 跑在同一个 OS 账户下，在自己 Host 里起 shell 就能读别人的 home。也没有任何界面或 API 会替一个成员读另一个成员的主目录——那是产品事实，不是策略。

理由见 [B1-002](adr/batch1/B1-002：隔离单位是进程与DSH_HOME而非principal.md)、[B1-003](adr/batch1/B1-003：组织即实例，没有多组织.md)、[B1-007](adr/batch1/B1-007：组织模型只在admin，经门层投影.md)。

## 系统级硬约束

1. 一个载体里**不得有第二个 DSH 安装实例**；官方源码不得被克隆、引入或编译进产品构建。
2. 官方包版本以 `upstream.json` 为唯一真值；改它必须跑 `check:desktop-dsh-alignment` 与 `check:web-dsh-alignment`。
3. 成员 home 内**不出现 `node_modules`**；额外装的包只落在共享 profile。
4. 前台**不往官方页面文档里写任何内容**；身份卡与组织入口是 `packages/bundle` 的客户端插件槽位。
5. 客户端 UI 只走稳定 `data-slot` 属性 + CSS，不新增组件、不复制官方 markup、故障开放。
6. 补丁只允许官方 `native-workbench-frame-patch` 两处外框接缝；未知字节 fail closed，保留精确回滚。
7. 门只绑 loopback；不要为了「方便访问」把 `--bind` 改成对外地址。
8. 成员 Host 端口先探测再分配（默认从 39400 起），不假设端口空闲。
9. 不做多组织；一个实例就是一份名册、一份凭据存储、一份组合。
10. 组织**提供**插件集，不实施强制管控：成员有 shell，可以给自己 profile 装东西。
11. 管理动作审计写 `<instance>/audit.jsonl`，不含密钥、不含会话内容；对话审计是另一条后端通道，不属于本外壳。
12. 直接调 `pnpm`，永不使用 `corepack`（`COREPACK_ROOT` 会让被它启动的生命周期脚本重入版本校验并失败）。

## 待清算

以下仍在服役但已判死刑，随对应里程碑重造或清理，不在此前修补：

- `apps/desktop/scripts/prepare-workdsh-runtime.mjs` 以相对路径 import `packages/instance/src`：外壳伸进兄弟包源码，违反「以打包产物消费共享包」，打包时漏拷才会炸。
- `packages/plugins/{admin,applications,automations,identity,model-policy,pages,tables,usage}`：有 `src/`、没有 `package.json`，永远不是工作区成员。
- `apps/web/src/proxy.mjs` 的 `inject` 接缝：目前**没有调用方**，留着只为证明注入是惰性的。重造 proxy 时删掉。
- `apps/desktop/docs/` 混着客户交付物（知识库文档治理建议）与工程文档，应分目录。
