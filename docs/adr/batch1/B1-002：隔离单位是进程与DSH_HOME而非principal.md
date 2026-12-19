# B1-002 隔离单位是进程与 DSH_HOME，不是 principal

日期 2026-12-04。状态：采纳。

## 背景

早期 Web 让一个进程服务整个组织：成员是 `workdsh-member` principal，用 `remoteAccess` 策略、每成员 Peer、自有 `/member/api` 载体与页面 shim 做逻辑隔离。PoC 验过 11 条判定（会话列表按人裁剪、跨读写拒绝、审批事件按会话可见性投递），逻辑成立——但官方 UI 上不去。

## 决定

- **一个成员 = 一个 Host 进程 + 一个 `DSH_HOME`**；会话、文件、附件、凭据、日志只在该 home 内。
- **不做进程内多主体**：DSH 内建的 `remote-access` 服务于「同进程多主体」，在本外壳里不承担权限职责。
- 前台按 cookie 找到成员、确保其 Host 正在运行，再转发 HTTP 与 WebSocket 升级。
- 换一个成员的套隔离边界就是换一个进程，不是换一套策略。

## 为什么不选别的

- **单进程多 principal**：官方客户端的实时通道只有一条 WebSocket（`/api/remote.mux`），其 peer 由 `connection.admitConnection()` 决定，只会产出 owner peer；公开缝里换不成成员 → 客户端在流连上之前不列工作区、不跑回合，**页面冻住**。唯一让它连上的办法是给成员发 browser cookie，那会让成员变成 owner，直接漏别人的会话。
- **每成员一个 OS 账户或容器**：产品前提是零安装、运维只起一个进程；建账户/容器是部署职责，本外壳不承诺（该项留在 ROADMAP 的远期暂存里）。

## 代价

- 进程数 = 成员数，必须配空闲回收；冷启动几十秒。
- 隔离是**产品级不是 OS 级**：所有 Host 同一 OS 账户，成员在自己 Host 里起 shell 就能读别人的 home。任何文档都不得宣称 OS 级隔离。
- 改成员角色会改变其组合，因此要替换 Host（见 [B1-014](B1-014：过期Host在空闲时轮换.md)）。
- 早期那套 principal 实现（`policy.mjs`、`ownership.mjs`、`carrier.mjs`、页面 shim）已整体删除。

边界：[ARCHITECTURE.md](../../ARCHITECTURE.md)
