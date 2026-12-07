# src/client/components —— 知识库 Web 页面组件（规划中）

职责：知识库管理页与会话页的展示组件（列表、上传、文档状态、问答引用卡），仅展示逻辑——不引入 Host、数据库、凭据或执行器；props 从官方 PropsRuntime/标准 owner props 推导。

任务：KB-06（工具与 Slots，issue-007）页面部分；遵循 docs/UI-DESIGN.md，视觉对照按规范第 8 节记录。

验收条件：页面与 Agent 工具走同一 `KnowledgeService`；空态/加载/错误态齐备。
