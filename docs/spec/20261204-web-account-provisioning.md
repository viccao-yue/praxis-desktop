# Web 账户开通规格（2026-12-04）

状态：**已拍板，P1 施工中**。使用者于 2026-12-04（两轮讨论）拍板六件事：

1. 一次性口令**在"首次设密成功"之前一直可用**，设密成功即作废（"一次性"在作废这一端，不在使用这一端）。
2. 未设密时**拒绝进入**，而不是拒绝登录：会话照发，但只能去改密页。
3. 管理员**不能**直接设定成员口令，只能"签发 / 重签一次性口令"。
4. 名册**只有一个身份字段**（`xiaochen`），没有昵称、没有中文显示名。
5. 账号只允许 ASCII；**两个账号 tolower 之后不得重复**；**不做改名**。
6. 登录页**去掉成员下拉列表**（少暴露人员信息），改成"账号 + 口令"两个输入框；身份卡头像首字母大写。

本文件只描述 **Web 外壳**。Desktop 是"一进程一用户"，没有名册也没有前台，不受影响。

## 1. 为什么改（三处问题，一处是授权错位）

| 现状 | 问题 |
|---|---|
| `/setup` 是**匿名 POST，成功即得 owner**（`apps/web/src/server.mjs`） | 授权来源是"谁先打开这个页面"。门默认只绑 loopback，但 `--bind` 可改、可挂反代、同机任何进程都能打；真正的问题是**根信任放错了地方** |
| 建号要管理员**自己编一个口令**填进表单；"重置口令"更是把新口令敲进去 | 管理员从此掌握成员的凭据，"谁动过这个账号"在审计里说不清 |
| 成员**没有自助改密**入口 | 一旦拿掉上一行，成员将再也没有改密的办法 |
| `id` 与 `name` 两个字段 | 中文名不能当目录名（`members/<id>/home`）也不能当 cookie 主体，于是出现两份身份真相；两者还得各自保证唯一 |

判定要放在能被验证的地方：**"谁是 owner"应该由"能起这个进程 / 能读这个实例目录"的人决定**，而不是由第一个到达 HTTP 端点的人决定。一次性口令把这一步挪回控制台，同时也把管理员从凭据链路里退出去。

## 2. 不变量

1. 一个组织一份名册 `<instance>/instance.json`；一个成员一个 Host 进程 + 一个 `DSH_HOME`。
2. 身份只有一个字段 `id`：`^[a-z0-9][a-z0-9._-]*$`，进名册前 `toLowerCase()` 归一，**归一后唯一**。
   它同时是目录名、cookie 主体、审计 actor、URL 段——所以只能是 ASCII，且必须小写（`Alice` 与 `alice` 在 Windows 上是同一个目录，两个成员会共用一个 home）。
3. 一个成员**任一时刻只有一种进门凭据**：`otp`（待激活）与 `secretHash`（已激活）**互斥**；两者皆无 = 不可用账号，只能由管理员重签。
4. 明文一次性口令**只存在一次**：签发响应体（播种时是控制台 + `bootstrap.txt`）。不落名册、不进 `audit.jsonl`、不进 `log()`、不进 URL（不做邀请链接）。
5. 判定在**前台**，且发生在 **`supervisor.ensure()` 之前**：待激活账号连 Host 都不会被拉起。
6. 管理关系不变：`owner > admin >>>>> member`；同级不能互管；任何人不能对自己执行成员动作；所有权只能转让。

## 3. 凭据生命周期

| 状态 | 文档里 | 谁能进 | 进去能做什么 |
|---|---|---|---|
| 无账号 | — | — | — |
| **待激活** | 有 `otp`，无 `secretHash` | 持一次性口令的人 | 只能 `/password`、`POST /logout`、`GET /whoami` |
| **已激活** | 有 `secretHash`，无 `otp` | 持密码的人 | 全部允许面 |
| 口令过期 | `otp.expiresAt <= now` | 谁都不能 | 管理员重签 |
| 停用 | `state: 'suspended'` | 谁都不能 | 管理员启用或删除 |

转移：

```
签发(issue) ──▶ 待激活 ──activate(新密码)──▶ 已激活
                   ▲                            │
                   └── 重签(reissue) ◀──────────┘   ← 重签同时销毁旧密码、结束该成员全部会话
```

过期不是"自动换新"：过期只能由管理员重签，因为钥匙的持有人是谁，只有管理员知道。

## 4. 数据形状（`instance.json` v2）

```jsonc
{
  "version": 2,
  "id": "organization",
  "createdAt": "2026-12-04T01:00:00.000Z",
  "idleMinutes": 15,
  "members": [
    {
      "id": "owner",                 // 唯一身份字段：登录名 = 目录名 = 审计 actor
      "role": "owner",               // owner | admin | member
      "state": "active",             // active | suspended
      "createdAt": "2026-12-04T01:00:00.000Z",
      "secretHash": "scrypt$…",      // 激活后才有（scrypt，加盐）
      "otp": {                       // 待激活时才有；与 secretHash 互斥
        "hash": "scrypt$…",
        "expiresAt": "2026-12-07T01:00:00.000Z",
        "issuedAt": "2026-12-04T01:00:00.000Z",
        "issuedBy": "console"        // 播种时是 console，之后是签发者的 id
      }
    }
  ]
}
```

**迁移 v1 → v2**：`name` 直接丢弃（显示即 id）；有 `secretHash` 的成员视为**已激活**，不强制改密；文档在下次写入时升为 v2。
**拒绝写入**（`normalizeRoster` 报错，不半读）：`otp` 与 `secretHash` 同时存在；归一后 id 重复；`otp` 缺 `hash` 或 `expiresAt`。

**公开投影**（`publicMember`）只含：`id`、`role`、`state`、`createdAt`、`activated`、`pendingActivation`、`otpExpiresAt`。永远不含任何哈希。

**一次性口令本身**：`randomInt` 从 31 个无歧义字符（去掉 `0 O 1 I l o`）里取 16 位，分 4 组显示 `k7qp-3m2x-9rtd-w4hn`（约 79 bit）。
连字符与空格只是给人念的装饰：哈希与比较一律在"去分隔符 + 小写"的规范形上进行，所以 `K7QP 3M2X…` 与 `k7qp-3m2x…` 是同一个口令。**密码永远不过这个规范化**——密码里的空格和连字符是它自己的。

## 5. 门的拦截（放在 `supervisor.ensure()` 之前）

| 请求 | 待激活账号的答案 |
|---|---|
| `GET /password`、`POST /password` | 200（唯一的功能页） |
| `POST /logout` | 200/303（可以放弃） |
| `GET /whoami` | 200，带 `passwordChangeRequired: true`（客户端据此不出错） |
| `GET /health` | 200 |
| 其它浏览器 GET（`/`、`/admin`…） | 302 → `/password` |
| 其它 `/api/*` | 403 `password-change-required` |
| WebSocket upgrade | 403（不能只拦 HTTP） |

`/admin` 也在拦截范围内：拿着一次性口令的 owner 也不能管理组织，直到自己设了密码。

登录成功后：`/login` 的响应体带 `redirect`，待激活是 `/password`，已激活是 `/`。口令过期时 `/login` 回答 **`otp-expired`**（"一次性口令已过期，请联系管理员重新签发"）——会说出"过期"是因为对方已经持有正确口令，藏着只会让他无解。其余失败一律 `invalid-credentials`，不区分"账号不存在"和"口令错"。

## 6. 首次播种（`start.mjs`）

1. `readRoster` 之后、`listen` 之前：若 `!isInitialized(roster)`，用 `issueMember(roster, { id: 'owner', issuedBy: 'console' })` 播种，写名册。
2. 控制台醒目打印：账号 `owner`、一次性口令、过期时间、`bootstrap.txt` 的位置。
3. 同时写 `<instance>/bootstrap.txt`（`0600`；不放进 members 树、不进 git）。文件内容是给"控制台被日志冲掉 / 服务化部署没有终端"的兜底。
4. **owner 首次设密成功后删除 `bootstrap.txt`**。
5. `--rotate-owner-otp`：重签 owner 的口令并打印（覆盖文件被删、口令过期）。建议在门停止时运行；门每请求重读名册，所以运行中重签也会在下一个请求生效。
6. **幂等**：已有 owner 时绝不改动名册。并行启动的竞态由"只有一个 owner"的文档不变量兜住——第二次写入会失败并打出明确日志。

今天的兜底"删掉 `instance.json` 重来"仍然可行（`members/` 目录还在，但角色与状态丢失），因此它**不是**恢复路径，只是最后手段。

## 7. 控制台（`/admin` 成员页）

- 表单只有 **账号 + 角色** → 「添加」。响应体里带一次性口令。
- 创建成功后弹出"只见一次"的层：账号、口令（等宽、可一键复制）、有效期、转运提示（当面或可靠渠道，别留在聊天记录里）。关闭需确认。
- 成员表：**待激活**徽标 + 剩余有效期。动作：停用 / 启用 / **重新签发一次性口令** / 删除。删除"初始口令"输入与"由管理员设新口令"的重置。
- 审计：`member.create`、`member.otp.issue`（含 `expiresAt`）、`member.activate`、`organization.bootstrap`；**不含口令**。

## 8. 登录页

- 账号 + 口令两个输入框（下拉列表取消）。服务端把提交的账号 `trim().toLowerCase()` 后再查，所以打 `XiaoChen` 也能进。
- 首次使用的提示："首次登录请用启动控制台或管理员签发的一次性口令。" 浏览器自动打开时，口令在控制台里，不在页面上——必须说清。
- 失败文案：`invalid-credentials` → "账号或口令不正确"；`otp-expired` → 单独提示重签；`suspended` → "该账号已停用"。

## 9. 已知边界（不假装解决）

| 边界 | 说明 | 缓解 |
|---|---|---|
| 口令的传输通道 | 管理员复制出来之后怎么交给人，产品管不到 | 只见一次 + 一键复制 + 界面提示 |
| 管理员浏览器里的明文 | 响应体在 DOM 里，devtools 可见 | 不进 URL、不写 localStorage、不留在历史里 |
| 组织人数可见性 | `/health` 匿名可读；`members` 计数收敛为布尔 `initialized` | 与 P3 一并改 |
| 忘记密码 | 只能管理员重签（自助改密需要当前口令） | 与旧设计一致 |
| 非操作系统级隔离 | 成员在自己 Host 里起 shell 可读别人的 home | 沿用既有边界，不宣称隔离 |
| 限流 | 目前为零。79 bit 的口令打不穿，但成员设的弱口令是真实风险 | 失败计数退避留作可选后续 |

## 10. 分期与验收

| 期 | 内容 | 验收 |
|---|---|---|
| P1 | `roster.mjs`：`issueMember` / `activateMember` / `reissueOtp`、互斥不变量、小写归一、v2 迁移；`login-sessions` 认 `pending` | 纯函数测试 |
| P2 | `start.mjs` 播种 + `bootstrap.txt` + `--rotate-owner-otp`；删除 `/setup` | 干净实例启动后控制台出现 `owner` 与口令，文件存在且已激活后被删 |
| P3 | `/password` 页 + 拦截点（含 upgrade、`/admin`）+ 登录页去下拉 + `/health` 收敛 | 真浏览器：只拿口令进不去 |
| P4 | 控制台：账号 + 角色、只见一次弹层、待激活标记、重签 | 真浏览器：建号 → 拿口令 → 激活 → 进 DSH |
| P5 | 测试助手重写、`pnpm check`、真浏览器回归、README/AGENTS.md 同步 | 全绿 |

## 11. 落改清单

| 文件 | 变更 |
|---|---|
| `apps/web/src/roster.mjs` | v2 文档、OTP 生命周期、`assertMemberId` 归一化、去掉 `name` |
| `apps/web/src/login-sessions.mjs` | `pending` 结果、`revokeMember(id, exceptToken)` |
| `apps/web/src/errors.mjs` | `password-change-required`、`otp-expired` |
| `apps/web/src/server.mjs` | 删除 `/setup`、`/password`、拦截点、登录页与 `/health` |
| `apps/web/src/admin.mjs` | `POST /admin/members` 只收账号 + 角色并回一次性口令；重签路由 |
| `apps/web/src/admin-console.mjs` | 表单、弹层、待激活徽标、重签按钮 |
| `apps/web/scripts/start.mjs` | 播种、横幅、`--rotate-owner-otp` |
| `apps/web/tests/*` | `provision()` / `activate()` 助手，新增口令生命周期测试 |

## 12. 施工记录（2026-12-04）

P1–P5 一轮做完，`pnpm check` 退出 0（含 `workdsh-web` **121 tests / 0 failed / 1 skipped**，桌面端 178 vitest 全绿）。

纯函数层（`roster.test.mjs` 37 项）钉住的不变量：`otp` 与 `secretHash` 互斥、`otp` 用一次窗口、激活即销毁、
重签替换而非追加、`XiaoChen`/`xiaochen`/`ALICE` 归一后唯一、口令不能是账号名或一次性口令本身、
`name` 字段在 v1→v2 迁移中消失而激活状态保留。

真浏览器（Chromium，`.praxis-p1-probe/auth-*.png`）走完整条路：

```
/login            账号输入框，无成员列表（select 计数 0）
owner + 一次性口令 → 302/跳 /password：「设定你自己的密码」
待激活时直接开 /admin → 被弹回 /password（会话有效、入口关闭）
设密成功           → /admin，角色 owner
添加 XiaoChen      → 弹层给出 cu8e-pjm5-kzb3-unv5（只此一次），行内显示「待激活 · 口令至 …」
/admin/members     → 响应体里不含该口令
成员用口令登录     → /password → 设密 → / ，真实 DSH「开物Praxis」渲染
再用同一枚口令登录 → 「账号或口令不正确」
```

控制台横幅（首次启动，真实进程）：

```
  ┌──────────────────────────────────────────────────────────────────
  │ 首次启动：已创建所有者账号（口令只显示这一次）
  │ 账号        owner
  │ 一次性口令  bham-cx3f-q2ax-bcbd
  │ 有效期至    2026-12-07T01:45:30.000Z
  │ 副本        <instance>\bootstrap.txt
  └──────────────────────────────────────────────────────────────────
```

顺带修掉一个既有 bug：`memberBootsOf` 对"从未启动过"的成员不返回 `skipped`，
控制台插件面板因此 `reading 'length'` 报错并整页空白。行形状现在两种情形一致，`plugins.test.mjs` 钉住。

拦截点也有测试钉住：待激活账号请求 `upgrade /api/remote.mux` 得到 **403** 且没碰到 Host；设密之后同一个会话就不再被门拦下（`control-plane.test.mjs`）。

### 12.1 与最初讨论的两处偏离

1. **`/health` 去掉了 `members` 计数**（保留 `initialized`），与"少暴露人员信息"一致；`start-web.bat` 的探活只看 200，不受影响。
2. **控制台账号输入框接受大写并按 tolower 存**：表单的 `pattern` 若只收小写，人打 `XiaoChen` 会被浏览器静默拦下
   （本次真浏览器探针第一遍就是撞在这里）。服务端本来就归一，所以前端放开、由 API 归一，弹层显示最终账号。

