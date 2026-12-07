# src/settings —— 设置页（规划中）

职责：知识库设置页（接入规则默认值、检索参数、嵌入引擎配置展示）；敏感凭据走独立凭据域（`ctx.credentials`），配置 schema 不含 API Key 等敏感字段，页面仅回显是否已配置。

任务：KB-06（工具与 Slots，issue-007）或后续设置 issue；遵循 docs/UI-DESIGN.md 视觉规范。

验收条件：设置变更由 Loader 原地提交进运行中的 volatile 引用，检索/索引在每次操作现读引用即时生效（无需事件投递与重启）；不回显明文凭据。
