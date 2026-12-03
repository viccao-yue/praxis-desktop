# 迁移后的测试基线（2026-12-02）

本文件记录 pnpm 单工作区迁移完成后，`packages/**` 各测试套件的真实状态。目的有两个：
不把既有失败伪装成通过，也不允许把环境限制当成已修好。

## 1. 汇总

在 Windows（本机，无 `SeCreateSymbolicLinkPrivilege`）上逐包串行执行
`pnpm --dir <package> run test`：

| 包 | 结果 | 说明 |
|---|---|---|
| contracts | 9/9 | 绿 |
| tabular | 10/10 | 绿 |
| plugins/activity | 15/15 | 绿 |
| plugins/office | 3/3 | 绿 |
| plugins/library | 53/53 | 绿 |
| providers/browser-session | 10 通过 / 2 跳过 | 跳过项需 `DSH_BROWSER_EXECUTABLE` |
| plugins/projects | 20/22 | 2 项为建符号链接失败 |
| plugins/workbenches | 254/301 | 41 项为符号链接权限；少数为既有夹具问题（见 §5） |
| plugins/quality-analysis | 290/305 | 待分类 |
| plugins/enterprise-collaboration | 9/14 | 待分类 |
| providers/identity-enterprise | 10/12 | 待分类 |
| providers/runtime-isolated | 9/16 | 夹具落后于 0.2.2 的会话 API + 符号链接 |
| bundle | 8/12 | 待分类 |

## 2. 环境性失败（不是回归）

Windows 默认不允许普通用户创建符号链接，因此所有用 `symlink()` 搭夹具的测试都会
`EPERM: operation not permitted, symlink`。这类失败在 Linux CI 上不出现，也会在开启
Windows「开发者模式」或以管理员运行时消失。

判定依据：失败点为 `node:internal/fs/promises` 的 `symlink`/`rename`，且被测逻辑此前
已通过同名测试。**不要为了「变绿」而删掉这些测试**；应确保 CI 在 Linux 上运行它们。

## 3. 迁移过程中发现并修好的三个真实缺陷

这三处不是测试写错，而是产品代码在 0.2.2 升级后留下的不一致，已修：

1. **工作台清单命名空间读不到**。运行期只读 `package.json` 的
   `workdsh.workbench`，而实际发布的业务插件（如 `workdsh-plugin-quality-analysis`）
   声明在 `kaiwu.workbench`——照此规则，真实插件装上去会被判为「没有工作台声明」。
   现在两个命名空间都读，`workdsh` 优先（见 `src/runtime/workbench-namespace.ts`）。
2. **开发脚手架自相矛盾**。`createWorkbenchStarter` 生成的 `package.json` 写
   `kaiwu.workbench`，而它同时生成的 `index.js`、`client.jsx` 和 README 都读
   `workdsh.workbench`，于是新建插件一跑起来 `descriptor` 就是 `undefined`。已统一为
   `workdsh.workbench`。
3. **脚手架钉住过时的 cordis**。模板把 `@deepseek-ai/cordis` 钉在 `4.0.5`，平台实际
   是 `4.1.0`，新建插件的 `check-startup` 直接报
   `workbench/startup-dependency-version-mismatch`。已改为 `4.1.0`。

另外修正了一处测试夹具落后于源码的问题（`projects`）：DSH 0.2.2 移除了
`sessionController.inspect()`，冷读改为分页 `events()` + `list()`，
`tests/fixtures/session-authority.mjs` 仍提供旧的 `inspect`，导致 6 项判定失败。
夹具已按新 API 重写，该包从 14/22 变为 20/22。

## 4. 待办

- 对 quality-analysis、bundle、enterprise-collaboration、identity-enterprise 的失败逐条分类。
- runtime-isolated 的 `official-operation` 判定断言的是旧 dispatch 形状
  （`call.name`/`call.parent`），源码现在传 `calls[]` 批量形状，需对齐。
- CI 目前只跑 `packages/**` 的测试；在上面几条处理完前，对应包不得声称「全绿」。

## 5. workbenches 里剩下的非环境失败

`301` 项中 `254` 通过、`47` 失败；其中 `41` 项是符号链接 `EPERM`。剩下 6 项：

- 2 项 `ERR_INVALID_ARG_VALUE: The argument 'filename' must be a file URL object…`：
  测试把源码打成 `data:text/javascript` URL 导入，而被测源码里出现
  `createRequire(import.meta.url)`，data URL 不能作为 filename。属于测试装载方式的缺陷，
  与迁移无关，需把该夹具改为落地临时文件再导入。
- 4 项 source-checkpoint / source-changed / revision-conflict 断言不匹配，其中两条的
  实际输出是 `status: "failed"`，怀疑仍是底层 `rename` 的 `EPERM` 被吞成失败状态，
  需在 Linux 上复跑确认。
