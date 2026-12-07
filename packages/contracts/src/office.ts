/** Office v1 public DTOs. No SDK, storage implementation or runtime values. */
import type { ActorContext } from "./governance.js";
export type OfficeMark = "bold" | "italic" | "underline" | "strike";
export type OfficeTextStyle = {
  fontFamily?: string;
  fontSize?: number; // points
  color?: string; // #rrggbb
  backgroundColor?: string;
};
export type OfficeParagraphStyle = {
  alignment?: "left" | "center" | "right" | "justify";
  lineHeight?: number;
  indent?: number; // 0–6 steps
  /** 绝对左缩进（按默认字号折算的字符数，公文附件说明左空 2 字）。 */
  indentChars?: number;
  /** 悬挂缩进（按默认字号折算的字符数；续行对齐到该位置，公文抄送续行对齐冒号）。 */
  hangingChars?: number;
};
export type OfficeList = {
  type: "bullet" | "ordered";
  depth: number; // 0–5
  start?: number;
  continuation?: boolean; // another paragraph in the same list item
};
export interface OfficeRunInput {
  text: string;
  marks: OfficeMark[];
  style?: OfficeTextStyle;
}
export interface OfficeRun extends OfficeRunInput {
  runId: string;
}
export interface OfficeTableCell {
  colspan: number;
  rowspan: number;
  colwidth?: number[];
  header?: boolean;
  paragraphs: OfficeParagraphInput[];
}
export interface OfficeTable { rows: { cells: OfficeTableCell[] }[] }
export interface OfficeImage {
  src: string; // bounded embedded PNG/JPEG, never remote URL
  alt?: string;
  width: number;
  height: number;
  alignment?: "left" | "center" | "right";
}
export type OfficeChartType = "bar" | "line" | "pie" | "doughnut" | "area";
export interface OfficeChart {
  chartType: OfficeChartType;
  title?: string;
  categories: string[];
  series: { name: string; values: number[]; color?: string }[];
  width: number;
  height: number;
  alignment?: "left" | "center" | "right";
  legend?: "none" | "top" | "right" | "bottom" | "left";
  xAxisTitle?: string;
  yAxisTitle?: string;
}
export interface OfficeParagraphInput {
  type: "paragraph" | "heading";
  level?: number;
  runs: OfficeRunInput[];
  style?: OfficeParagraphStyle;
  list?: OfficeList;
}
export interface OfficeBlockInput extends Omit<OfficeParagraphInput, "type"> {
  type: "paragraph" | "heading" | "table" | "image" | "chart";
  table?: OfficeTable;
  image?: OfficeImage;
  chart?: OfficeChart;
  level?: number;
  runs: OfficeRunInput[];
  style?: OfficeParagraphStyle;
  list?: OfficeList;
}
export interface OfficeBlock extends Omit<OfficeBlockInput, "runs"> {
  blockId: string;
  runs: OfficeRun[];
}
export interface OfficeDocumentState {
  modelVersion: 1;
  blockIds: string[];
  blocks: Record<string, OfficeBlock>;
}
export type OfficeOperation =
  | {
      op: "document.insertBlocks";
      afterBlockId: string | null;
      blocks: (OfficeBlockInput & { clientRef: string })[];
    }
  | {
      op: "document.replaceBlock";
      blockId: string;
      expectedText: string;
      block: OfficeBlockInput;
    }
  | { op: "document.removeBlock"; blockId: string; expectedText: string };
export type OfficeOpenInput =
  | { source: "new"; title: string; operationId: string }
  | { source: "existing"; documentId: string }
  | { source: "import"; title: string; operationId: string; blocks: OfficeBlockInput[]; layout?: OfficeDocumentLayout };

/**
 * 公文/固定版式页面参数（GB/T 9704）。**单位**：页面几何用毫米，排版用磅。
 *
 * 落在 contracts 而不是某个插件里，是因为它的两个消费方分属不同包：
 * 处置侧（写作插件）按国标参数产出版式，生成侧（文档渲染器）按同一份参数写
 * OOXML。任何一侧私有一份都会让两壳的 Word 版式悄悄分叉。
 */
export interface OfficeLayoutFont {
  readonly eastAsia: string;
  readonly latin: string;
  readonly sizePt: number;
}

export interface OfficeLayoutTextPart {
  readonly text: string;
  readonly fontEastAsia: string;
  readonly sizePt: number;
}

export interface OfficeLayoutPageNumber {
  readonly format: "decimal";
  readonly fontEastAsia: string;
  readonly sizePt: number;
  /** outside = 奇数页右、偶数页左（公文页码位置）。 */
  readonly alignment: "outside" | "center";
  readonly decorator?: "一字线";
  /** 页码距正文下边缘的距离（毫米），由此推导页脚距离。 */
  readonly distanceFromBodyMm?: number;
}

/** 可选页面版式：省略即沿用历史默认值（A4、2.54cm 页边距、单倍行距）。 */
export interface OfficeDocumentLayout {
  readonly paper: { readonly widthMm: number; readonly heightMm: number };
  readonly marginMm: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
  /** 固定行距（`lineRule="exact"`），磅。 */
  readonly lineSpacingPt?: number;
  /** 首行缩进（按默认字号折算的字符数）。 */
  readonly firstLineIndentChars?: number;
  readonly defaultFont?: OfficeLayoutFont;
  readonly header?: OfficeLayoutTextPart;
  readonly footer?: OfficeLayoutTextPart;
  readonly pageNumber?: OfficeLayoutPageNumber;
}
export interface OfficeEditInput {
  documentId: string;
  baseRevision: number;
  operationId: string;
  operations: OfficeOperation[];
}
export interface OfficeReceipt {
  operationId: string;
  revision: number;
  status: "committed";
  ids: Record<string, string>;
}
export interface OfficeSnapshot {
  documentId: string;
  kind: "document";
  title: string;
  revision: number;
  state: OfficeDocumentState;
  generation: string;
}
export interface OfficeContentService {
  open(
    actor: ActorContext,
    input: OfficeOpenInput|OfficePresentationOpenInput|OfficeSpreadsheetOpenInput|OfficeHtmlOpenInput|OfficePdfOpenInput,
    signal?: AbortSignal,
  ): Promise<OfficeContentSnapshot>;
  read(
    actor: ActorContext,
    documentId: string,
    signal?: AbortSignal,
  ): Promise<OfficeContentSnapshot>;
  edit(
    actor: ActorContext,
    input: OfficeEditInput|OfficePresentationEditInput|OfficeSpreadsheetEditInput|OfficeHtmlEditInput|OfficePdfEditInput,
    signal?: AbortSignal,
  ): Promise<OfficeReceipt>;
  present(
    actor: ActorContext,
    documentId: string,
    signal?: AbortSignal,
  ): Promise<{
    requestId: string;
    documentId: string;
    revision: number;
    status: "requested";
  }>;
}

/** Adapter-owned native JSON, validated by the Office presentation provider. */
export interface OfficePresentationSnapshot extends Omit<OfficeSnapshot, "kind" | "state"> {
  kind: "presentation";
  state: {modelVersion: 1; deck: unknown; focusSlideId?: string};
}
export interface OfficeHtmlSnapshot extends Omit<OfficeSnapshot, "kind" | "state"> {
  kind: "html";
  state: {modelVersion:1;html:string};
}
export interface OfficeHtmlOpenInput {source:"new";kind:"html";title:string;operationId:string}
export interface OfficeHtmlEditInput extends Omit<OfficeEditInput,"operations"> {operations:{op:"html.replaceDocument";html:string}[]}
export type OfficeContentSnapshot = OfficeSnapshot | OfficePresentationSnapshot | OfficeSpreadsheetSnapshot | OfficeHtmlSnapshot | OfficePdfSnapshot;
export type OfficePresentationOpenInput = {
  source: "pptx";
  kind: "presentation";
  title: string;
  operationId: string;
  /** Internal service transport; model-facing tool reads via Harness fs. */
  bytes: string;
} | {
  source: "new";
  kind: "presentation";
  title: string;
  operationId: string;
  brief?: string;
}
export interface OfficePresentationEditInput extends Omit<OfficeEditInput, "operations"> {
  operations: unknown[]; // native adapter validates the exact operation union
}

export interface OfficeSpreadsheetCell {
  value?: string | number | boolean | null;
  formula?: string;
}
export interface OfficeSpreadsheetState {
  modelVersion: 1;
  sheetOrder: string[];
  sheets: Record<string, {sheetId: string; name: string; cells: Record<string, OfficeSpreadsheetCell>}>;
}
export interface OfficeSpreadsheetSnapshot extends Omit<OfficeSnapshot, "kind" | "state"> {
  kind: "spreadsheet";
  state: OfficeSpreadsheetState;
}
export interface OfficeSpreadsheetOpenInput {
  source: "new"; kind: "spreadsheet"; title: string; operationId: string;
}
export interface OfficeSpreadsheetEditInput extends Omit<OfficeEditInput, "operations"> {
  operations: unknown[];
}

export type OfficePdfElement = {id:string;x:number;y:number;width:number;height:number}&({type:"text";text:string;fontSize:number;lineHeight:number;color:string}|{type:"rectangle";fill:string});
export interface OfficePdfPage {id:string;width:number;height:number;background:string;elements:OfficePdfElement[]}
export interface OfficePdfSnapshot extends Omit<OfficeSnapshot,"kind"|"state"> {kind:"pdf";state:{modelVersion:1;pages:OfficePdfPage[]}}
export interface OfficePdfOpenInput {source:"new";kind:"pdf";title:string;operationId:string}
export interface OfficePdfEditInput extends Omit<OfficeEditInput,"operations"> {operations:({op:"pdf.insertPage";afterPageId:string|null;page:OfficePdfPage}|{op:"pdf.updatePage";pageId:string;page:OfficePdfPage}|{op:"pdf.removePage";pageId:string})[]}
