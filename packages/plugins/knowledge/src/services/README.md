# src/services —— 知识库服务层（规划中）

职责：`KnowledgeService` 16 方法实现（createBase/updateRule/listBases/getBase/getRule/archiveBase/listDocuments/upload/documentStatus/retry/previewDocument/listLibraryNodes/search/createSession/listSessions/ask）、准入规则、`KbError` 业务抛出、access/audit 治理接入、幂等 operationId 回执。

任务：KB-03（创建/上传/状态/归档，issue-004）、KB-04（入库规则与分块，issue-005）、KB-05（检索与问答，issue-006）。

验收条件：见各 issue 文件 AC 清单；服务方法须逐项通过 access 检查与审计 append；跨组织引用默认拒绝。

注意（KB-02 Review Handoff）：domain open 须迁入 `KnowledgeManager` 的 `Service.init` 持有，禁止同 ctx 对同一 spec 二次 open。
