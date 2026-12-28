# kaiwu 架构

同一套官方 DSH 发布包（`0.2.2-rc.5`）、同一份组合、同一批 kaiwu 功能包，被两个外壳承载：**Desktop 跑 1 份进程，Web 跑 N 份进程 + 一个前台门**。分叉的只有「份数」和「谁证明身份」，不是运行时。

| 目录 | 职责 |
| --- | --- |
| [`apps/desktop`](../apps/desktop) | Electron 载体（`src/` 20 个文件）、安装根构建、打包与发布、打包运行时验收。 |
| [`apps/web`](../apps/web) | Web 外壳：前台门（身份/授权/路由）、成员 Host supervisor、共享 profile 与门层、控制面 `/admin`。 |
| [`packages/bundle`](../packages/bundle) | 产品行 `workdsh-bundle`：品牌、外观、导航、社区市场、诊断，以及客户端 harness（身份卡、组织管理入口、原生 Slot 加载态守卫与断线/重启恢复）。 |
| [`packages/instance`](../packages/instance) | 两个外壳共用的落盘原语：profile 物化、模型策略渲染、凭据引用、实例 revision。 |
| [`packages/plugins/*`](../packages/plugins) | 业务插件（随包 7 个：`assets` / `connectors` / `experts` / `official-writing` / `projects` / `skills` / `workbenches`）+ 治理栈（`audit` / `access` / `access/session` / `access/tool`）。 |
| [`packages/providers/*`](../packages/providers) | 身份 provider（local / oidc / enterprise）、`library-team`、`runtime-isolated`、`browser-session`。 |
| [`packages/asset-core`](../packages/asset-core) · [`ui`](../packages/ui) · [`contracts`](../packages/contracts) · [`tooling`](../packages/tooling) · [`test-support`](../packages/test-support) | 单源资产解析内核（格式注册表/MIME/`accept`、BOM→UTF-8→GB18030 解码、`safeZip`、无损表格派生与只读 `node:sqlite` 镜像、`sha256` 不可变派生缓存）、组件与样式、契约、构建脚本、测试支撑。 |
| [`packages/enterprise-connection`](../packages/enterprise-connection) | 企业登录与协作的 bundle（随包出厂，登录后才激活）。 |
| `profiles/shared/` | **两端唯一真源**：`composition.json`、`pi-ai-catalog.json`、`praxis-defaults/` 六个默认补丁（侧边栏 / 仅标准模式 / 默认最高权限 / 上下文 / 记忆系统 / 对话简洁展示）、官方客户端清单与 runtime overrides。 |
| `scripts/praxis/` | 20 个官方包/社区包源码补丁（构建期应用到安装根，两端都吃到；含永久禁用官方 `dsh-tool-office` 的 `patch-disable-tool-office.mjs`；M10 已随 `dsh-ui-appearance` 清出 `patch-appearance-dark-dialog.mjs`）。 |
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
- **冷启动与重启可见闭环（M8）**：浏览器 HTML 导航 `GET /` 在成员 Host 未就绪时由前台门直接返回独立中文启动等待页并触发 `supervisor.warmup(memberId)`，轮询 `/whoami`（携带 `hostState`）就绪后自动跳转（不改官方页面字节）；`/admin` 模型变更提供原生 `<dialog>` 模态二次确认（移除提供商/清除密钥）与「服务正在重启 → 服务已重启就绪」进度弹窗，并经同源 `postMessage` 联动外层 `workdsh-bundle` 加速重连与状态提示。

理由见 [B1-004](adr/batch1/B1-004：判定在前台，按归属划线.md)、[B1-014](adr/batch1/B1-014：过期Host在空闲时轮换.md)、[B6-001](adr/batch6/B6-001：用Slot原生顶替管理加载态与单工作区空态，不补丁官方UI源码.md)、[B6-002](adr/batch6/B6-002：Web组织管理模型变更显式二次确认与Host重启告知.md)。

## 组合与安装根

- **一份组合**：`profiles/shared/composition.json`（`schemaVersion 1`）= 官方 2 + 产品 7 + 社区目录 12 + extra 0 = **21 个随包成员 bundle**，另加 `desktopOnlyBundles` 的 `workdsh-enterprise-connection`（安装根共 22 个；M9 已移除 `dsh-mineru`、`dsh-vision-plugin`，M10 已彻底清除桌面/浏览器自动化栈、`dsh-ui-appearance`、`dsh-playwright-browser` 与 `@deepseek-ai/dsh-experimental-auto-review`，并建立 `retiredBundles` 供存量实例升级自动摘除）。**列表顺序即 patch 链顺序**，是契约的一部分。
- **分级与出厂长关（M10）**：`composition.json` 声明 `optionalBundles`（14 项：可选产品包 `workdsh-plugin-experts`、`workdsh-plugin-workbenches` + 全部 12 个社区目录包）、`defaultDisabledBundles`（10 项出厂长关）与 `optionalFeaturePacks`（`libtv-video`、`changqingyun-presets`，默认关闭，通过门层环境变量 `WORKDSH_ENABLED_OPTIONAL_SKILLS` / `WORKDSH_ENABLED_OPTIONAL_EXPERTS` 投影）。Web 默认开机仅运行 **11 个核心活跃 bundle**（官方 2 + 核心产品 5 + 默认启用社区 4：`dsh-better-sidebar`、`dsh-mnemon`、`dsh-context`、`dsh-session-cleaner`）。`<instance>/instance.json` 通过三态显式覆写字段 `bundleOverrides` / `featureOverrides` 记录管理员在 `/admin`「能力」页签的操作，未触碰项跟随新版出厂默认，管理员显式选择在高频发版升级时永久保留。
- **一份安装根**：`apps/desktop/build/workdsh-runtime/profiles/kaiwu`。Desktop 打包带上它，Web 用 `WEB_INSTALLATION` 指向它。成员 profile **零 dependencies**，靠官方的安装根锚点解析 bundle，所以安装树一个字节都不复制。
- **同步**：开发时只有 `pnpm run runtime`（`scripts/sync-runtime.mjs`）写安装根：按内容指纹只编、只打、只换改过的包，最后核对安装根里每个自有包都是当前源码打出的那个（13 个自有发布包）。发布候选走 `pnpm release:pack`，两者不共用发布目录。
- **对账闸门**：`scripts/composition-parity.test.mjs` 断言组合（含 `optionalBundles` / `defaultDisabledBundles` / `retiredBundles`）与 Desktop 边界常量、与已建安装根、与 DSH 版本一致。它同时是「装上了但不在场」的事故防线。

理由见 [B1-006](adr/batch1/B1-006：安装根优先解析，成员profile零依赖.md)、[B1-011](adr/batch1/B1-011：pnpm单工作区，禁用corepack.md)、[B1-012](adr/batch1/B1-012：组合单一来源加对账闸门.md)、[B8-001](adr/batch8/B8-001：清出桌面与浏览器自动化、外观插件与实验自动审批，并建立退役包退场清单.md) ~ [B8-003](adr/batch8/B8-003：可选内置技能与专家模板的门层开关门控.md)。

## 补丁与三层叠加

Loader 合成顺序（低 → 高）：**安装树 bundle 层 → 共享 profile 层 → 门层 overlay**。

| 层 | 文件 | 谁写 | 内容 |
| --- | --- | --- | --- |
| 门层 | `<member home>/.praxis-host/door.patch.yml` | **只有前台**，每次启动重写 | 成员身份、治理栈、凭据引用、文档目录、组织模型策略、组织关闭的面板、产品默认 |
| 共享层 | `<instance>/profile/cordis.patch.yml` | 任何成员（官方插件页、插件广场、设置页） | 插件启停与配置、MCP 服务、主题/语言 |
| 安装树 | 各包自己的 `cordis.patch.yml` | 构建产物 | 官方与 kaiwu 产品行 |

门层永远最高，所以成员写不动自己的身份与组织模型——这是结构保证，不是藏按钮。前台**永不重写共享层**（首次创建与组合对账除外）；重写它一次就抹掉了全员设置、插件启停与 MCP 配置。

`scripts/praxis/patch-*.mjs` 的 20 个补丁直接改安装根里的包源码，**两端都吃到**（不是 Desktop 独有）。每个补丁带字节级校验，遇到未知输入 fail closed，绝不猜。此外，官方 `office-kit`（LibreOfficeKit 后端）、`skill-office` 与预设内 `tool-office` 因与 kaiwu 资料/公文链路冲突已永久禁用，构建与打包期一并剔除未使用的 `@deepseek-ai/libreoffice-kit*` 体积。

在产品默认层（`profiles/shared/praxis-defaults/`，两端统一消费）：仅保留并默认 `standard` 模式（关闭 `preset-ptc`/`preset-minimal`/`preset-cordis`），权限后端保持挂载但默认改为最高权限（`sandbox-policy: danger-full-access`、`approval: never`、`permission.defaultPreset: danger-full-access`，仍接受显式 `DSH_PERMISSION_MODE` 覆写），并在可写层一次性播种 `ui-chat` 对话展示默认「简洁」（`transcriptView: compact`、`performanceUsage: compact`，成员在设置中修改后仍持久生效）。客户端由 `workdsh-bundle` 与 `workdsh-plugin-experts` 通过公开槽位覆盖与 `data-slot` 样式隐藏模式切换、会话顶栏「标准模式」标签、设置 → 「Agent 预设」、插件「创建插件」禁用项、输入框权限选择与设置 → 常规「默认权限」（保留召唤数字员工的身份展示）；同时默认隐藏主对话区次级视图标签栏（轨迹/上下文/编队/记忆系统，右上角 `conversation.session.header.utilities` 放切换按钮，收起时自动回切「对话」）、在设置左栏插入「`···` 更多」项默认折叠全部第三方插件设置页，并将全局左栏「插件广场」收进「更多」菜单、「资料」更名为「资料与知识库」；Web 单工作区模式（`html[data-workdsh-workspaces='single']`）额外隐藏输入框上方的工作区选择器并在无数字员工时折叠该行（Desktop 保持工作区选择不变）。同时 `workdsh-bundle` 通过原生 Slot 注册守卫首屏加载态与单工作区空态（零修改官方 UI 源码）：未就绪期间以 `priority: -10` 临时顶替 `sidebar.workspaces`（就绪瞬间 `dispose()` 交回官方 `WorkspaceBrowser`），以官方 `hoc` 槽位 `conversation.hero.frame` 短路「选择工作区 / 选择一个工作区开始」空态并自动拉起默认工作台会话，并在 `shell.overlay` 展示运行期重启/重连顶栏胶囊。

理由见 [B1-005](adr/batch1/B1-005：一份共享profile，每人一份门层.md)、[B1-010](adr/batch1/B1-010：补丁只许两处外框，未知字节即失败.md)、[B6-001](adr/batch6/B6-001：用Slot原生顶替管理加载态与单工作区空态，不补丁官方UI源码.md)。

## 统一资产空间与解析计算（M7，A 档合体）

自 M7 起，原 `workdsh-plugin-library`、`workdsh-plugin-knowledge`、`workdsh-converters`、`workdsh-tabular` 与遗留未挂载的 `workdsh-plugin-office` 已全部合并/清除，统一由纯函数内核 `workdsh-asset-core`（`packages/asset-core`）和业务插件 `workdsh-plugin-assets`（`packages/plugins/assets`）承载：

| 层次 | 职责与边界 |
| --- | --- |
| `workdsh-asset-core` | 全仓唯一格式注册表（文档 / 表格 / 基础多媒体原件，含 OCR 可派生标记）、MIME 与前端 `accept` 生成器；UTF-8 BOM → 严格 UTF-8 → `gb18030` 统一解码；`safeZip` 防炸弹与路径穿越；PDF 页健康度分流（`pdf-triage`：原生文本层 / 扫描件 / 乱码 CMap / 混合页）；`PaddleOcrVlProvider` 离线版面解析适配器、图片纯字节尺寸探针与图文分类器（`text_dominant` / `mixed` / `visual`）、三级优先级去重队列（`P0 > P1 > P2`）与零依赖纯离线 Word（`.docx`）导出器；无损表格派生与只读 `node:sqlite` 镜像；`sha256 + kind` 内容寻址不可变派生缓存与全文读取接口。 |
| `attachment-local` 顶替 | 仅经 `cordis.patch.yml` 按 row `id: attachment-local` 覆写官方附件存储（零修改官方源码），同时接管 `saveFile` / `saveFileStream` 与 `saveImage` / `saveImages`。原件 byte-for-byte 落盘，入站即按 `sha256 + kind` 投机性预热 P0 派生与离线 OCR；发送消息前在 `agent/pre-step` 同步等待就绪（配 `shell.overlay` 实时进度胶囊与中止支持），并在 `llm/stream` 拦截中为纯文本模型（如 Qwen3.8-27B）改写 `{ type: 'image' }` 为结构化 OCR Markdown 文本、为多模态模型卸载纯文字图原像素（提供 `asset_inspect_image` 逃生舱），避免小模型读原件/浪费上下文。 |
| 离线 OCR 代理与成员私有识别中心（M9） | Web 端由前台门统一持有组织级 `ocr.yml`（默认启用，凭据落 `credentials.yaml`）并在 `/admin`「文档解析 / OCR」页提供热保存与连通探测（**0 次成员 Host 重启**）；前台暴露 loopback 内部代理 `/_internal/ocr/*` 承载跨成员 `P0 > P1 > P2` 排队与同 `sha256` 去重晋升，成员私有对话缓存（`<DSH_HOME>/assets-cache`）与共享资料库缓存（`<instance>/shared/assets-cache`）物理分离。资料与知识库上传图片与扫描 PDF 非阻塞秒返并走 P2 后台 OCR 入 BM25/向量检索与 `[1]..[m]` 溯源。全局左侧栏「更多 → OCR 识别」提供成员私有历史（`<DSH_HOME>/assets/index/ocr-history.json`）、原件/Markdown 左右对照、复制、`.md`/`.docx` 导出、参数重跑、直接拖拽识别与零重复 OCR 一键沉淀入库。 |
| 双模表格计算（当前门控关闭） | 完整实现保留，由 `workdsh-asset-core/formats` 单一编译期常量 `TABULAR_ASSETS_ENABLED`（当前 `false`）统一门控——关闭时对用户侧完全无痕（不暴露配置/开关/环境变量，`.csv`/`.xlsx` 不进白名单、会话直传不派生不注入、不注册 `table_inspect`/`table_exec`、隐藏 `table-preview`/导出路由与界面提示，单测显式传参保持双态全回归）。开启后暴露 `table_inspect(handles)` 与 `table_exec(handles, code)`：JS/TS 短脚本在 `node --permission --disallow-code-generation-from-strings --no-warnings` 隔离进程运行，`sql()` 由宿主侧只读 `:memory:` `node:sqlite` Worker 按白名单挂载镜像，支持受限 `emitTable()` 导出 `.xlsx` 与会话临时表 × `team` 持久表联查。 |
| 空间维度（`my` / `team`） | `my` 落在成员私有 `<DSH_HOME>/assets/`（承载个人文件、草稿/修订、AI 交付物及会话级 `compiled-citations`/`selections`）；`team` 在 Web 端由门层经 `WORKDSH_ASSETS_SHARED_ROOT` 指向 `<instance>/shared/assets/`（无门层的 Desktop/单机回落 `<DSH_HOME>/assets-team/`），延续 [B2-001](adr/batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md) 跨进程文件锁 + 原子替换与 [B2-004](adr/batch2/B2-004：文件夹是一等对象，路径是投影.md) 文件夹一等对象，节点模型预留 `grants` 扩展位。 |
| 正交 `knowledgeIndex`、会话作用域与引用 | 任意目录可独立开启 `knowledgeIndex`（Okapi BM25 CJK bigram + 切分 + 可选文档向量与 Rerank；**仅文档类支持向量**，按 `modelFingerprint + dims` 守代际，表格绝不建向量）。聊天采用**强作用域隔离**：输入框左下角资产弹窗默认优先展示 `team`（团队共享），支持文件/文件夹平权多选复选框（本会话生效，绝不内插正文，上方以胶囊条展示可随时卸载）与右侧星标 `★`（新会话自动带入）；原生 `@` 触发器负责正文内点名插入原生引用标签。**0 项勾选时禁止跨库检索**，模型须告知用户先勾选；勾选 ≥ 1 项时服务端将 `asset_search` / `asset_list` 范围硬锁定在已选子树与文件内，单选小文档（≤ 12k 且总预算 ≤ 32k）由 `agent/pre-step` 直喂、大文档给大纲 + `asset_read`、表格给结构摘要走 `table_exec`。`asset_search` / `asset_read` / 持久表与直喂文档共用 `TurnCitationStore` 短句柄，`llm/stream` waterfall 实时编译为严格 `[1]..[m]` 并落盘至成员 `my` 侧车（零修改 `ui-chat`，`turnTail` + `assistant-actions` 同源消费）。 |
| 存量升级 | M7 主运行时零双库兼容分支；M6 实例（`<instance>/shared/knowledge/` 含既有 `chunks` + `vectors`、`members/*/home/storages/workdsh_library/` + `library/objects/` 及实例其余完整文件）由独立只读源、幂等离线脚本 `scripts/migrate-m6-to-m7.mjs` 升级至可直接启动的全新 `<target>` 实例目录（支持 `--dry-run`、目标非空保护、缺失原件告警与核对报告）。 |

### 公文模板配方单一真源（M7-2）

`workdsh-plugin-official-writing` 在 `gb9704` 与 `gddf-internal` 模板定义中内建 `draftRecipe`，统一由 `buildTemplateDraftPrompt(template)` 生成结构化起草指令。`conversation.input.left` 注册 `TemplateDraftPicker` 二级弹窗，默认以「追加」模式（可切「替换」）直接写入当前会话输入框并聚焦，不覆盖已有草稿、不强制新建会话。

这仍**不是**操作系统级隔离的替代品：所有成员 Host 跑在同一 OS 账户下（见下文硬约束）。

理由见 [B2-001](adr/batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md)、[B2-004](adr/batch2/B2-004：文件夹是一等对象，路径是投影.md)、[B5-001](adr/batch5/B5-001：统一资产空间与解析内核，顶替attachment-local.md) ~ [B5-004](adr/batch5/B5-004：公文模板配方单一真源与输入框弹窗直填.md)、[B7-001](adr/batch7/B7-001：统一前置解析与离线OCR管线，收编会话图片与扫描PDF并清出mineru与vision插件.md) ~ [B7-003](adr/batch7/B7-003：组织级OCR配置、门层跨成员优先级排队代理与成员私有识别中心.md)；[B2-002](adr/batch2/B2-002：知识库原件自持，脱离成员私有library.md) 已正式废弃。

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
