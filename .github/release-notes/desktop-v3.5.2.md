# 开物Praxis Desktop 3.5.2

在 `3.5.1` 基线上，修复数字员工历史预设因官方 subagent 控制工具导出变更而全部显示「preset 异常」的问题。

## 本包变更

- 注册专家 preset 时剥离已废弃的 `@deepseek-ai/dsh-tool-subagent-control/list-agents` 行；`list_agents` 已并入主入口，冻结目录与 composition digest 不变。
- 个人区与企业区共用同一专家包，两端一并恢复。
- 版本号推进到 `3.5.2`。

## 验证

- 源码侧对冻结预设做模块解析核对：仅旧 `/list-agents` 子路径不可解析；剥离后其余插件可解析。
- 本机 Mac 热修并重启后可复核数字员工列表状态；正式包以本次标签构建为准。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。自动检查不代表各平台全部真实交互均已验收。

## 下载与升级

- Windows x64：`kaiwu-3.5.2-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.2-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.2-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
