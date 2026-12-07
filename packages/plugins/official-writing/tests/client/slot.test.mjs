// OW-04 页面入口 Slot 配对单测（issue-004）：main 面板与 sidebar.panellist 导航项
// 同 key 配对；两项注册均由 ctx.effect 拥有且可完整撤销。Node 环境可测（无 React）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "slot");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { slot: path.join(packageRoot, "src/client/slot.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const { OW_SLOT_ID, OW_NAV_LABEL, OW_SLOTS, registerOfficialWritingSlots } = await import(
  pathToFileURL(path.join(artifact, "slot.js"))
);

/** 记录型伪 ctx：登记 effect/inject/register 调用并支持手工触发注入回调。 */
function makeFakeCtx() {
  const effects = [];
  const registrations = [];
  const injected = [];
  const ctx = {
    effects,
    registrations,
    injected,
    effect(callback, name) {
      effects.push({ callback, name });
      return () => {};
    },
    slots: {
      inject(key, callback) {
        injected.push({ key, callback });
        return () => {};
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
  };
  return ctx;
}

test("Slot 配对：main 面板与导航项携带同一 key，导航项有中文标签与稳定序号", () => {
  assert.equal(OW_SLOTS.main.name, "main");
  assert.equal(OW_SLOTS.navigation.name, "sidebar.panellist");
  assert.equal(OW_SLOTS.main.key, OW_SLOT_ID);
  assert.equal(OW_SLOTS.navigation.id, OW_SLOT_ID, "导航项 id 必须与 main key 相同，否则导航打开空面板");
  assert.equal(OW_SLOTS.navigation.label, OW_NAV_LABEL);
  assert.equal(typeof OW_SLOTS.navigation.order, "number");
});

test("注册入口：两项贡献均由 ctx.effect 拥有（卸载可完整撤销）", () => {
  const ctx = makeFakeCtx();
  registerOfficialWritingSlots(ctx, { panel: {}, navigation: {}, mainInject: () => ({}) });
  assert.equal(ctx.effects.length, 2, "main 与 sidebar.panellist 各一个 effect");
  // 触发 effect → 产生两条 inject 订阅。
  for (const effect of ctx.effects) {
    const disposer = effect.callback();
    assert.equal(typeof disposer, "function", "inject 回调必须返回撤销函数");
  }
  assert.deepEqual(
    ctx.injected.map((i) => i.key),
    ["main", "sidebar.panellist"],
  );
  // 触发注入回调 → 两条 register 贡献。
  for (const item of ctx.injected) item.callback();
  assert.equal(ctx.registrations.length, 2);
  const main = ctx.registrations.find((r) => r.options.name === "main");
  const nav = ctx.registrations.find((r) => r.options.name === "sidebar.panellist");
  assert.ok(main && nav, "必须贡献 main 面板与导航项");
  assert.equal(main.options.key, OW_SLOT_ID);
  assert.equal(typeof main.options.inject, "function", "main 面板必须携带 inject face");
  assert.equal(nav.options.id, OW_SLOT_ID);
});
