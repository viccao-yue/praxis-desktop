// src/rules/severity.ts
var SEVERITY_TO_LEVEL = Object.freeze({
  P0: "error",
  P1: "warn",
  P2: "info"
});

// src/rules/common.ts
var COMMON_RULES = [
  // 标题必备（CHK-OW101）
  // 来源：GB/T 9704-2012 §7.3.1（标题为公文必备要素）；上游 _common.yaml 无对应 CHK 规则
  // （其 title 系列检查隐含标题存在），本条为导出闸门（P0 阻断）补配的断言。
  {
    id: "CHK-OW101",
    severity: "P0",
    field: "title",
    expected: { kind: "required" },
    message: "\u516C\u6587\u5E94\u6709\u6807\u9898\uFF08GB/T 9704-2012 \xA77.3.1\uFF09"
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
    message: "\u4E2D\u6587\u8BED\u5883\u5E94\u4F7F\u7528\u5168\u89D2\u6807\u70B9\uFF08\uFF0C\u3002\uFF1B\uFF1A\uFF1F\uFF01\uFF08\uFF09\uFF09\uFF0C\u4E0D\u5E94\u6DF7\u7528\u534A\u89D2\u6807\u70B9",
    fix: { kind: "normalizePunctuation" }
  },
  // 多余空白（CHK-OW002）
  // 来源：上游 FIX-C004 remove_extra_spaces（target: all）。本条为其补配的检查断言：
  // 结构化块中首行缩进是版式属性，文本层出现制表符/连续空格/全角空格/首尾空白即视为伪缩进残留。
  {
    id: "CHK-OW002",
    severity: "P2",
    field: "all",
    expected: { kind: "noExtraWhitespace" },
    message: "\u6B63\u6587\u4E0D\u5E94\u542B\u5236\u8868\u7B26\u3001\u8FDE\u7EED\u7A7A\u683C\u3001\u5168\u89D2\u7A7A\u683C\u6216\u9996\u5C3E\u7A7A\u767D\uFF08\u9996\u884C\u7F29\u8FDB\u7531\u7248\u5F0F\u53C2\u6570\u4FDD\u8BC1\uFF09",
    fix: { kind: "collapseWhitespace" }
  },
  // 标题序号体系（CHK-OW003）
  // 来源：上游 FIX-C020 normalize_headings + numbering_systems.chinese（法定公文：一、／（一）／1.／（1））。
  // 收窄说明：只矫正**已有**序号前缀的形状错误，不为无序号标题自动插入序号（无法区分有意省略）。
  {
    id: "CHK-OW003",
    severity: "P1",
    field: "heading",
    expected: { kind: "chineseNumbering" },
    message: "\u6807\u9898\u5E8F\u53F7\u5E94\u9075\u5FAA\u4E2D\u6587\u5E8F\u53F7\u4F53\u7CFB\uFF1A\u4E00\u3001\uFF0F\uFF08\u4E00\uFF09\uFF0F1.\uFF0F\uFF081\uFF09",
    fix: { kind: "renumberHeadings" }
  },
  // 空段落（CHK-OW004）
  // 来源：上游 FIX-C005 remove_extra_blank_lines（target: all）的文本层投影：
  // 结构化块模型中「空行」即空文本段落块；签名/日期等块间距由版式负责，不在文本层插空行。
  {
    id: "CHK-OW004",
    severity: "P2",
    field: "body",
    expected: { kind: "noEmptyParagraphs" },
    message: "\u6B63\u6587\u4E0D\u5E94\u4FDD\u7559\u7A7A\u6BB5\u843D\u6216\u591A\u4F59\u7A7A\u884C",
    fix: { kind: "removeEmptyParagraphs" }
  },
  // 称谓/主送机关格式（CHK-OW005）
  // 来源：上游 CHK-C041 称呼段格式检查（P2）的文本层投影——其对齐/缩进断言为版式属性不移植，
  // 「顶格」「冒号结尾」可表达为文本断言；修复对应上游 FIX-C041 fix_paragraph_type salutation。
  {
    id: "CHK-OW005",
    severity: "P2",
    field: "salutation",
    expected: { kind: "salutationFormat" },
    message: "\u79F0\u8C13\u6BB5\uFF08\u5982\u300C\u5C0A\u656C\u7684\u5404\u4F4D\u9886\u5BFC\u300D\u300C\u5404\u79D1\u5BA4\u300D\uFF09\u5E94\u9876\u683C\u7F16\u6392\u5E76\u4EE5\u5168\u89D2\u5192\u53F7\u7ED3\u5C3E",
    fix: { kind: "normalizeSalutation" }
  },
  // 成文日期格式（CHK-OW006）
  // 来源：上游 date.format 模板数据（"YYYY年MM月DD日"）；GB/T 9704-2012 §7.3.6 成文日期用阿拉伯数字。
  // 上游对日期只有字体/对齐 CHK（版式，不移植），本条为格式断言补配；修复仅做分隔符归一（2026.10.25 → 2026年10月25日）。
  {
    id: "CHK-OW006",
    severity: "P1",
    field: "date",
    expected: { kind: "dateCn" },
    message: "\u6210\u6587\u65E5\u671F\u5E94\u91C7\u7528\u300CYYYY\u5E74M\u6708D\u65E5\u300D\u963F\u62C9\u4F2F\u6570\u5B57\u683C\u5F0F\uFF08GB/T 9704-2012 \xA77.3.6\uFF09",
    fix: { kind: "normalizeDate" }
  },
  // Markdown 残留（CHK-OW007）
  // 来源：上游 FIX-C030 convert_markdown（优先执行的修复动作）。本条为其补配的检查断言：
  // 行首 # 标题符、行首 -/*/+ 列表符、** 加粗。数字列表「1. 」与三级序号体系重合，不在判定范围。
  {
    id: "CHK-OW007",
    severity: "P2",
    field: "all",
    expected: { kind: "noMarkdownResidue" },
    message: "\u6B63\u6587\u4E0D\u5E94\u6B8B\u7559 Markdown \u6807\u8BB0\uFF08\u884C\u9996 #\u3001\u884C\u9996 - \u5217\u8868\u7B26\u3001** \u52A0\u7C97\uFF09",
    fix: { kind: "stripMarkdown" }
  }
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

// src/rules/types/notice.ts
var NOTICE_RULES = [
  // 来源：notice.yaml CHK-N001（P2, ending.check, expected: 包含规范结语）
  {
    id: "CHK-N001",
    severity: "P2",
    field: "ending",
    expected: { kind: "containsAny", values: ["\u7279\u6B64\u901A\u77E5"] },
    message: "\u901A\u77E5\u5E94\u4EE5\u300C\u7279\u6B64\u901A\u77E5\u300D\u7B49\u89C4\u8303\u7ED3\u8BED\u7ED3\u5C3E"
  },
  // 来源：notice.yaml CHK-N002（P1, title.pattern, expected: 包含「关于」和「通知」）
  {
    id: "CHK-N002",
    severity: "P1",
    field: "title",
    expected: { kind: "containsAll", values: ["\u5173\u4E8E", "\u901A\u77E5"] },
    message: "\u901A\u77E5\u6807\u9898\u5E94\u4E3A\u300C\u5173\u4E8E\u2026\u2026\u7684\u901A\u77E5\u300D\u683C\u5F0F"
  },
  // 来源：notice.yaml CHK-N003（P1, content.notice_items, expected: 通知事项明确）
  // 要素完整性为声明式启发检查（关键词组），语义充分性最终由模型与人工把关。
  {
    id: "CHK-N003",
    severity: "P1",
    field: "body",
    expected: {
      kind: "keywordGroups",
      minGroups: 3,
      groups: [
        ["\u4E8B\u9879", "\u73B0\u5C06", "\u51B3\u5B9A", "\u5B89\u6392", "\u901A\u77E5\u5982\u4E0B"],
        // 事项
        ["\u65F6\u95F4", "\u5179\u5B9A\u4E8E", "\u81EA", "\u8D77", "\u53EC\u5F00", "\u4E3E\u884C", "\u5F00\u5C55", "\u4E3E\u529E"],
        // 时间
        ["\u5730\u70B9", "\u5728", "\u5730\u5740", "\u4F1A\u573A", "\u4F1A\u8BAE\u5BA4"],
        // 地点
        ["\u8981\u6C42", "\u8BF7", "\u52A1\u5FC5", "\u5E94\u5F53", "\u6309\u7167", "\u9075\u7167"]
        // 要求
      ]
    },
    message: "\u901A\u77E5\u5E94\u660E\u786E\u544A\u77E5\u4E8B\u9879\u3001\u65F6\u95F4\u3001\u5730\u70B9\u3001\u8981\u6C42\u7B49\u8981\u7D20"
  }
];

// src/rules/types/report.ts
var REPORT_RULES = [
  // 来源：report.yaml CHK-RPT001（P2, ending.check, expected: 包含规范结语）
  {
    id: "CHK-RPT001",
    severity: "P2",
    field: "ending",
    expected: { kind: "containsAny", values: ["\u7279\u6B64\u62A5\u544A"] },
    message: "\u62A5\u544A\u5E94\u4EE5\u300C\u7279\u6B64\u62A5\u544A\u300D\u7B49\u89C4\u8303\u7ED3\u8BED\u7ED3\u5C3E"
  },
  // 来源：report.yaml CHK-RPT002（P1, content.report_items, expected: 报告内容完整）
  // 要素完整性为声明式启发检查（关键词组），语义充分性最终由模型与人工把关。
  {
    id: "CHK-RPT002",
    severity: "P1",
    field: "body",
    expected: {
      kind: "keywordGroups",
      minGroups: 3,
      groups: [
        ["\u60C5\u51B5", "\u5B8C\u6210", "\u5F00\u5C55", "\u8FDB\u5C55", "\u603B\u7ED3", "\u63A8\u8FDB"],
        // 工作情况
        ["\u95EE\u9898", "\u4E0D\u8DB3", "\u6B20\u7F3A", "\u8584\u5F31", "\u5B58\u5728"],
        // 存在问题
        ["\u4E0B\u4E00\u6B65", "\u4E0B\u6B65", "\u6253\u7B97", "\u8BA1\u5212", "\u62DF", "\u5C06"]
        // 下步打算
      ]
    },
    message: "\u62A5\u544A\u5E94\u5305\u542B\u5DE5\u4F5C\u60C5\u51B5\u3001\u5B58\u5728\u95EE\u9898\u3001\u4E0B\u6B65\u6253\u7B97"
  },
  // 来源：report.yaml CHK-RPT003（P2, title.pattern, expected: 包含「报告」字样）
  {
    id: "CHK-RPT003",
    severity: "P2",
    field: "title",
    expected: { kind: "containsAll", values: ["\u62A5\u544A"] },
    message: "\u62A5\u544A\u6807\u9898\u5E94\u5305\u542B\u300C\u5173\u4E8E\u2026\u2026\u7684\u62A5\u544A\u300D\u683C\u5F0F"
  }
];

// src/rules/types/request.ts
var REQUEST_RULES = [
  // 来源：request.yaml CHK-R001（P0, ending.check, expected: 使用「妥否，请批示」等）
  // 上游 message 引用的两个结语原样移植；containsAny 为子串判定，结语带句号（「妥否，请批示。」）不影响命中。
  {
    id: "CHK-R001",
    severity: "P0",
    field: "ending",
    expected: { kind: "containsAny", values: ["\u59A5\u5426\uFF0C\u8BF7\u6279\u793A", "\u4EE5\u4E0A\u8BF7\u793A\uFF0C\u8BF7\u4E88\u6279\u590D"] },
    message: "\u8BF7\u793A\u5E94\u4EE5\u300C\u59A5\u5426\uFF0C\u8BF7\u6279\u793A\u300D\u300C\u4EE5\u4E0A\u8BF7\u793A\uFF0C\u8BF7\u4E88\u6279\u590D\u300D\u7B49\u7ED3\u8BED\u7ED3\u5C3E"
  },
  // 来源：request.yaml CHK-R003（P1, header.recipient, expected: 主送一个上级机关）
  // 文本层投影：主送机关（称谓块）数量 ≤ 1；保留哪个属语义选择，不可自动修复。
  // 上游字段 header.recipient 对应本引擎的 salutation 块。
  {
    id: "CHK-R003",
    severity: "P1",
    field: "salutation",
    expected: { kind: "blockCountMax", max: 1 },
    message: "\u8BF7\u793A\u4E00\u822C\u53EA\u5199\u4E00\u4E2A\u4E3B\u9001\u673A\u5173"
  }
  // CHK-R002（P1, content.single_topic, 一文一事）：未移植——「一事」的判定是语义层面，
  // 声明式断言无法可靠表达；交由模型与人工审查（未移植清单见 NOTICE 与 common.ts）。
];

// src/rules/engine.ts
var DOC_TYPE_RULES = Object.freeze({
  notice: NOTICE_RULES,
  report: REPORT_RULES,
  request: REQUEST_RULES
});
var SUPPORTED_DOC_TYPES = Object.freeze(Object.keys(DOC_TYPE_RULES));
var ALL_RULES = (() => {
  const all = [...COMMON_RULES, ...Object.values(DOC_TYPE_RULES).flat()];
  assertUniqueRuleIds(all);
  return all;
})();
var ALL_RULES_BY_ID = new Map(ALL_RULES.map((r) => [r.id, r]));
function assertUniqueRuleIds(rules) {
  const seen = /* @__PURE__ */ new Set();
  for (const rule of rules) {
    if (seen.has(rule.id)) throw new Error(`\u89C4\u8303\u5316\u89C4\u5219 ID \u91CD\u590D: ${rule.id}`);
    seen.add(rule.id);
  }
}
function getAllRules() {
  return ALL_RULES;
}
function getRulesForDocType(docType) {
  const docRules = DOC_TYPE_RULES[docType];
  if (docRules === void 0) {
    return {
      rules: COMMON_RULES,
      docTypeCovered: false,
      docTypeNotice: `\u8BE5\u7C7B\u6587\u79CD\u4E13\u5C5E\u89C4\u5219\u672A\u8986\u76D6\uFF1A${docType}\u3002\u672C\u6B21\u4EC5\u6267\u884C\u901A\u7528\u89C4\u5219\uFF0C\u672A\u8FD0\u884C\u6587\u79CD\u4E13\u5C5E\u68C0\u67E5\uFF0C\u672C\u62A5\u544A\u4E0D\u4EE3\u8868\u5B8C\u5168\u5408\u89C4\u3002`
    };
  }
  return { rules: [...COMMON_RULES, ...docRules], docTypeCovered: true };
}
var FIELD_KIND = {
  title: "title",
  body: "paragraph",
  heading: "heading",
  salutation: "salutation",
  signature: "signature",
  date: "date",
  attachment: "attachment"
};
function blocksForField(field, blocks) {
  if (field === "all") return blocks;
  if (field === "ending") {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].kind === "paragraph") return [blocks[i]];
    }
    return [];
  }
  const kind = FIELD_KIND[field];
  return blocks.filter((b) => b.kind === kind);
}
function makeIssue(rule, block, range) {
  const location = block ? {
    blockId: block.id,
    ...block.paragraph !== void 0 ? { paragraph: block.paragraph } : {},
    ...range !== void 0 ? { range } : {}
  } : (
    // 无对应块可定位（如缺少标题块）：blockId 为空串并在消息中说明。
    { blockId: "" }
  );
  return {
    rule: rule.id,
    severity: SEVERITY_TO_LEVEL[rule.severity],
    message: rule.message,
    location,
    fixable: rule.fix !== void 0
  };
}
var CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
function isCjk(ch) {
  return ch !== void 0 && ch !== "" && CJK_RE.test(ch);
}
function findPunctuationRange(text) {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : void 0;
    const next = i < text.length - 1 ? text[i + 1] : void 0;
    let bad = false;
    if (ch === "," || ch === ";" || ch === ":" || ch === "?" || ch === "!") bad = isCjk(prev) || isCjk(next);
    else if (ch === ".") bad = isCjk(prev);
    else if (ch === "(") bad = isCjk(next);
    else if (ch === ")") bad = isCjk(prev);
    if (bad) return [i, i + 1];
  }
  return void 0;
}
function findWhitespaceRange(text) {
  if (text.length === 0) return void 0;
  const trimmed = text.trim();
  if (trimmed.length !== text.length) {
    const first = text.search(/\S/);
    if (first === -1) return [0, text.length];
    if (first > 0) return [0, first];
    return [text.trimEnd().length, text.length];
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "	" || ch === "\u3000") return [i, i + 1];
    if (ch === " " && text[i + 1] === " ") {
      let j = i;
      while (text[j] === " ") j++;
      return [i, j];
    }
  }
  return void 0;
}
var MARKDOWN_RESIDUES = [
  /(^|\n)[ \t]*#{1,6}[ \t]/,
  // 行首标题符（# 后须有空格，避免误伤「#1」类编号）
  /(^|\n)[ \t]*[-*+][ \t]/,
  // 行首列表符
  /\*\*/
  // 加粗标记（成对与否都视为残留）
];
function findMarkdownRange(text) {
  for (const re of MARKDOWN_RESIDUES) {
    const m = re.exec(text);
    if (m) return [m.index, m.index + m[0].length];
  }
  return void 0;
}
var CN_DIGITS = ["\u96F6", "\u4E00", "\u4E8C", "\u4E09", "\u56DB", "\u4E94", "\u516D", "\u4E03", "\u516B", "\u4E5D"];
function formatCnNumber(n) {
  if (!Number.isInteger(n) || n < 1 || n > 99) return void 0;
  if (n < 10) return CN_DIGITS[n];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return (tens > 1 ? CN_DIGITS[tens] : "") + "\u5341" + (ones > 0 ? CN_DIGITS[ones] : "");
}
function parseCnNumber(s) {
  if (s.length === 1) {
    const i = CN_DIGITS.indexOf(s);
    return i >= 1 ? i : void 0;
  }
  if (s === "\u5341") return 10;
  const m = /^([一二三四五六七八九])十([一二三四五六七八九])?$/.exec(s);
  if (!m) return void 0;
  const tens = CN_DIGITS.indexOf(m[1]) * 10;
  return m[2] !== void 0 ? tens + CN_DIGITS.indexOf(m[2]) : tens;
}
function parseNumberToken(s) {
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isInteger(n) && n >= 1 ? n : void 0;
  }
  return parseCnNumber(s);
}
var NUM_TOKEN = String.raw`(?:\d{1,3}|[一二三四五六七八九十]{1,3})`;
var PAREN_SERIAL_RE = new RegExp(`^[\uFF08(](${NUM_TOKEN})[\uFF09)]`);
var BARE_SERIAL_RE = new RegExp(`^(${NUM_TOKEN})([\u3001.\uFF0E\uFF0C])`);
function expectedSerialPrefix(level, value) {
  switch (level) {
    case 1: {
      const cn = formatCnNumber(value);
      return cn === void 0 ? void 0 : `${cn}\u3001`;
    }
    case 2: {
      const cn = formatCnNumber(value);
      return cn === void 0 ? void 0 : `\uFF08${cn}\uFF09`;
    }
    case 3:
      return `${value}.`;
    case 4:
      return `\uFF08${value}\uFF09`;
    default:
      return void 0;
  }
}
function matchSerialPrefix(text) {
  const lead = /^[ \t　]*/.exec(text)[0].length;
  const rest = text.slice(lead);
  const paren = PAREN_SERIAL_RE.exec(rest);
  if (paren) {
    const value = parseNumberToken(paren[1]);
    if (value === void 0) return void 0;
    return { range: [lead, lead + paren[0].length], value, paren: true };
  }
  const bare = BARE_SERIAL_RE.exec(rest);
  if (bare) {
    const after = rest[bare[0].length];
    if ((bare[2] === "." || bare[2] === "\uFF0E") && after !== void 0 && /\d/.test(after)) return void 0;
    const value = parseNumberToken(bare[1]);
    if (value === void 0) return void 0;
    return { range: [lead, lead + bare[0].length], value, paren: false };
  }
  return void 0;
}
function checkHeadingNumbering(text, level) {
  const match = matchSerialPrefix(text);
  if (!match) return void 0;
  const expectedPrefix = expectedSerialPrefix(level, match.value);
  if (expectedPrefix === void 0) return void 0;
  if (text.slice(match.range[0]).startsWith(expectedPrefix)) return void 0;
  return {
    range: match.range,
    expectedPrefix,
    tail: text.slice(match.range[1]).replace(/^[ \t　]+/, "")
  };
}
var PUNCT_MAP = Object.freeze({
  ",": "\uFF0C",
  ";": "\uFF1B",
  ":": "\uFF1A",
  "?": "\uFF1F",
  "!": "\uFF01",
  ".": "\u3002",
  "(": "\uFF08",
  ")": "\uFF09"
});
function fixPunctuationText(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : void 0;
    const next = i < text.length - 1 ? text[i + 1] : void 0;
    const mapped = PUNCT_MAP[ch];
    let bad = false;
    if (mapped !== void 0) {
      if (ch === ".") bad = isCjk(prev);
      else if (ch === "(") bad = isCjk(next);
      else if (ch === ")") bad = isCjk(prev);
      else bad = isCjk(prev) || isCjk(next);
    }
    out += bad ? mapped : ch;
  }
  return out;
}
function fixWhitespaceText(text) {
  return text.replace(/[\t　]/g, " ").replace(/ {2,}/g, " ").replace(/^ +| +$/g, "");
}
function fixMarkdownText(text) {
  let t = text.replace(/(^|\n)[ \t]*#{1,6}[ \t]+/g, "$1");
  t = t.replace(/(^|\n)[ \t]*[-*+][ \t]+/g, "$1");
  t = t.split("**").join("");
  return t;
}
function fixSalutationText(text) {
  const t = text.replace(/^[ \t　]+/, "").replace(/[ \t　]+$/, "");
  if (t === "") return text;
  if (t.endsWith("\uFF1A")) return t;
  if (t.endsWith(":")) return `${t.slice(0, -1)}\uFF1A`;
  if (/[。；？！、，]$/.test(t)) return `${t.slice(0, -1)}\uFF1A`;
  return `${t}\uFF1A`;
}
function fixDateText(text) {
  const half = text.trim().replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 65248));
  const m = /^(\d{4})[年./－-](\d{1,2})[月./－-](\d{1,2})日?$/.exec(half);
  return m ? `${m[1]}\u5E74${m[2]}\u6708${m[3]}\u65E5` : text;
}
function mapBlockText(blocks, fn, kinds) {
  return blocks.map((b) => {
    if (kinds !== void 0 && !kinds.includes(b.kind)) return b;
    const text = fn(b.text);
    return text === b.text ? b : { ...b, text };
  });
}
function checkRule(rule, blocks) {
  const expected = rule.expected;
  const selected = blocksForField(rule.field, blocks);
  switch (expected.kind) {
    case "required": {
      if (selected.some((b) => b.text.trim() !== "")) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "regexMatch": {
      let re;
      try {
        re = new RegExp(expected.pattern, expected.flags ?? "");
      } catch (error) {
        throw new Error(`\u89C4\u5219 ${rule.id} \u7684\u6B63\u5219\u65E0\u6548: ${String(error)}`);
      }
      return selected.filter((b) => !re.test(b.text.trim())).map((b) => makeIssue(rule, b));
    }
    case "containsAny": {
      const joined = selected.map((b) => b.text).join("\n");
      if (expected.values.some((v) => joined.includes(v))) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "containsAll": {
      const joined = selected.map((b) => b.text).join("\n");
      if (expected.values.every((v) => joined.includes(v))) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "keywordGroups": {
      const joined = selected.map((b) => b.text).join("\n");
      const hit = expected.groups.filter((g) => g.some((k) => joined.includes(k))).length;
      if (hit >= expected.minGroups) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "maxLength": {
      return selected.filter((b) => b.text.trim().length > expected.max).map((b) => makeIssue(rule, b));
    }
    case "blockCountMax": {
      return selected.slice(expected.max).map((b) => makeIssue(rule, b));
    }
    case "fullWidthPunctuation": {
      return selected.map((b) => ({ block: b, range: findPunctuationRange(b.text) })).filter((x) => x.range !== void 0).map((x) => makeIssue(rule, x.block, x.range));
    }
    case "noExtraWhitespace": {
      return selected.map((b) => ({ block: b, range: findWhitespaceRange(b.text) })).filter((x) => x.range !== void 0).map((x) => makeIssue(rule, x.block, x.range));
    }
    case "noMarkdownResidue": {
      return selected.map((b) => ({ block: b, range: findMarkdownRange(b.text) })).filter((x) => x.range !== void 0).map((x) => makeIssue(rule, x.block, x.range));
    }
    case "chineseNumbering": {
      const issues = [];
      for (const b of selected) {
        if (b.kind !== "heading" || b.level === void 0) continue;
        const violation = checkHeadingNumbering(b.text, b.level);
        if (violation) issues.push(makeIssue(rule, b, violation.range));
      }
      return issues;
    }
    case "salutationFormat": {
      const issues = [];
      for (const b of selected) {
        if (b.text.trim() === "") continue;
        const range = findWhitespaceRange(b.text) ?? (b.text.trim().endsWith("\uFF1A") ? void 0 : [0, b.text.length]);
        if (range) issues.push(makeIssue(rule, b, range));
      }
      return issues;
    }
    case "dateCn": {
      return selected.filter((b) => !/^\d{4}年\d{1,2}月\d{1,2}日$/.test(b.text.trim())).map((b) => makeIssue(rule, b));
    }
    case "noEmptyParagraphs": {
      return selected.filter((b) => b.text.trim() === "").map((b) => makeIssue(rule, b, [0, 0]));
    }
  }
}
function runNormalization(blocks, options) {
  const ruleSet = getRulesForDocType(options.docType);
  const issues = [];
  for (const rule of ruleSet.rules) issues.push(...checkRule(rule, blocks));
  const summary = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of issues) {
    if (issue.severity === "error") summary.errors++;
    else if (issue.severity === "warn") summary.warnings++;
    else summary.infos++;
  }
  return {
    docType: options.docType,
    docTypeCovered: ruleSet.docTypeCovered,
    ...ruleSet.docTypeNotice !== void 0 ? { docTypeNotice: ruleSet.docTypeNotice } : {},
    issues,
    summary
  };
}
var FIX_PIPELINE = [
  "stripMarkdown",
  "collapseWhitespace",
  "normalizePunctuation",
  "renumberHeadings",
  "normalizeSalutation",
  "normalizeDate",
  "removeEmptyParagraphs"
];
var FIX_IMPLEMENTATIONS = Object.freeze({
  stripMarkdown: (blocks) => mapBlockText(blocks, fixMarkdownText),
  collapseWhitespace: (blocks) => mapBlockText(blocks, fixWhitespaceText),
  normalizePunctuation: (blocks) => mapBlockText(blocks, fixPunctuationText),
  renumberHeadings: (blocks) => blocks.map((b) => {
    if (b.kind !== "heading" || b.level === void 0) return b;
    const violation = checkHeadingNumbering(b.text, b.level);
    if (!violation) return b;
    const text = `${violation.expectedPrefix}${violation.tail}`;
    return { ...b, text };
  }),
  normalizeSalutation: (blocks) => mapBlockText(blocks, fixSalutationText, ["salutation"]),
  normalizeDate: (blocks) => mapBlockText(blocks, fixDateText, ["date"]),
  removeEmptyParagraphs: (blocks) => blocks.filter((b) => !(b.kind === "paragraph" && b.text.trim() === ""))
});
function applyFixes(blocks, report, ruleIds) {
  const limit = ruleIds === void 0 ? void 0 : new Set(ruleIds);
  const byKind = /* @__PURE__ */ new Map();
  for (const issue of report.issues) {
    if (limit !== void 0 && !limit.has(issue.rule)) continue;
    const rule = ALL_RULES_BY_ID.get(issue.rule);
    if (rule?.fix === void 0) continue;
    const ids = byKind.get(rule.fix.kind) ?? [];
    if (!ids.includes(rule.id)) ids.push(rule.id);
    byKind.set(rule.fix.kind, ids);
  }
  let out = blocks;
  for (const kind of FIX_PIPELINE) {
    if (!byKind.has(kind)) continue;
    out = FIX_IMPLEMENTATIONS[kind](out);
  }
  const applied = [];
  for (const kind of FIX_PIPELINE) {
    for (const id of byKind.get(kind) ?? []) applied.push(id);
  }
  return { blocks: out, applied };
}
export {
  COMMON_RULES,
  NOTICE_RULES,
  REPORT_RULES,
  REQUEST_RULES,
  SEVERITY_TO_LEVEL,
  SUPPORTED_DOC_TYPES,
  applyFixes,
  assertUniqueRuleIds,
  getAllRules,
  getRulesForDocType,
  runNormalization
};
