# 开物Praxis Desktop 3.5.1

在 `3.5.0`（DSH `0.2.2-rc.5`、基础安装包内置企业连接）基线上，修复企业连接缓存刷新与 Windows 企业插件打包安装，并整理个人区 / 企业区共用的侧栏与设置入口。

## 本包变更

- Home `package-cache` 对同名归档按内容刷新，企业连接 peer 升级后不再因旧 tarball 被预检关掉。
- Windows 企业插件 compose / pack / install 走离线暂存与更明确的失败输出；安装包内设置页可核对企业连接 Client。
- 侧栏：Remotion 默认进入「更多」；隐藏与「浏览更多插件」重复的「插件」钉。
- 设置：可选「会话回收站」从侧栏底部挪到设置；「侧边卡片」去掉多余齿轮图标。
- 版本号推进到 `3.5.1`。

## 验证

- 源码侧含 package-cache 刷新单测、企业插件相关单测，以及侧栏 / 设置 Praxis 补丁自测。
- 本次版本通过标签触发重新构建；发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。自动检查不代表各平台全部真实交互均已验收；请以本机首次进入、企业登录与个人工作区为准。

## 下载与升级

- Windows x64：`kaiwu-3.5.1-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.1-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.1-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
