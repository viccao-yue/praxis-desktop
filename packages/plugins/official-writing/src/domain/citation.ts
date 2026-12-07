/**
 * OW-05 引用领域对象（issue-005，方案 §7 / §10）：`KbCitation` 的结构校验与
 * `CitationBinding` 构造。`KbCitation` 复用知识库契约类型；本模块只做结构校验
 * （ID 非空、score 为非负有限数），不解释 score 语义（BM25/RRF 口径归知识库）。
 */
import { randomUUID } from "node:crypto";
import type { CitationBinding, KbCitation } from "workdsh-contracts/official-writing";
import { OfficialWritingError } from "./errors.js";

/** `KbCitation` 的可构造形态（与知识库契约同形；role 为 2026-11-04 双模式加性字段）。 */
export interface KbCitationInput {
  readonly documentId: string;
  readonly assetId: string;
  readonly revisionId: string;
  readonly chunkId: string;
  readonly name: string;
  readonly location?: string;
  readonly excerpt: string;
  readonly score: number;
  /** 材料角色：`cite`＝参考资料（默认），`imitate`＝仿写范文。非法值按缺省 cite 处理。 */
  readonly role?: "cite" | "imitate";
}

const CITATION_ID_FIELDS = [
  ["documentId", "文档 ID"],
  ["assetId", "资产 ID"],
  ["revisionId", "修订 ID"],
  ["chunkId", "块 ID"],
  ["name", "文档名"],
] as const;

/** 校验单条引用结构；非法输入以 `ow/citation-invalid` 明确拒绝。 */
export function validateCitation(input: unknown): KbCitation {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new OfficialWritingError("ow/citation-invalid", "引用必须是对象。");
  }
  const citation = input as Partial<KbCitationInput>;
  for (const [field, label] of CITATION_ID_FIELDS) {
    const value = citation[field];
    if (typeof value !== "string" || value.trim() === "") {
      throw new OfficialWritingError("ow/citation-invalid", `引用的${label}（${field}）不能为空。`);
    }
  }
  if (typeof citation.excerpt !== "string") {
    throw new OfficialWritingError("ow/citation-invalid", "引用的 excerpt 必须是字符串。");
  }
  if (typeof citation.score !== "number" || !Number.isFinite(citation.score) || citation.score < 0) {
    throw new OfficialWritingError("ow/citation-invalid", "引用的 score 必须为非负有限数。");
  }
  if (citation.location !== undefined && typeof citation.location !== "string") {
    throw new OfficialWritingError("ow/citation-invalid", "引用的 location 必须是字符串。");
  }
  // 角色（2026-11-04 双模式）：仅接受枚举值，非法/缺省按 cite——旧数据零兼容成本。
  const role = citation.role === "imitate" ? "imitate" : "cite";
  return {
    documentId: citation.documentId as string,
    assetId: citation.assetId as string,
    revisionId: citation.revisionId as string,
    chunkId: citation.chunkId as string,
    name: citation.name as string,
    location: citation.location,
    excerpt: citation.excerpt,
    score: citation.score,
    ...(role === "imitate" ? { role } : {}),
  };
}

export interface CreateCitationBindingInput {
  readonly sessionId: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly citation: KbCitationInput;
  /** 绑定 ID；缺省生成 `ow-cite-<uuid>`（测试可注入固定值）。 */
  readonly id?: string;
  /** 绑定时间戳（ISO）；缺省取当前时间（测试可注入固定值）。 */
  readonly now?: string;
}

/**
 * 构造引用绑定：校验引用结构与修订号；`sessionId`/`draftId` 由存储层以已加载记录
 * 回填核对（外键式约束），构造层只要求非空。
 */
export function createCitationBinding(input: CreateCitationBindingInput): CitationBinding {
  const citation = validateCitation(input.citation);
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  const draftId = typeof input.draftId === "string" ? input.draftId.trim() : "";
  if (sessionId === "" || draftId === "") {
    throw new OfficialWritingError("ow/citation-invalid", "引用绑定必须携带 sessionId 与 draftId。");
  }
  if (!Number.isInteger(input.draftRevision) || input.draftRevision < 1) {
    throw new OfficialWritingError("ow/citation-invalid", `引用绑定的草稿修订号必须为正整数，收到 ${input.draftRevision}。`);
  }
  return {
    id: input.id ?? `ow-cite-${randomUUID()}`,
    sessionId,
    draftId,
    draftRevision: input.draftRevision,
    citation,
    boundAt: input.now ?? new Date().toISOString(),
  };
}
