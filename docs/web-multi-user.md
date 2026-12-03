# Web 形态：组织即实例，一成员一进程，判定在前台

本文固定 praxis Web 的形态、隔离强度、权能判定点与已实测边界。第 6 节记录了被放弃的早期
方案，保留它是为了让后来人知道那些路已经走过了。权能口径的规范来源是
[用户建模与权能规格](spec/20261202-user-modeling.md)。

## 1. 结论

| 维度 | 隔离对象 | 机制 | 强度 |
|---|---|---|---|
| 组织 | —— | **有且仅有一个**：组织即实例，没有多组织模式 | —— |
| 成员 | 会话、文档、附件、凭据、日志、插件安装 | 一个成员一个 Host 进程 + 一个 `DSH_HOME` | 硬隔离（OS 级） |
| 组织共享 | 插件组合、模型策略、凭据存储 | 同一份来源投影到每个成员 host，不是共享运行时对象 | —— |
| 权能 | 角色、账号状态 | **前台**按名册判定，拒绝的请求不转发 | 请求级 |

**一个执行模型，复制 1 份或 N 份。** Desktop 是 1 份（一个用户一个进程），Web 是 N 份
（每个成员一份）。分叉的只有「多少份」和「谁证明身份」，不是运行时。

## 2. 布局

```
<instance>/                        一次部署 = 一个组织
├── instance.json                  名册：成员、角色、状态、唯一 owner（权威）
├── models.yml                     组织模型策略（路由 + 默认模型）
├── credentials.yaml               组织唯一的凭据存储（每成员 host 读同一份）
├── audit.jsonl                    管理动作审计（不含密钥、不含对话）
├── logs/<member>.log              该成员 host 自己的输出
└── members/<member>/home/         该成员的整个 DSH_HOME
    ├── profiles/web/              package.json + cordis.yml + cordis.patch.yml
    ├── documents/                 首次使用工作区的根
    └── sessions/  storages/  ...
```

成员 profile 的三处内容都由组织投影而来，且**每次启动重写**（成员本身无权写设置，所以
不存在需要保留的成员本地覆盖）：

- `credentials` 条目指向 `<instance>/credentials.yaml`，所以轮换密钥只写一个文件；
- `workspace-controller.documentsDirectory` 指向该成员自己的 `home/documents`，
  否则官方默认工作区会落在宿主账号的 Documents 下，被所有进程共用；
- `llm-pi-ai` 与 `agent-default-model` 两行承载组织模型策略。

**为什么模型写进补丁链而不是 `settings.yaml`**：官方设置服务的说明是「改动通过活动
profile 的 Cordis 补丁持久化」，而 `settings.yaml` 对它只是**一次性导入**（导入后改名为
`settings.yaml.imported`）。所以「补丁行」是 Loader 与设置表单唯一共同承认的表示法，
投影成补丁行既不会和官方服务打架，也不会被一次性导入吞掉。

## 3. 共享原语（`packages/instance`）

两个壳共用同一套落盘逻辑，谁也不许再写一份：

| 原语 | 作用 |
|---|---|
| `materializeProfile(dir, {name, bundles, patch, overwrite})` | 写 profile 的三个契约文件 |
| `modelPatchRows(policy)` / `readModelPolicy` / `writeModelPolicy` | 把组织模型策略渲染成 loader 补丁行 |
| `credentialsPatchRow(path)` / `setCredentialRef` / `unsetCredentialRef` | 组织唯一凭据存储（`version: 1` + `refs`） |
| `contentRevision(...parts)` / `instanceRevision(...)` | 一个数说清「这个 host 跑的是哪一版」 |

**revision 只覆盖部署方写的内容**：bundle 列表 + 前台会写出的整条补丁链 + 工作区锁文件。
host 自己可能改写过的文件（补丁链落盘结果、凭据存储）不参与。这条界线来自一个真实缺陷：
早先 revision 哈希了模型文件，于是「存一次密钥」看起来像部署变更，supervisor 在请求中途
把 host 换掉，浏览器收到 502，而密钥其实已经存进去了。

Desktop 的打包脚本已改用它们（`apps/desktop/scripts/prepare-workdsh-runtime.mjs`）。

## 4. 前台门（`apps/web`）

一个 Node 进程，做三件事：

1. **身份**：`/setup`（仅首次）、`/login`、`/logout`、`/whoami`、`/health`；
2. **管理**：`/admin` 控制台与 `/admin/*` API，按名册角色判定；
3. **路由与判定**：其余请求按成员 cookie 找到该成员的 host，先过端点策略，再转发 HTTP 与
   **WebSocket upgrade**。

转发时只重写三个头：`host`、`origin`（改成成员 host 自己的 loopback origin）、
`cookie`（换成该 host 自己的登录凭据）。成员 cookie 永远不会到达 Host 进程，
Host 进程也永远看不到门后面是哪个浏览器。

### 4.1 为什么判定必须在前台

一成员一进程之后，**成员对自己那个进程就是 owner**。DSH 内建的 `remote-access` 服务于
「同进程多主体」，在这里不承担权限职责——让 DSH 自己拦住"成员改自己的模型"是不可能的，
那些设置本来就是他那个进程的。因此：

- 前台维护「角色 → 允许的 RPC 端点」判定（`apps/web/src/policy.mjs`）；
- 界线画在**归属**上，而且每个角色同一条线。成员自己的偏好、会话、工作区、终端照常可写；
  组织拥有的东西在前台就拒，**且请求不转发**：

  | 被拒 | 对谁 |
  |---|---|
  | `credentials/set` · `credentials/unset` | 所有角色 |
  | `settings/mutate` · `replace` · `update`（读 `payload.args.ns`；`llm*` / `agent-default-model` / `credentials`） | 所有角色 |
  | `llm/listConfigurableProviders` | 所有角色 |
  | `pluginManager/*` · `pluginMarket/*` | 所有角色 |
  | `dynamicCordisRunner/*` · `account/*` | 仅 member |

- `credentials/describe` 放行：它只回答「配了没有」，改不了任何东西，官方界面渲染时要问；
- 读不出命名空间的设置写一律拒绝（fail closed）；
- 判定看的是请求行：浏览器传输把每次一元调用 POST 到 `/api/<namespace>/<method>`，
  端点无需读 body 就能识别；只有设置写需要读 body 才能分清「自己的偏好」与「组织的配置」，
  前台读完后连同原字节一起转发；
- 流式调用（`session/follow` 等）走 `/api/remote.mux` 的 WebSocket，前台不解帧；
  上列每一项都是一元调用，流端点改不了这些面。

**为什么 owner 也被墙住**：属于实例的配置只有一个家——`/admin`。在 DSH 里加的模型只会落进
那一个成员自己的补丁链（到不了别人），而且下一次启动就被覆盖（整条补丁链归组织所有）。
与其留两个看起来在配同一件事的地方，不如对所有角色关掉 DSH 那一面。

### 4.1.1 「不存在」而不是「被禁用」

被拒的整块面同时在 profile 里关掉：

| 列表 | 谁 |
|---|---|
| `ORGANIZATION_DISABLED_ENTRIES`：`ui-settings-models`、`ui-plugin-manager`、`ui-settings-plugins` | 所有角色 |
| `MEMBER_DISABLED_ENTRIES`：`cordis-host-runner`、`cordis-client-runner`、`cordis-inspect-providers`、`ui-cordis`、`ui-settings-account`、`ui-account-notifications` | 仅 member |

理由是观感与诚实：留着它们，官方面板会启动、调用被拒端点、画出错误；关掉它们，那些面板根本
不属于那个进程。副作用是角色也成了组合的一部分：**升/降级 = 组合变更 = 该成员的 Host 会被替换**
（`patchMember` 调 `supervisor.invalidate()`）。

### 4.1.2 身份牌：前台唯一注入官方文档的东西

官方壳的账号区是 DeepSeek 账号（官方 API），与「你是本组织成员」无关。所以前台在转发的 HTML
里、`</body>` 之前追加一个惰性身份牌（`apps/web/src/identity-chip.mjs`）：

```
卡罗尔  member  退出          （owner/admin 额外有「管理」链接到 /admin）
```

它没有脚本、没有框架，只有 `<span>`、一个 `<form method="post" action="/logout">` 和一个链接，
所以在禁止内联脚本的策略下也照常工作。注入路径要点：只对 200 + `text/html` 生效；上游请求去掉
`accept-encoding`（若宿主仍压缩，用 zlib 解压后备）；超过 4 MiB 直接透传；只追加、不改既有标记；
修好 `content-length` 并删掉 `content-encoding`。这是本前台对官方文档的唯一改动，
记录在 `AGENTS.md`。

### 4.2 编排规则（`supervisor`）

按需拉起、记住 host 自己的 cookie、revision 变化则**标记过期而非立即杀掉**、空闲回收
（默认 15 分钟）。过期 host 会在**没有请求在飞**的时候被替换，接口是
`invalidate()`：管理员改模型策略后立即标记所有人，1 秒后触发一次清扫。

**端口是探测出来的，不是假设的**：`allocatePort()` 先用 `net` 试绑 loopback 端口再分配。
否则另一台实例遗留的 host、或上一轮没退干净的进程会让成员 host 一起就以 `EADDRINUSE` 退出，
表现为成员第一次打开页面莫名 502。`--host-port` 可选起点，默认 39400。

## 5. 已实测

单测与控制面测试（`pnpm --filter workdsh-web test`，88 条，其中 1 条真实进程验收需显式开启）覆盖
角色、层级、状态机与端点策略；真实进程验收（`WORKDSH_WEB_ACCEPTANCE=1`）对着真实前台与真实
Host 进程断言：

| 判定 | 观测 |
|---|---|
| 首次启动 | `/` → `302 /setup`；提交后 201，第二次 `409 setup-complete` |
| 认证 | 正确口令 200，错误口令/不存在成员 401，停用成员 403 |
| 管理面 | 成员访问 `/admin`、`/admin/*` 一律 403 `role-forbidden` |
| 端点策略 | `credentials/set`、`settings/mutate(ns=llm-pi-ai)`、`pluginManager/*` 对**所有角色** 403，且 **Host 完全没收到** |
| 自己的设置 | `settings/mutate(ns=ui-theme)` 正常到达 Host，body 原字节不变 |
| 读不算写 | `credentials/describe` 对所有角色放行，正常到达 Host |
| 管理员例外 | 管理员的 `dynamicCordisRunner/inventory` 正常到达 Host，成员则是 403 |
| 身份牌 | 转发页面在 `</body>` 前带上 `#workdsh-identity`，content-length 已修正；JSON 响应不受影响 |
| 退出 | 徽标里的表单 POST `/logout` → `303 /login`，会话随即失效 |
| 官方 UI | 成员 `/` 返回 200 且含 `__DSH_BOOT__`，根目录出现 **默认工作区** |
| 未登录 | 页面请求 `302 /login`；客户端 API 才是 `401` |
| 一成员一进程 | 两名成员两个 host，端口互不相同且不等于前台端口 |
| 会话隔离 | 各自只看到自己 1 条 |
| 成员 cookie 越权 | 拿成员 cookie 直接打 host 端口 → 401 |
| 实时通道 | `/api/remote.mux` 经前台升级成功（101） |
| 组织唯一凭据 | `<instance>/credentials.yaml` 一份，成员补丁里只有引用名 |
| 模型可用 | 密钥设定后，成员的 `session/modelCatalog` 中 `deepseek` 可路由并列出 `deepseek-flash`/`deepseek-v4-pro` |
| 策略变更 | `PUT /admin/models` → `invalidate` 两名 host → 换新端口重启 |
| 角色变更 | 升/降级同样触发 Host 替换（组合随角色变化） |
| 停用 | host 立刻消失，旧 cookie 403，重新登录 403 |
| 空闲回收 | `--idle 0.02` 后 8 秒内 host 归零 |
| 审计 | 管理动作逐条落盘，审计文件里没有密钥与口令 |

浏览器实测（Playwright，全程经前台）：

| 步骤 | 观测 |
|---|---|
| 首次启动 | 落 `/setup`，提交后落 `/admin` |
| 控制台建成员 | 表单提交成功，列表出现该成员 |
| 控制台配模型 | 加 `deepseek` 路由 → 设密钥 → 密码框输入 → 卡片显示「已配置」→ 保存默认模型 |
| 成员登录 | 落 `/`，官方 UI 渲染，侧栏有 **默认工作区**，模型选择器出现 DeepSeek |
| 成员越权 | 浏览器直接访问 `/admin` 得到 `403 role-forbidden` |

控制台与成员页**都没有** JS 错误、没有 4xx：被拒的面在 profile 里已被关掉，正常操作撞不到拒绝。
成员页左下角出现身份牌（名字 / 角色 / 退出），点它落回 `/login`。

## 6. 被放弃的方案：单进程多用户（principal）

早期实现让一个进程服务整个组织，成员是 `workdsh-member` principal，用
`remoteAccess` 策略、每成员 Peer、自有 `/member/api` 载体与页面 shim 做逻辑隔离。
PoC 验证过 11 条判定（会话列表按人裁剪、跨读写拒绝、审批事件按会话可见性投递等），
逻辑是成立的。

**但它无法让官方 UI 可用**：官方客户端的实时通道只有一条 WebSocket
（`/api/remote.mux`），其 peer 由 `connection.admitConnection()` 决定，只会产出
owner peer；公开缝里换不成成员。客户端在流连上之前不列工作区、不跑回合，于是页面
「冻住」。唯一让它连上的办法是给成员发 browser cookie，那会让成员变成 owner，
直接漏别人的会话。

这条路后来被整体删除：`policy.mjs`、`ownership.mjs`、`carrier.mjs`、页面 shim、
按 peer 渲染 index、`/api` 守门、`/member/*` 端点全部移除。留在心里的教训是：
**用进程当隔离边界，比用 principal 当隔离边界，实现更少、保证更强、官方 UI 不用碰。**

## 7. 已知边界

- **插件是组织「提供」，不是组织「控制」**。成员在自己的进程里有 shell，可以往自己
  的 profile 里装东西。多进程换来的是会话硬隔离，代价是插件强制力。
- **组织凭据存储对每个成员 host 可读**。投影的是引用名，不是值，但成员 host 以自身权限
  打开的是同一份文件。更干净的做法是后端转发 + 每成员令牌。
- **进程数 = 成员数**。需要按内存设空闲回收；冷启动 2–5 秒，可用登录时预热掩盖。
- 跨成员协作（共享资料、团队项目）必须走企业后端，不能靠共享 `DSH_HOME`。
- 成员端口只绑 loopback；对外暴露只能经前台，且前台自身要不要 TLS 由部署决定。
- 自助改口令、共享对象 grant、技能面板尚未落地（见规格第 3 节与 README「尚未完成」）。
