# 开物Praxis Desktop 3.5.3

在 `3.5.2` 基线上，将本机 Mac 已选用的记忆系统（dsh-mnemon）组合设为 Desktop 默认，使 Windows 与 macOS、个人区与企业区首次进入或尚未保存记忆设置的 Home 保持一致。

## 本包变更

- 新增 `praxis-default-mnemon`：分层策略 + 自动捕获 + 轻量上下文；技能源默认关闭。
- 启动时写入可编辑的 Home `cordis.patch.yml`；用户已保存的 mnemon / 策略行不会被覆盖。
- 版本号推进到 `3.5.3`。

## 验证

- 源码侧补充个人 / 企业 Home 记忆默认种子与防覆盖单测。
- 安装或覆盖升级后重启一次：若本地尚未保存记忆系统设置，侧栏「记忆系统」应与 Mac 基线一致（自动捕获、轻量上下文开启）。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.3-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.3-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.3-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
