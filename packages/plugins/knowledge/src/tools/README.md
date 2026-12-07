# src/tools —— Agent 工具注册（规划中）

职责：知识库 Agent 工具注册（createBase/upload/search/ask 等），走 ToolAccessBridge 范式集中绑定 Actor；工具与页面共用同一 `KnowledgeService`，不旁路服务层。

任务：KB-06（工具与 Slots，issue-007）。

验收条件：每个工具动作映射 `actionAccess`（values.ts）并通过 access 检查；审计 references 键名不含敏感词。
