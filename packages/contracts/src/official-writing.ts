/** Official-writing v1 public DTOs. Types only — no storage, service or runtime values. */
import type { ResourceOwner } from "./governance.js";
import type { KbCitation } from "./knowledge.js";

/** 复用知识库引用类型（方案 §7：草稿引用与引用绑定共用）。 */
export type { KbCitation };

/**
 * 公文文种（OW-04，方案 §7）：已知子集 + 开放字符串。
 * 已知子集只是「首版已登记文种」的便捷字面量，取值真源是 official-writing 插件
 * `src/domain/doc-type.ts` 的静态登记表；未登记键经开放字符串进入本契约，但会被
 * 插件以领域错误明确拒绝（`ow/doc-type-unknown`），不静默接受。
 * 新增文种走插件登记表配置并在文档记录，不把参考实现的键名直接暴露为本契约。
 */
export type OfficialDocType =
  | "notice"
  | "report"
  | "request"
  | "reply"
  | "minutes"
  | "briefing"
  | "summary"
  | "letter"
  | "response"
  | (string & {});

/**
 * 写作会话（方案 §7）：公文类型 + 主题（事由）的一等工作对象。
 * `subject` 由 official-writing 插件拥有并持久化（存储域接线见 OW-05）；
 * `owner` 携带组织与所有权，供跨组织拒绝与授权检查复用（OW-05+）。
 * 时间字段为 ISO 8601 字符串。
 */
export interface WritingSession {
  readonly id: string;
  readonly docType: OfficialDocType;
  readonly subject: string;
  readonly owner: ResourceOwner;
  /** 当前生效草稿（提纲/草稿修订接线见 OW-06）；未生成时缺省。 */
  readonly currentDraftId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * 提纲的一节（方案 §7 `Outline.sections` 同形：节标题 + 要点）。
 * 与插件 `OfficialDocSkeletonSection`（doc-type 登记表骨架）同形，契约不自引插件类型。
 */
export interface OutlineSection {
  readonly title: string;
  readonly points: readonly string[];
}

/**
 * 提纲（方案 §7，OW-05 落库）：会话内由 `proposeOutline`（OW-06）产出并按对象存为
 * `Outline` 修订。`revision` 与草稿同语义——单调递增、只追加不改写。
 */
export interface Outline {
  readonly id: string;
  readonly sessionId: string;
  readonly revision: number;
  readonly sections: readonly OutlineSection[];
}

/**
 * 草稿（方案 §7，OW-05 落库）。`number` 是会话内的稿号（第几稿，服务端分配）；
 * `revision` 是同一草稿的修订号（人工编辑/改写的乐观并发基线，只追加、单调递增，
 * 历史修订保留）。正文以 Markdown/结构化文本存储；引用复用知识库 `KbCitation`；
 * 规范化报告与修订绑定（`NormReport.draftRevision`），避免旧报告被当作现状。
 */
export interface Draft {
  readonly id: string;
  readonly sessionId: string;
  readonly number: number;
  readonly revision: number;
  readonly content: string;
  readonly citations: readonly KbCitation[];
  readonly normReport?: NormReport;
  /** 优化来源稿号（2026-11-16）：本版本由该稿号版本优化生成时记录，其他生成路径缺省。 */
  readonly optimizedFrom?: number;
  readonly createdAt: string;
}

/**
 * 规范化报告（方案 §7，OW-05 落库为草稿修订的伴随对象）。`severity` 是
 * P0/P1/P2 的契约映射（error/warn/info）；报告与草稿修订绑定
 * （`draftId` + `draftRevision`），旧修订的报告不得被当作新修订的现状。
 */
export interface NormReport {
  readonly draftId: string;
  readonly draftRevision: number;
  readonly issues: readonly NormIssue[];
  readonly summary: { readonly errors: number; readonly warnings: number; readonly infos: number };
}

/** 规范化报告的单条问题（方案 §7 同形）。 */
export interface NormIssue {
  /** 规则 ID（CHK-C0xx / CHK-TBX001 形态；真源是插件 `src/rules/`）。 */
  readonly rule: string;
  readonly severity: "info" | "warn" | "error";
  readonly message: string;
  readonly location?: {
    readonly blockId?: string;
    readonly paragraph?: number;
    readonly range?: readonly [number, number];
  };
  readonly fixable: boolean;
}

/**
 * 引用绑定（OW-05 落库）：一次 KB 材料进入某草稿修订的持久记录（方案 §10 OW-05
 * 领域对象之一）。`citation` 复用知识库 `KbCitation`（指向 library 资产为正文真源）；
 * 绑定只追加，指向的草稿修订必须已存在。
 */
export interface CitationBinding {
  readonly id: string;
  readonly sessionId: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly citation: KbCitation;
  readonly boundAt: string;
}
