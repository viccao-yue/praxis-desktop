// src/layout/gb9704.ts
var DEFAULT_GB9704_PARAMS = {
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
  bodyFont: { eastAsia: "\u4EFF\u5B8B_GB2312", latin: "Times New Roman", sizePt: 16 },
  // §7.3.1：标题用 2 号小标宋体字（方案按惯例取方正小标宋简体 22pt，居中）。
  titleFont: { eastAsia: "\u65B9\u6B63\u5C0F\u6807\u5B8B\u7B80\u4F53", latin: "Times New Roman", sizePt: 22 },
  // §5.2.2 / 公文排版惯例：一级标题 3 号黑体、二级 3 号楷体_GB2312、三/四级 3 号仿宋
  // （标准未要求加粗；加粗会把「1.……」类编号正文整句加粗，故 bold 为 false）。
  headingFonts: {
    level1: { eastAsia: "\u9ED1\u4F53", latin: "Times New Roman", sizePt: 16 },
    level2: { eastAsia: "\u6977\u4F53_GB2312", latin: "Times New Roman", sizePt: 16 },
    level3: { eastAsia: "\u4EFF\u5B8B_GB2312", latin: "Times New Roman", sizePt: 16, bold: false }
  },
  // §5.2.3 推导：225mm ÷ 22 行 ≈ 10.23mm/行 ≈ 固定值 29pt（方案 §4.2；33pt 使 22 行溢出版心，不采纳）。
  lineSpacingPt: 29,
  // §5.2.3：每段首行缩进 2 字。
  firstLineIndentChars: 2,
  // §7.5：页码用 4 号半角宋体阿拉伯数字，置于版心下边缘之下；一字线上距版心下边缘 7mm；
  // 数字左右各放一条一字线；单页码居右空一字，双页码居左空一字。
  pageNumber: {
    format: "decimal",
    fontEastAsia: "\u5B8B\u4F53",
    sizePt: 14,
    alignment: "outside",
    decorator: "\u4E00\u5B57\u7EBF",
    distanceFromBodyMm: 7,
    edgeBlankChars: 1
  }
};
function resolveGb9704Params(overrides) {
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
      level3: { ...DEFAULT_GB9704_PARAMS.headingFonts.level3, ...o.headingFonts?.level3 }
    },
    lineSpacingPt: o.lineSpacingPt ?? DEFAULT_GB9704_PARAMS.lineSpacingPt,
    firstLineIndentChars: o.firstLineIndentChars ?? DEFAULT_GB9704_PARAMS.firstLineIndentChars,
    pageNumber: { ...DEFAULT_GB9704_PARAMS.pageNumber, ...o.pageNumber }
  };
}
var ORG_GB9704_OVERRIDES = {
  marginMm: { top: 30, right: 27, bottom: 25, left: 29 },
  textAreaMm: { widthMm: 154, heightMm: 242 },
  lineSpacingPt: 30,
  linesPerPage: 23,
  charsPerLine: 27
};

// src/layout/units.ts
var mmToTwips = (mm) => Math.round(mm * 1440 / 25.4);
var ptToHalfPoints = (pt) => Math.round(pt * 2);
var charsToTwips = (sizePt, chars) => Math.round(chars * sizePt * 20);
var ptToMm = (pt) => pt * 25.4 / 72;

// src/layout/validate.ts
var TEXT_AREA_TOLERANCE_MM = 1;
var LINE_COVERAGE_TOLERANCE_MM = 2;
var PAPER_EPS_MM = 1e-6;
var finite = (...nums) => nums.every((n) => Number.isFinite(n));
var fmt = (mm) => Number.isFinite(mm) ? String(Math.round(mm * 10) / 10) : String(mm);
function validateGb9704(params) {
  const violations = [];
  const { widthMm, heightMm } = params.paper;
  if (!finite(widthMm, heightMm) || Math.abs(widthMm - DEFAULT_GB9704_PARAMS.paper.widthMm) > PAPER_EPS_MM || Math.abs(heightMm - DEFAULT_GB9704_PARAMS.paper.heightMm) > PAPER_EPS_MM) {
    violations.push({
      rule: "paper-a4",
      message: `\u7EB8\u5F20\u5FC5\u987B\u4E3A A4\uFF08210mm \xD7 297mm\uFF0CGB/T 9704-2012 \xA75.1\uFF09\uFF0C\u58F0\u660E\u4E3A ${fmt(widthMm)}mm \xD7 ${fmt(heightMm)}mm`
    });
  }
  const derivedWidthMm = params.paper.widthMm - params.marginMm.left - params.marginMm.right;
  if (!finite(derivedWidthMm, params.textAreaMm.widthMm) || Math.abs(derivedWidthMm - params.textAreaMm.widthMm) > TEXT_AREA_TOLERANCE_MM) {
    violations.push({
      rule: "text-area-width",
      message: `\u7248\u5FC3\u5BBD\u53CD\u7B97\u4E0D\u7B26\uFF1A\u7EB8\u5BBD ${fmt(params.paper.widthMm)}mm \u2212 \u5DE6 ${fmt(params.marginMm.left)}mm \u2212 \u53F3 ${fmt(
        params.marginMm.right
      )}mm = ${fmt(derivedWidthMm)}mm\uFF0C\u4E0E\u58F0\u660E\u7248\u5FC3\u5BBD ${fmt(params.textAreaMm.widthMm)}mm \u76F8\u5DEE ${fmt(
        Math.abs(derivedWidthMm - params.textAreaMm.widthMm)
      )}mm\uFF08\u5BB9\u5DEE \xB1${TEXT_AREA_TOLERANCE_MM}mm\uFF09`
    });
  }
  const derivedHeightMm = params.paper.heightMm - params.marginMm.top - params.marginMm.bottom;
  if (!finite(derivedHeightMm, params.textAreaMm.heightMm) || Math.abs(derivedHeightMm - params.textAreaMm.heightMm) > TEXT_AREA_TOLERANCE_MM) {
    violations.push({
      rule: "text-area-height",
      message: `\u7248\u5FC3\u9AD8\u53CD\u7B97\u4E0D\u7B26\uFF1A\u7EB8\u9AD8 ${fmt(params.paper.heightMm)}mm \u2212 \u4E0A ${fmt(params.marginMm.top)}mm \u2212 \u4E0B ${fmt(
        params.marginMm.bottom
      )}mm = ${fmt(derivedHeightMm)}mm\uFF0C\u4E0E\u58F0\u660E\u7248\u5FC3\u9AD8 ${fmt(params.textAreaMm.heightMm)}mm \u76F8\u5DEE ${fmt(
        Math.abs(derivedHeightMm - params.textAreaMm.heightMm)
      )}mm\uFF08\u5BB9\u5DEE \xB1${TEXT_AREA_TOLERANCE_MM}mm\uFF09`
    });
  }
  const coveredHeightMm = ptToMm(params.linesPerPage * params.lineSpacingPt);
  if (!finite(coveredHeightMm, params.textAreaMm.heightMm) || Math.abs(coveredHeightMm - params.textAreaMm.heightMm) > LINE_COVERAGE_TOLERANCE_MM) {
    violations.push({
      rule: "line-count-coverage",
      message: `\u884C\u6570 \xD7 \u884C\u8DDD\u672A\u8986\u76D6\u7248\u5FC3\u9AD8\uFF1A${fmt(params.linesPerPage)} \u884C \xD7 ${fmt(params.lineSpacingPt)}pt = ${fmt(
        coveredHeightMm
      )}mm\uFF0C\u4E0E\u7248\u5FC3\u9AD8 ${fmt(params.textAreaMm.heightMm)}mm \u76F8\u5DEE ${fmt(
        Math.abs(coveredHeightMm - params.textAreaMm.heightMm)
      )}mm\uFF08\u5BB9\u5DEE \xB1${LINE_COVERAGE_TOLERANCE_MM}mm\uFF09`
    });
  }
  return violations;
}

// src/layout/toOfficeLayout.ts
function toOfficeLayout(params) {
  return {
    paper: { widthMm: params.paper.widthMm, heightMm: params.paper.heightMm },
    marginMm: {
      top: params.marginMm.top,
      right: params.marginMm.right,
      bottom: params.marginMm.bottom,
      left: params.marginMm.left
    },
    lineSpacingPt: params.lineSpacingPt,
    firstLineIndentChars: params.firstLineIndentChars,
    defaultFont: {
      eastAsia: params.bodyFont.eastAsia,
      latin: params.bodyFont.latin,
      sizePt: params.bodyFont.sizePt
    },
    pageNumber: {
      format: params.pageNumber.format,
      fontEastAsia: params.pageNumber.fontEastAsia,
      sizePt: params.pageNumber.sizePt,
      alignment: params.pageNumber.alignment,
      decorator: params.pageNumber.decorator,
      distanceFromBodyMm: params.pageNumber.distanceFromBodyMm
    }
  };
}

// src/layout/index.ts
function checkLayout(overrides) {
  const params = resolveGb9704Params(overrides);
  const violations = validateGb9704(params);
  return { ok: violations.length === 0, params: toOfficeLayout(params), violations };
}
export {
  DEFAULT_GB9704_PARAMS,
  LINE_COVERAGE_TOLERANCE_MM,
  ORG_GB9704_OVERRIDES,
  TEXT_AREA_TOLERANCE_MM,
  charsToTwips,
  checkLayout,
  mmToTwips,
  ptToHalfPoints,
  ptToMm,
  resolveGb9704Params,
  toOfficeLayout,
  validateGb9704
};
