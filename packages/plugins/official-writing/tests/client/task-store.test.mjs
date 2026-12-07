// task-store 会话失败态归一化单测（2026-11-04）：同一会话出现更新的运行中/成功/
// 取消写作任务时，更早的失败任务不再进入投影（失败徽标与横幅随之消失）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "task-store");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { store: path.join(packageRoot, "src/client/task-store.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const store = await import(pathToFileURL(path.join(artifact, "store.js")));

const T0 = "2026-11-04T06:00:00.000Z";
const T1 = "2026-11-04T07:00:00.000Z";
const T2 = "2026-11-04T08:00:00.000Z";
const SID = "ow-session-1";
const writeView = (id, status, createdAt) => ({
  id, kind: "compose", status, label: "正在生成", sessionId: SID, createdAt,
});
const rewriteView = (id, status, createdAt) => ({
  id, kind: "rewrite", status, label: "压缩篇幅", direction: "压缩篇幅", createdAt,
});

/** 每个用例独立模块实例：esbuild 产物重新 import 不可行，改用子测试内重置——
 * store 模块无导出 reset，这里以不同会话/任务 id 隔离用例间状态。 */

test("旧失败 + 新成功：失败任务被归一化隐藏（同一会话）", async () => {
  const calls = [];
  store.owTasksBind({
    tasksList: async () => {
      calls.push(1);
      return [writeView("t-old", "failed", T0), writeView("t-new", "succeeded", T1)];
    },
    tasksStart: async () => {
      throw new Error("not used");
    },
    tasksCancel: async () => {
      throw new Error("not used");
    },
  });
  await store.owTasksRefresh();
  assert.deepEqual(store.owTasksSnapshot(), [], "成功任务之后旧失败不得残留在投影");
  assert.equal(calls.length, 1);
});

test("旧失败 + 新运行中：失败任务同样被隐藏；其他会话/改写任务不受影响", async () => {
  const SID2 = "ow-session-2";
  store.owTasksBind({
    tasksList: async () => [
      writeView("u-fail", "failed", T0),
      { ...writeView("u-run", "running", T1), sessionId: SID2 },
      { ...writeView("u-fail2", "failed", T0), sessionId: SID2 },
      rewriteView("r-fail", "failed", T0),
    ],
    tasksStart: async () => {
      throw new Error("not used");
    },
    tasksCancel: async () => {
      throw new Error("not used");
    },
  });
  await store.owTasksRefresh();
  const snap = store.owTasksSnapshot();
  // u-fail（旧失败，同会话无更新任务？——注意本用例 SID 会话只有它自己，应保留）
  const ids = snap.map((t) => t.id).sort();
  assert.ok(ids.includes("u-fail"), "无更新任务覆盖的旧失败仍应显示");
  assert.ok(!ids.includes("u-fail2"), "session-2 有运行中任务，其旧失败应被隐藏");
  assert.ok(ids.includes("r-fail"), "改写任务失败不参与会话归一化，保留");
  assert.ok(ids.includes("u-run"), "运行中任务正常出现在投影");
});

test("重试链路：失败 → 重试成功（owTaskStart 新任务）→ 旧失败隐藏", async () => {
  const SID3 = "ow-session-3";
  let serverList = [{ ...writeView("v-fail", "failed", T0), sessionId: SID3 }];
  const started = [];
  store.owTasksBind({
    tasksList: async () => serverList,
    tasksStart: async (input) => {
      started.push(input);
      const view = { ...writeView(`v-retry-${started.length}`, "running", T2), sessionId: SID3 };
      serverList = [view, ...serverList];
      return view;
    },
    tasksCancel: async () => {
      throw new Error("not used");
    },
  });
  await store.owTasksRefresh();
  assert.equal(store.owTasksSnapshot().length, 1, "初始：失败任务可见");
  await store.owTaskRetry("v-fail");
  await store.owTasksRefresh();
  const snap = store.owTasksSnapshot();
  assert.deepEqual(snap.map((t) => t.id), ["v-retry-1"], "重试发起后旧失败隐藏，运行中任务保留");
  // 服务端把重试任务置为 succeeded：刷新后全部退出投影。
  serverList = serverList.map((v) => (v.id === "v-retry-1" ? { ...v, status: "succeeded" } : v));
  await store.owTasksRefresh();
  assert.deepEqual(store.owTasksSnapshot(), [], "重试成功后无任何失败残留");
});
