/**
 * OW-05 领域错误（issue-005）：提纲/草稿/引用/报告与存储访问的统一错误模型。
 * 与 issue-004 的 `WritingSessionError`（会话专用）并存：本类覆盖 OW-05 起的
 * 对象与存储访问错误码，工具与页面统一按 `code` 分支处理，不解析文案。
 */
export type OfficialWritingErrorCode =
  // 对象构造/校验
  | "ow/outline-invalid"
  | "ow/draft-invalid"
  | "ow/citation-invalid"
  | "ow/citation-no-match"
  | "ow/norm-report-invalid"
  | "ow/owner-invalid"
  // 页面按钮生成初稿（compose）：官方模型运行时 + 组织默认模型
  | "ow/model-unavailable"
  | "ow/model-failed"
  | "ow/generation-empty"
  | "ow/generation-invalid"
  // 改写/检查（2026-10-27）：输入正文与优化方向校验
  | "ow/content-empty"
  | "ow/content-invalid"
  | "ow/content-too-long"
  | "ow/rewrite-invalid"
  // 公文记录（2026-10-27 第四轮需求④）：改写/检查结果落库与回看
  | "ow/record-invalid"
  | "ow/record-not-found"
  // 生成任务（2026-11-02 第十轮）：服务端任务不存在 / 已结束不可取消
  | "ow/task-not-found"
  | "ow/task-finished"
  // 知识库协作（OW-08：只走公开契约 KnowledgeService，不读知识库数据表）
  | "ow/knowledge-unavailable"
  | "ow/kb-not-found"
  | "ow/kb-unauthorized"
  | "ow/kb-search-failed"
  // 资料库协作（2026-11-02：材料引用除知识库外可引用资料库，只走 LibraryService）
  | "ow/library-not-found"
  | "ow/library-disabled"
  | "ow/library-search-failed"
  // 存储访问（ActorContext 鉴权与组织/主体隔离）
  | "ow/unauthorized"
  // 存在性与绑定（sessionId 外键式约束）
  | "ow/session-not-found"
  | "ow/outline-not-found"
  | "ow/draft-not-found"
  | "ow/binding-invalid"
  // 修订纪律：只追加、单调递增
  | "ow/revision-conflict"
  | "ow/revision-exists"
  // 结果输出与归档（OW-09：导出只经 office，产物只由 library 归档）
  | "ow/export-blocked"
  | "ow/export-failed"
  | "ow/export-format-unsupported"
  | "ow/layout-invalid"
  | "ow/office-unavailable"
  | "ow/library-unavailable"
  // 对象 ID 键冲突（防御路径：id 由插件生成 UUID，碰撞不可达；与修订键区分语义）
  | "ow/id-exists";

export class OfficialWritingError extends Error {
  constructor(
    readonly code: OfficialWritingErrorCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "OfficialWritingError";
  }
}
