# B1-006 安装根优先解析，成员 profile 零依赖

日期 2026-12-04。状态：采纳。

## 背景

这套依赖 `pnpm install --prod` 实测解析出 **1 103 个包**、安装树 GB 级。原计划给每个成员 profile 建一个 junction/symlink 指向共享 `node_modules`，并列为三项待验：Windows junction + Node ESM realpath、官方锚点检查、`dsh plugin` 会不会覆盖链接。

## 决定

- **成员 profile 没有 `node_modules`**，只有契约文件（`package.json` / `cordis.yml` / `cordis.patch.yml`）；每成员依赖成本 **0 字节**。
- 解析靠官方本来就有的**两级锚点**：安装根优先，成员 profile 次之（`resolveBundleDir` 先试 `installAnchor`，再试 `<profile>/package.json`）。
- **不建任何链接。**
- 共享 profile 的 `node_modules` 只装「额外装的包」，官方与目录包继续从不可变安装树解析。

## 为什么不选别的

- **junction/symlink 指向共享 `node_modules`**：Desktop 自己对 `lstatSync(node_modules).isSymbolicLink()` 直接抛「此 Profile 的依赖仍链接到安装包」，理由就是插件写入不安全；junction 在 `lstat` 下同样报 symlink，所以这条路连本仓库自己的闸门都过不去。且 ESM realpath、官方 CLI 覆盖链接两个隐患根本无法用「已验证」收尾。
- **每成员装一遍**：N × 1 103 个链接，升级要装 N 次，磁盘与时间都按人数线性增长。

## 代价

- 「额外装的包」与安装树里的包走不同解析路径，排查依赖问题要先分清来源（`boot.json` 的 `skipped` 与 `mounted` 是唯一可信记录）。
- 安装根不可变，成员装的包只能落在共享 profile，因此会波及其他成员（见 [B1-005](B1-005：一份共享profile，每人一份门层.md)）。
- 依赖「安装根优先」是官方契约这件事本身要靠实测守，官方若改锚点顺序，这一整套会静默失效。

边界：[ARCHITECTURE.md](../../ARCHITECTURE.md)
