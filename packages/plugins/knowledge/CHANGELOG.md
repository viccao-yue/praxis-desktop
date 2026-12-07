# Changelog

## 0.2.0-alpha.57（2026-11-23）— 治理探测竞态修复：inject 惰性桥补位 governed

- **问题**：团队版首启时治理服务（尤其 `workdshAccess` 的存储域建表）可能晚于本插件 `[Service.init]` 的 `ctx.reflect.get` 一次性探测，三服务不齐即误判 single-user（客户服务器实测启动日志 `single-user (missing: workdshAccess)`；固定 local-owner、无逐账号授权审计、MCP 免 Bearer）。旧 30s 轮询仅提示重启，且重启后装配顺序不变，无法自愈。
- **修复**（OCR 桥同款双通道，先例：`workdsh-knowledge-ocr-bridge`）：
  - [index.ts](src/index.ts) 新增非等待子插件 `workdsh-knowledge-governance-bridge`：`inject: ['workdshIdentity','workdshAccess','workdshAudit','workdshKnowledge']`，治理服务真实就绪即 `apply` 调 `attachGovernance` 补位切 governed（幂等只升不降）；单人版无治理栈时该 scope 永远 pending 且不阻塞主 fiber（与 OCR 桥同一安全模式）。
  - [knowledge-manager.ts](src/services/knowledge-manager.ts) 新增 `attachGovernance`：以 `GovernedAdapter` 原位覆盖早到的 single-user fallback 并输出 console 诊断（ctx.logger 不落 journal）；init 的 reflect 探测保留为通道一。
  - [mcp/index.ts](src/mcp/index.ts)：注册期不再固化 governance adapter 与 audit 快照——mode 与 audit 逐请求实时解析，治理桥晚到切 governed 后新请求立即走 ADR-0039 账号级 Bearer；注册期 fail-loud 检查仅在装配时已判 governed 时执行。
- **验证**：typecheck 通过；团队服务器（10.10.1.61）换装重启后 journal 应出现 `workdsh-knowledge-governance-bridge`/`governance mode` 日志且不再 missing workdshAccess；页面验证知识库出现账号级 MCP 令牌（结果见 STATUS，未验证项单独登记）。

## 0.2.0-alpha.56（2026-11-19）— peer 放宽为任意版本（用户指令）

- **用户指令**：「将知识库版本也改成与公文，ocr一样任意版本均可，并打包一个新的版本」。公文生成（official-writing）与 ocr 的 peerDependencies 均为 `"*"`，在 DSH 0.2.2-rc.5 宿主上不触发兼容性报错；knowledge 原为 `^0.1.7-alpha.1` 严格范围被拒载。
- **改动**：`package.json` 的 22 个 `@deepseek-ai/*` peer 与 `react` peer 全部改为 `"*"`（与 official-writing/ocr 一致）；`peerDependenciesMeta`（dsh-fs optional）与 devDependencies 精确锁定（构建仍用 0.1.7-alpha.1）不变。
- **注意**：`*` 只是解除宿主版本检查，不等于验证过 0.2.2-rc.5 兼容；接口差异仍会以运行时异常暴露。基线升级（探针验证 + 收紧 peer）保留为后续任务。

## 0.2.0-alpha.55（2026-11-19）— 关闭上传结果后不再退回进度条（用户反馈）

- **用户反馈**：上传文件夹后显示「已上传 6 份文档，入库任务已排队。」，点 × 关闭后却退回「6/6 份 · 100% · 正在上传「…」」的进度条，需要修复。
- **根因**：α.54 的 `dismissUploadResult` 只清 `result`、保留 `busy` 会话；而进度条的渲染条件是「有会话且 `result === undefined`」，于是关闭结果摘要后会话被当成「进行中」重新显示。alpha.54 之前 `result` 永不清除，问题被掩盖。
- **修复**（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）：①进度条条件加上 `uploadSession.busy`，只有真正上传中才显示；②`dismissUploadResult` 在非 busy 时直接收起整段会话（busy 属异常路径时才保留进度），切走再切回也不会复活。

## 0.2.0-alpha.54（2026-11-18）— 知识库提示语可手动关闭（用户指令）

- **用户反馈**：上传失败后的汇总提示「已上传 6 份文档，入库任务已排队。1 份未上传：…（文件格式不在知识库准入白名单内。）」与创建后的「已创建知识库「xxx」。」一直显示无法去除；要求知识库（团队版与单人版）的所有报错/提示都能点 × 关闭。
- **实现**：新增 [`components/Notice.tsx`](src/client/components/Notice.tsx) 可关闭提示条（`role` 按 `tone` 自动取 `alert`/`status`，右侧 × 带 `aria-label="关闭提示"`）；`KnowledgePanel`、`GrantPanel`、`KnowledgeSettingsSection` 内所有 `.wd-kb-ok`/`.wd-kb-error` 提示与成员目录不可用提示统一替换为该组件，点击即清空对应状态。
- **上传结果**：结果摘要存于模块级会话，新增 `dismissUploadResult(kbId)` 只清当前库的 `result`、保留进行中进度，切走再切回也不再显示。
- **样式**（[styles.ts](src/client/styles.ts)）：`.wd-kb-notice` 采用 flex 让长文案换行、× 固定右侧；配色沿用既有成功/失败底色，未引入新视觉语言。
- **测试**：typecheck 通过；单测 130/130（客户端为浏览器 bundle，未纳入 node 单测，本轮未做浏览器视觉回归）。
- 两种形态共用同一客户端组件，团队版与单人版同时生效。

## 0.2.0-alpha.53（2026-11-18）— 单人版回环 Host 端点替换内网 IPv4 + 删除单人版提示语（用户反馈）

- **用户反馈**：①端点仍显示 `127.0.0.1`——面板请求经 HTTP 直访 `Host: 127.0.0.1:<port>`，命中 `mcpEndpointFrom` 第②级（原样使用 Host），α.52 只改了第③级（`dsh.internal` 桥接分支）；②四条单人版提示语应删除。
- **端点替换**（[remote/index.ts](src/remote/index.ts)）：第②级新增单人版分支——`singleUserMode(ctx) && isLoopbackHost(host)`（localhost / 127.* / [::1]）时主机部分替换为 `lanAddress()` 内网 IPv4、端口从 Host 保留（`hostPortSuffix`）；无内网网卡时保持回环原样。团队版 Host 为真实域名/非回环地址，走第①级或第②级原路径，**不受影响**。
- **面板文案**（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）：单人版块删除「鉴权：单人版无需令牌：端点默认显示本机内网 IPv4……需将 web server 绑定 0.0.0.0……」整行，只保留端点（可复制）+ 可用工具。
- **测试**：kb-single-user 端点断言为端口匹配正则，兼容本次改动；全套结果见 STATUS。

## 0.2.0-alpha.52（2026-11-18）— 单人版端点显示内网 IPv4（用户定案，面向内网调用）

- **用户定案**：单人版知识库/OCR 的 MCP 端点用内网 IP 方便内网调用，而不是 `http://127.0.0.1`；只改单人版，不动团队版。
- **实现**（[remote/index.ts](src/remote/index.ts)）：`mcpEndpointFrom` 第③级（Host 为 `dsh.internal` 的桌面 IPC 桥接分支，**团队版永远走不到**——nginx 写真实 Host 命中第①级）主机部分改取本机内网 IPv4（`lanAddress()`：`os.networkInterfaces()` 第一个非回环 IPv4，跳过链路本地 169.254.*，无内网网卡回 127.0.0.1），端口仍取官方 `webServer.port`。
- **前提提示**（面板文案同步）：端点显示内网 IP 不代表可调通——内网调用还需 web server 绑定 `0.0.0.0`（官方 `Config.host` 默认 `127.0.0.1`，`dsh web` CLI 拒绝 0.0.0.0，绑定全部接口是组合层配置）。
- **测试**：kb-single-user 端点断言改为端口匹配（主机部分内网 IP 或回环均可）；全套 130/130。

## 0.2.0-alpha.51（2026-11-18）— 单人版 MCP 免令牌（用户定案）

- **报障**：单人版安装后插件整体激活失败——`1 entry did not activate workdsh-knowledge`，`knowledge/mcp-identity-unsupported`（注册期要求身份提供方有 `authenticate`，单人版 identity-local 没有），连带 `domain 'workdsh_knowledge_bases' is closed` → `kb-search-failed`。
- **用户定案**：单人版 MCP 免令牌验证，令牌等相关信息去除；不影响团队版。
- **MCP 端点**（[mcp/index.ts](src/mcp/index.ts)）：`registerKnowledgeMcpEndpoint` 按 `governance.mode` 分支——`single-user`（治理栈缺席）不再抛 `mcp-identity-unsupported`，免 Bearer 直接以固定本地 actor（`governance.resolveActor`）执行，鉴权事件经 `auditMcpAuth` 落本地日志；`governed`（团队版）保持 ADR-0039 账号级 Bearer 与注册期 fail-loud，**代码路径不变**。
- **令牌端点**（remote）：`mcp.token.status` 单人版回 `applicable:false + mode:'single-user'` +「无需令牌」诊断与端点；`rotate`/`revoke` 明确拒绝（`KB_MCP_TOKEN_FAILED`「无需生成令牌/无需吊销」）；`reveal` 只回端点。
- **面板**（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）：`McpTokenSection` 单人版分支只展示端点（可复制）+ 工具面 +「单人版无需令牌」说明，Token/生成/吊销 UI 全部去除。
- **测试**：kb-single-user 两个 MCP 用例重写（免令牌直连六工具 + 令牌端点拒绝）；旧「单人 + 令牌提供方」用例随定案移除（governed 令牌流由 kb-mcp/kb-client 覆盖）。

## 0.2.0-alpha.50（2026-11-18）— 单人版 MCP 端点推导：`dsh.internal` 不可路由 → 回环真实地址

- **问题**：单人版（桌面）页面显示的 MCP 端点是 `http://dsh.internal/knowledge/mcp`，而外部 MCP 客户端实际可调用的是 `http://127.0.0.1:<port>/knowledge/mcp`（端口可为 OS 分配）。
- **根因**：桌面壳经 IPC 桥接页面请求时，request.url 与 Host 头都是桥接虚构的 `dsh.internal`；alpha.48 的推导在该场景下原样返回了这个不可路由地址。
- **修法**（[remote/index.ts](src/remote/index.ts) `mcpEndpointFrom` 增加三级推导）：① 反代透传头 `X-Forwarded-Proto` + `Host`（团队版 nginx，行为不变）；② 直连请求的 `Host` 头；③ Host 为 `dsh.internal` 时用官方 `webServer.port`（`ctx.reflect.get('webServer', false)` 可选读取，官方文档确认 `port` 含 OS 分配端口）拼 `http://127.0.0.1:<port>`，webServer 缺席再退回请求自身 origin。
- 团队版不受影响：nginx 写真实 Host，走 ①。
- 验证：typecheck 通过；单测 130/130。打包 tarball 交付 `C:\Users\PC\Desktop\dsh`（另一主机安装，未实机测试）。

## 0.2.0-alpha.49（2026-11-18）— 修复「重新生成 Token」必失败 + 补齐吊销端点（线上实测）

- **报障根因**：`mcpTokenRotate()` 直读 `ctx.authorization.begin()`，而 knowledge remote 作用域的 `inject` 未声明 `authorization` → Cordis 不解析 → 属性恒 `undefined` → 每次生成都落到 catch 里的泛化「令牌生成失败」。这与 alpha.48 的 status 报障是同一类错误（属性读未声明服务）。
- **修法**：改用 `ctx.reflect.get('authorization', false)` 可选读取，缺失时抛明确文案「宿主的授权服务不可用，无法生成令牌」。**不写进 inject**：inject 是硬依赖，测试 harness 未提供该服务时整条管理路由起不来（实测 6 个用例在 `bootRemote` 失败）。
- **补齐 `mcp.token.revoke`**：ADR-0039 已规定、ocr 侧已实现，knowledge 侧遗漏。新增端点（29→30）、客户端方法、设置页「吊销 Token」按钮；吊销只删本人条目，他人令牌不受影响。
- 样式：生成/吊销按钮改为 `.wd-kb-mcp-actions` 容器，`:hover` 补充 `:not(:disabled)`。
- 验证：typecheck 通过；单测 **130/130**；线上 10.10.1.61 实测见 STATUS 一百七十四。

## 0.2.0-alpha.48（2026-11-18）— 修复「当前身份提供方不支持账号级令牌状态查询」+ 支持复制既有 Token

- **报障根因**：`src/remote/index.ts` 的 `mcpTokenStatus()` 直读 `ctx.workdshIdentity`，而该 remote 作用域的 `inject` 只有 `connection`/`workdshKnowledge`/`credentials`。Cordis 只解析已声明服务，未声明的属性读取恒为 `undefined`，于是判定「提供方缺能力」并回 `applicable:false`——而生成令牌走已声明的 `ctx.authorization`，所以出现「能生成、不能查状态」的矛盾。改为 `ctx.reflect.get('workdshIdentity', false)`（与 `src/mcp/index.ts` 的既有写法一致）。注：当时以为 rotate 走「已声明的 `ctx.authorization`」故未同步修，实为同样未声明——见 alpha.49。
- **支持复制既有 Token**（用户定案，见 ADR-0039 修订）：记录内除 sha256 外另存 AES-256-GCM 密文副本；新增 `mcp.token.reveal`（29 个端点），只解本人条目、只在当次响应出现，状态端点仅回哈希指纹与 `copyable`。
- **端点推导修正**：`mcpEndpointFrom` 改用反向代理的 `X-Forwarded-Proto` + `Host`，不再把桥接虚构的 `dsh.internal` 当成可调用地址（用户 2026-11-18 提问）。
- 设置页 `McpTokenSection`：指纹行新增「复制 Token」按钮（仅 `copyable` 时），文案改为「可随时再次复制」；旧版条目（无密文）提示重新生成。
- 验证：typecheck 通过；单测全绿（kb-single-user 新增 `mcp.token.reveal` 与 `copyable` 断言，端点计数 28→29）。

## 0.2.0-alpha.47（2026-11-18）— ADR-0039 账号级 MCP 令牌：删除服务主体与固定 Token，token 即账号身份（用户定案）

- **破坏性变更**：`svc-ocr-mcp` 服务主体彻底删除（v1 令牌 payload 不再识别、无迁移）；knowledge 单人模式固定 Token 路径删除；旧共享令牌升级后 401 为预期行为。见 [ADR-0039](../../docs/adr/0039-account-scoped-mcp-tokens.md)。
- `/knowledge/mcp` 全模式统一账号级 Bearer 鉴权：`registerSingleUserMcpEndpoint` 与 `src/mcp-token.ts` 删除（该文件已不存在），provider 缺 `authenticate` 时注册响亮失败（`mcp-identity-unsupported`）。
- remote：`mcp.token.reveal` 删除（明文不可恢复，端点 29→28）；`mcp.token.rotate` 经官方 flow 一次性回明文；新增 `mcp.token.status`（能力探测，不适用时回结构化 diagnostic）；contracts/错误码镜像新增 `KB_MCP_TOKEN_FAILED`。
- 设置页 `McpTokenSection` 全模式渲染（ADR-0039）：「对外 MCP 接入（我的账号）」、生成/重新生成 → 明文自动复制（仅此一次）、指纹 + 创建时间展示、无 reveal 按钮。
- 验证：typecheck 通过；单测 **130/130**（kb-mcp cross-org/cross-kind 重写为 v2 语义；kb-single-user 测试3 修复 credentials 桩缺失的 record 更新通知——官方 flow commit 校验依赖它）。

## 0.2.0-alpha.46（2026-11-18）— 纯标题文档不再被判为空解析（真实 OCR 图片入库暴雷）

- **问题**：OCR 识别一张只有一行标题的图片，结果为 `## 开物 文字识别测试`；经 `ocr_ingest` 入库后文档状态 `failed`、0 块，原因为 `KB_PARSE_FAILED「解析产物为空：未切分出任何块」`。
- **根因**：[chunker.ts](src/services/chunker.ts) 把所有 heading 块只写进 `breadcrumb`（`contextHeader`）而从不产出正文段；整篇只有标题时 `segments` 为空 → `validateChunkQuality` 规则 1 判定空解析。授权与 OCR 链路本身正常（同图 `ocr_result` 能返回文本）。
- **修复**：`chunkMarkdown` 在「有块但零段」时把扫描到的整个块区间回溯为唯一一段（`contextHeader` 留空，因为此时标题就是正文）。含标题的正常文档路径完全不变。
- 验证：单测 **128/128**（新增 [kb-chunking.test.mjs](tests/kb-chunking.test.mjs)「标题-only 文档仍产出一块且校验不报空解析」）；团队服务器用真实图片复测，`ocr-real-text2.png.md` 入库 `ready` / 1 chunk，`ocr-real-text.png.md` 重试同样成功。

## 0.2.0-alpha.45（2026-11-17）— 修复团队版 MCP 设置复制按钮在 HTTP 下无效（用户报障）

- 根因：`McpTokenSection` 的 `writeClipboard` 只在 `navigator.clipboard` **缺失**时回退；内网 HTTP（非安全上下文）下它可能存在但 `writeText` 被拒，异常未捕获，复制按钮静默失败。
- 修复：[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx) `writeClipboard` 改为优先异步 API、失败回退隐藏 `textarea` + `document.execCommand('copy')`，失败时抛出可读错误由页面提示（端点、Token 两个复制入口共用）。
- 验证：typecheck 通过；单测 127/127；`dist/client.browser.js` 含 `execCommand` 回退；打包部署 10.10.1.61 后服务 active、`/auth/login` 200。

## 0.2.0-alpha.44（2026-11-17）— 来源编号轮次级全局化，正文 [n] 与信息来源框同号（用户指令）

- **问题**：正文 [n] 按每次调用回执的 per-call 编号，客户端来源框合并去重后按出现顺序重排——一轮多次检索/问答时两边编号错位。
- **编号权威下沉 Host 侧单点**：新增轮次级 `CitationRegistry`（[citation-registry.ts](src/tools/citation-registry.ts)），监听官方 `agent/inbox/claimed`（dsh-agent runtime-types :277，载荷含 `turn`，agent-loop 每轮领取用户消息时派发；`declare module` 并入 `ctx.on`，disposer 由 `ctx.effect` 拥有）按轮重置；同一轮内多次 kb_search/kb_ask 连续编号，同一 chunk 复用同号。事件未达时惰性建状态退化为会话内单调（正文与来源框仍一致）。
- **三方同源**：`PresentCitation` 新增 `index`；kb_search/kb_ask render 的 `[n]`、`presentationMeta.sources[].index`（原为按位置重编）与 `assembleAnswer` 的 context [n]（经 `KnowledgeManager.ask` 可选 `numbering` 注入，[knowledge-manager.ts](src/services/knowledge-manager.ts)、[qa.ts](src/services/qa.ts)）全部取注册表编号；`presentationMeta` 新增 `numbering: 'turn'` 标记。
- **客户端不重排**：`collectTurnSources` 对带 `turn` 标记的结果只按 chunk 去重、按 index 排序；历史 meta（无标记）保持原重排路径，旧会话回放兼容（[KnowledgeTurnSources.tsx](src/client/KnowledgeTurnSources.tsx)）。
- **注入纪律与工具描述同步**：编号为本轮全局编号、正文必须取返回 index（[context-injection.ts](src/runtime/context-injection.ts)）。对外 MCP 端点无 Harness 会话概念，`presentCitations` 不传 numbering，保持 per-call 编号。
- 验证：typecheck 通过；单测 **127/127**（新增 [kb-citation-registry.test.mjs](tests/kb-citation-registry.test.mjs) 5 项：连续编号、chunk 复用、重置、重复事件、上限淘汰；kb-tools 集成断言改为编号唯一 + render/meta/citation 三方同号）。**未执行**：预览 Profile 人工验证（`agent/inbox/claimed` 事件到插件 ctx 的运行时可达性与跨轮重置）——下一步。

## 0.2.0-alpha.43（2026-11-11）— 库摘要携带元数据键切片（OCR 入库配对改造）

- `KnowledgeBaseSummary` 契约新增可选 `metadataRequired`/`metadataKeys`；`summarizeBases` 从库规则投影，供 OCR「入库到知识库」选库弹窗在选中库旁渲染必填/选填填写项（[knowledge-manager.ts](src/services/knowledge-manager.ts)、[contracts/knowledge.ts](../../../contracts/src/knowledge.ts)）。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付；与 ocr alpha.15 同批部署 10.10.1.61（备份 kb-a43-*）：active、8518 200、knowledge-ocr bridge attach 正常。

## 0.2.0-alpha.42（2026-11-11）— 弹窗键列表只跟入库规则一致（用户报障）

- 根因：弹窗键列表 = 规则键 ∪ 历史文档携带键，文档键不随规则删除消失，导致删键后弹窗仍出现旧键。拆分两个键列表：弹窗/上传只取规则键（`ruleMetadataAllKeys`，顺序同规则单框）；过滤行保留规则键 ∪ 文档携带键（历史键仍可过滤旧文档）（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付 `C:\Users\PC\Desktop\dsh\workdsh-plugin-knowledge-0.2.0-alpha.42.tgz`；10.10.1.61 部署（备份 kb-a42-*）：active、8518 200、journal 无激活错误。

## 0.2.0-alpha.41（2026-11-11）— 弹窗元数据键随规则实时刷新（用户报障）

- 根因：DocumentsTab 只在挂载时拉取一次入库规则，规则页修改键后弹窗/按钮/过滤行仍用旧键。抽 `refreshRule`（useCallback）在四处刷新：挂载、点「填写元数据」（刷新后再开弹窗）、点「刷新」、上传前（必填守卫与携带键均用最新值）（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付 `C:\Users\PC\Desktop\dsh\workdsh-plugin-knowledge-0.2.0-alpha.41.tgz`；10.10.1.61 部署（备份 kb-a41-*）：active、8518 200、journal 无激活错误。

## 0.2.0-alpha.40（2026-11-11）— 填写元数据按钮移入按钮行（用户指令）

- 「填写元数据」按钮从过滤行移到按钮行「从资料库登记」旁边，与上传/登记按钮同排；仅当规则开启元数据键（metadataKeys 或 metadataRequired 非空）时显示（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）。过滤行只剩过滤控件；清理无用的 `.wd-kb-meta-fill` / `.wd-kb-warning` 样式（[styles.ts](src/client/styles.ts)）。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付 `C:\Users\PC\Desktop\dsh\workdsh-plugin-knowledge-0.2.0-alpha.40.tgz`；10.10.1.61 部署（备份 kb-a40-*）：active、8518 200、journal 无激活错误。

## 0.2.0-alpha.39（2026-11-11）— 过滤行单行对齐 + 元数据键单框（用户指令）

- **过滤行不换行**：`.wd-kb-meta` 改 `flex-wrap:nowrap`（去 640px 上限），过滤时「填写元数据 / 清除过滤」按钮与键/值控件保持同一水平线；输入框收窄（150px，最小 90px）+ 键下拉 max-width 170px 防溢出（[styles.ts](src/client/styles.ts)）。
- **元数据键单框**：入库规则合并「元数据键 / 必填元数据键」为一个填空——键名后紧跟 `*` 表示必填（如 `department* month`），其余选填；保存时解析派生 `metadataKeys`/`metadataRequired`，回填时 keys 在前、存量必填键补尾；存量规则不丢键（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付 `C:\Users\PC\Desktop\dsh\workdsh-plugin-knowledge-0.2.0-alpha.39.tgz`；10.10.1.61 部署（备份 kb-a39-*）：active、8518 200、journal 无激活错误。

## 0.2.0-alpha.38（2026-11-11）— 元数据持久化修复 + 选填语义 + 填写弹窗（用户指令）

- **持久化修复（过滤失败/列表不显示的根因）**：library 在场时页面上传走 `uploadBytes` → `persistImported`，该路径构造文档记录时没带 metadata（attach/standalone 路径带了）——团队服务器装了 library，元数据全部丢失。`persistImported` 增加 metadata 参数并写入记录（[knowledge-manager.ts](src/services/knowledge-manager.ts)）。
- **元数据选填语义（contracts v6 增量）**：`IngestRule.metadataKeys`（全部定义键，默认选填）新增；`metadataRequired` 收敛为其必填子集。规则页拆成「元数据键」与「必填元数据键」两字段；`kb_create` 工具加 `metadata_keys` 参数；Remote `pageRuleToInput` 透传。存量规则缺省按 `metadataRequired` 兜底。
- **填写改弹窗**：上传区不再内联逐键输入；过滤行与「填写元数据」按钮同一水平线（按钮右端）。弹窗（复用 `.wd-kb-modal` 体系）集中展示全部键，带「必填/选填」徽标，值即输即存；删除「以上元数据键全部必填，未填写前不能开始上传」提示，必填缺失改为点击上传时报错并指引弹窗。选填键留空即不携带。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付 `C:\Users\PC\Desktop\dsh\workdsh-plugin-knowledge-0.2.0-alpha.38.tgz`；10.10.1.61 部署（备份 kb-a38-*）：active、8518 200、journal 无激活错误。

## 0.2.0-alpha.37（2026-11-11）— 元数据输入白屏修复 + 样式适配 + 过滤交互（用户指令）

- **白屏修复**：必填元数据输入在 React 批处理渲染时 updater 回调内读 `event.currentTarget.value`——事件派发已结束 `currentTarget` 为 null，`null.value` 抛 TypeError 致组件树卸载（知识库模块整体白屏）。改为事件处理器内先取值再进 updater（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）。
- **样式适配**：`.wd-kb-meta`（元数据输入行/过滤行）补正式令牌化样式（`--dsw-alias-*`，与 `.wd-kb-field` 同语言）；文档行元数据标签改为 `wd-kb-meta-tag` chip（与状态徽标同语言，截断 + title 悬浮）；移除内联 style（[styles.ts](src/client/styles.ts)）。
- **过滤交互**：键为「（不过滤）」时不显示「值包含」输入，仅选择具体键后才出现。
- **文案**：入库规则「命名规则」说明去掉硬编码示例（`^.+10月工作小结\.docx$`），仅保留语义说明。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付 `C:\Users\PC\Desktop\dsh\workdsh-plugin-knowledge-0.2.0-alpha.37.tgz`；10.10.1.61 部署（备份 kb-a37-*）：active、8518 200、journal 无激活错误。

## 0.2.0-alpha.36（2026-11-11）— 元数据四项增强：UI 移位 / 列表展示 / 元数据检索 / 元数据过滤（用户指令）

- UI（[KnowledgePanel.tsx](src/client/KnowledgePanel.tsx)）：① 上传区的必填元数据输入块移出 `.wd-kb-form` 按钮行，独立 `.wd-kb-meta` 区块置于按钮行下方——不再影响「全部状态/刷新/上传文档/上传文件夹/从资料库登记」按钮样式；② 文档列表每行状态后显示该文档的元数据标签（`键: 值`，截断显示 + title 悬浮完整值）；④ 新增元数据过滤行：键下拉（必填键 ∪ 全库文档元数据键）+「值包含」子串过滤 + 清除按钮 + `匹配 n/总数` 计数，客户端内存过滤（零契约变更）。
- 检索元数据化（[retrieval.ts](src/services/retrieval.ts)）：③ `KbQuery.metadata`（contracts 新字段）作为候选门——BM25 腿与向量腿 readyDocs 均按「全键精确匹配」过滤；另增 metadataTextRanking（任一元数据值含检索词的 ready 文档 → 文档级排名按 RRF 并入），正文不含关键词但标签命中的文档也能检索到；BM25-only 路径以同款 1/(K+pos+1) 并入。`kb_search` 工具与页面 Remote `search` 双通道透传 metadata。
- 持久化（[domain.ts](src/storage/domain.ts)）：`kbDocumentRecordSchema` 增加 `metadata`（`z.record(z.string(), bounded)` optional）；登记两条路径（attach 与 hostPath/bytes）与 `documentDto` 下发同步。
- 验证：typecheck 通过；单测 **122/122**；build+pack 交付 `C:\Users\PC\Desktop\dsh\workdsh-plugin-knowledge-0.2.0-alpha.36.tgz`；10.10.1.61 部署（备份 kb-a36-*）：active、8518 200、journal 无激活错误。

## 0.2.0-alpha.35（2026-11-11）— 必填元数据页面上传补齐 + 规则字段说明（用户报障）

- 修复：页面直传 `documents.upload` 从不携带 metadata → 启用必填元数据的库每笔 UI 上传必拒 KB_METADATA_MISSING。Remote 接收并校验 metadata；上传区在规则要求时逐键输入（本批文件共用一组值），缺键禁止上传并提示所需键。
- RuleTab 为命名规则（正则整串匹配示例）与必填元数据键（语义与报错码）加产品内说明。

## 0.2.0-alpha.34（2026-11-11）— 上传进度跨页存续 + 文档名展示截断（用户指令）

- 上传进度与结果摘要移入模块级会话单例（`useSyncExternalStore`）：切到其他模块再切回，进度条/结果摘要恢复；串行上传继续执行；会话绑定 kbId。无第二状态真源。
- `displayDocumentName`：>32 字符截断显示（完整名 title 悬浮；服务端登记名不变），按钮不再被挤出边框。

## 0.2.0-alpha.33（2026-11-09）— 解析中点「分块预览」改为进度提示（用户指令）

- `previewDocument` 对非终态（pending/parsing/indexing）文档不再走分块路径——此前解析中预览会误报「解析产物为空：未切分出任何块（纯图片 PDF 请先经 OCR）」。改为：parsing 的 PDF 显示「该 PDF 疑似纯图片扫描件，正在自动 OCR 识别，识别完成后即可分块预览」，其他状态显示当前进度。
- 附 alpha.32 诊断（console 进 journal）：确认 OCR 服务两条附挂通道（init reflect 探测 + 惰性 inject bridge）在团队版均生效；兜底触发已由「分块 0 块」判定点接管（alpha.30）。
- 单测 122/122（preview 用例改为等待终态后再预览）。

## 0.2.0-alpha.32（2026-11-09）— OCR 兜底诊断日志（服务器取证）

- 兜底路径加 console 诊断日志（`[workdsh:knowledge-ocr]`，ctx.logger 不落 journal）：init 探测结果、bridge apply、兜底跳过原因。服务器确认两条附挂通道均生效。

## 0.2.0-alpha.31（2026-11-09）— OCR 兜底惰性再探测

- `ocrFallbackForEmptyParse` 兜底时对 `workdshOcr` 再探测一次（装配期探测受插件初始化顺序影响）。

## 0.2.0-alpha.30（2026-11-09）— 修复：纯图片 PDF OCR 兜底未触发（alpha.29 用户反馈）

- 根因：alpha.29 兜底以「转换产物 markdown 为空」为触发条件，但纯图片 PDF 的转换产物往往**非空**（图片占位符/页标记），走到分块产出 0 块才在 validator 报 `KB_PARSE_FAILED`，OCR 兜底从未执行。
- 修正：兜底触发点移至**分块产出 0 块**（`chunkMarkdown` 后、`validateChunkQuality` 前）——0 块且为 PDF、OCR 插件在场、library 资产时自动提交 OCR（`pdf-scanned`）并以识别 Markdown 重新计算预算与分块；OCR 失败错误文案含真实原因。移除原「markdown 为空」路径（`resolveIngestText` 合并进管线）。
- 验证：构建通过，单测 122/122；部署 10.10.1.61 待用户端到端重传纯图片 PDF 验证。

## 0.2.0-alpha.29（2026-11-09）— 纯图片 PDF 自动 OCR 兜底（用户指令）

- 上传（单文件与文件夹汇入同一 ingest 管线）解析产物为空且 **OCR 插件在场**时：自动以 `pdf-scanned` 提交 OCR 任务（引用 library 原件 assetId/revisionId，幂等 operationId），2s 轮询至终态（上限 10 分钟），识别 Markdown 缓存为正文（`ocrTextKey`，删除文档/库时清理）后进入分块——不再直接报「解析产物为空：未切分出任何块（纯图片 PDF 请先经 OCR）」。
- OCR 探测双保险：装配期 `ctx.reflect.get('workdshOcr', false)` + `index.ts` 惰性 bridge（`inject: ['workdshOcr']`，非等待，缺席不阻塞）。OCR 失败时错误文案含真实原因（如 `OCR_ENGINE_UNAVAILABLE：…`）。
- standalone 直传（library 缺席、无原始字节）与非 PDF 格式不参与兜底，保持既有错误语义。
- 验证：构建通过，单测 **122/122**。

## 0.2.0-alpha.28（2026-11-09）— 知识库「归档/删除」分离与彻底删除级联（用户指令）

- UI：原「删除」按钮改名**归档**（弹框同步改写「资料保留、可恢复」语义）；「已归档」分组的恢复按钮旁新增**删除**按钮——危险确认弹框（写明不可撤销、含资料库目录级联）。
- 服务端：`KnowledgeService.purgeBase`（contracts 新增）彻底删除库本体 + 全部文档（分块/向量/standalone 直传正文/摄取规则/operations 索引）；library 在场时**级联删除该库绑定的资料库目录及其下全部文档**（目录删除失败不阻断本体删除，审计留痕）。归档库也可 purge；Remote 暴露 `bases.purge`，客户端 `purgeBase`。
- 单测 122 pass（新增 purge 级联用例：库/文档/规则/资料库目录与文档全部消失）。

## 0.2.0-alpha.27（2026-11-06）— 删除确认文案与级联语义对齐（用户指令）

- 删除确认弹框与成功提示改为「资料库中对应的源文件若没有被其他知识库引用，将一并删除」——alpha.25 起删除文档会级联清理资料库副本，旧文案「资料库中的源文件保留」已不符实际。纯文案变更，无逻辑改动。

## 0.2.0-alpha.26（2026-11-06）— 级联删除守卫：library 缺席不误记审计（单人版修复）

- `removeDocument` 的 library 级联路径加守卫（[knowledge-manager.ts](src/services/knowledge-manager.ts)）：standalone 直传文档（assetId `standalone:` 前缀，library 缺席时的正文真源）或 library 服务不在场时跳过级联——此前单装 OCR + 知识库时删文档会尝试级联并误记 `knowledge/library-cascade-failed` 审计行。library 在场时行为不变。
- 配套 OCR 0.1.0-alpha.9：单人版 OCR「入库到知识库」在 library 缺席时走 standalone 直传，KB 删除这些文档不再触发任何资料库操作。
- 验证：单测 121/121。

## 0.2.0-alpha.25（2026-11-06）— 删除 KB 文档级联删除资料库副本（用户指令）+ canUpload 选择器过滤

- **级联删除**（用户 2026-11-06 指令「知识库删除文档，应该将对应的资料库相对应的文档进行删除」）：`removeDocument` 在删除最后一个引用某 library 资产的 KB 文档时，经新增的 `LibraryService.locateNodeByAsset(actor, assetId)` **按 assetId（不按名字）**定位并删除资料库节点——同一来源文档重复上传在库内命名不同（OCR 桥带任务短 ID 后缀），名字匹配不可行。引用计数跨全部知识库；仍有其他引用时不删。standalone 直传文档不涉及。级联失败不阻断文档删除（审计记 `knowledge/library-cascade-failed`）。
- `KnowledgeBaseSummary` 新增 `canUpload`（edit 级授权逐库判定；组织 owner 的 read 旁路不含上传），供 OCR 入库选择器只列可上传库。
- 陈旧回执防御配套（library 0.1.0-alpha.11）：`importAsset` 回执仅在其节点仍存在时回放，否则按全新导入。
- 验证：单测 **121/121**（kb-remove 两用例更新为级联语义：删除后资料库 0 资产、重传落回原名）；10.10.1.61 e2e 探针 PASS（ingest → 删全部引用文档 → 重入库得到新 assetId），OCR 回归 9/9。

## 0.2.0-alpha.24（2026-11-05）— 入库规则大小上限单位改 MB（用户指令）

- 入库规则弹窗「单文档大小上限」由字节改为 **MB** 展示与输入（step 0.1）；存储与校验仍为字节，UI 双向换算（字节 ↔ MB，保留 1 位小数）。

## 0.2.0-alpha.23（2026-11-05）— 修复：设置页保存的 embedding 配置不生效（单/团队两版同根因）

### 根因

官方 loader（cordis-plugin-loader `_commitVolatile`）保存 volatile 设置时把新值**原地提交进运行中的引用**，随后发出的 `loader/volatile-update` 事件 filter 只投递给 **owner fiber**。knowledge 把监听器注册在子 scope `workdsh-knowledge-retrieval` 的 fiber 上——永远收不到该事件，`installRetrievalSettings` 只在启动时推送一次快照（当时 endpoint 为空）。设置页保存后快照永久过期，检索/索引一直读旧值报「该库开启向量索引但 embedding 未配置」。团队版与单人版共用同一 loader 装配，两版都命中。volatile 值本身已持久化进 profile patch（重启能恢复），缺的是「保存后立即生效」。

### 修复

改为 **live pull accessor**（与 OCR dispatcher 同款先例）：`installRetrievalSettings` 安装 `configureRetrievalSource(() => resolveRetrievalSettings(config))`，检索/索引每次使用时现读 volatile 引用——保存后下一次操作即生效，不依赖事件投递。`configureRetrieval`（快照接线）保留为手动 seam；删除事件监听与 `effect/on` host 切片。

### 验证

- 单测 **121/121**（新增回归「settings save without restart」：走真实 apply 装配，保存端点后上传即入向量、检索 RRF 融合向量腿）；typecheck/build 通过。
- kb-client settings 测试改到新契约（保存 = refs 原地更新、无事件）。

## 0.2.0-alpha.22（2026-11-05）— 去除「知识库可独立使用…」提示（用户指令）

- 库列表不再显示任何提示语（libraryAvailable 的提示行整体移除；「从资料库登记」入口的显隐逻辑不变）。

## 0.2.0-alpha.21（2026-11-05）— pdfjs-dist 全量内联：PDF 转换装机零依赖（用户指令：完全独立不依赖任何插件）+ 提示词去「需安装资料库」

### 变更

- **pdfjs-dist（含 worker）全量内联**：esbuild `external` 清空，dist 零任何外部包依赖（静态 import 仅剩 `node:*`，pdfjs/worker 为 bundle 内动态块）。两个此前阻断内联的问题均已解决：
  1. DOMMatrix/Path2D/ImageData 缺失导致模块求值 ReferenceError——新增 [scripts/pdfjs-node-banner.mjs](../../../scripts/pdfjs-node-banner.mjs) banner 在所有模块求值前补齐 stub（仅 getTextContent 路径所需，与 build-library.mjs 共用）；
  2. Node fake worker 依 import.meta.url 找 pdf.worker.mjs 失败（"Setting up fake worker failed"）——改走官方 `globalThis.pdfjsWorker` 钩子（pdf.mjs L21702），worker 模块与 pdfjs 一同内联（converters/src/pdf() + [src/pdfjs-worker.d.ts](../packages/converters/src/index.ts) 类型声明）。
  3. esbuild alias 只匹配裸包名——`pdfjs-dist/legacy/build/pdf.mjs`、`pdfjs-dist/legacy/build/pdf.worker.mjs` 子路径 alias 单列。
- 诊断增强：pdfjs 加载/解析失败带底层原因（`library/pdfjs-unavailable: …加载失败：<原因>` / `library/invalid-pdf: 文档解析失败（<原因>）`）。
- `optionalDependencies` 移除（pdfjs 已内联），dependencies 保持空——**安装零依赖**。
- 提示词更正：库列表「资料库未安装：…docx/pdf 需安装资料库插件」→「知识库可独立使用：支持上传 markdown/纯文本/html/pdf/docx/pptx，无需安装其他插件」；KB_LIBRARY_REQUIRED / KB_FORMAT_REJECTED 文案同步（standalone 直传支持全部六类格式）。

### 验证

- 单测 120/120；本地探针：library dist（pdfjs 全内联 + banner）PDF 转换 OK（standardFontDataUrl 警告无害，仅影响 canvas 渲染字体）；部署 10.10.1.61 回归 12/12 PASS。

## 0.2.0-alpha.20（2026-11-05）— 依赖全部打包进 dist（用户指令：装机零依赖解析）

### 变更

- esbuild `external` 从 `['@deepseek-ai/*', 'pdfjs-dist']` 收窄为 `['pdfjs-dist']`：cordis / dsh-storage-domain / dsh-tools / dsh-credentials / schemastery 全部内联进 dist/index.js——**dist 静态 import 仅剩 `node:*`**，tgz 安装后零依赖解析（用户环境 `dsh plugin add` 报 "failed to import" 的根因即宿主不提供这些包的解析）。
- 安全性核实：cordis 全部符号为 `Symbol.for("cordis.*")` 全局注册表（跨副本同一身份），`Service` 基类可安全双拷贝（真实宿主回归 12/12 佐证）；dsh-storage-domain 的 `defineDomain/domainTable` 是纯函数，宿主 `storageDomain` 服务仍经 inject 取宿主实例；dsh-tools/dsh-credentials/schemastery 均为纯工厂。
- `dependencies` 清空（全部转 devDependencies，仅构建/类型用）；`pdfjs-dist` 降为 `optionalDependencies`（内联会破坏 DOMMatrix/polyfill 初始化顺序，实测 ReferenceError，不能内联）——已是动态加载，宿主未安装时 PDF 转换抛 `library/pdfjs-unavailable` 明确诊断，**不影响插件激活与其他文档类型**（converters 同步加 try/catch）。

### 验证

- 单测 120/120；本地探针：全量打包 dist（双拷贝 cordis + 宿主 Storage/StorageDomain）下 PDF 转换 OK；部署 10.10.1.61 回归 12/12 PASS。

## 0.2.0-alpha.19（2026-11-05）— MCP Token 节版本容忍 + 不可用整节降级（用户指令：只有 MCP 能使用才显示）

### 变更 1：不可用时整节降级

- 状态查询未回齐「端点+指纹」（governed 模式、旧版服务端如 alpha.16 不回 endpoint、查询失败）时，整节只显示一行提示「当前环境无法使用对外 MCP 端点（例如桌面 Windows 版不提供对外 HTTP 接入）…」，**隐藏鉴权/可用工具/当前 Token/复制完整 Token/重新生成 Token**——不再出现端点「…」与点了报错的复制按钮。

### 变更 2：版本容忍与剪贴板兜底

- `mcp.token.status/rotate` 回的 endpoint 必须是非空字符串才采用（修复旧版服务端回 undefined 覆盖端点）；剪贴板写入优先 `navigator.clipboard`，桌面壳不支持时退回 `document.execCommand('copy')`。

### 根因说明（alpha.18 用户报错）

- 「复制完整 Token 报知识库请求无效」与「端点显示…」同时出现 = 服务端仍是 alpha.16（无 `mcp.token.reveal` → 400 invalid-request；status 无 endpoint）。alpha.19 UI 对此降级为不可用提示；升级服务端到 alpha.19 后功能完整显示。

## 0.2.0-alpha.18（2026-11-05）— 设置弹框 UI 修复 + Token 复制 + 真实可调用端点（用户三项指令）

### 变更 1：设置弹框「取消/保存」落在弹窗内

- `.wd-kb-modal` 加 `overflow-y:auto` 且限高放宽到 720px；`.wd-kb-modal-actions` 改 sticky 底部（负外边距贴边 + 边框分隔）——MCP Token 节加入后内容超高时按钮不再溢出弹窗外。

### 变更 2：复制完整 Token 按钮

- 新增 remote 端点 `mcp.token.reveal`（仅单人模式，管理页会话鉴权保护）显式回明文；页面「当前 Token」行加「复制完整 Token」按钮（剪贴板写入 + 提示勿外发）；端点行加「复制」按钮。端点数 28→29。

### 变更 3：端点显示真实可调用地址（修复 dsh-app://app/knowledge/mcp）

- 原显示 `window.location.origin`——桌面壳里是 `dsh-app://app` 伪协议，不可调用。现在端点由服务端从该 HTTP 请求自身的 `request.url` origin 推导（`mcp.token.status/rotate/reveal` 均回 `endpoint`），浏览器与桌面壳都显示真实 `http(s)://host:port/knowledge/mcp`。

### 验证

- 单测 120/120（kb-single-user 新增 reveal/端点推导断言；kb-client 端点数 29）；typecheck/build 通过；部署 10.10.1.61 回归 12/12。

## 0.2.0-alpha.17（2026-11-05）— 装配层修复：顶层 inject 移除 workdshLibrary + dsh-credentials 补 peer 声明

### 变更 1：顶层 `inject` 移除 `workdshLibrary`（library-optional 补漏）

- alpha.15 只收窄了 `KnowledgeManager` 的 `static inject`，**顶层 `export const inject` 仍挂着 `workdshLibrary`**——library 缺席时 Cordis 整个 fiber 永远 PENDING（页面不出、kb_* 工具不注册、/knowledge/mcp 不挂载、报 pending 而非报错），library-optional 实际未生效。
- 现与治理栈可选化同模式：顶层 inject 只保留 `storageDomain/tools/connection/credentials/webServer/systemPrompt`；`workdshLibrary` 由 KnowledgeManager 装配期 `ctx.reflect.get('workdshLibrary', false)` 探测（alpha.15 已有），注释同步更新为 OPTIONAL 语义。

### 变更 2：`@deepseek-ai/dsh-credentials` 补入 peerDependencies

- dist/index.js 存在运行时 `import { credentialRef } from '@deepseek-ai/dsh-credentials'`（esbuild external），但 alpha.16 误判「无运行时导入」将其移入 devDependencies——tgz 安装后无任何依赖声明，导入失败。现按宿主共享包规范补入 peerDependencies（`^0.1.7-alpha.1`）。
- 同时修正 alpha.16 记录：`@deepseek-ai/schemastery` 因 `@deepseek-ai/*` external 实际未内联，由 dependencies 随 tgz 安装（原写「内联」不实）。

## 0.2.0-alpha.16（2026-11-05）— standalone 直传支持与资料库一致的文档类型 + 依赖随包内联

### 变更 1：standalone 直传文档类型与 library 一致（用户指令 2）

- library 缺失时直传不再限 markdown/纯文本：扩展名映射与 library 相同（`.md/.markdown/.txt/.pdf/.docx/.pptx/.html/.htm`），docx/pptx/pdf/html 经共享包 **workdsh-converters 0.1.0-alpha.1**（自 library 转换器原样抽出，同一实现）转 Markdown 后落 `standalone` 表；转换 warnings 随文档记录。未知扩展名/解析失败明确拒绝（KB_FORMAT_REJECTED）。
- 语义：standalone 模式下转换后正文即真源（原始字节不保留——原件保留仍由 library 负责）；摄取/检索/预览管线不变。

### 变更 2：服务端入口依赖内联（用户指令 3）

- [build-knowledge.mjs](../../../scripts/build-knowledge.mjs) 新增服务端单文件打包：zod / MCP SDK / workdsh-converters 等第三方依赖内联进 `dist/index.js`（esbuild，ESM，node22），tgz 安装不再依赖安装环境解析 dependencies；`@deepseek-ai/*`（cordis/dsh-storage-domain/dsh-tools/schemastery 等宿主共享包）保持 external，由 peerDependencies/dependencies 声明随 tgz 安装（官方 publish.zh.md 规范）。
- `@deepseek-ai/dsh-fs` 未使用，移除（dsh-credentials 处理见 alpha.17 更正）。

### 变更 3：单人模式设置 MCP 信息完善（用户指令 1）

- 设置弹框 MCP 节改键值行布局：端点（`<origin>/knowledge/mcp`）、鉴权说明、可用工具（kb_create/kb_list/kb_status/kb_retry/kb_search/kb_ask，与 mcp/index.ts MCP_TOOL_NAMES 一致）、当前指纹；「重新生成 Token」按钮独立样式（wd-kb-mcp-rotate）。

### 验证

- 单测全过（kb-library-optional 含 .md 直传摄取/检索；.docx 拒绝用例改为扩展名拒绝改为格式拒绝需重核——见测试）。typecheck/build 通过；部署 10.10.1.61 回归 12/12。

## 0.2.0-alpha.15（2026-11-05）— library-optional：与资料库插件解耦

### 变更：workdshLibrary 从硬注入改为装配期可选探测（用户 2026-11-05 指令）

- 背景：用户环境 `dsh plugin add` 报 `workdsh-knowledge` pending（library 未装时整插件不激活），用户指令「知识库也不依赖资料库，如果缺失资料库，则资料库相关功能不显示不能使用就行」。
- **探测**（与治理栈可选化同一机制）：`KnowledgeManager` `inject` 收窄为 `['storageDomain']`；`[Service.init]` 经 `ctx.reflect.get('workdshLibrary', false)` 一次性探测，`libraryAvailable` 缓存；缺失输出 warning，运行中后装仅提示重启（不自动切状态）。
- **standalone 直传**：library 缺失时 `upload` 仅接受文本类文件（`.md/.markdown/.txt` 或 `text/*`，UTF-8 严格解码），正文落知识库自有存储表 `standalone`（per-record，新增表免迁移），`assetId` 记 `standalone:<docId>` 伪 id；`readDocumentText` 据此短路读自有正文，摄取/分块/检索/预览管线与 library 路径完全共用。docx/pdf 等二进制格式明确拒绝（本插件无转换器，KB_FORMAT_REJECTED 提示需装资料库）。删除文档时 standalone 正文一并删除。
- **library 功能明确拒绝**：attach 登记（`documents.attach`、`uploadAttached`）、资料库浏览（`listLibraryNodes`）在 library 缺失时抛新错误码 `KB_LIBRARY_REQUIRED`（contracts 0.1.0-alpha.23）；建库/改名不再操作 library 文件夹（占位 folderId `standalone`）。
- **UI**：`bases.list` 附 `libraryAvailable`；资料库未安装时隐藏「从资料库登记」按钮，空库与建库提示改为直传文案。
- **兼容性**：library 在场时行为与 alpha.14 完全一致（正文真源仍在 library，attach/浏览/文件夹同步不变）。

### 验证

- 单测 **120/120**（含新增 [tests/kb-library-optional.test.mjs](tests/kb-library-optional.test.mjs)：无 library 激活、markdown 直传摄取 ready、预览/检索命中、attach/浏览 KB_LIBRARY_REQUIRED、docx 拒绝、bases.list 附 libraryAvailable=false、删除清理）；kb-domain 错误码镜像 14→15；kb-client bases.list 断言补 libraryAvailable。typecheck/build 通过。

## 0.2.0-alpha.14（2026-11-04）— 治理栈可选化与单人模式降级

### 变更：governance 依赖从硬注入改为可选（governance-optional-single-user.md）

- 用户决策（2026-10-29）：「可以先检测有没有底座，没有的话就直接不使用审计、多组织用户/账号登录、授权这些，单人使用」。此前顶层与四个子入口硬注入 `workdshIdentity/workdshAccess/workdshAudit`，底座未装时插件整体 pending 不激活。
- **模式探测**（母方案 §4）：`KnowledgeManager` 仅 `inject = ['storageDomain','workdshLibrary']`；`[Service.init]` 经 `ctx.reflect.get(name, false)` 一次性探测三服务——全部在场判 **governed**（行为与 alpha.13 完全一致），否则 **single-user** 并输出 warning 指明缺失项。不支持部分可用；运行中后装底座仅输出「restart to enable governed mode」提示，不自动切模式。探测机制先经 G-PROBE（[scripts/probe-governance-reflect.mjs](../../../scripts/probe-governance-reflect.mjs)，六用例实证兄弟服务可见性/缺失返回 undefined/装配期快照稳定/isolate 边界/真实拓扑）。
- **adapter 收敛**（母方案 §5）：新增 [governance/adapter.ts](src/governance/adapter.ts)——`GovernedAdapter` 包装三服务（原行为原样搬迁）；`SingleUserAdapter` 为固定锚点 actor（`local-owner`/`local`）+ 授权全 allow + 审计空实现（关键操作本地日志，不含正文）。业务代码不再触碰 `ctx.workdsh*`。单人模式 actor 锚点从存量库记录的最常见 owner 确定性推导（存量 owner 兼容），空则 `local-owner`。
- **对外 MCP 固定 Token**（母方案 §6）：single-user 模式下 `/knowledge/mcp` 鉴权为固定 Token——32 字节 base64url，credentials 通道持久化（`workdsh_knowledge_mcp_token`），`crypto.timingSafeEqual` 恒定时间比较，IP 维度失败退避（5 次锁 60s），日志仅显前 4 位；governed 模式维持 identity-service Bearer Token 不变。remote 新增 `mcp.token.status` / `mcp.token.rotate`（轮换旧 token 立即失效，端点数 26→28）。
- **UI**：单人模式侧栏显示「单人模式」徽标、隐藏成员授权面板（`grants.list` 返回 `manageable:false` + 单人诊断），设置弹框追加 MCP Token 轮换节；`bases.list` 附 `mode` 字段。
- **连带**：`workdshLibrary` 是本插件硬依赖，library 同步治理可选化（0.1.0-alpha.7，同款 adapter 范式；library 的 per-actor stateKey 无法回溯历史归属，governed→single-user 后 library 历史数据不可见属已知限制，需用户显式导出/导入）。
- **验证**：G-PROBE 6/6；`kb-single-user.test.mjs` 2 用例（无底座激活 + 固定 actor 落库/授权面板诊断/伪造不可穿透；MCP 固定 Token 401/退避 429/轮换失效）；governed 回归 119/119（含真实 identity-service provider + MCP SDK 客户端的 kb-mcp 矩阵）；library 8/8。真实 dsh 打包探针（probe-knowledge-package.mjs）因本机 pnpm 符号链接 EBUSY 未执行（三次换目录复现，与代码无关），记录为未验证项。

## 0.2.0-alpha.13（2026-11-02）— Rerank 配置支持协议与模型名

### 变更：重排引擎协议化

- 用户指令：「重排模型的配置信息要加上协议，模型名等」。此前 rerank 只有 endpoint / 超时 / 自签证书三项，无法调用需要 `model` 的托管重排服务。
- 设置面新增两个扁平字段（均 `.volatile()`）：`rerankProtocol`（`custom` | `cohere-compatible`，默认 `custom`）与 `rerankModel`（默认空串）。运行期真源仍是扁平字段，[rerank.ts](src/services/engines/rerank.ts) 的读取面不变。
- `custom` 请求体保持 `{ query, documents, topN? }`（与 alpha.12 字节级一致）；`cohere-compatible` 在同一 `POST {endpoint}/rerank` 上额外携带 `model`。
- `resolveRerankConfig` 校验：协议必须在白名单内；`cohere-compatible` 必须配置模型名（`KB_PARSE_FAILED`，指明 `rerank.model`）。
- `settings.probe` 的 rerank 分支透传 `protocol` / `model`，回执文案带上「协议 … 模型 …」，管理页探测即可验证协议与模型是否真的被服务接受。
- 另新增 `embeddingProfiles` / `embeddingActiveId` / `rerankProfiles` / `rerankActiveId` 四个 volatile 字段，供企业管理后台「模型配置」弹窗保存多条连接；官方设置卡直接编辑扁平字段的行为与之前一致。
- 单测：`kb-client` 的 rerank 探测断言同步为带协议的回执；其余 117 项全绿。

## 0.2.0-alpha.12（2026-10-30）— 信息来源框限高四条，超出在框内滚动

### 改进：来源框滚动

- 用户指令：「信息来源框做成可以滚动的，先只显示四条，后续进行滚动」。
- **限高**：`.wd-kb-src-list` 加 `max-height: 363px`（4 条折叠态 × 90px + 3 条 1px 分隔线）与 `overflow-y:auto`，超出部分在框内滚动，不再撑高整轮高度。行高常量从同一组数值推导（`SOURCE_VISIBLE_ITEMS` / `SOURCE_ITEM_HEIGHT` / `SOURCE_PREVIEW_LINES`），改一项即可同步。
- **滚动不穿透**：`overscroll-behavior:contain`，滚到来源列表末端时不再带动整个会话滚动。
- **滚动条**：`scrollbar-width:thin` + `label-caption` 色，与来源框次要文字层级一致。
- 展开某条后列表自身滚动，组件不测量 DOM、不持有滚动状态。
- 仅 [KnowledgeTurnSources.tsx](src/client/KnowledgeTurnSources.tsx) 的样式与常量导出；无契约、Remote、存储与服务变更，端点数保持 26。
- 未做（用户明确排除）：正文 `[n]` 点击跳转/展示分段。官方 `dsh-client-ui-chat` 只公开 `apply`/`inject`/`isRunningTool`/`isSettledTool`，`AssistantNodeView`/`AssistantMarkdown` 不在公开面；替换 `conversation.chat.node` 的 `assistant` key 等于复刻官方渲染，违反「禁止复制上游私有实现」。官方亦无 citation Slot，脚注 `<sup>` 不可点，`chatFileMentions` 只认行内代码且被 deliverables 独占。留待官方提供引用扩展点。

## 0.2.0-alpha.11（2026-10-30）— 信息来源移到回答末尾，并只在调用知识库时出现

### 修复：alpha.10 把来源框放错了位置

- 用户指令：「信息来源是模型回答结束之后显示在最后面的，而不是在思考内容中显示信息来源，只有调用到知识库才要显示信息来源；而不是显示这样：信息来源 [1] 文档名 · 第 2 页 [2] … [19] …」。
- **落点从 keyed `tool.call.toolview` 迁到官方 list Slot `conversation.chat.turnTail`**：后者由官方 `TurnTailNodeView` 渲染在整轮回答之后、复制/分支/用量操作行之前（`@deepseek-ai/dsh-client-ui-chat` 的 `client.js` 中 `renderSlot("conversation.chat.turnTail", …)`），owner props 为 `{ turn, seq, openFile }`。原先挂在工具调用行内，视觉上属于思考/工具区块，位置不符合要求。
- **按轮聚合**：组件从 `ChatSnapshot.locations.getTurn(turn)` 取该轮全部工具节点，只认 `tool-call` 根节点已落定（`kind === 'tool-result'`）且 `call.name ∈ {kb_search, kb_ask}` 的结果，再读其 `meta.sources`。同一轮多次检索按 chunk 去重并按出现顺序重排 1..n，避免各次调用从 [1] 重新计数造成的重号。
- **没有调用知识库就不显示**：未命中任何 `kb_search`/`kb_ask` 结果时组件返回 `null`（官方 list Slot 的约定「entries without content return null」），不占位、不留空框。
- **删除重复来源文本**：`kb-tools.ts` 的 `output.render` 不再追加「信息来源」清单，`presentResult` 只输出「N 条引用…来源见回答末尾」；`context-injection.ts` 的引用纪律改为「正文标 [n]，不要在正文末尾另写信息来源清单」。原先会同时出现「模型自写的连排清单」和「组件卡片」两份来源。
- 组件更名 `KnowledgeSourceCard.tsx` → [KnowledgeTurnSources.tsx](src/client/KnowledgeTurnSources.tsx)；[slot.ts](src/client/slot.ts) 删除 `KB_TOOLVIEW_KEYS`，新增 `KB_SOURCES_TAIL_ID`，注册总数 5 → 4。
- 依赖：`@deepseek-ai/dsh-client-ui-chat@0.1.7-alpha.1` 加入 peer/dev 依赖与 `dsh.client.inject`（`dsh-client-ui-tool` 保留，页面其他组件仍在使用）。

## 0.2.0-alpha.10（2026-10-30）— 会话内「信息来源」升级为可展开的显示框

### 改进：引用来源显示框

- 用户指令：「信息来源是显示框，要先显示如下内容；同时字体样式要与正文区分出来／【序号】文档名称／片段（三行）／【序号】文档名称／片段（三行）／[用户点击单独片段之后显示全部内容]」。
- **官方 keyed Slot**：新增 [KnowledgeSourceCard.tsx](src/client/KnowledgeSourceCard.tsx)，经 `tool.call.toolview` 按 wire 工具名 `kb_search`、`kb_ask` 各注册一次（[slot.ts](src/client/slot.ts) `KB_TOOLVIEW_KEYS`），替代 `GenericResultView` 的单行文本卡片——后者只接受 `ContentBlock[]`，无法折叠片段，也无法让来源与正文有独立字号/字重层级。注册仍由 `ctx.effect` 拥有，可完整撤销。
- **显示内容**：每条 `【序号】文档名称`，下方片段默认三行（`-webkit-line-clamp: 3`）；点击该条（或键盘 Enter/空格）展开全文，再次点击收起，`aria-expanded` 随状态变化。存在位置信息时在文档名右侧以次要色显示。
- **字体与正文区分**：来源框统一 12px/18px 系统字族、`--dsw-alias-label-secondary` 正文色，文档名为 12px/500 `label-primary`，位置为 `label-tertiary`；相对回答正文（默认 14px 起）明显更小、更暗、更紧凑。
- **数据闭环**：[kb-tools.ts](src/tools/kb-tools.ts) 的 `citationSources` 现把已限长（1200 字符，截断态 200）的 `excerpt` 一并写入 `presentationMeta` → 持久化到 `ToolResultNode.meta`，组件只读 `block.meta`，不查服务、不持有第二状态源。
- **兼容**：alpha.9 及更早的会话结果没有 `excerpt`，只显示标题行（无片段即不可展开）；meta 缺失或形状不符时回落工具回执文本摘要（≤500 字符）；工具仍在运行时显示「暂无来源信息。」。`presentResult` 文本卡片保留，供不支持 toolview 的渲染路径使用。
- 依赖：`@deepseek-ai/dsh-client-ui-tool@0.1.7-alpha.1` 加入 peer/dev 依赖与 `dsh.client.inject`。无契约、端点、存储变更，端点数保持 26。

## 0.2.0-alpha.9（2026-10-30）— 会话问答的引用来源可读：正文 [n] 标注 + 文末信息来源

### 改进：知识库问答的引用呈现

- 用户指令：「在会话问答的时候中知识库问答的引用来源不清晰。除了回答文字上要标注标注数字外，回答完毕还有返回信息来源」。
- **模型侧约束**（[context-injection.ts](src/runtime/context-injection.ts)）：`system-prompt/assemble` 注入新增「引用纪律」三条——正文每处知识库结论后紧跟 `[n]`（多来源写 `[1][3]`）、正文结束后另起「信息来源」段逐条列 `[n] 文档名 · 位置`、没有引用时写「信息来源：无（未使用知识库内容）」。
- **工具回执**（[kb-tools.ts](src/tools/kb-tools.ts)）：`kb_ask` / `kb_search` 的 `output.render` 在编号上下文后追加同构「信息来源」清单，模型可直接照抄编号；`kb_ask`/`kb_search` 的 description 同步写明引用纪律。
- **完成态卡片**：`output.presentationMeta` 新增 `sources`（`index` / `document_name` / `location` / `chunk_id`），`presentResult` 由只显示「N 条引用」改为列出 `[n] 文档名 · 位置`，用户在会话里能直接看到回答用了哪些文档。
- **对外 MCP**（[mcp/index.ts](src/mcp/index.ts)）：`kb_search` / `kb_ask` 的 description 同步引用纪律口径。
- 语义不变：仍是 0.1 检索拼装（服务侧不生成答案文本），`[n]` 编号仍由 `assembleAnswer` 单点决定；无契约、端点、存储变更。

## 0.2.0-alpha.8（2026-10-29）— 文档名沿用上传原名，撤销批量删除

### 修复：知识库文档名不再自动加序号

- 用户指令：「删除后重传同名文档失败，文档名称不改变，上传文档名称叫什么，存入到知识库的名称就是叫什么」。
  alpha.7 把 library 同目录节点名并入知识库消歧集合，虽然解决了重传失败，却让知识库里的文档名
  变成 `名称 (2).md`，不符合语义。
- 现在两条命名彻底分开：**知识库记录只记上传原名**（`cleanDocumentName` 的结果，页面显示的名称），
  **资料库节点名单独避让**（`知识库文件夹` 内已存在同名节点时才在 library 侧取 `名称 (n)`）。
  重传同名文件因此仍然成功（不再触发 `library/name-conflict` → `KB_PARSE_FAILED`），
  知识库里看到的依旧是他上传的名字。
- 落在 `uploadBytes`：知识库侧不再做名字消歧（`inspectDocuments` 只返回去重候选），
  另取 library 同目录名字集合算出 `assetName`；`persistImported` 记录 `name`（原名）
  而非资料库侧的避让名。删除语义、错误码与契约均不变，端点数保持 26。

### 撤销：文档批量删除

- 按用户「取消新增批量删除」，移除文档行勾选框、列表上方批量条（全选 / 已选计数 /
  批量删除按钮）与对应的 `.wd-kb-bulk`、`.wd-kb-danger-outline`、`.wd-kb-doc-check`、
  `.wd-kb-remove-list` 样式；`ConfirmRemoveModal` 回到单条文案（标题「删除文档」、
  「确认删除」），删除仍走既有 `documents.remove`，行为与 alpha.6 一致。

## 0.2.0-alpha.7（2026-10-29，已被 alpha.8 覆盖）— 删除后重传同名文档 + 批量删除

### 修复：删除一批文档后无法再上传同名文件

- 根因在跨插件命名：`removeDocument` 只删 KB 侧记录，library 源资产按既有语义保留；
  重传时 KB 侧名字集已空，`disambiguateIn` 保留原名，而 library 的
  `assertUniqueName` 拒绝同目录同名（`library/name-conflict`），最终被
  `mapConversionFailure` 兜底成 `KB_PARSE_FAILED`，用户看到的就是「这批文档传不上」。
- 修复落在 `uploadBytes`：上传前把 library 同目录现有节点名并入 KB 的消歧集合，
  再统一走 `disambiguateIn`，复传到 `名称 (2).md` 并正常摄取。删除语义不变
  （库内记录、分块与索引移除，library 源文件保留），未新增错误码、未改契约。

### 「文档」页新增批量删除

- 文档行加勾选框，列表上方新增批量条：「全选 / 取消全选」「已选 x / N」
  「批量删除（N）」；归档库不显示勾选与批量条（只读）。
- 单条与批量共用同一个确认弹框：单条沿用原文案，批量列出目标名与总块数，删除期间显示
  「正在删除 x/N」并禁止关闭。逐条串行调用既有 `documents.remove`（一次一篇、60s 超时），
  单条失败不中断后续，失败项留在弹框内可重试，成功项从勾选集合移除。
- 筛选/刷新后勾选自动收敛到当前列表仍存在的文档，不残留已删除项的计数。
- 仅 `src/client` 与 `src/services/knowledge-manager.ts`：无契约、Remote 与存储变更，端点数保持 26。

## 0.2.0-alpha.6（2026-10-29）— 上传完成后收起进度条

- 批量上传结束后立即清空进度状态：不再残留「2/2 份 · 100% · 已完成」这类完成态提示，
  结果统一由下方成功/失败汇总文案呈现（成功为 `已上传 N 份文档，入库任务已排队。`，
  失败逐条列出原因）。进度区只在真正上传期间可见。
- 仅 `src/client` 一处：进度区文案去掉「已完成」分支，`uploadProgress` 在上传收尾时置空。

## 0.2.0-alpha.5（2026-10-29）— 文档批量 / 文件夹上传与进度

### 「文档」页上传支持多选与文件夹，批量过程可见

- 「上传文档」改为多选（`multiple`），并新增「上传文件夹」入口
  （`webkitdirectory`，与 skills 插件的导入写法一致）；两者共用同一条上传通道。
- 一批文件逐份串行调用既有 `documents.upload`：每份文档仍是独立 `operationId`，
  不新增批量端点、不引入第二套状态真源；单份失败不中断后续文件，结束时按
  「已上传 N 份 / M 份未上传（逐条原因）」汇总，成功与失败分开呈现，绝不伪造全成功。
- 进度按「已完成 / 总数 + 当前文件名 + 失败数」展示，配 6px 进度条；`documents.upload`
  一次只提交一份文档且单请求有 60s 上限，因此不做并发批量，也不伪造字节级进度。
- 文件夹上传的登记名取相对路径并把分隔符折成空格（`a/b/c.md` → `a b c.md`），保留目录
  线索；超过 200 字符时退回文件名，避免路径长度把文档挡在 `cleanDocumentName` 之外。
  系统垃圾文件（点开头、`Thumbs.db`、`desktop.ini`）在选入时静默跳过。
- 同名文档仍由服务端 `disambiguateIn` 消歧为 `名称 (n)`，批量重名不会互相覆盖。
- 仅 `src/client`：无契约、Remote、存储与服务变更，端点数保持 26。

## 0.2.0-alpha.4（2026-10-29）— 知识库描述与设置（KB v11）

### 建库带描述 + 库设置可改名称与描述

- 建库弹框在名称之外新增描述输入（`textarea`，最多 1024 字，可留空），提交走
  `bases.create` 的 `description`。描述只是库元数据：不参与切分、检索、问答与入库判定，
  也不进 `folderId` 等内部字段。
- 侧栏新增「设置」按钮（无选中库或选中归档库时禁用），弹框可改名称与描述；只提交真正
  变化的字段，无变化直接关闭。改名称由**服务端**同步重命名映射的资料库文件夹
  （`renameFolderDisambiguated`，沿用 `名称 (n)` 消歧），失败整体中止、不留半写状态。
- 库详情头部在名称下方展示描述（`white-space: pre-wrap`），空描述不占位。
- Remote 端点面 25→26：新增 `bases.update`（`{ kb_id, title?, description? }`，至少一项），
  `bases.create` 透传 `description`；两者都做长度校验（标题 256 / 描述 1024）。
  `bases.update` 参数不合法一律 400，不进入服务层。
- 契约（`workdsh-contracts@0.1.0-alpha.19`）：`KnowledgeBase.description`、
  `KnowledgeBaseOptions`/`KnowledgeBasePatch`、`createBase` 第 5 可选参数扩为
  `{ scope?, description? }`、新增 `updateBase`（`manage` 权限）。归档库改名称/描述返回
  `KB_NOT_FOUND`；描述超限沿用 `KB_NAME_INVALID`，本版不新增错误码。
- 存储兼容：`knowledgeBaseRecordSchema` 的 `description` 带 `default('')`，`single` layout
  整体解析时旧记录自动补齐空串，**无需迁移脚本**；`baseDto` 再以 `?? ''` 兜底。
- 测试：`kb-client.test.mjs` 端点数 25→26，`bases.create` 带描述与超长 400，
  `bases.update` 覆盖改名+改描述、仅改描述、清空描述、空 patch 400、缺 `kb_id` 400、
  超长标题/描述 400、资料库文件夹同步更名；`kb-service.test.mjs` 新增 `updateBase`
  服务层用例（trim、文件夹同步、幂等不 bump `updatedAt`、空白标题/超长描述、
  他人改名与归档库均 `KB_NOT_FOUND`）。

### 同日：移除资料库「加入知识库」协作桥

- 按用户要求下线资料库页面的「加入知识库…」入口，随之移除本插件 Web Client 的
  `ctx.provide('workdshKnowledgeAttach', …)` 与 `declare module` 桥声明
  （contracts α.18 `KnowledgeAttachBridge` 同步删除，见 contracts CHANGELOG）。
- 登记式入库能力不受影响：知识库页面「从资料库登记」（目录树 + 复选批量）继续经
  Remote `attachAsset` 走同一 Host 服务，字节不复制、原件不动。

## 0.2.0-alpha.3（2026-10-24）— 成员持 manage 授权可管理授权（团队版缺陷修复）

- `grants.list` 调用 `listGrants` 时传入 KB 资源 ref（contracts 0.1.0-alpha.15）：持单资源
  `manage` 授权的成员经 access `authorize` 放行，服务端只返回该库的 grant；此前成员在
  探测即被 `access/not-granted` 拒绝，前端连「成员授权」tab 都不渲染。owner/admin 路径
  不变（仍获全组织列表后由 KB 过滤收敛）。
- 成员目录随 identity-account 0.1.0-alpha.7 放宽（本组织 active 成员可读），成员授权
  管理员可在面板选人授/撤权；`membersError` 结构化诊断路径保留（identity-local 无目录
  能力等场景）。
- 测试：`kb-client.test.mjs` 成员授权用例新增「owner 授 member-a manage → member-a
  可枚举本库授权、给 member-b 授权/撤权」段；成员目录桩对齐 provider 新语义。

## 0.2.0-alpha.2（Unreleased，2026-10-23）— IA-09 知识库授权面板与组织库列表分区

- 库列表分区：「我的知识库」（个人库 + 本人为 owner 的库）与「组织知识库」（organization scope）分组渲染（details/summary 模式）；组织库行标注 `组织库 · 创建者 <principalId>`，`bases.list` 返回形状升级为 `{ principalId, bases }`（页面由此得知当前主体）。
- 库设置页新增「成员授权」面板（`GrantPanel`，仅 organization scope 且当前主体持有 `manage` 时渲染）：列出本组织 active 成员目录（含角色），按主体勾选 `read / use / edit / manage` 四个官方 `AccessAction`；owner/admin 行显示「默认拥有全部权限」且不可勾选；owner 本人行不出现；成员目录不可用时响亮呈现 `membersError`。
- 授权读写全部落在官方 access 契约方法（`putGrant`/`revokeGrant`/`listGrants`），复用 IA-03 的 grant 契约；Remote 端点面 22→25（`grants.list`/`grants.put`/`grants.revoke`），`workdsh-knowledge-remote` 集成 scope `inject` 列表补入 `workdshAccess`（Cordis fork 内读取的每个 ctx 服务都必须出现在该 scope 的 inject 列表，否则报 `cannot get property "X" without inject`）。
- 确定性 grant id `kb-grant-<kbId>-<base64url(subjectPrincipalId)>`：dsh-storage-json per-record key 要求匹配 `/^[a-zA-Z0-9_-]+$/`，主体段 base64url 编码保证任意合法 principalId 安全；记录自身携带 `subjectPrincipalId` 字段，id 不承担解析职责。
- 领域错误直传 UI：`access/revision-conflict`（带 `expected_revision` 的并发冲突）、`access/inactive-subject`（非 active 成员）、`access/not-granted`（无 manage 的成员读写授权）经 `governanceCode` 结构探测（Error.code 前缀，规避 ADR-0019 运行时依赖）映射为 400 领域码，面板按行显示、失败即重同步；撤权幂等（未命中仍成功）。
- 授权/撤权后列表与可见性即时刷新：`grants.put`/`revoke` 返回后前端重拉 `bases.list` + `grants.list`，撤权成员的组织库立即从列表消失，无需重启或重新登录。
- `grants.list` 快照含 `base`（id/title/scope/owner/organization/archived）、`manageable`、逐 grant（id/subjectPrincipalId/actions/revision）与成员目录；目录外孤儿 grant 仅提供撤权按钮。
- 新增 `tests/kb-client.test.mjs`「成员授权（IA-09）」用例：组织库授权 → 带 revision 扩展 → revision 冲突 → 非 active 主体拒绝 → 形状拒绝 → 成员立即可见 → 成员读写授权被拒 → 撤权幂等 → 撤权后成员可见性消失，全部走真实 AccessManager；`kb-service.test.mjs` AC-5 降级用例改为对真实 AccessManager 隐藏 `visibleResources` 能力验证。

## 0.2.0-alpha.1（Unreleased，2026-10-22）— IA-08 知识库组织范围

- 建库归属可指定：`createBase` 新增可选第 5 参 `options: { scope?: 'personal' | 'organization' }`，默认 `personal`，四参调用完全兼容。`scope: 'organization'` 由 `assertOrganizationCreateRole` 显式套用 ADR-0035 §5 角色闸门（`owner`/`admin` 放行，`member` 得 `KB_UNAUTHORIZED` + `decisionCode: 'access/organization-role'`）。**原因**：创建者同时是落库的 `owner.ownerPrincipalId`（AC-2），`access.authorize` 的 `access/resource-owner` 分支会先于角色分支放行，角色规则在这条路径上无法表达，故在 knowledge 侧判定。落库 `owner` 仍记创建者本人。
- `requireBase` 顺序改为 `assertActorContext` → 取记录 → `assertSameOrganization` → `authorize(actionAccess(action))`，仅 allow 返回。同组织无权对外统一 `KB_NOT_FOUND`（`details.masked = true` 携带 `requiredAction`/`decisionCode`），跨组织仍是响亮的 `KB_UNAUTHORIZED`；`runAudited` 识别 `details.masked` 后把**真实原因码**写入审计行（AC-3）。
- 可见集单点：新增 `visibleBases` = 个人库 ∪ `visibleResources` 返回的组织范围库，逐项过 `canReadBase` 复核（防缓存漂移）；`listBases`/`summarizeBases` 共用。`AccessService.visibleResources` 缺失（IA-09 未实现）时组织一半**一律不显示**、写 `logger.warn` 与审计码 `knowledge/visible-resources-unavailable`，不做「全显示」兜底（AC-4/AC-5）。
- `selectionRefs`（任务选择）复用同一可见性判定，撤权后引用自然脱落而非静默保留（AC-6）。
- `kb_*` 工具、页面 Remote 与对外 MCP 端点全部走同一 `ctx.workdshKnowledge` 服务方法，授权结论与页面一致；拒绝经公开错误面返回 `KB_UNAUTHORIZED` 并携带 `requiredAction`/`decisionCode`（AC-7）。
- 消除重复授权：`requireBase` 已承担每操作的授权决策，删除其后紧随的 15 处 `authorize`，同一资源不再产生两次 `access.authorize` 审计。
- 新增 `tests/kb-service.test.mjs`「organization-scope bases」用例组，覆盖组织库创建成功（owner/admin）、成员创建被拒、未授权成员不可见、授权成员可见（含 `summarizeBases`/`getBase`）、撤权后 `listBases`/`getBase`/选择集立即失效、跨组织 `KB_UNAUTHORIZED`（AC-8）。

## Unreleased（2026-10-21）— 知识库文档上传与删除（用户指令切片）

- 页面「文档」tab 新增「上传文档」按钮（置于「从资料库登记」旁）：浏览器读取本地文件的规范 base64 后经 `documents.upload` 端点直传，服务端解码为 `Uint8Array` 后走**同一条** `KnowledgeService.upload` 摄取管线（`library.importAsset` 落资产，无第二套入库逻辑），`operationId` 由服务端生成（`kb-ui-<uuid>`，与 attach 端点一致）。
- 页面文档列表每行新增「删除」按钮（行右，与「分块预览」同位）：`ConfirmRemoveModal` 确认弹框（UI-DESIGN §6：标题、右上关闭、取消/确认、Escape/遮罩关闭，写明目标与影响）→ `documents.remove` → `KnowledgeService.removeDocument`，删除文档记录 + chunks + 向量 + BM25 缓存，**library 源资产保留**；仅终态 `ready`/`failed` 可删，非终态被拒（新错误码 `KB_INGEST_ACTIVE`），归档库/跨组织/跨主体/跨 kb 按 `KB_NOT_FOUND`/`KB_UNAUTHORIZED` 拒绝，已消费 `operationId` 不回收。
- 移除文档 tab 里的整句提示「按该库当前切分规则预览：N 块 · 仅预览，不产生入库与索引。」（按用户要求）；空态文案改引导「上传文档」或「从资料库登记」。
- 契约增量（`workdsh-contracts/knowledge`）：`KnowledgeService.removeDocument(actor, kbId, documentId, signal?)`；错误码联合新增 `KB_INGEST_ACTIVE`。镜像域新增 `knowledge.removeDocument` action（access 映射 `manage`，对齐 archiveBase/updateRule）。Remote 端点面 14→16（`documents.upload`/`documents.remove`）。
- 新增 `tests/kb-remove.test.mjs`（终态删除 + chunks 经检索面验证清理 + library 资产保留 + operationId 不回收 + 审计；非终态/跨 kb/跨主体/跨组织/归档库拒绝）；`kb-client.test.mjs` 端点数 14→16 并补 upload/remove 用例；`kb-domain.test.mjs` 错误码镜像数 13→14。

## Unreleased（2026-10-21）— KB v8 双向登记入口与已入库文档分块预览（issue-011）

- 契约 v8（`workdsh-contracts@0.1.0-alpha.12`）：`previewChunks(name+bytes)` 替换为 `previewDocument(actor, kbId, documentId, overrides?, signal?)`（对已入库文档按当前规则预览分块，内容经 `LibraryService.readText` 与入库管线同源，零持久化）；新增 `listLibraryNodes` 透传与 `KnowledgeAttachBridge` 客户端协作契约。
- 页面：文档 tab 每行新增「分块预览/收起预览」行内展开；新增「从资料库登记」弹框（递归浏览 library 树、停用/转换失败项禁用登记）；删除从未接线的本地文件预览 tab。
- Remote：`/api/workdsh-knowledge` 端点面 12→14（删 `preview.chunks`，增 `documents.preview`/`documents.attach`/`library.nodes`）；两入口（资料库页/知识库页）登记汇聚同一 `documents.attach`，服务端生成幂等 `operationId`。
- 客户端协作：`ctx.provide('workdshKnowledgeAttach', { listBases, attach })`，供资料库页面懒读取；不横向 import、不建 Host 反向依赖。

## Unreleased（2026-10-20）— KB-09 OCR→KB 入库桥

- 确认 `KbUploadInput.attach` 登记式入库跨插件可用：OCR `ocr_ingest` 的 `kb_id` 目标经 `workdshKnowledge.upload({ attach: { assetId, revisionId } })` 登记为 `KbDocument`，本模块**不写字节、不复制正文、不建新资产**，正文唯一所有权仍归 library。
- 登记式路径收口（框架审查）：`upload` 在分派处一次性收窄 `input.attach` 并作为形参传入 `uploadAttached`，移除该函数的非空断言；`assertAdmission` 的大小腿抽为 `assertSize`，`uploadAttached` 在 `readOriginal` 读到字节数后只重跑大小阈值，不再重复格式/命名/元数据校验（检查顺序与错误优先级不变）。
- 补齐契约文档（`docs/CONTRACTS.md` 的 `attach` 语义）并落地跨插件边界与链路验证（`tests/integration/ocr-kb-ingest.test.mjs`）。改动为内部收口，不改变对外行为，不 bump 版本线。

## 0.1.0-alpha.1

- 新增知识库服务：库对象、入库规则、会话与文档/切分块/向量记录，两个 storage domain（`workdsh_knowledge_bases` single layout、`workdsh_knowledge_docs` per-record + `invalidRecords: 'backup-and-skip'`）。
- 文档正文所有权归 library，经 `workdshLibrary` 注入桥接；本包不复制正文存储，也不随包分发模型资产。
- 入库规则与切分引擎：按规则切分、预览不写库、重切与重试路径。
- 检索与问答：BM25（含 CJK 分词）+ 向量持久化 + 混合融合，支持引用回传；embedding/rerank 经 CredentialRef 解析，不明文落盘。
- 提供六个模型工具（`kb_create`/`kb_upload`/`kb_status`/`kb_retry`/`kb_search`/`kb_ask`）与知识库页面（`main` 面板 + `sidebar.panellist` + `settings.section`），会话隔离。
- 提供 `/knowledge/mcp` 对外 MCP 端点（Streamable HTTP，Bearer 鉴权）与页面管理 Remote `/api/workdsh-knowledge`。
- 补齐装配声明：`cordis.patch.yml`、`dsh.bundle.patch`、`dsh.client`；登记第三方依赖声明 `THIRD-PARTY-NOTICES.md`。
