/**
 * OW-02 单位换算（issue-002）：全插件 mm/pt → twips 换算只经此模块，
 * 业务代码禁止手写 twips 常量（issue-002 Scope 禁止项）。
 */

/** 毫米 → twips。OOXML 页面几何（w:pgSz/w:pgMar 等）以 twips 计，1 mm = 1440 / 25.4 twips。 */
export const mmToTwips = (mm: number) => Math.round((mm * 1440) / 25.4);

/** 字号 pt → 半点。OOXML w:sz val 以半点计（1 pt = 2 half-points）。 */
export const ptToHalfPoints = (pt: number) => Math.round(pt * 2);

/**
 * 首行缩进：按当前字号把「字数」换算为 twips（1 字 = 1 × 字号 pt，1 pt = 20 twips）。
 * 签名为 issue-002 规定的 `charsToTwips(sizePt, chars)`。
 */
export const charsToTwips = (sizePt: number, chars: number) => Math.round(chars * sizePt * 20);

/** pt → mm（1 pt = 25.4 / 72 mm）。供版式校验把行距与版心尺寸放到同一单位比较。 */
export const ptToMm = (pt: number) => (pt * 25.4) / 72;
