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
var BLOCK_KIND_GUIDANCE = Object.freeze([
  { kind: "title", usage: "\u516C\u6587\u6807\u9898\uFF0C\u5168\u6587\u7B2C\u4E00\u5757\uFF0C\u5355\u72EC\u4E00\u884C\u3002" },
  { kind: "salutation", usage: "\u4E3B\u9001\u673A\u5173\uFF08\u79F0\u8C13\uFF09\uFF0C\u7D27\u968F\u6807\u9898\u3001\u9876\u683C\u3001\u4EE5\u5168\u89D2\u5192\u53F7\u7ED3\u5C3E\uFF1B\u65E0\u4E3B\u9001\u673A\u5173\u65F6\u7701\u7565\u3002" },
  { kind: "heading", usage: "\u7ED3\u6784\u5C42\u7EA7\u6807\u9898\uFF0C\u5FC5\u987B\u643A\u5E26 level\uFF081=\u4E00\u3001 2=\uFF08\u4E00\uFF09 3=1. 4=\uFF081\uFF09\uFF09\uFF0C\u5355\u72EC\u6210\u884C\u3002" },
  { kind: "paragraph", usage: "\u6B63\u6587\u6BB5\u843D\uFF0C\u4E00\u6BB5\u4E00\u884C\uFF1B\u8D44\u6599\u6765\u6E90\u53EA\u4F5C\u4E3A\u5199\u4F5C\u4F9D\u636E\u81EA\u7136\u878D\u5165\u6B63\u6587\uFF0C\u4E0D\u5199\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002" },
  { kind: "signature", usage: "\u843D\u6B3E\u7F72\u540D\uFF08\u53D1\u6587\u673A\u5173\uFF09\uFF0C\u901A\u5E38\u4F4D\u4E8E\u6210\u6587\u65E5\u671F\u7684\u4E0A\u4E00\u884C\u3002" },
  { kind: "date", usage: "\u6210\u6587\u65E5\u671F\uFF0C\u683C\u5F0F YYYY\u5E74M\u6708D\u65E5\u3002" },
  { kind: "attachment", usage: "\u9644\u4EF6\u8BF4\u660E\u884C\uFF08\u5982\u300C\u9644\u4EF6\uFF1AXXX\u300D\uFF09\uFF0C\u4F4D\u4E8E\u6B63\u6587\u4E4B\u540E\u3001\u843D\u6B3E\uFF08\u7F72\u540D\u4E0E\u6210\u6587\u65E5\u671F\uFF09\u4E4B\u524D\u3002" }
]);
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

// src/domain/draft.ts
var CITATION_MARK_RE = /【\s*引用\s*\d*\s*】/g;
function stripCitationMarks(content) {
  return content.split(/\r?\n/).map((line) => line.replace(CITATION_MARK_RE, "").trim()).filter((line) => line !== "").join("\n");
}

// src/services/compose.ts
var EXCERPT_MAX_CODE_POINTS = 1200;
var POINTS_MAX = 8;
var DEFAULT_MATERIAL_BUDGET_CHARS = 24e3;
var MATERIAL_BUDGET_MIN_CHARS = 8e3;
var MATERIAL_BUDGET_MAX_CHARS = 64e3;
function materialBudgetChars(contextWindowTokens) {
  if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) return DEFAULT_MATERIAL_BUDGET_CHARS;
  const raw = Math.round(contextWindowTokens * 0.5 * 1.2);
  return Math.min(MATERIAL_BUDGET_MAX_CHARS, Math.max(MATERIAL_BUDGET_MIN_CHARS, raw));
}
var DEFAULT_CITE_INSTRUCTION = "\u8BF7\u4F18\u5148\u5F15\u7528\u6750\u6599\u4E2D\u7684\u539F\u6587\u6570\u636E\uFF0C\u628A\u6765\u6E90\u4FE1\u606F\u81EA\u7136\u878D\u5165\u6B63\u6587\u8868\u8FF0\uFF1B\u6B63\u6587\u4E2D\u4E0D\u8981\u51FA\u73B0\u3010\u5F15\u7528N\u3011\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002";
var DEFAULT_IMITATE_INSTRUCTION = "\u4EE5\u4E0B\u662F\u5F80\u671F\u8303\u6587\uFF0C\u53EA\u4EFF\u5176\u7ED3\u6784\u9AA8\u67B6\u3001\u6807\u9898\u5C42\u7EA7\u3001\u5F00\u5934\u7ED3\u5C3E\u3001\u6570\u5B57\u4E0E\u5957\u8BDD\u8868\u8FF0\u4E60\u60EF\uFF1B\u7981\u6B62\u6CBF\u7528\u8303\u6587\u4E2D\u7684\u5177\u4F53\u6570\u636E\u4E0E\u4E8B\u9879\u3002";
function outlineSectionLine(section) {
  const points = section.points.slice(0, POINTS_MAX);
  const omitted = section.points.length - points.length;
  const body = points.length > 0 ? `\uFF08${points.join("\uFF1B")}${omitted > 0 ? `\uFF1B\u7B49\u5171 ${section.points.length} \u6761` : ""}\uFF09` : "";
  return `- ${section.title}${body}`;
}
function materialLine(material, index) {
  const citation = material.citation;
  const where = citation.location === void 0 ? citation.name : `${citation.name}\xB7${citation.location}`;
  const tag = material.compressed === true ? "\uFF08\u8981\u70B9\u538B\u7F29\u7A3F\uFF09" : "";
  return `[\u6750\u6599${index + 1}] ${where}${tag}
${material.content}`;
}
function exemplarLine(material, index) {
  const tag = material.compressed === true ? "\uFF08\u98CE\u683C\u8981\u70B9\u603B\u7ED3\uFF09" : "";
  return `[\u8303\u6587${index + 1}] ${material.citation.name}${tag}
${material.content}`;
}
var COMPOSE_SYSTEM_PROMPT = [
  "\u4F60\u662F\u515A\u653F\u673A\u5173\u516C\u6587\u8D77\u8349\u52A9\u624B\u3002\u6839\u636E\u7ED9\u5B9A\u6587\u79CD\u3001\u4E3B\u9898\u3001\u63D0\u7EB2\u4E0E\u53C2\u8003\u8D44\u6599\u8D77\u8349\u4E00\u7BC7\u5B8C\u6574\u516C\u6587\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u53EA\u8F93\u51FA\u516C\u6587\u6B63\u6587\u672C\u8EAB\uFF0C\u4E0D\u8981\u8F93\u51FA\u4EFB\u4F55\u89E3\u91CA\u3001\u524D\u540E\u7F00\u6216 Markdown \u6807\u8BB0\uFF08\u4E0D\u8981 #\u3001*\u3001-\u3001``` \u7B49\uFF09\uFF1B",
  "2. \u6BCF\u4E2A\u81EA\u7136\u6BB5\u5355\u72EC\u4E00\u884C\uFF0C\u6BB5\u843D\u4E4B\u95F4\u4E0D\u8981\u7A7A\u884C\uFF1B",
  "3. \u7B2C\u4E00\u884C\u662F\u516C\u6587\u6807\u9898\uFF08\u4E0D\u52A0\u5E8F\u53F7\u524D\u7F00\uFF09\uFF1B",
  "4. \u6709\u4E3B\u9001\u673A\u5173\u65F6\uFF0C\u7B2C\u4E8C\u884C\u4E3A\u4E3B\u9001\u673A\u5173\u5E76\u4EE5\u5168\u89D2\u5192\u53F7\u7ED3\u5C3E\uFF1B",
  "5. \u7ED3\u6784\u5C42\u7EA7\u6807\u9898\u5355\u72EC\u6210\u884C\uFF0C\u4F7F\u7528\u300C\u4E00\u3001\u300D\u300C\uFF08\u4E00\uFF09\u300D\u300C1.\u300D\u300C\uFF081\uFF09\u300D\u5E8F\u53F7\u524D\u7F00\uFF0C\u4E0D\u8981\u81EA\u9020\u5C42\u7EA7\uFF1B",
  "6. \u7ED3\u5C3E\u4E3A\u843D\u6B3E\uFF1A\u5012\u6570\u7B2C\u4E8C\u884C\u662F\u53D1\u6587\u673A\u5173\u7F72\u540D\uFF08\u77ED\u884C\uFF09\uFF0C\u6700\u540E\u4E00\u884C\u662F\u6210\u6587\u65E5\u671F\uFF0C\u683C\u5F0F\u4E3A YYYY\u5E74M\u6708D\u65E5\uFF1B",
  "7. \u6B63\u6587\u4E00\u5F8B\u4E0D\u8981\u51FA\u73B0\u300C\u3010\u5F15\u75281\u3011\u300D\u300C\u5F15\u75281\u300D\u300C\u3010\u5F15\u7528\u3011\u300D\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u6216\u5F15\u7528\u7F16\u53F7\u5B57\u6837\uFF1B\u53C2\u8003\u8D44\u6599\u53EA\u4F5C\u4E3A\u4E8B\u5B9E\u4E0E\u8868\u8FF0\u4F9D\u636E\u81EA\u7136\u878D\u5165\u6B63\u6587\u3002"
].join("\n");
function buildComposePrompt(input) {
  const docName = input.session.docType;
  const sections = input.outline.sections;
  if (sections.length === 0) {
    throw new OfficialWritingError("ow/generation-invalid", "\u63D0\u7EB2\u4E3A\u7A7A\uFF0C\u65E0\u6CD5\u751F\u6210\u521D\u7A3F\uFF1A\u8BF7\u5148\u4FDD\u5B58\u63D0\u7EB2\u3002");
  }
  const allMaterials = input.materials;
  const exemplars = allMaterials.filter((material) => material.citation.role === "imitate");
  const materials = allMaterials.filter((material) => material.citation.role !== "imitate");
  const exemplarBlock = exemplars.length > 0 ? [
    "",
    `\u4EFF\u5199\u8303\u6587\uFF08${input.imitateInstruction?.trim() || DEFAULT_IMITATE_INSTRUCTION}\uFF09\uFF1A`,
    ...exemplars.map(exemplarLine)
  ].join("\n") : "";
  const materialBlock = materials.length > 0 ? ["", "\u53C2\u8003\u8D44\u6599\uFF08\u5F15\u7528\u5360\u4F4D\u4EE5\u5E8F\u53F7\u5BF9\u5E94\uFF09\uFF1A", ...materials.map((citation, index) => materialLine(citation, index))].join("\n") : "";
  const instruction = input.materialInstruction?.trim() || (materials.length > 0 ? DEFAULT_CITE_INSTRUCTION : void 0);
  const templateGuide = input.templateGuide?.trim();
  const subjectDetail = input.subjectDetail?.trim();
  const user = [
    `\u6587\u79CD\uFF1A${docName}`,
    `\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\uFF1A${input.session.subject}`,
    ...subjectDetail !== void 0 && subjectDetail !== "" ? [
      "",
      "\u8BE6\u7EC6\u5185\u5BB9\uFF08\u4E8B\u7531\u8865\u5145\u8BF4\u660E\uFF0C\u4E3B\u9898\u88C5\u4E0D\u4E0B\u7684\u5B8C\u6574\u80CC\u666F\u3001\u6570\u636E\u4E0E\u8981\u6C42\uFF09\uFF1A",
      subjectDetail
    ] : [],
    ...templateGuide !== void 0 && templateGuide !== "" ? ["", `\u6587\u79CD\u6A21\u677F\u8981\u6C42\uFF08\u4F9D\u636E\u5BA2\u6237\u8303\u6587\u63D0\u70BC\uFF0C\u7ED3\u6784\u4E0E\u56FA\u5B9A\u53E5\u5F0F\u5FC5\u987B\u9075\u5FAA\uFF09\uFF1A${templateGuide}`] : [],
    "",
    "\u63D0\u7EB2\uFF08\u6309\u6B64\u7ED3\u6784\u6210\u6587\uFF0C\u53EF\u5BF9\u6587\u5B57\u505A\u5FC5\u8981\u6DA6\u8272\uFF0C\u4E0D\u5F97\u9057\u6F0F\u7ED3\u6784\uFF09\uFF1A",
    ...sections.map(outlineSectionLine),
    materials.length > 0 ? "\u5199\u4F5C\u8981\u6C42\uFF1A\u8D34\u5408\u4E3B\u9898\u4E0E\u63D0\u7EB2\u5C55\u5F00\u6210\u6587\uFF1B\u4E8B\u5B9E\u6027\u8868\u8FF0\u4F18\u5148\u4F9D\u636E\u53C2\u8003\u8D44\u6599\uFF0C\u6B63\u6587\u4E2D\u4E0D\u8981\u51FA\u73B0\u3010\u5F15\u7528N\u3011\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002" : "\u5199\u4F5C\u8981\u6C42\uFF1A\u8D34\u5408\u4E3B\u9898\u4E0E\u63D0\u7EB2\u5C55\u5F00\u6210\u6587\uFF0C\u5185\u5BB9\u5177\u4F53\u3001\u6761\u7406\u6E05\u6670\u3002",
    // 详细内容优先级（2026-11-04）：用户给出的背景/数据/要求必须落实，与材料冲突时以详细内容为准。
    ...subjectDetail !== void 0 && subjectDetail !== "" ? ["\u8BE6\u7EC6\u5185\u5BB9\uFF08\u4E8B\u7531\u8865\u5145\u8BF4\u660E\uFF09\u4E2D\u7ED9\u51FA\u7684\u80CC\u666F\u3001\u6570\u636E\u4E0E\u8981\u6C42\u5FC5\u987B\u843D\u5B9E\uFF1B\u4E0E\u53C2\u8003\u8D44\u6599\u51B2\u7A81\u65F6\uFF0C\u4EE5\u8BE6\u7EC6\u5185\u5BB9\u4E3A\u51C6\u3002"] : [],
    // 材料引用说明（2026-11-04 双模式）：用户编辑值或引用材料存在时的默认值；与旧语义一致，用户自定义说明不受材料数限制。
    ...instruction !== void 0 && instruction !== "" ? [`\u6750\u6599\u4F7F\u7528\u8BF4\u660E\uFF08\u51B3\u5B9A\u53C2\u8003\u8D44\u6599\u5982\u4F55\u53C2\u4E0E\u5199\u4F5C\uFF0C\u4F18\u5148\u7EA7\u9AD8\u4E8E\u9ED8\u8BA4\u5F15\u7528\u89C4\u5219\uFF09\uFF1A${instruction}`] : [],
    ...exemplarBlock === "" ? [] : [exemplarBlock],
    ...materialBlock === "" ? [] : [materialBlock],
    ...input.omittedMaterials !== void 0 && input.omittedMaterials.length > 0 ? [`\u53E6\u6709 ${input.omittedMaterials.length} \u7BC7\u6750\u6599\u56E0\u603B\u7BC7\u5E45\u9884\u7B97\u672A\u7EB3\u5165\u672C\u6B21\u751F\u6210\uFF1A${input.omittedMaterials.join("\u3001")}\u3002\u672A\u7EB3\u5165\u7684\u6750\u6599\u4E0D\u4F5C\u4E3A\u4E8B\u5B9E\u4F9D\u636E\u3002`] : []
  ].join("\n");
  return { system: COMPOSE_SYSTEM_PROMPT, user };
}
function selectMaterialsByBudget(items, budgetChars) {
  const selected = [];
  const omitted = [];
  const oversized = [];
  let remaining = budgetChars;
  for (const item of items) {
    if (item.content.length > budgetChars) {
      oversized.push(item);
      continue;
    }
    if (item.content.length <= remaining) {
      selected.push(item);
      remaining -= item.content.length;
    } else {
      omitted.push(item.citation.name);
    }
  }
  return { selected, omitted, oversized };
}
var MATERIAL_COMPRESS_SYSTEM_PROMPT = [
  "\u4F60\u662F\u516C\u6587\u6750\u6599\u8981\u70B9\u63D0\u53D6\u52A9\u624B\u3002\u4ECE\u7ED9\u5B9A\u6750\u6599\u4E2D\u63D0\u53D6\u56DB\u7C7B\u8981\u70B9\uFF0C\u4F9B\u540E\u7EED\u516C\u6587\u8D77\u8349\u4F7F\u7528\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u4F9D\u6B21\u8F93\u51FA\u56DB\u4E2A\u5C0F\u8282\u6807\u9898\uFF0C\u5404\u5360\u4E00\u884C\uFF1A\u300C\u6570\u636E\u6307\u6807\u300D\u300C\u5DF2\u5B8C\u6210\u300D\u300C\u5B58\u5728\u95EE\u9898\u300D\u300C\u4E0B\u4E00\u6B65\u5B89\u6392\u300D\uFF1B",
  "2. \u6BCF\u4E2A\u5C0F\u8282\u4E0B\u7528\u300C-\u300D\u5F00\u5934\u7684\u8981\u70B9\u884C\uFF0C\u9010\u6761\u7ED9\u51FA\uFF0C\u4FDD\u7559\u539F\u6587\u4E2D\u7684\u5177\u4F53\u6570\u5B57\u3001\u65F6\u95F4\u3001\u5355\u4F4D\u4E0E\u8D23\u4EFB\u4E3B\u4F53\uFF1B",
  "3. \u6750\u6599\u4E2D\u67D0\u7C7B\u6CA1\u6709\u5185\u5BB9\u65F6\uFF0C\u8BE5\u5C0F\u8282\u6807\u9898\u4E0B\u5199\u300C\uFF08\u65E0\uFF09\u300D\uFF1B",
  "4. \u53EA\u8F93\u51FA\u8981\u70B9\u672C\u8EAB\uFF0C\u4E0D\u8981\u4EFB\u4F55\u89E3\u91CA\u3001\u8BC4\u8BBA\u6216 Markdown \u6807\u8BB0\uFF1B\u4E0D\u5F97\u7F16\u9020\u6750\u6599\u4E2D\u6CA1\u6709\u7684\u4E8B\u5B9E\u3002"
].join("\n");
var STYLE_SUMMARY_SYSTEM_PROMPT = [
  "\u4F60\u662F\u516C\u6587\u5199\u4F5C\u98CE\u683C\u5206\u6790\u52A9\u624B\u3002\u603B\u7ED3\u7ED9\u5B9A\u8303\u6587\u7684\u5199\u4F5C\u98CE\u683C\uFF0C\u4F9B\u540E\u7EED\u6309\u540C\u98CE\u683C\u8D77\u8349\u65B0\u516C\u6587\u4F7F\u7528\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u4F9D\u6B21\u8F93\u51FA\u56DB\u4E2A\u5C0F\u8282\u6807\u9898\uFF0C\u5404\u5360\u4E00\u884C\uFF1A\u300C\u7ED3\u6784\u9AA8\u67B6\u300D\u300C\u6807\u9898\u5C42\u7EA7\u300D\u300C\u5F00\u5934\u7ED3\u5C3E\u300D\u300C\u8BED\u8A00\u98CE\u683C\u300D\uFF1B",
  "2. \u6BCF\u4E2A\u5C0F\u8282\u4E0B\u7528\u300C-\u300D\u5F00\u5934\u7684\u8981\u70B9\u884C\u63CF\u8FF0\u8BE5\u8303\u6587\u7684\u5199\u6CD5\u60EF\u4F8B\uFF08\u5982\uFF1A\u5F00\u5934\u5982\u4F55\u5F15\u636E\u3001\u7ED3\u5C3E\u5982\u4F55\u843D\u6B3E\u3001\u60EF\u7528\u53E5\u5F0F\u4E0E\u5957\u8BDD\uFF09\uFF1B",
  "3. \u4E0D\u5F97\u7167\u6284\u8303\u6587\u4E2D\u7684\u5177\u4F53\u6570\u636E\u3001\u9879\u76EE\u540D\u79F0\u4E0E\u4EBA\u540D\u2014\u2014\u98CE\u683C\u8981\u70B9\u8981\u80FD\u5957\u7528\u5230\u65B0\u4E3B\u9898\uFF1B",
  "4. \u53EA\u8F93\u51FA\u8981\u70B9\u672C\u8EAB\uFF0C\u4E0D\u8981\u4EFB\u4F55\u89E3\u91CA\u3001\u8BC4\u8BBA\u6216 Markdown \u6807\u8BB0\u3002"
].join("\n");
function buildMaterialCompressPrompt(input) {
  const imitate = input.role === "imitate";
  const user = [`\u6750\u6599\u540D\u79F0\uFF1A${input.name}`, "", imitate ? "\u5F85\u5206\u6790\u7684\u8303\u6587\u5168\u6587\uFF1A" : "\u5F85\u63D0\u53D6\u8981\u70B9\u7684\u6750\u6599\u5168\u6587\uFF1A", input.content].join("\n");
  return { system: imitate ? STYLE_SUMMARY_SYSTEM_PROMPT : MATERIAL_COMPRESS_SYSTEM_PROMPT, user };
}
var COMPOSE_MIN_BLOCKS = 3;
var REWRITE_SYSTEM_PROMPT = [
  "\u4F60\u662F\u515A\u653F\u673A\u5173\u516C\u6587\u4FEE\u6539\u52A9\u624B\u3002\u6839\u636E\u7ED9\u5B9A\u8981\u6C42\u5BF9\u516C\u6587\u8FDB\u884C\u6539\u5199\u6216\u4F18\u5316\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u53EA\u8F93\u51FA\u4FEE\u6539\u540E\u7684\u516C\u6587\u6B63\u6587\u672C\u8EAB\uFF0C\u4E0D\u8981\u8F93\u51FA\u4EFB\u4F55\u89E3\u91CA\u3001\u4FEE\u6539\u8BF4\u660E\u3001\u524D\u540E\u7F00\u6216 Markdown \u6807\u8BB0\uFF08\u4E0D\u8981 #\u3001*\u3001-\u3001``` \u7B49\uFF09\uFF1B",
  "2. \u6BCF\u4E2A\u81EA\u7136\u6BB5\u5355\u72EC\u4E00\u884C\uFF0C\u6BB5\u843D\u4E4B\u95F4\u4E0D\u8981\u7A7A\u884C\uFF1B",
  "3. \u7B2C\u4E00\u884C\u4FDD\u6301\u516C\u6587\u6807\u9898\uFF1B",
  "4. \u4FDD\u7559\u539F\u6587\u7684\u7ED3\u6784\u5C42\u7EA7\uFF08\u300C\u4E00\u3001\u300D\u300C\uFF08\u4E00\uFF09\u300D\u7B49\u5E8F\u53F7\u6807\u9898\u5355\u72EC\u6210\u884C\uFF09\u3001\u4E3B\u9001\u673A\u5173\u4E0E\u843D\u6B3E\u683C\u5F0F\uFF1B",
  "5. \u53EA\u6309\u7ED9\u5B9A\u65B9\u5411\u4FEE\u6539\u9700\u8981\u8C03\u6574\u7684\u5185\u5BB9\uFF0C\u5176\u4F59\u90E8\u5206\u5C3D\u91CF\u4FDD\u7559\u539F\u6587\u8868\u8FF0\uFF0C\u4E0D\u8981\u65E0\u7AEF\u91CD\u5199\u5168\u6587\uFF1B",
  // 2026-11-16：源文可能带「【引用1】」等引用标记（旧稿/粘贴残留）——改写输出
  // 禁止沿用；写入层 stripCitationMarks 兜底，此处明确禁令降低模型沿用概率。
  "6. \u6B63\u6587\u4E00\u5F8B\u4E0D\u8981\u51FA\u73B0\u300C\u3010\u5F15\u75281\u3011\u300D\u300C\u5F15\u75281\u300D\u300C\u3010\u5F15\u7528\u3011\u300D\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u6216\u5F15\u7528\u7F16\u53F7\u5B57\u6837\u3002"
].join("\n");
function buildOptimizePrompt(input) {
  const outlineSections = input.outline?.sections ?? [];
  const user = [
    `\u6587\u79CD\uFF1A${input.docType}`,
    `\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\uFF1A${input.subject}`,
    "",
    "\u5F53\u524D\u516C\u6587\u6B63\u6587\uFF1A",
    input.content,
    "",
    // 最新提纲（第五轮需求①）：优化时须结合提纲结构，但保留无提纲草稿的优化能力。
    ...outlineSections.length > 0 ? ["\u6700\u65B0\u63D0\u7EB2\uFF08\u4F18\u5316\u7ED3\u679C\u5E94\u8D34\u5408\u6B64\u7ED3\u6784\uFF0C\u4E0D\u5F97\u9057\u6F0F\u7ED3\u6784\uFF1B\u65B9\u5411\u4E0E\u6B64\u51B2\u7A81\u65F6\u4F18\u5148\u6EE1\u8DB3\u63D0\u7EB2\uFF09\uFF1A", ...outlineSections.map(outlineSectionLine), ""] : [],
    `\u4F18\u5316\u65B9\u5411\uFF08\u6309\u6B64\u4FEE\u6539\uFF0C\u672A\u6D89\u53CA\u7684\u90E8\u5206\u4FDD\u6301\u539F\u6837\uFF09\uFF1A${input.direction}`
  ].join("\n");
  return { system: REWRITE_SYSTEM_PROMPT, user };
}
function buildRewritePrompt(input) {
  const user = [
    "\u5F85\u6539\u5199\u7684\u516C\u6587\u6B63\u6587\uFF08\u53EF\u80FD\u542B\u5C11\u91CF\u8F6C\u6362\u4EA7\u751F\u7684 Markdown \u6807\u8BB0\uFF0C\u8F93\u51FA\u65F6\u987B\u53BB\u9664\uFF09\uFF1A",
    input.content,
    "",
    `\u4F18\u5316\u65B9\u5411\uFF08\u6309\u6B64\u6539\u5199\uFF0C\u672A\u6D89\u53CA\u7684\u90E8\u5206\u4FDD\u6301\u539F\u6837\uFF09\uFF1A${input.direction}`
  ].join("\n");
  return { system: REWRITE_SYSTEM_PROMPT, user };
}
function buildCheckPrompt(input) {
  const system = [
    "\u4F60\u662F\u515A\u653F\u673A\u5173\u516C\u6587\u5BA1\u6821\u52A9\u624B\u3002\u9010\u53E5\u5BA1\u8BFB\u7ED9\u5B9A\u516C\u6587\uFF0C\u627E\u51FA\u9519\u522B\u5B57\u3001\u7528\u8BCD\u4E0D\u5F53\u3001\u6807\u70B9\u9519\u8BEF\u3001\u8BED\u75C5\u4E0E\u683C\u5F0F\u95EE\u9898\u3002",
    "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
    "1. \u6BCF\u6761\u95EE\u9898\u4E00\u4E2A\u5757\uFF0C\u4F9D\u6B21\u5305\u542B\uFF1A\u4F4D\u7F6E\uFF08\u53EF\u5B9A\u4F4D\u7684\u539F\u6587\u77ED\u8BED\uFF09\u3001\u539F\u6587\u3001\u95EE\u9898\u7C7B\u578B\uFF08\u9519\u522B\u5B57/\u6807\u70B9/\u8BED\u75C5/\u683C\u5F0F/\u5176\u4ED6\uFF09\u3001\u4FEE\u6539\u5EFA\u8BAE\uFF1B",
    "2. \u53EA\u62A5\u544A\u786E\u5B9A\u6216\u9AD8\u5EA6\u53EF\u7591\u7684\u95EE\u9898\uFF0C\u4E0D\u8981\u7F57\u5217\u731C\u6D4B\uFF1B\u4E0D\u8981\u6539\u52A8\u4E0E\u95EE\u9898\u65E0\u5173\u7684\u5185\u5BB9\uFF1B",
    "3. \u4E0D\u8981\u8F93\u51FA\u4E0E\u5BA1\u8BFB\u65E0\u5173\u7684\u89E3\u91CA\u3001\u5F00\u573A\u767D\u6216 Markdown \u6807\u8BB0\uFF1B",
    "4. \u5168\u6587\u6CA1\u6709\u95EE\u9898\u65F6\uFF0C\u7B2C\u4E00\u884C\u53EA\u8F93\u51FA\uFF1A\u672A\u53D1\u73B0\u660E\u663E\u95EE\u9898\u3002"
  ].join("\n");
  const user = ["\u5F85\u5BA1\u8BFB\u7684\u516C\u6587\u6B63\u6587\uFF1A", input.content].join("\n");
  return { system, user };
}
function modelTextToBlocks(text) {
  if (typeof text !== "string" || text.trim() === "") {
    throw new OfficialWritingError("ow/generation-empty", "\u6A21\u578B\u672A\u8FD4\u56DE\u4EFB\u4F55\u6B63\u6587\u5185\u5BB9\u3002");
  }
  const shapes = parseBlocks(stripCitationMarks(text));
  if (shapes.length < COMPOSE_MIN_BLOCKS) {
    throw new OfficialWritingError(
      "ow/generation-invalid",
      `\u6A21\u578B\u4EA7\u51FA\u8FC7\u77ED\uFF08${shapes.length} \u5757\uFF0C\u4E0D\u8DB3 ${COMPOSE_MIN_BLOCKS} \u5757\uFF09\uFF0C\u4E0D\u843D\u534A\u6210\u54C1\u8349\u7A3F\u3002`,
      { blocks: shapes.length }
    );
  }
  return shapes.map((shape) => ({
    kind: shape.kind,
    text: shape.text,
    ...shape.level === void 0 ? {} : { level: shape.level }
  }));
}
export {
  DEFAULT_CITE_INSTRUCTION,
  DEFAULT_IMITATE_INSTRUCTION,
  DEFAULT_MATERIAL_BUDGET_CHARS,
  EXCERPT_MAX_CODE_POINTS,
  MATERIAL_BUDGET_MAX_CHARS,
  MATERIAL_BUDGET_MIN_CHARS,
  buildCheckPrompt,
  buildComposePrompt,
  buildMaterialCompressPrompt,
  buildOptimizePrompt,
  buildRewritePrompt,
  materialBudgetChars,
  modelTextToBlocks,
  selectMaterialsByBudget
};
