# 开物Praxis Desktop 3.5.7

在 `3.5.6` 基线上，修复覆盖升级后企业区仍加载旧版企业身份/协作插件，导致与当前 DSH 不兼容，以及协同空间、数字员工、资料库出现 404 / `"not found"` JSON 解析失败的问题。

## 本包变更

- 企业登录组装插件时，除检查企业连接内嵌插件外，同时校验已写入 `enterprise-plugin-archives` 的顶层安装；peer 与当前 DSH 不一致时强制重装。
- 企业连接 package-cache 字节刷新后，清除旧的企业插件归档与顶层依赖，避免同文件名旧包继续被 Host 加载。
- 版本号推进到 `3.5.7`。

## 验证

- `corepack yarn vitest run tests/enterprise-plugins.spec.ts tests/local-runtime.spec.ts`
- 覆盖升级到本包后重新进入企业区：插件列表中企业身份/协作应可运行，且 peer 为当前 DSH。
- 协同空间、数字员工、资料库不再因企业插件未运行而出现 404 / `"not found"` JSON 错误。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.7-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.7-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.7-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。覆盖安装后请重新进入企业区（必要时重新企业登录），以便重组企业插件。
