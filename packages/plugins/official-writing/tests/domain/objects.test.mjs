// OW-05 领域对象单测（issue-005）：Outline / Draft / CitationBinding / NormReport
// 的纯构造与校验。覆盖：结构校验拒绝（空节/空正文/坏引用/坏问题）、summary 现算
// 派生、报告与草稿修订强绑定。esbuild 打包后以 node:test 运行。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "domain-objects");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { objects: path.join(packageRoot, "src/domain/index.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const {
  createOutline,
  createDraft,
  createCitationBinding,
  createNormReport,
  stripCitationMarks,
  OfficialWritingError,
} = await import(pathToFileURL(path.join(artifact, "objects.js")));

const CITE = Object.freeze({
  documentId: "doc-1",
  assetId: "asset-1",
  revisionId: "rev-1",
  chunkId: "chunk-1",
  name: "公文处理办法.md",
  location: "第三章",
  excerpt: "公文种类",
  score: 0.83,
});

function code(fn) {
  try {
    fn();
  } catch (error) {
    if (error instanceof OfficialWritingError) return error.code;
    throw error;
  }
  return undefined;
}

// ---- Outline ---------------------------------------------------------------

test("createOutline：合法节构造提纲，revision 缺省 1", () => {
  const outline = createOutline({
    sessionId: "ow-session-1",
    sections: [{ title: "概述", points: [" 背景 ", "目标"] }],
  });
  assert.ok(outline.id.startsWith("ow-outline-"));
  assert.equal(outline.sessionId, "ow-session-1");
  assert.equal(outline.revision, 1);
  assert.deepEqual(outline.sections, [{ title: "概述", points: ["背景", "目标"] }]);
});

test("createOutline：空节/空标题/空要点/坏修订号以 ow/outline-invalid 拒绝", () => {
  assert.equal(code(() => createOutline({ sessionId: "s", sections: [] })), "ow/outline-invalid");
  assert.equal(code(() => createOutline({ sessionId: "s", sections: [{ title: "  ", points: ["x"] }] })), "ow/outline-invalid");
  assert.equal(code(() => createOutline({ sessionId: "s", sections: [{ title: "概述", points: ["  "] }] })), "ow/outline-invalid");
  assert.equal(code(() => createOutline({ sessionId: "", sections: [{ title: "概述", points: [] }] })), "ow/outline-invalid");
  assert.equal(code(() => createOutline({ sessionId: "s", revision: 0, sections: [{ title: "概述", points: [] }] })), "ow/outline-invalid");
  assert.equal(
    code(() => createOutline({ sessionId: "s", revision: 1.5, sections: [{ title: "概述", points: [] }] })),
    "ow/outline-invalid",
  );
});

// ---- Draft -----------------------------------------------------------------

test("createDraft：稿号/修订号/正文/引用构造草稿；报告的 draftId/draftRevision 被强绑定覆写", () => {
  const draft = createDraft({
    sessionId: "ow-session-1",
    number: 1,
    revision: 1,
    content: "# 标题\n正文",
    citations: [CITE],
    // 调用方伪造的 draftId/draftRevision 不被接受：构造层以本草稿覆写。
    normReport: { issues: [{ rule: "CHK-C001", severity: "error", message: "缺标题", fixable: true }] },
  });
  assert.ok(draft.id.startsWith("ow-draft-"));
  assert.equal(draft.number, 1);
  assert.equal(draft.revision, 1);
  assert.deepEqual(draft.citations, [CITE]);
  assert.equal(draft.normReport.draftId, draft.id, "报告必须绑定本草稿 id");
  assert.equal(draft.normReport.draftRevision, 1, "报告必须绑定本修订号");
  assert.deepEqual(draft.normReport.summary, { errors: 1, warnings: 0, infos: 0 });
  assert.ok(!Number.isNaN(Date.parse(draft.createdAt)));
});

test("createDraft：空正文/非正整数稿号修订号/坏引用以 ow/draft-invalid / ow/citation-invalid 拒绝", () => {
  assert.equal(code(() => createDraft({ sessionId: "s", number: 1, revision: 1, content: "   " })), "ow/draft-invalid");
  assert.equal(code(() => createDraft({ sessionId: "s", number: 0, revision: 1, content: "正文" })), "ow/draft-invalid");
  assert.equal(code(() => createDraft({ sessionId: "s", number: 1, revision: 0, content: "正文" })), "ow/draft-invalid");
  assert.equal(code(() => createDraft({ sessionId: "", number: 1, revision: 1, content: "正文" })), "ow/draft-invalid");
  assert.equal(code(() => createDraft({ sessionId: "s", number: 1, revision: 1, content: "正文", citations: [{ ...CITE, chunkId: "" }] })), "ow/citation-invalid");
});

// 2026-11-16 需求②：文稿正文不显示「【引用1】」等引用标记——写入层剥离 + 全标记正文拒绝。
test("stripCitationMarks / createDraft：剥离【引用N】标记，引用只作 citations 元数据", () => {
  assert.equal(
    stripCitationMarks("现将有关事项通知如下：落实检查【引用1】。\n【引用2】\n结尾【引用 3】标注\n普通行"),
    "现将有关事项通知如下：落实检查。\n结尾标注\n普通行",
    "逐行剥离标记并丢弃剥空行",
  );
  assert.equal(stripCitationMarks("全文只有标记\n【引用1】\n【引用】"), "全文只有标记", "整行仅标记的行被丢弃，余文保留");
  assert.equal(stripCitationMarks("【引用1】\n【引用】"), "", "全部行剥空后为空串");
  const draft = createDraft({
    sessionId: "s",
    number: 1,
    revision: 1,
    content: "正文一段【引用1】。\n正文二段【引用2】",
    citations: [CITE],
  });
  assert.equal(draft.content, "正文一段。\n正文二段", "落库正文不含引用标记");
  assert.equal(draft.citations.length, 1, "引用元数据原样保留");
  assert.equal(
    code(() => createDraft({ sessionId: "s", number: 1, revision: 1, content: "【引用1】\n【引用2】" })),
    "ow/draft-invalid",
    "剥离后无正文的输入以 ow/draft-invalid 拒绝",
  );
});

// ---- NormReport ------------------------------------------------------------

test("createNormReport：summary 由 issues 现算派生（三档计数），零问题合法", () => {
  const report = createNormReport({
    draftId: "ow-draft-1",
    draftRevision: 2,
    issues: [
      { rule: "CHK-C001", severity: "error", message: "a", fixable: true },
      { rule: "CHK-C002", severity: "error", message: "b", fixable: false },
      { rule: "CHK-TBX001", severity: "warn", message: "c", fixable: true },
      { rule: "CHK-D001", severity: "info", message: "d", fixable: false },
    ],
  });
  assert.deepEqual(report.summary, { errors: 2, warnings: 1, infos: 1 });
  assert.equal(report.draftId, "ow-draft-1");
  assert.equal(report.draftRevision, 2);
  const clean = createNormReport({ draftId: "d", draftRevision: 1, issues: [] });
  assert.deepEqual(clean.summary, { errors: 0, warnings: 0, infos: 0 });
});

test("createNormReport：坏 severity/空规则/空 message/坏 location 以 ow/norm-report-invalid 拒绝", () => {
  const issues = (issue) => [issue];
  assert.equal(code(() => createNormReport({ draftId: "d", draftRevision: 1, issues: issues({ rule: "R", severity: "P0", message: "m", fixable: true }) })), "ow/norm-report-invalid");
  assert.equal(code(() => createNormReport({ draftId: "d", draftRevision: 1, issues: issues({ rule: " ", severity: "warn", message: "m", fixable: true }) })), "ow/norm-report-invalid");
  assert.equal(code(() => createNormReport({ draftId: "d", draftRevision: 1, issues: issues({ rule: "R", severity: "warn", message: "  ", fixable: true }) })), "ow/norm-report-invalid");
  assert.equal(code(() => createNormReport({ draftId: "d", draftRevision: 1, issues: issues({ rule: "R", severity: "warn", message: "m", fixable: 1 }) })), "ow/norm-report-invalid");
  assert.equal(
    code(() => createNormReport({ draftId: "d", draftRevision: 1, issues: issues({ rule: "R", severity: "warn", message: "m", fixable: true, location: { paragraph: -1 } }) })),
    "ow/norm-report-invalid",
  );
  assert.equal(
    code(() => createNormReport({ draftId: "d", draftRevision: 1, issues: issues({ rule: "R", severity: "warn", message: "m", fixable: true, location: { range: [1] } }) })),
    "ow/norm-report-invalid",
  );
  assert.equal(code(() => createNormReport({ draftId: "", draftRevision: 1, issues: [] })), "ow/norm-report-invalid");
  assert.equal(code(() => createNormReport({ draftId: "d", draftRevision: 0, issues: [] })), "ow/norm-report-invalid");
});

// ---- CitationBinding ---------------------------------------------------------

test("createCitationBinding：合法引用构造绑定；坏引用/坏修订号以 ow/citation-invalid 拒绝", () => {
  const binding = createCitationBinding({ sessionId: "s-1", draftId: "d-1", draftRevision: 2, citation: CITE });
  assert.ok(binding.id.startsWith("ow-cite-"));
  assert.equal(binding.sessionId, "s-1");
  assert.equal(binding.draftId, "d-1");
  assert.equal(binding.draftRevision, 2);
  assert.deepEqual(binding.citation, CITE);
  assert.ok(!Number.isNaN(Date.parse(binding.boundAt)));
  assert.equal(code(() => createCitationBinding({ sessionId: "s-1", draftId: "d-1", draftRevision: 0, citation: CITE })), "ow/citation-invalid");
  assert.equal(code(() => createCitationBinding({ sessionId: "s-1", draftId: "d-1", draftRevision: 1, citation: { ...CITE, score: -1 } })), "ow/citation-invalid");
  assert.equal(code(() => createCitationBinding({ sessionId: "s-1", draftId: "d-1", draftRevision: 1, citation: { ...CITE, score: Number.NaN } })), "ow/citation-invalid");
  assert.equal(code(() => createCitationBinding({ sessionId: "s-1", draftId: "d-1", draftRevision: 1, citation: { ...CITE, documentId: "" } })), "ow/citation-invalid");
  assert.equal(code(() => createCitationBinding({ sessionId: "", draftId: "d-1", draftRevision: 1, citation: CITE })), "ow/citation-invalid");
});
