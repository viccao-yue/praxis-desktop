/**
 * Official-writing Host 插件入口（OW-10，方案 §6/§9）。
 *
 * 装配（官方 Loader/Profile/Cordis，见 cordis.patch.yml）：
 * - `OfficialWritingService`：唯一业务服务（存储域 `workdsh_official_writing`）；
 * - 工具 scope：`registerOwTools` 把 7 个 Agent 工具挂上官方 `tools`（OW-06～09 交付，
 *   此处只做装配，不另建执行器）；
 * - 页面桥 scope：`registerOfficialWritingConnection` 把 `/api/workdsh-official-writing`
 *   挂上官方 `connection.fetch` 精确路由，供 Web Client 面板调用——与工具共用同一
 *   业务服务，无第二套状态真源。
 *
 * 交付形态为 `dsh web`（浏览器内官方 Host + Client）：不建 `src/mcp/`、不声明 MCP
 * server、不对外暴露 MCP 端点；无外部进程（无 spawn/execFile/child_process）。
 */
import type { Context } from "@deepseek-ai/cordis";
import type { ConnectionRpcResult, HostConnectionHandle } from "@deepseek-ai/dsh-client-connection";
import type { ActorContext, IdentityService } from "workdsh-contracts";
import type { KnowledgeService } from "workdsh-contracts/knowledge";
import type { LibraryService } from "workdsh-contracts/library";
import type { OfficeContentService } from "workdsh-contracts/office";
import type { KbCitation, OutlineSection } from "workdsh-contracts/official-writing";
import { OfficialWritingError } from "./domain/errors.js";
import { decodeCanonicalBase64, DOCX_MAX_BYTES } from "./services/doc-text.js";
import {
  OfficialWritingService,
  type WritingAgentDefaultModel,
  type WritingCollaborators,
  type WritingLlmRuntime,
} from "./services/official-writing-service.js";
import { registerOwTools, OW_TOOL_NAMES } from "./tools/ow-tools.js";
import type { SessionInputSnapshotInput } from "./storage/writing-store.js";

export { OfficialWritingService } from "./services/official-writing-service.js";
export { toOfficeBlocks } from "./services/official-writing-service.js";
export { OW_TOOL_NAMES } from "./tools/ow-tools.js";
export { OW_SLOT_ID, OW_SLOTS } from "./client/slot.js";

/** Host 插件名（与 cordis.patch.yml 的 name 一致）。 */
export const name = "workdsh-plugin-official-writing";

/** 页面桥接命名空间；必须与 `src/client/management.ts` 成对（测试断言）。 */
export const OFFICIAL_WRITING_MANAGEMENT_PATH = "/api/workdsh-official-writing";

/** 页面桥端点清单（与 `OfficialWritingClient` 方法一一成对；测试断言）。 */
export const OFFICIAL_WRITING_REMOTE_ENDPOINTS = [
  "sessions.list",
  "sessions.create",
  "sessions.get",
  "sessions.delete",
  "outlines.guide",
  "outlines.list",
  "outlines.propose",
  "drafts.list",
  "drafts.get",
  "drafts.compose",
  "drafts.update",
  "drafts.optimize",
  "drafts.export",
  "citations.search",
  "materials.bases",
  "materials.availability",
  "materials.librarySearch",
  "rewrites.run",
  "checks.run",
  "records.list",
  "records.get",
  "records.delete",
  "records.export",
  "inputs.get",
  "inputs.save",
  "tasks.start",
  "tasks.get",
  "tasks.list",
  "tasks.cancel",
] as const;

/**
 * 页面桥可调用的工具名清单（OW-10 AC「7 个工具可调用」的装配面）。
 * 工具本体在 `src/tools/ow-tools.ts`；此处只重申装配契约供测试与回执使用。
 */
export const OW_ASSEMBLED_TOOLS = OW_TOOL_NAMES;

// 治理栈可选化（子方案 §3.1）：workdshIdentity 硬注入移除——identity 缺失时
// 插件不再 pending，OfficialWritingService 在 [Service.init] 经 reflect 探测
// 判定运行模式（governed | single-user）并持有 GovernanceAdapter。
export const inject = ["storageDomain"];

/**
 * 可选协作插件装配（knowledge/office/library/官方模型运行时）：Cordis `provide`
 * 把实现存进提供方 fiber 的 store，属性读取只沿祖先 fiber 链查找——兄弟插件提供
 * 的服务对本插件裸读不可见，必须经 `inject`（registry 全局通知，跨 bundle 可见）
 * 解析。因此每个协作者一个 attach scope：inject 解析后把引用注入业务服务；
 * 缺席时 scope 保持 PENDING（刻意不 await，不阻塞本插件装配），协作者后到时由
 * registry 通知完成注入。服务侧懒解析对缺席按原语义明确失败
 * （ow/knowledge-unavailable 等，不回退）。scope 生命周期归父 fiber（dispose 即撤销）。
 */
function attachCollaborator(
  ctx: Context,
  name: string,
  services: readonly string[],
  pick: (scope: Context) => WritingCollaborators,
): void {
  void ctx.plugin({
    name: `workdsh-official-writing-attach-${name}`,
    inject: ["workdshOfficialWriting", ...services],
    apply(scope: Context): void {
      const ow = (scope as Context & { workdshOfficialWriting: OfficialWritingService }).workdshOfficialWriting;
      ow.attachCollaborators(pick(scope));
    },
  });
}

export async function apply(ctx: Context): Promise<void> {
  // 1) 唯一业务服务（官方 Service 基座；存储域生命周期归 ctx.effect）。
  await ctx.plugin(OfficialWritingService);

  // 1.5) 治理桥接（2026-11-23 竞态修正，OCR 治理桥同款双通道之二）：官方 inject
  //      能跨兄弟插件 scope 解析 workdshIdentity，而 ctx.reflect.get 不能——旧
  //      reflect 宽限期轮询在团队部署下可能永远探不到 identity，single-user 误判
  //      不再自动恢复。identity 在场时经 attachGovernance 原位升级 governed（只升
  //      不降）；缺席时该 fiber 保持 pending——刻意不 await（不阻塞本插件装配），
  //      [Service.init] 的 reflect 探测继续兜底 single-user（纯单人本地部署）。
  void ctx.plugin({
    name: "workdsh-official-writing-governance-bridge",
    inject: ["workdshIdentity", "workdshOfficialWriting"],
    apply(bridge: Context): void {
      console.log("[workdsh:official-writing] apply: workdshIdentity resolved via inject");
      const ow = (bridge as Context & { workdshOfficialWriting: OfficialWritingService }).workdshOfficialWriting;
      ow.attachGovernance((bridge as Context & { workdshIdentity: IdentityService }).workdshIdentity);
    },
  });

  // 2) 可选协作装配（见 attachCollaborator 注释；刻意不 await，缺席不阻塞装配）：
  //    知识库材料引用（D17）、导出归档（P1-06）、官方模型运行时 + 组织默认模型
  //    （页面按钮生成初稿）。docx 生成不在此列——它是本插件自己的纯函数。
  attachCollaborator(ctx, "knowledge", ["workdshKnowledge"], (scope) => ({
    knowledge: (scope as Context & { workdshKnowledge?: KnowledgeService }).workdshKnowledge,
  }));
  attachCollaborator(ctx, "library", ["workdshLibrary"], (scope) => ({
    library: (scope as Context & { workdshLibrary?: LibraryService }).workdshLibrary,
  }));
  attachCollaborator(ctx, "model", ["llm", "agentDefaultModel"], (scope) => {
    const model = scope as Context & { llm?: WritingLlmRuntime; agentDefaultModel?: WritingAgentDefaultModel };
    return {
      ...(model.llm === undefined ? {} : { llm: model.llm }),
      ...(model.agentDefaultModel === undefined ? {} : { agentDefaultModel: model.agentDefaultModel }),
    };
  });

  // 3) Agent 工具 scope：等官方 `tools` 与上述服务就绪后注册 7 个工具。
  await ctx.plugin({
    name: "workdsh-official-writing-tools",
    inject: ["tools", "workdshOfficialWriting"],
    apply(tools: Context): void {
      registerOwTools(tools);
    },
  });

  // 4) 页面桥 scope：等官方 `connection` 与同一服务就绪后挂载页面 Remote。
  //    导出端点在服务层直接渲染 docx 字节，页面桥只做投影。
  await ctx.plugin({
    name: "workdsh-official-writing-remote",
    inject: ["connection", "workdshOfficialWriting"],
    apply(remote: Context): void {
      registerOfficialWritingConnection(remote);
    },
  });

  // 5) docx 生成不再需要任何协作插件：`src/export/docx.ts` 是本插件自己的 OOXML
  //    生成器（「块 + GB/T 9704 版式 → 字节」纯函数）。此前这里会把 office 源码
  //    内联进来再装配一次，代价是整个 office 依赖树与一个不在组合里的插件——
  //    现在导出开箱可用，且不引入第二个插件实例。
}

// ---- 页面桥（Host 侧） ------------------------------------------------------

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value });
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({
  ok: false,
  error: { code, message, details: {} },
});
const invalidRequest = (): Response => Response.json(fail("ow/invalid-request", "公文写作页面请求无效。"), { status: 400 });
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isRevision = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/** 严格校验提纲章节输入（页面提交的 sections 载荷）；不合法返回 undefined 由调用方回 400。 */
function parseSections(value: unknown): readonly OutlineSection[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const sections: OutlineSection[] = [];
  for (const raw of value) {
    const item = record(raw);
    if (item === undefined || !isNonEmptyString(item.title)) return undefined;
    const points: string[] = [];
    if (item.points !== undefined) {
      if (!Array.isArray(item.points) || item.points.some((point) => typeof point !== "string")) return undefined;
      points.push(...(item.points as string[]).map((point) => point.trim()).filter((point) => point !== ""));
    }
    sections.push({ title: item.title.trim(), points });
  }
  return sections;
}

/** 严格校验引用绑定输入（与 `bindCitations` 的 KbCitation 形状一致，防越界字段）。 */
function parseCitations(value: unknown): readonly KbCitation[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const citations: KbCitation[] = [];
  for (const raw of value) {
    const item = record(raw);
    if (
      item === undefined ||
      !isNonEmptyString(item.documentId) ||
      !isNonEmptyString(item.assetId) ||
      !isNonEmptyString(item.revisionId) ||
      !isNonEmptyString(item.chunkId) ||
      !isNonEmptyString(item.name) ||
      !isNonEmptyString(item.excerpt) ||
      typeof item.score !== "number" ||
      !Number.isFinite(item.score)
    ) {
      return undefined;
    }
    citations.push({
      documentId: item.documentId,
      assetId: item.assetId,
      revisionId: item.revisionId,
      chunkId: item.chunkId,
      name: item.name,
      ...(isNonEmptyString(item.location) ? { location: item.location } : {}),
      excerpt: item.excerpt,
      score: item.score,
      // 材料角色（2026-11-04 双模式）：缺省/非法按 cite（与 validateCitation 同口径）。
      ...(item.role === "imitate" ? { role: "imitate" as const } : {}),
    });
  }
  return citations;
}

/**
 * 页面输入快照校验（2026-11-02 第九轮：用户输入实时保存）。与提纲的严格校验
 * 相反，这里刻意允许空字符串与空标题——自动保存的是编辑中途态。只做类型、
 * 范围和条数上限检查（与存储 schema 一致），越界回 400 而非让 zod 抛 500。
 */
function parseInputSnapshot(value: unknown): SessionInputSnapshotInput | undefined {
  const item = record(value);
  if (item === undefined) return undefined;
  const text = (raw: unknown, max: number): string | undefined =>
    typeof raw === "string" && raw.length <= max ? raw : undefined;
  const docType = text(item.docType, 128);
  const subject = text(item.subject, 256);
  const materialInstruction = text(item.materialInstruction, 4_000);
  // 多库（M2 优化二）：新页面传 materialKbIds；只传 materialKbId 的旧页面退化为单库。
  const materialKbIds = Array.isArray(item.materialKbIds)
    ? item.materialKbIds.filter((raw): raw is string => typeof raw === "string" && raw.length <= 512)
    : undefined;
  const singleKbId = text(item.materialKbId, 512);
  const materialKbId = materialKbIds === undefined ? singleKbId : (materialKbIds[0] ?? "");
  const materialQuery = text(item.materialQuery, 512);
  const optimizeDirection = text(item.optimizeDirection, 512);
  if (
    docType === undefined ||
    subject === undefined ||
    materialInstruction === undefined ||
    (materialKbIds === undefined && materialKbId === undefined) ||
    materialQuery === undefined ||
    optimizeDirection === undefined ||
    typeof item.outlineEditing !== "boolean" ||
    (item.materialSource !== "knowledge" && item.materialSource !== "library") ||
    !Array.isArray(item.sections) ||
    item.sections.length > 64 ||
    !Array.isArray(item.selectedMaterials) ||
    item.selectedMaterials.length > 64
  ) {
    return undefined;
  }
  const sections: { title: string; points: string }[] = [];
  for (const raw of item.sections) {
    const section = record(raw);
    if (section === undefined) return undefined;
    const title = text(section.title, 200);
    const points = text(section.points, 20_000);
    if (title === undefined || points === undefined) return undefined;
    sections.push({ title, points });
  }
  const selectedMaterials =
    item.selectedMaterials.length === 0 ? [] : parseCitations(item.selectedMaterials);
  if (selectedMaterials === undefined) return undefined;
  return {
    docType,
    subject,
    outlineEditing: item.outlineEditing,
    sections,
    materialInstruction,
    selectedMaterials,
    materialSource: item.materialSource,
    materialKbId: materialKbId ?? "",
    ...(materialKbIds === undefined ? {} : { materialKbIds }),
    materialQuery,
    optimizeDirection,
    // 深度思考开关：旧客户端不传按关处理（lenient，不判 400）。
    thinking: item.thinking === true,
    // 详细内容（事由，2026-11-04）：可选，≤2000 码点（与 domain SUBJECT_DETAIL_MAX_LENGTH 同口径）。
    ...(text(item.subjectDetail, 2_000) === undefined ? {} : { subjectDetail: text(item.subjectDetail, 2_000) as string }),
    // 仿写说明（2026-11-04 双模式）：可选字符串，旧客户端不传缺省。
    ...(text(item.imitateInstruction, 4_000) === undefined ? {} : { imitateInstruction: text(item.imitateInstruction, 4_000) as string }),
  };
}

/**
 * 改写/检查输入源校验（rewrites.run / checks.run 共用）：粘贴文本（text）或
 * 上传 docx（fileName + fileBase64，canonical base64 解码）。bytes 形态优先；
 * 两者都缺失或形态不合法返回 undefined 由调用方回 400。字符串长度先按
 * base64→raw 体积预检（防超大载荷先解码），解码后业务层再复核字节上限。
 */
function parseDocSource(
  payload: Record<string, unknown>,
): { readonly text?: string; readonly fileName?: string; readonly bytes?: Uint8Array } | undefined {
  const fileBase64 = payload.fileBase64;
  if (fileBase64 !== undefined) {
    if (!isNonEmptyString(fileBase64) || !isNonEmptyString(payload.fileName)) return undefined;
    if (fileBase64.length > Math.ceil(DOCX_MAX_BYTES / 3) * 4) return undefined;
    const bytes = decodeCanonicalBase64(fileBase64);
    if (bytes === undefined) return undefined;
    return { fileName: payload.fileName, bytes };
  }
  return typeof payload.text === "string" && payload.text.trim() !== "" ? { text: payload.text } : undefined;
}

/**
 * 挂载页面 Remote（OW-10）：`/api/workdsh-official-writing` 的 Host 半边。
 * 路由注册在官方 `connection.fetch` 精确路径表上，Host/Origin fencing 与浏览器
 * 认证由载体先行完成；actor 是当前登录主体档案（不接收客户端伪造）。
 * 注销归 `ctx.effect`：卸载 scope 即摘除路由，命名空间随之下线（404）。
 */
export function registerOfficialWritingConnection(ctx: Context): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection;
  // 治理栈可选化（子方案 §3.4）：actor 派生走业务服务持有的 GovernanceAdapter
  // （governed = identity.profile() 组装路径原样搬迁；single-user = 固定 actor）。
  const service = (ctx as Context & { workdshOfficialWriting: OfficialWritingService }).workdshOfficialWriting;
  // 500 分支必须留痕：内部异常对客户端只回通用码，原因只进 Host 日志（不泄漏到响应）。
  const logger = ctx.logger("workdsh-official-writing");
  const unregister = connection.fetch.register({
    path: OFFICIAL_WRITING_MANAGEMENT_PATH,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request: Request): Promise<Response> => {
      let body: Record<string, unknown> | undefined;
      try {
        body = record(await request.json());
      } catch {
        // 非法 JSON 是客户端错误，不是内部故障。
        return invalidRequest();
      }
      try {
        const endpoint = body?.endpoint;
        const payload = record(body?.payload) ?? {};
        // 受信身份解析：actor 由服务端派生，拒绝客户端伪造 actor/organization。
        const actor: ActorContext = service.governance.pageActor();
        const ow = service;

        // ---- 会话 ----
        if (endpoint === "sessions.list") {
          return Response.json(ok(await ow.listSessions(actor)));
        }
        if (endpoint === "sessions.create") {
          if (!isNonEmptyString(payload.docType) || typeof payload.subject !== "string") return invalidRequest();
          return Response.json(ok(await ow.createSession(actor, { docType: payload.docType, subject: payload.subject })));
        }
        if (endpoint === "sessions.get" && isNonEmptyString(payload.sessionId)) {
          return Response.json(ok(await ow.getSession(actor, payload.sessionId)));
        }
        if (endpoint === "sessions.delete" && isNonEmptyString(payload.sessionId)) {
          await ow.deleteSession(actor, payload.sessionId);
          return Response.json(ok({ deleted: true }));
        }

        // ---- 提纲 ----
        if (endpoint === "outlines.guide" && isNonEmptyString(payload.sessionId)) {
          return Response.json(
            ok(
              await ow.outlineGuide(
                actor,
                payload.sessionId,
                typeof payload.hints === "string" && payload.hints.trim() !== "" ? payload.hints : undefined,
              ),
            ),
          );
        }
        if (endpoint === "outlines.list" && isNonEmptyString(payload.sessionId)) {
          return Response.json(ok(await ow.listOutlines(actor, payload.sessionId)));
        }
        if (endpoint === "outlines.propose" && isNonEmptyString(payload.sessionId)) {
          const sections = parseSections(payload.sections);
          if (sections === undefined) return invalidRequest();
          return Response.json(ok(await ow.proposeOutline(actor, payload.sessionId, sections)));
        }

        // ---- 草稿 ----
        if (endpoint === "drafts.list" && isNonEmptyString(payload.sessionId)) {
          return Response.json(ok(await ow.listDrafts(actor, payload.sessionId)));
        }
        if (endpoint === "drafts.get" && isNonEmptyString(payload.draftId)) {
          if (payload.revision !== undefined && !isRevision(payload.revision)) return invalidRequest();
          return Response.json(ok(await ow.getDraft(actor, payload.draftId, payload.revision)));
        }
        if (endpoint === "drafts.compose" && isNonEmptyString(payload.sessionId) && isNonEmptyString(payload.outlineId)) {
          // citations 缺省或空数组 = 不引用材料；非空数组必须逐条合法。
          const citations =
            payload.citations === undefined || (Array.isArray(payload.citations) && payload.citations.length === 0)
              ? undefined
              : parseCitations(payload.citations);
          if (citations === undefined && payload.citations !== undefined) return invalidRequest();
          // materialInstruction（2026-10-27 需求③材料引用说明）：可选非空字符串，缺省不注入提示词。
          if (payload.materialInstruction !== undefined && !isNonEmptyString(payload.materialInstruction)) {
            return invalidRequest();
          }
          // imitateInstruction（2026-11-04 双模式仿写说明）：可选非空字符串。
          if (payload.imitateInstruction !== undefined && !isNonEmptyString(payload.imitateInstruction)) {
            return invalidRequest();
          }
          // 详细内容（事由，2026-11-04）：可选非空字符串。
          if (payload.subjectDetail !== undefined && !isNonEmptyString(payload.subjectDetail)) {
            return invalidRequest();
          }
          return Response.json(
            ok(
              await ow.composeDraft(
                actor,
                payload.sessionId,
                payload.outlineId,
                citations,
                payload.materialInstruction,
                request.signal,
                payload.thinking === true,
                undefined,
                payload.imitateInstruction,
                payload.subjectDetail,
              ),
            ),
          );
        }
        if (endpoint === "drafts.update" && isNonEmptyString(payload.draftId) && isRevision(payload.expectedRevision)) {
          if (typeof payload.content !== "string") return invalidRequest();
          return Response.json(ok(await ow.updateDraft(actor, payload.draftId, payload.expectedRevision, payload.content)));
        }
        if (
          endpoint === "drafts.optimize" &&
          isNonEmptyString(payload.draftId) &&
          isRevision(payload.expectedRevision) &&
          isNonEmptyString(payload.direction)
        ) {
          return Response.json(
            ok(await ow.optimizeDraft(actor, payload.draftId, payload.expectedRevision, payload.direction, request.signal, payload.thinking === true)),
          );
        }
        // 页面导出（OW-11）：草稿正文 → docx 字节（canonical base64 直下）。
        // 刻意**不做规范闸门**——用户明确要求写作页草稿直接导出；见服务层注释。
        if (endpoint === "drafts.export" && isNonEmptyString(payload.draftId)) {
          return Response.json(ok(await ow.exportDraftDocument(actor, payload.draftId)));
        }

        // ---- 引用 ----
        // 多库（M2 优化二）：`kbIds` 数组优先，`kbId` 单库保留兼容。应答形状统一为
        // `{ citations, failures }`——失败库随结果带回，页面据此提示「哪些库没查到」，
        // 而不是把整次检索判死。
        if (
          endpoint === "citations.search"
          && isNonEmptyString(payload.query)
          && (Array.isArray(payload.kbIds) || isNonEmptyString(payload.kbId))
        ) {
          const kbIds = Array.isArray(payload.kbIds)
            ? payload.kbIds.filter((raw): raw is string => isNonEmptyString(raw))
            : undefined;
          if (Array.isArray(payload.kbIds) && (kbIds === undefined || kbIds.length === 0 || kbIds.length !== payload.kbIds.length)) {
            return invalidRequest();
          }
          if (payload.topK !== undefined && (typeof payload.topK !== "number" || !Number.isInteger(payload.topK) || payload.topK <= 0)) {
            return invalidRequest();
          }
          return Response.json(ok(await ow.searchMaterialsAcross(
            actor,
            kbIds ?? (payload.kbId as string),
            payload.query,
            { ...(payload.topK === undefined ? {} : { topK: payload.topK as number }), signal: request.signal },
          )));
        }

        // ---- 材料引用框 ----
        if (endpoint === "materials.bases") {
          return Response.json(ok(await ow.listMaterialBases(actor, request.signal)));
        }
        // 材料引用来源可用性（2026-11-11 需求）：知识库/资料库插件在场检测，
        // 前端据此显示/隐藏对应来源，两者皆缺时提示安装。
        if (endpoint === "materials.availability") {
          return Response.json(ok(ow.collaboratorAvailability()));
        }
        // 资料库来源（2026-11-02 需求）：与知识库候选同形回传，前端共用选定/绑定链路。
        if (endpoint === "materials.librarySearch" && isNonEmptyString(payload.query)) {
          return Response.json(ok(await ow.searchLibraryMaterials(actor, payload.query, request.signal)));
        }

        // ---- 公文改写 / 公文检查（页面通道；2026-10-27 第四轮需求④起结果落 records 表；
        //      第十轮需求④：可选 recordId → 在原记录上原地更新） ----
        if (endpoint === "rewrites.run") {
          const source = parseDocSource(payload);
          if (source === undefined || !isNonEmptyString(payload.direction)) return invalidRequest();
          if (payload.recordId !== undefined && !isNonEmptyString(payload.recordId)) return invalidRequest();
          return Response.json(
            ok(await ow.rewriteDocument(actor, source, payload.direction, request.signal, payload.recordId, payload.thinking === true)),
          );
        }
        if (endpoint === "checks.run") {
          const source = parseDocSource(payload);
          if (source === undefined) return invalidRequest();
          if (payload.docType !== undefined && !isNonEmptyString(payload.docType)) return invalidRequest();
          if (payload.recordId !== undefined && !isNonEmptyString(payload.recordId)) return invalidRequest();
          return Response.json(
            ok(await ow.checkDocument(actor, source, payload.docType, request.signal, payload.recordId, payload.thinking === true)),
          );
        }

        // ---- 公文记录（2026-10-27 第四轮需求④）：改写/检查结果回看 ----
        if (endpoint === "records.list") {
          return Response.json(ok(await ow.listRecords(actor)));
        }
        if (endpoint === "records.get" && isNonEmptyString(payload.recordId)) {
          return Response.json(ok(await ow.getRecord(actor, payload.recordId)));
        }
        if (endpoint === "records.delete" && isNonEmptyString(payload.recordId)) {
          await ow.deleteRecord(actor, payload.recordId);
          return Response.json(ok({ deleted: true }));
        }
        // 页面导出（OW-11）：改写结果 / 检查报告 → docx 字节（canonical base64 直下）。
        if (endpoint === "records.export" && isNonEmptyString(payload.recordId)) {
          return Response.json(ok(await ow.exportRecordDocument(actor, payload.recordId)));
        }

        // ---- 页面输入快照（2026-11-02 第九轮：用户输入实时保存） ----
        if (endpoint === "inputs.get") {
          // sessionId 缺省 = 空白页快照；给了就必须是可访问的会话（存储层校验）。
          if (payload.sessionId !== undefined && !isNonEmptyString(payload.sessionId)) return invalidRequest();
          return Response.json(ok((await ow.getInputs(actor, payload.sessionId)) ?? null));
        }
        if (endpoint === "inputs.save") {
          if (payload.sessionId !== undefined && !isNonEmptyString(payload.sessionId)) return invalidRequest();
          const snapshot = parseInputSnapshot(payload.snapshot);
          if (snapshot === undefined) return invalidRequest();
          return Response.json(ok(await ow.saveInputs(actor, payload.sessionId, snapshot)));
        }

        // ---- 生成任务（2026-11-02 第十轮：生成中切换/退出不丢结果） ----
        // 注意：这里刻意**不传** request.signal —— 任务所有权在服务端，浏览器断开
        // 只结束轮询，不 abort 已经在跑的模型流。
        if (endpoint === "tasks.start") {
          const kind = payload.kind;
          if (kind !== "compose" && kind !== "optimize" && kind !== "rewrite" && kind !== "check") return invalidRequest();
          const label = typeof payload.label === "string" ? payload.label.trim() : "";
          if (label === "") return invalidRequest();
          if (payload.sessionId !== undefined && !isNonEmptyString(payload.sessionId)) return invalidRequest();
          if (payload.recordId !== undefined && !isNonEmptyString(payload.recordId)) return invalidRequest();
          if (payload.docType !== undefined && !isNonEmptyString(payload.docType)) return invalidRequest();
          if (payload.materialInstruction !== undefined && !isNonEmptyString(payload.materialInstruction)) {
            return invalidRequest();
          }
          if (payload.imitateInstruction !== undefined && !isNonEmptyString(payload.imitateInstruction)) {
            return invalidRequest();
          }
          // 详细内容（事由，2026-11-04）：可选非空字符串。
          if (payload.subjectDetail !== undefined && !isNonEmptyString(payload.subjectDetail)) {
            return invalidRequest();
          }
          const citations =
            payload.citations === undefined || (Array.isArray(payload.citations) && payload.citations.length === 0)
              ? undefined
              : parseCitations(payload.citations);
          if (citations === undefined && payload.citations !== undefined) return invalidRequest();
          if (kind === "compose") {
            if (!isNonEmptyString(payload.sessionId) || !isNonEmptyString(payload.outlineId)) return invalidRequest();
          }
          if (kind === "optimize") {
            if (
              !isNonEmptyString(payload.draftId) ||
              !isRevision(payload.expectedRevision) ||
              !isNonEmptyString(payload.direction)
            ) {
              return invalidRequest();
            }
          }
          let source: ReturnType<typeof parseDocSource>;
          if (kind === "rewrite") {
            if (!isNonEmptyString(payload.direction)) return invalidRequest();
            source = parseDocSource(payload);
            if (source === undefined) return invalidRequest();
          }
          if (kind === "check") {
            source = parseDocSource(payload);
            if (source === undefined) return invalidRequest();
          }
          return Response.json(
            ok(
              await ow.startGenerationTask(actor, {
                kind,
                label,
                ...(typeof payload.sessionId === "string" ? { sessionId: payload.sessionId } : {}),
                ...(typeof payload.outlineId === "string" ? { outlineId: payload.outlineId } : {}),
                ...(citations === undefined ? {} : { citations }),
                ...(typeof payload.materialInstruction === "string" ? { materialInstruction: payload.materialInstruction } : {}),
                ...(typeof payload.subjectDetail === "string" ? { subjectDetail: payload.subjectDetail } : {}),
                ...(typeof payload.imitateInstruction === "string" ? { imitateInstruction: payload.imitateInstruction } : {}),
                ...(typeof payload.draftId === "string" ? { draftId: payload.draftId } : {}),
                ...(isRevision(payload.expectedRevision) ? { expectedRevision: payload.expectedRevision } : {}),
                ...(typeof payload.direction === "string" ? { direction: payload.direction } : {}),
                ...(source === undefined ? {} : { source }),
                ...(typeof payload.docType === "string" ? { docType: payload.docType } : {}),
                ...(typeof payload.recordId === "string" ? { recordId: payload.recordId } : {}),
                ...(payload.thinking === true ? { thinking: true } : {}),
              }),
            ),
          );
        }
        if (endpoint === "tasks.get" && isNonEmptyString(payload.taskId)) {
          return Response.json(ok(await ow.getGenerationTask(actor, payload.taskId)));
        }
        if (endpoint === "tasks.list") {
          return Response.json(ok(await ow.listGenerationTasks(actor)));
        }
        if (endpoint === "tasks.cancel" && isNonEmptyString(payload.taskId)) {
          return Response.json(ok(await ow.cancelGenerationTask(actor, payload.taskId)));
        }
        // 临时诊断端点（2026-11-04 探针，材料预算功能前置验证）：只读返回公开面
        // resolveModelInfo 的上下文窗口披露结果；预算功能落地后评估去留。
        if (endpoint === "diag.modelInfo") {
          return Response.json(ok(await ow.diagnoseModelInfo()));
        }

        return invalidRequest();
      } catch (cause) {
        // 领域错误：原样透出码与结构化 details（不吞、不造假成功）。
        if (cause instanceof OfficialWritingError) {
          return Response.json(
            {
              ok: false,
              error: { code: cause.code, message: cause.message, ...(Object.keys(cause.details).length > 0 ? { details: cause.details } : {}) },
            },
            { status: 400 },
          );
        }
        // 内部异常：响应只回通用码，原因进 Host 日志（客户端不泄漏内部细节）。
        logger.error(
          "页面桥内部错误：endpoint=%s cause=%s",
          typeof body?.endpoint === "string" ? body.endpoint : "<invalid>",
          cause instanceof Error ? (cause.stack ?? cause.message) : String(cause),
        );
        return Response.json(fail("ow/internal", "公文写作服务内部错误。"), { status: 500 });
      }
    },
  });
  ctx.effect(() => unregister, "workdshOfficialWriting.fetch");
}
