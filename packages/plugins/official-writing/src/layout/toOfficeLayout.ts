/**
 * OW-02 参数映射（issue-002）：把 GB/T 9704 参数产出为 office 契约的 `OfficeDocumentLayout`
 * （OW-01 已落地的契约，`packages/contracts/src/office.ts`），字段与方案 §4.2 一一对应。
 * 本插件只产参数，docx 生成仍由 office 插件唯一拥有。
 */
import type { OfficeDocumentLayout } from "workdsh-contracts/office";
import type { Gb9704Params } from "./gb9704.js";

/**
 * 映射正文层参数：纸张、页边距、固定行距、首行缩进、正文字体与页码。
 * 标题与三级标题字体、页码「空一字」等参数在 office 契约中暂无对应字段，
 * 仍保留在 `Gb9704Params`，待后续 issue 扩契约后接入。
 */
export function toOfficeLayout(params: Gb9704Params): OfficeDocumentLayout {
  return {
    paper: { widthMm: params.paper.widthMm, heightMm: params.paper.heightMm },
    marginMm: {
      top: params.marginMm.top,
      right: params.marginMm.right,
      bottom: params.marginMm.bottom,
      left: params.marginMm.left,
    },
    lineSpacingPt: params.lineSpacingPt,
    firstLineIndentChars: params.firstLineIndentChars,
    defaultFont: {
      eastAsia: params.bodyFont.eastAsia,
      latin: params.bodyFont.latin,
      sizePt: params.bodyFont.sizePt,
    },
    pageNumber: {
      format: params.pageNumber.format,
      fontEastAsia: params.pageNumber.fontEastAsia,
      sizePt: params.pageNumber.sizePt,
      alignment: params.pageNumber.alignment,
      decorator: params.pageNumber.decorator,
      distanceFromBodyMm: params.pageNumber.distanceFromBodyMm,
    },
  };
}
