# 知识库

状态：**实施中**。KB-00～KB-08 已交付：本地知识库领域服务、入库规则与切分引擎、BM25 + 可选向量/重排混合检索、六个 `kb_*` 模型工具、页面槽位与设置分区、对外 MCP 端点，以及装配声明与可隔离安装制品。KB-09（OCR→KB 桥）未开始。

- 实现阶段：P1
- 交付步骤：D17（`dependsOn: ["D16"]`），主任务 **P1-13**，模块版本线 `0.2`
- 设计文档：[知识库计划](../../../docs/design/knowledge/plan.md)
- 包名：`workdsh-plugin-knowledge`

## 职责

- 知识库对象管理：建库、上传、状态、重试、归档（幂等 `operationId`、准入预检；文档名沿用上传原名，资料库侧同名才在节点名上避让）。
- 入库规则与切分：规则 CRUD、递归切分（separators + size/overlap 钳制 + 保护区）、预览与重试。
- 检索与问答：BM25 本地基线 + 可选 embedding/重排薄适配器 + 混合融合，`kb_ask` 检索拼装答案与引用。
- 页面与工具：`kb_*` 模型工具、页面槽位（sidebar + main 同 key 配对）、设置分区（embedding/rerank 端点与凭据引用）。
- 对外 MCP 端点 `/knowledge/mcp`：独立 Bearer Token 鉴权（服务主体），无匿名兜底。
- 治理接入：身份、授权、审计复用官方 `workdshIdentity`/`workdshAccess`/`workdshAudit`，两主体两组织隔离；组织范围库（`scope: 'organization'`）由 owner/admin 创建，成员按库 `AccessGrant` 可见（IA-08）。

## 边界

- 正文所有权归资料库（library）：上传经 `LibraryService.importAsset` 落库；登记式入库（`attach`）只建关系，不复制正文。
- Harness 日志拥有执行事实；本模块数据只拥有知识库对象、文档、分块、规则与会话关系。
- 不读其他插件内部数据表；跨插件协作走公开契约与服务注入。
- 会话与工具可见性不构成权限隔离；实际操作由服务端按主体与组织上下文检查。

## 任务分解

| ID | 任务 | 退出证据 |
| --- | --- | --- |
| KB-00 | 模块登记与脚手架（本目录建立） | `pnpm check:plan` 通过 |
| KB-01 | 探针：BM25/CJK 分词、embedding 契约 mock、社区复用评估、storageDomain 形态 | 探针脚本 + 证据文档 |
| KB-02 | library 契约增补 + `packages/contracts/src/knowledge.ts` 契约登记五步 | typecheck + 契约单测 |
| KB-03 | 建库/上传/状态/归档 | 正反例单测 |
| KB-04 | 入库规则与切分引擎 | 切分用例 + 预览不写库验证 |
| KB-05 | 检索与问答（BM25 + 向量持久化 + 混合融合） | 带引用检索/问答证据 |
| KB-06 | 6 个模型工具 + 页面 + 会话隔离 | 工具生命周期 + 隔离用例 |
| KB-07 | 对外 MCP 端点 + 鉴权 | 官方 MCP 客户端回执 + 鉴权用例 |
| KB-08 | 打包/安装/卸载 + 装配声明 | `pnpm probe:knowledge:package`：装配声明四项、打包合规、隔离 Profile 安装/卸载往返、Fiber ACTIVE 与卸载停稳、数据保留、PENDING/FAILED 诊断（10 项全通过） |
| KB-09 | OCR→KB 入库桥（D17 交付后增量，前置 D16） | 跨插件链路用例 |

完整定义见 [计划 §10 任务分解](../../../docs/design/knowledge/plan.md)。

## 验收条件

- 可验收行为：建库、上传、检索、带引用问答；入库规则可配置、可预览。
- 两主体、两组织隔离端到端验证；跨组织引用默认拒绝。
- 对外 MCP 端点鉴权：无 token 401、无效/撤销 403；凭据不进入对话、日志与导出。
- 页面与 Agent 工具调用同一业务服务；页面实施前阅读 [UI 设计规范](../../../docs/UI-DESIGN.md) 并按其第 8 节记录。
- 完成对应 PLAN 任务及 [验收矩阵](../../../docs/ACCEPTANCE.md) 场景，记录真实测试证据后才更新状态。

## 装配与打包

模块经 [cordis.patch.yml](cordis.patch.yml) 声明一条稳定条目（`id: workdsh-knowledge`、`name: workdsh-plugin-knowledge`），由 `package.json` 的 `dsh.bundle.patch` 指向；顶层 `inject` 的九项治理与能力服务全部就位前 Fiber 保持 `PENDING`，任一缺失不静默降级。设置不列为服务依赖：volatile `Config` 经 `apply(ctx, config)` 第二参数读写（每次检索/索引操作现读引用，设置保存由 Loader 原地提交、无需事件与重启），服务侧的 `settings` 属表单投影与持久化，由 `dsh-client-ui-settings` 消费。`dsh.client` 声明 Web 平台与官方 client 包注入。`files` 收录 `dist`、README、CHANGELOG、THIRD-PARTY-NOTICES 与装配声明，`THIRD-PARTY-NOTICES.md` 仅登记本插件自身的 npm 运行时依赖；embedding/rerank 模型资产不随包分发，由运维方部署与授权。

发布包可通过 `corepack pnpm probe:knowledge:package`（或 `node scripts/probe-knowledge-package.mjs`）验证装配声明四项、打包合规、隔离 Profile 安装/卸载往返，以及 Fiber `ACTIVE`、卸载停稳（逐资源断言：Remote 路由 / MCP 端点 / BM25 索引句柄 1 → 0 / 构建锁清空 / 活动定时器回基线）、卸载默认保留用户数据（冷重启后库、文档与分块可读且仍可检索命中）与 `PENDING`/`FAILED` 诊断。报告落 `.artifacts/knowledge-package/report.json`。

## 开发前阅读

[规则](../../../AGENTS.md)、[状态](../../../docs/STATUS.md)、[契约](../../../docs/CONTRACTS.md)、[团队设计](../../../docs/TEAM-DESIGN.md)、[交付流程](../../../docs/PLUGIN-DELIVERY.md)。

所有业务操作遵守服务端主体和组织上下文；页面与 Agent 工具调用相同领域服务。可选功能接入通过公开契约与生命周期注入。

KB-09 完成前不得宣称知识库模块整体完成；跨插件 OCR→KB 链路仍待验证。
