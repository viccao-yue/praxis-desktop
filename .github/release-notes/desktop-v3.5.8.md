# 开物Praxis Desktop 3.5.8

在 `3.5.7` 基线上，修复企业登录组装插件时因 pnpm `frozen-lockfile` 失败，无法进入企业区的问题。

## 本包变更

- 企业插件离线安装显式使用 `--no-frozen-lockfile`，并关闭 `npm_config_frozen_lockfile`；允许成员 Profile 在写入本地 `enterprise-plugin-archives`（如 `@deepseek-ai/schemastery`）后更新 lockfile。
- 仍保持 `CI=true` 的非交互安装，以及 `--offline`，不回退到公网 registry。
- 版本号推进到 `3.5.8`。

## 验证

- `corepack yarn vitest run tests/enterprise-plugins.spec.ts`
- 覆盖安装后导入有效企业连接文件并登录：不应再出现 `ERR_PNPM_OUTDATED_LOCKFILE` / `frozen-lockfile`。
- 企业身份与协作插件完成安装后可进入企业区。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.8-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.8-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.8-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。覆盖安装后请重新导入/确认企业连接并登录企业区。
