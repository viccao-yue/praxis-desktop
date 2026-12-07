/**
 * OW-06 写作主链路工具（issue-006）：ow_outline / ow_draft / ow_continue / ow_rewrite。
 * OW-07 规范化工具（issue-007）：ow_normalize（检查 / 选择性修复两模式）。
 * OW-08 引用工具（issue-008）：ow_cite（知识库材料检索候选 / 绑定引用两模式）。
 * OW-09 导出工具（issue-009）：ow_export（双闸门 + office 交付 + library 归档）。
 *
 * 模型协作范式（方案 §2）：模型调用走官方会话与模型路由——Agent 在 Session 内
 * 按 SKILL.md 编排，先以缺省内容参数调用工具取得 prepare 指引（骨架来自文种
 * 登记表、块规范来自服务层），再生成内容并以完整参数回写。工具只做三件事：
 * 受信解析 actor（经业务服务 GovernanceAdapter：governed 走官方 workdshIdentity、
 * single-user 固定本地 actor）、委托 OfficialWritingService、
 * 以三层结果（canonical JSON / render 文本 / generic 卡片）返回。
 *
 * 注册纪律（与 OCR 同款）：每个工具经 `ctx.effect(() => ctx.tools.register(...))`
 * 登记（effect 可完整撤销）；重名直接拒绝；执行时才解析 `workdshOfficialWriting`
 * （注册期服务可能尚未就绪）。结构化块的逐字段校验在服务层
 * （`normalizeGeneratedBlocks`），参数 schema 只保证形状宽松正确。
 */
import { defineTool, type ToolResult, type ToolResultView } from "@deepseek-ai/dsh-tools";
import type { Context } from "@deepseek-ai/cordis";
import type { ActorContext } from "workdsh-contracts";
import type { Draft, Outline } from "workdsh-contracts/official-writing";
import type {
  ContinueDraftInput,
  OfficialWritingService,
  RewriteDraftInput,
  WritingExportFormat,
} from "../services/official-writing-service.js";
import type { RewriteScope } from "../services/official-writing-service.js";
import { getDocTypeSpec } from "../domain/doc-type.js";
import { OfficialWritingError } from "../domain/index.js";
import type { KbCitationInput, OutlineSectionInput } from "../domain/index.js";
import type { GeneratedBlockInput } from "../services/structured-blocks.js";
import type { NormBlock } from "../rules/types.js";

// workdshOfficialWriting 的 Context 声明唯一归属 official-writing-service.ts（避免双维护点）；
// workdshIdentity 声明随治理栈可选化移除（actor 派生统一走 GovernanceAdapter，不再读 ctx.workdshIdentity）。

export const OW_TOOL_NAMES: readonly string[] = Object.freeze([
  "ow_outline",
  "ow_draft",
  "ow_continue",
  "ow_rewrite",
  "ow_normalize",
  "ow_cite",
  "ow_export",
]);

const REWRITE_SCOPES: readonly RewriteScope[] = ["sentence", "paragraph", "section"];

// ---------------------------------------------------------------------------
// canonical 值构造（输出 schema 与服务 DTO 的窄投影）
// ---------------------------------------------------------------------------

const outlineValue = (outline: Outline) => ({
  outline_id: outline.id,
  session_id: outline.sessionId,
  revision: outline.revision,
  sections: outline.sections.map((section) => ({ title: section.title, points: [...section.points] })),
});

const draftValue = (draft: Draft) => {
  const report = draft.normReport;
  return {
    draft_id: draft.id,
    session_id: draft.sessionId,
    number: draft.number,
    revision: draft.revision,
    content: draft.content,
    citation_count: draft.citations.length,
    ...(report === undefined
      ? {}
      : {
          norm_report: {
            draft_revision: report.draftRevision,
            errors: report.summary.errors,
            warnings: report.summary.warnings,
            infos: report.summary.infos,
            issues: report.issues.map((issue) => ({
              rule: issue.rule,
              severity: issue.severity,
              message: issue.message,
              ...(issue.location?.blockId ? { block_id: issue.location.blockId } : {}),
              fixable: issue.fixable,
            })),
          },
        }),
  };
};

const blockValue = (block: NormBlock) => ({
  id: block.id,
  kind: block.kind,
  ...(block.level === undefined ? {} : { level: block.level }),
  text: block.text,
  ...(block.paragraph === undefined ? {} : { paragraph: block.paragraph }),
});

// ---------------------------------------------------------------------------
// 输出 schema（dsh JsonSchema 方言：属性级 required 标记）
// ---------------------------------------------------------------------------

const SECTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", required: true },
    points: { type: "array", required: true, items: { type: "string" } },
  },
} as const;

const OUTLINE_VALUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    outline_id: { type: "string", required: true },
    session_id: { type: "string", required: true },
    revision: { type: "integer", required: true },
    sections: { type: "array", required: true, items: SECTION_SCHEMA },
  },
} as const;

const DRAFT_VALUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    draft_id: { type: "string", required: true },
    session_id: { type: "string", required: true },
    number: { type: "integer", required: true },
    revision: { type: "integer", required: true },
    content: { type: "string", required: true },
    citation_count: { type: "integer", required: true },
    norm_report: {
      type: "object",
      additionalProperties: false,
      properties: {
        draft_revision: { type: "integer", required: true },
        errors: { type: "integer", required: true },
        warnings: { type: "integer", required: true },
        infos: { type: "integer", required: true },
        issues: {
          type: "array",
          required: true,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              rule: { type: "string", required: true },
              severity: { type: "string", required: true },
              message: { type: "string", required: true },
              block_id: { type: "string" },
              fixable: { type: "boolean", required: true },
            },
          },
        },
      },
    },
  },
} as const;

const OUTLINE_DOC_TYPE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string", required: true },
    name: { type: "string", required: true },
    scenario: { type: "string", required: true },
  },
} as const;

const GUIDE_BLOCK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", required: true },
    kind: { type: "string", required: true },
    level: { type: "integer" },
    text: { type: "string", required: true },
    paragraph: { type: "integer" },
  },
} as const;

const text = (body: string) => [{ type: "text" as const, text: body }];

const joinLines = (...lines: readonly (string | false | undefined)[]) =>
  lines.filter((line): line is string => typeof line === "string" && line !== "").join("\n");

const describeBlocks = (blocks: readonly NormBlock[]) =>
  blocks.map(
    (block) => `${block.id} [${block.kind}${block.level === undefined ? "" : `@${block.level}`}] ${block.text}`,
  );

/**
 * presentResult：generic 卡片复用与 render 同源的指引/回执文本，值取自
 * `result.meta`（canonical 值经 output.presentationMeta 透传，仅顶层调用存在）。
 * 失败调用或嵌套传输（无 meta）返回 undefined，回退官方通用呈现。
 */
const presentValue =
  (title: string, render: (value: Record<string, unknown>) => string) =>
  (_args: unknown, result: ToolResult): ToolResultView | undefined => {
    if (result.isError || result.meta === undefined) return undefined;
    const value = result.meta as Record<string, unknown>;
    return { card: "generic", title, content: text(render(value)) };
  };

// ---------------------------------------------------------------------------
// render 文本（canonical 值 → 模型可读指引；prepare/save 两形态）
// ---------------------------------------------------------------------------

const renderOutlineGuide = (value: Record<string, unknown>) => {
  const skeleton = (value.skeleton ?? []) as { title: string; points: readonly string[] }[];
  const docType = value.doc_type as { name?: string } | undefined;
  return joinLines(
    `提纲生成指引（会话 ${String(value.session_id)}，文种：${docType?.name ?? "未知"}）。`,
    "默认骨架（文种登记表来源，可按主题调整，但需保留必要环节）：",
    ...skeleton.map((section, index) => `${index + 1}. ${section.title} — ${section.points.join("；")}`),
    value.hints === undefined ? "无用户补充提示。" : `用户补充提示：${String(value.hints)}`,
    "下一步：按骨架起草提纲，再次调用 ow_outline 并传入 sections（每节 { title, points }）保存。",
  );
};

const renderOutlineSaved = (value: Record<string, unknown>) => {
  const outline = value.outline as { outline_id: string; revision: number; sections: unknown[] };
  return (
    `已保存提纲 ${outline.outline_id}（revision ${outline.revision}，共 ${outline.sections.length} 节）。` +
    "下一步：调用 ow_draft（传 session_id 与 outline_id）先取得初稿块规范，再提交结构化块。"
  );
};

const renderDraftGuide = (value: Record<string, unknown>) => {
  const outline = value.outline as { outline_id: string };
  const kinds = (value.block_kinds ?? []) as { kind: string; usage: string }[];
  return joinLines(
    `初稿生成指引（提纲 ${outline.outline_id}）。按提纲展开为结构化块，规范如下：`,
    ...kinds.map((entry) => `- ${entry.kind}：${entry.usage}`),
    "全文按「标题 → 称谓 → 正文（标题层级 + 段落）→ 落款（署名 + 成文日期）→ 附件」排序；",
    "资料出处：citations 传入对应来源（N 与数组序号一致），作为材料引用元数据保存；正文中不写「【引用1】」等任何引用标记。",
    "下一步：生成全部块后，再次调用 ow_draft 并传入 blocks（可带 citations）保存初稿。",
  );
};

const renderDraftSaved = (value: Record<string, unknown>) => {
  const draft = value.draft as {
    draft_id: string;
    revision: number;
    norm_report?: { errors: number; warnings: number; infos: number };
  };
  const summary = draft.norm_report
    ? `规范复检：错误 ${draft.norm_report.errors}、警告 ${draft.norm_report.warnings}、提示 ${draft.norm_report.infos}。`
    : "";
  return joinLines(
    `已保存初稿 ${draft.draft_id}（revision ${draft.revision}）。${summary}`,
    "下一步：可用 ow_continue 续写或 ow_rewrite 改写（先 prepare 取块 ID 与修订号）。",
  );
};

const renderRevisionGuide = (value: Record<string, unknown>, header: string) => {
  const draft = value.draft as { revision: number };
  const blocks = (value.blocks ?? []) as NormBlock[];
  return joinLines(
    header,
    `当前 revision ${draft.revision}，现有块（ID 即定位目标）：`,
    ...describeBlocks(blocks),
  );
};

const renderContinueGuide = (value: Record<string, unknown>) =>
  joinLines(
    renderRevisionGuide(value, "续写指引（草稿当前块如下）："),
    "续写要求：新块接在锚点块之后（after_block_id，缺省文末）；只插入，不覆盖既有段落。",
    "下一步：生成续写块后，再次调用 ow_continue 并传 blocks + expected_revision（当前 revision）。",
  );

const renderContinued = (value: Record<string, unknown>) => {
  const draft = value.draft as { draft_id: string; revision: number };
  return `已续写并保存新修订 ${draft.draft_id}（revision ${draft.revision}）。既有段落未被覆盖，历史修订只读。`;
};

const renderRewriteGuide = (value: Record<string, unknown>) => {
  const scopes = (value.scopes ?? []) as string[];
  return joinLines(
    renderRevisionGuide(value, `改写指引（支持范围：${scopes.join("、")}）：`),
    "语义：sentence/paragraph 替换单个块（返回整块新文本，kind 不变）；section 替换标题及其属块（首块为同层级标题）。",
    "下一步：生成替换块后，再次调用 ow_rewrite 并传 scope + blocks + expected_revision（可带 block_id 或 section_title 定位）。",
  );
};

const renderRewritten = (value: Record<string, unknown>) => {
  const draft = value.draft as { draft_id: string; revision: number };
  return `已完成改写并保存新修订 ${draft.draft_id}（revision ${draft.revision}）。目标之外的段落保持原文。`;
};

type RenderReport = {
  errors: number;
  warnings: number;
  infos: number;
  issues: readonly { rule: string; severity: string; message: string; fixable: boolean }[];
};

/** 复检小结行：错误/警告/提示计数 + P0（error）阻断导出提示。 */
const renderReportSummary = (report: RenderReport) =>
  joinLines(
    `复检结果：错误 ${report.errors}、警告 ${report.warnings}、提示 ${report.infos}。`,
    report.errors > 0
      ? "存在 error（P0）级问题：导出会被结构化拒绝（ow/export-blocked），需先修复至 0；warn/info 不阻断导出。"
      : false,
  );

/** 检查模式回执：正文不变落新修订，剩余问题 + 可修复规则清单指引。 */
const renderNormalized = (value: Record<string, unknown>) => {
  const draft = value.draft as { draft_id: string; revision: number; norm_report?: RenderReport };
  const report = draft.norm_report;
  if (report === undefined) {
    return `已完成规范化检查 ${draft.draft_id}（revision ${draft.revision}），但无报告数据。`;
  }
  const fixableRules = [...new Set(report.issues.filter((issue) => issue.fixable).map((issue) => issue.rule))];
  return joinLines(
    `已完成规范化检查并落新修订 ${draft.draft_id}（revision ${draft.revision}）；本次只检查不改动正文，历史修订只读。`,
    `剩余问题：错误 ${report.errors}、警告 ${report.warnings}、提示 ${report.infos}。`,
    value.doc_type_notice === undefined ? false : `文种规则覆盖提示：${String(value.doc_type_notice)}`,
    renderReportSummary(report),
    fixableRules.length > 0
      ? `可自动修复的规则：${fixableRules.join("、")}。下一步：再次调用 ow_normalize 并传 rule_ids（选中上述规则）+ expected_revision（当前 revision ${draft.revision}）执行选择性修复；不可自动修复的问题用 ow_rewrite 定位修改。`
      : report.issues.length > 0
        ? "剩余问题均不可自动修复；需要修改时用 ow_rewrite 定位修改（prepare 取块 ID 与修订号）。"
        : "无规范化问题。",
  );
};

/** 修复模式回执：应用/未应用规则明细 + 复检小结。 */
const renderFixed = (value: Record<string, unknown>) => {
  const draft = value.draft as { draft_id: string; revision: number; norm_report?: RenderReport };
  const applied = (value.applied ?? []) as string[];
  const notApplied = (value.not_applied ?? []) as string[];
  const report = draft.norm_report;
  return joinLines(
    `已完成修复并落新修订 ${draft.draft_id}（revision ${draft.revision}）。`,
    `已应用规则：${applied.length > 0 ? applied.join("、") : "（无）"}。`,
    notApplied.length > 0 ? `未应用规则：${notApplied.join("、")}（不可自动修复或当前无违规，未谎报应用）。` : false,
    report === undefined ? false : renderReportSummary(report),
    report === undefined ? false : `下一步：需要继续修改用 ow_rewrite 定位修改；确认无误后可走导出流程（P0 清零方可导出）。`,
  );
};

// ---------------------------------------------------------------------------
// 六个工具（OW-06 四个 + OW-07 规范化 + OW-08 引用）
// ---------------------------------------------------------------------------

/**
 * 提纲工具：缺省 sections → 返回骨架（docType 登记表默认值）与 hints 回显
 * （prepare）；传入 sections → 保存为新提纲修订并返回提纲。
 */
const owOutline = defineTool({
  name: "ow_outline",
  description:
    "公文写作提纲工具。两次调用：先只传 session_id（可带 hints）取得文种默认骨架与生成指引；" +
    "生成提纲后再次调用并传 sections 保存。每次保存都会产生新的提纲记录。",
  parameters: {
    session_id: { type: "string", required: true, description: "写作会话 ID。" },
    hints: { type: "string", description: "用户对提纲的补充要求（重点/篇幅/结构偏好），仅生成指引阶段使用。" },
    sections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          title: { type: "string", required: true },
          points: { type: "array", required: true, items: { type: "string" } },
        },
      },
      description: "提纲节数组，每节 { title, points: string[] }。缺省时返回生成指引（prepare）。",
    },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        session_id: { type: "string", required: true },
        doc_type: OUTLINE_DOC_TYPE_SCHEMA,
        skeleton: { type: "array", items: SECTION_SCHEMA },
        hints: { type: "string" },
        outline: OUTLINE_VALUE_SCHEMA,
      },
    },
    render: (_args, value) =>
      text((value as Record<string, unknown>).mode === "guide" ? renderOutlineGuide(value) : renderOutlineSaved(value)),
    presentationMeta: (_args, value) => value,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.sections === undefined) {
      const guide = await service.outlineGuide(actor, args.session_id, args.hints);
      return {
        mode: "guide",
        session_id: guide.session.id,
        doc_type: guide.docType,
        skeleton: guide.skeleton.map((section) => ({ title: section.title, points: [...section.points] })),
        ...(guide.hints === undefined ? {} : { hints: guide.hints }),
      };
    }
    const outline = await service.proposeOutline(actor, args.session_id, args.sections as readonly OutlineSectionInput[]);
    return { mode: "proposed", session_id: outline.sessionId, outline: outlineValue(outline) };
  },
  presentResult: presentValue("公文提纲", (value) =>
    value.mode === "guide" ? renderOutlineGuide(value) : renderOutlineSaved(value)),
});

/**
 * 初稿工具：缺省 blocks → 返回提纲与结构化块规范、引用占位约定（prepare）；
 * 传入 blocks → 规范化为正文、规则引擎复检后落草稿修订 1 并绑定当前草稿。
 */
const owDraft = defineTool({
  name: "ow_draft",
  description:
    "公文写作初稿工具。两次调用：先传 session_id + outline_id 取得提纲与块规范（prepare）；" +
    "生成结构化块（标题/称谓/标题层级/段落/署名/日期/附件）后再次调用并传 blocks 保存。" +
    "正文不写「【引用1】」等任何引用标记，资料出处以 citations 数组作为材料引用元数据传入。保存后自动执行规范复检。",
  parameters: {
    session_id: { type: "string", required: true, description: "写作会话 ID。" },
    outline_id: { type: "string", required: true, description: "提纲 ID（ow_outline 保存后返回）。" },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          kind: { type: "string", required: true },
          text: { type: "string", required: true },
          level: { type: "integer" },
        },
      },
      description:
        "结构化块数组，每块 { kind, text, level? }；kind ∈ title/salutation/heading/paragraph/signature/date/attachment，" +
        "heading 必须带 level（1-4）。缺省时返回块规范（prepare）。",
    },
    citations: {
      type: "array",
      items: { type: "object", additionalProperties: true },
      description: "可选引用数组（knowledge 资料来源），作为材料引用元数据随草稿保存；正文不写引用标记。",
    },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        session_id: { type: "string", required: true },
        outline: OUTLINE_VALUE_SCHEMA,
        doc_type: {
          type: "object",
          additionalProperties: false,
          properties: { key: { type: "string", required: true }, name: { type: "string", required: true } },
        },
        block_kinds: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { kind: { type: "string", required: true }, usage: { type: "string", required: true } },
          },
        },
        citation_placeholder: { type: "string" },
        draft: DRAFT_VALUE_SCHEMA,
      },
    },
    render: (_args, value) =>
      text((value as Record<string, unknown>).mode === "guide" ? renderDraftGuide(value) : renderDraftSaved(value)),
    presentationMeta: (_args, value) => value,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.blocks === undefined) {
      const guide = await service.draftGuide(actor, args.session_id, args.outline_id);
      const spec = getDocTypeSpec(guide.session.docType);
      return {
        mode: "guide",
        session_id: guide.session.id,
        outline: outlineValue(guide.outline),
        doc_type: { key: guide.session.docType, name: spec?.name ?? guide.session.docType },
        block_kinds: guide.blockKinds.map((entry) => ({ kind: entry.kind, usage: entry.usage })),
        citation_placeholder: guide.citationPlaceholder,
      };
    }
    const draft = await service.generateDraft(
      actor,
      args.session_id,
      args.outline_id,
      args.blocks as readonly GeneratedBlockInput[],
      args.citations === undefined ? undefined : (args.citations as unknown as readonly KbCitationInput[]),
    );
    return { mode: "drafted", session_id: draft.sessionId, draft: draftValue(draft) };
  },
  presentResult: presentValue("公文初稿", (value) =>
    value.mode === "guide" ? renderDraftGuide(value) : renderDraftSaved(value)),
});

/**
 * 续写工具：缺省 blocks → 返回草稿头修订与带 ID 块投影（prepare，锚点以此为准）；
 * 传入 blocks → 在锚点块之后插入（缺省文末）、只插入不覆盖，落新修订并复检。
 */
const owContinue = defineTool({
  name: "ow_continue",
  description:
    "公文续写工具。两次调用：先传 draft_id 取得当前草稿块与各块 ID（prepare）；" +
    "生成续写块后再次调用并传 blocks + expected_revision 保存（after_block_id 指定插入位置，" +
    "缺省追加到文末）。既有段落不会被覆盖；保存后自动复检。",
  parameters: {
    draft_id: { type: "string", required: true, description: "草稿 ID。" },
    expected_revision: { type: "integer", description: "保存时必填：所基于的当前修订号（乐观并发；过期会被拒绝）。" },
    after_block_id: { type: "string", description: "续写锚点块 ID（prepare 返回）；缺省追加到文末。" },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          kind: { type: "string", required: true },
          text: { type: "string", required: true },
          level: { type: "integer" },
        },
      },
      description: "续写内容块（形态同 ow_draft 的 blocks）。缺省时返回当前草稿块（prepare）。",
    },
    citations: { type: "array", items: { type: "object", additionalProperties: true }, description: "可选新增引用；既有引用自动沿用。" },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        draft: DRAFT_VALUE_SCHEMA,
        blocks: { type: "array", items: GUIDE_BLOCK_SCHEMA },
        citation_placeholder: { type: "string" },
      },
    },
    render: (_args, value) =>
      text((value as Record<string, unknown>).mode === "guide" ? renderContinueGuide(value) : renderContinued(value)),
    presentationMeta: (_args, value) => value,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.blocks === undefined) {
      const guide = await service.revisionGuide(actor, args.draft_id);
      return {
        mode: "guide",
        draft_id: guide.draft.id,
        draft: draftValue(guide.draft),
        blocks: guide.blocks.map(blockValue),
        citation_placeholder: guide.citationPlaceholder,
      };
    }
    if (typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/revision-required: 保存续写必须提供当前修订号 expected_revision（prepare 返回 draft.revision）。");
    }
    const input: ContinueDraftInput = {
      expectedRevision: args.expected_revision,
      blocks: args.blocks as readonly GeneratedBlockInput[],
      ...(args.after_block_id === undefined ? {} : { afterBlockId: args.after_block_id }),
      ...(args.citations === undefined ? {} : { citations: args.citations as unknown as readonly KbCitationInput[] }),
    };
    const draft = await service.continueDraft(actor, args.draft_id, input);
    return { mode: "continued", draft_id: draft.id, draft: draftValue(draft) };
  },
  presentResult: presentValue("公文续写", (value) =>
    value.mode === "guide" ? renderContinueGuide(value) : renderContinued(value)),
});

/**
 * 改写工具：缺省 blocks → 返回草稿块与范围语义（prepare）；传入 blocks →
 * 按 scope（sentence/paragraph/section）定位并替换目标块，落新修订并复检。
 * 目标之外的块保持原文；历史修订只追加。
 */
const owRewrite = defineTool({
  name: "ow_rewrite",
  description:
    "公文改写工具。两次调用：先传 draft_id 取得当前草稿块与各块 ID（prepare）；" +
    "按 scope 改写后再次调用传 blocks + scope + expected_revision 保存。" +
    "sentence/paragraph：定位单块（block_id），替换内容恰好 1 块且 kind 不变；" +
    "section：定位标题块（block_id 或 section_title），替换「标题 + 属块」，首块必须是同层级标题。",
  parameters: {
    draft_id: { type: "string", required: true, description: "草稿 ID。" },
    scope: {
      type: "string",
      enum: [...REWRITE_SCOPES],
      description: "改写范围；保存时必填。",
    },
    block_id: { type: "string", description: "sentence/paragraph 必填（目标块 ID）；section 可用（必须是标题块）。" },
    section_title: { type: "string", description: "section 定位：标题文本（首个包含该文本的标题块）。" },
    expected_revision: { type: "integer", description: "保存时必填：所基于的当前修订号（过期会被拒绝）。" },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          kind: { type: "string", required: true },
          text: { type: "string", required: true },
          level: { type: "integer" },
        },
      },
      description: "改写结果块（形态同 ow_draft 的 blocks）。缺省时返回当前草稿块（prepare）。",
    },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        draft: DRAFT_VALUE_SCHEMA,
        blocks: { type: "array", items: GUIDE_BLOCK_SCHEMA },
        scopes: { type: "array", items: { type: "string" } },
      },
    },
    render: (_args, value) =>
      text((value as Record<string, unknown>).mode === "guide" ? renderRewriteGuide(value) : renderRewritten(value)),
    presentationMeta: (_args, value) => value,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.blocks === undefined) {
      const guide = await service.revisionGuide(actor, args.draft_id);
      return {
        mode: "guide",
        draft_id: guide.draft.id,
        draft: draftValue(guide.draft),
        blocks: guide.blocks.map(blockValue),
        scopes: [...REWRITE_SCOPES],
      };
    }
    if (typeof args.scope !== "string" || !(REWRITE_SCOPES as readonly string[]).includes(args.scope)) {
      throw new Error(`ow/scope-invalid: 改写范围必须是 ${REWRITE_SCOPES.join("、")} 之一。`);
    }
    if (typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/revision-required: 保存改写必须提供当前修订号 expected_revision（prepare 返回 draft.revision）。");
    }
    const input: RewriteDraftInput = {
      expectedRevision: args.expected_revision,
      scope: args.scope as RewriteScope,
      ...(args.block_id === undefined ? {} : { blockId: args.block_id }),
      ...(args.section_title === undefined ? {} : { sectionTitle: args.section_title }),
      blocks: args.blocks as readonly GeneratedBlockInput[],
    };
    const draft = await service.rewriteDraft(actor, args.draft_id, input);
    return { mode: "rewritten", draft_id: draft.id, draft: draftValue(draft) };
  },
  presentResult: presentValue("公文改写", (value) =>
    value.mode === "guide" ? renderRewriteGuide(value) : renderRewritten(value)),
});

/**
 * 规范化工具（issue-007，方案 §7/§9）：两种用法，入口统一为 ow_normalize。
 * - 检查（只传 draft_id）：以当前规则集执行一次规范化检查，落新修订（内容不变）
 *   并返回绑定该修订的最新报告；未覆盖文种附 doc_type_notice。
 * - 修复（rule_ids + expected_revision）：只应用 fixable 且当前有违规的规则，
 *   落新修订并复检；不可自动修复的规则如实列入 not_applied，不谎报。
 * 报告绑定新修订，旧修订报告不作为现状；P0（error）未清零时导出被结构化拒绝。
 */
const owNormalize = defineTool({
  name: "ow_normalize",
  description:
    "公文规范化工具。两种用法：只传 draft_id → 以当前规则集执行一次规范化检查，" +
    "落新修订（正文不变）并返回最新报告（severity：error=阻断导出/warn/info，附规则、定位与 fixable）；" +
    "传 rule_ids + expected_revision → 只修复指定规则中可自动修复（fixable: true）且当前有违规的，" +
    "落新修订并复检。规则 ID 来自报告 issues[].rule；不可自动修复的问题用 ow_rewrite 按定位修改。",
  parameters: {
    draft_id: { type: "string", required: true, description: "草稿 ID。" },
    rule_ids: {
      type: "array",
      items: { type: "string" },
      description: "选择性修复：要应用的规则 ID（来自报告 issues[].rule）；须与 expected_revision 同时提供。",
    },
    expected_revision: {
      type: "integer",
      description: "选择性修复：所基于的当前修订号（乐观并发；过期会被拒绝）。",
    },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        draft: DRAFT_VALUE_SCHEMA,
        applied: { type: "array", items: { type: "string" } },
        not_applied: { type: "array", items: { type: "string" } },
        doc_type_notice: { type: "string" },
      },
    },
    render: (_args, value) =>
      text((value as Record<string, unknown>).mode === "normalized" ? renderNormalized(value) : renderFixed(value)),
    presentationMeta: (_args, value) => value,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.rule_ids === undefined && args.expected_revision === undefined) {
      const result = await service.normalize(actor, args.draft_id);
      return {
        mode: "normalized",
        draft_id: result.draft.id,
        draft: draftValue(result.draft),
        ...(result.docTypeNotice === undefined ? {} : { doc_type_notice: result.docTypeNotice }),
      };
    }
    if (!Array.isArray(args.rule_ids) || typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/fix-args-required: 选择性修复必须同时提供 rule_ids（规则 ID 数组）与 expected_revision（当前修订号）。");
    }
    const result = await service.applyFixes(actor, args.draft_id, args.expected_revision, args.rule_ids as readonly string[]);
    return {
      mode: "fixed",
      draft_id: result.draft.id,
      draft: draftValue(result.draft),
      applied: [...result.applied],
      not_applied: [...result.notApplied],
      ...(result.docTypeNotice === undefined ? {} : { doc_type_notice: result.docTypeNotice }),
    };
  },
  presentResult: presentValue("公文规范化", (value) =>
    (value as Record<string, unknown>).mode === "normalized" ? renderNormalized(value) : renderFixed(value)),
});

/** 候选材料在引用数组中的整体序号（候选编号；既有引用在前顺延）。 */
const citationNumber = (existingCount: number, candidateIndex: number) => existingCount + candidateIndex + 1;

/** prepare 回执：候选清单（N. 名称 · 定位 — 摘要）+ 绑定约定。 */
const renderCiteCandidates = (value: Record<string, unknown>) => {
  const candidates = (value.candidates ?? []) as { number: number; name: string; location?: string; excerpt: string }[];
  const existing = value.existing_count as number;
  return joinLines(
    `引用候选（知识库 ${(value.kb_ids as string[] | undefined)?.join("、") ?? String(value.kb_id)}，检索「${String(value.query)}」；草稿 ${String(value.draft_id)} 现有 ${existing} 条引用）：`,
    ...((value.failures as { title?: string; kbId: string; message: string }[] | undefined) ?? []).map(
      (failure) => `⚠ 知识库 ${failure.title ?? failure.kbId} 检索失败，未纳入本次候选：${failure.message}`,
    ),
    ...candidates.map(
      (candidate) =>
        `【引用${candidate.number}】${candidate.name}${candidate.location === undefined ? "" : `（${candidate.location}）`}：${candidate.excerpt}`,
    ),
    "以上为候选，尚未绑定；序号按全选顺序预排，实际序号以绑定回执为准。" +
      "选定后再次调用 ow_cite 并传 citations（原样回传所选候选对象）+" +
      `expected_revision（当前 revision ${String(value.revision)}）保存绑定；不需要的候选不要绑定。`,
  );
};

/** save 回执：绑定明细（含新增引用的序号）+ 使用指引（2026-11-16：正文不写引用标记）。 */
const renderCiteBound = (value: Record<string, unknown>) => {
  const draft = value.draft as { draft_id: string; revision: number };
  const added = (value.added ?? []) as { number: number; name: string }[];
  const duplicateCount = value.duplicate_count as number;
  return joinLines(
    `已绑定 ${added.length} 条新引用并落新修订 ${draft.draft_id}（revision ${draft.revision}）。`,
    ...added.map((citation) => `新增序号 ${citation.number}：${citation.name}`),
    duplicateCount > 0 ? `${duplicateCount} 条候选与既有引用重复，未重复绑定。` : false,
    "引用已作为材料引用元数据保存，正文中不要写「【引用1】」等任何引用标记；" +
      "如需让材料参与正文表述，用 ow_continue 或 ow_rewrite 修改正文即可。",
  );
};

/**
 * 引用工具（issue-008，方案 §7 `citeFrom` / §9 ow_cite）：两种用法，入口统一。
 * - 检索候选（kb_id + query，无 citations）：经知识库公开契约 search 取候选材料，
 *   只读不绑定；返回候选清单及其【引用N】序号（既有引用数顺延）。
 * - 绑定（citations + expected_revision）：把选定候选绑定为草稿引用并落新修订
 *   （正文不变、报告复检绑定新修订）；全部重复时不产生空修订。
 * 无授权 / 库不可见 / 知识库不可用均结构化拒绝（错误码区分不存在与无权限），
 * 不返回空引用冒充成功。
 */
const owCite = defineTool({
  name: "ow_cite",
  description:
    "公文知识库引用工具。两种用法：传 draft_id + kb_id + query 检索知识库材料候选" +
    "（只读，返回候选清单与序号，不绑定）；传 draft_id + citations（原样回传所选候选）+" +
    "expected_revision 保存绑定（落新修订，正文不变；正文不写引用标记）。检索词来自用户问题或需引用的论点；" +
    "无授权、库不存在、知识库不可用会明确报错，不要编造引用来源。",
  parameters: {
    draft_id: { type: "string", required: true, description: "草稿 ID。" },
    kb_ids: { type: "array", items: { type: "string" }, description: "知识库 ID 列表（多库合并检索，M2 优化二）；检索候选模式必填其一。" },
    kb_id: { type: "string", description: "单知识库 ID（旧参数，与 kb_ids 二选一）。" },
    query: { type: "string", description: "检索词；检索候选模式必填。" },
    top_k: { type: "integer", description: "候选数量上限（可选，透传知识库；缺省按知识库默认）。" },
    citations: {
      type: "array",
      items: { type: "object", additionalProperties: true },
      description: "绑定模式：要绑定的候选引用对象（来自检索候选回执，原样回传）。",
    },
    expected_revision: { type: "integer", description: "绑定模式必填：所基于的当前修订号（乐观并发；过期会被拒绝）。" },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        kb_id: { type: "string" },
        query: { type: "string" },
        revision: { type: "integer", required: true },
        existing_count: { type: "integer", required: true },
        candidates: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              number: { type: "integer", required: true },
              documentId: { type: "string", required: true },
              assetId: { type: "string", required: true },
              revisionId: { type: "string", required: true },
              chunkId: { type: "string", required: true },
              name: { type: "string", required: true },
              location: { type: "string" },
              excerpt: { type: "string", required: true },
              score: { type: "number", required: true },
            },
          },
        },
        draft: DRAFT_VALUE_SCHEMA,
        added: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { number: { type: "integer", required: true }, name: { type: "string", required: true } },
          },
        },
        duplicate_count: { type: "integer" },
      },
    },
    render: (_args, value) =>
      text((value as Record<string, unknown>).mode === "candidates" ? renderCiteCandidates(value) : renderCiteBound(value)),
    presentationMeta: (_args, value) => value,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.citations === undefined) {
      // 多库（M2 优化二）：kb_ids 优先，kb_id 只作旧参数兼容。
      const requested = Array.isArray(args.kb_ids)
        ? args.kb_ids.filter((id): id is string => typeof id === "string" && id.trim() !== "")
        : [];
      const kbIds = requested.length > 0 ? requested : (typeof args.kb_id === "string" ? [args.kb_id] : []);
      if (kbIds.length === 0 || typeof args.query !== "string") {
        throw new Error("ow/cite-args-required: 检索候选必须提供 kb_ids（或 kb_id）与 query；绑定则提供 citations 与 expected_revision。");
      }
      const head = await service.getDraft(actor, args.draft_id);
      const search = await service.searchMaterialsAcross(actor, kbIds, args.query, {
        ...(args.top_k === undefined ? {} : { topK: args.top_k as number }),
        signal: exec.signal,
      });
      const candidates = search.citations;
      return {
        mode: "candidates",
        draft_id: head.id,
        kb_id: kbIds[0] ?? "",
        kb_ids: kbIds,
        ...(search.failures.length === 0 ? {} : { failures: search.failures }),
        query: args.query,
        revision: head.revision,
        existing_count: head.citations.length,
        candidates: candidates.map((citation, index) => ({
          number: citationNumber(head.citations.length, index),
          documentId: citation.documentId,
          assetId: citation.assetId,
          revisionId: citation.revisionId,
          chunkId: citation.chunkId,
          name: citation.name,
          ...(citation.location === undefined ? {} : { location: citation.location }),
          excerpt: citation.excerpt,
          score: citation.score,
        })),
      };
    }
    if (typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/revision-required: 保存引用绑定必须提供当前修订号 expected_revision（prepare 返回 revision）。");
    }
    const result = await service.bindCitations(
      actor,
      args.draft_id,
      args.expected_revision as number,
      args.citations as readonly unknown[],
    );
    const duplicateCount = (args.citations as readonly unknown[]).length - result.added.length;
    // 既有引用数由绑定结果反推（合并后总数 − 本次新增），避免与 bindCitations 内部重复读草稿。
    const existingCount = result.draft.citations.length - result.added.length;
    return {
      mode: "bound",
      draft_id: result.draft.id,
      revision: result.draft.revision,
      existing_count: existingCount,
      draft: draftValue(result.draft),
      added: result.added.map((citation, index) => ({
        number: citationNumber(existingCount, index),
        name: citation.name,
      })),
      ...(duplicateCount > 0 ? { duplicate_count: duplicateCount } : {}),
    };
  },
  presentResult: presentValue("公文引用", (value) =>
    (value as Record<string, unknown>).mode === "candidates" ? renderCiteCandidates(value) : renderCiteBound(value)),
});

// ---------------------------------------------------------------------------
// 导出（issue-009）：ow_export
// ---------------------------------------------------------------------------

/**
 * 导出成功回执：草稿 → 本插件 OOXML 生成器产出的公文版式 docx → 资料库归档。
 *
 * 回执里**不放** base64 字节（会淹没模型上下文），只报文件名、块数与归档资产；
 * 字节本身由页面「导出」按钮直下，或由 library 归档资产接着用。
 */
const renderExported = (value: Record<string, unknown>) =>
  joinLines(
    `草稿 ${String(value.draft_id)}（revision ${String(value.draft_revision)}）已导出为公文版式 docx：${String(value.file_name)}（${String(value.blocks)} 块，${String(value.mime_type)}）。`,
    value.asset_id === undefined
      ? "未归档：资料库插件未启用，字节仅经页面导出交付。"
      : `归档：资料库资产 ${String(value.asset_id)}（${String(value.asset_name)}），owner 与组织归属随归档记录。`,
    "草稿与历史修订只读保留；继续修改不影响已导出与归档的文件。",
  );

/** 导出阻断的结构化展开（issue-009 AC4）：reason/issues/violations 逐条进入文案；
 *  以领域错误重抛保留 `ow/export-blocked` 领域码与 details 结构（不降级为裸 Error）。 */
function describeExportBlocked(cause: unknown): unknown {
  const blocked = cause as
    | {
        name?: string;
        message?: string;
        reason?: string;
        issues?: readonly { severity?: string; rule?: string; message?: string }[];
        violations?: readonly { rule?: string; message?: string }[];
      }
    | undefined;
  if (blocked?.name !== "NormExportBlockedError") return cause;
  const issues = blocked.issues ?? [];
  const violations = blocked.violations ?? [];
  const listedIssues = issues.slice(0, 10);
  return new OfficialWritingError(
    "ow/export-blocked",
    joinLines(
      `ow/export-blocked（${String(blocked.reason)}）：${String(blocked.message)}`,
      listedIssues.length > 0 ? `规范化问题（修复至 error=0 方可导出）：` : false,
      ...listedIssues.map((issue) => `- [${String(issue.severity)}] ${String(issue.rule)}：${String(issue.message)}`),
      issues.length > listedIssues.length ? `…（其余 ${issues.length - listedIssues.length} 项见 ow_normalize 报告）` : false,
      violations.length > 0 ? `版式违规：` : false,
      ...violations.map((violation) => `- ${String(violation.rule)}：${String(violation.message)}`),
    ),
    { reason: blocked.reason ?? "norm-errors", issues, violations },
  );
}

/**
 * 导出工具（issue-009，方案 §9 ow_export）：先经服务层双闸门（规范化报告 +
 * GB/T 9704 版式），通过后由 office 插件生成公文版式 docx 并经 present 卡片
 * 交付，产物归档资料库。P0 未清零或版式违规时结构化拒绝（issues 与 violations
 * 逐条列出），不产物、不模拟、不降级。
 */
const owExport = defineTool({
  name: "ow_export",
  description:
    "公文导出工具。对草稿执行导出：先复检规范化报告与 GB/T 9704 版式（P0（error）未清零或版式违规会结构化拒绝并逐条列出问题），" +
    "通过后由 office 插件生成公文版式 docx（国标版心与页边距），经 present 卡片交付并自动归档到资料库。" +
    "format 当前仅支持 docx。导出前先用 ow_normalize 确认 error 已清零。",
  parameters: {
    draft_id: { type: "string", required: true, description: "草稿 ID。" },
    format: { type: "string", description: "导出格式，缺省 docx（当前仅支持 docx）。" },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        draft_id: { type: "string", required: true },
        draft_revision: { type: "integer", required: true },
        file_name: { type: "string", required: true },
        mime_type: { type: "string", required: true },
        blocks: { type: "integer", required: true },
        asset_id: { type: "string" },
        asset_name: { type: "string" },
      },
    },
    render: (_args, value) => text(renderExported(value as Record<string, unknown>)),
    presentationMeta: (_args, value) => value,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    const format = args.format === undefined ? "docx" : args.format;
    try {
      const result = await service.export(actor, args.draft_id, format as WritingExportFormat, exec);
      return {
        draft_id: result.draftId,
        draft_revision: result.draftRevision,
        file_name: result.fileName,
        mime_type: result.mimeType,
        blocks: result.blocks,
        ...(result.assetId === undefined ? {} : { asset_id: result.assetId }),
        ...(result.assetName === undefined ? {} : { asset_name: result.assetName }),
      };
    } catch (cause) {
      throw describeExportBlocked(cause);
    }
  },
  presentResult: presentValue("公文导出", renderExported),
});

// ---------------------------------------------------------------------------
// 注册与受信身份解析
// ---------------------------------------------------------------------------

// 插件 ctx 由 registerOwTools 绑定（OW-10 index.ts 的 integration scope 装配）；
// execute 内懒解析服务，保证注册期不依赖服务就绪。模块级单引用 + 单挂载守卫，
// 不把 ctx 传入组件层。
let toolContext: Context | undefined;

function mountContext(): Context {
  if (toolContext === undefined) {
    throw new Error("ow/tools-not-mounted: official-writing 工具尚未挂载（缺少 registerOwTools 装配）。");
  }
  return toolContext;
}

function writing(): OfficialWritingService {
  // 先独立解析挂载（未挂载 → ow/tools-not-mounted，不得被吞改写为服务缺失）；
  // cordis 对未注册服务属性的读取会直接抛错（而非返回 undefined）：
  // 捕获后统一转领域错误，保持 loud 失败语义（不回退、不静默）。
  const ctx = mountContext();
  let service: OfficialWritingService | undefined;
  try {
    service = ctx.workdshOfficialWriting;
  } catch {
    service = undefined;
  }
  if (service === undefined) {
    throw new Error("ow/service-missing: workdshOfficialWriting 未装配（缺少 OfficialWritingService）。");
  }
  return service;
}

/**
 * 受信解析调用会话身份（经业务服务持有的 GovernanceAdapter；治理栈可选化
 * 子方案 §3.3——governed 走官方 identity.resolve，single-user 固定锚点 actor，
 * 无 ow/identity-missing 抛错路径）。sessionId 语义保留：无法确定会话时仍
 * loud 失败（single-user 下 sessionId 由 exec.agent 派生）。
 */
async function resolveSessionActor(exec: { agent?: { id: string | number }; signal: AbortSignal }): Promise<ActorContext> {
  exec.signal.throwIfAborted();
  const service = writing();
  const evidence = exec.agent === undefined ? undefined : { sessionId: String(exec.agent.id) };
  const current = await service.governance.resolveActor(evidence, exec.signal);
  const sessionId = current.sessionId ?? (exec.agent === undefined ? undefined : String(exec.agent.id));
  if (sessionId === undefined) {
    throw new Error("ow/session-required: 无法确定调用会话身份（受信解析失败且无 agent 上下文）。");
  }
  return current;
}

/**
 * 注册 OW-06 四工具 + OW-07 规范化工具 + OW-08 引用工具 + OW-09 导出工具。由
 * 插件装配 scope（OW-10 的 src/index.ts integration scope，inject: ['tools',
 * 'workdshOfficialWriting']）调用；重复注册直接拒绝。返回
 * 登记的工具名列表（供装配方断言）。
 */
export function registerOwTools(context: Context): string[] {
  if (toolContext !== undefined && toolContext !== context) {
    throw new Error("ow/tools-already-mounted: official-writing 工具只能挂载到一个插件实例。");
  }
  for (const name of OW_TOOL_NAMES) {
    if (context.tools.get(name) !== undefined) {
      throw new Error(`ow/tool-name-conflict: official-writing tool name already registered: ${name}`);
    }
  }
  toolContext = context;
  context.effect(() => () => {
    // 卸载时解除挂载，允许后续插件实例重新装配（dispose 后 mountContext 回到未挂载态）。
    if (toolContext === context) toolContext = undefined;
  });
  context.effect(() => context.tools.register(owOutline));
  context.effect(() => context.tools.register(owDraft));
  context.effect(() => context.tools.register(owContinue));
  context.effect(() => context.tools.register(owRewrite));
  context.effect(() => context.tools.register(owNormalize));
  context.effect(() => context.tools.register(owCite));
  context.effect(() => context.tools.register(owExport));
  return [...OW_TOOL_NAMES];
}
