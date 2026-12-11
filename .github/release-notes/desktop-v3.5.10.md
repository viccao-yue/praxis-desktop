# 开物Praxis Desktop 3.5.10

在 `3.5.9` 基线上，去掉个人区与企业区专家 / 技能界面中面向用户的 KubeSphere 产品表述，统一按常青云自有发行说明。

## 本包变更

- 常青云容器运维顾问模板不再写「基于 KubeSphere 商业发行」等产品溯源措辞。
- `kubercon-kubectl` 技能正文与参考材料改为自有约定表述；映射表中仅保留运维所需的命名空间 / API group 对照。
- 常青云产品介绍参考材料同步去掉上游产品名口播。
- 版本号推进到 `3.5.10`。

## 验证

- 新装或覆盖升级后，个人区与企业区打开常青云相关专家 / 技能，界面与技能说明中不应再出现「基于 KubeSphere」「KubeSphere 商业发行」等产品向表述。
- 发行工作流还会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.5.10-x64-Setup.exe`。
- macOS Apple Silicon：`kaiwu-3.5.10-arm64.dmg`。
- macOS Intel：`kaiwu-3.5.10-x64.dmg`。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。本次 macOS DMG 未签名。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
