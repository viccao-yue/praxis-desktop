/**
 * OW-03 通用规则（issue-003）：移植 `gongwen-skill@2.15.0` rules/official/_common.yaml（MIT, (c) 2026 Jose AI）
 * 中可在结构化文本块上表达的**语言规范化**规则，并为上游仅有 FIX 动作（无 CHK 断言）的文本清理补配断言。
 * 只移植声明式数据与提示文案；断言执行由 engine.ts 以纯 TS 实现，不复制上游 Python 代码。
 *
 * 移植判定原则：本引擎输入为结构化块（纯文本，无字体/边距/对齐等版式属性），
 * 版式类检查归 OW-02 版式引擎（GB/T 9704-2012 参数表）与 office 契约，不在此移植（清单见文件末尾）。
 */

import type { NormRule } from "./types.js";

/** 通用规则（所有文种共享）。 */
export const COMMON_RULES: readonly NormRule[] = [
  // 标题必备（CHK-OW101）
  // 来源：GB/T 9704-2012 §7.3.1（标题为公文必备要素）；上游 _common.yaml 无对应 CHK 规则
  // （其 title 系列检查隐含标题存在），本条为导出闸门（P0 阻断）补配的断言。
  {
    id: "CHK-OW101",
    severity: "P0",
    field: "title",
    expected: { kind: "required" },
    message: "公文应有标题（GB/T 9704-2012 §7.3.1）",
  },

  // 半角标点（CHK-OW001）
  // 来源：上游 FIX-C019 normalize_punctuation（target: all）。上游为无条件修复动作、无 CHK 断言，
  // 本条为其补配的检查断言；修复语义一致：中文语境半角标点转全角。
  // 口径（自定，保守）：仅当半角标点与汉字相邻时判定违规——「1.」序号（数字后句点）与小数点不受影响。
  // 引号类（""''）不在首版口径内（正文引用场景多，误报风险高）。
  {
    id: "CHK-OW001",
    severity: "P1",
    field: "all",
    expected: { kind: "fullWidthPunctuation" },
    message: "中文语境应使用全角标点（，。；：？！（）），不应混用半角标点",
    fix: { kind: "normalizePunctuation" },
  },

  // 多余空白（CHK-OW002）
  // 来源：上游 FIX-C004 remove_extra_spaces（target: all）。本条为其补配的检查断言：
  // 结构化块中首行缩进是版式属性，文本层出现制表符/连续空格/全角空格/首尾空白即视为伪缩进残留。
  {
    id: "CHK-OW002",
    severity: "P2",
    field: "all",
    expected: { kind: "noExtraWhitespace" },
    message: "正文不应含制表符、连续空格、全角空格或首尾空白（首行缩进由版式参数保证）",
    fix: { kind: "collapseWhitespace" },
  },

  // 标题序号体系（CHK-OW003）
  // 来源：上游 FIX-C020 normalize_headings + numbering_systems.chinese（法定公文：一、／（一）／1.／（1））。
  // 收窄说明：只矫正**已有**序号前缀的形状错误，不为无序号标题自动插入序号（无法区分有意省略）。
  {
    id: "CHK-OW003",
    severity: "P1",
    field: "heading",
    expected: { kind: "chineseNumbering" },
    message: "标题序号应遵循中文序号体系：一、／（一）／1.／（1）",
    fix: { kind: "renumberHeadings" },
  },

  // 空段落（CHK-OW004）
  // 来源：上游 FIX-C005 remove_extra_blank_lines（target: all）的文本层投影：
  // 结构化块模型中「空行」即空文本段落块；签名/日期等块间距由版式负责，不在文本层插空行。
  {
    id: "CHK-OW004",
    severity: "P2",
    field: "body",
    expected: { kind: "noEmptyParagraphs" },
    message: "正文不应保留空段落或多余空行",
    fix: { kind: "removeEmptyParagraphs" },
  },

  // 称谓/主送机关格式（CHK-OW005）
  // 来源：上游 CHK-C041 称呼段格式检查（P2）的文本层投影——其对齐/缩进断言为版式属性不移植，
  // 「顶格」「冒号结尾」可表达为文本断言；修复对应上游 FIX-C041 fix_paragraph_type salutation。
  {
    id: "CHK-OW005",
    severity: "P2",
    field: "salutation",
    expected: { kind: "salutationFormat" },
    message: "称谓段（如「尊敬的各位领导」「各科室」）应顶格编排并以全角冒号结尾",
    fix: { kind: "normalizeSalutation" },
  },

  // 成文日期格式（CHK-OW006）
  // 来源：上游 date.format 模板数据（"YYYY年MM月DD日"）；GB/T 9704-2012 §7.3.6 成文日期用阿拉伯数字。
  // 上游对日期只有字体/对齐 CHK（版式，不移植），本条为格式断言补配；修复仅做分隔符归一（2026.10.25 → 2026年10月25日）。
  {
    id: "CHK-OW006",
    severity: "P1",
    field: "date",
    expected: { kind: "dateCn" },
    message: "成文日期应采用「YYYY年M月D日」阿拉伯数字格式（GB/T 9704-2012 §7.3.6）",
    fix: { kind: "normalizeDate" },
  },

  // Markdown 残留（CHK-OW007）
  // 来源：上游 FIX-C030 convert_markdown（优先执行的修复动作）。本条为其补配的检查断言：
  // 行首 # 标题符、行首 -/*/+ 列表符、** 加粗。数字列表「1. 」与三级序号体系重合，不在判定范围。
  {
    id: "CHK-OW007",
    severity: "P2",
    field: "all",
    expected: { kind: "noMarkdownResidue" },
    message: "正文不应残留 Markdown 标记（行首 #、行首 - 列表符、** 加粗）",
    fix: { kind: "stripMarkdown" },
  },

  // ---------------------------------------------------------------------------
  // 未移植清单（_common.yaml 其余规则及原因）——与 NOTICE 汇总一致，此处逐条可对照：
  //
  // | 上游 ID | 内容 | 不移植原因 |
  // | --- | --- | --- |
  // | CHK-C001~C003, C011, C018 | 页边距 2.8/2.7cm、A4 纸张 | 版式属性归 OW-02 版式引擎；且上游默认值与 GB/T 9704-2012（天头 37mm/订口 28mm）不一致，方案 §3 明确不采纳其默认值 |
  // | CHK-C004~C005, C009~C010, C014~C015, C019~C020 | 正文字体/字号、各级标题字体/字号 | 字体/字号为版式属性（OW-02 参数表 + office 契约 defaultFont），块模型无字体属性 |
  // | CHK-C006, C032~C033, C035, C037, C049 | 行距 33pt | 版式属性；33pt 与「22 行撑满版心」不自洽，OW-02 取 29pt 并校验，不采纳上游值 |
  // | CHK-C012~C013, C021~C022, C025, C027, C036, C038, C050 | 缩进/对齐/加粗类 | 对齐、缩进、加粗均为版式属性，由 office 契约 layout 与 OW-02 负责 |
  // | CHK-C016~C017, C026, C028, C039~C041, C043~C046 | 署名/日期/主送/抄送/导语/过渡/会议日期段的字体对齐加粗 | 同上（其中 CHK-C041 的文本层投影已并入 CHK-OW005） |
  // | CHK-C023~C024, C029 | 页码字体/位置/字号 | 页码由 office 契约 pageNumber（OW-01）与 OW-02 参数拥有，块模型不可达 |
  // | CHK-C030 | 正文加粗范围 | 加粗为版式属性 |
  // | CHK-C042 | 导语段首句加粗 | 加粗为版式属性 |
  // | CHK-C047~C048 | 四级标题字体/字号 | 版式属性 |
  // | CHK-C051~C058 | 表格样式（表头/表体/单元格边距） | 块模型首版无表格块 |
  // | CHK-TBX001 | 文本框内容非空（红头/发文字号） | docx 结构层检查，结构化块模型不可达；版头属后置范围（方案 §14.1） |
  // | CHK-R002（request.yaml） | 一文一事 | 语义判断超出声明式断言能力，交由模型与人工审查 |
  // | title_spec / blank_line_rules / doc_title 等模板配置 | 标题字数上限、空行插入、字体字号配置 | 属模板配置与写作约束，非检查规则（标题生成由写作流程负责） |
  // | FIX 规则中 set_font/set_size/set_alignment/set_page_margins/set_page_number/set_table_style 等 | 版式修复 | 版式由 OW-02 参数表与 office 契约负责，不在语言层修 |
  // | FIX-N001（notice.yaml，ref CHK-N001 → normalize_headings） | 结语检查映射到标题归一 | 上游配置错误（动作与检查无关），不移植 |
  // ---------------------------------------------------------------------------
];
