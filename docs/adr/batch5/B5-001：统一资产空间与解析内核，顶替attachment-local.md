> 局部更新：本文中「多媒体首期不含 OCR、扫描 PDF 未启用 OCR」的阶段性边界已由 [B7-001](../batch7/B7-001：统一前置解析与离线OCR管线，收编会话图片与扫描PDF并清出mineru与vision插件.md) 与 [B7-002](../batch7/B7-002：对话同步就绪等待、纯文本模型图片直通与分级上下文交付.md) 接续演进；其余统一资产空间与顶替 `attachment-local` 决策继续有效。

# B5-001 统一资产空间与解析内核，顶替 `attachment-local`

## 背景

截至 M6，同一份 `.docx` / `.xlsx` / `.md` / `.csv` 在仓库里走 **3 套各自为战的管道**：

1. **会话附件（`@deepseek-ai/dsh-attachment-local`）**：原件 byte-for-byte 落盘，但模型侧经 `dsh-llm` 的 `fileHandleText` 只拿到一段只读文件路径，被迫自己调 shell 解析裸二进制文件，受限且低效。
2. **个人资料库（`workdsh-plugin-library`，约 1.5k 行）**：私有存储（`DSH_HOME/library`），自己维护 10 种格式表 `extensionKinds`，主打草稿/修订/交付物回存与全文直塞；不支持多媒体。
3. **共享知识库（`workdsh-plugin-knowledge`，61 个文件 / 1.32 万行）**：共享存储（`<instance>/shared/knowledge`），复制粘贴了 `extensionKinds` 与 `DEFAULT_FORMATS` 导致漏掉 `.csv` / `.xlsx` / `.markdown`，直传报错硬编码 6 种格式；`packages/plugins/projects` 的资产弹窗又额外硬编码了一份更窄的上传白名单（缺 `.csv` / `.xlsx`）。

同时，纯文本转换器（`workdsh-converters`）对 `.md` / `.txt` 强制 UTF-8（GBK/GB18030 文件直接报 `library/invalid-text`，而 CSV 已做 `gb18030` 回退）。双库界面长得几乎一样，用户无法判断「文件该传资料库还是知识库」，同一份文件想既精读又检索还要存两份字节。

另一方面，DSH 的 Cordis 组合规则明确允许后续补丁按 row `id` 整行覆盖官方插件（last write winning），顶替官方 `id: attachment-local` 不需要克隆或修改官方源码，也不违背单安装根原则。

## 决定

1. **单一解析与格式内核 `workdsh-asset-core`（收编 `workdsh-converters` 与 `workdsh-tabular` 入口）**：
   - 全仓**唯一**格式白名单与能力分类真源：文档类（`.md` / `.markdown` / `.txt` / `.html` / `.htm` / `.pdf` / `.docx` / `.pptx`）、表格类（`.csv` / `.xlsx`；`.xls` / `.doc` 视 Linux 转换能力单独拍板，不在无验证前提下宣称支持）、基础多媒体原件类（图片 / 音频 / 视频：首期只做原件存储、元信息与预览/下载，不做转码与转写）。
   - 统一安全边界（zip 炸弹、路径穿越、压缩比上限）与文本解码（`.md` / `.txt` / `.csv` 均支持 UTF-8 BOM → UTF-8 严格 → `gb18030` 回退）。
   - 派生结果一律按 `sha256 + kind` 内容寻址缓存（`derived/<sha256[0..2]>/<sha256>-<kind>`，兼容回退读旧 `<sha256>` 目录），写入走「同目录临时文件 + 原子 `rename`」，落盘后不可变、跨进程安全只读，且同字节不同扩展名或失败态互不污染。
   - **严禁**任何业务插件再各自维护 `extensionKinds`、`DEFAULT_FORMATS` 或前端硬编码 `accept` 列表；前端上传控件与服务端准入读取同一份导出清单。
2. **用自有 Cordis 插件顶替 `id: attachment-local`**：
   - 在共享组合补丁中按 `id: attachment-local` 覆盖官方实现，继续实现 `@deepseek-ai/dsh-attachment` 服务契约，保留原件 byte-for-byte 持久化（预览、下载、导出与历史引用零破坏）。
   - 文件入站即按 `workdsh-asset-core` 异步/按需生成派生视图：
     - **文档类**：结构化 Markdown + 页/段锚点；小文档直供模型上下文，大文档给目录/摘要 + 分页读取工具（`asset_read`），严禁无声截断丢内容。
     - **表格类**：转交 [B5-002](B5-002：保真表格派生与JS+SQLite双模计算运行时.md) 的无损网格 + 只读 SQLite 双模派生，**不**压成截断 Markdown 塞上下文。
   - 解析失败、加密、扫描件或暂不支持的格式必须**故障开放**：保留原件与原路径句柄，明确附带失败原因与限制提示，不阻塞用户发消息。
3. **统一资产空间（A 档：资产空间与知识索引正交）**：
   - 不再并行维护「资料库」「知识库」两套网盘实现，收敛为统一资产模型，由两个正交维度组成：
     - **空间归属**：`my`（成员私有，落 `<member home>`，承载个人工作文件、基础多媒体、草稿/修订与 AI 交付物回存）与 `team`（组织全员共享，落 `<instance>/shared/assets/`，延续 [B2-001](../batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md) 文件锁 + 原子替换与 [B2-004](../batch2/B2-004：文件夹是一等对象，路径是投影.md) 文件夹一等对象）。后续资源级 `grant` 直接挂在同一资产节点上扩展。
     - **知识索引能力（`knowledgeIndex`）**：任意集合/目录可按需开启索引配置（元数据必填/选填键、去重策略、切分参数、BM25 + 可选文档向量与 Rerank、归档态），用于混合检索与 [B5-003](B5-003：稳定引用句柄与落定端确定性重编号，不动ui-chat.md) 溯源问答。**仅对文档类（`category === 'document'`）启用可选 Embedding 向量索引与 Rerank**（支持 `openai-compatible` 与 `custom` 协议，凭据走引用不存明文，按 `modelFingerprint + dims` 守代际不混算，未配置时故障开放退回纯 BM25）；表格类（`.csv`/`.xlsx`）与多媒体**绝不建向量**，表格仍仅做表元信息 BM25 找表、数值计算走 `table_inspect`/`table_exec`。检索结果以 **「分片打分 → 原文章篇目聚合（附 `asset:<space>:<nodeId>` 句柄、章节/页码、`charOffset`、总字数与 `[^r1]` 短句柄）」** 交付，模型既可直接凭摘要带 `[1]..[m]` 作答，也可按需调 `asset_read({ handle, offset })` 精读整章或全文，避免退化回只喂孤立碎片。目录关闭索引、归档或文件移出索引域时实时同步清理分片与向量；未开启索引的文件照常存放、预览、全文精读或参与表格计算，不产生额外切片与向量成本。
     - **会话级状态与安全响应边界**：成员的会话引用侧车（`compiled-citations`）与任务关联选择（`selections.json`）一律落在成员私有 `my` 空间，绝不写入全员共享 `team` 目录；`/api/workdsh-assets-file` 对 `text/html`、`image/svg+xml` 强制 `Content-Security-Policy: sandbox; default-src 'none'` 与 `Content-Disposition: attachment`，阻断同源存储型 XSS。
   - 所有下游业务（`projects` 关联资产与交付归属、`quality-analysis` 选表、公文参考资料、会话附件「一键沉淀保存」）统一消费 `workdshAssets` 契约与 `/api/workdsh-assets`，移除对 `workdshLibrary` 与 `/api/workdsh-library` 的遗留硬依赖与双份字节复制。
4. **M6 存量数据零污染衔接**：
   - M7 主运行时**不背**双库历史兼容分支。单独提供一个一次性、幂等、只读源目录的离线迁移工具 `migrate-m6-to-m7`，将 M6 产出的 `<instance>/shared/knowledge/`（含既有 `chunks` 与 `vectors/*.json` 完整向量数组及 `modelFingerprint`，升级后免重算）与真实 DSH 存储域 `<member home>/storages/workdsh_library/` + `<member home>/library/objects/` 无损迁入新统一资产空间，同时只读拷贝实例其余文件（`instance.json`、`models.yml`、`credentials.yaml`、`profile/`、成员会话与公文等）至空目标目录，使迁移结果可直接作为完整 M7 实例启动；缺失原件沿用显性告警清单。
5. **会话级资产作用域、默认星标与强隔离检索（M7-6 修订）**：
   - **空间优先顺序**：资产主面板、聊天资产弹窗与协同空间弹窗一律默认优先展示 **`team`（团队共享）**，再展示 `my`（我的资产）。
   - **弹窗勾选 ≠ 正文内插**：聊天输入框左下角资产弹窗提供「左侧复选框（本会话启用，文件夹与文件平权混选）+ 右侧星标 `★`（默认启用，新开会话由 `warm` 自动带入，点亮时同步勾选当前会话）+ 上方已选胶囊条（Chips，随时可拆）」，**绝不向用户输入正文内插裸文本**；正文内点名具体资产交由原生 `@` 触发器（`inputTriggers`）插入原生引用标签并自动并入本会话选择。
   - **强作用域隔离（方案 A）**：
     - 当本会话已勾选 **0 项**资产时，本会话不启用资产空间——`asset_search` / `asset_list` 严格拒绝跨库检索，并返回明确指引要求模型告知用户「请先在输入框左下角勾选需要启用的文件夹或文件」；
     - 当本会话已勾选 **≥ 1 项**资产时，`system-prompt/assemble` 实时披露当前勾选的文件夹与文件清单，且服务端将 `asset_search` / `asset_list` 的作用域**硬锁定**在已选文件夹子树与已选文件集合内，杜绝越界串库。
   - **按对象物理形态分流（直喂 vs 检索 vs 计算）**：
     - **已开知识索引的文件夹**：划定检索域走 `asset_search` + `asset_read`，绝不整夹塞正文；
     - **未开知识索引的普通文件夹**：≤ 20 个文件时在上下文直接披露清单，> 20 个文件由模型调 `asset_list(folder_id)` 翻看，再按需 `asset_read` / `table_inspect` / `table_exec`；
     - **单独勾选的小文档（≤ 12,000 字且在单会话 32,000 字总直喂预算内）**：经 `agent/pre-step` 按会话幂等直接喂正文，不等检索；
     - **单独勾选的大文档（> 12,000 字或超直喂预算）**：喂标题大纲 + 前 2,000 字预览 + 句柄，按需 `asset_read` 跳读；
     - **单独勾选的表格**：永不全文喂文本心算，仅喂无损表结构摘要与句柄，强制走 `table_inspect` / `table_exec`。

## 为什么不选别的

- **保留 `library` 与 `knowledge` 双库、只在上面补 `.csv`/`.xlsx` 和 `agent/pre-step` 外挂**：三套格式表、两套目录树、两份字节副本和 1.32 万行胶水全部保留，未来每加一种格式或权限都要改 3–4 处，客户依然分不清该传哪边。
- **不顶替 `attachment-local`，只在 `agent/pre-step` 里每次拦截解析**：会话附件无法与资料库/知识库共享 `sha256` 派生缓存与统一资产句柄，「会话临时表 × 团队历史表联合计算」和「一键沉淀入库零重传」都会变成脆弱胶水。
- **直接替换 `dsh-agent-loop`**：这批问题均不在 ReAct 循环本身，替换 `agent-loop` 收益为零且大幅抬高 DSH 升级维护成本。
- **继续保留 `workdsh-plugin-office` 等未挂载僵尸包**：长期制造误判与死代码（实施前先确认 M6 离线导出脚本不依赖它，并同步清理 `workdsh-features.json` 与测试断言）。

## 代价

- **M7-3 涉及存量数据切换与下游迁入**：`projects`、`quality-analysis` 以及 M6 已部署实例需执行一次离线 `migrate-m6-to-m7` 升级（但源数据只读保留，支持回退与幂等重试）。
- **需随 DSH 升级维护 `attachment-local` 覆盖契约**：若上游 `@deepseek-ai/dsh-attachment` 抽象接口变更，自有实现需同步适配（接口面很窄，远低于替换 `ui-chat` 或 `agent-loop` 的成本）。
- **多媒体首期不含转码/OCR/ASR**：图片/音视频仅作为资产原件存储、下载与基础浏览器预览；扫描 PDF 与音视频内容识别继续留作独立能力边界。
- **不改变 OS 级隔离事实**：Web 端所有成员 Host 仍跑在同一 OS 账户下，详见 [B1-002](../batch1/B1-002：隔离单位是进程与DSH_HOME而非principal.md)。
