# B7-001 统一前置解析与离线 OCR 管线，收编会话图片与扫描 PDF 并清出 `dsh-mineru` 与 `dsh-vision-plugin`

## 背景

M7（[B5-001](../batch5/B5-001：统一资产空间与解析内核，顶替attachment-local.md)）已将文档、对话附件与统一资产空间收拢到 `workdsh-asset-core` + `workdsh-plugin-assets`（顶替 `attachment-local`），但仍存在三处实质缺口：

1. **扫描件与破损 PDF 退化**：[convert.ts](../../../packages/asset-core/src/convert.ts) 仅以 `pdfjs-dist` 抽取内置文本层，对纯扫描 PDF、含盖章扫描附页的混合 PDF、字体 CMap 破损的政企 OA 导出 PDF 只能返回空文本或乱码，迫使模型降级或误判无内容。
2. **图片完全游离于统一管线之外**：在 DSH 中，聊天粘贴/拖入的图片走 `saveImage` / `saveImages` → `{ type: 'image' }` 通道，而 `KaiwuAttachmentStore` 此前仅覆写 `saveFile` / `saveFileStream`；资料空间则将图片标为 `parseable: false`。面对本地部署的 `Qwen3.8-27B` 等中小模型（纯文本配置或弱读图能力），大尺寸公文截图、审批表拍照与密集文字图片既无法被纯文本模型读取，直接送多模态模型也会消耗大量视觉 token 且识字精度不佳。
3. **社区插件存在安全与架构冲突**：组合中残留的 `dsh-mineru` 默认将文档上传至公网 `mineru.net`，违反政企内网数据不出网要求；`dsh-vision-plugin` 在 `llm/stream` 单独劫持图片块并暴露第三方设置页，与自有统一解析管线重复且冲突。

另一方面，内网现场已部署离线 `PaddleOCR-VL` 版面解析服务（`/layout-parsing`，实测支持 `fileType: 0` PDF / `1` 图片、`useLayoutDetection`、`useSealRecognition`、`useChartRecognition`、`restructurePages`、`mergeTables`、`relevelTitles`、`prettifyMarkdown`，并返回结构化 `markdown.text` 与 `prunedResult.layout_det_res` / `parsing_res_list`；`useDocOrientationClassify`、`useDocUnwarping` 与服务端 `outputFormats: ["docx"]` 在未装预处理器/导出依赖的容器上会返回 HTTP 500）。

## 决定

1. **彻底清出 `dsh-mineru` 与 `dsh-vision-plugin`**：
   - 从 `profiles/shared/composition.json`（`catalogPackages`）及 Desktop 边界表、`prepare-workdsh-runtime.mjs`、`local-runtime.ts` 中移除两包及其专属补丁；`check:composition` 与安装根核对同步收敛，不再随包分发。
2. **以 `workdsh-asset-core` 为唯一前置解析与 OCR 路由内核**：
   - 定义面向多引擎扩展的 `OcrProvider` 接口，首期内置并深度榨干 `paddleocr-vl` 离线适配层：默认启用版面检测、跨页表格合并、标题层级重构与 Markdown 美化，按配置启用印章识别（`useSealRecognition`）与图表识别（`useChartRecognition`）；默认**不发送**预处理器参数（`useDocOrientationClassify` / `useDocUnwarping`），且遇服务端参数 500 自动降级重试基础参数；Word（`.docx`）导出在本地纯 JS 生成，不依赖服务端 `outputFormats`。
   - **PDF 逐页体检 → 按需升级 OCR**：先跑 `pdfjs-dist` 毫秒级体检，计算每页有效字符数、光栅图绘制指令（`OPS.paintImageXObject` 等）与乱码/CMap 破损率（`U+FFFD`、私用区与控制符占比）。全页健康电子文本直接落缓存（0 GPU 消耗）；存在扫描页（有效字 `< 40` 且含图像）或乱码页（破损率 `> 15%`）时自动升级送 `PaddleOCR-VL`（总页数 `≤ 20` 或坏页占比 `≥ 30%` 整份解析，大文件局部坏页按页切片只扫坏页后按页号回拼，超大扫描 PDF 分批提交避免单请求超时）。同时支持人工显式触发「深度版面解析（OCR）」。
   - **图片轻量预筛 → OCR + 版面语义分类**：跳过极小图标（宽高均 `< 120px`）与动图 GIF，SVG 走纯文本解码；其余光栅图片（`.png` / `.jpg` / `.jpeg` / `.webp`）送 `PaddleOCR-VL`（`fileType: 1`），并依据真实 `layout_det_res` / `parsing_res_list` 与提取字数精确打标 `visualClass`：
     - `text_dominant`：有效文本 `≥ 80` 字，或版面块几乎全为 `text / title / table / seal / formula` 且无显著非文本图像区域；
     - `mixed`：具备有效文本且含显著 `image / figure / chart` 区域；
     - `visual`：有效文本 `< 30` 字（纯照片/插图/无字图），记 `ocrStatus: 'no_text'`，不记为解析错误。
3. **`KaiwuAttachmentStore` 统一收编 `saveImage` / `saveImages`**：
   - 在自有 `id: attachment-local` 顶替类中覆写 `saveImage` 与 `saveImages`（零修改官方源码），图片落盘瞬间即按 `sha256` 触发 P0 后台预热解析，使上传与用户输入提问并行，抵消 OCR 等待延迟。
4. **可升级的内容寻址派生元数据**：
   - `DerivedAssetMeta` 增加 `parserEngine`（`'native' | 'paddleocr-vl' | 'hybrid'`）、`ocrStatus`（`'not_needed' | 'pending' | 'ready' | 'no_text' | 'failed'`）、`visualClass`、`pageCount`、`ocrPages` 与 `ocrFingerprint`（引擎 + 关键开关摘要）。
   - 当 OCR 已启用时，历史缓存中未做 OCR 的扫描 PDF（`parserEngine: 'native'` 且标记疑似扫描件）或旧版 `category: 'media'` 图片缓存自动失效重算并原子替换，无需运维手动清缓存；OCR 未配置或服务端不可达时严格**故障开放**，保留原件与明确提示，绝不阻塞消息发送或文件上传。

## 为什么不选别的

- **保留 `dsh-mineru` 并改配私有 MinerU 地址**：`dsh-mineru` 是独立工具集且依赖外网默认配置，与 `workdsh-asset-core` 的 `sha256` 派生缓存、知识库索引、引用溯源完全割裂；重复维护两套 PDF 解析管线只会制造双源漂移。
- **保留 `dsh-vision-plugin` 处理聊天图片**：现场主模型为 27B 级文本模型且内网未额外常驻大参数通用 VLM，继续挂 `dsh-vision-plugin` 不仅在设置页多出无效入口，还会与自有 `llm/stream` 拦截产生竞争。
- **前置再部署一个独立文本检测小模型判断"图片字多不多"**：增加额外运维服务与误判风险；`PaddleOCR-VL` 本身内置高速版面检测且单图 1–4 秒即可给出带区域类别的精确结果，直接复用其 `prunedResult` 分类更准确且零额外依赖。
- **盲目把所有电子 PDF 也全送 OCR**：健康电子 PDF 用 `pdfjs-dist` 耗时不到 100 ms 且零 GPU 占用；全送 OCR 会在多人并发时无谓挤占海光 DCU 算力。

## 代价

- **删除社区包后需全量核对组合**：`profiles/shared/composition.json` 减少 2 个社区包（社区目录 16 → 14，总成员 bundle 26 → 24），存量实例的 `/health` 会通过既有 `drift` / 组合对账平滑收敛，同时需清理旧迁移脚本与单测对 `dsh-mineru` / `dsh-vision-plugin` 的硬编码断言。
- **大扫描 PDF 受限于本地 DCU 吞吐**：需靠 [B7-003](B7-003：组织级OCR配置与门层跨成员优先级排队代理、及成员私有识别中心面板.md) 的全局优先级排队与分批提交兜底，无法把百页扫描件压成秒级。
- **纯无字照片在纯文本模型下仍不能"看图说话"**：本批聚焦文档与图文 OCR；无字纯视觉照片在纯文本模型下会如实告知模型与用户，不靠幻觉编造画面内容。
