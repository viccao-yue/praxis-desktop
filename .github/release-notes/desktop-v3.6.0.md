# 开物Praxis Desktop 3.6.0

在 `3.5.6` 之后合入上游 `3.5.1`–`3.5.10` 的修复，同时把整个仓库收敛到**单一 pnpm 工作区**，并让两个壳共用一份组合来源。本轮只构建并验收 Windows；macOS 发布链路仍需迁移到 pnpm 并实机验证，另单处理。

## 本包变更

- **包管理统一为 pnpm**：删除 `yarn.lock` / `.yarnrc.yml`，`apps/web` 自己的锁文件上提为根 `pnpm-lock.yaml`，`nodeLinker: hoisted`，原有 `resolutions` 改为 `pnpm.overrides`／`patchedDependencies`。仓库内不再需要 yarn。
- **组合单一来源**：`profiles/shared/composition.json` 描述两个壳共同启动的 bundle 顺序；`scripts/composition-parity.test.mjs` 已接入 `pnpm check`，并新增「catalog 键序」与「安装来源」两条断言——顺序即 patch 链顺序，键序漂移不再可能静默发生。
- **社区目录新增**：`dsh-connect-workbuddy` 5.36.1（WorkBuddy 模型桥）与 `dsh-session-cleaner` 0.7.9（会话回收站，仅从 GitHub 安装：`github:jackxiao17/dsh-session-cleaner#v0.7.9`；npm 同名包是另一个插件）。
- **记忆系统默认**：`praxis-default-mnemon.patch.yml` 随安装包下发，首次启动写入可写的 Home 补丁层一次；此后成员在设置里的修改即为权威。Web 侧同一份行只种一次进共享 profile 补丁，不通过门层强制，成员同样可改。
- **侧栏与设置细节**：侧栏「工作区 / 项目」可拖拽分割（双击复位）；「插件」钉隐藏、仍可从「更多 → 浏览更多插件」进入；Remotion 归入「更多」；侧栏卡片设置去掉多余齿轮；IM机器人 / 视觉模型 / ComfyUI / 邮件各自补齐设置侧栏图标。
- **企业与专家**：企业连接安装环境清洗、EBUSY 容忍与失败日志落盘；安装包内企业连接 Settings Client 增加强校验；专家预设迁移掉官方已移除的 `list-agents` 行。
- **企业插件与升级修复**：吸收上游 `3.5.7`–`3.5.10` 的修复：DSH/Profile 升级后清理并重组旧的企业插件归档、企业 compose 允许刷新 lockfile、Host 可解析的企业插件必须安装在 Profile 顶层、移除专家与技能包里的 KubeSphere 产品文案。
- **Web 外壳重建**：前台进程（身份、授权、路由）+ 每位成员一个 Host 进程；共享 profile 只做协调、不重写；账户由控制台签发一次性口令，首次登录必须先设密码。
- 版本号推进到 `3.6.0`。

## 验证

- `pnpm install --frozen-lockfile`，`pnpm check`（含 `check:composition`、两个 DSH 对齐检查、`workdsh-instance` / `workdsh-web` 测试与桌面 `check`）。
- 安装根重建后 `pnpm check` 的第 4 条断言核对「已建安装 ↔ 组合」：`pnpm run build:packages` → `node apps/desktop/scripts/pack-workdsh-profile.mjs packages` → `pnpm --filter dsh-plugin-desktop run prepare:workdsh-runtime`。
- 新装或覆盖升级后，个人区与企业区侧栏底部应出现「会话回收站」；设置 → 记忆系统应为产品默认（分层策略 + 自动捕获 + 轻上下文），且成员修改后重启不回退。
- 发行工作流仍会核对版本、来源提交、随包运行时、企业插件来源及附件 SHA-256。

## 下载与升级

- Windows x64：`kaiwu-3.6.0-x64-Setup.exe`（本轮唯一构建并验收的平台）。
- macOS：本轮不产出 macOS 产物。`package-mac.ts` / `release-mac.ts` 仍是 yarn 调用，需在迁移到 pnpm 并完成 mac 实机验收后另行发布。
- 基础安装包已内置企业连接；Release 中的企业连接独立归档仅供应急补装或单独升级，不是常规交付步骤。
- 附件名称带构建平台前缀；下载后可依据 `SHA256SUMS` 核对完整性。
- 首次构建安装根需要 `git` 与 GitHub 访问：社区目录中的 `dsh-session-cleaner` 只从 GitHub 安装，离线环境无法首次准备运行时。

Desktop 与 Web 的 DSH Host、Client 和 SDK npm 包统一为 `0.2.2-rc.5`。Intel 的 Node、pnpm、Python、Office 资源及预编译工具仍来自单独校验的官方 `0.2.1-rc.1` Intel 归档。

升级前请备份本地配置和数据。
