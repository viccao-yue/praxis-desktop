// OW-04 表单组件渲染单测（issue-004 + 2026-10-27 第九轮需求⑨）：表单为受控组件
// （文种/主题值由宿主持有），不再有「创建写作会话」提交按钮；选项由领域静态登记表
// 驱动（九个文种齐全）、主题输入与字数上限提示保留。esbuild 打包（tsx + react）
// 后以 node:test 运行。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "form");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { form: path.join(packageRoot, "tests/client/form-ssr.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  // react-dom/server.node 是 CJS：ESM 产物中补 createRequire，使 node 内建 require 可用。
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "silent",
  jsx: "automatic",
});
const { createElement, renderToStaticMarkup, DocTypeSubjectForm } = await import(
  pathToFileURL(path.join(artifact, "form.js"))
);

const DOC_NAMES = ["通知", "报告", "请示", "批复", "纪要", "简报", "总结", "函", "回复"];
const render = (props = {}) =>
  renderToStaticMarkup(
    createElement(DocTypeSubjectForm, {
      docType: "notice",
      onDocTypeChange: () => {},
      subject: "",
      onSubjectChange: () => {},
      subjectDetail: "",
      onSubjectDetailChange: () => {},
      ...props,
    }),
  );

test("表单由静态登记表驱动：九个文种全部出现在选项中（中文名 + 登记键）", () => {
  const html = render();
  for (const name of DOC_NAMES) assert.ok(html.includes(name), `缺少文种选项: ${name}`);
  for (const key of ["notice", "report", "request", "reply", "minutes", "briefing", "summary", "letter", "response"]) {
    assert.ok(html.includes(`value="${key}"`), `缺少登记键选项: ${key}`);
  }
});

test("受控文种：docType 值对应的选项呈选中态", () => {
  const html = render({ docType: "briefing" });
  const selected = html.match(/<option[^>]*selected[^>]*>/)?.[0];
  assert.ok(selected?.includes('value="briefing"'), "briefing 应为选中项");
});

test("主题输入：字数上限提示出现；受控值回显", () => {
  const html = render({ subject: "2026年度安全生产专项检查" });
  assert.ok(html.includes("主题（事由）"));
  assert.ok(html.includes("/120"), "必须展示字数上限提示");
  assert.ok(html.includes("2026年度安全生产专项检查"), "受控主题值必须回显");
});

test("第九轮需求⑨：不再渲染「创建写作会话」提交按钮（会话由生成初稿自动创建）", () => {
  const html = render();
  assert.ok(!html.includes("创建写作会话"), "不得出现创建写作会话按钮");
  assert.ok(!html.includes("创建中…"), "不得出现提交态文案");
});

test("即时校验：主题超限文案分支存在（role=alert 由领域校验触发）", () => {
  const html = render({ subject: "x".repeat(130) });
  assert.ok(html.includes('role="alert"'), "超限主题必须出现校验提示");
});

test("详细内容（事由，2026-11-04）：textarea 回显受控值 + 字数提示；超限标红", () => {
  const html = render({ subjectDetail: "领导批示要求 11 月底前完成整改。" });
  assert.ok(html.includes("详细内容（事由，可选）"));
  assert.ok(html.includes("领导批示要求 11 月底前完成整改。"), "受控详细内容必须回显");
  assert.ok(html.includes("/2000"), "必须展示详细内容字数上限提示");
  const over = render({ subjectDetail: "查".repeat(2001) });
  assert.ok(over.includes("超出上限"), "超限必须出现就地提示");
});
