// src/storage/domain.ts
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
var iso = z.string().min(1);
var bounded = z.string().min(1).max(512);
var resourceOwnerSchema = z.object({
  organizationId: bounded,
  ownerPrincipalId: bounded,
  scope: z.enum(["personal", "organization", "project"]),
  projectId: bounded.optional()
}).superRefine((owner, ctx) => {
  if (owner.scope === "project" && !owner.projectId) {
    ctx.addIssue({ code: "custom", message: "project scope \u5FC5\u987B\u643A\u5E26 projectId\u3002" });
  }
  if (owner.scope !== "project" && owner.projectId !== void 0) {
    ctx.addIssue({ code: "custom", message: "\u4EC5 project scope \u5141\u8BB8\u643A\u5E26 projectId\u3002" });
  }
});
var citationSchema = z.object({
  documentId: bounded,
  assetId: bounded,
  revisionId: bounded,
  chunkId: bounded,
  // Content fields follow the DOMAIN validation (validateCitation: non-empty string,
  // no length cap — KB document names are outside this plugin's control). A storage-side
  // cap here would let a valid-at-write record fail the OPEN boundary (invalidRecords
  // rejects) and take the whole domain down on restart.
  name: z.string().min(1),
  location: z.string().optional(),
  excerpt: z.string(),
  score: z.number().finite().nonnegative(),
  /** 材料角色（2026-11-04 双模式）：optional 兼容旧记录；缺省/非法按 cite 消费。 */
  role: z.enum(["cite", "imitate"]).optional()
});
var normReportSchema = z.object({
  draftId: bounded,
  draftRevision: z.number().int().positive(),
  issues: z.array(
    z.object({
      rule: bounded,
      severity: z.enum(["info", "warn", "error"]),
      message: z.string().min(1),
      location: z.object({
        blockId: z.string().min(1).optional(),
        paragraph: z.number().int().nonnegative().optional(),
        range: z.tuple([z.number().finite(), z.number().finite()]).optional()
      }).optional(),
      fixable: z.boolean()
    })
  ),
  summary: z.object({ errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(), infos: z.number().int().nonnegative() })
}).superRefine((report, ctx) => {
  const counted = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of report.issues) {
    if (issue.severity === "error") counted.errors += 1;
    else if (issue.severity === "warn") counted.warnings += 1;
    else counted.infos += 1;
  }
  if (report.summary.errors !== counted.errors || report.summary.warnings !== counted.warnings || report.summary.infos !== counted.infos) {
    ctx.addIssue({ code: "custom", message: "summary \u5FC5\u987B\u7B49\u4E8E issues \u6309 severity \u7684\u8BA1\u6570\uFF08\u73B0\u7B97\u6D3E\u751F\uFF09\u3002" });
  }
});
var writingSessionRecordSchema = z.object({
  id: bounded,
  docType: bounded,
  subject: z.string().min(1).max(256),
  owner: resourceOwnerSchema,
  currentDraftId: bounded.optional(),
  createdAt: iso,
  updatedAt: iso,
  /** Archive semantics (2026-10-27): deletion = archivedAt stamp; records and history stay on the medium. */
  archivedAt: iso.optional()
});
var outlineRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  revision: z.number().int().positive(),
  sections: z.array(z.object({ title: z.string().min(1), points: z.array(z.string().min(1)) })).min(1),
  owner: resourceOwnerSchema,
  createdAt: iso,
  /** Single-copy semantics: saving a new outline archives the session's previous active ones. */
  archivedAt: iso.optional()
});
var draftRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  number: z.number().int().positive(),
  revision: z.number().int().positive(),
  content: z.string().min(1),
  citations: z.array(citationSchema),
  normReport: normReportSchema.optional(),
  optimizedFrom: z.number().int().positive().optional(),
  owner: resourceOwnerSchema,
  createdAt: iso
}).superRefine((record, ctx) => {
  if (record.normReport !== void 0) {
    if (record.normReport.draftId !== record.id || record.normReport.draftRevision !== record.revision) {
      ctx.addIssue({ code: "custom", message: "normReport \u5FC5\u987B\u4E0E\u6240\u5C5E\u8349\u7A3F\u4FEE\u8BA2\u7ED1\u5B9A\uFF08draftId/draftRevision \u4E00\u81F4\uFF09\u3002" });
    }
  }
});
var citationBindingRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  draftId: bounded,
  draftRevision: z.number().int().positive(),
  citation: citationSchema,
  owner: resourceOwnerSchema,
  boundAt: iso
});
var checkIssueSchema = z.object({
  rule: bounded,
  severity: z.enum(["info", "warn", "error"]),
  message: z.string().min(1),
  fixable: z.boolean()
});
var writingRecordSchema = z.object({
  id: bounded,
  kind: z.enum(["rewrite", "check"]),
  subject: z.string().min(1).max(256),
  docType: bounded.optional(),
  direction: z.string().min(1).max(512).optional(),
  rewriteResult: z.object({ content: z.string().min(1) }).optional(),
  // 原始输入正文（2026-10-27 第八轮需求②，可选）：旧记录无此字段；与草稿正文同形不限长。
  sourceContent: z.string().min(1).optional(),
  checkResult: z.object({
    issues: z.array(checkIssueSchema),
    summary: z.object({
      errors: z.number().int().nonnegative(),
      warnings: z.number().int().nonnegative(),
      infos: z.number().int().nonnegative()
    }),
    docTypeNotice: z.string().min(1).optional(),
    review: z.string().min(1)
  }).optional(),
  warnings: z.array(z.string()),
  owner: resourceOwnerSchema,
  createdAt: iso,
  // 删除 = 归档（2026-10-27 第九轮需求⑧）：加性可选字段，旧记录无此字段；与
  // sessions 表的 archiveSession 同款语义（stamp on the medium，不物理删）。
  archivedAt: iso.optional()
}).superRefine((record, ctx) => {
  if (record.kind === "rewrite") {
    if (record.rewriteResult === void 0 || record.checkResult !== void 0) {
      ctx.addIssue({ code: "custom", message: "rewrite \u8BB0\u5F55\u5FC5\u987B\u643A\u5E26 rewriteResult \u4E14\u4E0D\u5F97\u643A\u5E26 checkResult\u3002" });
    }
    return;
  }
  if (record.checkResult === void 0 || record.rewriteResult !== void 0) {
    ctx.addIssue({ code: "custom", message: "check \u8BB0\u5F55\u5FC5\u987B\u643A\u5E26 checkResult \u4E14\u4E0D\u5F97\u643A\u5E26 rewriteResult\u3002" });
  }
});
var inputSectionDraftSchema = z.object({
  title: z.string().max(200),
  points: z.string().max(2e4)
});
var sessionInputRecordSchema = z.object({
  /** 快照键（会话键或空白页键）：读取只按 key 命中，从不解回业务字段。 */
  id: bounded,
  /** 会话快照携带其会话；空白页快照（未绑定会话）缺省。 */
  sessionId: z.string().min(1).max(512).optional(),
  docType: z.string().max(128),
  subject: z.string().max(256),
  outlineEditing: z.boolean(),
  sections: z.array(inputSectionDraftSchema).max(64),
  materialInstruction: z.string().max(4e3),
  /** 详细内容（事由，2026-11-04）：主题装不下的完整背景说明；optional 兼容旧快照。 */
  subjectDetail: z.string().max(2e3).optional(),
  /** 仿写说明（2026-11-04 双模式）：作用于 role=imitate 范文材料；optional 兼容旧快照。 */
  imitateInstruction: z.string().max(4e3).optional(),
  selectedMaterials: z.array(citationSchema).max(64),
  materialSource: z.enum(["knowledge", "library"]),
  materialKbId: z.string().max(512),
  materialQuery: z.string().max(512),
  optimizeDirection: z.string().max(512),
  /** 深度思考开关（2026-11-03 耗时优化）：optional 兼容旧快照记录（缺省=关）。 */
  thinking: z.boolean().optional(),
  owner: resourceOwnerSchema,
  updatedAt: iso
});
var writingTaskRecordSchema = z.object({
  id: bounded,
  kind: z.enum(["compose", "optimize", "rewrite", "check"]),
  status: z.enum(["running", "succeeded", "failed", "cancelled"]),
  /** 页面展示用标签（生成初稿 / 优化方向 / 改写方向 / 文种名）。 */
  label: z.string().min(1).max(512),
  /** 写作任务（compose/optimize）绑定的会话；改写/检查无会话。 */
  sessionId: z.string().min(1).max(512).optional(),
  // ---- compose 输入 ----
  outlineId: z.string().min(1).max(512).optional(),
  citations: z.array(citationSchema).max(64).optional(),
  materialInstruction: z.string().max(4e3).optional(),
  /** 详细内容（事由，2026-11-04）：optional 兼容旧任务记录。 */
  subjectDetail: z.string().max(2e3).optional(),
  /** 仿写说明（2026-11-04 双模式）：optional 兼容旧任务记录。 */
  imitateInstruction: z.string().max(4e3).optional(),
  // ---- optimize 输入 ----
  draftId: z.string().min(1).max(512).optional(),
  expectedRevision: z.number().int().positive().optional(),
  direction: z.string().min(1).max(512).optional(),
  // ---- rewrite / check 输入（已解析正文；重跑时原地更新原记录） ----
  sourceText: z.string().min(1).optional(),
  /** docx 解析告警（转换丢样式等）：成功后随记录一起落库，不因任务化丢失。 */
  sourceWarnings: z.array(z.string()).max(32).optional(),
  docType: bounded.optional(),
  recordId: bounded.optional(),
  /** 深度思考开关（2026-11-03 耗时优化）：optional 兼容旧任务记录（缺省=关）。 */
  thinking: z.boolean().optional(),
  // ---- 结果回执 ----
  resultRecordId: bounded.optional(),
  resultDraftId: bounded.optional(),
  resultRevision: z.number().int().positive().optional(),
  // ---- 失败信息（失败时保留输入，页面可一键重试） ----
  errorCode: z.string().min(1).max(128).optional(),
  errorMessage: z.string().min(1).max(2e3).optional(),
  owner: resourceOwnerSchema,
  createdAt: iso,
  updatedAt: iso,
  finishedAt: iso.optional()
}).superRefine((task, ctx) => {
  const fail = (message) => ctx.addIssue({ code: "custom", message });
  if (task.kind === "compose") {
    if (task.sessionId === void 0 || task.outlineId === void 0) fail("compose \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 sessionId \u4E0E outlineId\u3002");
    if (task.sourceText !== void 0 || task.draftId !== void 0) fail("compose \u4EFB\u52A1\u4E0D\u5F97\u643A\u5E26 rewrite/optimize \u8F93\u5165\u3002");
  } else if (task.kind === "optimize") {
    if (task.sessionId === void 0 || task.draftId === void 0 || task.expectedRevision === void 0 || task.direction === void 0) {
      fail("optimize \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 sessionId/draftId/expectedRevision/direction\u3002");
    }
    if (task.sourceText !== void 0) fail("optimize \u4EFB\u52A1\u4E0D\u5F97\u643A\u5E26 sourceText\u3002");
  } else {
    if (task.sourceText === void 0) fail("rewrite/check \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 sourceText\u3002");
    if (task.kind === "rewrite" && task.direction === void 0) fail("rewrite \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 direction\u3002");
    if (task.sessionId !== void 0 || task.outlineId !== void 0) fail("rewrite/check \u4EFB\u52A1\u4E0D\u5F97\u643A\u5E26\u5199\u4F5C\u4F1A\u8BDD\u8F93\u5165\u3002");
  }
  if (task.status === "succeeded" && task.finishedAt === void 0) fail("succeeded \u4EFB\u52A1\u5FC5\u987B\u5E26 finishedAt\u3002");
  if (task.status === "failed" && (task.errorCode === void 0 || task.errorMessage === void 0)) {
    fail("failed \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 errorCode \u4E0E errorMessage\u3002");
  }
});
var officialWritingDomainSpec = defineDomain({
  name: "workdsh_official_writing",
  version: 1,
  layout: "per-record",
  tables: {
    sessions: domainTable(writingSessionRecordSchema),
    outlines: domainTable(outlineRecordSchema),
    drafts: domainTable(draftRecordSchema),
    citations: domainTable(citationBindingRecordSchema),
    // 公文记录（2026-10-27 第四轮需求④）：加性新增表，版本线不变（per-record 后端
    // 按 <unit>/<table>/<key>.json 存储，既有表数据与版本均不受影响）。
    records: domainTable(writingRecordSchema),
    // 页面输入快照（2026-11-02 第九轮需求）：同样是加性新增表，版本线不变。
    inputs: domainTable(sessionInputRecordSchema),
    // 模型生成任务（2026-11-02 第十轮需求）：同样是加性新增表，版本线不变。
    tasks: domainTable(writingTaskRecordSchema)
  }
});
var keyPart = (value) => {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]+/g, "-");
  if (sanitized && /[^_-]/.test(sanitized)) return sanitized;
  return `k-${fnv1a32hex(value)}`;
};
var fnv1a32hex = (value) => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};
var sessionKey = (sessionId) => keyPart(sessionId);
var outlineKey = (outlineId) => keyPart(outlineId);
var draftKey = (draftId, revision) => `${keyPart(draftId)}-r${revision}`;
var citationKey = (bindingId) => keyPart(bindingId);
var recordKey = (recordId) => keyPart(recordId);
var inputKey = (sessionId) => keyPart(`input-${sessionId}`);
var blankInputKey = (organizationId, principalId) => keyPart(`blank-${organizationId}-${principalId}`);
var taskKey = (taskId) => keyPart(taskId);

// src/storage/writing-store.ts
import { assertActorContext } from "workdsh-contracts";
import { randomUUID as randomUUID6 } from "node:crypto";

// src/governance/adapter.ts
var SINGLE_USER_PRINCIPAL_ID = "local-owner";
var SINGLE_USER_ORGANIZATION_ID = "local";

// src/services/writing-service.ts
import { randomUUID as randomUUID5 } from "node:crypto";
import { assertResourceOwner, GovernanceContractError } from "workdsh-contracts";

// src/domain/doc-type.ts
var OFFICIAL_DOC_TYPES = Object.freeze([
  {
    key: "notice",
    name: "\u901A\u77E5",
    scenario: "\u53D1\u5E03\u3001\u4F20\u8FBE\u8981\u6C42\uFF0C\u6279\u8F6C/\u8F6C\u53D1\u516C\u6587\uFF0C\u4EFB\u514D\u6216\u8058\u7528\u4EBA\u5458\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u901A\u77E5"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u53D7\u6587\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u901A\u77E5\u7F18\u7531", points: ["\u80CC\u666F\u4E0E\u76EE\u7684"] },
      { title: "\u901A\u77E5\u4E8B\u9879", points: ["\u5206\u6761\u5217\u660E\u8981\u6C42\u4E0E\u5B89\u6392"] },
      { title: "\u6267\u884C\u8981\u6C42", points: ["\u843D\u5B9E\u4E0E\u53CD\u9988\u8981\u6C42"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ],
    templateGuide: [
      "\u6807\u9898\u300C\u5173\u4E8E{\u4E8B\u7531}\u7684\u901A\u77E5\u300D\uFF1B\u4E3B\u9001\u9876\u683C\u52A0\u5192\u53F7\uFF08\u5BF9\u4E0B\u7EA7\u7528\u300C\u4F60\u5355\u4F4D\u300D\uFF0C\u6CDB\u53D1\u7528\u300C\u5404\u5730\u7EA7\u4EE5\u4E0A\u5E02\u2026\u2026\u673A\u6784\uFF1A\u300D\uFF09\u3002",
      "\u9996\u6BB5\u5199\u300C\u6839\u636E\u2026\u2026\u7684\u6709\u5173\u8981\u6C42\u300D+ \u76EE\u7684 + \u300C\u6211\u4E2D\u5FC3\u62DF\u4E8E\uFF0F\u5B9A\u4E8E\u2026\u2026\u300D\uFF0C\u7EED\u300C\u73B0\u5C06\u6709\u5173\u4E8B\u9879\u901A\u77E5\u5982\u4E0B\u300D\u3002",
      "\u6B63\u6587\u6309\u300C\u4E00\u3001\u4E8C\u3001\u4E09\u300D\u5206\u5217\u5185\u5BB9/\u65F6\u95F4\u5730\u70B9/\u5BF9\u8C61/\u76F8\u5173\u8981\u6C42\uFF0C\u6761\u4E0B\u7528\uFF08\u4E00\uFF09\uFF08\u4E8C\uFF09\uFF1B",
      "\u8981\u6C42\u4E2D\u5217\u660E\u56DE\u6267\u62A5\u9001\u65F6\u9650\u4E0E\u6E20\u9053\u3001\u8D39\u7528\u8D1F\u62C5\u3001\u5EC9\u6D01\u7EAA\u5F8B\uFF08\u4E2D\u592E\u516B\u9879\u89C4\u5B9A\u7CBE\u795E\uFF09\u3001\u8054\u7CFB\u4EBA\uFF1B\u6709\u540D\u5355/\u56DE\u6267\u65F6\u5217\u300C\u9644\u4EF6\uFF1A\u300D\u3002",
      "\u53F3\u4E0B\u843D\u6B3E\u5355\u4F4D\u4E0E\u65E5\u671F\uFF0C\u65E5\u671F\u4E0B\u62EC\u6CE8\u300C\uFF08\u8054\u7CFB\u4EBA\uFF1AXX\uFF0C\u8054\u7CFB\u7535\u8BDD\uFF1AXXX\uFF09\u300D\u3002"
    ].join("")
  },
  {
    key: "report",
    name: "\u62A5\u544A",
    scenario: "\u5411\u4E0A\u7EA7\u673A\u5173\u6C47\u62A5\u5DE5\u4F5C\u3001\u53CD\u6620\u60C5\u51B5\u3001\u56DE\u590D\u8BE2\u95EE\u65F6\u4F7F\u7528\uFF08\u4E0D\u5F97\u5939\u5E26\u8BF7\u793A\u4E8B\u9879\uFF09\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u62A5\u544A"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u53D7\u6587\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u62A5\u544A\u7F18\u7531", points: ["\u4F9D\u636E\u4E0E\u80CC\u666F"] },
      { title: "\u4E3B\u8981\u60C5\u51B5", points: ["\u5DE5\u4F5C\u8FDB\u5C55\u3001\u505A\u6CD5\u4E0E\u6210\u6548"] },
      { title: "\u95EE\u9898\u4E0E\u4E0B\u4E00\u6B65", points: ["\u5B58\u5728\u95EE\u9898", "\u4E0B\u4E00\u6B65\u5B89\u6392"] },
      { title: "\u7ED3\u8BED", points: ["\u7279\u6B64\u62A5\u544A"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  },
  {
    key: "request",
    name: "\u8BF7\u793A",
    scenario: "\u5411\u4E0A\u7EA7\u673A\u5173\u8BF7\u6C42\u6307\u793A\u3001\u6279\u51C6\u65F6\u4F7F\u7528\uFF08\u4E00\u6587\u4E00\u4E8B\uFF0C\u4E3B\u9001\u673A\u5173\u4EC5\u4E00\u4E2A\uFF09\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u8BF7\u793A"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u4EC5\u4E00\u4E2A\u76F4\u63A5\u4E0A\u7EA7\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u8BF7\u793A\u7F18\u7531", points: ["\u80CC\u666F\u3001\u5FC5\u8981\u6027\u4E0E\u4F9D\u636E"] },
      { title: "\u8BF7\u793A\u4E8B\u9879", points: ["\u8BF7\u6C42\u6279\u51C6\u6216\u6307\u793A\u7684\u5177\u4F53\u5185\u5BB9"] },
      { title: "\u7ED3\u8BED", points: ["\u59A5\u5426\uFF0C\u8BF7\u6279\u793A"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  },
  {
    key: "reply",
    name: "\u6279\u590D",
    scenario: "\u7B54\u590D\u4E0B\u7EA7\u673A\u5173\u8BF7\u793A\u4E8B\u9879\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u6279\u590D"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u8BF7\u793A\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u5F15\u53D9\u6765\u6587", points: ["\u5F15\u8FF0\u8BF7\u793A\u6807\u9898\u4E0E\u6587\u53F7"] },
      { title: "\u6279\u590D\u610F\u89C1", points: ["\u540C\u610F/\u4E0D\u540C\u610F\u7684\u660E\u786E\u610F\u89C1\u53CA\u7406\u7531"] },
      { title: "\u6267\u884C\u8981\u6C42", points: ["\u6267\u884C\u4E0E\u53CD\u9988\u8981\u6C42"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  },
  {
    key: "minutes",
    name: "\u7EAA\u8981",
    scenario: "\u8BB0\u8F7D\u4F1A\u8BAE\u4E3B\u8981\u60C5\u51B5\u548C\u8BAE\u5B9A\u4E8B\u9879\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["{\u4F1A\u8BAE\u540D\u79F0}\u7EAA\u8981"] },
      { title: "\u4F1A\u8BAE\u57FA\u672C\u60C5\u51B5", points: ["\u65F6\u95F4\u3001\u5730\u70B9\u3001\u4E3B\u6301\u4EBA\u3001\u51FA\u5E2D\u4E0E\u5217\u5E2D\u4EBA\u5458"] },
      { title: "\u4F1A\u8BAE\u4E3B\u8981\u60C5\u51B5", points: ["\u8BAE\u9898\u4E0E\u8BA8\u8BBA\u8981\u70B9"] },
      { title: "\u8BAE\u5B9A\u4E8B\u9879", points: ["\u5206\u6761\u5217\u660E\u51B3\u5B9A\u4E0E\u8D23\u4EFB\u5B89\u6392"] },
      { title: "\u5176\u4ED6\u4E8B\u9879", points: ["\u9700\u8981\u8BF4\u660E\u6216\u53E6\u884C\u901A\u77E5\u7684\u5185\u5BB9"] }
    ],
    templateGuide: [
      "\u6807\u9898\u5C45\u4E2D\u300C\u529E\u516C\u4F1A\u8BAE\u7EAA\u8981\u300D\uFF0C\u6807\u9898\u4E0B\u5C45\u4E2D\u6587\u53F7\u300C\u7CA4\u75AB\u63A7\u7EAA\u30142026\u3015X\u53F7\u300D\uFF08\u516D\u89D2\u62EC\u53F7\u3014\u3015\uFF09\uFF1B\u65E0\u4E3B\u9001\u5355\u4F4D\u3002",
      "\u9996\u6BB5\u300CX\u5E74X\u6708X\u65E5\u4E0A\u5348\uFF0CXXX\uFF08\u804C\u52A1\uFF09\u4E3B\u6301\u53EC\u5F00\u529E\u516C\u4F1A\u8BAE\uFF0C\u4E13\u9898\u7814\u7A76\u4E86\u2026\u2026\u76F8\u5173\u4E8B\u9879\uFF0C\u7EAA\u8981\u5982\u4E0B\u300D\u3002",
      "\u6B63\u6587\u4E00\u81F3\u4E24\u6BB5\u6309\u300C\u80CC\u666F\u7ECF\u8FC7\u2192\u5BA1\u8BAE/\u6BD4\u9009\u2192\u51B3\u5B9A\u2192\u7ECF\u8D39\u5217\u652F\u300D\u63A8\u8FDB\uFF0C\u4E0D\u8BBE\u5206\u5C42\u5E8F\u53F7\uFF1B\u51B3\u5B9A\u7528\u300C\u7ECF\u96C6\u4F53\u7814\u7A76\uFF0C\u51B3\u5B9A\u300D\u300C\u4F1A\u8BAE\u5BA1\u8BAE\u901A\u8FC7\u4E86\u2026\u2026\u300D\uFF1B\u7ECF\u8D39\u6CE8\u660E\u300C\u6240\u9700\u7ECF\u8D39\u5728'\u2026\u2026\u9879\u76EE'\u5217\u652F\u300D\u3002",
      "\u654F\u611F\u6570\u636E\uFF08\u5BB6\u6570\u3001\u5F97\u5206\u3001\u91D1\u989D\uFF09\u4EE5 X\uFF0FXX \u5360\u4F4D\uFF1B\u6587\u672B\u300C\u53C2\u4F1A\u4EBA\u5458\uFF1A\u300D\u9010\u540D\u5217\u51FA\uFF08\u4E24\u5B57\u59D3\u540D\u4E2D\u7A7A\u4E00\u683C\uFF09\uFF1B\u53F3\u4E0B\u843D\u6B3E\u5355\u4F4D\uFF08\u53EF\u4E24\u884C\uFF09\u4E0E\u65E5\u671F\u3002"
    ].join("")
  },
  {
    key: "briefing",
    name: "\u7B80\u62A5",
    scenario: "\u673A\u5173\u5185\u90E8\u53CD\u6620\u60C5\u51B5\u3001\u4EA4\u6D41\u4FE1\u606F\u7684\u7B80\u77ED\u520A\u7269\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u62A5\u5934", points: ["\u7B80\u62A5\u540D\u79F0\u4E0E\u671F\u53F7", "\u7F16\u53D1\u5355\u4F4D\u4E0E\u7F16\u53D1\u65E5\u671F"] },
      { title: "\u5BFC\u8BED", points: ["\u4E00\u53E5\u8BDD\u6982\u62EC\u672C\u671F\u6838\u5FC3\u5185\u5BB9"] },
      { title: "\u6B63\u6587", points: ["\u60C5\u51B5\u3001\u505A\u6CD5\u4E0E\u6570\u636E"] },
      { title: "\u62A5\u5C3E", points: ["\u62A5\u9001\u4E0E\u6284\u9001\u8303\u56F4"] }
    ]
  },
  {
    key: "summary",
    name: "\u603B\u7ED3",
    scenario: "\u5BF9\u4E00\u5B9A\u65F6\u671F\u6216\u4E13\u9879\u5DE5\u4F5C\u8FDB\u884C\u56DE\u987E\u3001\u68B3\u7406\u6210\u6548\u4E0E\u4E0D\u8DB3\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u603B\u7ED3\uFF08\u6216\u300C{\u4E8B\u7531}\u5DE5\u4F5C\u603B\u7ED3\u300D\uFF09"] },
      { title: "\u5DE5\u4F5C\u56DE\u987E", points: ["\u80CC\u666F\u3001\u4EFB\u52A1\u4E0E\u603B\u4F53\u60C5\u51B5"] },
      { title: "\u4E3B\u8981\u505A\u6CD5\u4E0E\u6210\u6548", points: ["\u5206\u6761\u5217\u660E\u505A\u6CD5\u3001\u4E3E\u63AA\u4E0E\u91CF\u5316\u6210\u6548"] },
      { title: "\u5B58\u5728\u95EE\u9898", points: ["\u5BA2\u89C2\u5206\u6790\u77ED\u677F\u4E0E\u4E0D\u8DB3"] },
      { title: "\u4E0B\u4E00\u6B65\u6253\u7B97", points: ["\u6539\u8FDB\u65B9\u5411\u4E0E\u5DE5\u4F5C\u5B89\u6392"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ],
    templateGuide: [
      "\u5E74\u5EA6\u5408\u5199\u6807\u9898\u300CXXXX\u5E74\u2026\u2026\u5DE5\u4F5C\u603B\u7ED3\u548C\uFF08\u66A8\uFF09XXXX\u5E74\u5DE5\u4F5C\u8BA1\u5212\u300D\uFF1B\u65E0\u4E3B\u9001\uFF1B\u6570\u636E\u5168\u7BC7\u4EE5 XX\uFF0FX \u5360\u4F4D\u3002",
      "\u5BFC\u8BED\u6BB5\u300CXXXX\u5E74\uFF0C\u5728\u5385\u515A\u7EC4\u7684\u575A\u5F3A\u9886\u5BFC\u4E0B\uFF0C\u6DF1\u5165\u8D2F\u5F7B\u2026\u2026\u7CBE\u795E\uFF0C\u5168\u9762\u843D\u5B9E\u7701\u59D4'1310'\u5177\u4F53\u90E8\u7F72\u2026\u2026\u6709\u529B\u4FC3\u8FDB\u2026\u2026\u9AD8\u8D28\u91CF\u53D1\u5C55\u300D\u3002",
      "\u4E00\u3001\u672C\u5E74\u5EA6\u5DE5\u4F5C\u6309\uFF08\u4E00\uFF09\uFF08\u4E8C\uFF09\u5206\u6761\uFF0C\u6BCF\u6761\u5BF9\u4ED7\u5BFC\u8BED\u53E5\uFF08\u5982\u300C\u4EE5'\u9632'\u4E3A\u57FA\u300D\u300C\u5E94\u514D\u5C3D\u514D\u3001\u4E0D\u7559\u7A7A\u6863\u300D\uFF09+ \u91CF\u5316\u6210\u6548\uFF0C\u6761\u5185\u53EF\u7528\u300C\u4E00\u662F\u4E8C\u662F\u300D\uFF1B\u4E8C\u3001\u5B58\u5728\u7684\u95EE\u9898\uFF1B\u4E09\u3001\u4E0B\u5E74\u8BA1\u5212\u5148\u6307\u5BFC\u601D\u60F3\u5BFC\u8BED\u518D\u5206\u4EFB\u52A1\u3002",
      "\u6708\u5EA6\u53D8\u4F53\u6807\u9898\u300C\u2026\u2026X\u6708\u4EFD\u5DE5\u4F5C\u5B8C\u6210\u60C5\u51B5\u53CAX\u6708\u4EFD\u5DE5\u4F5C\u5B89\u6392\u300D\uFF1A\u4E00\u3001\u5B8C\u6210\u60C5\u51B5\u6309\uFF08\u4E00\uFF09\uFF08\u4E8C\uFF09\u9010\u6761\u52A8\u5BBE\u6807\u9898+\u91CF\u5316\u7ED3\u679C\uFF1B\u4E8C\u3001\u5B89\u6392\u6309\u4E3B\u9898\u5206\u5757\u3001\u5757\u4E0B 1.2.3.\uFF1B\u591A\u7528\u300C\u624E\u5B9E\u5F00\u5C55\u300D\u300C\u7A33\u6B65\u63A8\u8FDB\u300D\u300C\u6293\u5B9E\u300D\uFF0C\u7BC7\u5E45\u7CBE\u77ED\u3002",
      "\u7528\u89C4\u8303\u653F\u5E9C\u8BED\u4F53\uFF1A\u7B2C\u4E00\u4EBA\u79F0\u300C\u6211\u4E2D\u5FC3\uFF0F\u5168\u7701\u300D\uFF0C\u603B\u7ED3\u8FC7\u53BB\u65F6\u3001\u8BA1\u5212\u5C06\u6765\u65F6\u3002"
    ].join("")
  },
  {
    key: "letter",
    name: "\u51FD",
    scenario: "\u4E0D\u76F8\u96B6\u5C5E\u673A\u5173\u4E4B\u95F4\u5546\u6D3D\u5DE5\u4F5C\u3001\u8BE2\u95EE\u548C\u7B54\u590D\u95EE\u9898\u3001\u8BF7\u6C42\u6279\u51C6\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u51FD\uFF08\u53D1\u6587\u673A\u5173 + \u4E8B\u7531 + \u6587\u79CD\uFF09"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u53D7\u6587\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u53D1\u51FD\u7F18\u7531", points: ["\u80CC\u666F\u3001\u76EE\u7684\u4E0E\u4F9D\u636E"] },
      { title: "\u5546\u6D3D\u4E8B\u9879", points: ["\u5206\u6761\u5217\u660E\u5546\u6D3D\u3001\u8BE2\u95EE\u6216\u8BF7\u6C42\u7684\u5177\u4F53\u5185\u5BB9"] },
      { title: "\u7ED3\u8BED", points: ["\u5982\u300C\u7279\u6B64\u51FD\u8FBE\u300D\u300C\u76FC\u590D\u300D\u300C\u76FC\u4E88\u51FD\u590D\u300D"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ],
    templateGuide: [
      "\u6807\u9898\u300C\u5173\u4E8E\u2026\u2026\u7684\u51FD\u300D\u300C\u8BE2\u4EF7\u51FD\u300D\u300C\u9080\u8BF7\u51FD\u300D\u300C\u611F\u8C22\u4FE1\u300D\uFF1B\u4E3B\u9001\u9876\u683C\u52A0\u5192\u53F7\uFF08\u5177\u4F53\u5355\u4F4D\u5168\u79F0\uFF0C\u6CDB\u53D1\u7528\u300C\u5404\u6709\u5173\u5355\u4F4D\uFF1A\u300D\uFF09\uFF1B\u4E0D\u76F8\u96B6\u5C5E\u5355\u4F4D\u95F4\u5546\u6D3D\u8BED\u6C14\uFF0C\u79F0\u300C\u4F60\u5E02\uFF0F\u4F60\u5355\u4F4D\uFF0F\u8D35\u5355\u4F4D\uFF08\u4F01\u4E1A\uFF09\u300D\u3002",
      "\u5546\u6D3D\u51FD\u9996\u53E5\u300C\u4E3A\u2026\u2026\uFF0C\u6211\u4E2D\u5FC3\uFF08\u62DF\u4E8E\uFF0F\u5C06\u7EC4\u7EC7\uFF09\u2026\u2026\u4E8EX\u6708X\u65E5\u8D74\u4F60\u5E02\u5F00\u5C55\u2026\u2026\u300D\uFF0C\u7ED3\u5C3E\u300C\u8BF7\u534F\u52A9\u505A\u597D\u76F8\u5173\u5DE5\u4F5C\u300D\u6216\u300C\u8BF7\u4E88\u652F\u6301\u4E3A\u76FC\u3002\u300D\uFF1B\u8BE2\u4EF7\u51FD\u53D8\u4F53\uFF1A\u5148\u5199\u8D39\u7528\u4E0A\u9650\uFF08\u300C\u603B\u8D39\u7528\u4E0D\u9AD8\u4E8EXX\u4E07\u5143\u300D\uFF09\uFF0C\u7EED\u300C\u5177\u4F53\u8981\u6C42\u5982\u4E0B\u300D\u5206\u6761\uFF0C\u518D\u300C\u6839\u636E\u6709\u5173\u89C4\u5B9A\uFF0C\u91C7\u53D6\u8BE2\u4EF7\u65B9\u5F0F\u9009\u5B9A\u627F\u63A5\u5355\u4F4D\u3002\u73B0\u9080\u8BF7\u5404\u6709\u5173\u5355\u4F4D\u8FDB\u884C\u62A5\u4EF7\u300D+ \u62A5\u4EF7\u6750\u6599\u3001\u622A\u6B62\u65E5\u671F\u3001\u5BC4\u4EF6\u5730\u5740\u3002",
      "\u9080\u8BF7\u51FD\u5355\u6BB5\u6210\u6587\uFF1A\u300C\u4E3A\u2026\u2026\uFF0C\u6211\u4E2D\u5FC3\u5B9A\u4E8EX\u6708X-X\u65E5\u5728X\u5730\u4E3E\u529E\u2026\u2026\uFF0C\u73B0\u8BDA\u9080\u4F60\u516C\u53F8XXX\u4F5C\u4E3A\u2026\u2026\u300D\uFF0C\u7ED3\u5C3E\u300C\u8BF7\u4E88\u652F\u6301\u4E3A\u76FC\u3002\u300D\uFF1B\u611F\u8C22\u4FE1\u4E24\u6BB5\u5F0F\uFF1A\u9996\u6BB5\u53D9\u8FF0\u65F6\u95F4\u4E8B\u4EF6\u5E76\u9882\u626C\u5BF9\u65B9\u652F\u6301\uFF0C\u6B21\u6BB5\u300C\u5728\u6B64\uFF0C\u6211\u4E2D\u5FC3\u5411\u8D35\u5355\u4F4D\u5168\u4F53\u5DE5\u4F5C\u4EBA\u5458\u81F4\u4EE5\u8877\u5FC3\u7684\u611F\u8C22\u548C\u5D07\u9AD8\u7684\u656C\u610F\uFF01\u300D+ \u795D\u613F\u4E0E\u534F\u4F5C\u5C55\u671B\uFF08\u591A\u7528\u56DB\u5B57\u683C\u4E0E\u611F\u53F9\u53F7\uFF09\u3002",
      "\u53F3\u4E0B\u843D\u6B3E\u5355\u4F4D\uFF08\u53EF\u4E24\u884C\uFF09\u4E0E\u65E5\u671F\uFF0C\u65E5\u671F\u4E0B\u62EC\u6CE8\u300C\uFF08\u8054\u7CFB\u4EBA\uFF1AXX\uFF0C\u8054\u7CFB\u7535\u8BDD\uFF1AXXX\uFF09\u300D\uFF0C\u5FC5\u8981\u65F6\u5217\u300C\u6284\u9001\uFF1A\u300D\u3002"
    ].join("")
  },
  {
    key: "response",
    name: "\u56DE\u590D",
    scenario: "\u7B54\u590D\u6765\u51FD\u3001\u8BE2\u95EE\u6216\u610F\u89C1\u5EFA\u8BAE\u65F6\u4F7F\u7528\uFF08\u533A\u522B\u4E8E\u7B54\u590D\u8BF7\u793A\u7684\u300C\u6279\u590D\u300D\uFF09\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u56DE\u590D"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u6765\u6587\u673A\u5173\u6216\u63D0\u95EE\u65B9\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u5F15\u53D9\u6765\u6587", points: ["\u5F15\u8FF0\u6765\u6587\u6807\u9898\u3001\u6587\u53F7\u6216\u95EE\u9898"] },
      { title: "\u7B54\u590D\u610F\u89C1", points: ["\u5206\u6761\u5217\u660E\u7B54\u590D\u5185\u5BB9\u4E0E\u4F9D\u636E"] },
      { title: "\u7ED3\u8BED", points: ["\u5982\u300C\u7279\u6B64\u56DE\u590D\u300D"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  }
]);
var OFFICIAL_DOC_TYPE_KEYS = Object.freeze(
  OFFICIAL_DOC_TYPES.map((t) => t.key)
);
var REGISTRY_BY_KEY = new Map(
  OFFICIAL_DOC_TYPES.map((t) => [t.key, t])
);
var REFERENCE_ALIASES = /* @__PURE__ */ new Map([
  ["\u901A\u77E5", "notice"],
  ["\u62A5\u544A", "report"],
  ["\u8BF7\u793A", "request"],
  ["\u6279\u590D", "reply"],
  ["\u7EAA\u8981", "minutes"],
  ["\u7B80\u62A5", "briefing"],
  ["\u603B\u7ED3", "summary"],
  ["\u51FD", "letter"],
  ["\u56DE\u590D", "response"]
]);
var SUPPORTED_KEYS_HINT = `${OFFICIAL_DOC_TYPE_KEYS.join("\u3001")}\uFF08\u952E\uFF09\u4E0E\u5BF9\u5E94\u4E2D\u6587\u540D`;
function unmappedMessage(input) {
  return `\u8BE5\u6587\u79CD\u672A\u767B\u8BB0\uFF1A${input}\u3002\u5F53\u524D\u652F\u6301\uFF1A${SUPPORTED_KEYS_HINT}\u3002\u65B0\u589E\u6587\u79CD\u987B\u5148\u5728 official-writing \u7684 src/domain/doc-type.ts \u767B\u8BB0\u8868\u767B\u8BB0\u5E76\u66F4\u65B0\u6587\u6863\u3002`;
}
function resolveDocType(input) {
  const key = input.trim();
  if (key !== "") {
    const byKey = REGISTRY_BY_KEY.get(key);
    if (byKey !== void 0) return { status: "registered", spec: byKey, via: "key", input };
    const alias = REFERENCE_ALIASES.get(key);
    if (alias !== void 0) {
      const spec = REGISTRY_BY_KEY.get(alias);
      if (spec !== void 0) return { status: "registered", spec, via: "alias", input };
    }
  }
  return { status: "unmapped", input, message: unmappedMessage(input.trim() === "" ? "(\u7A7A)" : input) };
}

// src/domain/subject.ts
var SUBJECT_MAX_LENGTH = 120;
function validateSubject(input) {
  if (typeof input !== "string") {
    return { ok: false, code: "ow/subject-empty", message: "\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002" };
  }
  const subject = input.trim();
  if (subject === "") {
    return { ok: false, code: "ow/subject-empty", message: "\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002" };
  }
  if (subject.length <= SUBJECT_MAX_LENGTH) {
    return { ok: true, subject };
  }
  const length = [...subject].length;
  if (length > SUBJECT_MAX_LENGTH) {
    return {
      ok: false,
      code: "ow/subject-too-long",
      message: `\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\u8FC7\u957F\uFF1A${length} \u5B57\uFF0C\u4E0A\u9650 ${SUBJECT_MAX_LENGTH} \u5B57\u3002`
    };
  }
  return { ok: true, subject };
}

// src/domain/errors.ts
var OfficialWritingError = class extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "OfficialWritingError";
  }
};

// src/domain/outline.ts
import { randomUUID } from "node:crypto";
function validateOutlineSections(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw new OfficialWritingError("ow/outline-invalid", "\u63D0\u7EB2\u81F3\u5C11\u9700\u8981\u4E00\u8282\u3002");
  }
  return input.map((section, index) => {
    if (!section || typeof section !== "object" || Array.isArray(section)) {
      throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u5FC5\u987B\u662F\u5BF9\u8C61\u3002`);
    }
    const title = typeof section.title === "string" ? section.title.trim() : "";
    if (title === "") {
      throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u6807\u9898\u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
    if (!Array.isArray(section.points)) {
      throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u8981\u70B9\u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4\u3002`);
    }
    const rawPoints = section.points;
    const points = rawPoints.map((point, pointIndex) => {
      if (typeof point !== "string" || point.trim() === "") {
        throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u7B2C ${pointIndex + 1} \u4E2A\u8981\u70B9\u4E0D\u80FD\u4E3A\u7A7A\u3002`);
      }
      return point.trim();
    });
    return { title, points };
  });
}
function createOutline(input) {
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sessionId === "") {
    throw new OfficialWritingError("ow/outline-invalid", "\u63D0\u7EB2\u5FC5\u987B\u7ED1\u5B9A\u4F1A\u8BDD\uFF08sessionId \u4E0D\u80FD\u4E3A\u7A7A\uFF09\u3002");
  }
  const revision = input.revision ?? 1;
  if (!Number.isInteger(revision) || revision < 1) {
    throw new OfficialWritingError("ow/outline-invalid", `\u63D0\u7EB2\u4FEE\u8BA2\u53F7\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${revision}\u3002`);
  }
  return {
    id: input.id ?? `ow-outline-${randomUUID()}`,
    sessionId,
    revision,
    sections: validateOutlineSections(input.sections)
  };
}

// src/domain/draft.ts
import { randomUUID as randomUUID3 } from "node:crypto";

// src/domain/norm-report.ts
var SEVERITIES = ["info", "warn", "error"];
function requireIssueLocation(location, index) {
  if (location === void 0) return void 0;
  if (!location || typeof location !== "object" || Array.isArray(location)) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 location \u5FC5\u987B\u662F\u5BF9\u8C61\u3002`);
  }
  if (location.blockId !== void 0 && (typeof location.blockId !== "string" || location.blockId.trim() === "")) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 blockId \u4E0D\u80FD\u4E3A\u7A7A\u3002`);
  }
  if (location.paragraph !== void 0 && (!Number.isInteger(location.paragraph) || location.paragraph < 0)) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 paragraph \u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570\u3002`);
  }
  if (location.range !== void 0) {
    const range = location.range;
    if (!Array.isArray(range) || range.length !== 2 || !range.every((edge) => typeof edge === "number" && Number.isFinite(edge))) {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 range \u5FC5\u987B\u4E3A\u4E8C\u5143\u6570\u503C\u533A\u95F4\u3002`);
    }
  }
  return location;
}
function createNormReport(input) {
  const draftId = typeof input.draftId === "string" ? input.draftId.trim() : "";
  if (draftId === "") {
    throw new OfficialWritingError("ow/norm-report-invalid", "\u62A5\u544A\u5FC5\u987B\u7ED1\u5B9A\u8349\u7A3F\uFF08draftId \u4E0D\u80FD\u4E3A\u7A7A\uFF09\u3002");
  }
  if (!Number.isInteger(input.draftRevision) || input.draftRevision < 1) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u62A5\u544A\u7684\u8349\u7A3F\u4FEE\u8BA2\u53F7\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${input.draftRevision}\u3002`);
  }
  if (!Array.isArray(input.issues)) {
    throw new OfficialWritingError("ow/norm-report-invalid", "\u62A5\u544A\u7684 issues \u5FC5\u987B\u662F\u6570\u7EC4\u3002");
  }
  const issues = input.issues.map((issue, index) => {
    if (!issue || typeof issue !== "object") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u5FC5\u987B\u662F\u5BF9\u8C61\u3002`);
    }
    const rule = typeof issue.rule === "string" ? issue.rule.trim() : "";
    if (rule === "") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684\u89C4\u5219 ID \u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
    if (!SEVERITIES.includes(issue.severity)) {
      throw new OfficialWritingError(
        "ow/norm-report-invalid",
        `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 severity \u5FC5\u987B\u662F info/warn/error\uFF0C\u6536\u5230 ${String(issue.severity)}\u3002`
      );
    }
    const message = typeof issue.message === "string" ? issue.message.trim() : "";
    if (message === "") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 message \u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
    if (typeof issue.fixable !== "boolean") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 fixable \u5FC5\u987B\u4E3A\u5E03\u5C14\u503C\u3002`);
    }
    return {
      rule,
      severity: issue.severity,
      message,
      location: requireIssueLocation(issue.location, index),
      fixable: issue.fixable
    };
  });
  const summary = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of issues) {
    if (issue.severity === "error") summary.errors += 1;
    else if (issue.severity === "warn") summary.warnings += 1;
    else summary.infos += 1;
  }
  return { draftId, draftRevision: input.draftRevision, issues, summary };
}

// src/domain/citation.ts
import { randomUUID as randomUUID2 } from "node:crypto";
var CITATION_ID_FIELDS = [
  ["documentId", "\u6587\u6863 ID"],
  ["assetId", "\u8D44\u4EA7 ID"],
  ["revisionId", "\u4FEE\u8BA2 ID"],
  ["chunkId", "\u5757 ID"],
  ["name", "\u6587\u6863\u540D"]
];
function validateCitation(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u5FC5\u987B\u662F\u5BF9\u8C61\u3002");
  }
  const citation = input;
  for (const [field, label] of CITATION_ID_FIELDS) {
    const value = citation[field];
    if (typeof value !== "string" || value.trim() === "") {
      throw new OfficialWritingError("ow/citation-invalid", `\u5F15\u7528\u7684${label}\uFF08${field}\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
  }
  if (typeof citation.excerpt !== "string") {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7684 excerpt \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u3002");
  }
  if (typeof citation.score !== "number" || !Number.isFinite(citation.score) || citation.score < 0) {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7684 score \u5FC5\u987B\u4E3A\u975E\u8D1F\u6709\u9650\u6570\u3002");
  }
  if (citation.location !== void 0 && typeof citation.location !== "string") {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7684 location \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u3002");
  }
  const role = citation.role === "imitate" ? "imitate" : "cite";
  return {
    documentId: citation.documentId,
    assetId: citation.assetId,
    revisionId: citation.revisionId,
    chunkId: citation.chunkId,
    name: citation.name,
    location: citation.location,
    excerpt: citation.excerpt,
    score: citation.score,
    ...role === "imitate" ? { role } : {}
  };
}
function createCitationBinding(input) {
  const citation = validateCitation(input.citation);
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  const draftId = typeof input.draftId === "string" ? input.draftId.trim() : "";
  if (sessionId === "" || draftId === "") {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7ED1\u5B9A\u5FC5\u987B\u643A\u5E26 sessionId \u4E0E draftId\u3002");
  }
  if (!Number.isInteger(input.draftRevision) || input.draftRevision < 1) {
    throw new OfficialWritingError("ow/citation-invalid", `\u5F15\u7528\u7ED1\u5B9A\u7684\u8349\u7A3F\u4FEE\u8BA2\u53F7\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${input.draftRevision}\u3002`);
  }
  return {
    id: input.id ?? `ow-cite-${randomUUID2()}`,
    sessionId,
    draftId,
    draftRevision: input.draftRevision,
    citation,
    boundAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/domain/draft.ts
var CITATION_MARK_RE = /【\s*引用\s*\d*\s*】/g;
function stripCitationMarks(content) {
  return content.split(/\r?\n/).map((line) => line.replace(CITATION_MARK_RE, "").trim()).filter((line) => line !== "").join("\n");
}
function validateDraftContent(content) {
  const normalized = stripCitationMarks(typeof content === "string" ? content : "");
  if (normalized === "") {
    throw new OfficialWritingError("ow/draft-invalid", "\u8349\u7A3F\u6B63\u6587\u4E0D\u80FD\u4E3A\u7A7A\u3002");
  }
  return normalized;
}
function requirePositiveInt(value, label) {
  if (!Number.isInteger(value) || value < 1) {
    throw new OfficialWritingError("ow/draft-invalid", `\u8349\u7A3F${label}\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${value}\u3002`);
  }
  return value;
}
function createDraft(input) {
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sessionId === "") {
    throw new OfficialWritingError("ow/draft-invalid", "\u8349\u7A3F\u5FC5\u987B\u7ED1\u5B9A\u4F1A\u8BDD\uFF08sessionId \u4E0D\u80FD\u4E3A\u7A7A\uFF09\u3002");
  }
  const number = requirePositiveInt(input.number, "\u7A3F\u53F7");
  const revision = requirePositiveInt(input.revision, "\u4FEE\u8BA2\u53F7");
  const content = validateDraftContent(input.content);
  const citations = (input.citations ?? []).map((citation) => validateCitation(citation));
  const id = input.id ?? `ow-draft-${randomUUID3()}`;
  let normReport;
  if (input.normReport !== void 0) {
    normReport = createNormReport({ draftId: id, draftRevision: revision, issues: input.normReport.issues });
  }
  return {
    id,
    sessionId,
    number,
    revision,
    content,
    citations,
    normReport,
    ...input.optimizedFrom === void 0 ? {} : { optimizedFrom: requirePositiveInt(input.optimizedFrom, "\u4F18\u5316\u6765\u6E90\u7A3F\u53F7") },
    createdAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/domain/record.ts
import { randomUUID as randomUUID4 } from "node:crypto";
function createWritingRecord(input) {
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  if (subject === "") {
    throw new OfficialWritingError("ow/record-invalid", "\u516C\u6587\u8BB0\u5F55\u6807\u9898\u4E0D\u80FD\u4E3A\u7A7A\u3002");
  }
  const warnings = (input.warnings ?? []).map((warning) => String(warning));
  if (input.kind === "rewrite") {
    const content = input.rewriteResult?.content ?? "";
    if (typeof content !== "string" || content.trim() === "") {
      throw new OfficialWritingError("ow/record-invalid", "\u6539\u5199\u8BB0\u5F55\u5FC5\u987B\u643A\u5E26\u975E\u7A7A\u6539\u5199\u7ED3\u679C\u3002");
    }
    if (input.checkResult !== void 0) {
      throw new OfficialWritingError("ow/record-invalid", "\u6539\u5199\u8BB0\u5F55\u4E0D\u5F97\u643A\u5E26\u68C0\u67E5\u7ED3\u679C\u3002");
    }
    return {
      id: input.id ?? `ow-rec-${randomUUID4()}`,
      kind: "rewrite",
      subject: subject.slice(0, 200),
      ...input.direction === void 0 ? {} : { direction: input.direction },
      ...input.sourceContent === void 0 || input.sourceContent.trim() === "" ? {} : { sourceContent: input.sourceContent },
      rewriteResult: { content },
      warnings,
      createdAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  if (input.kind !== "check") {
    throw new OfficialWritingError("ow/record-invalid", `\u672A\u77E5\u516C\u6587\u8BB0\u5F55\u7C7B\u578B\uFF1A${String(input.kind)}\u3002`);
  }
  const check = input.checkResult;
  if (check === void 0 || typeof check.review !== "string" || check.review.trim() === "") {
    throw new OfficialWritingError("ow/record-invalid", "\u68C0\u67E5\u8BB0\u5F55\u5FC5\u987B\u643A\u5E26\u975E\u7A7A\u6A21\u578B\u5BA1\u8BFB\u7ED3\u679C\u3002");
  }
  if (!Array.isArray(check.issues) || !check.summary || typeof check.summary.errors !== "number") {
    throw new OfficialWritingError("ow/record-invalid", "\u68C0\u67E5\u8BB0\u5F55\u5FC5\u987B\u643A\u5E26\u5B8C\u6574\u7684\u89C4\u8303\u68C0\u67E5\u7ED3\u679C\uFF08issues + summary\uFF09\u3002");
  }
  return {
    id: input.id ?? `ow-rec-${randomUUID4()}`,
    kind: "check",
    subject: subject.slice(0, 200),
    ...input.docType === void 0 ? {} : { docType: input.docType },
    ...input.sourceContent === void 0 || input.sourceContent.trim() === "" ? {} : { sourceContent: input.sourceContent },
    checkResult: {
      issues: check.issues.map((issue) => ({ ...issue })),
      summary: { ...check.summary },
      ...check.docTypeNotice === void 0 ? {} : { docTypeNotice: check.docTypeNotice },
      review: check.review
    },
    warnings,
    createdAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/services/writing-service.ts
var WritingSessionError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "WritingSessionError";
  }
};
function createWritingSession(input) {
  const resolved = resolveDocType(input.docType);
  if (resolved.status === "unmapped") {
    throw new WritingSessionError("ow/doc-type-unknown", resolved.message);
  }
  const subject = validateSubject(input.subject);
  if (!subject.ok) throw new WritingSessionError(subject.code, subject.message);
  try {
    assertResourceOwner(input.owner);
  } catch (error) {
    const message = error instanceof GovernanceContractError ? `${error.code}: ${error.message}` : String(error);
    throw new WritingSessionError("ow/owner-invalid", `\u6240\u6709\u6743\u8BB0\u5F55\u4E0D\u5408\u6CD5\uFF08${message}\uFF09\u3002`);
  }
  const now = input.now ?? (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: input.id ?? `ow-session-${randomUUID5()}`,
    docType: resolved.spec.key,
    subject: subject.subject,
    // 浅拷贝所有权：契约 readonly 仅编译期，防调用方后续原地修改污染已构造会话。
    owner: { ...input.owner },
    createdAt: now,
    updatedAt: now
  };
}

// src/storage/writing-store.ts
function materialKbIdsOf(source) {
  if (source.materialKbIds !== void 0) {
    return [...new Set(source.materialKbIds.map((id) => id.trim()).filter((id) => id !== ""))];
  }
  const single = (source.materialKbId ?? "").trim();
  return single === "" ? [] : [single];
}
var WritingStore = class {
  constructor(domain) {
    this.domain = domain;
  }
  headsCache;
  // ---- session surface ----------------------------------------------------
  /**
   * Create a writing session. The owner is established SERVER-SIDE from the
   * actor (`organizationId`/`principalId`, `personal` scope) — a caller cannot
   * mint or forge one. docType resolution and subject validation are the
   * OW-04 domain rules (`createWritingSession`); their `WritingSessionError`s
   * propagate unchanged (same plugin error surface since issue-004).
   */
  async createSession(actor, input) {
    this.requireActor(actor);
    const owner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: "personal"
    };
    const session = createWritingSession({ docType: input.docType, subject: input.subject, owner });
    const record = { ...session };
    await this.assertKeyFree(this.sessions(), sessionKey(session.id), "\u4F1A\u8BDD ID \u51B2\u7A81\u3002");
    await this.sessions().put(sessionKey(session.id), record);
    return this.toSessionDto(record);
  }
  /** Read one session; missing/archived → `ow/session-not-found` (existence never crosses organizations). */
  async getSession(actor, sessionId) {
    this.requireActor(actor);
    const record = this.requireActiveSession(sessionId);
    this.assertCanAccess(actor, record.owner);
    return this.toSessionDto(record);
  }
  /**
   * List the actor's visible sessions (own `personal` records inside its
   * organization). A visibility predicate FILTERS, never throws — records the
   * actor cannot access drop out instead of failing the enumeration.
   * Archived sessions (deletion = archive stamp) drop out of listings too.
   */
  async listSessions(actor) {
    this.requireActor(actor);
    const sessions = [];
    for (const [, record] of this.sessions().entries()) {
      if (record.archivedAt !== void 0) continue;
      if (!this.canAccess(actor, record.owner)) continue;
      sessions.push(this.toSessionDto(record));
    }
    return sessions.sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? -1 : 1);
  }
  /**
   * Delete = archive (2026-10-27): stamp `archivedAt` on the session record and
   * keep every outline/draft/citation record on the medium (history stays
   * auditable; nothing is physically removed). Missing/already-archived and
   * cross-principal access are the loud `ow/session-not-found` /
   * `ow/unauthorized` surfaces; archived sessions are masked from reads, so the
   * archive stamp is written at most once per session.
   */
  async archiveSession(actor, sessionId) {
    this.requireActor(actor);
    const key = sessionKey(sessionId);
    const record = this.sessions().get(key);
    if (record === void 0 || record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    await this.sessions().put(key, { ...record, archivedAt: this.now() });
  }
  // ---- outline surface ----------------------------------------------------
  /**
   * Store the session's outline. SINGLE-COPY semantics (2026-10-27): saving a
   * new outline first archives the session's previous active outline records
   * (stamp on the medium — history stays auditable), so a session holds at most
   * one active outline and the UI always edits/saves the latest one.
   */
  async createOutline(actor, sessionId, sections) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const archivedAt = this.now();
    for (const [key, record2] of this.outlines().entries()) {
      if (record2.sessionId === session.id && record2.archivedAt === void 0) {
        await this.outlines().put(key, { ...record2, archivedAt });
      }
    }
    const outline = createOutline({ sessionId: session.id, sections });
    const record = this.toOutlineRecord(outline, session.owner, this.now());
    await this.assertKeyFree(this.outlines(), outlineKey(outline.id), "\u63D0\u7EB2 ID \u51B2\u7A81\u3002");
    await this.outlines().put(outlineKey(outline.id), record);
    return this.toOutlineDto(record);
  }
  /** Read one active outline; missing/archived → `ow/outline-not-found` (ownership resolves through the record's own owner). */
  async getOutline(actor, outlineId) {
    this.requireActor(actor);
    const record = this.requireRecord(this.outlines(), outlineKey(outlineId), "ow/outline-not-found", "\u63D0\u7EB2\u4E0D\u5B58\u5728\u3002");
    if (record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/outline-not-found", "\u63D0\u7EB2\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    return this.toOutlineDto(record);
  }
  /** List the ACTIVE outlines of one accessible session (single-copy: 0 or 1 record), in stable id order. */
  async listOutlines(actor, sessionId) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const outlines = [];
    for (const [, record] of this.outlines().entries()) {
      if (record.sessionId !== session.id || record.archivedAt !== void 0) continue;
      outlines.push(this.toOutlineDto(record));
    }
    return outlines.sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  }
  // ---- draft surface ------------------------------------------------------
  /** Store the first revision (number = session 稿号头 + 1, revision = 1) and bind it as the session's current draft. */
  async createDraft(actor, sessionId, payload) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const number = this.nextDraftNumber(session.id);
    const draft = createDraft({ sessionId: session.id, number, revision: 1, ...payload });
    const record = this.toDraftRecord(draft, session.owner);
    await this.assertDraftRevisionFree(draft.id, draft.revision);
    await this.drafts().put(draftKey(draft.id, draft.revision), record);
    await this.writeBindings(record, payload.citations ?? []);
    await this.bindCurrentDraft(session.id, draft.id);
    this.touchHead(record);
    return draft;
  }
  /**
   * Append the next revision of an existing draft. Optimistic concurrency: the
   * caller states the revision it based on (`expectedRevision`); a stale value
   * rejects with `ow/revision-conflict` — the new revision is NEVER written
   * over an existing one (`ow/revision-exists` backstop) and the revision
   * number is always server-computed (head + 1).
   */
  async appendDraftRevision(actor, draftId, expectedRevision, payload) {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.latestRevision) {
      throw new OfficialWritingError("ow/revision-conflict", `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u524D\u8FDB\uFF1A\u5F53\u524D ${head.latestRevision}\uFF0C\u8C03\u7528\u65B9\u57FA\u7EBF ${String(expectedRevision)}\u3002`, {
        currentRevision: head.latestRevision,
        expectedRevision
      });
    }
    const revision = head.latestRevision + 1;
    const draft = createDraft({
      id: draftId,
      sessionId: head.sessionId,
      number: head.number,
      revision,
      ...payload,
      // 优化来源稿号是草稿（稿号）的固有属性：新修订沿用头修订的值，不让人工
      // 编辑修订丢失来源展示（2026-11-16）。
      ...payload.optimizedFrom === void 0 && head.optimizedFrom !== void 0 ? { optimizedFrom: head.optimizedFrom } : {}
    });
    const record = this.toDraftRecord(draft, head.owner);
    await this.assertDraftRevisionFree(draftId, revision);
    await this.drafts().put(draftKey(draftId, revision), record);
    await this.writeBindings(record, payload.citations ?? []);
    await this.bindCurrentDraft(head.sessionId, draftId);
    this.touchHead(record);
    return draft;
  }
  /** Read one revision of a draft (default: the head). */
  async getDraft(actor, draftId, revision) {
    this.requireActor(actor);
    const resolved = revision ?? this.requireHead(draftId).latestRevision;
    const record = this.requireRecord(this.drafts(), draftKey(draftId, resolved), "ow/draft-not-found", "\u8349\u7A3F\u4FEE\u8BA2\u4E0D\u5B58\u5728\u3002");
    this.assertCanAccess(actor, record.owner);
    return this.toDraftDto(record);
  }
  /** List the head revision of every draft in one accessible session, by 稿号. */
  async listDrafts(actor, sessionId) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const drafts = [];
    for (const head of this.draftHeads().values()) {
      if (head.sessionId !== session.id) continue;
      const record = this.drafts().get(draftKey(head.draftId, head.latestRevision));
      if (record) drafts.push(this.toDraftDto(record));
    }
    return drafts.sort((a, b) => a.number - b.number);
  }
  /** List EVERY revision of one draft (append-only history, by revision). */
  async listDraftRevisions(actor, draftId) {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    const drafts = [];
    for (const [, record] of this.drafts().entries()) {
      if (record.id !== draftId) continue;
      drafts.push(this.toDraftDto(record));
    }
    return drafts.sort((a, b) => a.revision - b.revision);
  }
  // ---- citation binding surface --------------------------------------------
  /** List the citation bindings of one draft across all its revisions, oldest first. */
  async listCitations(actor, draftId) {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    const bindings = [];
    for (const [, record] of this.citations().entries()) {
      if (record.draftId !== draftId) continue;
      bindings.push(this.toBindingDto(record));
    }
    return bindings.sort((a, b) => a.boundAt === b.boundAt ? a.id.localeCompare(b.id) : a.boundAt < b.boundAt ? -1 : 1);
  }
  // ---- binding consistency -------------------------------------------------
  /**
   * Verify the session→outline→draft binding consistency (issue AC:
   * 「可查、可校验一致性，sessionId 外键式约束」). Checks: the session's
   * `currentDraftId` (when set) points at an existing draft of THIS session;
   * draft 稿号 stay unique per session; every citation binding addressed at a
   * session draft points at an EXISTING revision of it and carries the same
   * session id. Broken structure throws `ow/binding-invalid`.
   */
  async checkSessionBinding(actor, sessionId) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const sessionDrafts = /* @__PURE__ */ new Map();
    const numbers = /* @__PURE__ */ new Set();
    for (const head of this.draftHeads().values()) {
      if (head.sessionId !== sessionId) continue;
      if (numbers.has(head.number)) {
        throw new OfficialWritingError("ow/binding-invalid", `\u4F1A\u8BDD\u5185\u7A3F\u53F7\u91CD\u590D\uFF1A${head.number}\uFF08\u8349\u7A3F ${head.draftId}\uFF09\u3002`);
      }
      numbers.add(head.number);
      sessionDrafts.set(head.draftId, head);
    }
    if (session.currentDraftId !== void 0 && !sessionDrafts.has(session.currentDraftId)) {
      throw new OfficialWritingError("ow/binding-invalid", `\u4F1A\u8BDD\u5F53\u524D\u8349\u7A3F\u6307\u9488\u5931\u6548\uFF1A${session.currentDraftId}\u3002`, {
        currentDraftId: session.currentDraftId
      });
    }
    let citationCount = 0;
    for (const [, record] of this.citations().entries()) {
      if (record.sessionId !== sessionId) continue;
      citationCount += 1;
      const head = sessionDrafts.get(record.draftId);
      if (!head) {
        throw new OfficialWritingError("ow/binding-invalid", `\u5F15\u7528\u7ED1\u5B9A\u6307\u5411\u975E\u672C\u4F1A\u8BDD\u8349\u7A3F\uFF1A${record.draftId}\u3002`, { bindingId: record.id });
      }
      if (this.drafts().get(draftKey(record.draftId, record.draftRevision)) === void 0) {
        throw new OfficialWritingError("ow/binding-invalid", `\u5F15\u7528\u7ED1\u5B9A\u6307\u5411\u4E0D\u5B58\u5728\u7684\u4FEE\u8BA2\uFF1A${record.draftId}@r${record.draftRevision}\u3002`, {
          bindingId: record.id
        });
      }
    }
    let outlineCount = 0;
    for (const [, record] of this.outlines().entries()) {
      if (record.sessionId !== sessionId || record.archivedAt !== void 0) continue;
      outlineCount += 1;
    }
    return {
      sessionId: session.id,
      outlineCount,
      draftCount: sessionDrafts.size,
      citationCount,
      currentDraftId: session.currentDraftId
    };
  }
  // ---- record surface (公文记录, 2026-10-27 第四轮需求④) --------------------
  /** Persist one page-channel record (rewrite/check result). Owner derives SERVER-SIDE from the actor. */
  async createRecord(actor, input) {
    this.requireActor(actor);
    const record = createWritingRecord({ ...input, id: void 0, now: void 0 });
    const recordRecord = {
      id: record.id,
      kind: record.kind,
      subject: record.subject,
      ...record.docType === void 0 ? {} : { docType: record.docType },
      ...record.direction === void 0 ? {} : { direction: record.direction },
      ...record.rewriteResult === void 0 ? {} : { rewriteResult: { content: record.rewriteResult.content } },
      ...record.sourceContent === void 0 ? {} : { sourceContent: record.sourceContent },
      ...record.checkResult === void 0 ? {} : {
        checkResult: {
          issues: record.checkResult.issues.map((issue) => ({ ...issue })),
          summary: { ...record.checkResult.summary },
          ...record.checkResult.docTypeNotice === void 0 ? {} : { docTypeNotice: record.checkResult.docTypeNotice },
          review: record.checkResult.review
        }
      },
      warnings: [...record.warnings],
      owner: {
        organizationId: actor.organizationId,
        ownerPrincipalId: actor.principalId,
        scope: "personal"
      },
      createdAt: record.createdAt
    };
    await this.assertKeyFree(this.records(), recordKey(record.id), "\u516C\u6587\u8BB0\u5F55 ID \u51B2\u7A81\u3002");
    await this.records().put(recordKey(record.id), recordRecord);
    return recordRecord;
  }
  /** List the actor's own page-channel records, newest first (summary projection without result payloads). */
  async listRecords(actor) {
    this.requireActor(actor);
    const records = [];
    for (const [, record] of this.records().entries()) {
      if (record.archivedAt !== void 0) continue;
      if (!this.canAccess(actor, record.owner)) continue;
      records.push(record);
    }
    return records.sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? 1 : -1).map((record) => this.toRecordSummary(record));
  }
  /**
   * Delete = archive (2026-10-27 第九轮需求⑧): stamp `archivedAt` on the record
   * (nothing is physically removed; history stays auditable). Missing or
   * already-archived → `ow/record-not-found`; cross-principal → `ow/unauthorized`.
   */
  async archiveRecord(actor, recordId) {
    this.requireActor(actor);
    const key = recordKey(recordId);
    const record = this.records().get(key);
    if (record === void 0 || record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    await this.records().put(key, { ...record, archivedAt: this.now() });
  }
  /**
   * In-place record update (2026-10-27 第十轮需求④)：在原记录上重跑改写/检查时，
   * 用新结果整体替换该记录的结果字段（id/owner/createdAt 保持不变——同一份历史
   * 记录被修改而非另立新条目）。记录缺失/已归档或 kind 不符 → `ow/record-not-found`；
   * 跨主体 → `ow/unauthorized`。
   */
  async updateRecord(actor, recordId, kind, patch) {
    this.requireActor(actor);
    const key = recordKey(recordId);
    const record = this.records().get(key);
    if (record === void 0 || record.archivedAt !== void 0 || record.kind !== kind) {
      throw new OfficialWritingError("ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    const updated = {
      ...record,
      subject: patch.subject,
      sourceContent: patch.sourceContent,
      warnings: [...patch.warnings],
      ...kind === "rewrite" ? { direction: patch.direction ?? record.direction } : { docType: patch.docType ?? record.docType },
      ...patch.rewriteResult === void 0 ? {} : { rewriteResult: patch.rewriteResult },
      ...patch.checkResult === void 0 ? {} : { checkResult: patch.checkResult }
    };
    const parsed = writingRecordSchema.parse(updated);
    await this.records().put(key, parsed);
    return parsed;
  }
  /** Read one record (full result payload); missing → `ow/record-not-found`, cross-principal → `ow/unauthorized`. */
  async getRecord(actor, recordId) {
    this.requireActor(actor);
    const record = this.requireRecord(this.records(), recordKey(recordId), "ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    if (record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    return record;
  }
  toRecordSummary(record) {
    return {
      id: record.id,
      kind: record.kind,
      subject: record.subject,
      ...record.docType === void 0 ? {} : { docType: record.docType },
      ...record.direction === void 0 ? {} : { direction: record.direction },
      createdAt: record.createdAt
    };
  }
  // ---- page input snapshot surface（2026-11-02 第九轮：用户输入实时保存）--------
  /**
   * 读页面输入快照。`sessionId` 缺省读「空白页」快照（按组织 + 主体隔离）。
   * 未保存过是常态而非错误——返回 `undefined`，页面按全新空白模板呈现。
   * 会话快照会先校验会话可访问（跨组织/跨主体 loud 拒绝），避免用别人的键
   * 读出内容；空白页快照只按服务端派生的属主过滤。
   */
  async getInputs(actor, sessionId) {
    this.requireActor(actor);
    if (sessionId !== void 0) await this.requireSession(actor, sessionId);
    const record = this.inputs().get(this.inputSnapshotKey(actor, sessionId));
    if (record === void 0) return void 0;
    this.assertCanAccess(actor, record.owner);
    return this.toInputSnapshotView(record);
  }
  /**
   * 写页面输入快照（覆盖式；同一键只有一份「最新编辑态」，不做修订）。
   * 属主由 actor 服务端派生，调用方无法伪造或指定他人快照。
   */
  async saveInputs(actor, sessionId, snapshot) {
    this.requireActor(actor);
    if (sessionId !== void 0) await this.requireSession(actor, sessionId);
    const key = this.inputSnapshotKey(actor, sessionId);
    const owner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: "personal"
    };
    const record = sessionInputRecordSchema.parse({
      id: key,
      ...sessionId === void 0 ? {} : { sessionId },
      docType: snapshot.docType,
      subject: snapshot.subject,
      outlineEditing: snapshot.outlineEditing,
      sections: snapshot.sections.map((section) => ({ title: section.title, points: section.points })),
      materialInstruction: snapshot.materialInstruction,
      ...snapshot.subjectDetail === void 0 ? {} : { subjectDetail: snapshot.subjectDetail },
      ...snapshot.imitateInstruction === void 0 ? {} : { imitateInstruction: snapshot.imitateInstruction },
      selectedMaterials: snapshot.selectedMaterials.map((citation) => ({ ...citation })),
      materialSource: snapshot.materialSource,
      materialKbId: materialKbIdsOf(snapshot)[0] ?? "",
      materialKbIds: materialKbIdsOf(snapshot),
      materialQuery: snapshot.materialQuery,
      optimizeDirection: snapshot.optimizeDirection,
      ...snapshot.thinking === true ? { thinking: true } : {},
      owner,
      updatedAt: this.now()
    });
    await this.inputs().put(key, record);
    return this.toInputSnapshotView(record);
  }
  // ---- model generation task surface（2026-11-02 第十轮：生成中切换/退出不丢结果）----
  /**
   * 创建一条「生成中」任务。任务事实（状态/输入快照/结果回执）落 `tasks` 表，
   * 页面关闭或刷新后仍可经 `tasks.list`/`tasks.get` 恢复；模型结果本身仍写入
   * 既有对象（草稿修订 / `records`），本表不存第二份结果正文。
   *
   * 属主服务端派生；引用写作会话的任务先校验会话可访问（跨组织/跨主体 loud 拒绝）。
   */
  async createTask(actor, input) {
    this.requireActor(actor);
    if (input.sessionId !== void 0) await this.requireSession(actor, input.sessionId);
    const owner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: "personal"
    };
    const now = this.now();
    const id = `owtask-${randomUUID6()}`;
    const record = writingTaskRecordSchema.parse({
      id,
      kind: input.kind,
      status: "running",
      label: input.label,
      ...input.sessionId === void 0 ? {} : { sessionId: input.sessionId },
      ...input.outlineId === void 0 ? {} : { outlineId: input.outlineId },
      ...input.citations === void 0 ? {} : { citations: input.citations.map((citation) => ({ ...citation })) },
      ...input.materialInstruction === void 0 ? {} : { materialInstruction: input.materialInstruction },
      ...input.subjectDetail === void 0 ? {} : { subjectDetail: input.subjectDetail },
      ...input.imitateInstruction === void 0 ? {} : { imitateInstruction: input.imitateInstruction },
      ...input.draftId === void 0 ? {} : { draftId: input.draftId },
      ...input.expectedRevision === void 0 ? {} : { expectedRevision: input.expectedRevision },
      ...input.direction === void 0 ? {} : { direction: input.direction },
      ...input.sourceText === void 0 ? {} : { sourceText: input.sourceText },
      ...input.sourceWarnings === void 0 ? {} : { sourceWarnings: [...input.sourceWarnings] },
      ...input.docType === void 0 ? {} : { docType: input.docType },
      ...input.recordId === void 0 ? {} : { recordId: input.recordId },
      ...input.thinking === true ? { thinking: true } : {},
      owner,
      createdAt: now,
      updatedAt: now
    });
    await this.tasks().put(taskKey(id), record);
    return this.toTaskView(record);
  }
  /** 读任务；不存在 → `ow/task-not-found`，跨组织/跨主体 → `ow/unauthorized`（不泄漏存在性）。 */
  async getTask(actor, taskId) {
    this.requireActor(actor);
    const record = this.tasks().get(taskKey(taskId));
    if (record === void 0) throw new OfficialWritingError("ow/task-not-found", "\u751F\u6210\u4EFB\u52A1\u4E0D\u5B58\u5728\u3002");
    this.assertCanAccess(actor, record.owner);
    return this.toTaskView(record);
  }
  /**
   * 列出可见任务（新→旧，上限 50）。可见性谓词 FILTER 而非抛错——列表不因他人
   * 或跨组织的任务存在而失败，也不会回传不可访问任务的任何字段。
   */
  async listTasks(actor) {
    this.requireActor(actor);
    const tasks = [];
    for (const [, record] of this.tasks().entries()) {
      if (!this.canAccess(actor, record.owner)) continue;
      tasks.push(record);
    }
    return tasks.sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? 1 : -1).slice(0, 50).map((record) => this.toTaskView(record));
  }
  /** 任务成功收尾：写入结果回执（recordId 或 draftId+revision），状态置 succeeded。 */
  async markTaskSucceeded(actor, taskId, result) {
    return this.patchTask(actor, taskId, (record) => ({
      ...record,
      status: "succeeded",
      ...result.recordId === void 0 ? {} : { resultRecordId: result.recordId },
      ...result.draftId === void 0 ? {} : { resultDraftId: result.draftId },
      ...result.revision === void 0 ? {} : { resultRevision: result.revision },
      finishedAt: this.now()
    }));
  }
  /**
   * 任务失败收尾：保留全部输入（快照仍在记录上）与错误码/文案，页面据此标红并
   * 提供「一键重试」——失败不删除任务，也不清空用户已填内容。
   */
  async markTaskFailed(actor, taskId, code, message) {
    return this.patchTask(actor, taskId, (record) => ({
      ...record,
      status: "failed",
      errorCode: code.slice(0, 128) || "ow/failed",
      errorMessage: message.slice(0, 2e3) || "\u751F\u6210\u5931\u8D25\u3002",
      finishedAt: this.now()
    }));
  }
  /** 任务取消收尾（用户点「停止」）：输入保留，可重新发起。 */
  async markTaskCancelled(actor, taskId) {
    return this.patchTask(actor, taskId, (record) => ({ ...record, status: "cancelled", finishedAt: this.now() }));
  }
  async patchTask(actor, taskId, patch) {
    this.requireActor(actor);
    const record = this.tasks().get(taskKey(taskId));
    if (record === void 0) throw new OfficialWritingError("ow/task-not-found", "\u751F\u6210\u4EFB\u52A1\u4E0D\u5B58\u5728\u3002");
    this.assertCanAccess(actor, record.owner);
    const next = writingTaskRecordSchema.parse({ ...patch(record), updatedAt: this.now() });
    await this.tasks().put(taskKey(taskId), next);
    return this.toTaskView(next);
  }
  toTaskView(record) {
    return {
      id: record.id,
      kind: record.kind,
      status: record.status,
      label: record.label,
      ...record.sessionId === void 0 ? {} : { sessionId: record.sessionId },
      ...record.outlineId === void 0 ? {} : { outlineId: record.outlineId },
      ...record.citations === void 0 ? {} : { citations: record.citations },
      ...record.materialInstruction === void 0 ? {} : { materialInstruction: record.materialInstruction },
      ...record.subjectDetail === void 0 ? {} : { subjectDetail: record.subjectDetail },
      ...record.imitateInstruction === void 0 ? {} : { imitateInstruction: record.imitateInstruction },
      ...record.draftId === void 0 ? {} : { draftId: record.draftId },
      ...record.expectedRevision === void 0 ? {} : { expectedRevision: record.expectedRevision },
      ...record.direction === void 0 ? {} : { direction: record.direction },
      ...record.sourceText === void 0 ? {} : { sourceText: record.sourceText },
      ...record.sourceWarnings === void 0 ? {} : { sourceWarnings: record.sourceWarnings },
      ...record.docType === void 0 ? {} : { docType: record.docType },
      ...record.recordId === void 0 ? {} : { recordId: record.recordId },
      ...record.thinking === true ? { thinking: true } : {},
      ...record.resultRecordId === void 0 ? {} : { resultRecordId: record.resultRecordId },
      ...record.resultDraftId === void 0 ? {} : { resultDraftId: record.resultDraftId },
      ...record.resultRevision === void 0 ? {} : { resultRevision: record.resultRevision },
      ...record.errorCode === void 0 ? {} : { errorCode: record.errorCode },
      ...record.errorMessage === void 0 ? {} : { errorMessage: record.errorMessage },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...record.finishedAt === void 0 ? {} : { finishedAt: record.finishedAt }
    };
  }
  // ---- internals -----------------------------------------------------------
  sessions() {
    return this.domain.table("sessions");
  }
  outlines() {
    return this.domain.table("outlines");
  }
  drafts() {
    return this.domain.table("drafts");
  }
  citations() {
    return this.domain.table("citations");
  }
  records() {
    return this.domain.table("records");
  }
  inputs() {
    return this.domain.table("inputs");
  }
  tasks() {
    return this.domain.table("tasks");
  }
  /** 快照键：会话快照按会话 id；空白页按组织 + 主体（服务端派生，不接受调用方键）。 */
  inputSnapshotKey(actor, sessionId) {
    return sessionId === void 0 ? blankInputKey(actor.organizationId, actor.principalId) : inputKey(sessionId);
  }
  /**
   * 单人模式 owner 锚点（母方案 §5 存量兼容，knowledge 同款推导）：从存量
   * 会话记录确定性推导——已有多条记录取最常见 owner（governed 时期数据沿用
   * 现存值）；空库（首次 single-user 启动）取固定 `local-owner`/`local`。
   * 免持久化：同 Profile 下记录集不变则推导结果确定。
   */
  singleUserAnchor() {
    const counts = /* @__PURE__ */ new Map();
    for (const [, record] of this.sessions().entries()) {
      const key = `${record.owner.organizationId}\0${record.owner.ownerPrincipalId}`;
      const current = counts.get(key) ?? { organizationId: record.owner.organizationId, principalId: record.owner.ownerPrincipalId, count: 0 };
      current.count += 1;
      counts.set(key, current);
    }
    let best;
    for (const candidate of counts.values()) {
      if (best === void 0 || candidate.count > best.count) best = candidate;
    }
    return best ? { organizationId: best.organizationId, principalId: best.principalId } : { organizationId: SINGLE_USER_ORGANIZATION_ID, principalId: SINGLE_USER_PRINCIPAL_ID };
  }
  now() {
    return (/* @__PURE__ */ new Date()).toISOString();
  }
  /** Structural actor guard: a forged client/model context fails loud (governance code). */
  requireActor(actor) {
    assertActorContext(actor);
  }
  /** Organization / principal isolation (FILTER variant for enumerations). */
  canAccess(actor, owner) {
    if (actor.organizationId !== owner.organizationId) return false;
    if (owner.scope === "personal" && actor.principalId !== owner.ownerPrincipalId) return false;
    return true;
  }
  /** Organization / principal isolation (LOUD variant for direct access). */
  assertCanAccess(actor, owner) {
    if (actor.organizationId !== owner.organizationId) {
      throw new OfficialWritingError("ow/unauthorized", "\u8DE8\u7EC4\u7EC7\u8BBF\u95EE\u88AB\u62D2\u7EDD\u3002", { requiredOrganizationId: owner.organizationId });
    }
    if (owner.scope === "personal" && actor.principalId !== owner.ownerPrincipalId) {
      throw new OfficialWritingError("ow/unauthorized", "\u8BE5\u5BF9\u8C61\u4E3A\u4E2A\u4EBA\u8303\u56F4\uFF0C\u4EC5\u5C5E\u4E3B\u4E3B\u4F53\u53EF\u8BBF\u95EE\u3002");
    }
  }
  requireRecord(table, key, code, message) {
    const record = table.get(key);
    if (record === void 0) throw new OfficialWritingError(code, message);
    return record;
  }
  async requireSession(actor, sessionId) {
    const record = this.requireActiveSession(sessionId);
    this.assertCanAccess(actor, record.owner);
    return record;
  }
  /** Session record by key; missing or ARCHIVED → `ow/session-not-found` (archived sessions are masked, not served). */
  requireActiveSession(sessionId) {
    const record = this.requireRecord(this.sessions(), sessionKey(sessionId), "ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    if (record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    }
    return record;
  }
  requireHead(draftId) {
    const head = this.draftHeads().get(draftId);
    if (!head) throw new OfficialWritingError("ow/draft-not-found", "\u8349\u7A3F\u4E0D\u5B58\u5728\u3002");
    return head;
  }
  /** Append-only defense: a revision key, once written, can never be written again. */
  async assertDraftRevisionFree(draftId, revision) {
    if (this.drafts().get(draftKey(draftId, revision)) !== void 0) {
      throw new OfficialWritingError("ow/revision-exists", `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u5B58\u5728\uFF0C\u53EA\u8FFD\u52A0\u4E0D\u6539\u5199\uFF1A${draftId}@r${revision}\u3002`, {
        draftId,
        revision
      });
    }
  }
  async assertKeyFree(table, key, message) {
    if (table.get(key) !== void 0) throw new OfficialWritingError("ow/id-exists", message);
  }
  nextDraftNumber(sessionId) {
    let max = 0;
    for (const head of this.draftHeads().values()) {
      if (head.sessionId === sessionId && head.number > max) max = head.number;
    }
    return max + 1;
  }
  draftHeads() {
    if (!this.headsCache) {
      const heads = /* @__PURE__ */ new Map();
      for (const [, record] of this.drafts().entries()) {
        const head = heads.get(record.id);
        if (!head || record.revision > head.latestRevision) {
          heads.set(record.id, {
            draftId: record.id,
            sessionId: record.sessionId,
            number: record.number,
            latestRevision: record.revision,
            owner: record.owner,
            ...record.optimizedFrom === void 0 ? {} : { optimizedFrom: record.optimizedFrom }
          });
        }
      }
      this.headsCache = heads;
    }
    return this.headsCache;
  }
  touchHead(record) {
    this.draftHeads().set(record.id, {
      draftId: record.id,
      sessionId: record.sessionId,
      number: record.number,
      latestRevision: record.revision,
      owner: record.owner,
      ...record.optimizedFrom === void 0 ? {} : { optimizedFrom: record.optimizedFrom }
    });
  }
  /** Materialize one CitationBinding per citation entering a draft revision (append-only). */
  async writeBindings(record, citations) {
    for (const citation of citations) {
      const binding = createCitationBinding({
        sessionId: record.sessionId,
        draftId: record.id,
        draftRevision: record.revision,
        citation,
        now: record.createdAt
      });
      await this.assertKeyFree(this.citations(), citationKey(binding.id), "\u5F15\u7528\u7ED1\u5B9A ID \u51B2\u7A81\u3002");
      const bindingRecord = { ...binding, owner: { ...record.owner } };
      await this.citations().put(citationKey(binding.id), bindingRecord);
    }
  }
  /** Bind a draft as the session's current draft (metadata pointer rewrite; docType/subject/owner immutable). */
  async bindCurrentDraft(sessionId, draftId) {
    const record = this.requireRecord(this.sessions(), sessionKey(sessionId), "ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    const updated = { ...record, currentDraftId: draftId, updatedAt: this.now() };
    await this.sessions().put(sessionKey(sessionId), updated);
  }
  toDraftRecord(draft, owner) {
    return {
      id: draft.id,
      sessionId: draft.sessionId,
      number: draft.number,
      revision: draft.revision,
      content: draft.content,
      citations: draft.citations.map((citation) => ({ ...citation })),
      normReport: draft.normReport ? this.toNormReportRecord(draft.normReport) : void 0,
      ...draft.optimizedFrom === void 0 ? {} : { optimizedFrom: draft.optimizedFrom },
      owner: { ...owner },
      createdAt: draft.createdAt
    };
  }
  toOutlineRecord(outline, owner, createdAt) {
    return {
      id: outline.id,
      sessionId: outline.sessionId,
      revision: outline.revision,
      sections: outline.sections.map((section) => ({ title: section.title, points: [...section.points] })),
      owner: { ...owner },
      createdAt
    };
  }
  toNormReportRecord(report) {
    return {
      draftId: report.draftId,
      draftRevision: report.draftRevision,
      issues: report.issues.map((issue) => ({
        rule: issue.rule,
        severity: issue.severity,
        message: issue.message,
        location: issue.location ? {
          blockId: issue.location.blockId,
          paragraph: issue.location.paragraph,
          range: issue.location.range ? [issue.location.range[0], issue.location.range[1]] : void 0
        } : void 0,
        fixable: issue.fixable
      })),
      summary: { ...report.summary }
    };
  }
  toSessionDto(record) {
    return { ...record, owner: { ...record.owner } };
  }
  toInputSnapshotView(record) {
    return {
      ...record.sessionId === void 0 ? {} : { sessionId: record.sessionId },
      docType: record.docType,
      subject: record.subject,
      outlineEditing: record.outlineEditing,
      sections: record.sections.map((section) => ({ title: section.title, points: section.points })),
      materialInstruction: record.materialInstruction,
      ...record.subjectDetail === void 0 ? {} : { subjectDetail: record.subjectDetail },
      ...record.imitateInstruction === void 0 ? {} : { imitateInstruction: record.imitateInstruction },
      selectedMaterials: record.selectedMaterials.map((citation) => ({ ...citation })),
      materialSource: record.materialSource,
      materialKbId: record.materialKbId,
      materialKbIds: materialKbIdsOf(record),
      materialQuery: record.materialQuery,
      optimizeDirection: record.optimizeDirection,
      ...record.thinking === true ? { thinking: true } : {},
      updatedAt: record.updatedAt
    };
  }
  toOutlineDto(record) {
    return {
      id: record.id,
      sessionId: record.sessionId,
      revision: record.revision,
      sections: record.sections.map((section) => ({ title: section.title, points: [...section.points] }))
    };
  }
  toDraftDto(record) {
    const dto = {
      id: record.id,
      sessionId: record.sessionId,
      number: record.number,
      revision: record.revision,
      // 2026-11-16：读取投影剥离引用标记——存量修订（写入层规范化前落库的）在
      // 展示/复制/人工编辑/导出全部读到无标记正文；存储保持只增不改。
      content: stripCitationMarks(record.content),
      citations: record.citations.map((citation) => ({ ...citation })),
      normReport: record.normReport ? this.toNormReportDto(record.normReport) : void 0,
      createdAt: record.createdAt
    };
    return record.optimizedFrom === void 0 ? dto : { ...dto, optimizedFrom: record.optimizedFrom };
  }
  toNormReportDto(report) {
    return {
      draftId: report.draftId,
      draftRevision: report.draftRevision,
      issues: report.issues.map((issue) => ({
        rule: issue.rule,
        severity: issue.severity,
        message: issue.message,
        location: issue.location ? { blockId: issue.location.blockId, paragraph: issue.location.paragraph, range: issue.location.range ? [...issue.location.range] : void 0 } : void 0,
        fixable: issue.fixable
      })),
      summary: { ...report.summary }
    };
  }
  toBindingDto(record) {
    return {
      id: record.id,
      sessionId: record.sessionId,
      draftId: record.draftId,
      draftRevision: record.draftRevision,
      citation: { ...record.citation },
      boundAt: record.boundAt
    };
  }
};

// src/storage/index.ts
async function openOfficialWritingDomain(ctx) {
  const domain = await ctx.storageDomain.open(officialWritingDomainSpec);
  ctx.effect(
    () => () => {
      void domain.close();
    },
    "workdshOfficialWriting.domainClose"
  );
  return domain;
}
export {
  OfficialWritingError,
  WritingStore,
  blankInputKey,
  citationBindingRecordSchema,
  citationKey,
  draftKey,
  draftRecordSchema,
  inputKey,
  inputSectionDraftSchema,
  officialWritingDomainSpec,
  openOfficialWritingDomain,
  outlineKey,
  outlineRecordSchema,
  recordKey,
  sessionInputRecordSchema,
  sessionKey,
  taskKey,
  writingRecordSchema,
  writingSessionRecordSchema,
  writingTaskRecordSchema
};
