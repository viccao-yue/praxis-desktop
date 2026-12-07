# Changelog — workdsh-plugin-official-writing

模块版本线：`0.1`（见 [docs/MODULE-VERSIONS.md](../../../docs/MODULE-VERSIONS.md)）。包版本 `0.1.0-alpha.*` 与模块线对齐；页面、任务与切片不单独建立产品版本。

## 0.1.0-alpha.34（2026-11-23）— 治理探测竞态修复：inject 惰性桥替换 reflect 宽限期轮询

- **问题**：团队版 identity 实测晚于本插件 `[Service.init]`，init 的 `ctx.reflect.get` 一次性探测误判 single-user 后，α.28 引入的 30s reflect 宽限期轮询依赖 `ctx.reflect` 兜底——但 reflect 看不到兄弟插件 scope 的服务（OCR 治理桥 2026-11-06 同款教训），团队部署下轮询可能永远探不到 identity，误判不自愈（历史记录共用锚点 actor、跨账号不隔离）。
- **修复**（OCR 治理桥同款「reflect 探测 + inject 惰性桥」双通道）：
  - [index.ts](src/index.ts) 新增非等待子插件 `workdsh-official-writing-governance-bridge`：`inject: ['workdshIdentity','workdshOfficialWriting']`，identity 经官方 inject 跨 scope 解析到场即 `apply` 调 `attachGovernance`（单人版无治理栈时该 scope 永远 pending 且不阻塞主 fiber）。
  - [official-writing-service.ts](src/services/official-writing-service.ts) 新增 `attachGovernance(identity)`：single-user 在场时经 `upgradeTo` 原位升级 governed（只升不降，不打断已开始的运行），已 governed 时幂等。
  - [governance/adapter.ts](src/governance/adapter.ts) 删除 `pollOwGovernanceUpgrade`（reflect 轮询通道退役）；init 的 reflect 探测保留为通道一。
- **验证**：typecheck 通过、单测 200/200、build exit=0；部署 10.10.1.61 重启后 journal 实证竞态真实存在且被桥接补位：`identity service absent at init` 后出现 `[workdsh:official-writing] apply: workdshIdentity resolved via inject` + `governed mode attached via inject bridge`。部署与回归明细见 STATUS 2026-11-23（一百八十七）。

## 0.1.0-alpha.33（2026-11-17）— 去除优化完成后的顶部提示（用户指令）

- 去除优化完成后的顶部提示「优化完成：由第X版优化而来。」（[WritingPanel.tsx](file:///c:/Users/PC/Desktop/Praxis/packages/plugins/official-writing/src/client/WritingPanel.tsx) 任务结算分支统一清空 notice）；草稿卡 hint「第X版 · 修订 N（由第Y版优化而来）」保留，来源信息不丢失。
- 其余功能、导出、生成与改写链路不变。

## 0.1.0-alpha.32（2026-11-17）— 去除顶部与栏目标题旁的提示文案（用户指令）

- 去除生成完成后的顶部提示「草稿已生成：第X版。」（[WritingPanel.tsx](file:///c:/Users/PC/Desktop/Praxis/packages/plugins/official-writing/src/client/WritingPanel.tsx) 任务结算分支清空 notice；优化完成提示不变）。
- 去除「类型与主题」标题旁「当前会话：…」（有会话时不再显示；未建会话的引导文案保留）。
- 去除「提纲」标题旁「当前提纲（仅保存最新一份）」（空态说明保留）。
- 其余功能、导出、生成与改写链路不变。

## 0.1.0-alpha.31（2026-11-16）— 公文生成不输出【引用N】标记 + 单人/团队版样式统一（用户指令）

- 用户反馈：单人版生成的公文带「【引用x】」提示语；单人版与团队版导出样式不一致。
- 引用标记修复（三层收口）：
  1. 改写/优化提示词 `REWRITE_SYSTEM_PROMPT` 补禁令（此前只有起草提示词有）——
     源文带标记时模型不再沿用；
  2. **存量记录读取投影**：`getRecord` 与 `exportRecordDocument` 统一经
     `stripRecordCitationMarks` 剥离 `rewriteResult.content` 中的标记——写入层
     剥离上线前落库的存量改写记录，在历史回看与导出也不再显示标记
     （`sourceContent` 是用户原始输入，不剥；存储只增不改）；
  3. 既有防线不变：起草提示词禁令 + `modelTextToBlocks` 解析前剥离 +
     `validateDraftContent`/`rewriteFromText` 写入剥离 + 草稿读取投影。
- 单人/团队样式统一：两版走同一份导出代码（`ORG_GB9704_OVERRIDES` 机关模板 +
  同一 `documentDocx` 生成链），样式差异来自单人版安装的插件包版本落后；
  本包 α.31 与团队版同源发布，单人版安装同一 tgz 即对齐。
- 测试 200/200：新增模型产出含标记解析前剥离、存量改写记录读取/导出剥离
  （经存储层直写模拟存量数据）。

## 0.1.0-alpha.30（2026-11-16）— 修复导出正文被加粗（用户指令）

- 根因：`toOfficeBlocks` 以 `level >= 3` 决定加粗，而「1.……」「（1）……」这类
  编号行会被块分类器判为三/四级标题。整句正文落三级标题后随之被整段加粗
  （真机导出件实证：连续多段纯仿宋正文带 `<w:b/>`）。
- 修复：加粗改由字体参数 `headingFonts.*.bold` 决定，机关模板三/四级标题
  `bold: false`（GB/T 9704 三层及以下标题用仿宋，标准未要求加粗）；静默丢弃
  分类器对编号正文的误判加粗，字体字号区分照旧（黑体/楷体_GB2312/仿宋三号）。
- 新增导出测试：一至四级标题与正文全部无 `bold` 标记，三级/四级仍为仿宋三号。

## 0.1.0-alpha.29（2026-11-16）— 导出标题句与正文同段混排的字体区分（用户指令）

- 修复混排段整段落楷体的问题：草稿中「（一）标题句。正文继续……」这类标题与
  正文同段的块，此前整段按二级标题字体导出。现在首个句号（含）之前为标题句
  落标题字体，其余正文回落仿宋_GB2312 三号（不带标题加粗）；句号后无内容的
  整块保持纯标题。一级（黑体）/三级（仿宋）混排同规则拆分。
- 二级标题字体由「楷体」改为「楷体_GB2312」（用户样例明确要求，三号不变）。
- 新增混排拆分导出测试（含纯标题不拆用例）。

## 0.1.0-alpha.28（2026-11-16）— 修复团队部署下公文历史跨账号可见（用户指令）

- 真机实证根因：owner 与 member 两个账号登录后 `sessions.list` 返回完全相同
  的会话，存量 95 个会话 owner 全为 `owner`——装配期一次性探测时治理 identity
  尚未装配（实测与 office 同窗口迟到），公文落 single-user 固定锚点 actor 且
  运行中不切模式 → 所有浏览器账号共用一个 actor。
- 修复沿用 office 插件已定案的宽限期升级先例：`SingleUserOwAdapter` 增加
  `upgradeTo`（只升不降），新增 `pollOwGovernanceUpgrade`——single-user 启动后
  30s 内每秒重探 `workdshIdentity`，到场原位升级 governed（升级日志走 console
  与 office 对齐，journal 可见）。governed 后页面 actor 按 /api gate 的账号
  cookie 每请求解析（identity-account 请求作用域），各账号只读写自己的记录。
- 移除旧的「检测到 identity 请重启」提示轮询（重启无法改变装配顺序，提示无效）。
- 数据边界（如实登记）：升级前以锚点属主落库的存量记录按归属保留（属主账号
  可见），不回填改写；成员此前创建但被记到锚点属主的历史无法安全重归属。

## 0.1.0-alpha.27（2026-11-16）— 公文导出 Word 版式按机关模板重排（用户指令）

- **机关模板**（[layout/gb9704.ts](file:///c:/Users/PC/Desktop/Praxis/packages/plugins/official-writing/src/layout/gb9704.ts) `ORG_GB9704_OVERRIDES`，公文导出默认、可被显式覆盖）：页边距 上 3 / 下 2.5 / 左 2.9 / 右 2.7 cm；全文行距固定值 30 磅；版心 154×242mm，23 行 × 27 字（validate 覆盖校验通过）。
- **导出块重排**（[official-writing-service.ts](file:///c:/Users/PC/Desktop/Praxis/packages/plugins/official-writing/src/services/official-writing-service.ts) `toOfficeBlocks`）：
  - 标题前空 4 行；公文标题居中方正小标宋简体二号；一级标题黑体三号、二级标题楷体三号、三/四级仿宋加粗（以 run 字体落格式，避开 office 通用 Heading 样式的内置加粗/字号）；正文仿宋_GB2312 三号 + 首行缩进 2 字（版式层）；
  - 主送机关顶格；附件说明正文下空 1 行、左空 2 字符（字体同正文）；文后附件标题行「附件1」黑体三号顶格、其下首行按公文标题格式；联系人行居中（落款下方）；抄送行「抄送」无缩进、悬挂缩进 3 字使续行对齐冒号；
  - 页码沿用国标默认：页脚外侧、宋体四号、一字线。
- **依赖**：contracts 0.1.0-alpha.25（`OfficeParagraphStyle.indentChars/hangingChars`）+ office 0.1.0-alpha.13（生成链消费）。
- **已知未实现**：「最后一页只有落款加一行（此页无正文）」依赖 Word 分页感知，生成期无法判定；文后附件另起一页（无分页符契约）同样后置。

## 0.1.0-alpha.26（2026-11-16）— 优化来源持久化到草稿 hint（用户反馈）

- **契约增补**（contracts 0.1.0-alpha.24）：`Draft` 新增可选 `optimizedFrom?: number`——优化生成的新版本记录来源稿号；非破坏增量，存量记录缺省。
- **链路**：optimizeDraft → `createDraft({ optimizedFrom: head.number })` → 存储记录/读取投影透传 → 草稿卡 hint 持久显示「第十版 · 修订 1（由第X版优化而来）」——不依赖短暂 toast；「优化完成：由第X版优化而来。」toast 保留。
- 人工编辑修订（appendDraftRevision）沿用来源：修订负载不带 optimizedFrom，修订记录沿用草稿头字段，来源随版本保留。

## 0.1.0-alpha.25（2026-11-16）— 优化落新草稿版本并跳转显示（用户指令）

- **需求变更**：优化不再落当前版本的新修订，改为落**新的草稿版本**（新稿号、修订 1）——[official-writing-service.ts](file:///c:/Users/PC/Desktop/Praxis/packages/plugins/official-writing/src/services/official-writing-service.ts) `optimizeDraft` 改用 `store.createDraft`（引用沿用 + 复检报告绑定新稿；乐观并发仍校验来源修订）。
- 结算后按服务端 currentDraftId **自动跳转显示最新版**，提示「优化完成：由第X版优化而来。」（来源版本取任务输入快照的来源稿号）；提示「草稿已生成：第X版。」不变。
- 优化弹框文案更新为「将优化当前选中的第X版（修订 N）并落为新的草稿版本。」。

## 0.1.0-alpha.24（2026-11-16）— 版面切换三项修复（用户实测反馈）

- **修复：生成初稿完成后页面停留在旧版本**——根因是 `loadSessionObjects`/openSessionItem 用客户端旧会话快照的 `currentDraftId` 选稿（服务端已把指针绑到新稿）；改为随 draftsList 一并重读 `sessionsList`，按服务端最新指针选中。生成完成自动切到新版本；优化完成切到被优化版本的最新修订。
- **优化提示带版本来源**：结算通知区分生成/优化——「草稿已生成：第三版。」「优化完成：由第二版优化而来。」；优化弹框提示改为「将优化当前选中的第X版（修订 N），结合优化方向落新修订。」。
- **版面按钮样式对齐**：去除小号/品牌色描边等自定义样式，与「人工编辑/优化」同用 secondaryButtonStyle（同尺寸同边框）；选中态用页签同款 `interactive-bg-selected` 底色 + 加粗，不再使用蓝色描边。

## 0.1.0-alpha.23（2026-11-16）— 草稿版面切换：多版本并存可对比（用户指令）

- [WritingPanel] 草稿卡按钮行下新增「版面」切换行：列出会话全部草稿版本（第一版/第二版…中文序数，按稿号升序），点击切换展示的版本并退出编辑态；选中版本高亮（interactive-bg-selected + 品牌色描边）。
- 版本语义：生成初稿每次落**新稿号草稿**（存储层本就只增不覆盖，此前 UI 只显示 currentDraftId 一篇造成「覆盖」观感）；生成完成后自动切到新版本；人工编辑与优化作用于**当前选中版本**（optimize 落该稿号新修订，修订号随 hint 展示）。
- 草稿卡 hint 由「第 N 稿 · 修订 M」改为「第一版 · 修订 M」；ManualEditPanel key 加入草稿 id，切版本重置编辑器不串稿。
- 原有功能不受影响：复制/导出作用于选中版本，任务结算刷新保持 currentDraftId 优先语义。

## 0.1.0-alpha.22（2026-11-16）— 历史记录成文时间 + 正文不显示引用标记（用户指令）

- [WritingPanel] 历史记录条目「标签 + 成文时间」两行展示（`YYYY-MM-DD HH:mm`）：写作会话取 `session.updatedAt`（草稿落定时刷新）、改写/检查记录取 `record.createdAt`（完成落库时间）；运行中/失败条目不显示，完成后由落库条目展示。
- 正文不显示「【引用N】」等引用标记（引用来源仍以 citations 元数据绑定，材料引用面板照常）：domain 新增 `stripCitationMarks`（逐行剥离标记、丢弃剥空行），`createDraft` 写入规范化（全剥空拒绝）；store `toDraftDto` 读取投影剥离（存量修订展示/复制/人工编辑/导出全链无标记，存储只增不改）；`modelTextToBlocks` 解析前剥离；改写结果落库前剥离。
- 提示词与工具指引改为禁止正文写引用标记：compose system 第 7 条、`DEFAULT_CITE_INSTRUCTION`、有材料写作要求行、structured-blocks 块指引、ow_draft/ow_cite 指引与回执。
- 测试：新增剥离行为领域测试；compose 提示词 2 项与 export AC8 断言按新口径更新；196/196 通过，typecheck 通过。

## 0.1.0-alpha.21（2026-11-11）— 材料引用来源按插件在场性显示（用户指令）

- 新增页面桥端点 `materials.availability`（[official-writing-service.ts] `collaboratorAvailability()`）：知识库/资料库协作服务在场检测。
- [MaterialReferencePanel] 按可用性渲染：知识库缺席 → 隐藏「知识库」单选并跳过 bases 加载；资料库缺席 → 隐藏「资料库」单选；两者皆缺 → 材料引用框只显示「请先安装知识库或资料库插件」提示，隐藏全部检索/选定/说明 UI。被隐藏来源为当前选中时自动切到可用来源（仍走宿主受控回调，无第二状态）。
- 测试：OW-10 装配端点数 28→29；195/195 通过。

## 0.1.0-alpha.20（2026-11-10）— office 生成能力内联进本体，启动即装配（用户指令：不要兜底/候选链/等待）

### 变更

- **office 源码 + exceljs 依赖树全部内联进本插件 dist**（esbuild alias office src；此前「exceljs 内联破坏加载器」为误判——alpha.12 内联真机部署实际成功，元凶是治理硬注入）。dist 25MB，外部导入仅 node 内建；tgz 9.5MB，无嵌套 node_modules、无运行时依赖下载。
- apply 启动时：`workdshOfficeContent` 已在场（团队版独立 office）→ 让位；否则**立即** `ctx.plugin({name:"workdsh-office-bundled", inject, apply})` 装配包内 office——无 30s 宽限、无轮询、无候选链、无动态 import。装配后 `attachCollaborator("office")` 即刻挂上，导出开箱可用。
- office apply 加幂等守卫（`workdshOfficeContent` 已提供即让位），团队双插件并存安全。
- [build-official-writing.mjs]：`external: []` + ttf binary loader + `createRequire` banner（内联 CJS 的动态 require 桥）。
- 测试 host 构建（remote.test.mjs）与生产打包对齐（alias + ttf loader + banner）。

### 验证

- typecheck 通过；OW 测试 **195/195**；dist 复核（office/exceljs 内联、无动态 office import、外部导入仅 node 内建）；解包直导 dist 冒烟 OK。
- 10.10.1.61 部署 alpha.20（备份 ow-a20-*）：active、8518 200、journal 仅一条 `office governance mode`（独立 office 在场，包内副本让位）、无激活错误。

## 0.1.0-alpha.19（2026-11-10）— 单人版兜底激活修复：file: URL 直载 vendored office

### 修复

- **单人版装 alpha.18 后导出仍 `ow/office-unavailable`**：兜底激活的动态 `import("workdsh-plugin-office")` 在 harness 自定义加载器下失败——加载器对裸包名的解析只查 profile/安装锚点，看不到插件包内部 vendored 的嵌套 `node_modules`（原生 Node 冒烟通过造成误判）。现改为候选链：① `new URL("../node_modules/workdsh-plugin-office/dist/index.js", import.meta.url)` **file: URL 按文件路径直载包内副本**（office dist 内部 `import "exceljs"` 从其自身位置向上解析命中包内 exceljs）；② 裸包名后备（pnpm 布局等包名可解析环境）。逐候选尝试，成功日志标注路径，全部失败告警保留 `ow/office-unavailable` 明确失败。

### 验证

- typecheck 通过；OW 测试 195/195；dist 复核（file-url 字符串 + 变量动态 import 保留）；suite 打包预检 + 解包冒烟（vendored office apply/inject/name）通过。
- 10.10.1.61 部署 alpha.19：active、8518 200、office governed 升级正常，无 `bundled office activated`（独立 office 在场兜底沉默）、无激活错误。

## 0.1.0-alpha.18（2026-11-10）— 单包交付：公文生成插件只装一个包即完整可用

### 变更

- **单包交付（用户要求）**：tgz 内嵌 vendored `workdsh-plugin-office`（office alpha.12，含其 exceljs 依赖树，offic 包本身自包含）。运行时 [index.ts] `activateBundledOfficeFallback`：30s 宽限探测 `workdshOfficeContent`（registry reflect 全局可见）——环境已装独立 office（团队版）→ 兜底沉默；宽限结束仍缺席（单人版只装本包）→ 经官方插件入口 `ctx.plugin({inject, apply, name})` 激活包内副本（非隐藏 applyX，effect 托管可撤销），公文导出开箱可用；激活失败仅告警，导出保持 `ow/office-unavailable` 明确失败。
- `import("workdsh-plugin-office")` 动态外置（[build-official-writing.mjs](scripts) external），打包由 [pack-ow-suite.py] 注入 vendored 副本；类型面不横向导入插件内部实现（仅动态 import 入口形状）。
- office 自有客户端 UI（文件预览等）仍属独立 office 包：只装本包时导出可用、office 页面不出现；需要完整 office 页面再加装 office alpha.12。

### 验证

- typecheck 通过；OW 测试 195/195；office governance verify（single-user 锚点 + 宽限期升级 governed）PASS。
- 10.10.1.61 部署 alpha.18（备份 ow-a18-*）：active、8518 200、journal `office single-user → upgraded to governed`，**无** `bundled office activated`（独立 office 在场兜底沉默）、无 did not activate / failed to import。
- 冒烟：解包目录 node 运行动态 import 命中 vendored office（exports: apply,inject,name）。

## 0.1.0-alpha.17（2026-11-10）— 移除思考等级诊断卡片；单人版关闭思考自动登记（对齐团队版）

### 变更

- **移除 alpha.16 思考等级诊断卡片**（用户指令）：删除侧栏卡片组件、`diag.effort` 页面桥端点、服务端 `diagnoseEffort()` 与客户端 `diagnosticsEffort()`。
- **单人版「关闭思考」自动登记（对齐团队版行为，用户指令）**：单人环境设置页手动录入的模型不声明推理等级，`off` 被运行时拒绝 → 降档后端点仍思考（关思考 90s vs 团队 20s 的根因）。现服务在 single-user 模式下探测到 off 不可用时，经官方 `settingsController`（admin 模型配置页同一官方写通道）向 `llm-pi-ai` 用户层热写补齐模型条目：`reasoningEfforts: { off: null, high: high }` + Qwen 端点 compat（`thinkingFormat: qwen-chat-template`、`supportsDeveloperRole/supportsFinishReason: false`，已有字段不覆盖）——与团队版部署补丁同款。写入后复核 off 被接受，并以一次极小真实流验证端点确实不再输出思考增量；复核不通过则整体回滚原 models 数组，退回原降档策略。governed 模式绝不代写（模型配置归组织管理页）；每进程每模型仅尝试一次。

### 验证

- `typecheck` 通过；`test` 全部通过（探测降级用例在单人模式下走新路径但因 settingsController 缺席自动跳过，行为不变）；部署 10.10.1.61 团队版回归 + 真机关思考验证。

## 0.1.0-alpha.16（2026-11-10）— 思考等级诊断卡片（单人版专用，仅公文插件内）

### 新增

- **思考等级诊断卡片**（侧栏底部入口）：一键只读探测默认模型实际接受的推理力度档位（`off → minimal → low → medium → high → max` 逐档校验，不发起模型请求）；`off/minimal` 可用 → 显示「✓ 关闭思考可用」；不可用 → 明确告知「该模型登记不接受 off/minimal，关闭思考时只能按最低档生成、模型仍会思考」，并给出**可一键复制的官方登记片段**（`cordis.patch.yml` 的 `reasoningEfforts` 声明，`off` 留空 + `high`，附 Qwen 端点 `compat.thinkingFormat` 三选一提示），用户粘贴后重启即生效。
- 服务端 `diagnoseEffort()`（只读）+ 页面桥端点 `diag.effort` + 客户端 `diagnosticsEffort()`。

### 边界说明（2026-11-10 用户确认）

- **不改团队版**、不改宿主、不改官方设置存储：官方设置段无公开写 API；`registerConfigurableProviders` 只是登记描述符（profile 仍在设置存储），抢注 provider 会形成第二套真源——均不做。
- 插件内关思考的极限 = 探测后显式传模型登记接受的最低不思考档（off/minimal）；登记不含 off 时插件无法在 wire 层关闭思考（官方 `GenerateOptions` 唯一思考参数是 `reasoningEffort`）。

### 验证

- `typecheck` 通过；`test` 全部通过（含探测降级序列与缓存断言）。**未部署团队服务器**（用户指令：不修改团队版）。

## 0.1.0-alpha.15（2026-11-10）— 探测诊断日志 + minimal 候选档（单人/团队耗时差异排查）

### 变更

- **探测诊断日志**：`resolveSupportedEffort` 每次探测后经 console 输出 `[workdsh:official-writing] reasoning effort probe <provider>/<model> thinking=<bool>: selected=<档位>`——单人/团队生成耗时差异的关键证据（两环境插件代码相同，差异在模型登记：团队版 off 被接受 → 不思考；单人版 off 被拒 → 降 low/minimal 仍思考）。用户可从 journal 确认单人环境实际选择的档位。
- **关思考候选增加 `minimal`**：探测序列 `off → minimal → low`（off/minimal 均为「不思考或最小思考」档，优于直接 low）。

### 排查结论（用户报：单人关思考 90s vs 团队 20s）

两环境公文插件代码**完全相同**（同一 tgz）；差异在官方模型登记——团队版 Qwen 登记接受 `off`（探测显式传 off，不思考，20s）；单人版 `off` 被拒（模型登记未含 off，推测 reasoningEfforts 登记 `["low","medium","high"]` 或等价形态），探测降级 `low` → 模型仍思考 → 90s。**建议用户在单人版「组织管理 → 模型配置」核对该模型推理力度登记：补入 off（或清空自定义登记）即可与团队版一致**。journal 诊断行可确认。

### 验证

- `typecheck` 通过；`test` **195/195 通过**（降级用例探测序列断言更新为 off → minimal → low）。

## 0.1.0-alpha.14（2026-11-10）— reasoningEffort 探测显式化：修复思考开/关耗时相同

### 修复

- **开关深度思考生成耗时相同（用户实测反馈）**：alpha.13 的关思考=省略参数策略在用户单人环境仍不生效——官方运行时对省略的请求会用适配器默认等级补齐再校验（`effective = requested ?? reasoning.defaultEffort`），省略被补成默认思考档，开/关都在思考、耗时一致。修复：生成前用官方 `LlmRuntime.resolveCallConfig`（0.1.7-alpha.1 公开方法）**探测模型实际接受的等级并显式传入**——关思考优先 `off`（真正不思考），off 被拒退最低档 `low`；开思考优先 `high`，退 `max`/`medium`/`low`；探测结果按 provider/model/开关缓存（每次进程只探一次）。旧运行时无探测面时退回 alpha.13 行为（开=high+流式降档、关=省略）。流式阶段被拒仍保留一档降级兜底。

### 验证

- `typecheck` 通过；`test` **195/195 通过**（重写思考开关用例：探测后显式 off/high；新增探测降级用例：off→low、high→max→medium→low 降级序列与探测缓存断言；无探测面旧版兼容用例）。

## 0.1.0-alpha.13（2026-11-10）— 安装提示语精简 + reasoningEffort 被拒降级序列

### 修复

- **安装提示语**：`description` 从「公文写作插件（D18/P1-14）：GB/T 9704-2012 版式引擎与语言规范化，纯 TypeScript，零外部进程」精简为「公文写作插件」，与其他插件安装展示一致。
- **单人版生成 `UNSUPPORTED_REASONING_EFFORT`（思考开/关均失败的二次修复）**：alpha.12 修复仅省略显式参数，用户环境仍报 off——不同 dsh 版本/适配器对 reasoningEffort 的校验面不一致（运行时可能把缺省用适配器默认等级补齐后再校验，锁版本源码核实 `resolveCallWithInfo`：`effective = requested ?? reasoning.defaultEffort`）。修复：`streamCompletion` 改为**降级序列重试**——思考开 `[high → 省略 → low]`、思考关 `[省略 → low]`，仅在错误码为 `UNSUPPORTED_REASONING_EFFORT` 时重试（同时识别抛出的 LlmError 与流式 finish chunk failure 两条路径），其余错误原样抛出；全部被拒时抛首个原始错误。最后一档 `low` 偏离「关思考」语义但优于整体失败；正常环境（省略/显式均可接受）首档即命中，行为与 alpha.12 一致。

### 验证

- `typecheck` 通过；`test` **194/194 通过**（新增降级序列用例：开思考 high→省略→low、关思考 省略→low 的实际调用序列断言）。

## 0.1.0-alpha.12（2026-11-09/10）— 治理栈可选化 + 单人模式降级（governance-optional）

### 修复（2026-11-10 追记）

- **单人版生成报错 `UNSUPPORTED_REASONING_EFFORT`**（团队版正常）：思考关闭时此前显式传 `reasoningEffort: "off"`，部分提供方模型（如 openai 兼容通道的 Qwen）未在模型配置登记 `reasoningEfforts`，被官方路由层拒绝。修复：思考关=**省略参数**（不发 reasoning_effort 字段，模型默认不思考；团队版行为不变），思考开仍传 `high`（未登记模型上仍可能被拒，属显式选择）。实测依据（官方 config-catalog：`reasoningEfforts?: false | PiAiReasoningEfforts`、"Whether the endpoint accepts reasoning_effort; openai-completions"）。

### 变更

- **`workdshIdentity` 硬依赖移除**：顶层（原 L82）、tools scope、remote scope 三处硬注入全部移除——不装身份底座（identity-account）时公文插件完整激活，单人即装即用，不再 `pending(waiting for services: workdshIdentity)`；移除 `ow/identity-missing` 抛错路径。
- **插件本地 GovernanceAdapter**（`src/governance/adapter.ts`，沿用 knowledge 已定案的插件本地同构类型模式，不入 contracts）：`GovernedOwAdapter`（identity.resolve / profile 组装路径原样搬迁）与 `SingleUserOwAdapter`（固定 actor `local-owner`/`local`）双实现；业务代码（工具 actor 解析、页面桥 actor 解析）统一只经 `OfficialWritingService.governance` 访问，不再触碰 `ctx.workdshIdentity`。
- **装配期一次性模式探测**（母方案 §4.2 选定机制）：`[Service.init]` 用 `ctx.reflect.get('workdshIdentity', false)` 探测，缓存 `mode: 'governed' | 'single-user'`，启动日志输出模式声明与 single-user 锚点；后装底座不切模式，仅 30s 轮询输出 restart 提示（effect 可完整撤销）。
- **存量 owner 兼容锚点**（母方案 §5）：single-user 启动时从本插件存储域存量会话记录最常见 owner 确定性推导锚点（空库取固定 `local-owner`/`local`），governed ↔ single-user 切换不丢数据可见性，免持久化。
- **工具 actor 解析**（ow-tools `resolveSessionActor`）：走 adapter——governed 保留 `ow/session-required` 语义（sessionId 由 `exec.agent` 派生）；single-user 固定锚点 actor，伪造主体照旧无效（服务端派生）。
- **页面桥 actor 解析**（index.ts `registerOfficialWritingConnection`）：同样走 adapter（governed = `identity.profile()` 组装路径原样搬迁，requestId 保持 `ow-ui-*`）——此前遗漏此点会导致移除注入后 Web UI 全挂。
- **打包完全独立**（对齐 knowledge alpha.33 / OCR alpha.14 打法，2026-11-09 修复用户环境 `failed to import`）：`scripts/build-official-writing.mjs` 以 esbuild 将 `src/index.ts` 打成 ESM 单文件覆盖 `dist/index.js`，**`external: []` 全内联**——cordis / dsh-storage-domain / dsh-tools / workdsh-contracts / zod 全部打进 bundle（实测外部导入仅剩 node 内建模块）。首版曾保留 cordis/dsh-* external，在按 MANIFEST 解包方式安装（非独立 pnpm 树）的单人环境无法解析宿主 peer 包，Loader `import()` 抛错报 `failed to import`——已修复为全内联；cordis 符号 Symbol.for 全局注册表，Service 双拷贝安全（核实注记见 build-knowledge.mjs）。`peerDependencies` 保留为 `*`（安装不限制版本）。tsc 产物保留 .d.ts 类型面。

### 兼容性

- 装了底座时行为与现状完全一致（governed 路径零改动）；单人不装底座即可用（无授权/审计面——本插件本就未依赖 access/audit，不涉及 MCP 固定 Token 机制）。
- 团队服务器部署与双模式回归实测见 [docs/STATUS.md](../../../docs/STATUS.md) 对应轮次。

### 验证

- `typecheck` 通过；`test` **193/193 通过**（新增 single-user 用例：identity 缺失时固定锚点 actor 全链路走通、锚点 owner 断言；governed 回归零改动）。`build` 产物 dist/index.js 自包含校验通过；实机部署见 STATUS。

## 0.1.0-alpha.11（2026-11-04）— 引用完整性：整篇直引 + 材料预算（方案 B）

### 变更

- **整篇直引一等化**：生成时按 `assetId|revisionId` 对选定引用分组，经公开契约 `library.readText` 取整篇固定修订文本注入提示词（知识库与资料库同源——正文真源都在 library，`KbCitation.assetId` 已存在）；同文档多条 chunk 命中合并为一篇、引用编号唯一。读取失败回落摘录拼接（≤1200 码点），单篇读取失败不中断生成。
- **材料预算跟随组织配置**（延续 alpha.10 原则，不硬编码）：总预算 = `llm.resolveModelInfo → context.contextWindow × 0.5 × 1.2 字/token`，钳制 8k~64k 字（`materialBudgetChars`）；窗口不可读回落 24k 字。超出预算**先减篇数、不减内容**——被排除篇目在提示词尾部明确声明「未纳入、不作为事实依据」，不静默截断；全部装不下的极端情况回落首篇摘录。
- **超预算单篇结构化压缩**（关思考）：引用材料提取「数据指标 / 已完成 / 存在问题 / 下一步安排」四类要点；仿写范文总结「结构骨架 / 标题层级 / 开头结尾 / 语言风格」风格要点（不照抄具体数据）。压缩稿在提示词带「（要点压缩稿）/（风格要点总结）」标注；压缩失败回落摘录。
- **检索展示**（需求④）：资料库候选摘要改为「文档前几行」（readText 前 3 行 ≤200 码点，pre-wrap 保留换行），命中间片段不再是主信息；知识库候选仍按 chunk 展示。选定语义不变：资料库整篇（chunkId=revisionId）、知识库 chunk 级；草稿引用绑定身份不变。
- 纯函数层新增 `ComposeMaterial`（citation+content+compressed）、`selectMaterialsByBudget`、`buildMaterialCompressPrompt`、`materialBudgetChars`；`buildComposePrompt` 不再截断材料内容。

### 验证

- `typecheck` 通过；`test` **193/193 通过**（新增：全文不截断+压缩稿标注、omitted 声明行、预算选择先减篇数、预算公式/clamp/回落、压缩提示词双形态）；`build` 与实机部署见 STATUS。

## 0.1.0-alpha.10（2026-11-04）— 输出上限跟随组织模型配置（修复开思考 max-tokens 空正文失败）+ 成功后旧失败横幅残留

### 变更

- **不传 `maxTokens`**（用户决定）：`streamCompletion` 不再硬编码 4096/8192 输出上限，改为跟随「组织管理 → 模型配置」的提供方输出上限登记（官方 `llm.stream` 公开参数缺省路径）。此前硬编码预算导致开深度思考时推理 + 正文打满 8192、正文 0 字触发 `ow/model-failed`（十月份工作总结会话连续失败根因）。
- **失败态只看最新任务**（2026-11-04 追加）：WritingPanel 会话失败徽标与「生成失败」横幅改为只取该会话**最新一次**写作任务——旧失败记录在新任务成功后视为过期，不再残留提示。
- `reasoningEffort` 深度思考映射（关=off / 开=high）不变；`finish=max-tokens` 降级与截断告警逻辑不变。

### 验证

- `typecheck` 通过；`test` **186/186 通过**（更新思考开关映射用例：两种模式均不传 maxTokens）；`build` 与实机部署见 STATUS。

## 0.1.0-alpha.9（2026-11-04）— 详细内容（事由）字段：主题装不下的完整背景说明

### 变更

- **表单**（DocTypeSubjectForm）：文种/主题下方新增「详细内容（事由，可选）」多行输入框（rows=5），placeholder 引导补充背景、时间范围、重点要求（如领导批示、科室与时限）；计数 `/2000 字`，超限标红提示且无法生成；主题 120 上限不变。
- **提示词**（compose.ts）：`subjectDetail` 非空时注入独立区块「详细内容（事由补充说明，主题装不下的完整背景、数据与要求）」+ 优先级行「与参考资料冲突时，以详细内容为准」；留白/缺省不注入，旧调用零兼容成本（contracts 不动）。
- **链路**：快照 schema / 任务记录 / `drafts.compose` / `tasks.start` 全链路加性可选字段 `subjectDetail`（≤2000 码点，schema 与端点层校验拒绝超限），随输入快照实时保存、点开会话回填。
- **UI 细节**：页签空白切换与新建会话两处重置均清空详细内容；提示词层不静默截断用户输入。

### 验证

- `typecheck` 通过；`test` **186/186 通过**（新增：详细内容注入+材料共存、留白/缺省不注入、超限不截断由存储/端点层拒绝、表单回显/字数/超限标红）；`build` 与实机部署见 STATUS。

## 0.1.0-alpha.8（2026-11-04）— 材料引用双模式（引用 / 仿写），contracts alpha.22

### 变更

- **契约**（contracts `0.1.0-alpha.22`，非破坏增量）：`KbCitation` 新增可选 `role?: "cite" | "imitate"`——`cite`＝参考资料（引用原文数据、句末【引用N】标注），`imitate`＝仿写范文（只仿结构骨架与文风，禁用范文数据）。缺省/非法按 `cite`，旧调用方零兼容成本。
- **提示词**（compose.ts）：材料按角色分区——范文区块（`[范文M]` 独立编号，不参与引用占位；摘录上限放宽至 4000 码点）+ 参考资料区块（`[材料N]`，行为与旧版一致）。两种模式各带独立说明：引用说明（沿用 `materialInstruction`，缺省注入默认「优先引用原文数据并句末标注」）、仿写说明（新增 `imitateInstruction`，缺省为用户指定指令「只仿结构骨架、标题层级、开头结尾、数字与套话表述习惯；禁止沿用数据与事项」）。说明可同时编辑、随输入快照实时保存。
- **链路**：快照 schema / 任务记录 / `drafts.compose` / `tasks.start` 全链路加性透传 `imitateInstruction` 与 citations role（index.ts 快照校验、parseCitations、domain.ts zod schema、writing-store、service、management.ts、task-store）。
- **UI**：MaterialReferencePanel 已选材料逐份「引用 / 仿写」标签切换（模式跟材料走，两库混选均可），引用说明与仿写说明两个独立输入框。

### 限制（如实登记）

- 范文以 citation 携带的摘录注入（library 命中为文档级片段）；当前 library/kb 公开面无「按 documentId 读整篇正文」方法，整篇直引待补公开读取面后实现（见 plan.md 第十三轮复用记录）。

### 验证

- `typecheck` 通过；`test` **182/182 通过**（新增：双模式分区编号互不干扰、默认/自定义说明注入、无范文不出范文区块）；`build` 见 STATUS。
- 实机部署验收：见 STATUS 本轮条目。

## 0.1.0-alpha.7（2026-11-03）— 生成任务流式进度预览（单次调用，不分段）

在 alpha.6 耗时优化之上补齐「等待可感知」：单次模型调用不改，`text-delta` 增量经任务投影透出，三页运行中实时预览部分正文。

### 变更

- **服务端**：`streamCompletion` 增可选 `onProgress(partial)` 回调——首个增量立即上报，其后按 800ms / 256 字节流节流（`PROGRESS_EMIT_MS/CHARS`）；`composeDraft/optimizeDraft/rewriteFromText/checkDocumentText` 透传；任务运行器把部分文本写入内存进度表 `taskProgress`（taskId → 文本），**不落任务表**，终态 `finally` 清除。`getGenerationTask` / `listGenerationTasks` 对运行中任务合并 `progressText`（尾部 4000 字截断 `PROGRESS_TEXT_CAP` 控制轮询载荷），终态任务投影无进度字段。
- **客户端**：`GenerationTaskView`/`OwTask`/两页 TaskState 增 `progressText`；共享 `ProgressPreview` 组件（muted「正在生成…（已出 N 字预览）」+ 尾部正文框， maxHeight 160 滚动，纯展示不参与编辑/导出）；写作页（生成/优化共用，`writeBusyMap` 扩展）、改写页、检查页运行区接入。
- **语义**：进度是预览不是结果——刷新后回到「进行中」并从下次快照继续；失败时已出部分仍可见；正式正文仍只在成功后一次性落库并参与导出。轮询粒度 2s（页面）× 800ms（服务端节流），视觉为持续出字。

### 验证

- `typecheck` 通过；`test` **180/180 通过**（新增：流式进度——运行中投影带 `progressText` 且逐步更新、终态投影与列表投影均无进度、进度不落库）；`build` 成功。
- 实机部署与页面人工验收：见 docs/STATUS.md 本轮条目。

## 0.1.0-alpha.6（2026-11-03）— 深度思考开关与输出参数加固（生成耗时优化 A+B）

生成平均 4 分钟的根因是模型思考（reasoning）在 CPU 推理下占满输出预算（实测 `completion_tokens` 打满 4096、`finish=length`、正文 0~315 字、TTFT 76~99s；关思考 21~32s、正文 1393~2149 字）。本轮落地方案 A（页面级「深度思考」开关，默认关）与方案 B（输出参数加固），实测提速 3~5 倍并消除「等 4 分钟后失败」路径。

### 变更

- **官方能力复用**：仅使用官方 `GenerateOptions` 公开参数 `reasoningEffort` / `maxTokens`（docs/dsh-v0.1.7-alpha.1/docs/subsystems/llm-streaming.zh.md），不自建模型路由；复用记录见 docs/design/official-writing/plan.md 第十二轮。
- **存储层**：`sessionInputRecordSchema` 与 `writingTaskRecordSchema` 加性新增 `thinking: boolean.optional()`（缺省=关，旧记录直接兼容）；`SessionInputSnapshotInput`、`WritingTaskInput`、`WritingTaskView` 透传该字段；输入快照 save/read 与任务 create/view 均按「缺省即关」处理。
- **服务层**：`streamCompletion` 签名改为可选 `thinking` 并返回 `{ text, truncated }`——`reasoningEffort` 关=off/开=high，`maxTokens` 关=4096/开=8192；`reasoning-delta` 忽略但计数（诊断）；**截断降级**：`finish=max-tokens` 且正文非空时不再抛 `ow/model-failed`，返回 `truncated: true`，改写/检查把「模型输出被截断」告警随记录落库，正文为空才判失败。`composeDraft/optimizeDraft/rewriteDocument/rewriteFromText/checkDocument/checkDocumentText` 增可选尾参 `thinking`，`executeGenerationTask` 按任务记录透传。
- **页面桥**：`tasks.start` / `inputs.save`（快照解析 lenient：旧客户端不传 thinking 按关）/ `drafts.compose` / `drafts.optimize` / `rewrites.run` / `checks.run` 透传 `thinking`；端点数量不变（28）。
- **客户端**：`SessionInputSnapshotViewInput` / `GenerationTaskView` 增 `thinking`；`draftsCompose/draftsOptimize` 可选尾参、`rewritesRun/checksRun` 输入对象透传；`owTaskRetry` 从任务投影还原 `thinking`。
- **页面**：三页各增「深度思考」复选框（默认关，旁注耗时提示）：写作页生成按钮旁（生成/优化共用），改写页优化方向下，检查页文种选择下（附「检查审读建议开启」提示）；写作页开关随输入快照实时保存，刷新后不丢。

### 验证

- `typecheck` 通过；`test` **179/179 通过**（新增 4 条：thinking 参数映射 off/4096 与 high/8192、任务投影回带 thinking、截断降级落告警成功、截断且正文为空仍判 `ow/model-failed`）；`build` 成功。
- 实机 TTFT/总耗时复测与三页开关人工验收：见 docs/STATUS.md 本轮条目（未执行项如实记录）。

## 0.1.0-alpha.5（2026-11-03）— 三页结果区导出 docx

公文写作、公文改写、公文检查三个页面在结果区新增「导出」按钮，把模型生成/检查的内容导出为 `.docx` 下载到本地。

### 变更

- **契约与 office 公开面**：`workdsh-contracts/office` 新增 `OfficeDocxRenderInput`（`title` ≤160、`blocks` 1..2000、可选 `layout`）与 `OfficeDocxBytes`（`bytes`/`fileName`/`mimeType`），`OfficeContentService` 新增 `renderDocx(input, signal?)`。office 侧实现**刻意绕开**工作副本表、所有权校验与审计 outbox：页面桥不持有 `ToolRunContext`，无 `actor.sessionId` 也应可用；OOXML 仍由唯一生成器 `documentDocx` 产出，文件名仍走 `docxFileName` 单一清洗真源。office 包 0.1.0-alpha.9 → alpha.10。
- **公文服务**：`exportDraftDocument`（写作草稿）与 `exportRecordDocument`（改写/检查记录）。写作草稿**不做规范与版式闸门**——草稿本就未过规范检查，按用户要求直接以正文导出；改写/检查记录沿用记录自身的规范结果。导出只做「业务对象 → `OfficeBlockInput[]`」投影，不新建第二套文档模型。块数超过 office 上限时抛 `ow/export-failed` 并带上块数，office 服务缺席时抛 `ow/office-unavailable`，不降级为假成功。
- **检查报告编排**：公文检查记录导出为《XX-检查报告》，按「一、规范检查问题」「二、转换提示」（仅告警非空时出现）「三、模型审读意见」分章，附问题计数；不导出被检查的原文。
- **页面桥**：新增 `drafts.export`、`records.export`，端点 26 → 28；office 协作能力只注入业务服务，页面桥 scope 不新增 inject，避免 office 缺席时整桥 PENDING。
- **客户端**：`management.draftsExport` / `recordsExport`；公共 `ExportButton`（base64 → `Uint8Array` → `Blob` → `<a download>`），写作草稿卡为「复制」+「导出」并排，改写/检查结果区各一个导出按钮，导出失败就地显示原因，不静默失败。

### 验证

- `typecheck` 通过；`test` **176/176 通过**（新增 OW-11 八条：写作草稿无规范闸门直接导出、改写/检查记录投影、检查报告三章与告警分支、块数上限、office 缺席诊断、跨组织拒绝）；`build` 成功。
- office 侧 `tests/integration/office-content.test.mjs` 新增无状态渲染集成用例（不落存储、不需 session、版式 twips 换算、文件名清洗、输入边界）通过。
- 实机部署与三页导出验收见 docs/STATUS.md 本轮条目。

## 0.1.0-alpha.4（2026-11-02）— 生成任务服务端化：生成中切换/退出不丢结果

公文写作（初稿生成 compose / 草稿优化 optimize）、公文改写（rewrite）、公文检查（check）四条模型生成链路改为**服务端后台任务**：生成的所有权在服务端，页面切换页签/模块、关闭或刷新页面都不再中断已在跑的模型调用；重新进入模块自动显示「进行中」，完成后带出结果。语义按用户确认执行：**关闭/刷新页面也保住** + **中断时保留输入、一键重试**。

### 变更

- **存储层**：`workdsh_official_writing` 同版本线加性新增 `tasks` 表（第七表，per-record）。`writingTaskRecordSchema` 以 `kind`（compose/optimize/rewrite/check）与输入强对应校验：compose 需 sessionId+outlineId 且禁 sourceText/draftId；optimize 需 sessionId/draftId/expectedRevision/direction；rewrite/check 必须 sourceText（rewrite 还需 direction）且禁 sessionId/outlineId；succeeded 必须有 finishedAt，failed 必须有 errorCode+errorMessage。`WritingStore.createTask/getTask/listTasks/markTaskSucceeded/markTaskFailed/markTaskCancelled` 属主仍由 ActorContext 派生，跨组织/同组织他主体 `ow/unauthorized`，缺失 `ow/task-not-found`。
- **服务层**：`startGenerationTask` 先把改写/检查输入解析成正文（解析失败属输入错误，不建注定失败的任务），写入任务后**立即返回 running 投影**，生成在服务端继续（`AbortController` 由服务持有，页面断开不 abort；`AbortSignal.timeout(600_000)` 兜底）。`getGenerationTask`/`listGenerationTasks`/`cancelGenerationTask` 供轮询与「停止」。失败分类：abort→cancelled、超时→`ow/model-failed`（超时文案）、领域错误→原码、其余→`ow/internal`；失败保留全部输入，不伪造结果回执。结果仍写既有对象（草稿修订 / 公文记录），任务表只存状态与回执，不是第二状态真源；模型调用仍经官方 `llm` 运行时（`agentDefaultModel` 取 provider/model），不新建 loop 与模型路由。
- **页面桥**：新增 `tasks.start`/`tasks.get`/`tasks.list`/`tasks.cancel`，端点 22 → 26；四个端点**刻意不透传 `request.signal`**，浏览器断开不会 abort 服务端生成。
- **客户端**：`management.tasksStart/tasksGet/tasksList/tasksCancel`；`task-store.ts` 重写为服务端任务投影缓存（2s 轮询，仅在有 running 任务时定时，无 AbortController、不发生成请求），提供 `owTaskStart/owTaskCancel/owTaskRetry/owTaskDismiss/owTasksSubscribe/owTaskAbortWriteSession`。
- **页面**：`WritingPanel` 拆出 `prepRun`（仅前置准备：取指引/提提纲）与生成任务提交；生成入口改 `owTaskStart`，会话/修订变化经 `owOnTaskSettled` 回调刷新；历史条目新增「进行中/失败」徽标（写作会话的失败态同样显示「失败」并隐藏删除按钮），失败条目卡显示原因与「重试/放弃」，写作用于当前会话进行中任务。`RewritePage`/`CheckPage` 改为轮询任务投影：进行中显示计时、失败红框保留输入并提供「重试」，停止走 `owTaskCancel`。

### 验证

- `typecheck` 通过；`test` **168/168 通过**（新增 6 条：存储层任务生命周期/隔离/重启保留、任务 schema 边界；服务层 compose 成功、模型失败保留输入、取消 abort 不被失败覆盖、跨主体/跨组织 loud 拒绝；页面桥端点断言 22 → 26 并校验四项 `tasks.*` 存在）；`build` 成功。
- 团队服务器部署后服务端接口探针 16/16 PASS（`tasks.start` 立即返回 running、请求结束后续跑落终态、`tasks.list` 可恢复、取消幂等且保留输入、非法载荷拒绝）。
- 实机验收与部署记录见 docs/STATUS.md 第九十九轮条目。

## 0.1.0-alpha.3（2026-11-02）— 页面输入实时保存与恢复

公文写作页的用户输入改为服务端持久化：编辑停止 900ms 后自动保存，组件卸载与切换页面/会话前立即冲刷，重新进入模块或点开历史会话时恢复，避免辛苦编辑的提纲与材料引用说明丢失。语义按用户确认执行：**点「公文写作」页签仍进入空白模板**，每个会话与空白页各存一份快照。

### 变更

- **存储层**：`workdsh_official_writing` 同版本线加性新增 `inputs` 表（第六表，per-record）；新增宽松 `sessionInputRecordSchema`（不复用提纲 `outlineSchema` 的 `min(1)` 约束，允许编辑中途的空标题/空要点），键为 `input-<sessionId>` 与 `blank-<organizationId>-<principalId>`。`WritingStore.getInputs(actor, sessionId?)`/`saveInputs(actor, sessionId, snapshot)` 覆盖式写入，属主仍由 ActorContext 派生，跨组织/同组织他主体 `ow/unauthorized`，缺失会话 `ow/session-not-found`。
- **服务层**：`OfficialWritingService.getInputs`/`saveInputs` 只透传 `WritingStore`，不新增第二处状态。
- **页面桥**：新增 `inputs.get`（返回快照或 `null`）与 `inputs.save`（`parseInputSnapshot` 宽松校验：sections ≤ 64、title ≤ 200、points ≤ 20000、selectedMaterials ≤ 64、`materialSource` 枚举），端点 20 → 22。
- **客户端**：`management.inputsGet/inputsSave`；`WritingPanel` 以 900ms 防抖自动保存文种/主题/提纲（含编辑态）/材料引用说明/已选材料/来源与检索词/优化方向，卸载与切页前 `flushInputs()`（失败退避重试 3 次后提示，不静默丢字）；进入模块恢复空白页快照，`selectSession` 先落盘旧归属再串行恢复目标会话快照；`openPage("write")` 仍清空为空白模板且不覆盖已存快照；刷新服务端派生视图（提纲/草稿候选）不再清空用户输入；`ensureSession` 在会话接管输入后把空白页键重置为空模板，避免重进模块恢复「主题在、提纲为空」的残缺快照。`MaterialReferencePanel` 的 `source`/`kbId`/`query` 提升为受控 props。
- 未使用浏览器 localStorage：凭据与业务输入统一走官方存储域，刷新与换设备语义一致。

### 验证

- `typecheck` 通过；`test` **162/162 通过**（新增存储层 2 条：会话键/空白页键隔离与覆盖式保存、属主派生与重启保留、schema 边界；页面桥 1 段：往返、覆盖、非法来源与缺失会话）；`build` 成功。
- 团队服务器 10.10.1.61 已部署 alpha.3（备份 `/home/kaiwu/backups/20261102163209`），`kaiwu-team` active，模块导入探针 `endpoints=22`。
- 服务端接口探针 13 条 **12/13 PASS**：唯一 FAIL 是「空白页快照初始为 null」——上一轮人工验收留下的空白页快照（主题「测试」、0 节提纲），属探针前置状态而非缺陷；其余会话/空白页读写、覆盖式保存、非法来源与缺失会话拒绝、`sessions.list` 不受影响均 PASS。
- 实机（owner，浏览器）：编辑主题 + 2 节提纲 + 材料引用说明 → 等 3 秒 → 切知识库再回公文写作，内容逐字保留（PASS）；改主题、加第 3 节后切知识库再回，恢复为「重进恢复B + 3 节」（PASS）；点面板内公文改写再回公文写作，为空白模板且 0 节（PASS）；再切知识库回公文写作，恢复「重进恢复B + 3 节」（PASS）；点历史会话 `通知·消防演练-自动保存恢复验收-20261102` 回填主题/6 节提纲/材料引用说明（PASS）。
- 未执行：刷新整页与跨浏览器会话的重进恢复、成员账号实机验收（`member-s5nwZLLy` 已不在组织目录）。

## 0.1.0-alpha.2（2026-11-02）— 材料引用支持资料库来源

公文写作页「材料引用」除知识库外新增**资料库**来源：来源单选切换，检索经 library 公开契约 `LibraryService.search`，候选与知识库候选同形，选定后共用既有绑定链路与【引用N】编号，无需数据迁移。

### 变更

- **服务层**：新增 `searchLibraryMaterials(actor, query, signal)`（只读候选，不落修订）、`libraryHitToCitation(hit)`（字段映射：`documentId = nodeId`、`chunkId = revisionId`、`location = location ?? folderPath`、`score` 整数分归一为 1 / 0.6 / 0）、`mapLibraryError(cause)`（`library/not-found|disabled|unavailable` 与其余检索失败分别映射）。`workdshLibrary` 复用 OW-09 已有的 `attachCollaborator` 注入，缺席时 `ow/library-unavailable` loud 失败。
- **页面桥**：新增端点 `materials.librarySearch`（`OFFICIAL_WRITING_REMOTE_ENDPOINTS` 19 → 20）。
- **客户端**：`MaterialReferencePanel` 增「知识库 / 资料库」来源单选，资料库来源隐藏选库控件、检索词非空即可检索；空结果与未检索分呈；`management.materialsLibrarySearch` 走新端点。
- **错误码**：新增 `ow/library-not-found`、`ow/library-disabled`、`ow/library-search-failed`（`ow/library-unavailable` 原已存在）。
- 契约、存储 schema、`ow_cite` 工具入参与知识库链路均无变化；同一资产经两个来源引用时键不同，不会误去重。

### 验证

- `typecheck` 通过；`test` **160/160 通过**（新增资料库 5 条服务层用例 + 1 条页面桥缺席用例）；`build` 成功。
- 团队服务器 10.10.1.61 已部署 alpha.2（备份 `/home/kaiwu/backups/20261102145055`），`kaiwu-team` active，模块导入探针 `endpoints=20`。
- 实机（owner）：资料库来源检索「手册」返回 4 条候选、勾选生效、生成初稿正文含【引用1】。成员账号实机验收未执行（`member-s5nwZLLy` 在当前组织目录中不存在，见 docs/STATUS.md）。

## 0.1.0-alpha.1（2026-10-26）— 首个版本（OW-01～OW-11）

首个可安装版本：单一 npm 制品（`workdsh-plugin-official-writing`），经官方 `dsh plugin add` 装入 Web Profile，无随包解释器、无平台专用二进制、无运行时版本目录（方案 §4.1 纯 TS 路线）。

### 能力范围

- **版式引擎（OW-02）**：GB/T 9704-2012 正文层参数表、单位换算（mm/pt → twips）、版式校验（版心反算、行数 × 行距覆盖、A4 判定）、`OfficeDocumentLayout` 映射。
- **规范化规则引擎（OW-03）**：声明式规则库（通用 + 通知/报告/请示文种）、类型化断言与 fix、P0/P1/P2 → error/warn/info 映射、按文种过滤。
- **文种与主题（OW-04）**：六文种静态登记表、中文别名、主题（事由）码点校验、会话构造服务与页面入口。
- **存储域与领域对象（OW-05）**：`workdsh_official_writing` 单域四表（sessions/outlines/drafts/citations），修订只追加、乐观并发、owner 服务端派生。
- **写作主链路（OW-06）**：结构化块投影、提纲/初稿/续写/改写服务、`ow_outline`/`ow_draft`/`ow_continue`/`ow_rewrite` 工具、内置技能编排。
- **规范化与导出闸门（OW-07）**：`normalize`/`applyFixes`、`assertExportable` 导出闸门（P0 未清零/报告缺失或过期拒绝导出）、`ow_normalize` 工具、报告面板。
- **知识库引用（OW-08）**：经 D17 公开契约 `KnowledgeService.search` 检索与绑定，`ow_cite` 工具、引用面板；知识库缺席/无授权/跨组织结构化拒绝。
- **人工编辑与导出归档（OW-09）**：`updateDraft` 乐观并发编辑、双闸门导出（规范化 + 版式）→ office 工作副本 → 官方 `content_export` → library 归档、`ow_export` 工具。
- **工具与页面（OW-10）**：7 个工具注册、Client Slot 页面装配、Host 桥接。
- **打包与生命周期（OW-11，本版）**：制品合规收口、隔离 Profile 安装探针、卸载保留用户数据、回滚路径与登记。

### 规则数据来源声明（MIT + NOTICE）

规范化规则数据以第三方开源项目 `gongwen-skill`（v2.15.0，MIT License，Copyright (c) 2026 Jose AI）的声明式规则文件为参考移植，仅移植声明式数据（规则 ID、严重级、断言要点）与提示文案；断言执行、定位与修复引擎为本插件以 TypeScript 独立实现，未复制上游任何代码。来源、移植文件清单、修改说明与未移植清单见包内 [NOTICE](NOTICE)。`_common.yaml` 等上游文件仅作离线参考，运行时不读取，不安装、不调用 `gongwen-skill` 包。

### 安装 / 卸载 / 回滚

- **安装**：官方 CLI 装入 Profile（`dsh plugin --profile <profile> add <tarball>`），与官方 bundle 共存；卸载用 `dsh plugin remove`。无 `postinstall` 下载、无平台相关可选依赖、不探测系统解释器（`RUNTIME_*` 诊断码不存在于本插件）。
- **卸载默认保留用户数据**：草稿、提纲、会话、引用绑定与规范化报告落在官方存储域 `workdsh_official_writing`（随 Profile 存储），卸载插件**不删除**这些数据；导出归档件落在资料库（library）资产，同样保留。
- **存储域数据清理边界**：本插件不提供「卸载即清理」路径；如需彻底清除写作数据，须在卸载前经存储域数据显式删除（后续版本如提供清理命令将在此登记）。`docs/development-order.json` 台账与 `docs/STATUS.md` 不因卸载改变。
- **回滚**：npm 版本回退即可——安装上一版本的 npm 制品（tarball）覆盖当前版本，无需迁移脚本（存储 schema 由官方 storage-domain 版本化承载）。首版发布前不存在更早制品，回滚机制以探针的「卸载 → 重装同版本制品」回执验证（`scripts/probe-official-writing-package.mjs`）。

### 平台支持

- 纯 TypeScript + ESM，无原生模块：Node 22 LTS（≥22.19，允许 24）下 Windows x64、Linux x86_64/aarch64 均可运行；不依赖系统 `python3`（存在与否均不影响本插件）。
- 已验证：Windows x64（本地探针回执，`docs/evidence/official-writing-package.md`）。openEuler 22.03 LTS（x86_64、aarch64）回执未执行，显式登记于证据文档与 STATUS。
