# 开物Praxis Desktop 3.5.6

在 `3.5.5` 基线上，确保「会话回收站」在 Windows / macOS、个人区 / 企业区默认可用；并修复升级后坏装或未挂载导致侧栏入口消失的问题。同时包含侧栏「工作区 / 项目」高度拖拽分割。

## 本包变更

- 默认 Profile 继续锁定并安装 `dsh-session-cleaner`（`github:jackxiao17/dsh-session-cleaner#v0.7.9`，兼容 DSH `0.2.2-rc.5`）。
- 个人区与企业区启动时自动挂载会话回收站；若成员空间残留错误的 `plugin-archives` 本地归档或嵌套 `package/` 坏装，覆盖为产品锁定来源并触发重装。
- 侧栏「工作区 / 项目」可拖拽分割：向上压缩导航、放大下方列表，松手后锁定双方高度；双击手柄恢复默认布局。
- 版本号推进到 `3.5.6`。

## 验证

- `corepack yarn vitest run tests/local-runtime.spec.ts`（含会话回收站挂载/坏装自愈）。
- `node scripts/praxis/patch-workspace-session-resize.mjs --self-test`。
- 新装或覆盖升级后，个人区与企业区侧栏底部应出现「会话回收站」；回收站内历史数据保留。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.6-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.6-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.6-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
