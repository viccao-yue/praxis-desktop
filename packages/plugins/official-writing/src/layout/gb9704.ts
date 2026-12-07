/**
 * OW-02 GB/T 9704-2012 版式参数表（issue-002，方案 §4.2）。
 * 本表是公文版式的自有真源：每项带国标条款号注释，可对照正式标准文本复核。
 * 默认值即国标值；机关模板差异通过 `Gb9704Overrides` 覆盖传入，覆盖后仍须通过 validate。
 */

/** 字体参数：eastAsia 为中文字体，latin 为西文字体，sizePt 为字号（pt）。 */
export interface Gb9704Font {
  readonly eastAsia: string;
  readonly latin: string;
  readonly sizePt: number;
  readonly bold?: boolean;
}

/** GB/T 9704-2012 全部版式参数（方案 §4.2 参数表的 TS 表达）。 */
export interface Gb9704Params {
  /** 纸张（§5.1：A4 210mm × 297mm）。 */
  readonly paper: { readonly widthMm: number; readonly heightMm: number };
  /** 页边距 mm（§5.2.1：天头 37、订口 28；版心 156×225 反推出下 35、右 26）。 */
  readonly marginMm: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
  /** 版心尺寸 mm（§5.2.1：156mm × 225mm）。 */
  readonly textAreaMm: { readonly widthMm: number; readonly heightMm: number };
  /** 每面行数（§5.2.3：22 行，撑满版心）。 */
  readonly linesPerPage: number;
  /** 每行字数（§5.2.3：28 字）。 */
  readonly charsPerLine: number;
  /** 正文字体（§5.2.2：3 号仿宋；§5.2.4：黑色。3 号 = 16pt）。 */
  readonly bodyFont: Gb9704Font;
  /** 标题字体（§7.3.1 按惯例取 2 号方正小标宋简体，22pt，居中排版）。 */
  readonly titleFont: Gb9704Font;
  /** 一/二/三级标题（公文排版惯例，首版按 3 号黑体 / 3 号楷体 / 3 号仿宋加粗实现，可配置）。 */
  readonly headingFonts: { readonly level1: Gb9704Font; readonly level2: Gb9704Font; readonly level3: Gb9704Font };
  /** 行距（由 §5.2.3 推导：225mm ÷ 22 行 ≈ 10.23mm ≈ 固定值 29pt；33pt 与 22 行不自洽，不采纳）。 */
  readonly lineSpacingPt: number;
  /** 首行缩进（§5.2.3：2 字）。 */
  readonly firstLineIndentChars: number;
  /** 页码（§7.5：4 号半角宋体阿拉伯数字；一字线上距版心下边缘 7mm；单页居右空一字、双页居左空一字）。 */
  readonly pageNumber: {
    readonly format: "decimal";
    readonly fontEastAsia: string;
    readonly sizePt: number;
    /** outside = 单页码居右、双页码居左（与 office 契约同名语义一致）。 */
    readonly alignment: "outside";
    readonly decorator: "一字线";
    /** 一字线上沿距版心下边缘 7mm。 */
    readonly distanceFromBodyMm: number;
    /** 单/双页码与订口/翻口侧空一字。 */
    readonly edgeBlankChars: number;
  };
}

/** 机关模板差异覆盖项：全部可选，未提供的字段保持国标默认值。 */
export interface Gb9704Overrides {
  readonly paper?: { readonly widthMm?: number; readonly heightMm?: number };
  readonly marginMm?: { readonly top?: number; readonly right?: number; readonly bottom?: number; readonly left?: number };
  readonly textAreaMm?: { readonly widthMm?: number; readonly heightMm?: number };
  readonly linesPerPage?: number;
  readonly charsPerLine?: number;
  readonly bodyFont?: Partial<Gb9704Font>;
  readonly titleFont?: Partial<Gb9704Font>;
  readonly headingFonts?: {
    readonly level1?: Partial<Gb9704Font>;
    readonly level2?: Partial<Gb9704Font>;
    readonly level3?: Partial<Gb9704Font>;
  };
  readonly lineSpacingPt?: number;
  readonly firstLineIndentChars?: number;
  readonly pageNumber?: {
    readonly format?: "decimal";
    readonly fontEastAsia?: string;
    readonly sizePt?: number;
    readonly alignment?: "outside";
    readonly decorator?: "一字线";
    readonly distanceFromBodyMm?: number;
    readonly edgeBlankChars?: number;
  };
}

/** 国标默认参数（方案 §4.2 全表，条文号见各字段注释）。 */
export const DEFAULT_GB9704_PARAMS: Gb9704Params = {
  // GB/T 9704-2012 §5.1：公文用纸采用 A4（210mm × 297mm）。
  paper: { widthMm: 210, heightMm: 297 },
  // §5.2.1：天头（上白边）37mm、订口（左白边）28mm；版心 156×225 反推下白边 35mm、右白边 26mm。
  marginMm: { top: 37, right: 26, bottom: 35, left: 28 },
  // §5.2.1：版心 156mm × 225mm。
  textAreaMm: { widthMm: 156, heightMm: 225 },
  // §5.2.3：一般每面排 22 行，每行排 28 个字，撑满版心。
  linesPerPage: 22,
  charsPerLine: 28,
  // §5.2.2：正文用 3 号仿宋体字；§5.2.4：字色为黑色（由渲染方保证，参数只管字体字号）。
  bodyFont: { eastAsia: "仿宋_GB2312", latin: "Times New Roman", sizePt: 16 },
  // §7.3.1：标题用 2 号小标宋体字（方案按惯例取方正小标宋简体 22pt，居中）。
  titleFont: { eastAsia: "方正小标宋简体", latin: "Times New Roman", sizePt: 22 },
  // §5.2.2 / 公文排版惯例：一级标题 3 号黑体、二级 3 号楷体_GB2312、三/四级 3 号仿宋
  // （标准未要求加粗；加粗会把「1.……」类编号正文整句加粗，故 bold 为 false）。
  headingFonts: {
    level1: { eastAsia: "黑体", latin: "Times New Roman", sizePt: 16 },
    level2: { eastAsia: "楷体_GB2312", latin: "Times New Roman", sizePt: 16 },
    level3: { eastAsia: "仿宋_GB2312", latin: "Times New Roman", sizePt: 16, bold: false },
  },
  // §5.2.3 推导：225mm ÷ 22 行 ≈ 10.23mm/行 ≈ 固定值 29pt（方案 §4.2；33pt 使 22 行溢出版心，不采纳）。
  lineSpacingPt: 29,
  // §5.2.3：每段首行缩进 2 字。
  firstLineIndentChars: 2,
  // §7.5：页码用 4 号半角宋体阿拉伯数字，置于版心下边缘之下；一字线上距版心下边缘 7mm；
  // 数字左右各放一条一字线；单页码居右空一字，双页码居左空一字。
  pageNumber: {
    format: "decimal",
    fontEastAsia: "宋体",
    sizePt: 14,
    alignment: "outside",
    decorator: "一字线",
    distanceFromBodyMm: 7,
    edgeBlankChars: 1,
  },
};

/** 以国标默认值为基础套用机关覆盖项，返回完整参数（不校验，校验由 validate 执行）。 */
export function resolveGb9704Params(overrides?: Gb9704Overrides): Gb9704Params {
  const o = overrides;
  if (!o) return DEFAULT_GB9704_PARAMS;
  return {
    paper: { ...DEFAULT_GB9704_PARAMS.paper, ...o.paper },
    marginMm: { ...DEFAULT_GB9704_PARAMS.marginMm, ...o.marginMm },
    textAreaMm: { ...DEFAULT_GB9704_PARAMS.textAreaMm, ...o.textAreaMm },
    linesPerPage: o.linesPerPage ?? DEFAULT_GB9704_PARAMS.linesPerPage,
    charsPerLine: o.charsPerLine ?? DEFAULT_GB9704_PARAMS.charsPerLine,
    bodyFont: { ...DEFAULT_GB9704_PARAMS.bodyFont, ...o.bodyFont },
    titleFont: { ...DEFAULT_GB9704_PARAMS.titleFont, ...o.titleFont },
    headingFonts: {
      level1: { ...DEFAULT_GB9704_PARAMS.headingFonts.level1, ...o.headingFonts?.level1 },
      level2: { ...DEFAULT_GB9704_PARAMS.headingFonts.level2, ...o.headingFonts?.level2 },
      level3: { ...DEFAULT_GB9704_PARAMS.headingFonts.level3, ...o.headingFonts?.level3 },
    },
    lineSpacingPt: o.lineSpacingPt ?? DEFAULT_GB9704_PARAMS.lineSpacingPt,
    firstLineIndentChars: o.firstLineIndentChars ?? DEFAULT_GB9704_PARAMS.firstLineIndentChars,
    pageNumber: { ...DEFAULT_GB9704_PARAMS.pageNumber, ...o.pageNumber },
  };
}

/**
 * 机关模板覆盖项（2026-11-16 用户确认的导出版式，作为公文导出默认值）：
 * 页边距 上 3 / 下 2.5 / 左 2.9 / 右 2.7 cm；全文行距固定值 30 磅；标题前空 4 行
 * （块层实现）。版心随边距重推：宽 210−29−27=154mm、高 297−30−25=242mm；
 * 行列数按 30pt 行高（10.58mm）与 3 号（16pt=5.64mm）字宽取 23 行 / 27 字，
 * 通过 validate 的覆盖校验（23×30pt=243.4mm，与 242mm 差 1.4mm ≤ ±2mm）。
 */
export const ORG_GB9704_OVERRIDES: Gb9704Overrides = {
  marginMm: { top: 30, right: 27, bottom: 25, left: 29 },
  textAreaMm: { widthMm: 154, heightMm: 242 },
  lineSpacingPt: 30,
  linesPerPage: 23,
  charsPerLine: 27,
};
