// src/domain/errors.ts
var OfficialWritingError = class extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "OfficialWritingError";
  }
};

// src/services/structured-blocks.ts
var BLOCK_KINDS = Object.freeze([
  "title",
  "heading",
  "paragraph",
  "salutation",
  "date",
  "signature",
  "attachment"
]);
var CITATION_PLACEHOLDER = "\u3010\u5F15\u7528N\u3011";
var BLOCK_KIND_GUIDANCE = Object.freeze([
  { kind: "title", usage: "\u516C\u6587\u6807\u9898\uFF0C\u5168\u6587\u7B2C\u4E00\u5757\uFF0C\u5355\u72EC\u4E00\u884C\u3002" },
  { kind: "salutation", usage: "\u4E3B\u9001\u673A\u5173\uFF08\u79F0\u8C13\uFF09\uFF0C\u7D27\u968F\u6807\u9898\u3001\u9876\u683C\u3001\u4EE5\u5168\u89D2\u5192\u53F7\u7ED3\u5C3E\uFF1B\u65E0\u4E3B\u9001\u673A\u5173\u65F6\u7701\u7565\u3002" },
  { kind: "heading", usage: "\u7ED3\u6784\u5C42\u7EA7\u6807\u9898\uFF0C\u5FC5\u987B\u643A\u5E26 level\uFF081=\u4E00\u3001 2=\uFF08\u4E00\uFF09 3=1. 4=\uFF081\uFF09\uFF09\uFF0C\u5355\u72EC\u6210\u884C\u3002" },
  { kind: "paragraph", usage: "\u6B63\u6587\u6BB5\u843D\uFF0C\u4E00\u6BB5\u4E00\u884C\uFF1B\u8D44\u6599\u6765\u6E90\u53EA\u4F5C\u4E3A\u5199\u4F5C\u4F9D\u636E\u81EA\u7136\u878D\u5165\u6B63\u6587\uFF0C\u4E0D\u5199\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002" },
  { kind: "signature", usage: "\u843D\u6B3E\u7F72\u540D\uFF08\u53D1\u6587\u673A\u5173\uFF09\uFF0C\u901A\u5E38\u4F4D\u4E8E\u6210\u6587\u65E5\u671F\u7684\u4E0A\u4E00\u884C\u3002" },
  { kind: "date", usage: "\u6210\u6587\u65E5\u671F\uFF0C\u683C\u5F0F YYYY\u5E74M\u6708D\u65E5\u3002" },
  { kind: "attachment", usage: "\u9644\u4EF6\u8BF4\u660E\u884C\uFF08\u5982\u300C\u9644\u4EF6\uFF1AXXX\u300D\uFF09\uFF0C\u4F4D\u4E8E\u6B63\u6587\u4E4B\u540E\u3001\u843D\u6B3E\uFF08\u7F72\u540D\u4E0E\u6210\u6587\u65E5\u671F\uFF09\u4E4B\u524D\u3002" }
]);
function invalid(message, details) {
  return new OfficialWritingError("ow/draft-invalid", message, details);
}
function normalizeGeneratedBlocks(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw invalid("\u7ED3\u6784\u5316\u5757\u4E0D\u80FD\u4E3A\u7A7A\uFF1A\u81F3\u5C11\u9700\u8981\u4E00\u4E2A\u5185\u5BB9\u5757\u3002");
  }
  const shapes = [];
  input.forEach((entry, entryIndex) => {
    const label = `\u7B2C ${entryIndex + 1} \u5757`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw invalid(`${label}\u5FC5\u987B\u662F\u5BF9\u8C61\uFF08{ kind, text, level? }\uFF09\u3002`);
    }
    const kind = entry.kind;
    if (typeof kind !== "string" || !BLOCK_KINDS.includes(kind)) {
      throw invalid(`${label} kind \u975E\u6CD5\uFF1A${JSON.stringify(kind ?? null)}\u3002\u5408\u6CD5\u503C\uFF1A${BLOCK_KINDS.join("\u3001")}\u3002`);
    }
    const blockKind = kind;
    if (typeof entry.text !== "string") {
      throw invalid(`${label} text \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u3002`);
    }
    if (entry.level !== void 0 && (!Number.isInteger(entry.level) || entry.level < 1 || entry.level > 4)) {
      throw invalid(`${label} level \u5FC5\u987B\u4E3A 1-4 \u7684\u6574\u6570\uFF0C\u6536\u5230 ${JSON.stringify(entry.level)}\u3002`);
    }
    if (kind === "heading" && entry.level === void 0) {
      throw invalid(`${label}\uFF08heading\uFF09\u5FC5\u987B\u643A\u5E26 level\uFF081-4\uFF09\u3002`);
    }
    if (kind !== "heading" && entry.level !== void 0) {
      throw invalid(`${label}\uFF08${kind}\uFF09\u4E0D\u5F97\u643A\u5E26 level\uFF1A\u4EC5 heading \u5757\u58F0\u660E\u5C42\u7EA7\u3002`);
    }
    const lines = entry.text.split(/\r?\n/);
    for (const rawLine of lines) {
      const text = rawLine.trim();
      if (text === "") continue;
      shapes.push(entry.level === void 0 ? { kind: blockKind, text } : { kind: blockKind, text, level: entry.level });
    }
  });
  if (shapes.length === 0) {
    throw invalid("\u7ED3\u6784\u5316\u5757\u4E0D\u80FD\u4E3A\u7A7A\uFF1A\u6240\u6709\u5757\u6587\u672C\u5747\u4E3A\u7A7A\u767D\u3002");
  }
  return shapes;
}
function assignBlockIds(blocks) {
  let paragraph = 0;
  return blocks.map((block, index) => {
    if (block.kind === "paragraph") paragraph += 1;
    return {
      id: `b${index + 1}`,
      kind: block.kind,
      text: block.text,
      ...block.level === void 0 ? {} : { level: block.level },
      ...block.kind === "paragraph" ? { paragraph } : {}
    };
  });
}
function serializeBlocks(blocks) {
  return blocks.map((block) => block.text).join("\n");
}
var DATE_RE = /^\d{4}年\d{1,2}月\d{1,2}日$/;
var ATTACHMENT_RE = /^附件(?=[：:（(]|\d|[一二三四五六七八九十])/;
var CN_SERIAL_L1_RE = /^[一二三四五六七八九十]{1,3}、/;
var CN_SERIAL_L2_RE = /^[（(][一二三四五六七八九十]{1,3}[）)]/;
var CN_SERIAL_L4_RE = /^[（(]\d{1,3}[）)]/;
var NUM_L3_RE = /^\d{1,3}[.．、]/;
var TRAILING_PUNCT_RE = /[。？！，、；：!?,,;:]$/;
var L3_MAX_CHARS = 50;
var SIGNATURE_MAX_CHARS = 40;
function classifyLine(text, index, next) {
  if (index === 0) return { kind: "title", text };
  if (DATE_RE.test(text)) return { kind: "date", text };
  if (ATTACHMENT_RE.test(text)) return { kind: "attachment", text };
  if (CN_SERIAL_L1_RE.test(text)) return { kind: "heading", text, level: 1 };
  if (CN_SERIAL_L2_RE.test(text)) return { kind: "heading", text, level: 2 };
  if (CN_SERIAL_L4_RE.test(text)) return { kind: "heading", text, level: 4 };
  if (NUM_L3_RE.test(text) && text.length <= L3_MAX_CHARS) return { kind: "heading", text, level: 3 };
  if (index === 1 && /[：:]$/.test(text)) return { kind: "salutation", text };
  if (next !== void 0 && DATE_RE.test(next) && text.length <= SIGNATURE_MAX_CHARS && !TRAILING_PUNCT_RE.test(text)) {
    return { kind: "signature", text };
  }
  return { kind: "paragraph", text };
}
function parseBlocks(content) {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const shapes = [];
  for (let index = 0; index < lines.length; index += 1) {
    shapes.push(classifyLine(lines[index], index, lines[index + 1]));
  }
  return assignBlockIds(shapes);
}
export {
  BLOCK_KINDS,
  BLOCK_KIND_GUIDANCE,
  CITATION_PLACEHOLDER,
  assignBlockIds,
  normalizeGeneratedBlocks,
  parseBlocks,
  serializeBlocks
};
