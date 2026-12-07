// OW-07 严重级映射单测（issue-007 AC：P0/P1/P2 → error/warn/info 映射固定为
// src/rules/severity.ts 单常量，有单测固定、不散落）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "severity");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { severity: path.join(packageRoot, "src/rules/severity.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
  packages: "external",
});
const { SEVERITY_TO_LEVEL } = await import(pathToFileURL(path.join(artifact, "severity.js")));

test("SEVERITY_TO_LEVEL：P0→error、P1→warn、P2→info（契约分级，方案 §7）", () => {
  assert.deepEqual({ ...SEVERITY_TO_LEVEL }, { P0: "error", P1: "warn", P2: "info" });
});

test("SEVERITY_TO_LEVEL：三个 P 级全覆盖且为冻结常量（防散落改写）", () => {
  assert.deepEqual(Object.keys(SEVERITY_TO_LEVEL).sort(), ["P0", "P1", "P2"]);
  assert.equal(Object.isFrozen(SEVERITY_TO_LEVEL), true);
});
