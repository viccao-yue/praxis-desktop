# B6-001 用 Slot 原生顶替管理加载态与单工作区空态，不补丁官方 UI 源码

## 背景

在 Web 端真实环境（如 `10.10.1.61`）打开或刷新首页时，实测出现长达约 5 秒的两段连续假空态，且全程无加载指示：

1. **0 ~ 1.2 秒假「暂无会话」与「选择一个工作区开始」**：官方 `dsh-api-workspace-controller` 与 `dsh-api-session-controller` 初始处于 `phase: 'pending'` 空列表，但 `dsh-client-ui-workspace` 的 `SessionTree` / `FlatList` 直接按 `groups.length === 0` 渲染 `<EmptySessions />`（「暂无会话」），未门控 `phase === 'ready'`；同时 `dsh-client-connection` 首次建连期间 `state` 为 `undefined`，`dsh-client-ui-conversation` 在 `sessionId === undefined` 时直接渲染空 Hero 与禁用输入框（「选择工作区」「选择一个工作区开始」）。
2. **1.7 ~ 5.0 秒整片空白**：工作区流先于大量历史会话返回，Web 单工作区模式隐藏了唯一的「默认工作区」行，而历史会话与默认会话尚未就绪/展开，导致侧边栏持续空白数秒后一次性弹出全部会话。
3. **成员 Host 冷启动无反馈**：用户从 `/login` 点击「进入」或直接访问 `/` 时，若成员 Host 尚未启动或刚被配置变更替换，`GET /` 会阻塞在 `supervisor.ensure()` 长达数十秒，登录页没有任何加载反馈，表现如同“点完登录没反应”。

与此同时，开物产品已收口为不再让用户手动「选择工作区」，而 DSH 客户端架构明确把页面区域抽象为可按优先级顶替与 HOC 包装的 Cordis Slot 部件。

## 决定

1. **侧边栏会话区走 `sidebar.workspaces` 槽位 `priority: -10` 生命周期顶替**：
   - `workdsh-bundle` 在 `apply(ctx)` 中同步跟踪 `ctx.sessions.list`、`ctx.workspaces.list` 与 `ctx.connection.state`，不等待异步 `/whoami`，自首帧即接管加载态。
   - 首屏未就绪期间，向 `sidebar.workspaces` 注册 `priority: -10` 的轻量加载骨架部件（不声明任何 `children`，与官方 `priority: 0` 注册项及其全部子槽位零冲突）。
   - 待 `sessions.phase === 'ready'`、`workspaces.phase === 'ready'` 且主会话（`mainView`）完成恢复或新建（含兜底超时与错误态）后，立刻 `dispose()` 顶替项，同帧无闪烁交回官方 `WorkspaceBrowser`。
2. **主对话区走官方 `conversation.hero.frame`（`kind: 'hoc'`）短路顶替，永不露出「选择一个工作区开始」**：
   - 只要首屏未就绪，或任何时刻处于 `sessionId === undefined` 且即将渲染「选择工作区」空 Hero，HOC 直接短路渲染原生 `<WorkbenchLoadingView />`（带阶段文案与异常重试入口）。
   - 若首屏完成后因归档当前会话导致 `sessionId` 暂时变空，自动触发 `uiWorkspace.startSession()` 拉起默认新会话并短暂保持加载态，绝不退回「选择一个工作区开始」。
3. **运行中断联 / 服务重启走 `shell.overlay` 显式状态条**：
   - 已经就绪后发生断联（`connection.state` 为 `'connecting'` / `'disconnected'`）或收到模型变更重启信号时，保留当前主画面与侧边栏列表不清空，在顶部显示清晰的状态提示条，恢复连接后自动消失。
4. **Web 前台门登录反馈与冷启动等待页（守住 [B1-009](../batch1/B1-009：不改官方页面字节，身份走插件槽位.md)）**：
   - `/login` 提交后立即禁用按钮并切换为「正在登录并进入工作台…」。
   - 仅当浏览器文档导航请求 `GET /`（`Accept` 包含 `text/html` 且非子资源请求）到达前台门且该成员 Host 尚未就绪（`!supervisor.isReady(memberId)`）时，前台门立即返回一份独立的中文启动等待页并后台调用 `supervisor.warmup(memberId)` 预热，前端轮询 `/whoami` 直到成员 Host `ready === true && stale !== true` 后自动进入 `/`；一旦 Host 就绪，前台门仍原样透传官方页面字节，绝不改写官方 HTML 文档。

## 为什么不选别的

- **给 `dsh-client-ui-workspace` / `dsh-client-ui-conversation` 打构建期源码补丁**：引入新的字节锚点与上游升级维护风险，且完全没必要——官方 Slot 系统本身已暴露 `sidebar.workspaces` 与 `conversation.hero.frame` 两个稳定扩展面。
- **仅靠 CSS 隐藏「暂无会话」与「选择工作区」**：假空态与「选择工作区」交互节点仍被挂载到 React/无障碍树中，容易残留点击触发器或出现单工作区隐藏标题行后的空白窗口。
- **在 `cordis.patch.yml` 整包替换官方 `ui-workspace`**：需要重新维护整套 `UiWorkspaceService`、快捷键、菜单与拖拽实现，并破坏官方客户端清单对账。

## 代价

- 依赖官方 `sidebar.workspaces`（`single`）、`conversation.hero.frame`（`hoc`）与 `shell.overlay`（`list`）槽位契约；若未来 DSH 变更槽位名，按故障开放原则退回官方默认外观，由 `workdsh-bundle` 单测与真实浏览器 E2E 守门。
- Web 冷启动等待页对 `Accept: text/html` 的浏览器导航生效；脚本/API 以 `*/*` 直接请求 `GET /` 仍同步等待 `supervisor.ensure()`，保持既有自动化探针行为不变。
