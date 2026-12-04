# Web 组织模型配置：字段语义、两种提供商模式与立即生效

状态：已实现（2026-12-04）。适用面：`apps/web`（组织管理员在 `/admin` 里配置模型）。
Desktop 不受影响：桌面端仍是单用户、本地自己的密钥，走官方设置页。

术语：界面上统一叫**提供商**（策略文档里它就是 `providers` 的键，代码里叫 `route`）。
不叫"路由"。

## 1. 这次要解决的问题

1. **配置完不生效**：保存模型策略后，成员页面看不到新模型，往往要重启整个 Web 服务。
2. **密钥要分两步**：先"添加/更新"，卡片出现后才能"设置密钥"。
3. **字段说不清**：「协议」「路由名」「（用内置目录）」「baseURL 可空」四个地方无法自解释。
4. **编辑既有提供商时仍被要求重新输入密钥**；错误提示跑到页面左上角；保存失败后表单
   悄悄退出编辑态。

## 2. 字段到底是什么（术语表）

模型能力在 DSH 里是「一个提供商 + 若干模型」。组织策略写在 `<instance>/models.yml`，
再渲染成**每个成员 Host 的 loader 补丁行**（`llm-pi-ai` 的 `providers`、
`agent-default-model` 的 `{provider, model}`）。

| 界面用词 | 策略里的字段 | 含义 |
|---|---|---|
| **提供商** | `providers` 的键 | 这组模型的标识。**不是模型名，也不是展示名**。同时用于派生凭据引用 `LLM_<ID>_API_KEY`，并被默认模型引用 |
| **提供商 ID** | 同上（自定义模式下的输入框） | 新建时自己填；与内置目录重名即为「覆写内置提供商」 |
| **API 类型**（原「协议」） | `provider.api` | 该提供商的线协议：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai` |
| **baseURL** | `provider.baseURL` | 该提供商的 endpoint。留空 = 用内置目录里该提供商的 endpoint |
| **模型** | `provider.models` | 该提供商提供的模型清单。留空 = 沿用内置目录给它的模型 |
| **默认模型** | `defaultModel` | 新会话的起点：`{ provider: <提供商>, model: <模型 id> }` |
| **密钥引用** | 由 `apiKeyEnv` 或 ID 派生 | 组织凭据库里那条密钥的名字，不是密钥本身 |

### 内置目录是什么

DSH 的模型适配器 `@deepseek-ai/dsh-llm-pi-ai` 依赖 `@earendil-works/pi-ai` 的内置
provider 目录。目录里每个 provider 自带 endpoint、协议和模型清单（当前 43 个，
如 `deepseek`、`openai`、`anthropic`、`openrouter`）。

- 提供商**命中目录** ⇒ 协议/baseURL/模型都可以不填，运行时用目录值；
- 提供商**不命中目录** ⇒ 必须自带 `api` 与 `baseURL`，否则运行时直接失败：
  `llm-pi-ai: model "<id>" needs a baseURL; the installed catalog does not describe this route`。

### 三条以前会踩空的边界

1. 目录里 `amazon-bedrock`、`google-vertex`、`mistral`、`radius`、`openai-codex`
   使用的协议**不在**四个枚举里。所以**预设模式不写 `api`**，由目录决定。
   自定义模式只能写那四个协议，这是真实限制。
2. 目录里部分 provider 有**多个 endpoint**（`amazon-bedrock` 多区域、
   `cloudflare-ai-gateway`、`fireworks`、`opencode*`），部分**没有默认 endpoint**
   （`azure`、`typesafe`）。界面按"单值 / 多值 / 无"三种写法提示。
3. 校验规则「给了 baseURL 就必须给 api」已删除——它会把**预设提供商 + 覆写 baseURL**
   直接拒掉。现在按"是否命中内置目录"判断（见 §4）。

## 3. 两种提供商模式

表单顶部是分段按钮，二选一。

| | 用预设提供商 | 自定义提供商 |
|---|---|---|
| 提供商 | 下拉选择（内置目录 43 个之一） | 自己填 ID |
| API 类型 | **只读**（显示目录给这个提供商的协议） | **必选**四选一，没有"跟随目录"选项 |
| baseURL | 可选覆写；placeholder 写出目录默认值 | **必填** |
| 密钥 | 新增时**必填**；编辑时留空 = 不变 | 同左 |
| 模型 | 0–n 个（0 个 = 用目录全部模型） | 0–n 个（0 个 = 该提供商没有可用模型） |

### 自定义可以复用内置 ID —— 那是「覆写」

自定义模式填一个**已存在**的提供商 ID（例如把 `openai` 指向内部网关），语义就是
**覆写该内置提供商**：你填的 `api` / `baseURL` / `models` 覆盖目录值，没填的仍来自目录。
这是刻意的：否则「给内置提供商换协议」将无路可走（预设模式锁协议，自定义又禁内置 ID）。
卡片与表单都会标明「覆写内置」。

### 编辑是显式状态

点卡片上的「编辑」进入编辑态，并且**只有保存成功或点「取消编辑」才会离开**：

- 标题变成「正在编辑提供商：&lt;id&gt;」，提交按钮变成「保存修改」，旁边出现「取消编辑」；
- 编辑态下**提供商 ID 不可改**（它就是策略文档的键，改了等于新增另一个提供商），
  分段按钮也不可切；
- 密钥**留空 = 保持现有密钥不变**，绝不因为"要编辑"而要求重新输入；
  该提供商当前没有密钥时，字段下方直接标「未配置（可留空先保存，之后在卡片上补）」；
- 任何一次刷新都不得把「保存修改」悄悄换回「添加提供商」——编辑态是变量，不是从
  模型列表反推出来的。

### 错误提示的位置

校验错误显示在**提交按钮下方**（`#formError`），并把出错的字段描红、聚焦。
页面左上角那块红色区域只留给其它管理动作，不再承载表单校验。

## 4. 服务端校验（`PUT /admin/models`）

`packages/instance/src/models.mjs` 只做数据形状校验（协议值域、baseURL 是 http(s)、
模型条目字段类型）；"预设 / 自定义"这条产品规则由 `apps/web/src/admin.mjs` 用
内置目录快照判断：

| 情况 | 结果 |
|---|---|
| 提供商**在内置目录** | `api`、`baseURL`、`models` 均可省略 |
| 提供商**不在目录** | 必须同时给 `api`（四值之一）与 `baseURL`，否则 `400` |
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
- 保存提供商 / 默认模型后**立即轮换**陈旧 Host，不等清扫周期、不等空闲。
- 轮换时机：给 unary 请求最多 2 秒收尾，然后停进程。
- **代价（已确认接受）**：正在生成中的回答会被打断。日志记 `revision-restart`。
- 页面无需手动刷新：官方客户端连接层自带指数退避重连，重连后即落到新 Host。

密钥不属于这个范畴：凭据库每次请求现读，**换密钥不需要轮换 Host**。

## 6. 内置目录快照

前端入口进程不依赖 pi-ai（那是 Host 侧库），因此把目录导成一份快照：

- 文件：`profiles/shared/pi-ai-catalog.json`
- 生成：`node scripts/build-pi-ai-catalog.mjs [安装根]`（默认取 Desktop 构建的安装根）
- 内容：`{ generatedFrom: { package, version, dshVersion }, providers: { <id>: { apis, baseURLs, modelCount } } }`
- 漂移守卫：`scripts/pi-ai-catalog.test.mjs` 在安装根存在时比对快照与真实 pi-ai，
  不一致即失败（CI 上没有安装根时跳过），已接入 `pnpm check`（`check:catalog`）。

控制台用快照做三件事：预设下拉、baseURL placeholder、以及"这条提供商是不是内置的"判断。
服务端用同一份快照做 §4 的校验。

## 7. 验收

自动：

- `pnpm check`（含 web 测试、instance 测试、parity、catalog 漂移）
- 新增用例：
  - 有 WebSocket 连接时，陈旧 Host 仍会被轮换（`staleReplaced`）
  - 预设提供商只覆写 baseURL 可以保存；自定义提供商缺 api/baseURL 被拒；
    自定义复用内置 ID 视为覆写（admin）
  - `/admin/model-catalog` 只有管理员可读

人机（真机浏览器实测过）：

- 成员页面开着 → 控制台保存提供商 → 2.6 秒内 Host 被替换（revision 变化、端口变化），
  页面 WebSocket 自动重连、未刷新，模型已是新策略。
- 编辑既有提供商、密钥留空 → 保存成功，密钥保持不变；保存失败时编辑态保留。
