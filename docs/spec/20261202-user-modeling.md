# 用户建模与权能规格（2026-12-02）

状态：**已拍板并部分落地**。使用者于 2026-12-02 接受第 12 节全部六条差异（其中 #2 判定点
在前台、#4 owner 唯一且只能转让、#5 他人会话对所有人关闭三条被单独确认）。本文件是实施
依据；落地进度见第 14 节。

术语约定：**组织**（一次部署）＝**实例**（一个 `DSH_HOME` 目录树 + 一个前台进程）；**成员**＝实例内一个
独立 Host 进程（一成员一进程一 home）。本文件只描述 Web 形态；Desktop 是「一进程一用户」的特例，
不适用角色模型。

## 1. 不变量

1. 有且仅有一个组织。没有多组织、没有跨组织视图。
2. 一个成员占用一个 Host 进程与一个 `DSH_HOME`；会话、文件、附件、凭据、日志不共享。
3. **判定一律在服务端**。UI 上的隐藏/禁用只是表现，不构成判定。
4. 任何人（含 owner）**都看不到他人的会话与历史**。
5. 组织级共享物只有两类来源：**组合（插件）**与**模型/引擎/技能配置**；它们由组织投影到成员 home，
   不是共享运行时对象。
6. 前台是唯一入口：成员 Host 端口只绑 loopback，成员 cookie 只对前台有效。

## 2. 角色与账号状态

- 角色：`owner` / `admin` / `member`，层级 `owner > admin > member`。
- 状态：`active` / `suspended`。
- **owner 唯一**：名册为空时的首个创建账号即为 owner。
- owner 可授予的角色只有 `admin` 与 `member`；不能授予第二个 owner。
- 同级不能互管：admin 不能管理 admin，member 不能管理 member。
- 任何人不能对自己执行成员管理动作（改角色、停用、删除、重置口令）。
- owner 不能对自己降级/停用/删除；改变 owner 的唯一途径是**显式转让所有权**（第 8 节）。
- `suspended` 成员：登录被拒；既有 cookie 立即失效；其 Host 进程立刻停止。

## 3. 权能表

| 动作 | member | admin | owner |
|---|---|---|---|
| 成员列表（id + 角色） | ✅ | ✅ | ✅ |
| 成员详情 | ❌ | 仅 `member` 行 | ✅ 除自己 |
| 成员增/删/改角色/停用 | ❌ | 仅对 `member` | ✅ 除自己 |
| 重置成员口令 | ❌ | 仅对 `member` | ✅ 除自己 |
| 模型策略（目录、引擎地址、型号白名单、推理档位） | ❌ 只读 | ✅ | ✅ |
| **模型密钥** | ❌ | **✅** | ✅ |
| OCR / KB 引擎配置 | ❌ | ✅ | ✅ |
| 技能启停 / 导入 / 删除 | ❌ 只读已投影 | ✅ | ✅ |
| 插件安装 / 卸载 | 浏览器无入口（传播：服务器 CLI + 重启） | 同左 | 同左 |
| 他人会话 / 历史 | ❌ | ❌ | ❌ |
| 自己的会话 / 历史 | ✅ | ✅ | ✅ |
| 共享对象访问 | 需显式 grant | 组织级放行 | 组织级放行 |
| 共享对象授权（发 grant） | ❌ | ✅ | ✅ |

补充约定：

- **密钥**归入 admin 可改（本条已由使用者确认）。密钥写入组织存储，不进成员 home。
- **他人会话**对所有人关闭；审计如需，走后端独立通道（第 9 节），不进入本表。
- **插件**措辞固定为「浏览器无入口」，不写「不可安装」：成员对自己的进程有 shell，
  可以对**自己的** profile 安装插件；组织只负责提供与分发（第 6.4 节）。

## 4. 资源级 grant（不是角色）

除角色外，共享对象上另有 `read ⊂ edit ⊂ manage` 三档 grant。它们是**对象级**授权，不能替代角色，
也不能被角色覆盖以外的规则扩大：

| 档 | 含义 |
|---|---|
| `read` | 可读、可在自己的会话里引用 |
| `edit` | 含 `read`，可修改内容 |
| `manage` | 含 `edit`，可增删对象、发放 `read`/`edit` grant |

- grant 的 subject 是成员，object 是共享对象（库/资料/模板等）。
- 只有 `admin` / `owner` 可以发放 grant；`manage` 档可转授 `read`/`edit`。
- 未获 grant 的成员对共享对象不可见、不可引。
- 组织级放行：admin/owner 默认可见与可编辑全部共享对象，不需要逐条 grant。

## 5. 判定点

**前台是唯一判定点。** 成员 Host 只会收到已经被前台放行的请求。

理由：一成员一进程后，成员对**自己那个进程**就是 `owner`。DSH 内建的 `remote-access` 策略
服务于"同进程多主体"，在这里不承担权限职责；让 DSH 自己拦"成员改自己的模型"是不可能的。

因此：

1. 前台维护「角色 → 允许的端点集合」。当前成员身份与角色来自组织名册，不是请求字段。
2. 对 member 角色，下列 RPC 命名空间一律 `403` 且**不转发**：
   `credentials/*`、`settings/mutate`、`settings/replace`、`llm/listConfigurableProviders`、
   `pluginManager/*`、`pluginMarket/*`、`dynamicCordisRunner/*`、`account/*`，以及第 7 节的管理 API。
3. `suspended` 一律 `403` 并停其 Host。
4. 管理动作只走前台 `/admin/*` 命名空间，按第 3 节角色判定；成员 Host 内不存在这些路由。
5. **不在 DSH 内做权限判定**，也不依赖任何 DSH 侧开关作为安全边界。

## 6. 权威与投影

### 6.1 「在 DSH 页面内改」的含义

owner/admin **在自己的 DSH 页面里操作**，但改的**不是**自己 home 里的 DSH 设置：

```
admin 的 DSH 页面（管理面板）
      │  /admin/*（前台命名空间，角色判定）
      ▼
实例控制面（组织存储：名册、模型、技能、共享对象）  ← 唯一权威
      │  投影（spawn 时；组织配置变化时重启成员 host）
      ▼
每个成员 host 的 DSH_HOME
```

DSH 页面只是**控制面的客户端**。若把 admin 的改动写进他自己的 home，改动既到不了别人，
也会被官方设置服务的一次性导入（`settings.yaml` → `settings.yaml.imported`）吞掉。

### 6.2 面板的装载

管理面板是一个 DSH 插件页面，**只写进 `owner`/`admin` 的 profile patch**。因为每人一个 home，
member 的进程里根本不存在这个面板——这不是按钮禁用，是"没有这个东西"。

### 6.3 组织存储

| 文件 | 内容 | 谁能写 |
|---|---|---|
| `<instance>/instance.json` | 名册：`{id, role, state, secretHash?, otp?}`——只有一个身份字段，凭据二选一（2026-12-04 起；见 `20261204-web-account-provisioning.md`） | 前台 `/admin/*` |
| `<instance>/models.yaml` | 模型策略 + 密钥引用 | 前台 `/admin/*` |
| `<instance>/skills.json` | 技能启停与导入清单 | 前台 `/admin/*` |
| `<instance>/shared/` | 共享对象与其 grant | 前台 `/admin/*` |
| `<instance>/credentials.yaml` | 成员 Host 读取的凭据存储（组织唯一） | 前台 `/admin/*` |
| `<instance>/logs/<member>.log` | 该成员 host 输出 | 运行时 |

### 6.4 组合（插件）与 revision

- 组合由部署方决定：同一份 bundle 列表 + patch 链，投影到每个成员 home。
- 插件升级路径：服务器 CLI 更新安装树 → `pnpm-lock.yaml` 变化 → 实例 revision 变化 →
  成员 host 在空闲时被替换。
- revision 的输入**只包含部署方拥有的东西**：成员 profile 契约文件 + `pnpm-lock.yaml`。
- **模型文件（`models.yaml`/`credentials.yaml`）重新纳入 revision**——前提是成员已被前台禁止写入
  （第 5 节）。此时"模型变了要重启"是正确语义，而不是上一轮的自我打断：任何成员写入都会破坏这个前提，
  所以第 5 节是本节的前置条件，不能单独放宽。

## 7. 管理 API（前台）

```
GET    /admin/members                     列表（id、name、role、state）
POST   /admin/members                     创建成员
PATCH  /admin/members/:id                 改 name/role/state
DELETE /admin/members/:id                 删除
POST   /admin/members/:id/password        重置口令
POST   /admin/ownership                   转让所有权（owner 专用）
GET    /admin/models                      读模型策略（密钥不回显）
PUT    /admin/models                      写模型策略
PUT    /admin/models/credential           写密钥
POST   /admin/skills/:id/enable|disable|import|delete
POST   /admin/shared                      创建共享对象
POST   /admin/shared/:id/grants           发放/收回 grant
GET    /admin/self                        当前身份与角色（面板渲染用）
```

约束：所有写操作产生一条审计记录（谁、何时、对谁、做了什么），**不含密钥明文**。

## 8. 生命周期与边界情况

| 场景 | 行为 |
|---|---|
| 首次启动、名册为空 | **进程**播种 `owner` 账号并把一次性口令打到控制台 + `<instance>/bootstrap.txt`；页面不发所有权（2026-12-04 起，见 `20261204-web-account-provisioning.md`） |
| owner 转让 | `POST /admin/ownership`：目标必须是 `active` 的 admin/member；转让后原 owner 降为 `admin` |
| owner 账号丢失 | 不提供 UI 路径；运维用服务器 CLI 重建 owner 并留痕（第 10 节） |
| 停用成员 | 立即拒绝其 cookie、停其 Host；其 home 保留，不删除 |
| 删除成员 | 拒绝并要求先停用；删除其 home 需显式参数，默认保留 |
| 重置口令 | 令牌全部失效（登出所有设备） |
| 成员 Host 运行中被停用/降权 | 前台下一次请求即拒绝；`suspended` 立即停进程；降权不必停进程 |
| 并发自管 | 任何人对自己操作一律 409 `self-action-forbidden` |
| 同级互管 | `admin` 对 `admin` 一律 409 `peer-action-forbidden` |

错误码固定为：`self-action-forbidden`、`peer-action-forbidden`、`role-forbidden`、
`suspended`、`not-found`、`conflict`。

## 9. 隐私与审计

- 任何人（含 owner）不能通过 DSH 页面读取他人会话；这是物理事实（不同 home），不依赖策略。
- 需要合规审计时，只允许**后端独立通道**：单独授权、单独留痕、单独的产品开关，
  不进入第 3 节权能表，也不在 DSH 页面出现入口。
- 管理动作审计与对话审计是两件事，分开存储。

## 10. 运维出口

浏览器之外必须保留三条运维路径（服务器 CLI，需物理/主机访问）：

1. 重建 owner（唯一 owner 丢失时）。
2. 安装/卸载插件并重启实例。
3. 导出/迁移成员 home。

这三条不设 Web 入口；文档必须写明它们存在，且需留痕。

## 11. 验收（服务端判定）

每条都必须在**绕过 UI**（直接打前台）的情况下成立：

1. member 的 `credentials/set`、`settings/mutate` → `403`，且成员 Host 未收到该请求。
2. member 调用任一 `/admin/*` → `403`。
3. admin 对 admin 执行成员动作 → `409 peer-action-forbidden`。
4. 任何人对自己执行成员动作 → `409 self-action-forbidden`。
5. 停用后：旧 cookie `403`、Host 进程消失、重新登录失败。
6. owner 转让后：原 owner 不再能执行 owner 专属动作；新 owner 可以。
7. 未获 grant 的 member 访问共享对象 → `403`；获 `read` 后可读不可写；`edit` 可写不可授权。
8. admin 改模型密钥后：新会话使用新密钥（重启生效），成员 home 中不出现密钥明文。
9. 全流程中，任一成员都无法通过任何端点读到他人会话（不存在的资源一律 `not-found`，不区分"无权"与"不存在"）。
10. 管理面板不出现在 member 的进程里（其 profile patch 不含该插件）。

## 12. 与口头口径的差异（需拍板）

**已拍板（2026-12-02）：全部接受。** 下表保留决策记录。

| # | 口头口径 | 本文件 | 原因 |
|---|---|---|---|
| 1 | 「直接在其 dsh 页面内改」 | 页面是面板，权威在实例控制面（6.1） | 一成员一 home，写进自己 home 到不了别人；且官方设置一次性导入会吞掉 |
| 2 | 「全部服务端判定」 | 判定点收敛到**前台**（5） | DSH 内无法拦"成员改自己的模型"，因为他对自己进程是 owner |
| 3 | 「插件安装：仅服务器 CLI + 重启」 | 改为「浏览器无入口」，并注明进程内不可强制（3、6.4） | 成员有 shell，可对自己的 profile 安装 |
| 4 | 「最后一名 owner 不可降级/停用/删除」 | 收敛为「owner 唯一 + 只能转让」（2、8） | 唯一 owner 离职即锁死，需显式转让 |
| 5 | 原 `AGENTS.md`：审计可看他人会话 | 他人会话对所有人关闭；审计走后端独立通道（9） | 与"他人会话 ❌"自相矛盾 |
| 6 | 「模型配置」一格 | 拆成「模型策略」与「密钥」两格，均 admin 可改 | 使用者已确认 admin 可改密钥 |
| 7 | （实现期细化，非口头口径） | `settings/mutate|replace|update` 不是整命名空间拒绝，而是**按写入的命名空间**判定：`llm*` / `agent-default-model` / `credentials` 拒绝，其余（成员自己的 `ui-*` 等偏好）放行；读不出命名空间时 fail closed | 第 5 节原写法会把成员自己的主题/快捷键也一并禁掉，与 1.4「他的 home 是他的」相冲突；判据改为「归属」而非「读/写」，见 14.4 |

## 13. 未决问题

1. 成员被删除时，其 home 保留多久（默认永久保留，需显式清理）。
2. 共享对象的"组织级放行"边界：admin 是否可见全部共享对象，还是仅限自己创建的。默认可见全部。
3. 是否允许多个 admin 同时修改模型配置（需要乐观并发或串行化）。默认加 `revision` 字段做 CAS。
4. 面板是否需要独立路由（例如 `/admin` 页面）还是作为 DSH 设置里的一节。**已选独立路由**，
   理由见 14.2。
5. `suspended` 成员的历史是否需要保留可导出（默认保留，不导出）。

## 14. 落地状态（2026-12-02）

### 14.1 已实现并实测

| 章节 | 落地位置 | 证据 |
|---|---|---|
| 2 角色/状态/唯一 owner | `apps/web/src/roster.mjs` | `tests/roster.test.mjs` 16 条 |
| 3 权能表（成员管理、口令、模型策略与密钥） | `apps/web/src/policy.mjs` + `src/admin.mjs` | `tests/policy.test.mjs`、`tests/control-plane.test.mjs` |
| 5 判定点在前台 | `src/policy.mjs` 的 `MEMBER_DENIED_ENDPOINTS`、`src/server.mjs` 的转发前判定 | 控制面测试断言"Host 从未收到"；真实进程验收同样断言 |
| 6.1 权威在实例控制面 | `/admin/*` 写 `<instance>/models.yml` 与凭据存储 | 控制面测试 |
| 6.3 组织存储 | `instance.json` / `models.yml` / `credentials.yaml` / `audit.jsonl` | `tests/instance.test.mjs` |
| 6.4 组合与 revision | `packages/instance/src/revision.mjs` 的 `contentRevision`；`supervisor.invalidate()` | `tests/supervisor.test.mjs` 8 条 + 验收"策略变更替换 host" |
| 7 管理 API（除 skills/shared） | `src/admin.mjs` | 控制面测试逐条 |
| 8 生命周期与错误码 | `src/roster.mjs` + `src/errors.mjs` | 控制面测试逐条 |
| 9 审计 | `src/audit.mjs`（`audit.jsonl`，无密钥） | "审计文件里没有密钥" |
| 11 验收 1–6、8–10 | —— | 真实进程验收 + 控制面测试 |

### 14.2 与 6.2 的偏差：面板是前台页面，不是 DSH 插件

6.2 原写「管理面板是一个 DSH 插件页面，只写进 owner/admin 的 profile patch」。落地选择了
13.4 的独立路由，即 `GET /admin` 由前台自己渲染。理由：

1. 6.2 的目的是「成员进程里不存在这个面板」。前台路由**更强地**满足它：成员打 `/admin`
   会得到 `403 role-forbidden`，进程里没有任何东西可被移除或反编译；
2. 插件形式需要往 owner/admin 的 home 注入客户端 bundle，而那正是「组织写成员 home」这条
   我们已经决定只保留三样东西（凭据引用、工作区根、模型策略）的地方；
3. 效果相同而可测性更好（11.10 仍成立，且能对着真实进程断言）。

如需改为设置里的一节，`/admin/*` 这套 API 不需要改动，只需再加一个客户端插件调用它。

### 14.3 明确未实现

- 4 资源级 grant（`read ⊂ edit ⊂ manage`）与共享对象：`/admin/shared*` 未实现。
- 3 的技能启停/导入/删除：`/admin/skills/*` 未实现。
- 自助改口令（任何人都不能对自己执行成员动作，因此目前只有上级能重置）。
- 13.3 的 `revision` CAS：单进程内读改写是同步的，暂未暴露 revision 字段。

### 14.4 第 5 节的实现期细化：设置写按命名空间判定

第 5 节原文把 `settings/mutate|replace|update` 整块对 member 关闭。落地时发现这条会连带禁掉
成员**自己的**偏好写（主题、快捷键、会话行为），与 1.4「成员 home 是他的」冲突。审定后的判据：

| 设置写的 `ns` | 谁被拒 | 理由 |
|---|---|---|
| `llm*`、`agent-default-model`、`credentials` | 所有角色 | 组织拥有：一个 Host 进程只载一套 provider |
| 其他（`ui-*`、`session-*` …） | 无人 | 自己的偏好，写进自己的 home |
| 缺失/读不出 | 所有角色 | fail closed：这一面承载组织模型配置，误放代价大于误拒 |

实现：前台对 `POST /api/settings/<写方法>` 读一次 body 取出 `payload.args.ns`，判定后**连同原
字节**转发（`forwardHttp(request, response, target, body)`），所以合法请求的线上字节不变。

### 14.5 使用反馈后的三处修正（2026-12-02 晚）

1. **归属判定从「成员」扩到「所有角色」**：`credentials/set|unset`、`llm/listConfigurableProviders`、
   `pluginManager/*`、`pluginMarket/*`、以及写组织命名空间的 `settings/*`，对 owner/admin/member
   一律 403。理由：在 DSH 里加的模型只落进那一个成员自己的补丁链（到不了别人），下一次启动又被
   组织覆盖；留着它等于留一个看起来能配、实际不生效的入口。org 模型与密钥只在 `/admin`。
   同时 `ORGANIZATION_DISABLED_ENTRIES`（`ui-settings-models`、`ui-plugin-manager`、
   `ui-settings-plugins`）对所有人关闭。
2. **`credentials/describe` 放行**：它只回答「配了没有」，改不了任何东西，却是官方界面渲染时要问的；
   关掉它会让成员页面每次渲染打 3 个 403。写入仍然全角色禁止。这是 5.2 清单的一处收窄。
3. **身份牌**：前台在转发的 HTML 里 `</body>` 前追加一个惰性徽标（名字 / 角色 / `POST /logout`
   表单 / 管理员额外一个 `/admin` 链接），没有脚本。这是对本节 6.2 与「不碰官方界面」的一次
   显式例外，边界写在 `AGENTS.md`：只追加、不改既有标记、只对 200 + `text/html`、超限透传。

另修两处工程问题：控制台按钮列表被当成字符串渲染成 `[object HTMLButtonElement]`（`el()` 现在
展开数组子节点）；成员 host 端口改为**先探测再分配**（`--host-port` 可指定起点），否则同机另一
实例遗留的 host 会让新实例的成员 host 以 `EADDRINUSE` 退出、表现为首屏莫名 502。

## 15. 插件成员与角色（2026-12-02 给定口径，待落地）

`packages/plugins/admin`、`packages/plugins/model-policy` 目前仍是空壳。以下为使用者给定的口径，
本文记录之，落地另开工。

### 15.1 仅 owner / admin

**组织管理页**（插件形态，一个页面）承载：成员新增/删除/改角色、模型配置（含密钥）、
OCR 与知识库引擎配置。

> 现有 `/admin` 手搓页面是**过渡形态**。目标形态是该插件自己的客户端页面；`/admin/*` 这套 API
> 是控制面协议，可以保留，手写面板届时被替换而不是并存。

### 15.2 按资源授权

资源（库/资料/模板/项目…）：**本人 owner 或显式 grant**，`read ⊂ edit ⊂ manage`。
与角色正交：角色决定「能不能发 grant」，grant 决定「能不能碰这个对象」。

### 15.3 其余插件的依赖等级（按现有 `inject` 实测）

| 插件 | `inject` 硬依赖 | 结论 |
|---|---|---|
| experts / 专家团 | `workdshIdentity`、`workdshAccess`、`workdshAudit`、`workdshSessionAccess`（+ `storageDomain`/`agentPresets`/`agents`/`agentTeams`/…，`experts/index.ts:31`） | **硬依赖治理栈**：少一个服务就起不来 |
| projects | `storageDomain`、`connection`、`workdshIdentity`；其 attribution 子插件还要 `workdshLibrary`（`projects/index.ts:10`） | 硬依赖 identity（+ library） |
| library / 知识库 / OCR / Office / 公文写作 | 治理栈**可选装配**：三服务（身份/授权/审计）在场即 governed，缺则降级单人 | 需要「能力集」装配，不是逐条开关 |

### 15.4 这条对实现的两个硬约束

1. **`inject` 是硬依赖，不是软提示。** 一个 required 条目拿不到服务，整个 Host 启动失败
   （本仓实测过：`dsh: startup failed: … webserver (required)`，成员首屏直接 502）。所以组合
   不能当菜单勾选——必须按**能力集**整体装：`governed`（identity + access + audit + …）或
   `standalone`（最小集）。
2. 因此前台需要的是一张**组合清单（capability set）**，每个成员按角色/组织策略选一个集合；
   角色差异仍用补丁行的 `disabled: true` 表达，但只对**没有硬依赖牵连的叶子面板**有效
   （关掉 `ui-settings-models` 安全；关掉 `workdsh-access` 会把 experts 一起拽下来）。

## 16. 安装系统、首用数据与团队共享（提案，待拍板）

### 16.1 结论先行

1. **团队共享数据：一份。** 复制成 N 份就不再是共享，而是 N 个分叉。
2. **首用数据：几乎没有需要"复制"的东西。** 内置能力从安装根挂载，其余由插件自己创建（见 16.3）。
3. **安装：一个实例一个安装根，成员 profile 共享它**（一个链接），不是每人装一遍。
4. **不要共享 home。** 共享的应该是「内容根」，以普通工作区出现在侧栏（见 16.4）。

### 16.2 安装根

```
<instance>/
├── runtime/                      唯一安装根（就是 apps/desktop 产出的 workdsh-profile-release 那套 tarball）
│   ├── node_modules/
│   └── release-manifest.json
└── members/<id>/home/profiles/web/node_modules  →  ../runtime/node_modules   （junction / symlink）
```

- **为什么不是每人装**：实测这套依赖是 **1103 个包**（`pnpm install --prod` 的解析结果）。每人
  装一遍就是 N × 1103 个链接；链接一次则升级一次、全体生效。
- **revision 已经覆盖它**：安装根的内容（tarball/锁文件）本来就是 revision 输入，变化即"成员
  host 在空闲时被替换"。
- **必须实测再宣布**：① Windows junction + Node ESM realpath 解析；② DSH 的
  `resolve.exports` 锚点检查（会去 `<profile>/node_modules/<pkg>/package.json` 找包）；
  ③ `dsh plugin --profile <name> …`（官方 CLI 自带的装插件路径）会不会覆盖这个链接。
  这三点没验过之前，方案只能算草稿。

### 16.3 首用数据（按现有源码实测）

| 东西 | 从哪来 | 要不要复制 |
|---|---|---|
| 内置技能 | 插件包内 `resources/skills/*`，`skills/src/index.ts` 用 `resourceBase` 直指包内路径 | **不要（挂载）** |
| 用户自建技能 | `<home>/agents/skills/`、`<home>/skills/`（`services/manager.ts:178` 扫描） | 插件自己创建 |
| 默认预设/上下文/侧栏 | `praxis-default-*.patch.yml` → 补丁链 | **不要（组合行）** |
| 库/专家/项目数据 | `storageDomain` → `<home>/storages` | 插件自己创建（空） |
| 文档工作区根 | `workspace-controller.documentsDirectory` | 已实现（建目录） |
| 组织密钥 | 实例唯一凭据库 | 引用，不复制 |

所以「首用」真正要拍板的只有两件：**(a) 每个成员套哪个能力集 + 哪些默认补丁；(b) 组织是否预置
资产种子**（预置就要决定它属于"组织只读资产"还是"可改副本"）。

### 16.4 团队共享：一份，怎么让人用得顺

**建议形态**：`<instance>/shared/` 作为内容根，以**固定名字的普通工作区**（如「团队共享」）
出现在每个成员的侧栏：

- 成员看到的就是一个工作区——同一套文件树、同一个搜索，不需要学新概念（这就是"怎么熟悉"的答案：
  不共享 home，只共享一个普通目录）；
- **默认只读**；`edit`/`manage` 的人通过「发布」动作（一个 API + 审计）写上去，而不是直接写目录；
- 共享的是**内容**，不是运行时：会话、存储、日志仍在各自 home。

**不建议 v1 做"共享可写目录"**：同一个 OS 用户下，文件权限表达不了 `read ⊂ edit ⊂ manage`，
谁覆盖了谁、谁删了谁的模板都无法审计；删除的爆炸半径是全组织。

**不建议共享 home**：home 里有 `profiles/`、`sessions/`、`storages/`，共享它等于放弃 1.2 的隔离。

> **16.2 的链接方案已被 §17 推翻**：链接既不必要也不安全。保留原文作为推演记录。

## 17. 落地（2026-12-02 拍板后执行）

### 17.1 拍板

| 项 | 决定 |
|---|---|
| 能力集 | **单能力集**，与 Desktop 一致；不切 standalone / 按角色 |
| 15+ 三方插件 | **带**（与 Desktop 开箱一致），另外给组织一个"资源阀"关掉重的那一组 |
| 共享写入 | **草稿可写 + 发布到团队区**（发布走 API + 审计） |
| 次序 | 0 spike → 1 安装根 → 2 身份 → 3 首用 → 4 共享 |

### 17.2 Spike 结果：不需要链接，官方锚点就够

原来的猜测不成立的地方就在这里：**官方解析器本来就有两级锚点**。

```
dsh-app-boot/lib/index.js:1779  resolveBundleDir(binName, packageName, installAnchor, profileDir)
  1. packageDirFromAnchor(installAnchor, name)      ← 安装根
  2. packageDirFromAnchor(join(profileDir,'package.json'), name)   ← 成员 profile
  都失败才报 "cannot resolve profile bundle … run 'dsh plugin … install'"
```

实测（一个临时 profile：只放 3 个契约文件、**没有 node_modules**，直接调
`loadProfileDirectory` 两次，只换 `installAnchor`）：

| 锚点 | 结果 |
|---|---|
| 仓库自身安装 | 9/24 mount，15 个目录插件全部 unresolved |
| Desktop 安装根（`workdsh-runtime/profiles/kaiwu`） | **24/24 mount，0 skipped** |

由此三条原"待验"全部有了结论：

1. **ESM realpath**：不涉及——依赖路径里没有链接。
2. **DSH 锚点检查**：锚点优先是**契约**（`resolveBundleDir` 注释写明），实测通过。
3. **`dsh plugin` 会不会覆盖链接**：不涉及；而且这条路本身被官方代码拒绝——
   `apps/desktop/src/local-runtime.ts:218` 对 `lstatSync(node_modules).isSymbolicLink()` 直接抛
   "此 Profile 的依赖仍链接到安装包"，理由正是"插件写入不安全"。junction 在 `lstat` 下同样
   报 symlink，所以链接方案连 Desktop 自己的闸门都过不去。

**结论：一个安装根 + 每成员一个"无依赖 profile"，每成员依赖成本 = 0 字节。**

### 17.3 已实现

| 改动 | 位置 |
|---|---|
| 组合单一来源（24 成员 + 1 desktop-only），与 Desktop 校验一致性 | `profiles/shared/composition.json`、`scripts/composition-parity.test.mjs`、`apps/web/src/composition.mjs` |
| 成员 host 用安装根启动（`loadProfileDirectory` + `runProfile`，`patchFiles: []`，写 boot 收据） | `apps/web/src/launcher.mjs` |
| supervisor 改用 launcher，revision 纳入安装根，`ready` 记录冷启动耗时 | `apps/web/src/supervisor.mjs` |
| `--installation` / `WORKDSH_WEB_INSTALLATION` | `apps/web/scripts/start.mjs` |
| `identity-local` 支持 `role` / `organizationKind` | `packages/providers/identity-local/src/index.ts` |

### 17.4 一个"装上但不在场"的坑（已修）

把 24 个 bundle 挂上后，成员 host 起来了，但其中 **5 个只是 `pending`**：

```
workdsh-experts: pending (waiting for services: workdshIdentity, workdshAccess, workdshAudit, workdshSessionAccess)
workdsh-library / workdsh-projects / workdsh-workbenches / workdsh-connectors 同理
```

原因：这些行在 Desktop 是由安装根 profile 的 `cordis.patch.yml` 提供（`workdsh-identity-local`
/ `workdsh-audit` / `workdsh-access` 三件套），而 **Web 的成员 profile 读的是自己的
`cordis.patch.yml`，从来没人投影过这些行**。已在 `organizationPatch` 里补上，
`role` 与 `organizationKind: 'team'` 一起写进身份行。

### 17.5 身份语义

- `principalId` / `organizationId` 不一致 → **仍然硬失败**（profile 被交给别人了）。
- `role` / `organizationKind` / `organizationName` 属于组织，**下次启动就生效**，不再当
  config-conflict；否则一次改角色会让该成员永远起不来。
- 这不是权限闸门（进程内成员天然是自己 home 的主人），它只决定进程"自称什么"，供治理插件读。

### 17.6 实测数字

- 单成员冷启动（24 bundles）：**24.9 s**（`ready {"ms":24994}`）；两成员并发时曾出现 ~100 s。
  故 `READY_TIMEOUT_MS` 120 s → 240 s，`adopt` 首次连接被拒改为重试。
- 完整验收：`WORKDSH_WEB_ACCEPTANCE=1 node --test apps/web/tests/acceptance.test.mjs` **1/1 通过**
  （含模型策略变更 → 两个成员 host 各自 `revision-restart`、挂起即停 host）。
- Web 单测 **89 pass / 1 skipped**，`packages/instance` 未受影响。

### 17.7 顺带修的既有 bug

`packages/tooling/scripts/official-web-clients.mjs:9` 的锚点多了一个 `../../`，解析到
`D:\AaaProjs\packages\plugins\skills\package.json`（仓库外），导致 `pack-workdsh-profile.mjs`
**整体失败**——也就是当前树里重新打包安装根是坏的。改为 `join(root,'plugins/skills/package.json')`。

## 18. 首用数据与能力集（2026-12-03 落地）

### 18.1 产品默认补丁：挪到 `profiles/shared/`，两壳共用

原来三个默认补丁放在 `apps/desktop/scripts/`，只有 Desktop 会读到。Web 的成员补丁链里没有
它们，于是"同一个人"在两端看到的默认不一致（侧栏 Git/Diff、默认预设、上下文面板的落地位置）。

现在：`profiles/shared/praxis-defaults/`（三个文件，**字节未改**，所以 Desktop 运行时的 marker
不变、不需要重装），Desktop 的 `prepare-workdsh-runtime.mjs` 与 Web 的 `organizationPatch`
读同一份。Web 侧按 Desktop 的顺序追加到每个成员 profile。

### 18.2 能力集落到 `instance.json`

组织文档新增两个字段，都由 `normalizeRoster` 白名单化：

| 字段 | 含义 |
|---|---|
| `capabilities` | `{ dshVersion, bundles[], recordedAt }`，**创建组织时**记一次：这套部署承诺了什么 |
| `disabledBundles` | 组织关掉的插件包（见 18.3） |

`/health` 新增 `capabilities`：`{ recorded, effective, switchable, ignored, drift }`。
`drift` = 创建时记录里、现在已经不运行的包；`ignored` = 请求里不可关闭的名字（写错或想删产品）。

**措辞**：这是"部署提供什么"的记录，不是"组织控制什么"。`capabilities` 记完就不再改写，
所以一旦部署缩小了组合，`drift` 会自己露出来。

### 18.3 资源阀：只关社区目录，不关产品

`SWITCHABLE_BUNDLES` = `composition.json` 的 `catalogPackages` 键（15 个）。理由：官方组件与
开物功能是产品本身；想少装就构建更小的安装根，而不是让组织把产品拆掉。

- 控制面：`GET/PUT /admin/capabilities`（仅 owner/admin）。PUT 体 `{ disabledBundles: [...] }`，
  非可关名字 → `400`，不静默忽略。
- 生效链：`instanceBundles(layout)` 过滤 → `prepareMemberInstance` 写进 profile 的 bundle 列表
  → supervisor 的 revision 也用它，所以开关一次 = 所有成员 Host 在空闲时被替换。
- 控制台新增「能力」页：列出 15 个社区插件逐个开关，并显示"运行中 N 个 / 与创建时记录是否一致"。

### 18.4 仍未做

| 项 | 说明 |
|---|---|
| 浏览器类工具 | `computer-use` / `browser-use` / `workdsh-browser-session` 在 Desktop 由 `workdsh-bundle` 的补丁插入，Web 无此行 |
| `workspace-dependencies` / `skill-office` | 依赖 `DSH_BUNDLED_PRIMARY_RUNTIME`，Web 未设置该环境变量；需要先决定 Web 的"主运行时"从哪来 |
| 共享内容根 + 发布 API | §16.4，依赖 §4 的 grant 模型 |
| `dsh plugin` 与成员自装 | Web 不传 `packageManager`，成员 host 内没有插件安装路径；一旦要给，得先想清楚它写进哪里 |

## 19. 侧栏里的身份卡与组织管理入口（2026-12-03 落地）

三处 UI 结论，都在 `packages/bundle/src/client/harness/org-admin.tsx`：

1. **组织管理进侧栏**（`sidebar.panellist`，order 40，label「组织管理」），点击在主列开 `/admin`
   的 iframe。入口是否出现由 `/admin/self`（200 / 403）决定——和面板自己用的是同一个判定，
   所以成员永远看不到一个点了会 403 的入口。**隐藏不是拒绝**，拒绝仍在门口的 `403`。
2. **身份卡进 `sidebar.footer.action`**（官方给"设置之上"预留的槽位），不再由前台往官方
   HTML 里插徽标：`apps/web/src/proxy.mjs` 的注入收敛为惰性接缝，转发的文档是 Host 自己的
   字节。
3. **同一份 UI 两端复用**：卡片是配置包里的客户端插件，Desktop 与 Web 同时拿到。

### 19.1 卡片为什么长这样

尺寸不是估的，是照抄 shell 自己的账号行（`dsh-client-ui-settings-account/src/client/AccountMenu.module.css`）：

| 事实 | 值 |
|---|---|
| 行高 / 内缩 | 44px / `padding: 6px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset))` |
| 透明内联边 | `border-inline: var(--dsh-sidebar-paint-inset) solid transparent`（与「设置」同一条左基线） |
| 圆角 / hover | `var(--dsw-radius-md)` 12px / `var(--dsw-alias-interactive-bg-hover)` |
| 复选框位 `wide` | 槽位给 `{ wide }`，`false` = 56px 轨道 |

内容**单行**：头像（首字母圆环）+ 名字 + 职权 + 「退出」按钮。职权在显示层汉化：
`owner → 所有者`、`admin → 管理员`、`member → 成员`（`instance.json` 里仍是英文，门与治理插件读的
就是它，不改存储）。「退出」是真按钮（1px `--dsw-alias-border-l3` + 8px 圆角 + hover 填充），
不是一行文字里的链接。

实测（真实浏览器，Playwright）：`x=8 w=264 h=44`，即 `footArea` 的整行；名字 52、职权 170、
按钮 214；「设置」在 y=754，零重叠；hover 填充 `rgb(235,238,242)`；亮/暗两套 token 都生效。

### 19.2 收起态（56px 轨道）不渲染，这是有意的

轨道里再加一个座位会把 `sidebar.workspaces` 挤扁：轨道按"脚部不占的那部分"分配高度，脚部多
44~66px 后该区只剩 32px，它自己的搜索图标就溢出到脚部上方，压住卡片（实测搜索按钮
`[690,726]` 与卡片 `[674,740]` 相撞）。去掉轨道座位后区域回到 98px，搜索 `[690,726]` 与脚部
`[740,794]` 各就各位——**轨道保持 shell 原样**，身份信息在展开态一列里，这也是 shell 自己
账号行的位置。

### 19.3 改这个卡片的迭代成本

安装根里 `workdsh-bundle` 换成指向 `packages/bundle` 的 junction 后：
`tsc`（4 s）→ `build-client-probe.mjs`（1 s）→ 重起前台（4 s）→ 成员 host 冷起（3~13 s 可见），
**合计 25 s 左右**，而重打包 + 重装安装根约 12 分钟。`prepare-workdsh-runtime` 重建安装根会把
junction 覆盖回真实目录，正好是回到干净状态的办法。



