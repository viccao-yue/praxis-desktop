// OW-06 写作主链路服务单测（issue-006）：真实存储栈上的提纲/初稿/续写/改写。
// 覆盖验收：3 类公文（通知/报告/请示）各完成「提纲→初稿」，通知完成续写与三种
// 范围改写；报告与修订绑定；乐观并发；跨界绑定拒绝；历史修订只读；无外部进程。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "generation");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: {
    service: path.join(packageRoot, "src/services/official-writing-service.ts"),
    compose: path.join(packageRoot, "src/services/compose.ts"),
  },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const { OfficialWritingService, applyRewrite, mergeCitations } = await import(
  pathToFileURL(path.join(artifact, "service.js"))
);
const { buildOptimizePrompt } = await import(pathToFileURL(path.join(artifact, "compose.js")));
const { Context } = await import("@deepseek-ai/cordis");
const Storage = (await import("@deepseek-ai/dsh-storage")).default;
const JsonStorage = await import("@deepseek-ai/dsh-storage-json");
const StorageDomain = await import("@deepseek-ai/dsh-storage-domain");

const ACTOR = Object.freeze({ principalId: "user-1", organizationId: "org-1", requestId: "req-1", resolvedBy: "test-host" });
const ACTOR_PEER = Object.freeze({ principalId: "user-2", organizationId: "org-1", requestId: "req-2", resolvedBy: "test-host" });
const ACTOR_ORG2 = Object.freeze({ principalId: "user-3", organizationId: "org-2", requestId: "req-3", resolvedBy: "test-host" });
const CITE_A = Object.freeze({
  documentId: "doc-1", assetId: "asset-1", revisionId: "rev-1", chunkId: "chunk-1",
  name: "公文处理办法.md", location: "第三章", excerpt: "公文种类", score: 0.83,
});
const CITE_B = Object.freeze({
  documentId: "doc-2", assetId: "asset-2", revisionId: "rev-2", chunkId: "chunk-2",
  name: "应急预案.md", location: "第一节", excerpt: "值班要求", score: 0.77,
});

async function boot(root) {
  const ctx = new Context();
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root });
  await ctx.plugin(StorageDomain, { backend: "json" });
  await ctx.plugin(OfficialWritingService);
  return { ctx, service: ctx.workdshOfficialWriting };
}

async function withService(run) {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-gen-"));
  try {
    const { ctx, service } = await boot(path.join(root, "storage"));
    try {
      return await run(service);
    } finally {
      await ctx.fiber.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function codeOf(thrown) {
  return thrown?.code;
}

async function errorCode(promise) {
  return codeOf(await promise.then(() => null, (error) => error));
}

const OUTLINE = [
  { title: "标题", points: ["关于加强汛期安全生产工作的通知"] },
  { title: "主送机关", points: ["各成员单位"] },
  { title: "通知事项", points: ["自查要求", "隐患上报", "值班值守"] },
  { title: "落款", points: ["某某市应急管理局", "2026年10月25日"] },
];

const NOTICE_BLOCKS = [
  { kind: "title", text: "关于加强汛期安全生产工作的通知" },
  { kind: "salutation", text: "各成员单位：" },
  { kind: "heading", text: "一、总体要求", level: 1 },
  { kind: "paragraph", text: "坚持人民至上、生命至上，压实属地管理责任。" },
  { kind: "heading", text: "二、具体安排", level: 1 },
  { kind: "heading", text: "（一）值班值守。", level: 2 },
  { kind: "paragraph", text: "实行24小时值班值守，重大隐患即刻上报。" },
  { kind: "attachment", text: "附件：汛期值班表" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

const REPORT_BLOCKS = [
  { kind: "title", text: "关于2026年度安全生产工作的报告" },
  { kind: "salutation", text: "某某省应急管理厅：" },
  { kind: "heading", text: "一、主要情况", level: 1 },
  { kind: "paragraph", text: "全年未发生重大安全事故，隐患整改率稳步提升。" },
  { kind: "heading", text: "二、下一步安排", level: 1 },
  { kind: "paragraph", text: "持续开展专项检查，强化源头治理。" },
  { kind: "paragraph", text: "特此报告。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

const REQUEST_BLOCKS = [
  { kind: "title", text: "关于购置防汛应急物资的请示" },
  { kind: "salutation", text: "某某省应急管理厅：" },
  { kind: "heading", text: "一、请示缘由", level: 1 },
  { kind: "paragraph", text: "现有防汛物资储备不足，难以满足汛期需要。" },
  { kind: "heading", text: "二、请示事项", level: 1 },
  { kind: "paragraph", text: "恳请批准购置一批防汛应急物资。" },
  { kind: "paragraph", text: "妥否，请批示。" },
  { kind: "signature", text: "某某市应急管理局" },
  { kind: "date", text: "2026年10月25日" },
];

const BLOCKS_BY_TYPE = { notice: NOTICE_BLOCKS, report: REPORT_BLOCKS, request: REQUEST_BLOCKS };
const SUBJECTS = {
  notice: "汛期安全生产工作",
  report: "2026年度安全生产工作",
  request: "购置防汛应急物资",
};

test("三类公文各完成「提纲→初稿」：hints 参与指引、docType 决定骨架、报告绑定修订", async () => {
  await withService(async (service) => {
    const skeletons = {};
    for (const docType of ["notice", "report", "request"]) {
      const session = await service.createSession(ACTOR, { docType, subject: SUBJECTS[docType] });
      assert.equal(session.currentDraftId, undefined, "生成草稿前会话不绑定草稿");

      // 提纲指引：docType 影响骨架默认值，hints 参与生成（回显）。
      const guide = await service.outlineGuide(ACTOR, session.id, "突出汛期安全");
      assert.equal(guide.session.id, session.id);
      assert.equal(guide.docType.key, docType);
      assert.equal(guide.hints, "突出汛期安全");
      assert.ok(guide.skeleton.length >= 4, "骨架来自文种登记表，非空");
      skeletons[docType] = JSON.stringify(guide.skeleton);

      const outline = await service.proposeOutline(ACTOR, session.id, OUTLINE);
      assert.equal(outline.revision, 1, "每次 propose 为新提纲对象（OW-05 存储面形态）");
      assert.equal(outline.sessionId, session.id);

      // 初稿指引：提纲跨界在下一个用例覆盖；这里验证提纲已持久化且块规范就绪。
      const draftGuide = await service.draftGuide(ACTOR, session.id, outline.id);
      assert.deepEqual(draftGuide.outline, outline, "提纲已持久化并可回读");
      assert.ok(draftGuide.blockKinds.length >= 5, "块规范随指引返回");
      assert.equal(draftGuide.citationPlaceholder, "【引用N】");

      // 初稿：结构化块 → 正文 + 复检 + 绑定当前草稿。
      const draft = await service.generateDraft(ACTOR, session.id, outline.id, BLOCKS_BY_TYPE[docType]);
      assert.equal(draft.sessionId, session.id);
      assert.equal(draft.number, 1);
      assert.equal(draft.revision, 1);
      assert.equal(
        draft.content,
        BLOCKS_BY_TYPE[docType].map((block) => block.text).join("\n"),
        "正文为块文本的规范序列化",
      );
      assert.ok(draft.normReport, "初稿必须携带复检报告");
      assert.equal(draft.normReport.draftId, draft.id, "报告与草稿修订强绑定");
      assert.equal(draft.normReport.draftRevision, draft.revision);
      const sessionAfter = await service.getSession(ACTOR, session.id);
      assert.equal(sessionAfter.currentDraftId, draft.id, "生成后绑定为会话当前草稿");
    }
    assert.notEqual(skeletons.notice, skeletons.report, "不同文种的骨架默认值不同（docType 影响生成）");
    assert.notEqual(skeletons.report, skeletons.request);
  });
});

test("规则复检捕获违规并与修订绑定（CHK-OW001 半角标点）", async () => {
  await withService(async (service) => {
    const session = await service.createSession(ACTOR, { docType: "notice", subject: SUBJECTS.notice });
    const outline = await service.proposeOutline(ACTOR, session.id, OUTLINE);
    const draft = await service.generateDraft(ACTOR, session.id, outline.id, [
      { kind: "title", text: "关于加强汛期安全生产工作的通知" },
      { kind: "paragraph", text: "发现问题,立即整改。" }, // 半角逗号 → CHK-OW001
    ]);
    const issue = draft.normReport.issues.find((entry) => entry.rule === "CHK-OW001");
    assert.ok(issue, "半角标点必须被规则引擎捕获");
    assert.ok(issue.location?.blockId, "违规定位到块");
    assert.equal(draft.normReport.summary.errors + draft.normReport.summary.warnings >= 1, true);
  });
});

test("跨会话引用拒绝：他属会话的提纲不得用于生成（掩码为 ow/binding-invalid）", async () => {
  await withService(async (service) => {
    const sessionA = await service.createSession(ACTOR, { docType: "notice", subject: SUBJECTS.notice });
    const sessionB = await service.createSession(ACTOR, { docType: "report", subject: SUBJECTS.report });
    const outline = await service.proposeOutline(ACTOR, sessionA.id, OUTLINE);
    assert.equal(await errorCode(service.draftGuide(ACTOR, sessionB.id, outline.id)), "ow/binding-invalid");
    assert.equal(
      await errorCode(service.generateDraft(ACTOR, sessionB.id, outline.id, NOTICE_BLOCKS)),
      "ow/binding-invalid",
    );
  });
});

test("continueDraft：锚点后插入新修订、不覆盖既有段落、引用沿用并去重", async () => {
  await withService(async (service) => {
    const session = await service.createSession(ACTOR, { docType: "notice", subject: SUBJECTS.notice });
    const outline = await service.proposeOutline(ACTOR, session.id, OUTLINE);
    const draft = await service.generateDraft(ACTOR, session.id, outline.id, NOTICE_BLOCKS, [CITE_A]);
    const guide = await service.revisionGuide(ACTOR, draft.id);
    assert.equal(guide.draft.revision, 1);
    const anchorId = guide.blocks.find((block) => block.kind === "heading" && block.level === 2).id;
    const anchorIndex = guide.blocks.findIndex((block) => block.id === anchorId);

    const continued = await service.continueDraft(ACTOR, draft.id, {
      expectedRevision: 1,
      afterBlockId: anchorId,
      blocks: [{ kind: "paragraph", text: "各岗位要明确带班领导，落实交接班记录。" }],
      citations: [CITE_B],
    });
    assert.equal(continued.id, draft.id, "修订属于同一草稿对象");
    assert.equal(continued.revision, 2, "新修订单调递增");
    assert.equal(continued.normReport.draftRevision, 2, "复检报告绑定新修订");

    const lines = continued.content.split("\n");
    const before = draft.content.split("\n");
    assert.equal(lines.length, before.length + 1, "只插入一行");
    assert.equal(lines[anchorIndex + 1], "各岗位要明确带班领导，落实交接班记录。", "新块插在锚点之后");
    assert.deepEqual(
      [...lines.slice(0, anchorIndex + 1), ...lines.slice(anchorIndex + 2)],
      before,
      "既有段落逐字节保持不变（不覆盖）",
    );
    assert.deepEqual(
      continued.citations.map((citation) => citation.documentId),
      ["doc-1", "doc-2"],
      "既有引用沿用 + 新增引用合并",
    );

    // 幂等去重：重复传入同一引用不产生重复绑定。
    const deduped = await service.continueDraft(ACTOR, draft.id, {
      expectedRevision: 2,
      afterBlockId: anchorId,
      blocks: [{ kind: "paragraph", text: "补充：交接班记录按周报送。" }],
      citations: [CITE_B],
    });
    assert.deepEqual(
      deduped.citations.map((citation) => citation.documentId),
      ["doc-1", "doc-2"],
      "重复引用按 documentId|revisionId|chunkId 去重",
    );

    // 缺省锚点 = 文末追加。
    const appended = await service.continueDraft(ACTOR, draft.id, {
      expectedRevision: 3,
      blocks: [{ kind: "paragraph", text: "本通知自印发之日起施行。" }],
    });
    assert.equal(appended.revision, 4, "插入后修订继续递增");
    assert.ok(appended.content.endsWith("本通知自印发之日起施行。"));

    // 错误路径：锚点不存在 / 修订过期。
    assert.equal(
      await errorCode(
        service.continueDraft(ACTOR, draft.id, {
          expectedRevision: 4,
          afterBlockId: "b999",
          blocks: [{ kind: "paragraph", text: "x" }],
        }),
      ),
      "ow/draft-invalid",
    );
    assert.equal(
      await errorCode(
        service.continueDraft(ACTOR, draft.id, {
          expectedRevision: 2, // 已过期（当前为 4）
          blocks: [{ kind: "paragraph", text: "x" }],
        }),
      ),
      "ow/revision-conflict",
    );
  });
});

test("rewriteDraft：sentence/paragraph 单块替换、section 范围替换，历史修订只读", async () => {
  await withService(async (service) => {
    const session = await service.createSession(ACTOR, { docType: "notice", subject: SUBJECTS.notice });
    const outline = await service.proposeOutline(ACTOR, session.id, OUTLINE);
    const draft = await service.generateDraft(ACTOR, session.id, outline.id, NOTICE_BLOCKS);
    const originalLines = draft.content.split("\n");
    const guide = await service.revisionGuide(ACTOR, draft.id);
    const paragraphBlock = guide.blocks.find((block) => block.text === "实行24小时值班值守，重大隐患即刻上报。");
    const dateBlock = guide.blocks.find((block) => block.kind === "date");
    const sectionHeading = guide.blocks.find((block) => block.kind === "heading" && block.level === 1);

    // sentence：段落内句子改写（返回整块新文本，kind 不变）。
    const sentenceRewritten = await service.rewriteDraft(ACTOR, draft.id, {
      expectedRevision: 1,
      scope: "sentence",
      blockId: paragraphBlock.id,
      blocks: [{ kind: "paragraph", text: "实行24小时值班值守，重大隐患两小时内上报。" }],
    });
    const sentenceLines = sentenceRewritten.content.split("\n");
    assert.equal(sentenceLines[originalLines.indexOf(paragraphBlock.text)], "实行24小时值班值守，重大隐患两小时内上报。");
    assert.equal(sentenceRewritten.revision, 2);

    // paragraph：成文日期改写。
    const paragraphRewritten = await service.rewriteDraft(ACTOR, draft.id, {
      expectedRevision: 2,
      scope: "paragraph",
      blockId: dateBlock.id,
      blocks: [{ kind: "date", text: "2026年11月1日" }],
    });
    const paragraphLines = paragraphRewritten.content.split("\n");
    assert.equal(paragraphLines.at(-1), "2026年11月1日");
    assert.equal(paragraphLines.at(-2), "某某市应急管理局", "目标之外块保持不变");

    // section：按 sectionTitle 定位并整节替换（首块为同层级标题）。
    const sectionRewritten = await service.rewriteDraft(ACTOR, draft.id, {
      expectedRevision: 3,
      scope: "section",
      sectionTitle: "二、具体安排",
      blocks: [
        { kind: "heading", text: "二、工作要求", level: 1 },
        { kind: "paragraph", text: "各单位要立即组织落实，并于每周五报送进展。" },
      ],
    });
    const sectionLines = sectionRewritten.content.split("\n");
    assert.ok(sectionLines.includes("二、工作要求"));
    assert.ok(!sectionLines.includes("（一）值班值守。"), "旧节内子块必须被替换移除");
    assert.ok(!sectionLines.includes("二、具体安排"));
    assert.ok(sectionLines.includes("附件：汛期值班表"), "节范围终止于附件说明，不得吞并落款区");
    assert.ok(sectionLines.includes("某某市应急管理局"), "署名保持不变");
    assert.equal(sectionRewritten.revision, 4);

    // section：按 blockId 定位标题块。
    const byId = await service.rewriteDraft(ACTOR, draft.id, {
      expectedRevision: 4,
      scope: "section",
      blockId: sectionHeading.id,
      blocks: [{ kind: "heading", text: "一、总体要求（修订）", level: 1 }],
    });
    assert.ok(byId.content.split("\n").includes("一、总体要求（修订）"));

    // 错误路径：kind 变更 / 块数不符 / 层级不符 / 定位不存在。
    assert.equal(
      await errorCode(
        service.rewriteDraft(ACTOR, draft.id, {
          expectedRevision: 5,
          scope: "sentence",
          blockId: paragraphBlock.id,
          blocks: [{ kind: "heading", text: "一、x", level: 1 }],
        }),
      ),
      "ow/draft-invalid",
    );
    assert.equal(
      await errorCode(
        service.rewriteDraft(ACTOR, draft.id, {
          expectedRevision: 5,
          scope: "paragraph",
          blockId: paragraphBlock.id,
          blocks: [
            { kind: "paragraph", text: "a" },
            { kind: "paragraph", text: "b" },
          ],
        }),
      ),
      "ow/draft-invalid",
    );
    assert.equal(
      await errorCode(
        service.rewriteDraft(ACTOR, draft.id, {
          expectedRevision: 5,
          scope: "section",
          blockId: sectionHeading.id,
          blocks: [{ kind: "heading", text: "一、x", level: 2 }],
        }),
      ),
      "ow/draft-invalid",
    );
    assert.equal(
      await errorCode(
        service.rewriteDraft(ACTOR, draft.id, {
          expectedRevision: 5,
          scope: "paragraph",
          blockId: "b999",
          blocks: [{ kind: "paragraph", text: "x" }],
        }),
      ),
      "ow/draft-invalid",
    );

    // 历史修订只读：早期修订逐字节保持原样。
    const revisions = await service.listDraftRevisions(ACTOR, draft.id);
    assert.deepEqual(
      revisions.map((revision) => revision.revision),
      [1, 2, 3, 4, 5],
    );
    assert.equal(revisions[0].content, draft.content, "修订 1 未被改写");
    const firstAgain = await service.getDraft(ACTOR, draft.id, 1);
    assert.equal(firstAgain.content, draft.content);
  });
});

test("applyRewrite/mergeCitations 纯函数直测：section 边界止于结构块", () => {
  const blocks = [
    { id: "b1", kind: "title", text: "标题" },
    { id: "b2", kind: "salutation", text: "各成员单位：" },
    { id: "b3", kind: "heading", text: "一、A", level: 1 },
    { id: "b4", kind: "paragraph", text: "a1" },
    { id: "b5", kind: "heading", text: "（一）a1-1", level: 2 },
    { id: "b6", kind: "paragraph", text: "a1-2" },
    { id: "b7", kind: "signature", text: "署名" },
  ];
  const merged = applyRewrite(
    blocks,
    { scope: "section", sectionTitle: "一、A" },
    [{ kind: "heading", text: "一、A（改）", level: 1 }],
  );
  assert.deepEqual(
    merged.map((block) => block.text),
    ["标题", "各成员单位：", "一、A（改）", "署名"],
    "section 范围含子级标题与段落，止于落款区",
  );

  const carried = [{ ...CITE_A }];
  assert.deepEqual(mergeCitations(carried).length, 1, "无新增时沿用既有引用");
  assert.deepEqual(mergeCitations(carried, [CITE_A, CITE_B]).map((c) => c.documentId), ["doc-1", "doc-2"]);
});

test("buildOptimizePrompt：优化提示词结合最新提纲（2026-10-27 第六轮需求①）", () => {
  const base = {
    docType: "notice",
    subject: "汛期安全生产工作",
    content: "关于加强汛期安全生产工作的通知\n各成员单位：",
    direction: "压缩篇幅",
  };
  const withOutline = buildOptimizePrompt({ ...base, outline: { sections: OUTLINE } });
  assert.ok(withOutline.user.includes("最新提纲"), "有提纲时注入最新提纲块");
  assert.ok(withOutline.user.includes("通知事项"), "提纲分区标题进入提示词");
  assert.ok(withOutline.user.includes("优化方向（按此修改"), "优化方向保留");
  const withoutOutline = buildOptimizePrompt(base);
  assert.ok(!withoutOutline.user.includes("最新提纲"), "无提纲草稿仍可优化，不出现提纲块");
});

test("无外部进程：src/services 与 src/tools 不得引用 spawn/execFile/child_process", () => {
  const forbidden = /spawn|execFile|child_process/;
  const roots = [
    path.join(packageRoot, "src", "services"),
    path.join(packageRoot, "src", "tools"),
  ];
  for (const dir of roots) {
    for (const file of readdirSync(dir)) {
      const source = readFileSync(path.join(dir, file), "utf8");
      assert.doesNotMatch(source, forbidden, `${dir}/${file} 出现外部进程引用`);
    }
  }
});

// ---- 生成任务（2026-11-02 第十轮：生成中切换/退出不丢结果） ------------------

const MODEL_TEXT = [
  "关于加强汛期安全生产工作的通知",
  "各成员单位：",
  "一、总体要求",
  "落实24小时值班值守要求。",
  "某某市应急管理局",
  "2026年10月25日",
].join("\n");

/** 协作者桩：默认模型 + 可编排的官方 llm 流（不新建模型路由，只模拟 stream 语义）。
 * resolveCallConfig 可选注入——模拟官方 LlmRuntime 的调用配置校验探测面。 */
function modelStub(stream, resolveCallConfig) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: "test", model: "fake-model" }) },
    llm: {
      listProviders: () => [{ id: "test" }],
      stream,
      ...(resolveCallConfig === undefined ? {} : { resolveCallConfig }),
    },
  };
}

async function withModelService(model, run) {
  const root = await mkdtemp(path.join(tmpdir(), "workdsh-ow-owtask-"));
  try {
    const { ctx, service } = await boot(path.join(root, "storage"));
    service.attachCollaborators(model);
    try {
      return await run(service);
    } finally {
      await ctx.fiber.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 轮询任务直到离开 running（真实链路无回调，页面同样以轮询读取状态）。 */
async function waitSettled(service, actor, taskId) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const task = await service.getGenerationTask(actor, taskId);
    if (task.status !== "running") return task;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`任务 ${taskId} 未在预期时间内结束`);
}

test("生成任务：compose 在服务端跑完并落草稿，任务只存状态与结果回执", async () => {
  await withModelService(
    modelStub(async function* stream() {
      yield { type: "text-delta", text: MODEL_TEXT };
      yield { type: "finish", reason: { kind: "stop" } };
    }),
    async (service) => {
      const session = await service.createSession(ACTOR, { docType: "notice", subject: SUBJECTS.notice });
      const outline = await service.proposeOutline(ACTOR, session.id, OUTLINE);
      const started = await service.startGenerationTask(ACTOR, {
        kind: "compose",
        label: "正在生成",
        sessionId: session.id,
        outlineId: outline.id,
        materialInstruction: "仅仿写风格",
      });
      assert.equal(started.status, "running", "启动即返回进行中投影，不阻塞页面");
      assert.ok(started.id.startsWith("owtask-"));
      const settled = await waitSettled(service, ACTOR, started.id);
      assert.equal(settled.status, "succeeded");
      assert.ok(settled.finishedAt);
      assert.ok(settled.resultDraftId, "结果回执指向草稿对象");
      const draft = await service.getDraft(ACTOR, settled.resultDraftId);
      assert.equal(draft.revision, 1);
      assert.ok(draft.content.includes("各成员单位："), "模型产出经结构化块落稿");
      assert.equal(settled.sourceText, undefined, "compose 任务不携带改写正文");
      const listed = await service.listGenerationTasks(ACTOR);
      assert.deepEqual(listed.map((task) => task.id), [started.id], "tasks.list 可恢复任务（页面重进）");
    },
  );
});

test("生成任务：模型失败 → 任务置 failed 并保留全部输入（一键重试的数据来源）", async () => {
  await withModelService(
    modelStub(async function* stream() {
      yield { type: "finish", reason: { kind: "error", failure: { code: "network", message: "连接中断" } } };
    }),
    async (service) => {
      const started = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "语气更正式",
        direction: "语气更正式",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      const settled = await waitSettled(service, ACTOR, started.id);
      assert.equal(settled.status, "failed");
      assert.equal(settled.errorCode, "ow/model-failed");
      assert.ok(settled.errorMessage.includes("连接中断"));
      assert.equal(settled.sourceText, "关于加强汛期安全生产工作的通知", "失败保留已解析正文");
      assert.equal(settled.direction, "语气更正式", "失败保留方向");
      assert.equal(settled.resultRecordId, undefined, "失败不得伪造结果回执");
      // 重试 = 用任务上的原输入重新发起（页面「重试」按钮同一路径）。
      assert.ok(await service.listRecords(ACTOR).then((records) => records.length === 0), "失败不落记录");
    },
  );
});

test("生成任务：取消在服务端 abort 模型流，任务置 cancelled 且输入保留", async () => {
  await withModelService(
    modelStub(async function* stream(options) {
      await new Promise((resolve, reject) => {
        const signal = options.signal;
        if (signal === undefined) {
          resolve();
          return;
        }
        if (signal.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      yield { type: "finish", reason: { kind: "stop" } };
    }),
    async (service) => {
      const started = await service.startGenerationTask(ACTOR, {
        kind: "check",
        label: "公文检查",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      const cancelled = await service.cancelGenerationTask(ACTOR, started.id);
      assert.equal(cancelled.status, "cancelled");
      const settled = await waitSettled(service, ACTOR, started.id);
      assert.equal(settled.status, "cancelled", "abort 后不得被失败覆盖");
      assert.equal(settled.sourceText, "关于加强汛期安全生产工作的通知", "取消保留输入");
      // 幂等：已结束任务再次取消原样返回。
      assert.equal((await service.cancelGenerationTask(ACTOR, started.id)).status, "cancelled");
      assert.equal(await errorCode(service.getGenerationTask(ACTOR, "owtask-missing")), "ow/task-not-found");
    },
  );
});

test("生成任务：跨主体/跨组织读写任务 loud 拒绝（任务属主服务端派生）", async () => {
  await withModelService(
    modelStub(async function* stream() {
      yield { type: "finish", reason: { kind: "error", failure: { code: "network", message: "连接中断" } } };
    }),
    async (service) => {
      const started = await service.startGenerationTask(ACTOR, {
        kind: "check",
        label: "公文检查",
        source: { text: "正文" },
      });
      await waitSettled(service, ACTOR, started.id);
      assert.equal(await errorCode(service.getGenerationTask(ACTOR_PEER, started.id)), "ow/unauthorized");
      assert.equal(await errorCode(service.cancelGenerationTask(ACTOR_ORG2, started.id)), "ow/unauthorized");
      assert.deepEqual(await service.listGenerationTasks(ACTOR_PEER), []);
      assert.deepEqual(await service.listGenerationTasks(ACTOR_ORG2), []);
    },
  );
});

test("深度思考开关：resolveCallConfig 探测后显式传等级（关=off、开=high）；maxTokens 不硬编码（2026-11-04 用户决定）", async () => {
  const seen = [];
  await withModelService(
    modelStub(
      async function* stream(options) {
        seen.push({ reasoningEffort: options.reasoningEffort, maxTokens: options.maxTokens });
        yield { type: "reasoning-delta", text: "推理中……" };
        yield { type: "text-delta", text: "改写后的正文。" };
        yield { type: "finish", reason: { kind: "stop" } };
      },
      // 探测面：off 与 high 都被接受（主流模型登记了 reasoningEfforts）。
      async () => ({}),
    ),
    async (service) => {
      // 关思考显式 off（省略会被运行时用适配器默认等级补齐导致仍在思考——
      // 2026-11-10 用户单人环境实测开/关耗时相同）；开思考显式 high。
      // 两者都不传 maxTokens——输出上限由「组织管理 → 模型配置」决定。
      const off = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      await waitSettled(service, ACTOR, off.id);
      const on = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
        thinking: true,
      });
      const settled = await waitSettled(service, ACTOR, on.id);
      assert.equal(settled.status, "succeeded");
      assert.equal(settled.thinking, true, "任务投影回带 thinking 供重试还原");
      assert.deepEqual(seen, [
        { reasoningEffort: "off", maxTokens: undefined },
        { reasoningEffort: "high", maxTokens: undefined },
      ]);
    },
  );
});

test("推理力度探测降级（2026-11-10 单人版二次修复）：off/high 被拒时按档位降级，探测一次缓存复用", async () => {
  const seen = [];
  const probed = [];
  await withModelService(
    modelStub(
      async function* stream(options) {
        seen.push(options.reasoningEffort);
        yield { type: "text-delta", text: "降级后的正文。" };
        yield { type: "finish", reason: { kind: "stop" } };
      },
      // 探测面：off/high/max/medium 全被拒，仅 low 被接受（单人环境 Qwen 通道形态）。
      async (config) => {
        probed.push(config.reasoningEffort);
        if (config.reasoningEffort !== "low") {
          throw Object.assign(new Error(`does not support reasoning effort "${config.reasoningEffort}"`), {
            code: "UNSUPPORTED_REASONING_EFFORT",
          });
        }
        return {};
      },
    ),
    async (service) => {
      // 关思考：off 被拒 → low（最小思考，避免省略被补成默认思考档）。
      const off = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      const settledOff = await waitSettled(service, ACTOR, off.id);
      assert.equal(settledOff.status, "succeeded");
      assert.equal(seen[0], "low", "off 被拒后显式降级 low");
      assert.deepEqual(probed.slice(0, 3), ["off", "minimal", "low"], "关思考探测序列 off → minimal → low");

      // 开思考：high/max/medium 被拒 → low（能思考即可，用户显式选择）。
      const on = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
        thinking: true,
      });
      const settledOn = await waitSettled(service, ACTOR, on.id);
      assert.equal(settledOn.status, "succeeded");
      assert.equal(seen[1], "low", "开思考全档被拒后降级 low");
      assert.deepEqual(probed.slice(3), ["high", "max", "medium", "low"], "开思考探测序列 high → max → medium → low");

      // 缓存复用：同模型同开关第二次任务不再探测。
      const again = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
        thinking: true,
      });
      await waitSettled(service, ACTOR, again.id);
      assert.equal(probed.length, 7, "探测结果按 provider/model/开关缓存，不重复探测");
    },
  );
});

test("无探测面运行时：思考关省略参数（旧 dsh 版本兼容），流式被拒时降档重试", async () => {
  const seen = [];
  await withModelService(
    modelStub(async function* stream(options) {
      seen.push(options.reasoningEffort);
      // 无探测面：思考关省略首档即成功（旧运行时 off 被接受或无校验）。
      if (options.reasoningEffort === "high") {
        yield {
          type: "finish",
          reason: { kind: "error", failure: { code: "UNSUPPORTED_REASONING_EFFORT", message: "high rejected" } },
        };
        return;
      }
      yield { type: "text-delta", text: "省略策略正文。" };
      yield { type: "finish", reason: { kind: "stop" } };
    }),
    async (service) => {
      const off = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      const settledOff = await waitSettled(service, ACTOR, off.id);
      assert.equal(settledOff.status, "succeeded");
      assert.equal(seen[0], undefined, "无探测面时思考关省略参数（旧版兼容）");

      const on = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
        thinking: true,
      });
      const settledOn = await waitSettled(service, ACTOR, on.id);
      assert.equal(settledOn.status, "succeeded");
      assert.deepEqual(seen.slice(1), ["high", "low"], "high 被拒时流式降档 low 重试");
    },
  );
});

test("截断降级：finish=max-tokens 且正文非空 → 任务成功并落截断告警，不再整体失败", async () => {
  await withModelService(
    modelStub(async function* stream() {
      yield { type: "text-delta", text: "改写后的完整段落，但输出被上限截断。" };
      yield { type: "finish", reason: { kind: "max-tokens" } };
    }),
    async (service) => {
      const started = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "语气更正式",
        direction: "语气更正式",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      const settled = await waitSettled(service, ACTOR, started.id);
      assert.equal(settled.status, "succeeded", "正文非空时截断不判失败");
      assert.ok(settled.resultRecordId);
      const record = await service.getRecord(ACTOR, settled.resultRecordId);
      assert.ok(
        record.warnings.some((warning) => warning.includes("截断")),
        `截断告警随记录落库：${JSON.stringify(record.warnings)}`,
      );
      assert.ok(record.rewriteResult.content.includes("改写后的完整段落"));
    },
  );
});

test("截断兜底：finish=max-tokens 且正文为空 → 仍判 ow/model-failed（不冒充成功）", async () => {
  await withModelService(
    modelStub(async function* stream() {
      yield { type: "finish", reason: { kind: "max-tokens" } };
    }),
    async (service) => {
      const started = await service.startGenerationTask(ACTOR, {
        kind: "check",
        label: "公文检查",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      const settled = await waitSettled(service, ACTOR, started.id);
      assert.equal(settled.status, "failed");
      assert.equal(settled.errorCode, "ow/model-failed");
    },
  );
});

test("流式进度：运行中任务投影带 progressText，终态清除且不落库（2026-11-03 流式显示）", async () => {
  await withModelService(
    modelStub(async function* stream() {
      yield { type: "text-delta", text: "第一段进度内容。" };
      await new Promise((resolve) => setTimeout(resolve, 60));
      yield { type: "text-delta", text: "第二段进度内容，输出仍在继续。" };
      await new Promise((resolve) => setTimeout(resolve, 60));
      yield { type: "text-delta", text: "第三段：最终完整正文。" };
      yield { type: "finish", reason: { kind: "stop" } };
    }),
    async (service) => {
      const started = await service.startGenerationTask(ACTOR, {
        kind: "rewrite",
        label: "压缩篇幅",
        direction: "压缩篇幅",
        source: { text: "关于加强汛期安全生产工作的通知" },
      });
      // 轮询等待运行中出现进度正文。
      let sawProgress = "";
      for (let i = 0; i < 100; i += 1) {
        const view = await service.getGenerationTask(ACTOR, started.id);
        if (view.status !== "running") break;
        if (view.progressText !== undefined) sawProgress = view.progressText;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(sawProgress.includes("进度内容"), `运行中投影带进度正文：${sawProgress}`);
      assert.ok(!sawProgress.includes("最终完整正文"), "进度正文随节流逐步更新");
      // 终态：进度清除，正文只在记录里。
      const settled = await waitSettled(service, ACTOR, started.id);
      assert.equal(settled.status, "succeeded");
      assert.equal(settled.progressText, undefined, "终态任务投影无进度正文");
      const listed = await service.listGenerationTasks(ACTOR);
      const finished = listed.find((task) => task.id === started.id);
      assert.equal(finished?.progressText, undefined, "列表投影终态同样无进度正文");
    },
  );
});
