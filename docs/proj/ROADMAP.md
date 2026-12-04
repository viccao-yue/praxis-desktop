# 里程碑

> 实施原则：
> - 每期聚焦单一专项，按严格前后置依赖推进；不并行抢戏。
> - 只保留一条长期产品分支（默认分支 `main`）。临时分支是评审用的，不是产品线。
> - **范围外只记不改**：发现不属于本期的问题，写进该期施工笔记并标「未改」，不顺手改。
> - 每期的退出验收必须含三项收口：本期新定的决策沉淀成 ADR、结构变化更新 `ARCHITECTURE.md`、本期在本文里标记完成。**不留文档，一期不算完。**

## M0：Desktop 单机版成型（3.0 → 3.6）：已完成

依据：[B1-001](../adr/batch1/B1-001：一份发布包一份组合，两壳只差份数.md) · [B1-010](../adr/batch1/B1-010：补丁只许两处外框，未知字节即失败.md) · [B1-011](../adr/batch1/B1-011：pnpm单工作区，禁用corepack.md)

目标：把官方 DSH 变成可发布的 kaiwu 桌面产品——Electron 只做载体，产品能力全在 kaiwu 的包与组合里，安装根可复现、可回滚。

范围：
- **载体**：主进程与本地 DSH host、自有子进程管理、端口/兼容性/诊断、命令管理、企业连接窗口（入口 / 预加载 / 传输 / 品牌）。
- **安装根与打包**：安装根物化（`prepare-workdsh-runtime.mjs`：装依赖 → 提升 peer 闭包 → 装企业连接归档 → 拼装整条 patch 链 → 物化 profile → 应用 18 个 praxis 源码补丁）、profile 打包、Windows 安装包与便携包、mac 打包与发布脚本、electron fuses、entitlements。
- **产品行与功能包**：`workdsh-bundle`（品牌、标题、外观、导航、社区市场、诊断、客户端 harness）、6 个业务插件 + 治理栈（audit / access / access-session / access-tool）、`packages/ui`、`tabular`。
- **企业与个人边界**：企业连接随包出厂、企业登录后才激活；个人模式不得激活。
- **发布**：`desktop-v3.0.0` 起逐版发布会话，每版必须有 `.github/release-notes/desktop-v<TAG>.md`（CI 校验非空）。
- **工程**：pnpm 单工作区、彻底去 corepack、启动器 `start-web.bat` / `start-web.sh`。

验收：
- 打包运行时实测：安装 → 首启选「个人使用」→ 进 DSH 界面，侧栏插件与插件广场齐全，企业连接在列。
- `pnpm check` 退出 0；`check:desktop-dsh-alignment` 通过（版本三处一致）。
- 每个 tag 都有非空 release notes；`.github/release-notes/` 即本期的过程记录，故不另写 `m0.md`。

---

## M1：Web 外壳：组织即实例、一成员一进程：已完成

依据：[B1-002](../adr/batch1/B1-002：隔离单位是进程与DSH_HOME而非principal.md) · [B1-003](../adr/batch1/B1-003：组织即实例，没有多组织.md) · [B1-004](../adr/batch1/B1-004：判定在前台，按归属划线.md) · [B1-005](../adr/batch1/B1-005：一份共享profile，每人一份门层.md) · [B1-006](../adr/batch1/B1-006：安装根优先解析，成员profile零依赖.md) · [B1-007](../adr/batch1/B1-007：组织模型只在admin，经门层投影.md) · [B1-008](../adr/batch1/B1-008：一次性口令加进程播种owner.md) · [B1-009](../adr/batch1/B1-009：不改官方页面字节，身份走插件槽位.md) · [B1-012](../adr/batch1/B1-012：组合单一来源加对账闸门.md) · [B1-013](../adr/batch1/B1-013：revision只覆盖部署方写的内容.md) · [B1-014](../adr/batch1/B1-014：过期Host在空闲时轮换.md) · [B1-015](../adr/batch1/B1-015：一个成员一个工作区.md)

目标：一台服务器上一个组织，成员只开网页、不装东西；组织拥有的东西（组合、模型、凭据、名册）只有一处家，成员拥有的东西（会话、文件、工作区）谁都碰不到。施工清单与踩坑见 [m1.md](m1.md)。

范围：
- **安装根唯一**：成员 profile 零依赖，靠官方安装根锚点解析；不做链接、不每成员装一遍。
- **一成员一进程**：supervisor 按需拉起、记住 host 自己的 cookie、revision 变化标 stale、空闲回收（默认 15 分钟）、端口先探测再分配。
- **前台判定**：身份、管理面、端点策略三合一；被拒请求不转发；判据是「归属」。
- **共享 profile + 门层**：一份共享组合，每人一份门层，前台永不重写共享层。
- **组织模型与凭据**：`models.yml` + `credentials.yaml` 只在 `/admin` 改，经门层投影，轮换不需重启。
- **账户开通**：进程播种 owner + 一次性口令 + 待激活只能改密；名册单字段 ASCII。
- **插件**：走 DSH 官方插件页与插件广场；熔断、组合快照与回滚、组合变更 watcher。
- **单工作区**：前台拒 `workspace/create`，侧栏隐藏工作区分组但保留搜索。
- **身份卡与组织入口**：客户端插件槽位，不改官方页面字节。

验收：
- **绕过 UI 直接打前台**，下列全部成立：成员 `credentials/set`、`settings/mutate(ns=llm-pi-ai)`、`pluginManager/*`（封禁期的判定）→ `403` 且**成员 Host 完全没收到**；`/admin/*` 对非管理员 `403 role-forbidden`；自己改主题正常到达 Host 且 body 原字节不变；`credentials/describe` 放行；停用成员旧 cookie `403` 且进程消失。
- **真实浏览器**全流程成立：`/login` 无成员列表 → 一次性口令 → `/password` → 设密 → `/admin` 建号 → 成员设密 → 官方 UI 渲染 → 身份卡可退出。
- `WORKDSH_WEB_ACCEPTANCE=1` 真实进程验收 1/1 通过；`pnpm check` 退出 0。
- 实测：成员 Host 冷启动 24.9 s、保存模型策略后 2 596 ms 内 Host 换新且页面自动重连、`/health` 报 26 bundles 且无漂移。

---

## 后续方向（M2+，按需排期）

M2 尚未设计。开工前先在本文补一节 M2（目标 / 范围 / 验收）与对应 ADR 批次 `batch2/`，不要直接进代码。

候选方向，按依赖顺序：

- **共享内容根 + 发布 API**：`<instance>/shared/` 以固定名字的普通工作区出现在每个成员侧栏，默认只读，`edit` / `manage` 通过「发布」动作（API + 审计）写入。依赖资源级 grant 模型。
- **资源级 grant**：`read ⊂ edit ⊂ manage`，对象级授权，与角色正交。已拍板未实现，接口位在 `/admin/shared*`。
- **技能面板**：`/admin/skills/*`，组织级技能启停与导入清单。
- **插件审计**：当前只有「组合摘要变化时记 `plugins.changed`」的近似，安装发生在成员 Host 内，前台看不到调用。
- **真隔离选项**：每成员一个 OS 账户或容器（见 [B1-002](../adr/batch1/B1-002：隔离单位是进程与DSH_HOME而非principal.md) 的代价）。

---

# 远期想法暂存中心（非正常里程碑内容，属于未来再说、仅供参考）

## 后端转发替代凭据投影

现在组织凭据存储对每个成员 Host 可读：投影的是引用名不是值，但成员 Host 以自身权限打开的是同一份文件。更干净的做法是「后端使用单成员令牌转发模型请求」，让成员 home 里既不出现密钥也不出现可读的凭据存储。前置条件是后端侧要有 per-member token 与转发通道。

## 服务器侧自动化语义

`computer-use` / `browser-use` / `playwright-mcp` 在 Web 上不是「还没打通」，而是**用途变了**：它们只能操作服务器桌面与服务器上的 headless 浏览器，与员工本机无关。要接就得先决定：服务器要不要常驻虚拟桌面 / headless 浏览器池、资源怎么算、并发怎么限。不接也完全合理。

## `workspace-dependencies` / `skill-office` 的服务器运行时

官方这两行按 `profileContext.name === 'desktop'` 自门控，并把 `pythonEnvironment` 落到 `'user'`；Web 现在用的是服务器的系统 Python。要自带 payload 就得先有服务器平台的运行时（官方只发 mac/win 桌面归档，没有 Linux）。专项推迟。

## 企业身份进 Web

`workdsh-provider-identity-oidc` 与 `identity-enterprise` 已经存在，但前台只有本地身份、没有入口。要接需要先决定：企业登录失败时的降级路径、企业成员与名册成员的对应关系（自动建号还是手工绑定）。

## 自助改密与限流

现在任何人不能对自己执行成员动作，所以改密只能由上级重签。自助改密需要「当前口令」验证；限流为零（79 bit 的一次性口令打不穿，但成员自设弱口令是真实风险），失败计数退避留作可选。

## 成员磁盘配额

成员能把任意大的文件传上服务器，目前没有配额。属运维缺口。
