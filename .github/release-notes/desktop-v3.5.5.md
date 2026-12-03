# 开物Praxis Desktop 3.5.5

在 `3.5.4` 基线上，为侧栏「工作区 / 项目」区域增加可拖拽高度分割，便于压缩上方导航、放大下方工作区列表，并在松手后锁定双方高度。

## 本包变更

- 在侧栏滚动区内「工作区 / 项目」上方安装拖拽手柄：向上拖压缩导航、向下拖回弹；松手后上下两侧高度均以像素锁定，中间不留空白。
- 双击手柄可恢复官方默认布局；展开其余会话等交互与官方行为保持一致。
- Windows 与 macOS 共用同一 Profile 补丁，随基础安装包一并交付。
- 版本号推进到 `3.5.5`。

## 验证

- 补丁自测：`node scripts/praxis/patch-workspace-session-resize.mjs --self-test`。
- 新装或覆盖升级后，侧栏应出现分割手柄；拖拽上下压缩/锁定后无空白间隙。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.5-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.5-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.5-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
