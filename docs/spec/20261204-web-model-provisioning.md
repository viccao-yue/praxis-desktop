# Web 组织模型配置：字段语义、两种路由模式与立即生效

状态：已实现（2026-12-04）。适用面：`apps/web`（组织管理员在 `/admin` 里配置模型）。
Desktop 不受影响：桌面端仍是单用户、本地自己的密钥，走官方设置页。

## 1. 这次要解决的问题

1. **配置完不生效**：保存模型策略后，成员页面看不到新模型，往往要重启整个 Web 服务。
2. **密钥要分两步**：先"添加/更新路由"，卡片出现后才能"设置密钥"。
3. **字段说不清**：「协议」「路由名」「（用内置目录）」「baseURL 可空」四个地方无法自解释。

## 2. 字段到底是什么（术语表）

模型能力在 DSH 里是「一个 provider 路由 + 若干模型」。组织策略写在
`<instance>/models.yml`，再渲染成**每个成员 Host 的 loader 补丁行**
（`llm-pi-ai` 的 `providers`、`agent-default-model` 的 `{provider, model}`）。

| 界面用词 | 策略里的字段 | 含义 |
|---|---|---|
| **Provider ID**（路由名） | `providers` 的键 | 这组模型的标识。**不是模型名，也不是展示名**。同时用于派生凭据引用 `LLM_<ID>_API_KEY`，并被默认模型行引用 |
| **API 类型**（原「协议」） | `provider.api` | 该路由的线协议。可为：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai` |
| **baseURL** | `provider.baseURL` | 该路由的 endpoint。留空 = 用内置目录里该路由的 endpoint |
| **模型** | `provider.models` | 该路由提供的模型清单。留空 = 沿用内置目录给这个路由的模型 |
| **默认模型** | `defaultModel` | 新会话的起点：`{ provider: <Provider ID>, model: <模型 id> }` |
| **密钥引用** | 由 `apiKeyEnv` 或 ID 派生 | 组织凭据库里那条密钥的名字，不是密钥本身 |

### 内置目录是什么

DSH 的模型适配器 `@deepseek-ai/dsh-llm-pi-ai` 依赖 `@earendil-works/pi-ai` 的
内置 provider 目录。目录里每个 provider 自带 endpoint、协议和模型清单
（当前 43 个，如 `deepseek`、`openai`、`anthropic`、`openrouter`…）。

因此：

- Provider ID **命中目录** ⇒ 协议/baseURL/模型都可以不填，运行时会用目录里的值；
- Provider ID **不命中目录** ⇒ 该路由必须自带 `api` 与 `baseURL`，否则运行时直接失败：
  `llm-pi-ai: model "<id>" needs a baseURL; the installed catalog does not describe this route`。

### 三条以前会踩空的边界

1. 目录里 `amazon-bedrock`、`google-vertex`、`mistral`、`radius`、`openai-codex`
   使用的协议**不在**上面四个枚举里。所以**预设模式不写 `api`**，由目录决定。
   自定义模式只能写那四个协议，这是真实限制。
2. 目录里部分 provider 有**多个 endpoint**（`amazon-bedrock` 多区域、
   `cloudflare-ai-gateway`、`fireworks`、`opencode*`），部分**没有默认 endpoint**
   （`azure`、`typesafe`）。界面按"单值 / 多值 / 无"三种写法提示。
3. 以前的校验规则「给了 baseURL 就必须给 api」会把**预设厂 + 覆写 baseURL** 直接拒掉。
   该规则改为按"是否命中内置目录"判断（见 §4）。

## 3. 两种路由模式

表单顶部是分段按钮，二选一。

| | 用预设路由 | 自定义路由 |
|---|---|---|
| Provider ID | 下拉选择（内置目录 43 个之一） | 自己填 |
| API 类型 | **只读**（显示目录给这个路由的协议） | **必选**四选一，没有"跟随目录"选项 |
| baseURL | 可选覆写；placeholder 写出目录默认值 | **必填** |
| 密钥 | **必填**（新增时） | **必填**（新增时） |
| 模型 | 0–n 个（0 个 = 用目录全部模型） | 0–n 个（0 个 = 该路由没有可用模型） |

### 自定义模式可以复用内置 ID —— 那是「覆写」

自定义模式填一个**已存在**的 Provider ID（例如把 `openai` 指向内部网关），
语义就是**覆写该内置路由**：你填的 `api` / `baseURL` / `models` 覆盖目录值，
没填的字段仍来自目录。这是刻意的：否则「给内置厂换协议」将无路可走
（预设模式锁协议，自定义又禁内置 ID）。

界面在识别到这种情况时提示「这是内置路由的覆写」。

### 编辑已有路由

表单是"新增或更新"：Provider ID 已存在时即为更新。

- 密钥留空 = **保持现有密钥不变**（不会因为改 baseURL 而逼你重输）；
- 新增路由时密钥必填。

## 4. 服务端校验（`PUT /admin/models`）

`packages/instance/src/models.mjs` 只做数据形状校验（协议值域、baseURL 是 http(s)、
模型条目字段类型）；"预设 / 自定义"这条产品规则由 `apps/web/src/admin.mjs` 用
内置目录快照判断：

| 情况 | 结果 |
|---|---|
| 路由**在内置目录** | `api`、`baseURL`、`models` 均可省略 |
| 路由**不在目录** | 必须同时给 `api`（四值之一）与 `baseURL`，否则 `400` |
| `api` 出现但不在四值内 | `400`（目录专有协议不能手写） |
| `defaultModel.provider` 不存在 | `400` |
| 模型条目缺 `id` | `400` |

## 5. 立即生效（这次的真 bug）

保存策略 → `writeModelPolicy` → `supervisor.invalidate()` 标记全部成员 Host 陈旧。
**但换 Host 的条件是"没有任何请求在用"**，而成员页面那条 WebSocket 升级一直持有一个
请求租约（申请 → 连接关闭才释放）。结果是：**只要页面开着，陈旧 Host 永远不会被
替换**，每 60 秒的清扫都会跳过它 → 只有重启 Web 服务才生效。

修正：

- 租约分两类：**unary 请求**（阻塞轮换）与 **stream 连接**（不阻塞轮换）。
- 保存模型策略 / 默认模型后**立即轮换**陈旧 Host，不等清扫周期、不等空闲。
- 轮换时机：给 unary 请求最多 2 秒收尾，然后停进程。
- **代价（已确认接受）**：正在生成中的回答会被打断。日志记 `revision-restart`。
- 页面无需手动刷新：官方客户端连接层自带指数退避重连，重连后即落到新 Host。

密钥不属于这个范畴：凭据库每次请求现读，**轮换密钥不需要轮换 Host**。

## 6. 内置目录快照

前端入口进程不依赖 pi-ai（那是 Host 侧库），因此把目录导成一份快照：

- 文件：`profiles/shared/pi-ai-catalog.json`
- 生成：`node scripts/build-pi-ai-catalog.mjs [安装根]`（默认取 Desktop 构建的安装根）
- 内容：`{ generatedFrom: { package, version, dshVersion }, providers: { <id>: { apis, baseURLs, modelCount } } }`
- 漂移守卫：`scripts/pi-ai-catalog.test.mjs` 在安装根存在时比对快照与真实 pi-ai，
  不一致即失败（CI 上没有安装根时跳过）。

控制台用快照做三件事：预设下拉、baseURL placeholder、以及"这条路由是不是内置的"判断。
服务端用同一份快照做 §4 的校验。

## 7. 验收

自动：

- `pnpm check`（含 web 测试、instance 测试、parity、catalog 漂移）
- 新增用例：
  - 有 WebSocket 连接时，陈旧 Host 仍会被轮换（supervisor）
  - 预设路由只覆写 baseURL 可以保存；自定义路由缺 api/baseURL 被拒；
    自定义复用内置 ID 视为覆写（admin）
  - 凭据库写入后不需要轮换 Host（admin）

人机：

- 打开成员页面 → 在另一标签页用 owner 进 `/admin` → 新增一条带密钥的预设路由
  → **不刷新成员页面**，模型选择器里应出现新模型并可选中。
- 取消勾选/更正密钥后，正在生成的回答会被中断一次，页面自行重连。
