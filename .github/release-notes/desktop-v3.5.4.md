# 开物Praxis Desktop 3.5.4

在 `3.5.3` 基线上，将个人区已常用的会话回收站、WorkBuddy 等目录插件纳入 kaiwu 默认 Profile，使企业区与个人区安装后默认插件对齐。

## 本包变更

- 默认安装 `dsh-session-cleaner`（会话回收站，GitHub 锁定 `0.7.9`，兼容 DSH `0.2.2-rc.5`）。
- 默认安装 `dsh-connect-workbuddy`（`5.36.1`）。
- 继续默认安装已有的 `dsh-context`、`@bittersmilezzz/dsh-asr-voice` 等目录插件；个人区与企业区共用同一套清单。
- 暂不默认安装 `@lucagiftzek/dsh-mail`（打包 Host 冒烟存在 ESM 竞态，仍可手动安装）；也不默认安装独立的 `dsh-email` 侧栏邮件包。
- 版本号推进到 `3.5.4`。

## 验证

- 目录锁定与 GitHub 安装规格单测已覆盖。
- 新装或覆盖升级后进入企业区：插件列表应出现会话回收站、上下文、语音、WorkBuddy；企业身份与协作仍仅在企业登录后启用。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.4-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.4-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.4-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
