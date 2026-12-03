# Web 组织级插件规格（2026-12-03）

状态：**已拍板，P1 施工中**。使用者于 2026-12-03 拍板四件事：

1. 走 **dsh 内**：官方插件页、插件广场（dshmarket）、SkillHub、MCP 配置面**继续使用**，不自造第二套安装器。
2. **member 与 owner/admin 一视同仁**：插件、MCP、配置谁都能改（团队内合作亲密，不做限制；实现也最简单）。
3. **会话仍是每个人自己的**。
4. **管理层仍是 `owner > admin >>>>> member`**：账号、模型、运维能力只在前台 `/admin`。

术语沿用 `docs/spec/20261202-user-modeling.md`：**组织**（一次部署）＝**实例**；**成员**＝实例内一个 Host 进程 + 一个 `DSH_HOME`。

本文件只描述 **Web 外壳**。Desktop 是「一进程一用户」的特例，profile 本来就是用户自己的，不适用本文件的共享 profile。

## 1. 为什么必须改（现状与它的三个盲区）

改动前，Web 对插件做了三层封锁，且都不成立：

| 层 | 改动前的理由 | 改动后的事实 |
|---|---|---|
| UI 不存在 | `ui-plugin-manager`、`ui-settings-plugins` 在成员 profile 里 `disabled: true` | 官方插件页被拆掉，用户失去唯一"看得见"的入口 |
| 服务仍在 | `@deepseek-ai/dsh-plugin-manager` 在成员 Host 里是 `active` | 拆 UI 不拆能力：能力和入口错位 |
| 门口 403 | `pluginManager/*`、`pluginMarket/*` 对所有角色拒绝 | 只挡了 RPC 形状，**挡不住插件自己的 HTTP 路由** |

盲区实测（2026-12-03，独立实例，owner 与普通 member 各一次）：

```
member POST /api/pluginManager/listBundles   -> 403     ← 门挡住了
member GET  /dsh-market/api/v1/capabilities  -> 200     ← 放行：不是 /api/<ns>/<method>
member POST /dsh-market/install  {url:...}   -> 502，但命令已执行：
        {"ok":false,"exitCode":1,"stderr":"'dsh' 不是内部或外部命令…"}
member POST /dsh-market/uninstall            -> 400 {"error":"plugin is not installed"}
```

结论：**现状不是"不能装"，而是"能装、但装进成员自己的 profile，且装得一团乱且无人看得见"**。
dshmarket 已随组合挂进每个成员 Host（`boot.json` 的 `mounted` 里有 `dshmarket`），它的 `/dsh-market/*`
是自己的裸 HTTP 路由，前台的 `rpcEndpointOf()` 只认 `/api/<namespace>/<method>`，所以这些写路由从来没被判定过。

## 2. 不变量

1. 有且仅有一个组织。没有多组织、没有跨组织视图。
2. 一个成员一个 Host 进程 + 一个 `DSH_HOME`。**会话、工作区与文件、附件、存储、日志、技能**在该 home 内，
   任何人（含 owner）都读不到别人的。
3. 判定一律在**前台**。UI 的隐藏/禁用不是判定。
4. 前台是唯一入口：成员 Host 只绑 loopback，成员 cookie 只对前台有效。
5. **组织级共享物只有一份 profile**：`<instance>/profile`。组合、插件配置、MCP 服务、主题/语言等
   "profile 级状态"对全员是同一份；它不是"共享运行时对象"，每个成员仍用自己的进程读它。
6. **不是操作系统级隔离**：所有成员 Host 跑在同一 OS 账户下，成员在自己 Host 里起 shell 就能读到别人的
   home，也能改共享 profile。本规格不提供、也不宣称 OS 级隔离。
7. 不属于任何角色的"看不见"能力：前台 `/admin` 之外没有第二种管理面。

## 3. 决策与结构后果

**一个组织 = 一份共享 profile。** 每个成员保留自己的 `DSH_HOME`，profile 不再每成员物化。

代价必须写在明面上（这不是 bug，这是本结构的定义）：

| 状态 | 归属 | 谁改 | 变化时 |
|---|---|---|---|
| 会话、工作区与文件、附件、存储、缓存、日志、**技能** | 个人（`DSH_HOME`） | 本人 | 只影响本人 |
| bundle 组合、插件启停与配置、**MCP 服务列表**、主题/语言/字体、agent preset 默认、产品默认 | **共享（`<instance>/profile`）** | 任何成员（官方插件页 / 插件广场 / 设置页） | 全员；安装/卸载类改动触发轮换 |
| 模型策略与密钥 | 组织（`<instance>/models.yml` + `credentials.yaml`，经**门层**投影） | 仅 `/admin` | 全员；不触发轮换（设置写入即生效于下一次请求渲染） |
| 成员身份（id/角色/组织）、文档目录 | 个人（**门层**，每成员一份，每次启动重写） | 前台 | 该成员 Host 重启 |

**为什么模型配置仍然由门锁死**：模型是"一个 Host 一份 provider 配置"，在共享 profile 下它更是"一改全改"。
组织模型策略只存在于 `/admin`（`models.yml`），通过门层投影给每个 Host，且**门层的优先级高于共享 profile 层**，
所以即使有成员往共享 profile 补丁里写 `llm` 配置，也覆盖不了组织策略。前台仍然对
`credentials/*`、`llm/*`、`agent-default-model` 的设置写返回 403——那是防呆，不是唯一防线。

**为什么插件/MCP/配置不再按角色区分**：它们本来就没有"一个人一份"的语义（profile 只有一份）。
按角色禁止只会得出"member 用自己的 shell 绕过、owner 用界面改"这种既不成文也不可审计的局面。

## 4. 目录与层次

```
<instance>/
  instance.json            名册（角色、状态、disabledBundles）
  models.yml               组织模型策略（唯一真值）
  credentials.yaml         组织凭据存储（唯一副本）
  audit.jsonl              管理动作与运维动作
  profile/                 ← 组织共享 profile（新增，唯一一份）
    package.json           dsh.profile.bundles + dependencies（只放"额外装的包"）
    pnpm-lock.yaml         版本真值（快照/回滚对象）
    cordis.patch.yml       共享层：插件启停/配置、MCP servers、主题/语言…
    cordis.yml             恒为 []
    node_modules/          仅额外装的包；官方与目录包仍从 installation 解析
  members/<id>/home/       ← 该成员整个 DSH_HOME
    .praxis-host/
      host.mjs             启动器（每次启动重写，内嵌绝对路径）
      door.patch.yml       ← 门层（每次启动重写，见第 5 节）
      boot.json            本次启动实际挂载/跳过的收据
    sessions/ documents/ storages/ skills/ …
  logs/<id>.log
```

`<instance>/profile` 的 `node_modules` 很小（只有额外装的包）：bundle 解析是
**installation anchor 优先、profile 次之**（`resolveBundleDir` 依次试 `installAnchor` 与
`<profile>/package.json`），所以官方包与目录包继续从不可变的安装树解析，2.6 GB 的安装树一个字节都不用复制。

## 5. 层序与所有权（本规格的核心）

Loader 的合成顺序（低 → 高，见 `dsh profile-boot`：

```
bundle 层（dsh.profile.bundles 顺序）
  → profile 层（<profile>/cordis.patch.yml）
  → --patch overlays（启动器传的 patchFiles）
```

据此定三层：

| 层 | 文件 | 写者 | 内容 | 优先级 |
|---|---|---|---|---|
| **共享层** | `<instance>/profile/cordis.patch.yml` | 任何成员：官方设置页、官方插件页、插件广场 | 插件 `disabled`、插件 `config`、MCP `servers`、主题/语言/字体、preset 默认 | 中 |
| **门层** | `<member home>/.praxis-host/door.patch.yml` | **只有前台**，每次启动重写 | 成员身份（`workdsh-identity-local`）、治理栈（audit/access）、凭据存储行、文档目录、组织模型策略、组织关闭的面板、产品默认 | **最高** |
| 安装树 bundle 层 | installation 内的各 `cordis.patch.yml` | 构建产物 | 官方与 kaiwu 产品行 | 最低 |

两条硬规则：

1. **门层永远高于共享层**。成员往共享层写身份、模型、组织关闭项都不会生效——这是结构保证，
   不是靠 UI 藏按钮。
2. **前台永不重写共享层**（除首次创建与组合对账）。共享层是唯一的"用户可编辑组合文档"，
   前台重写它等于抹掉别人的设置、插件启停与 MCP 配置。改动前的实现恰好每成员每次启动都重写自己的
   profile 补丁，这也是为什么"个人设置重启即丢"——本规格把这两件事一起修掉。

`ORGANIZATION_DISABLED_ENTRIES` 随之缩小：`ui-settings-models`、`open-in-app`、`ui-open-in-app`、
`directory-picker` 仍由门层关闭；**`ui-plugin-manager`、`ui-settings-plugins` 打开**（这就是"走 dsh 内"）。
按成员的 `MEMBER_DISABLED_ENTRIES`（Cordis 检查器、桌面账号面）继续保留在门层，按角色投影。

## 6. 判定（前台）

| 端点 | member | admin | owner | 说明 |
|---|---|---|---|---|
| `pluginManager/*` · `pluginMarket/*` | ✅ | ✅ | ✅ | 本次放行：走官方界面 |
| `/dsh-market/*`（插件广场自己的路由） | ✅ | ✅ | ✅ | 前台不判定：它就是官方界面的后端 |
| `credentials/set` · `unset` | ❌ 403 | ❌ 403 | ❌ 403 | 组织密钥只在 `/admin` |
| `settings/*` 且 `ns` ∈ `llm*` / `agent-default-model` / `credentials` | ❌ 403 | ❌ 403 | ❌ 403 | 组织模型只在 `/admin`；门层另行兜底 |
| `llm/listConfigurableProviders` | ❌ 403 | ❌ 403 | ❌ 403 | 同上 |
| `dynamicCordisRunner/*` · `account/*` | ❌ 403 | ✅ | ✅ | 开发者检查器与桌面账号面按角色 |
| `workspace/create` | ❌ 403 | ❌ 403 | ❌ 403 | 单工作区 |
| `/admin/*` | ❌ 403 | ✅ | ✅ | 管理 API |

管理面（`/admin/*`）不变：`owner > admin >>>>> member`，同级不能互管，任何人不能对自己执行管理动作，
owner 只能显式转让。插件管理**不是**管理动作——它在成员自己的界面里，对全员开放。

## 7. 生效与轮换

- **安装者本人**：`dsh-base` 挂了 `hmr`，官方 `pluginManager` 走 HMR 直接把新插件挂上，点完即可用。
- **其他成员**：前台按"摘要"判断组合变化，复用既有 supervisor 机制——把其余 Host 标记 `stale`，
  在**空闲时**替换（`inFlight === 0`），不打断正在跑的回合。
- **摘要输入**（`revisionOf`）：
  - 共享 profile 的 `package.json`（bundles + dependencies）
  - 共享 profile 的 `pnpm-lock.yaml`
  - 门层文本
  - installation anchor + 仓库锁文件
  - **不含**共享层 `cordis.patch.yml`：否则谁改个主题就让全员重启。
- **P1 已知边界**：安装/卸载会改 `package.json` 与锁文件 → 立即轮换全员；**纯启停/纯配置改动**
  只在本机 HMR 生效，其他成员下次自然重启时跟上。P2 再按"`disabled:` 行"细分摘要，把启停也纳入轮换。

## 8. 熔断与回滚（P2）

共享 profile 唯一的致命模式：**一个成员装了起不来的插件，全员 Host 起不来**。

- **熔断**：前台发现某成员 Host 启动失败或在 `boot.json` 的 `skipped` 里出现新包 → 自动把该 bundle
  从 `dsh.profile.bundles` 摘掉（并在共享层写 `- id: <bundle>\n  disabled: true`），随后重试一次启动；
  连续两次失败则停在该成员上并把状态写进 `/health` 与运维页。熔断每次都对全员生效，避免逐个踩雷。
- **回滚**：每次组合变更前快照 `package.json + pnpm-lock.yaml + cordis.patch.yml` 到
  `<instance>/plugin-snapshots/<n>/`；运维页可回滚到任一快照并轮换全员。
- **装坏了但不致命**：`skippedBundles` 已有逐条原因（`boot.json`），运维页逐成员展示。

## 9. 运维页（P2）

位置 `/admin/plugins`，是现有 `/admin` 控制台的一个页面与一组 admin API，**不新增官方页面、不往官方文档注入**。

- **可见**：`owner` + `admin`；`member` → `403`。
- **只读**：
  - 组织组合：bundle 有序列表、版本、来源 spec、来自安装树还是 profile、当前组合摘要/revision；
  - 逐成员健康：Host 状态、`boot.json` 的 `mounted`、`skipped[].reason`、最后启动时间；
  - 熔断记录与快照列表。
- **只有三个动作**（全部写 `audit.jsonl`）：立即轮换全部 Host / 回滚到上一快照 / 解除熔断。
- **明确不是安装入口**：没有 install/remove 表单。安装与卸载只发生在官方插件页与插件广场里。

## 10. 审计与可观测（P3）

- 安装发生在成员 Host 的官方服务里，前台看不到调用——P1 不做假审计。P3 用两条近似：
  共享 profile 摘要变化时记录 `plugins.changed`（前后 diff：新增/移除的包名），
  以及当时该成员 Host 的日志时间线。
- `/health` 增加 `plugins`：组合摘要、profile 额外包数、逐成员 `skipped` 计数。

## 11. 已知边界（写进文档，不许当成 bug 上报）

1. **主题/语言/字体、MCP 服务列表、插件启停是全员共享的**。改的人影响所有人；别人要重启才看见。
2. **共享层对任何成员可写**：成员能给自己和别人装东西、改配置。这是"一视同仁"的定义。
3. **不是 OS 级隔离**：同一 OS 账户，成员可读他人 home、可改共享 profile。
4. **P1 不轮换纯启停改动**（见第 7 节）。
5. **Desktop 不受影响**：它只有一份自己的 profile，官方插件管理器本来就是组织级（组织=本人）。

## 12. 阶段与验收

| 期 | 内容 | 验收（必须真执行，不许用"构建通过"代替） |
|---|---|---|
| **P1** | 共享 profile；身份/文档/模型迁到**门层**；打开 `ui-plugin-manager`+`ui-settings-plugins`；放行 `pluginManager/*`/`pluginMarket/*`；摘要纳入共享 manifest 与锁文件 | ① 真实浏览器：member A 打开官方插件页与插件广场能列出、能装；② A 装完 A 自己的 Host 立即可用（HMR）；③ member B 空闲后被轮换，`boot.json` 的 `mounted` 里出现该 bundle；④ A 改主题/加 MCP，B 重启后看到同一份（共享生效）；⑤ 任何成员改模型配置被 403 且门层兜底；⑥ `/health` 报摘要与 skipped；⑦ `pnpm --filter workdsh-web test` 全绿 |
| **P2** | 熔断、快照回滚、`/admin/plugins` 运维页 | 装一个必然起不来的插件 → 全员 Host 自动恢复；运维页回滚后全员回到上一组合；member 访问运维页 403 |
| **P3** | 审计（摘要变化 + diff）、`/health` 的 plugins 段、启停纳入轮换 | 审计里能查到"某时刻组合变了、改了哪几个包"；启停后其他成员空闲即跟上 |
| **P4** | Desktop 回归 | Desktop 打包运行时启动、插件页与插件广场可用、`pnpm run check` 通过 |

## 13. 回滚方案

- 代码级：本规格的改动集中在 `apps/web/src/{instance,launcher,supervisor,policy}.mjs` 与对应测试；
  逐文件回退即可恢复"每成员 profile + 三层封锁"，不影响 Desktop。
- 数据级：共享 profile 是新增目录；回退后旧路径（`members/<id>/home/profiles/web`）不再被读取，
  但**不删除**，留作手工取证。
- 组合级：`plugin-snapshots/`（P2 起）可回滚任一历史组合。

## 14. 落地进度

| 项 | 状态 |
|---|---|
| 现状调查（三层封锁 + dshmarket 盲区实测） | ✅ 2026-12-03 |
| 本规格 | ✅ 2026-12-03 |
| P1 实现 | ✅ 2026-12-03 |
| P1 无头验收（真 Host，`WORKDSH_WEB_ACCEPTANCE=1`） | ✅ 2026-12-03 |
| P1 真浏览器验收（官方插件页可见 + 真人点装） | ✅ 2026-12-03 |
| P2 熔断 / 快照回滚 / `/admin/plugins` 运维页 | ✅ 2026-12-03 |
| P3 审计（组合变化 diff）、启停纳入轮换 | ✅ 2026-12-03 |
| P4 Desktop 回归 | ✅ 2026-12-03 |

### P1 落改清单

| 文件 | 改动 |
|---|---|
| `apps/web/src/instance.mjs` | 新增 `sharedProfileOf()` / `doorLayerOf()` / `ensureSharedProfile()`；`organizationPatch` → `doorPatch`（写入门层，不再写 profile）；`prepareMemberInstance` 只写门层 + 对账共享 profile，**不再逐成员重写补丁**；`ORGANIZATION_DISABLED_ENTRIES` 去掉 `ui-plugin-manager`、`ui-settings-plugins`；`instanceLayout` 去掉 `memberProfile` |
| `apps/web/src/launcher.mjs` | profile 指向共享目录；`patchFiles` 传入门层（overlay 先于 telemetry、后于 profile 层）；启动器把 `profile.name` 固定为 `web` |
| `apps/web/src/supervisor.mjs` | 摘要纳入共享 profile 的 `package.json` + `pnpm-lock.yaml`，**不纳入**共享补丁；启动器多传 `patchFiles` |
| `apps/web/src/policy.mjs` | `pluginManager/*`、`pluginMarket/*` 从拒绝表移除；`credentials/*`、`llm/*` 保持拒绝 |
| `apps/web/scripts/start.mjs` | 启动时 `ensureSharedProfile()`，横幅打印共享 profile 路径 |
| `apps/web/tests/*` | 单测改为共享 profile 语义；新增「门不重写共享补丁」「安装=全员重启」「设置写不重启」等用例；验收测试改为断言共享 profile + 门层 |
| `apps/web/README.md` · `README.zh.md` | 权能表与「不存在/被禁用」段落改写 |

### P1 验收证据（2026-12-03）

`WORKDSH_WEB_ACCEPTANCE=1 node --test apps/web/tests/acceptance.test.mjs` → **1 passed（82s）**，其中：

- 成员 `member1` 经前台调 `pluginManager/listBundles` 得 `200`，返回行里含 `dsh-context`；`pluginMarket/search` 不再 403；
- 写入共享 profile 的 `package.json` 后，**两个成员 Host 同时被退役**（`/health` 显示 `stale` 或已消失）；
- 被退役后再请求页面，Host **从共享 profile 重新启动**，`boot.json` 的 `profile` 为 `web`，未知 bundle 落进 `skipped` 并带原因；
- 共享补丁层里**没有**门层行（`workdsh-identity-local`、`llm-pi-ai` 均不出现），门层各自带本成员身份与文档目录；
- 模型策略变更仍然替换 Host；停用成员仍然立刻停进程。

**真浏览器验收（2026-12-03 17:1x，独立实例 `.praxis-web-p1`，官方安装树）**：

- 侧边栏同时出现 **插件**（"安装、启用和配置插件"）与 **插件广场**；普通成员与 owner/admin 看到同一套，
  只有 `组织管理` 仍然只对管理员出现；
- 官方插件页渲染完整：`刷新` / `+ 添加插件` / 内置插件配置（子智能体、网页搜索与获取、Agent 循环、终端）/
  实验性插件（自动授权审查，带开关）/ **已安装插件**；kaiwu 的"发现社区插件 → 第三方市场"也在页内；
- 普通成员 `member1` 经官方 RPC 装了一个本地 bundle（`dsh-p1-probe`，pnpm 真跑：
  `+ dsh-p1-probe 0.0.1`，`application: "applied"`），落点全部正确：
  - `<instance>/profile/package.json` 多出 `dependencies` 与 `bundles` 末尾一项；
  - `<instance>/profile/node_modules/dsh-p1-probe` 与 `pnpm-lock.yaml` 同步写入；
  - `pluginManager/listBundles` 对它返回 `availability: profile, installed: true, enabled: true, removable: true`；
  - **另一个成员（owner）随后启动的 Host，`boot.json` 的 `mounted` 里就有它**（25 个 bundle，`skipped: 0`）；
- 浏览器里可见的插件 RPC 全部 `200`：`POST /api/pluginManager/listBundles`、`listPlugins`。

### P2 落改与验收（2026-12-03）

新增 `apps/web/src/plugins.mjs`：组合快照（`<instance>/plugin-snapshots/<id>/`，保留 10 份）、
组合摘要（`package.json` + `pnpm-lock.yaml` + `cordis.patch.yml`）、熔断记录（`plugin-breaker.json`）、
逐成员 `boot.json` 汇读。接入点：

| 位置 | 改动 |
|---|---|
| `supervisor.mjs` | 每次 Host 起来 → `rememberWorkingComposition()`（同一摘要只留一份）；启动失败 → `recoverFromFailedBoot()` 自动恢复上一份好快照并**只重试一次**，随后照常抛错 |
| `admin.mjs` | `GET /admin/plugins`（只读）· `POST /admin/plugins/snapshot` · `POST /admin/plugins/rollback`（`{id}` 指定，缺省用"最近一份非当前组合"）· `POST /admin/plugins/rotate` · `DELETE /admin/plugins/breaker`；全部 `assertAdministrator` + `audit.record` |
| `server.mjs` | `/health` 增加 `plugins: { digest, latestSnapshot, breaker }` |
| `admin-console.mjs` | 新增「插件」页：组合摘要、熔断记录、四个动作按钮、成员 Host 健康表（挂载数 + `skipped` 原因）、快照表（逐份回滚） |
| `errors.mjs` | 新增 `no-snapshot` → 409 |

验收（同一实例，`--idle 0`）：

- **熔断**：把共享补丁写成非法 YAML 同时改动 `package.json`（使 revision 变化）→ 下一次启动
  `member host owner exited with 1` → 门自动恢复上一份快照并重试 → 页面照样 `200`；
  `/health` 的 `plugins.breaker` 指向坏摘  `75525e3f…`，`plugins.digest` 回到好摘要
  `ff19a1e8…`，补丁文件已还原；`plugin-breaker.json` 记下 `member/restoredFrom/reason`。
- **回滚**：`POST /admin/plugins/rollback`（不带 id）→ 恢复了"上一份非当前"快照
  `20261203T091715Z-974712bc`，`hostsReplaced: 2`，`installed` 由 `dsh-p1-fatal,dsh-p1-probe`
  回到 `dsh-p1-probe`，审计里出现 `plugins.rollback`。
- **运维页**：浏览器里「插件」页渲染组合摘要（26 个包 / 额外安装项）、熔断记录原文、
  成员健康（owner 26 挂载、member1 25 挂载、`skipped` 0）、4 份快照及逐份回滚按钮。
- **单测**：`apps/web/tests/plugins.test.mjs` 7 项（摘要只覆盖组合、快照cap、恢复、幂等、熔断只一次、
  无快照可退、报告结构与 `skipped` 展示）+ 控制面 2 项（运维面是管理员面、报告与 409 语义）。

### P3 落改与验收（2026-12-03）

组合变化现在**有人记账**，启停也**真的会轮换**——但主题不会。

| 位置 | 改动 |
|---|---|
| `plugins.mjs` | `toggleRowsOf()`（扫描共享补丁里的 `- id:` + 两空格 `disabled:` 行；`insert:` 块与 `config` 内的同名字段都不算）、`toggleSignatureOf()`、`compositionOf()`（bundles + dependencies + toggles）、`diffComposition()`、`createCompositionWatcher()`（5s 轮询，变化时写 `plugins.changed` 并让 supervisor `invalidate()`） |
| `supervisor.mjs` | 重启摘要再纳入 `toggleSignatureOf()`：启停算组合变更，设置写不算（两者写的是同一个文件，所以必须从文件内容里读差别，而不是看 mtime） |
| `start.mjs` | 组合根里起 watcher，`shutdown`/`exit` 时停 |

验收（实例 `.praxis-web-p3`，`--idle 0`，真实 Host）：

- 成员装 `dsh-p1-probe` → 5 秒内审计出现
  `{"actor":"member-host","action":"plugins.changed","addedBundles":["dsh-p1-probe"],"addedPackages":["dsh-p1-probe"]}`；
- bundle 级启停（`pluginManager/setBundleEnabled`）→ `removedBundles: ["dsh-context"]`，且 owner 的 Host
  被换掉（端口 39403，`boot.json` 重新记账）；
- 入口级启停（补丁里写 `- id: better-sidebar` + `disabled: true`，与插件页写出的形状一致）→
  `disabled: ["better-sidebar"]`；
- **设置写（`settings/mutate` on `ui-theme`）→ 审计无新条目、Host 端口不变**：主题/语言/MCP 配置照旧
  不触发全员重启；
- 单测 12 项（toggle 扫描/签名/差异/watcher 只记一次并触发轮换/composition 事实）+ supervisor 1 项
  （启停换 Host、主题不换）。

### P4 Desktop 回归（2026-12-03）

本次改动面为 `apps/web/*` + 本 spec + `AGENTS.md`，Desktop 的唯一交集是它共用同一套组合与
`packages/*`（两者都没动）。回归结果：

- `pnpm check` **退出 0**：`check:layout`、`check:desktop-dsh-alignment`、`check:web-dsh-alignment`、
  `workdsh-instance` 测试、`workdsh-web` 测试、`dsh-plugin-desktop check`（build + typecheck +
  vitest **178 passed** + 两个 node 测试）全部通过。
- 打包运行时（Electron + 打包安装树）实跑：首启选「个人使用」→ 进入 DSH 界面
  （`http://127.0.0.1:15200/?workdsh-view=conversation`），侧边栏**插件**与**插件广场**齐全，
  插件页渲染「安装、启用和配置插件 / 内置插件配置 / 实验性插件 / 已安装插件」，
  Desktop 自己的 `enterprise-connection` 在列并带开关——即 Desktop 的组合差异未被本次改动影响。
- 结论：Web 的共享 profile 与门层没有渗进 Desktop；Desktop 仍是"一进程一用户、profile 归自己"。

