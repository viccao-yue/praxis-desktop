// OW-09 人工编辑 / 导出 / 归档服务单测（issue-009）：真实存储栈 + 桩化的官方
// 协作面（office 工作副本、content_export 工具、fs、library）。覆盖验收：
// updateDraft 乐观并发（冲突拒绝且不覆盖他人编辑）；export 格式收窄（pdf/md
// 明确拒绝）；P0 阻断（结构化 reason/issues）；版式违规阻断（violations）；
// 旧修订报告不作为现状（编辑引入 P0 后导出被头修订报告阻断）；导出成功回执
// （office import layout + content_export 复用 + fs 读字节 + library 归档）；
// 归档同名冲突后缀重试（每次换 operationId）；带引用草稿导出引用完整；
// office 缺席 loud 失败。docx 生成唯一经 office 插件，无 spawn/execFile/md2docx。
// OW-11 页面导出（2026-11-02）：三页各自「对象 → 块投影 → office renderDocx」，
// 写作页草稿**不做规范闸门**（用户明确纠正：草稿本就没有规范检查，直接导出）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "export");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: {
    service: path.join(packageRoot, "src/services/official-writing-service.ts"),
    norm: path.join(packageRoot, "src/services/normalize-service.ts"),
  },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const { OfficialWritingService } = await import(pathToFileURL(path.join(artifact, "service.js")));
const { assertExportReady } = await import(pathToFileURL(path.join(artifact, "norm.js")));
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");

const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });

const OUTLINE = [
  { title: "标题", points: ["关于加强汛期安全生产工作的通知"] },
  { title: "主送机关", points: ["各成员单位"] },
  { title: "通知事项", points: ["自查要求", "隐患上报"] },
  { title: "落款", points: ["某某市应急管理局", "2026年10月25日"] },
];

const REQUEST_OUTLINE = [
  { title: "标题", points: ["关于购置防汛应急物资的请示"] },
  { title: "主送机关", points: ["某某省应急管理厅"] },
  { title: "请示事项", points: ["物资购置"] },
  { title: "落款", points: ["某某市应急管理局", "2026年10月25日"] },
];

// 与 normalize.test.mjs 同源：四要素 + 结语齐备 → 无问题（errors=0）。
const CLEAN_BLOCKS = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "paragraph", text: "现将有关事项通知如下：自2026年11月1日起，在机关三楼会议室开展汛期安全检查，请各单位按要求落实。" },
  { kind: "paragraph", text: "特此通知。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年11月1日" },
];

// 同上但正文携带【引用1】占位（模型侧按块规范写入的引用锚点）。
const CITED_BLOCKS = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "paragraph", text: "现将有关事项通知如下：自2026年11月1日起，在机关三楼会议室开展汛期安全检查，请各单位按要求落实【引用1】。" },
  { kind: "paragraph", text: "特此通知。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年11月1日" },
];

// 请示带规范尾语 → CHK-R001 不触发（errors=0）。
const REQUEST_BLOCKS_WITH_ENDING = [
  { kind: "title", text: "关于购置防汛应急物资的请示" },
  { kind: "salutation", text: "某某省应急管理厅：" },
  { kind: "paragraph", text: "现有防汛物资储备不足，恳请批准购置一批防汛应急物资。" },
  { kind: "paragraph", text: "妥否，请批示。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

// 请示缺规范尾语 → CHK-R001（P0，非可修复）。
const REQUEST_BLOCKS_NO_ENDING = [
  { kind: "title", text: "关于购置防汛应急物资的请示" },
  { kind: "salutation", text: "某某省应急管理厅：" },
  { kind: "paragraph", text: "现有防汛物资储备不足，恳请批准购置一批防汛应急物资。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

const CITATION = Object.freeze({
  documentId: "kb-doc-1",
  assetId: "kb-asset-1",
  revisionId: "rev-1",
  chunkId: "chunk-1",
  name: "汛期值班制度",
  excerpt: "汛期实行24小时值班制。",
  score: 0.87,
});

const DOCX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EXPORT_PATH = "output/gongwen-r1-0123456789abcdef-deadbeefcafe.docx";

function stubOffice(state) {
  return {
    open: async (actor, input, signal) => {
      state.opens.push({ actor, input, signal });
      if (state.openError) throw state.openError;
      return {
        kind: "document",
        state: "ready",
        documentId: state.documentId ?? "doc-1",
        title: input.title,
        revision: 1,
        generation: 1,
        layout: input.layout,
      };
    },
    read: async () => {
      throw new Error("read not used in export tests");
    },
    edit: async () => {
      throw new Error("edit not used in export tests");
    },
    present: async () => {
      throw new Error("present not used in export tests");
    },
    // OW-11 无状态渲染面：记录入参并回固定字节，验证公文侧只做块投影。
    renderDocx: async (input, signal) => {
      state.renders.push({ input, signal });
      if (state.renderError) throw state.renderError;
      return { bytes: DOCX_BYTES, fileName: `${input.title}.docx`, mimeType: DOCX_MEDIA_TYPE };
    },
  };
}

function stubTools(state) {
  return {
    execute: async (input) => {
      state.executions.push(input);
      return {
        isError: false,
        value: {
          documentId: input.arguments.documentId,
          revision: 1,
          path: EXPORT_PATH,
          status: "presented",
        },
        additionalContexts: [{ marker: "present-card" }],
      };
    },
  };
}

function stubFs(state) {
  return {
    resolve: async (target, options) => {
      state.resolves.push({ target, options });
      return { target };
    },
    readBytes: async (target, signal, max) => {
      state.reads.push({ target, max });
      return DOCX_BYTES;
    },
  };
}

function stubLibrary(state) {
  return {
    // docx 提取面：返回固定 markdown 与转换告警，覆盖记录级 warnings 的真实来源。
    previewConversion: async (actor, input, signal) => {
      state.previews.push({ actor, input, signal });
      return {
        kind: "document",
        markdown: state.previewMarkdown ?? "关于购置防汛应急物资的请示",
        warnings: state.previewWarnings ?? [],
      };
    },
    importAsset: async (actor, input, signal) => {
      state.imports.push({ actor, input, signal });
      const behavior = state.importBehavior;
      if (behavior && state.imports.length <= behavior.failFirst) {
        throw new Error(behavior.message ?? "library/name-conflict");
      }
      return {
        id: `node-${state.imports.length}`,
        kind: "asset",
        name: input.name,
        asset: { id: `asset-${state.imports.length}` },
      };
    },
  };
}

function fakeExec() {
  const deferred = [];
  return {
    deferred,
    exec: {
      callId: "call-1",
      rootCallId: "call-1",
      token: { sym: "token-1" },
      agent: { session: { header: { cwd: "/workspace" } } },
      signal: new AbortController().signal,
      deferContext: (context) => deferred.push(context),
    },
  };
}

/** 桩记录态：全量初始化记录数组，extra 覆盖桩行为开关。 */
function freshState(extra = {}) {
  return { opens: [], renders: [], executions: [], resolves: [], reads: [], imports: [], previews: [], ...extra };
}

async function bootExport(root, state) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root });
  await ctx.plugin(StorageDomain, { backend: "json" });
  if (state) {
    if (state.office !== false) ctx.provide("workdshOfficeContent", stubOffice(state));
    if (state.library !== false) ctx.provide("workdshLibrary", stubLibrary(state));
    if (state.tools !== false) ctx.provide("tools", stubTools(state));
    if (state.fs !== false) ctx.provide("fs", stubFs(state));
  }
  await ctx.plugin(OfficialWritingService);
  if (state) {
    // Cordis provide 存提供方 fiber 的 store，裸读只沿祖先链可见——协作引用统一经
    // attachCollaborators 注入（生产路径由 index.ts 的 attach scope 完成）。
    if (state.office !== false) ctx.workdshOfficialWriting.attachCollaborators({ officeContent: ctx.workdshOfficeContent });
    if (state.library !== false) ctx.workdshOfficialWriting.attachCollaborators({ library: ctx.workdshLibrary });
    if (state.model !== undefined) ctx.workdshOfficialWriting.attachCollaborators(state.model);
  }
  return { ctx, service: ctx.workdshOfficialWriting };
}

async function withService(state, run) {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-export-"));
  try {
    const { ctx, service } = await bootExport(path.join(root, "storage"), state);
    try {
      return await run(service);
    } finally {
      await ctx.fiber.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 解出导出结果里的 `word/document.xml`：直接看 OOXML这才是「版式真的生效了」。 */
async function docxXml(result) {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(Buffer.from(result.bytes, "base64"));
  return zip.file("word/document.xml").async("text");
}

/** 拆成 `<w:p>` 段落数组：段落级断言比整文搜索更准。 */
function docxParagraphs(xml) {
  return xml.split("<w:p>").slice(1);
}

/** 一份最小但**真实**的 docx（转换链路要真解压才会产生告警）。 */
async function minimalDocx() {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("word/document.xml", '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>关于购置防汛应急物资的请示</w:t></w:r></w:p></w:body></w:document>');
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

async function draftOf(service, docType, blocks, subject = "测试事由") {
  const session = await service.createSession(ACTOR, { docType, subject });
  const outline = await service.proposeOutline(ACTOR, session.id, docType === "request" ? REQUEST_OUTLINE : OUTLINE);
  const draft = await service.generateDraft(ACTOR, session.id, outline.id, blocks);
  return { session, outline, draft };
}

test("updateDraft 并发编辑冲突：expectedRevision 过期拒绝且不覆盖他人编辑（AC1）", async () => {
  await withService(undefined, async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    assert.equal(draft.revision, 1);

    // 编辑者 A 先提交（r1 → r2）。
    const contentA = CLEAN_BLOCKS.map((block) => block.text).join("\n").replace("开展汛期安全检查", "全面开展汛期安全检查");
    const r2 = await service.updateDraft(ACTOR, draft.id, 1, contentA);
    assert.equal(r2.revision, 2);

    // 编辑者 B 仍以 r1 为基线提交 → 冲突拒绝，B 的正文不得覆盖 A 的编辑。
    const contentB = contentA.replace("汛期安全检查", "消防安全检查");
    await assert.rejects(
      () => service.updateDraft(ACTOR, draft.id, 1, contentB),
      (cause) => {
        assert.equal(cause.code, "ow/revision-conflict");
        assert.deepEqual(cause.details, { currentRevision: 2, expectedRevision: 1 });
        return true;
      },
    );
    const head = await service.getDraft(ACTOR, draft.id);
    assert.equal(head.revision, 2, "冲突提交不得落任何修订");
    assert.equal(head.content, r2.content, "头修订仍是编辑者 A 的正文");
    assert.match(head.content, /全面开展汛期安全检查/);
    assert.doesNotMatch(head.content, /消防安全检查/);
  });
});

test("updateDraft 成功：正文规范化序列化、报告绑定新修订（AC1）", async () => {
  await withService(undefined, async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    const content = CLEAN_BLOCKS.map((block) => block.text).join("\n\n").replace("开展汛期安全检查", "开展防汛演练");
    const r2 = await service.updateDraft(ACTOR, draft.id, 1, content);
    assert.equal(r2.id, draft.id);
    assert.equal(r2.revision, 2);
    assert.equal(r2.content, CLEAN_BLOCKS.map((block) => block.text).join("\n").replace("开展汛期安全检查", "开展防汛演练"),
      "正文经 parseBlocks/serializeBlocks 规范化为单换行序列");
    assert.equal(r2.normReport.draftRevision, 2, "报告绑定新修订");
    assert.deepEqual(r2.citations, [], "未绑定引用时沿用空集");
    assert.ok(r2.normReport.summary.errors === 0, "干净正文复检仍无 error");
  });
});

test("updateDraft 空正文拒绝（ow/draft-invalid）", async () => {
  await withService(undefined, async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    await assert.rejects(
      () => service.updateDraft(ACTOR, draft.id, 1, "   "),
      (cause) => {
        assert.equal(cause.code, "ow/draft-invalid");
        return true;
      },
    );
  });
});

test("export 格式收窄：pdf/md 明确拒绝，不降级、不模拟（AC3 约束）", async () => {
  await withService(undefined, async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    const { exec } = fakeExec();
    await assert.rejects(
      () => service.export(ACTOR, draft.id, "pdf", exec),
      (cause) => {
        assert.equal(cause.code, "ow/export-format-unsupported");
        return true;
      },
    );
  });
});

test("export P0 阻断：reason=norm-errors，issues 结构化拒绝（AC4）", async () => {
  await withService(undefined, async (service) => {
    const { draft } = await draftOf(service, "request", REQUEST_BLOCKS_NO_ENDING);
    assert.ok(draft.normReport.summary.errors > 0, "夹具应含 P0（前置确认）");
    const { exec } = fakeExec();
    await assert.rejects(
      () => service.export(ACTOR, draft.id, "docx", exec),
      (cause) => {
        assert.equal(cause.name, "NormExportBlockedError");
        assert.equal(cause.code, "ow/export-blocked");
        assert.equal(cause.reason, "norm-errors");
        assert.ok(cause.issues.length > 0);
        assert.ok(cause.issues.some((issue) => issue.rule === "CHK-R001"));
        assert.deepEqual(cause.violations, []);
        return true;
      },
    );
  });
});

test("export 版式违规阻断：reason=layout-invalid，violations 结构化拒绝（AC4）", async () => {
  await withService(undefined, async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    assert.equal(draft.normReport.summary.errors, 0, "版式用例需 P0 已清零（前置确认）");
    const { exec } = fakeExec();
    await assert.rejects(
      () => service.export(ACTOR, draft.id, "docx", exec, { overrides: { paper: { widthMm: 100, heightMm: 120 } } }),
      (cause) => {
        assert.equal(cause.name, "NormExportBlockedError");
        assert.equal(cause.reason, "layout-invalid");
        assert.deepEqual(cause.issues, [], "规范化已清零 → issues 为空");
        assert.ok(cause.violations.length > 0, "版式违规逐条返回");
        return true;
      },
    );
  });
});

test("export 旧修订报告不作为现状：编辑引入 P0 后按头修订报告阻断（AC6）", async () => {
  await withService(undefined, async (service) => {
    const { draft } = await draftOf(service, "request", REQUEST_BLOCKS_WITH_ENDING);
    assert.equal(draft.normReport.summary.errors, 0, "r1 应无 error（前置确认）");

    // 人工编辑移除规范尾语 → 新修订复检出现 P0。
    const stripped = draft.content.split("\n").filter((line) => line !== "妥否，请批示。").join("\n");
    const r2 = await service.updateDraft(ACTOR, draft.id, draft.revision, stripped);
    assert.equal(r2.revision, 2);
    assert.ok(r2.normReport.summary.errors > 0, "移除结语后复检应出现 P0（前置确认）");

    // 导出按头修订（r2）的报告判定，不把 r1 的干净报告当现状。
    const { exec } = fakeExec();
    await assert.rejects(
      () => service.export(ACTOR, draft.id, "docx", exec),
      (cause) => {
        assert.equal(cause.name, "NormExportBlockedError");
        assert.equal(cause.reason, "norm-errors");
        return true;
      },
    );
  });
});

test("export 成功：本插件自产 docx + 机关版式 + library 归档回执（AC3/AC5/AC7）", async () => {
  const state = freshState();
  await withService(state, async (service) => {
    const { session, draft } = await draftOf(service, "notice", CLEAN_BLOCKS, "汛期安全工作");
    const { exec } = fakeExec();
    const result = await service.export(ACTOR, draft.id, "docx", exec);

    // 回执：文件名 / MIME / 块数 / 字节 —— 2026-12 起不再经 office 工作副本与 content_export 工具。
    assert.equal(result.draftId, draft.id);
    assert.equal(result.draftRevision, 1);
    assert.equal(result.fileName, `${session.subject}.docx`, "标题取会话事由");
    assert.equal(result.mimeType, DOCX_MEDIA_TYPE);
    assert.equal(result.blocks, CLEAN_BLOCKS.length + 4, "标题前空 4 行");
    assert.ok(Buffer.from(result.bytes, "base64").byteLength > 0);

    // 版式真的进了 OOXML：机关模板上3/下2.5/左2.9/右2.7cm → twips。
    const xml = await docxXml(result);
    assert.match(xml, /<w:pgSz w:w="11906" w:h="16838"\/>/, "A4 版面");
    assert.match(xml, /w:top="1701"/, "上边距 30mm = 1701 twips");
    assert.match(xml, /w:bottom="1417"/, "下边距 25mm = 1417 twips");
    assert.match(xml, /w:left="1644"/, "左边距 29mm = 1644 twips");
    assert.match(xml, /w:right="1531"/, "右边距 27mm = 1531 twips");
    assert.match(xml, /<w:jc w:val="center"\/>/, "标题居中");
    assert.match(xml, /w:eastAsia="方正小标宋简体"/, "标题小标宋");

    // library 归档：docx mediaType + created 来源 + 幂等 operationId。
    assert.equal(state.imports.length, 1);
    const imported = state.imports[0].input;
    assert.equal(imported.name, `${session.subject}.docx`);
    assert.equal(imported.mediaType, DOCX_MEDIA_TYPE);
    assert.equal(imported.source, "created");
    assert.equal(imported.operationId, `ow-archive-${draft.id}-r1-1`);
    assert.equal(result.assetId, "asset-1");
  });
});

test("export 归档同名冲突： (n) 后缀重试且每次换 operationId（AC7）", async () => {
  const state = freshState({ importBehavior: { failFirst: 1, message: "library/name-conflict" } });
  await withService(state, async (service) => {
    const { session, draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    const { exec } = fakeExec();
    const result = await service.export(ACTOR, draft.id, "docx", exec);

    assert.equal(state.imports.length, 2);
    const [first, second] = state.imports.map((entry) => entry.input);
    assert.equal(first.operationId, `ow-archive-${draft.id}-r1-1`);
    assert.equal(second.operationId, `ow-archive-${draft.id}-r1-2`, "重试必须换 operationId（幂等键含 name）");
    assert.equal(first.name, `${session.subject}.docx`);
    assert.equal(second.name, `${session.subject} (2).docx`, "扩展名前插入 (n) 后缀");
    assert.equal(result.assetName, second.name);
    assert.equal(result.assetId, "asset-2");
  });
});

test("export 标题句与正文同段混排：标题句落标题字体、其余回落仿宋（2026-11-16 用户样例）", async () => {
  const state = freshState();
  await withService(state, async (service) => {
    const MIXED_BLOCKS = [
      { kind: "title", text: "关于加强动物疫病防控工作的通知" },
      { kind: "salutation", text: "各成员单位：" },
      { kind: "heading", level: 2, text: "（一）扎实抓好重大动物疫病应急诊断与监测。完成H5亚型禽流感及非洲猪瘟阳性样品复核检测，共复核疑似阳性样品4份。" },
      { kind: "heading", level: 1, text: "一、总体要求" },
      { kind: "heading", level: 2, text: "（二）强化组织保障。" },
      { kind: "signature", text: "某某市农业农村局" },
      { kind: "date", text: "2026年11月16日" },
    ];
    const { draft } = await draftOf(service, "notice", MIXED_BLOCKS, "动物疫病防控");
    const { exec } = fakeExec();
    const result = await service.export(ACTOR, draft.id, "docx", exec);

    const paragraphs = docxParagraphs(await docxXml(result));
    const mixed = paragraphs.find((part) => part.includes("扎实抓好重大动物疫病应急诊断与监测"));
    assert.ok(mixed, "混排段落在导出件里存在");
    assert.match(mixed, /w:eastAsia="楷体_GB2312"/, "二级标题句用楷体_GB2312");
    assert.match(mixed, /w:eastAsia="仿宋_GB2312"/, "其余正文回落仿宋_GB2312");
    assert.ok(
      mixed.indexOf("扎实抓好重大动物疫病应急诊断与监测") < mixed.indexOf("完成H5亚型"),
      "同一段内先标题句后正文",
    );
    const levelOne = paragraphs.find((part) => part.includes("一、总体要求"));
    assert.match(levelOne, /w:eastAsia="黑体"/, "纯一级标题整段黑体");
  });
});

test("export 三/四级标题与编号行正文均不加粗（2026-11-16 用户反馈）", async () => {
  const state = freshState();
  await withService(state, async (service) => {
    const NUMBERED_BLOCKS = [
      { kind: "title", text: "关于做好疫病防控工作的通知" },
      { kind: "salutation", text: "各成员单位：" },
      { kind: "heading", level: 1, text: "一、总体要求" },
      { kind: "heading", level: 2, text: "（一）监测与处置" },
      { kind: "heading", level: 3, text: "1.开展阳性样品复核。" },
      { kind: "heading", level: 4, text: "（1）落实24小时值班。" },
      { kind: "paragraph", text: "完成检测任务5884份次。" },
    ];
    const { draft } = await draftOf(service, "notice", NUMBERED_BLOCKS, "疫病防控");
    const { exec } = fakeExec();
    const result = await service.export(ACTOR, draft.id, "docx", exec);

    const paragraphs = docxParagraphs(await docxXml(result));
    for (const marker of ["1.开展阳性样品复核。", "（1）落实24小时值班。", "完成检测任务5884份次。"]) {
      const part = paragraphs.find((candidate) => candidate.includes(marker));
      assert.ok(part, `段落存在：${marker}`);
      assert.doesNotMatch(part, /<w:b\/>/, `不得加粗：${marker}`);
    }
  });
});

test("export 带引用草稿：正文不保留引用标记、引用元数据完整保留（AC8；2026-11-16 口径）", async () => {
  const state = freshState();
  await withService(state, async (service) => {
    const { draft } = await draftOf(service, "notice", CITED_BLOCKS, "汛期安全工作");
    const bound = await service.bindCitations(ACTOR, draft.id, draft.revision, [CITATION]);
    assert.equal(bound.draft.revision, 2);
    assert.equal(bound.draft.citations.length, 1);
    assert.doesNotMatch(bound.draft.content, /【引用/, "落库正文已剥离引用标记");

    const { exec } = fakeExec();
    const result = await service.export(ACTOR, draft.id, "docx", exec);
    assert.ok(Buffer.from(result.bytes, "base64").byteLength > 0);

    const xml = await docxXml(result);
    assert.doesNotMatch(xml, /【引用/, "导出件正文不含引用标记");

    const head = await service.getDraft(ACTOR, draft.id);
    assert.equal(head.citations.length, 1, "导出不改写草稿，引用元数据保留");
    assert.equal(head.citations[0].documentId, CITATION.documentId);
    assert.equal(head.citations[0].chunkId, CITATION.chunkId);
  });
});

test("export 不依赖 office 插件：office 缺席也能导出（AC5 反向证据）", async () => {
  await withService(freshState({ office: false }), async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    const { exec } = fakeExec();
    const result = await service.export(ACTOR, draft.id, "docx", exec);
    assert.ok(Buffer.from(result.bytes, "base64").byteLength > 0, "自包含 OOXML 生成器直接产出 docx");
  });
});

// ---- OW-11 页面导出（2026-11-02；2026-12 起走本插件自产 OOXML） --------------

const ACTOR_PEER = Object.freeze({ principalId: "user-2", organizationId: "org-1", requestId: "req-2", resolvedBy: "test-host" });

/** 协作者桩：默认模型 + 官方 llm 流的固定文本（只改注入，不自建模型路由）。 */
function modelStub(text) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: "test", model: "fake-model" }) },
    llm: {
      listProviders: () => [{ id: "test" }],
      stream: async function* stream() {
        yield { type: "text-delta", text };
        yield { type: "finish", reason: { kind: "stop" } };
      },
    },
  };
}

/** 导出件里的段落序列（每段纯文本），用于「正文逐块一致」这类断言。 */
async function exportedTexts(exported) {
  return docxParagraphs(await docxXml(exported)).map((part) =>
    [...part.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)]
      .map((match) => match[1]
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'"))
      .join(""));
}

test("OW-11 写作页导出：草稿不做规范闸门，P0 未清零仍直接出 docx", async () => {
  const state = freshState();
  await withService(state, async (service) => {
    // 请示缺规范尾语 → 规则引擎 P0；页面导出不因此阻断（用户明确纠正）。
    const { session, draft } = await draftOf(service, "request", REQUEST_BLOCKS_NO_ENDING, "购置防汛应急物资");
    assert.ok(draft.normReport.summary.errors > 0, "夹具应含 P0（前置确认）");

    const exported = await service.exportDraftDocument(ACTOR, draft.id);
    assert.equal(exported.fileName, `${session.subject}.docx`, "标题取会话事由");
    assert.equal(exported.mimeType, DOCX_MEDIA_TYPE);
    assert.equal(exported.blocks, REQUEST_BLOCKS_NO_ENDING.length + 4, "标题前空 4 行");
    assert.ok(Buffer.from(exported.bytes, "base64").byteLength > 0);

    const xml = await docxXml(exported);
    assert.match(xml, /<w:pgSz w:w="11906" w:h="16838"\/>/, "默认携带机关模板版式（国标纸张）");
    assert.match(xml, /w:top="1701"/, "上边距 30mm");
    assert.match(xml, /<w:jc w:val="center"\/>/, "标题居中");

    // 无副作用：不落工作副本、不跑 content_export、不归档 library。
    assert.deepEqual(state.opens, []);
    assert.deepEqual(state.executions, []);
    assert.deepEqual(state.imports, []);
  });
});

test("OW-11 写作页导出：版式覆盖仅作参数传递，violations 不阻断", async () => {
  await withService(freshState(), async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    assert.equal(draft.normReport.summary.errors, 0);
    const exported = await service.exportDraftDocument(ACTOR, draft.id, {
      overrides: { paper: { widthMm: 100, heightMm: 120 } },
    });
    assert.equal(exported.blocks, CLEAN_BLOCKS.length + 4, "导出块数含标题前 4 空行");
    const xml = await docxXml(exported);
    assert.match(xml, /<w:pgSz w:w="5669" w:h="6803"\/>/, "100×120mm 覆盖照进 OOXML，不因版式违规阻断");
  });
});

test("OW-11 改写页导出：正文取 rewriteResult.content 并按会话事由命名", async () => {
  const state = freshState({ model: modelStub(REQUEST_BLOCKS_NO_ENDING.map((block) => block.text).join("\n")) });
  await withService(state, async (service) => {
    const rewritten = await service.rewriteDocument(ACTOR, { text: "关于购置防汛应急物资的请示" }, "语气更正式");
    assert.ok(rewritten.recordId);
    const exported = await service.exportRecordDocument(ACTOR, rewritten.recordId);

    assert.equal(exported.fileName, "关于购置防汛应急物资的请示.docx", "标题取记录主题（改写正文首行）");
    assert.equal(exported.blocks, REQUEST_BLOCKS_NO_ENDING.length + 4);
    const texts = (await exportedTexts(exported)).filter((text) => text !== "");
    // 标题 + 正文逐块出现且顺序一致（公文版式会插入空行，故只断言顺序与内容）。
    assert.equal(texts[0], "关于购置防汛应急物资的请示", "首块为标题");
    let cursor = 1;
    // 正文第一块就是标题文本，它已经作为文件名出现在 titles[0]。
    const bodyBlocks = REQUEST_BLOCKS_NO_ENDING[0].text === texts[0] ? REQUEST_BLOCKS_NO_ENDING.slice(1) : REQUEST_BLOCKS_NO_ENDING;
    for (const block of bodyBlocks) {
      const found = texts.indexOf(block.text, cursor);
      assert.ok(found >= cursor, `正文块按序出现：${block.text.slice(0, 12)}`);
      cursor = found + 1;
    }
    assert.deepEqual(state.executions, [], "改写导出与被检查原文无关：不重跑规则引擎");
  });
});

test("存量改写记录读取/导出剥离【引用N】标记（2026-11-16 读取投影，与草稿同口径）", async () => {
  const state = freshState({ model: modelStub(REQUEST_BLOCKS_NO_ENDING.map((block) => block.text).join("\n")) });
  await withService(state, async (service) => {
    const rewritten = await service.rewriteDocument(ACTOR, { text: "关于购置防汛应急物资的请示" }, "语气更正式");
    // 模拟存量记录（写入层剥离上线前落库）：直接经存储层把结果改回带标记版本。
    await service.store.updateRecord(ACTOR, rewritten.recordId, "rewrite", {
      subject: "关于购置防汛应急物资的请示",
      sourceContent: "关于购置防汛应急物资的请示",
      warnings: [],
      direction: "语气更正式",
      rewriteResult: {
        content: "关于购置防汛应急物资的请示\n【引用1】现将有关事项通知如下：\n【引用 2】请各单位遵照执行。\n某某市应急管理局\n2026年10月25日",
      },
    });

    const record = await service.getRecord(ACTOR, rewritten.recordId);
    assert.doesNotMatch(record.rewriteResult.content, /【\s*引用/, "读取投影剥离引用标记");
    assert.ok(record.rewriteResult.content.includes("现将有关事项通知如下："), "剥离标记不删内容");

    const exported = await service.exportRecordDocument(ACTOR, rewritten.recordId);
    for (const text of await exportedTexts(exported)) {
      assert.doesNotMatch(text, /【\s*引用/, "导出件不得残留引用标记");
    }
  });
});

test("OW-11 检查页导出：报告含计数摘要 / 问题清单 / 模型审读三段结构", async () => {
  const state = freshState({
    model: modelStub("一、错别字：未发现明显问题\n二、标点：建议统一为全角"),
  });
  await withService(state, async (service) => {
    const checked = await service.checkDocument(
      ACTOR,
      { text: REQUEST_BLOCKS_NO_ENDING.map((block) => block.text).join("\n") },
      "request",
    );
    assert.ok(checked.summary.errors > 0, "夹具应含 P0（前置确认）");
    const exported = await service.exportRecordDocument(ACTOR, checked.recordId);

    assert.ok(exported.fileName.endsWith("-检查报告.docx"));
    const texts = await exportedTexts(exported);
    assert.equal(texts[4], "关于购置防汛应急物资的请示-检查报告", "标题前 4 块为空行，首块标题为报告标题");
    assert.ok(texts.includes(`检查结果：${checked.summary.errors} 个错误 · ${checked.summary.warnings} 个提醒 · ${checked.summary.infos} 个提示`));
    assert.ok(texts.includes("文种：request"));
    assert.ok(texts.includes("一、规范检查问题"));
    assert.ok(texts.some((text) => text.startsWith("[error] CHK-R001：")), "问题逐条带严重级与规则名");
    assert.ok(!texts.includes("二、转换提示"), "无转换告警时不出现该段");
    assert.ok(texts.includes("三、模型审读意见"));
    assert.ok(texts.includes("二、标点：建议统一为全角"), "审读意见按行拆块");

    // 报告标题居中（小标宋二号），章节标题为黑体三号普通段落（2026-11-16 公文版式）。
    const paragraphs = docxParagraphs(await docxXml(exported));
    assert.match(paragraphs[4], /<w:jc w:val="center"\/>/, "报告标题居中");
    const headings = paragraphs.filter((part) => /w:eastAsia="黑体"/.test(part));
    assert.equal(headings.length, 2, "两个章节标题均为黑体一级标题");
  });
});

test("OW-11 导出：转换告警存在时报告补齐「二、转换提示」段", async () => {
  const state = freshState({ model: modelStub("未发现明显问题") });
  await withService(state, async (service) => {
    // 上传 docx 才会产生转换告警（粘贴正文恒为空数组），据此覆盖 warnings 非空分支。
    // 告警来自仓库内共享转换器（packages/converters），不再是资料库侧。
    const checked = await service.checkDocument(ACTOR, { bytes: await minimalDocx(), fileName: "请示.docx" }, undefined);
    const record = await service.getRecord(ACTOR, checked.recordId);
    assert.ok(record.warnings.length > 0, "记录级告警来自转换链（前置确认）");
    const exported = await service.exportRecordDocument(ACTOR, checked.recordId);
    assert.ok(exported.blocks > 0);
    const texts = await exportedTexts(exported);
    assert.ok(texts.includes("二、转换提示"), "存在告警时出现该段");
    for (const warning of record.warnings) assert.ok(texts.includes(warning), `告警逐条进报告：${warning}`);
    assert.ok(
      texts.indexOf("一、规范检查问题") < texts.indexOf("二、转换提示") &&
        texts.indexOf("二、转换提示") < texts.indexOf("三、模型审读意见"),
      "三个章节按序出现",
    );
  });
});

test("OW-11 导出：块数超上限 ow/export-failed 明确拒绝，不静默截断", async () => {
  const state = freshState();
  await withService(state, async (service) => {
    const blocks = Array.from({ length: 2001 }, (_, index) => ({ kind: "paragraph", text: `第${index + 1}段。` }));
    const { draft } = await draftOf(service, "notice", blocks);
    await assert.rejects(
      () => service.exportDraftDocument(ACTOR, draft.id),
      (cause) => {
        assert.equal(cause.code, "ow/export-failed");
        assert.deepEqual(cause.details, { blocks: 2001 + 4 }, "上限按渲染后块数（含标题前空行）");
        return true;
      },
    );
    assert.deepEqual(state.imports, [], "超限在写任何文件之前就拒绝");
  });
});

test("OW-11 导出：跨主体（个人范围非属主）ow/unauthorized", async () => {
  const state = freshState();
  await withService(state, async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    await assert.rejects(
      () => service.exportDraftDocument(ACTOR_PEER, draft.id),
      (cause) => {
        assert.equal(cause.code, "ow/unauthorized");
        return true;
      },
    );
    assert.deepEqual(state.imports, []);
  });
});

test("OW-11 导出：office 缺席时三页导出照常可用（自包含生成器）", async () => {
  await withService(freshState({ office: false, model: modelStub("未发现明显问题") }), async (service) => {
    const { draft } = await draftOf(service, "notice", CLEAN_BLOCKS);
    const draftExport = await service.exportDraftDocument(ACTOR, draft.id);
    assert.ok(Buffer.from(draftExport.bytes, "base64").byteLength > 0);
    const checked = await service.checkDocument(ACTOR, { text: "关于购置防汛应急物资的请示" }, undefined);
    const recordExport = await service.exportRecordDocument(ACTOR, checked.recordId);
    assert.ok(Buffer.from(recordExport.bytes, "base64").byteLength > 0);
  });
});