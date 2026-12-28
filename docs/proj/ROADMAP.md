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

## M2：共享知识库与公文写作迁入及四项体验优化：已完成

依据：[B1-001](../adr/batch1/B1-001：一份发布包一份组合，两壳只差份数.md) · [B1-002](../adr/batch1/B1-002：隔离单位是进程与DSH_HOME而非principal.md) · [B1-005](../adr/batch1/B1-005：一份共享profile，每人一份门层.md) · [B1-009](../adr/batch1/B1-009：不改官方页面字节，身份走插件槽位.md) · [B1-011](../adr/batch1/B1-011：pnpm单工作区，禁用corepack.md) · [B1-012](../adr/batch1/B1-012：组合单一来源加对账闸门.md) · [B2-001](../adr/batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md) · [B2-002](../adr/batch2/B2-002：知识库原件自持，脱离成员私有library.md) · [B2-003](../adr/batch2/B2-003：问答流程图走turnTail自绘不引mermaid整包.md) · [B2-004](../adr/batch2/B2-004：文件夹是一等对象，路径是投影.md)

目标：将原 `praxis_web` 的知识库（`workdsh-plugin-knowledge`）与公文写作（`workdsh-plugin-official-writing`）迁入大一统 `praxis-neo` 仓库并适配 DSH `0.2.2-rc.5`，使 **Desktop（员工本机安装）与 Web（浏览器访问公司部署）双壳共用同一套实现、全量可用**；其中 Web 端经门层实现**全员共享同一份知识库且全员可读可写**，Desktop 端自然落本机存储。在此基线上完成动防项目交付反馈的 4 项体验优化（目录树浏览与下载、多选与默认知识库、引用来源一一对应与公文格式对齐、问答流程图展示），两端同步受益。基础交付的任务清单与施工笔记见 [m2.md](m2.md)。

移交说明：四项优化的深加工由 [M2ex](m2ex.md)（文件管理器式浏览、文件夹一等对象）与 [M2ex-bc](m2ex-bc.md)（来源随正文带走、孤儿引用可见）接续完成，两者均已通过真浏览器验收；公文客户样文与 mermaid 落点仍待业务侧输入。

范围：
- **纯移植与双壳组合接入**：迁入 `workdsh-contracts` 子导出（`./knowledge`、`./official-writing`）、`packages/converters`、`packages/plugins/knowledge`、`packages/plugins/official-writing` 及构建脚本；适配 DSH `0.2.2-rc.5` 与 Cordis `4.1.0`，去除 `corepack`，纳入 tarball 打包与 `profiles/shared/composition.json`（过 `check:composition`），确保 Desktop 与 Web 挂载同一批插件、零分叉业务代码。
- **双壳存储适配（Web 全员共享读写 / Desktop 本机独立）**：插件支持可配置 `storageRoot` 且原件自持；Web 端由前台门层统一指向 `<instance>/shared/knowledge`，所有成员 Host 读写同一份库状态与文件，并解决多进程并发写一致性（文件锁 + 写前重读 + 原子替换）；Desktop 端无需前台门层，默认落本机 `DSH_HOME/knowledge` 开箱即用。
- **优化 1（目录浏览与下载）**：保留文件夹上传的相对路径结构，知识库文档页支持目录树浏览、目录文件数与失败数统计、文件清单导出与原件下载（双壳一致）。
- **优化 2（多选与默认设置）**：问答端把 `@` 单选触发升级为独立多选勾选弹窗 + 默认知识库持久化设置；公文写作端将知识库选择由单选下拉改为多选并支持跨库合并检索排序（双壳一致）。
- **优化 3（引用来源对应与公文格式）**：问答来源框与正文实际引用 `[n]` 对齐并支持一键预览/下载对应原文件；对照业务样文校齐 GB/T 9704 公文版式与引用溯源（双壳一致）。
- **优化 4（问答流程图展示）**：支持流程/步骤/决策类问答自动生成流程图（Mermaid 优先，不改官方页面源码，走插件槽位渲染或复用 `dsh-drawai`，双壳一致）。

验收：
- `pnpm check`、`check:composition`、`check:desktop-dsh-alignment`、`check:web-dsh-alignment` 退出 0；安装根重构建后新插件挂载、`skipped 0`。
- **Web 端真实浏览器多账号实测**：成员 A 上传带多级目录的文件并新建知识库 → 成员 B 刷新即见同目录树、可下载原件、也可继续上传/删除；两成员并发上传不损坏索引。
- **Desktop 端实机实测**：`pnpm dev` / 打包运行时无前台门层亦可直接建库、上传目录、问答、公文写作与导出，四项体验优化与 Web 端表现一致。
- **四项体验实测**：目录树统计与原件下载正常；问答弹窗一次多选多个库且新会话自动带入默认库；公文写作可同时勾选多个库合并检索；问答引用 `[n]` 与来源框、原文件一一对应；流程类提问可清晰渲染流程图且语法异常时优雅回退。
- 收口三件套：沉淀 `batch2/` ADR（B2-001 ~ B2-004）、更新 `ARCHITECTURE.md`、本文标记 M2 完成 —— **三项均已完成（2026-12-09）**。

---

## M3：全量流程图轻 RT 与 Markdown 内联渲染：已完成

依据：[B1-001](../adr/batch1/B1-001：一份发布包一份组合，两壳只差份数.md) · [B1-009](../adr/batch1/B1-009：不改官方页面字节，身份走插件槽位.md) · [B1-012](../adr/batch1/B1-012：组合单一来源加对账闸门.md) · [B3-001](../adr/batch3/B3-001：清出drawai，全量流程图走轻RT与markdown.fence内联.md)

目标：清出 `dsh-drawai` 结束双轨冲突，将流程图能力由「知识库局部 `turnTail` 兜底」升级为**全会话可用的轻 RT + Markdown 正文内联渲染**。模型在任意对话中遇到流程类需求时，通过轻 RT 工具创建/增量编辑 Mermaid 对象并在工具循环内完成语法校验与订正，随后在正文以 ```` ```mermaid-ref ```` 围栏内联上屏，前端走官方 `conversation.chat.markdown.fence` 槽位就地渲染为可导出 PNG / SVG / `.drawio` 的成品卡片。任务清单与基线实测见 [m3.md](m3.md)。

范围：
- **清出双轨与全会话提示词**：从 `profiles/shared/composition.json` 移除 `dsh-drawai`；将「流程图 == mermaid」引导词从知识库上下文提升为全会话注入。
- **轻 RT（有状态 Mermaid 对象）**：提供图表创建、增量修改与语法/布局预检工具，错则当场打回模型订正，保证上屏 100% 可渲染并支持多轮追问改图。
- **正文内联渲染**：注册官方 `conversation.chat.markdown.fence` HOC，接管 `mermaid-ref`（就地替换代码块为成品卡片）与 `mermaid`（兜底就地替换），去除正文代码噪音与 `turnTail` 重复挂卡。
- **语法兼容与导出**：补齐 `A -- 标签 --> B`、`A([文本])` 等常见写法；统一提供 PNG、SVG 与 `.drawio` 导出（外部工具精修通道）。

验收：
- `pnpm check`、`check:composition`、`check:desktop-dsh-alignment`、`check:web-dsh-alignment` 退出 0。
- **Web 端 Playwright + 真实模型实测**：普通对话仅提「流程图」即自动走轻 RT 校验并内联上屏、正文无裸代码残留；支持多轮增量改图；PNG / SVG / `.drawio` 导出均有效。
- **Desktop 端实机实测**：双壳表现一致。
- 收口三件套：完善 `batch3/` ADR、更新 `ARCHITECTURE.md`、本文标记 M3 完成。

---

## M4：公文轻 RT 重写、内联卡片与代码形模板库：已完成

依据：[B1-001](../adr/batch1/B1-001：一份发布包一份组合，两壳只差份数.md) · [B1-009](../adr/batch1/B1-009：不改官方页面字节，身份走插件槽位.md) · [B1-012](../adr/batch1/B1-012：组合单一来源加对账闸门.md) · [B3-001](../adr/batch3/B3-001：清出drawai，全量流程图走轻RT与markdown.fence内联.md) · [B4-001](../adr/batch4/B4-001：公文重写为轻RT对象与markdown.fence内联，去工作台双轨.md)

目标：彻底砍掉 M2 迁入的臃肿双轨公文实现（1.36 万行、7 个全局状态机工具 + 工作台直调 LLM），沿用 M3 验证的「轻 RT + `markdown.fence` 内联卡片」范式重写 `workdsh-plugin-official-writing`。让**对话成为唯一的多步写作与人机协同战场**，模型通过对象化片段编辑与确定性校验自愈完成执笔，正文引用 ```` ```doc-ref ```` 呈现可预览、可导出的公文卡片；**工作台退回宏观与资产管理**（查看已有公文、模板配置、人工直改、检查导出与拉起对话协同）；底层沉淀面向 WPS / Office 的代码形模板库。任务清单见 [m4.md](m4.md)。

范围：
- **去双轨与工具瘦身**：删除工作台直调 LLM（`compose.ts`）与旧 7 个 `ow_*` 两阶段工具；收敛为 3 个托管对象轻 RT 工具（`doc_create` / `doc_edit` / `doc_check`），不再由模型主导导出，知识库引用交回通用工具。
- **正文内联预览卡片**：注册 `conversation.chat.markdown.fence` HOC 拦截 ```` ```doc-ref ````，就地替换为同源纸面预览卡片，由用户在卡片上决定预览、导出 `.docx` 或去工作台精修。
- **轻量公文工作台**：聚焦已有公文对象管理、模板切换、人工直接编辑、一键检查、`.docx` 导入/导出，以及「在对话中继续修改」入口（`startConversation` 注入 `doc_id`）。
- **代码形模板库与轻量同源渲染**：保留并精炼纯 `jszip` OOXML `.docx` 生成器与规则引擎，将 GB/T 9704 与用户提供的业务样文固化为代码形模板；前端 HTML + CSS 纸面预览与 `.docx` 导出共享同一套模板定义。

验收：
- `pnpm check`、`check:composition`、`check:desktop-dsh-alignment`、`check:web-dsh-alignment` 退出 0；全局公文工具仅 3 个、无双轨 LLM 代码残留。
- **Web 端 Playwright + 真实模型实测**：普通对话起草公文走 `doc_create` + `doc_check` 并以 ```` ```doc-ref ```` 内联渲染预览卡片；多轮追问经 `doc_edit` 局部改段并刷新卡片；卡片导出 `.docx` 在 WPS / Office 打开版式正确；工作台人工编辑、切换模板、导入 `.docx` 及「在对话中继续修改」全部跑通。
- **Desktop 端实机实测**：双壳表现一致。
- 收口三件套：完善 `batch4/` ADR、更新 `docs/ARCHITECTURE.md`、本文标记 M4 完成。

---

## M5：侧栏入口收敛与 Mermaid 全量导出 DrawIO：已完成

依据：[B1-001](../adr/batch1/B1-001：一份发布包一份组合，两壳只差份数.md) · [B1-010](../adr/batch1/B1-010：补丁只许两处外框，未知字节即失败.md) · [B3-001](../adr/batch3/B3-001：清出drawai，全量流程图走轻RT与markdown.fence内联.md)

目标：清理侧边栏与会话顶栏的重复/散落入口，并修复 Mermaid 图表导出 DrawIO 按钮丢失与图表类型覆盖不全的问题，双壳同步生效。任务清单见 [m5.md](m5.md)。

范围：
- **去掉侧边栏重复 IM 入口**：移除 `@xmanrui/dsh-im` 的侧边栏 `sidebar.panellist` 注册、30 秒状态轮询及设置页「侧边栏入口」开关，统一只保留「设置 → IM机器人」。
- **ComfyUI 迁入侧边栏「更多」**：移除每次会话顶栏的 `conversation.session.header.actions` 按钮，改为 `sidebar.panellist` + `main` 主面板（自适应全栏宽高与页内连接提示），并默认取消固定收进「更多」菜单。
- **Mermaid 全图表类型原生导出 DrawIO**：修复 `:::className`、`direction`、`&` 并行连线与多形状在流程图解析器上的丢失，并以零新增依赖的方式直接消费 `beautiful-mermaid` 语义输出，支持流程图、状态图、时序图、类图、ER 图与统计图全量导出原生可编辑 `.drawio` XML。

验收：
- `pnpm check`（退出 0）、20 个 `scripts/praxis/patch-*.mjs --self-test`、`workdsh-bundle` 单测（19/19）及 `pnpm run runtime` 同步安装根全部通过。
- **Web 端真实 Chromium 验收通过**：侧边栏无重复 IM、设置→IM机器人（含通用设置）可用且无「侧边栏入口」；会话顶部无 ComfyUI 按钮且侧栏「更多」可打开 ComfyUI 主面板；Mermaid 卡片（含 `diag_3a09c971bf` 复杂流程图与其余 5 类图表）均正常出图、常驻显示「导出DrawIO版图」并实际下载有效浅色底 `.drawio` 文件（零页面报错）。
- **Desktop 端实机**：待人工手点桌面客户端最终确认（共用同一套安装根与补丁链）。

---

## M6：老版本 Web 数据迁移与海光 / openEuler 容器化部署：已完成

依据：[B1-002](../adr/batch1/B1-002：隔离单位是进程与DSH_HOME而非principal.md) · [B1-005](../adr/batch1/B1-005：一份共享profile，每人一份门层.md) · [B1-006](../adr/batch1/B1-006：安装根优先解析，成员profile零依赖.md) · [B1-007](../adr/batch1/B1-007：组织模型只在admin，经门层投影.md) · [B1-008](../adr/batch1/B1-008：一次性口令加进程播种owner.md) · [B2-001](../adr/batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md) · [B2-002](../adr/batch2/B2-002：知识库原件自持，脱离成员私有library.md) · [B4-001](../adr/batch4/B4-001：公文重写为轻RT对象与markdown.fence内联，去工作台双轨.md)

目标：在不破坏主服务架构、不丢客户核心资产的前提下，完成从老版 `praxis_web`（DSH `0.1.7-alpha.1` 单进程单目录）到当前 `praxis-neo`（DSH `0.2.2-rc.5` 门层 + 每成员独立 Host）的可验证离线数据迁移，并以 Docker 容器化形态交付海光 x86_64 + openEuler 22.03 客户环境。任务清单与详细口径见 [m6.md](m6.md)。

范围：
- **前置兼容修复（基于 `10.10.1.61` 实机摸底）**：`apps/web/src/roster.mjs` 增加老版 UTF-8 hex 盐 `scrypt-N32768-r8-p1` 只读校验分支；修复 `door.patch.yml` 整块覆写导致 `workdsh-knowledge` Embedding 配置丢失的问题（改走 `WORKDSH_KNOWLEDGE_STORAGE_ROOT`）；`packages/instance/src/models.mjs` 与 `/admin` 保留本地 vLLM/Qwen 必需的 `compat` 等字段并允许空密钥；隔离每成员 `DSH_AGENTS_HOME`，增加可选 `--secure-cookie`。
- **老根不动、交互式前置离线迁移与可复现执行**：老环境 `/home/kaiwu` 全目录原地只读保留、新版统一落独立目录（如 Docker 卷或 `/home/kaiwu-neo/`）；默认通过终端交互向导完成盘点、账号/孤儿/个人知识库逐库拍板与风险告知，确认后生成 `migration-plan.json` 供 `--plan --yes` 复现或续跑，同时保留 `--scan`（只读预检）与 `--yes`（CI/单测无头执行）。转换前冷备 `DSH_HOME` 与 `~/.agents`，随后生成全新 `<instance>` 并输出《迁移报告》。
- **Docker 容器化打包与海光 / openEuler 离线交付**：提供精简多阶段 Web `Dockerfile`（Node `24.21.0` + linux-x64 `workdsh-runtime` + `Noto Sans CJK SC` + `tini` + 非 root 用户）、`compose.yml` 与 `nginx.conf.example`（沿用 Nginx 容器反代 `127.0.0.1:39077`，默认 `--network host` 直连本机 vLLM/Embedding，数据挂载自独立新目录 `/home/kaiwu-neo/instance`），输出 `docker save` 离线交付包与运维手册。

验收：
- `pnpm check` 退出 0；老密码兼容、防覆写、`compat` 保留、向导决策与 `--plan`/`--yes` 复现、多帧 `zstd` 迁移与各域转换测试全绿。
- **真实副本迁移 + 海光实机容器调试验收**：已在客户侧部署上线（2026-12-23 确认完成；详情与施工笔记见 [m6.md](m6.md)）。

---

## M7：统一资产空间、附件自动解析、JS/SQLite 表格计算、引用重写与公文配方：开发、Web 端与海光容器核心真实模型实测已完成（待剩余对话细项/人工 Desktop 验收）

依据：[B1-001](../adr/batch1/B1-001：一份发布包一份组合，两壳只差份数.md) · [B1-009](../adr/batch1/B1-009：不改官方页面字节，身份走插件槽位.md) · [B1-011](../adr/batch1/B1-011：pnpm单工作区，禁用corepack.md) · [B1-012](../adr/batch1/B1-012：组合单一来源加对账闸门.md) · [B2-001](../adr/batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md) · [B2-004](../adr/batch2/B2-004：文件夹是一等对象，路径是投影.md) · [B4-001](../adr/batch4/B4-001：公文重写为轻RT对象与markdown.fence内联，去工作台双轨.md) · [B5-001](../adr/batch5/B5-001：统一资产空间与解析内核，顶替attachment-local.md) · [B5-002](../adr/batch5/B5-002：保真表格派生与JS+SQLite双模计算运行时.md) · [B5-003](../adr/batch5/B5-003：稳定引用句柄与落定端确定性重编号，不动ui-chat.md) · [B5-004](../adr/batch5/B5-004：公文模板配方单一真源与输入框弹窗直填.md)

目标：以「先砍旧胶水、再立干净契约」一次根治客户 4 条核心反馈并还清三套文件管道与 1.32 万行知识库的历史债务——收拢 `library` 与 `knowledge` 为统一资产空间（`my` 私有 + `team` 共享，知识索引成为正交开关），用自有插件顶替官方 `id: attachment-local` 实现附件即传即解析，落地「保真网格 + 隔离 JS（`dsh-ptc-runtime-node`）+ 只读 `node:sqlite`」双模表格计算引擎，重写引用协议为稳定句柄 + 落定端确定性 `[1]..[m]` 重编号（不动 `ui-chat`），并打通输入框公文模板弹窗直填结构化配方。任务清单与精确「先砍清单」见 [m7.md](m7.md)。

范围：
- **M7-0（已完成）**：同步 M6 为已完成、落盘 [m7.md](m7.md) 与 `batch5/` 四篇 ADR，锁定精确删除清单与契约边界。
- **M7-1（已完成，提交 `6bfcbae057`）**：清理重复格式表/窄白名单/未挂载僵尸包 `packages/plugins/office`；建 `workdsh-asset-core` 单源内核（含 GB18030 解码回退与 `sha256` 派生缓存）；按 `id: attachment-local` 顶替官方实现（保留原件 + 文档分页工具 `asset_read` + 表格无损派生）；落地 `table_inspect` + `table_exec` 双模计算（支持会话直传即算与跨表联查）。`libreoffice-kit@0.1.4` 确认无 `linux-x64` 原生包且本机 Windows 无 `wasm`，Linux 边界待海光实机确认。
- **M7-2（已完成，提交 `5bfcfcd349`）**：删除 `CitationRegistry` 与正则反推逻辑，改为稳定句柄 + `'llm/stream'` waterfall 确定性 `[1]..[m]` 重编号（保持 `ui-chat` 零改动，复用 `turnTail`）；扩展 `DocTemplate` 内建 `draftRecipe`，在 `conversation.input.left` 挂模板按钮与二级弹窗直填当前会话草稿。
- **M7-3（已完成，提交 `9195e78111`）**：合并 `library` 与 `knowledge` 为统一资产空间（`my` 含基础多媒体原件/草稿版本/交付物 + `team` 共享 + 正交 `knowledgeIndex` 开关，预留 `grants` 扩展位）；迁入 `projects` / `quality-analysis`；提供一次性幂等离线工具 `scripts/migrate-m6-to-m7.mjs` 无损迁入 M6 实例数据；删除旧双胞胎代码；主版本升至 Desktop `4.0.0` / Web `1.0.0`。
- **M7-4（已完成，提交 `3eb57602e2`，Review P0+P1 整改与文档向量篇目召回补齐）**：加固 `/api/workdsh-assets-file` XSS 沙箱与 `table_exec` VM 逃逸防护；将 `compiled-citations` / `selections` 迁回 `myRoot`；消除 64k 索引与 5k 表格静默截断及 `sha256` 跨扩展名缓存污染；补齐实时 `turnTail` 落定刷新 / `assistant-actions` / 老会话回放；为仅文档类资产恢复可选 HTTP Embedding + Rerank 混合召回（分片定位 → 篇目聚合 + `asset_read` 按需精读）并同步目录开关/移动索引状态；将 `projects`/`quality-analysis` 服务端从 `workdshLibrary` 切换至 `workdshAssets`；重写 `migrate-m6-to-m7.mjs` 对齐真实 M6 `storages/workdsh_library` 与既有 `vectors/` 并产出可直接启动的完整实例。
- **M7-5（已完成，提交 `f0125db0d1`，用户体验整改与真浏览器端到端复验）**：免除必填元数据阻断与开发向黑话、知识索引开关即时生效并收拢高级检索设置；文件/文件夹删除补齐二级确认弹窗；修复资产检索结果点击预览、返回目录、定位目录与表格前 10 行样本预览；打通协同空间 `团队共享` 资产接入并清零「资料库」旧文案；公文模板插入后自动将光标落到输入框末尾。
- **M7-6（已完成，提交 `c4508f3452`，会话级资产多选作用域、星标默认与强隔离检索重做，已部署至 `10.10.1.61:80`）**：全局默认优先展示 `团队共享`；聊天弹窗改为「左复选框（本会话启用、文件/文件夹平权混选、不内插正文）+ 右星标 `★`（新会话自动带入）+ 上方胶囊条 + 原生 `@` 点名触发器」；服务端实施强作用域隔离（0 勾选拒绝检索并告知用户先勾选；有勾选硬锁作用域，并按文件夹检索/目录清单、小文档直喂、大文档大纲、表格结构摘要分流）；统一 `asset_search` / `asset_read` / 直喂文档 / 持久表到同一套 `TurnCitationStore` `[1]..[m]` 引用编译链路。真实 Chromium 端到端 6 项全过，已构建 `kaiwu-praxis-web:1.0.0`（`aa96ba2d6e04`）原地替换 `10.10.1.61` `/home/kaiwu-neo-m7` 实例并实测通过。
- **M7-7（已完成，提交 `0c15eccd5d`，2026-12-25，Web 端与海光容器真实模型端到端实测及 P0/P1 修复，已部署至 `10.10.1.61:80`）**：以真实 Chromium + 真实上游模型（`Qwen3-235B-A22B`）+ 本地抓包代理实测会话直传与资料中心全链路，修复 4 项打包运行时与 DSH 工具管道缺陷：① `asset-core` 补齐 `pdf.worker.mjs` 挂载 `globalThis.pdfjsWorker`，根治打包版 PDF 全报 `library/invalid-pdf`；② PDF 解析改传 `bytes.slice()` 并在 `cache.ts` / `storage.ts` 预锁 `byteLength`，防止 `pdfjs` 分离 `ArrayBuffer` 导致 `meta.json` / `nodes.json` 记为 `0 B`；③ `tools.ts` 全工具返回值经 `toLosslessJson()` 清洗且 `presentationMeta` 无引用/失败时返 `null`，根治会话临时附件调 `asset_read` / `table_inspect` 报 `non-lossless JSON` 崩溃；④ 强化 `table_exec` 异步 `await` 与 `FROM t0.s0` 提示、支持单文件工作表简写并拦截未 `await` Promise 返回。本机复验全过（总 LLM 调用 78 → 22 次、`nonLosslessErrors: 0`、`pwshCallsOnValidFiles: 0`）；并已在海光 x86_64 / openEuler 22.03（`10.10.1.61`）构建 `kaiwu-praxis-web:1.0.0`（`cab8458efa4e`）原地更新 `/home/kaiwu-neo-m7` 80 端口实例，容器 `node --permission` 越权拦截及对接本机 `Qwen3.8-27B` + `Qwen3-Embedding-0.6B` 真实浏览器端到端（会话直传 PDF/大 Word/Excel/小 Word、资料中心入库预览、向量混合检索、跨三类资料联合问答 `[1][2][3]` 溯源）全绿通过。

验收：
- `pnpm run check`、`check:composition`（4/4）、`check:desktop-dsh-alignment`、`check:web-dsh-alignment`（365）、`build:packages` / `typecheck:packages`（24/27）、`pnpm run runtime`（14 个自有包一致）与新增内核（`workdsh-asset-core` 9/9）、插件（`workdsh-plugin-assets` 9/9）、引用/迁移单测全绿。
- 全仓 `extensionKinds` / `DEFAULT_FORMATS` / `CitationRegistry` / 硬编码资产上传 `accept` 全部 0 命中。
- **已完成实测**：Web 双账号（`alice`/`bob`）真实 Chromium 验收并修复 4 项问题；本机 Web（`Qwen3-235B-A22B`）与海光 x86_64 / openEuler 22.03 容器线上 `10.10.1.61:80`（`Qwen3.8-27B` + `Qwen3-Embedding-0.6B`）双端真实浏览器端到端实测通过（容器 `node --permission` 拦截越权 `fs`、会话直传小 Word / 多页 PDF / 29.5K 大 Word 分页 / 双表 Excel `table_inspect`+`table_exec` / 损坏 PDF 故障开放，以及资料中心 Word / PDF / Excel 入库预览、BM25 与真实向量混合检索、跨三类资料联合问答 `[1]..[3]` 溯源，0 退化裸文件自解）；Desktop 同安装根无头 Host 冒烟 7/7 产品包与 6/6 服务就绪。
- **待完成验收（未宣称完成）**：`libreoffice-kit` 跨平台边界（`.xls`/`.doc`/无缓存公式自动重算暂不宣称全支持）、剩余在线对话细项（10 万行 CSV 实算、临时表 × 团队表联查、一键沉淀、公文起草导出 `.docx`）、Electron GUI 人工手点与安装包实机、真实客户 M6 实例副本迁移演练，以及范围外既有 `quality-analysis` 单测漂移与 M7-7 记存的 P2 体验细节。详见 [m7.md](m7.md) 第 2.5 节。

---

## M8：Web 组织管理模型变更显式确认/重启告知，与 Slot 原生首屏加载态治理：Web 端开发、真实浏览器实测与 `10.10.1.61` 部署复验已完成（Desktop GUI 人工手点待测）

依据：[B6-001](../adr/batch6/B6-001：用Slot原生顶替管理加载态与单工作区空态，不补丁官方UI源码.md) · [B6-002](../adr/batch6/B6-002：Web组织管理模型变更显式二次确认与Host重启告知.md) · [B1-009](../adr/batch1/B1-009：不改官方页面字节，身份走插件槽位.md)

目标：以「Slot 原生部件顶替 + 前台门显式状态闭环」根治 Web 版三类交互黑盒——组织管理删除/修改模型补齐模态二次确认与服务重启进度弹窗并联动外层重连；客户端通过 `sidebar.workspaces`（`priority: -10` 生命周期顶替）与 `conversation.hero.frame`（官方 `hoc` 槽位）从组件树层面彻底消灭首屏假「暂无会话」、单工作区空白窗口与「选择一个工作区开始」，全程展示清晰加载态；登录与成员 Host 冷启动给出即时进度与自动跳转。详细拆解与实测记录见 [m8.md](m8.md)。

验收：
- `pnpm run check`（退出 0）、`workdsh-web`（138/138）、`workdsh-bundle`（28/28）单测与 `pnpm run runtime`（14 个自有包一致）全绿。
- **已完成实测（本机真实 Web + `10.10.1.61:80` 线上容器真实 Chromium `1440×900`）**：
  1. 本机与 `10.10.1.61`（最新基于 `7cf4a9ed21` 构建 `kaiwu-praxis-web:1.0.0` / `ca9195fd8a84`，原地重建 `kaiwu-praxis-m7` `healthy`）均验证：登录提交防重与错误回显正常，成员 Host 冷启动 `GET /` 在 `169–431 ms` 内返回中文启动等待页并自动进入首页；
  2. 本机与 `10.10.1.61` 172 条真实历史会话纯冷启动（全新浏览器上下文）与热刷新均验证：左侧在 `2.2–3.0 s` 即刻自动展开并展示全部 172 条真实历史会话，右侧在冷机首条 `POST /api/session/create`（长达 `44 s`）期间持续旋转并自 `8 s` 起显示已等待秒数安抚提示，全程 0 帧「暂无会话」、0 帧「选择工作区 / 选择一个工作区开始」、0 假阳性超时；
  3. 组织管理（内嵌于真实外层 DSH 壳 iframe）移除提供商与清除密钥均有原生 `<dialog>` 模态二次确认（`10.10.1.61` 上对 `openai-3` 触发确认框含默认模型清空告警、点取消 0 次 `PUT`），确认增/删模型后弹窗明确提示「服务正在重启」并自动预热、跟踪真实 Host 端口轮换（本机 `39520→39521→39522`，线上 `39400→39401→39402`）至「服务已重启就绪」，外层顶栏同步显示高对比度重启胶囊并在重连后自动消失（0 `pageerror`）。
- **待完成验收（未宣称全端完成）**：Desktop Electron GUI 人工手点确认。

---

## M9：统一前置解析与离线 OCR 管线、门层优先级排队与识别中心：Web 端已验收上线（Desktop GUI 待人工实测）

依据：[B5-001](../adr/batch5/B5-001：统一资产空间与解析内核，顶替attachment-local.md) · [B7-001](../adr/batch7/B7-001：统一前置解析与离线OCR管线，收编会话图片与扫描PDF并清出mineru与vision插件.md) · [B7-002](../adr/batch7/B7-002：对话同步就绪等待、纯文本模型图片直通与分级上下文交付.md) · [B7-003](../adr/batch7/B7-003：组织级OCR配置、门层跨成员优先级排队代理与成员私有识别中心.md)

目标：以「系统侧确定性前置解析、尽量不让中小模型碰裸文件与裸像素」为核心原则，在 `workdsh-asset-core` + `workdsh-plugin-assets` 统一管线中深度集成离线 `PaddleOCR-VL` 版面解析，收编对话图片/扫描 PDF 与资料库图片/扫描 PDF，清出不适用于内网的 `dsh-mineru` 与重复的 `dsh-vision-plugin`，并在 Web 门层提供跨成员三级优先级排队代理与侧边栏「更多 → OCR 识别」成员私有中心。任务拆解与验收口径见 [m9.md](m9.md)。

范围：
- **清出冗余/出网社区包**：从 `profiles/shared/composition.json`、安装根边界与补丁链移除 `dsh-mineru` 与 `dsh-vision-plugin`（社区目录 16 → 14）。
- **统一前置解析与 `PaddleOCR-VL` 深度适配**：PDF 走 `pdfjs-dist` 逐页健康度体检 → 扫描页/乱码页按需升级 OCR（支持局部切片与超大文件分批）；光栅图片经 `PaddleOCR-VL` 版面解析并依据真实布局块精确分类（`text_dominant` / `mixed` / `visual`）；`KaiwuAttachmentStore` 覆写 `saveImage` / `saveImages` 在上传瞬间即后台 P0 预热；内置纯 JS `.docx` 本地导出器。
- **同步就绪等待、纯文本模型图片直通与分级预算**：对话发送在 `agent/pre-step` 同步等附件解析/OCR 完成（带显式中文进度与中止）；`llm/stream` 瀑布改写图片块使纯文本 `Qwen3.8-27B` 无缝读文字图且未来多模态模型默认剥离文本图视觉 token；全格式统一收紧至单文件 `≤ 12k` / 单轮 `≤ 24k` 直喂、超限走大纲 + `asset_read` 并禁止模型跑 shell 裸读。
- **「资料与知识库」全量后台低优自动 OCR**：上传扫描 PDF 与图片毫秒级返回、后台 P2 自动 OCR，含有效文字的图片纳入 BM25 + 向量检索与 `[1]..[m]` 原图溯源，无字图落 `no_text` 不污染索引。
- **组织级 `/admin/ocr` 配置与门层跨成员优先级排队代理**：`<instance>/ocr.yml` 仅在 `/admin` 管理（默认启用、热生效零 Host 重启、凭据走引用、故障开放），前台门提供令牌鉴权的 loopback 内部代理实施 `P0 对话 > P1 面板手动 > P2 知识库批量` 调度与同 `sha256` 动态提权去重；拆分私聊与团队共享派生缓存。
- **侧边栏「更多 → OCR 识别」面板**：成员私有历史（`<DSH_HOME>/assets/ocr-history.json`）、左右对照原件与 Markdown、复制/导出 `.md` 与 `.docx`、带印章/图表开关重跑、独立拖拽识别、一键沉淀至「资料与知识库」。

验收：
- `pnpm run check`（退出 0）、`check:composition`（4/4）、`check:desktop-dsh-alignment`、`check:web-dsh-alignment` 与全套新增单测（`workdsh-asset-core` 17/17、`workdsh-plugin-assets` 12/12、`workdsh-web` 140/140、`workdsh-bundle` 32/32、Desktop 195/195 + 26/26）全绿；`dsh-mineru` 与 `dsh-vision-plugin` 全仓 0 残留。
- **已完成实测（本机真实 Web + `10.10.1.61:80` 线上容器 `00b8369a3848` / 镜像 `7fcc2a79bf00` 真实 Chromium `1440×900`）**：
  1. `/health` 24 个有效 bundle，0 `dsh-mineru` / 0 `dsh-vision-plugin`，设置页已无「视觉模型」；
  2. `/admin` → 「文档解析 / OCR」配置真实 `http://127.0.0.1:8118` 连通探测 **1 ms** 成功、热保存 **0 次成员 Host 重启**；
  3. 纯文本 `Qwen3.8-27B` 对话上传文字截图经真实 `PaddleOCR-VL`（4.0–4.6 s）+ 同步等待与 `llm/stream` 改写，端到端 **11.2 s** 精准回答图中编号/金额/科室（0 `image omitted`、0 shell 裸读）；
  4. 侧边栏「更多 → OCR 识别」面板默认收于「更多」，自动展示成员私有历史、左右对照原件与 Markdown、离线导出 `.docx`（2 430 B）、独立识别与零重算一键沉淀；
  5. 「资料与知识库」上传政策截图 **186 ms** 非阻塞返回，后台 P2 真实 `PaddleOCR-VL` **5.65 s** 识别就绪并被检索精准命中（测试目录已清理）。
- **待完成验收（未宣称全端完成）**：Desktop Electron GUI 人工手点确认、多页扫描件 PDF 线上实测及多成员并发 P0/P2 饱和压测。
- 收口三件套：`batch7/` ADR、`docs/ARCHITECTURE.md`、[m9.md](m9.md) 与本文均已同步落盘。

---

## M10：政企交付组合瘦身、出厂长关与管理员三态能力开关、可选内置技能/模板门控：Web 端已验收上线（Desktop GUI 待人工实测）

依据：[B1-001](../adr/batch1/B1-001：一份发布包一份组合，两壳只差份数.md) · [B1-005](../adr/batch1/B1-005：一份共享profile，每人一份门层.md) · [B1-012](../adr/batch1/B1-012：组合单一来源加对账闸门.md) · [B6-002](../adr/batch6/B6-002：Web组织管理模型变更显式二次确认与Host重启告知.md) · [B8-001](../adr/batch8/B8-001：清出桌面与浏览器自动化、外观插件与实验自动审批，并建立退役包退场清单.md) · [B8-002](../adr/batch8/B8-002：组合分级（必装、可切换、出厂长关）与管理员三态显式覆写模型.md) · [B8-003](../adr/batch8/B8-003：可选内置技能与专家模板的门层开关门控.md)

目标：面向政企高频滚动发版，将预装体系收口为「彻底清除无用/重包 + 随包携带默认长关 + 管理员显式三态覆写」，并把 `libtv-skill` 与常青云内部技能/数字员工模板纳入同一管理员开关体系，同时保证老实例升级自动清理退役包且绝不冲掉管理员配置、关闭 `workdsh-plugin-experts` 时协同空间无报错降级。任务拆解与施工笔记见 [m10.md](m10.md)。

范围：
- **彻底清除（不进安装包与安装根）**：删除桌面/浏览器自动化栈（`computer-use`、`browser-use-playwright-mcp`、`workdsh-provider-browser-session`、`dsh-playwright-browser`、`ui-sidebar-browser`、`browser-view`、`AgentBrowserPage` 及英文浏览器引导词）、`dsh-ui-appearance`（连同 `patch-appearance-dark-dialog.mjs`）与 `@deepseek-ai/dsh-experimental-auto-review`；在 `composition.json` 建立 `retiredBundles`，供 `ensureSharedProfile()` 升级老实例时自动摘除历史残留包。
- **组合分级与管理员三态显式覆写**：`composition.json` 声明 `optionalBundles`（14 项）与 `defaultDisabledBundles`（10 项出厂长关：`workdsh-plugin-experts`、`workdsh-plugin-workbenches`、`@cocofhu/skillhub`、`dshmarket`、`dsh-free-search`、`@xmanrui/dsh-im`、`dsh-remotion`、`dsh-comfyui`、`@bittersmilezzz/dsh-asr-voice`、`dsh-connect-workbuddy`），默认开机仅运行 **11 个核心活跃 bundle**。`instance.json` 引入 `bundleOverrides` / `featureOverrides` 三态模型（兼容老 `disabledBundles`），未触碰项跟随新版出厂默认，管理员亲手改过的项在发版升级时永久保留；`/admin`「能力」页签升级为中文分组控制台并接入 M8 重启进度弹窗。保留普通成员官方插件页策略不变。
- **可选内置技能/专家门控与协同空间解耦**：将 `libtv-skill`（`libtv-video`）与常青云内部 4 项技能 + 3 个专家模板（`changqingyun-presets`）改为默认关闭的可选内置套件，经门层环境变量 `WORKDSH_ENABLED_OPTIONAL_SKILLS` / `WORKDSH_ENABLED_OPTIONAL_EXPERTS` 控制；修复 `workdsh-plugin-projects` 在 `workdsh-plugin-experts` 关闭时 `Promise.all` 崩溃问题，实现优雅降级。

验收：
- `WORKDSH_PREPARE_FULL=1 pnpm run runtime`（13 个自有发布包一致，已删 Playwright/外观/浏览器栈 0 残留）、`pnpm run check`（退出 0：`check:composition` 4/4、`check:web-dsh-alignment` 360、`workdsh-web` 140/140、Desktop Vitest 195/195 + node:test 26/26）及 `workdsh-bundle` 23/23、`workdsh-plugin-skills` 2/2、`workdsh-plugin-experts` 2/2 全部通过。
- **本机 Web 端真实 Chromium（`1440×900`）实测通过（0 `pageerror`）**：首次启动 `/health` 报 **11 个活跃 bundle**（成员 Host 冷启动 **4.5–4.9 s**），首页洁净无长关项、技能接口默认仅含通用技能、协同空间在无专家下创建与 `+` 菜单 0 报错；`/admin`「能力」页签开启 `workdsh-plugin-experts` + `changqingyun-presets` 后弹窗实时跟踪轮换就绪（`39400→39401→39402`，**4.7–5.3 s**）并立即可见 6 个数字员工与常青云 4 技能（`libtv-skill` 仍关）；点击「恢复出厂默认」轮换至 `39403` 并回退至 11 个活跃 bundle。
- **`10.10.1.61`（海光 x86_64 断网环境）离线构建、滚动升级、实机验收与真人确认通过（2026-12-28）**：`kaiwu-praxis-web:1.0.0`（`9eda6f520dba`，`1.21 GB`，较上版减 `50 MB`，回滚标签 `1.0.0-prev-968cf097`），容器 `kaiwu-praxis-m7`（`a3822bd5681b`）`healthy` 且 12 项退役/Playwright/外观/自动化包 0 残留；存量实例 `/home/kaiwu-neo-m7/instance/profile/package.json` 自动清理 5 个历史退役包并保留既有 `dsh-mnemon: disabled` 覆写（10 个活跃 bundle，0 退役漂移）；`http://10.10.1.61/` 真实 Chromium 访问 `/login` 与 `/health` 0 报错且已由项目负责人真人核验确认；同镜像隔离容器完成 3 轮 Linux Host 轮换（4.5 s / 6.0 s / 3.6 s）验证默认隐藏、开启 `experts + libtv-video + changqingyun-presets` 与恢复默认全通过。
- **待完成验收（未宣称全端完成）**：Desktop Electron GUI 人工手点确认。
- 收口三件套：`batch8/` ADR、`docs/ARCHITECTURE.md`、[m10.md](m10.md) 与本文同步完成。

---

## 后续方向（M11+，按需排期）

M11 尚未设计。开工前先在本文补一节目标 / 范围 / 验收，不要直接进代码。

候选方向，按依赖顺序：

- **资源级 grant**：`read ⊂ edit ⊂ manage`，对象级授权，与角色正交，直接挂在 M7 统一资产空间节点上，接口位在 `/admin/shared*`。
- **技能面板**：`/admin/skills/*`，组织级技能启停与导入清单。
- **插件审计**：当前只有「组合摘要变化时记 `plugins.changed`」的近似，安装发生在成员 Host 内，前台看不到调用。
- **真隔离选项**：每成员一个 OS 账户或容器（见 [B1-002](../adr/batch1/B1-002：隔离单位是进程与DSH_HOME而非principal.md) 的代价）。

---

# 远期想法暂存中心（非正常里程碑内容，属于未来再说、仅供参考）

## 企业身份进 Web：高优先级

`workdsh-provider-identity-oidc` 与 `identity-enterprise` 已经存在，但前台只有本地身份、没有入口。要接需要先决定：企业登录失败时的降级路径、企业成员与名册成员的对应关系（自动建号还是手工绑定）。

## 创建新会话草稿和带着用户上传的文件，以及走交互式Word2Internal公文（让模型转写，而不是机械转换）：看情况，如果目前的公文功能卖座，就如此；否则就算了

## 自助改密与限流

现在任何人不能对自己执行成员动作，所以改密只能由上级重签。自助改密需要「当前口令」验证；限流为零（79 bit 的一次性口令打不穿，但成员自设弱口令是真实风险），失败计数退避留作可选。

## 成员磁盘配额：低优先级

成员能把任意大的文件传上服务器，目前没有配额。属运维缺口。

## 后端转发替代凭据投影：低优先级

现在组织凭据存储对每个成员 Host 可读：投影的是引用名不是值，但成员 Host 以自身权限打开的是同一份文件。更干净的做法是「后端使用单成员令牌转发模型请求」，让成员 home 里既不出现密钥也不出现可读的凭据存储。前置条件是后端侧要有 per-member token 与转发通道。

## 服务器侧自动化语义：低优先级

`computer-use` / `browser-use` / `playwright-mcp` 在 Web 上不是「还没打通」，而是**用途变了**：它们只能操作服务器桌面与服务器上的 headless 浏览器，与员工本机无关。要接就得先决定：服务器要不要常驻虚拟桌面 / headless 浏览器池、资源怎么算、并发怎么限。不接也完全合理。

## `workspace-dependencies` / `skill-office` 的服务器运行时：低优先级

官方这两行按 `profileContext.name === 'desktop'` 自门控，并把 `pythonEnvironment` 落到 `'user'`；Web 现在用的是服务器的系统 Python。要自带 payload 就得先有服务器平台的运行时（官方只发 mac/win 桌面归档，没有 Linux）。专项推迟。

## 自组装桌面 `primary-runtime`（摆脱上游 `dsh-desk/bin/` 归档依赖）

`2026-12-21` 实测发现：上游 `dsh-desk/bin/mac-x64/` 自 `0.2.1-rc.1`（`2026-10-17`）后停发 Intel Mac 归档（官网 `desktop/dsh-latest-macos-x64.dmg` 字节数与 `0.2.1-rc.1` 完全一致，主页也已撤下入口）；同时 `dsh-desk/bin/mac-arm64/` 下 `0.2.3-alpha.4`、`0.3.0-rc.4` 也返回 404，官网仅保留无版本号、原地覆盖的 `desktop/dsh-latest-macos-arm64.dmg` 与 `desktop/dsh-latest-windows-x64.exe`，与当前 `upstream.json` 的精确 URL + size + SHA-512 锁源模型存在长期冲突。

目前桌面端从官方归档实际只取 `runtime/primary-runtime/`（独立的 Node / pnpm / Python 二进制）与 `runtime/cli/`（强校验 `command-manager.js`）；`office-skills` 在 `0.2.2+` 已迁入 `@deepseek-ai/dsh-skill-office`。因此未来可不克隆/编译官方源码，改为从公开官方发行源按目标平台（`win-x64`、`mac-arm64`、`mac-x64`）自行组装并按校验和锁定 `primary-runtime`（动手前先核查 `runtime/cli/command-manager.js` 是否含原生依赖或版本强耦合）。

触发时机：停在 `0.2.2-rc.5` 时不动；准备升级 DSH 至 `0.3.x` 或更新 `primaryRuntime.pnpm` / Node 版本时再评估，届时一并拍板是否继续支持 Intel Mac 桌面包，并同步调整 `official-runtime-provenance.mjs`、`official-desktop-release.mjs`、对应测试与 `AGENTS.md` 红线 1。

## 老式 Office（`.doc` / `.xls` / `.ppt`）转新式再复用解析

不另写第二套老式二进制解析器：在 `workdsh-asset-core` 的 `deriveAndCacheAsset()` 入口前增加可选的「老式格式前置转换」阶段，保留用户原件不变，将 `.doc` → `.docx`、`.xls` → `.xlsx`、`.ppt` → `.pptx`（及可选的无缓存公式重算）转为新式 OOXML 后写入派生缓存，下游 100% 复用现有的文档提取、保真表格网格、只读 SQLite 镜像、`asset_read` 与 `table_exec` 全套链路；转换后端不可用或失败时故障开放，仅保留原件并提示另存新式格式。后端优先评估底座已捆绑的 `@deepseek-ai/libreoffice-kit`（Linux 容器测 `wasm` 性能与内存，不够稳则 Web 容器侧改用系统级 `libreoffice --headless --convert-to`）。
