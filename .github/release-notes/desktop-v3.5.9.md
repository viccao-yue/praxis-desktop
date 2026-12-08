# 开物Praxis Desktop 3.5.9

在 `3.5.8` 基线上，修复企业登录后身份与协作插件仍显示「未安装 / 未运行」的问题。

## 本包变更

- 企业插件组装不再把「企业连接包内的嵌套插件」误判为 Host 已就绪；必须把插件安装到 Profile 顶层 `node_modules` 后才跳过重组。
- 企业运行中的插件存活检查改为同一套 Host 就绪判定，避免嵌套介质通过校验但 DSH 仍无法解析 profile bundle。
- 组装时把 `pnpm-workspace.yaml` 中的 registry override（如 `@deepseek-ai/schemastery`）改写为本地 `enterprise-plugin-archives`，避免离线安装仍去拉公网元数据。
- 版本号推进到 `3.5.9`。

## 验证

- `corepack yarn vitest run tests/enterprise-plugins.spec.ts tests/connection-lifecycle.spec.ts`
- 覆盖安装后重新进入企业区：设置里 `provider-identity-enterprise` 与 `plugin-enterprise-collaboration` 应可运行，不再出现 `cannot resolve profile bundle`。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.9-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.9-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.9-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。覆盖安装后请重新进入企业区以完成插件顶层组装。
