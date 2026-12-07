// OW-04 公文类型登记表与映射表单测（issue-004）：契约子集一致性、登记项完整性、
// 正向映射（登记键 + 中文别名）、未知键明确处理（unmapped + 提示，不静默接受）。
// 纯 TS 模块，无运行时依赖：esbuild 打包后以 node:test 运行（与 layout/rules 同一模式）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifact = path.join(packageRoot, ".test-runtime", "domain");
rmSync(artifact, { recursive: true, force: true });
await build({
  entryPoints: { domain: path.join(packageRoot, "src/domain/index.ts") },
  outdir: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const {
  OFFICIAL_DOC_TYPES,
  OFFICIAL_DOC_TYPE_KEYS,
  resolveDocType,
  getDocTypeSpec,
  SUBJECT_MAX_LENGTH,
  validateSubject,
} = await import(pathToFileURL(path.join(artifact, "domain.js")));

// 契约已知子集（packages/contracts/src/official-writing.ts 的字面量并集）。
const CONTRACT_SUBSET = ["notice", "report", "request", "reply", "minutes", "briefing", "summary", "letter", "response"];

test("登记表覆盖契约已知子集：键集合一一对应，不引入子集之外的其他键", () => {
  assert.deepEqual([...OFFICIAL_DOC_TYPE_KEYS].sort(), [...CONTRACT_SUBSET].sort());
  assert.equal(OFFICIAL_DOC_TYPES.length, CONTRACT_SUBSET.length);
});

test("登记表运行时冻结，登记项字段完整（键/中文名/场景/骨架）", () => {
  assert.ok(Object.isFrozen(OFFICIAL_DOC_TYPES));
  const seen = new Set();
  for (const spec of OFFICIAL_DOC_TYPES) {
    assert.ok(!seen.has(spec.key), `登记键重复: ${spec.key}`);
    seen.add(spec.key);
    assert.equal(spec.key, spec.key.toLowerCase(), "登记键必须全小写");
    assert.ok(spec.name.trim() !== "", `${spec.key} 缺中文名`);
    assert.ok(spec.scenario.trim() !== "", `${spec.key} 缺适用场景`);
    assert.ok(Array.isArray(spec.skeleton) && spec.skeleton.length > 0, `${spec.key} 缺默认骨架`);
    for (const section of spec.skeleton) {
      assert.ok(section.title.trim() !== "", `${spec.key} 骨架节缺标题`);
      assert.ok(Array.isArray(section.points) && section.points.length > 0, `${spec.key} 骨架节缺要点`);
    }
  }
});

test("正向映射：每个登记键经 resolveDocType 命中自身（via=key）", () => {
  for (const key of CONTRACT_SUBSET) {
    const resolved = resolveDocType(key);
    assert.equal(resolved.status, "registered", key);
    assert.equal(resolved.via, "key");
    assert.equal(resolved.spec.key, key);
  }
});

test("正向映射：中文别名归一到登记键（via=alias），首尾空白可容忍", () => {
  const aliases = {
    通知: "notice",
    报告: "report",
    请示: "request",
    批复: "reply",
    纪要: "minutes",
    简报: "briefing",
    总结: "summary",
    函: "letter",
    回复: "response",
  };
  for (const [alias, key] of Object.entries(aliases)) {
    const resolved = resolveDocType(`  ${alias} `);
    assert.equal(resolved.status, "registered", alias);
    assert.equal(resolved.via, "alias", alias);
    assert.equal(resolved.spec.key, key, alias);
  }
});

test("未知键处理：未登记键/中文名/空输入返回 unmapped，附明确提示且不进入登记表", () => {
  for (const input of ["announcement", "公告", "意见", "", "   "]) {
    const resolved = resolveDocType(input);
    assert.equal(resolved.status, "unmapped", `输入 ${JSON.stringify(input)} 应未映射`);
    assert.ok(resolved.message.includes("未登记"), "提示必须说明未登记");
    assert.ok(resolved.message.includes("notice"), "提示必须列出当前支持文种");
    assert.ok(resolved.message.includes("登记"), "提示必须说明新增文种的登记方式");
  }
});

test("getDocTypeSpec：登记键直查命中，别名不做直查（别名只经 resolveDocType 归一）", () => {
  assert.equal(getDocTypeSpec("notice")?.name, "通知");
  assert.equal(getDocTypeSpec("通知"), undefined);
  assert.equal(getDocTypeSpec("no-such"), undefined);
});

test("模板指引（第七轮需求⑤）：仅客户范文覆盖的文种登记 templateGuide，其余不虚构", () => {
  const covered = new Set(
    OFFICIAL_DOC_TYPES.filter((spec) => spec.templateGuide !== undefined).map((spec) => spec.key),
  );
  assert.deepEqual([...covered].sort(), ["letter", "minutes", "notice", "summary"]);
  for (const spec of OFFICIAL_DOC_TYPES) {
    if (spec.templateGuide !== undefined) {
      assert.ok(spec.templateGuide.trim() !== "", `${spec.key} 的 templateGuide 不得为空串`);
    }
  }
});

test("主题校验：空/纯空白拒绝、超长拒绝、边界长度通过、trim 规范化", () => {
  for (const empty of ["", "   ", "\t\n"]) {
    const result = validateSubject(empty);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "ow/subject-empty");
  }
  const tooLong = validateSubject("长".repeat(SUBJECT_MAX_LENGTH + 1));
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) assert.equal(tooLong.code, "ow/subject-too-long");

  const boundary = validateSubject("长".repeat(SUBJECT_MAX_LENGTH));
  assert.equal(boundary.ok, true);

  const ok = validateSubject("  关于2026年度工作总结的报告  ");
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.subject, "关于2026年度工作总结的报告");
});

test("主题长度按 Unicode 码点计：代理对字符不双计", () => {
  // 𝐀（U+1D400，UTF-16 占 2 码元）× 120 = 120 码点，应通过。
  const result = validateSubject("𝐀".repeat(SUBJECT_MAX_LENGTH));
  assert.equal(result.ok, true);
});
