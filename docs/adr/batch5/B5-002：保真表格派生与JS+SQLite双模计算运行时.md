# B5-002 保真表格派生与 JS+SQLite 双模计算运行时

## 背景

客户对 Excel / CSV 的核心诉求是「上传包含很多数据的表单，让模型准确计算同比、环比等统计结果」。现有实现存在两个结构性错误：

1. **RAG 切分无法承担数值计算**：`workdsh-tabular` 的 `extractTabularText` 把表格压成 Markdown 文本并在 20 个工作表 / 每表 1500 行 / 120 列 / 24 000 单元格处硬截断，公式不重算；接着切分器按字数切碎进 BM25/向量库。模型对着 Top-K 残片心算必然漏行算错。
2. **强制自动归一化扛不住真实办公报表**：政企/财务 Excel 普遍含标题行、单位说明行、多级合并表头、底部「合计/总计」行、脚注、`1,234.5` / `12.3%` / `-` 混合文本及多 Sheet 引用。写死启发式自动建表（现有 `readWorksheetTable` 遇到合并单元格或公式直接抛错）在真实样本上极易翻车。

同时，项目要求 Node.js `>=24.9.0`（内置 `node:sqlite`，无原生编译依赖），且官方底座已内置 `@deepseek-ai/dsh-ptc-runtime-node`（提供子进程隔离、超时、内存上限与输出字节上限）。客户生产环境为海光 x86_64 + openEuler 22.03 离线容器，不适合把 `pandas` / `openpyxl` 作为必需运行时依赖。

## 决定

1. **职责分离：RAG 只找表，计算只走结构化运行时**：
   - 开启知识索引的表格资产（`.xlsx` / `.csv`），BM25/向量索引**只**收录表名、Sheet 名、尺寸、表头/首段说明及人工元数据标签，用于回答「哪份表里有 XX 指标」。
   - 任何聚合、筛选、排序、对比、同比、环比与异常排查**禁止**靠 RAG 切片估算，一律通过下方两个计算工具完成。
2. **入库无损保真派生（不可变、跨进程只读）**：
   - 对每份 `.xlsx` / `.csv`，按原件 `sha256` 一次性生成不可变派生目录（临时文件 + 原子 `rename` 落盘，Web 多成员 Host 全部只读打开，**严禁**多进程共写同一 `.sqlite` 文件）：
     - `grid.meta.json` 与原始二维网格/行流：保留全部 Sheet 名、行列数、**合并单元格范围**、公式与缓存值缺失标记、带 Excel 坐标（如 `A1:H20`）的前 N 行样本；**不在入库阶段猜表头行或删合计行**。
     - 对满足扁平表格约束的 CSV / 大 Sheet，可同步/惰性物化为不可变只读 `.sqlite` 镜像文件（使用 Node 内置 `node:sqlite`），支持 CTE 与 `LAG` / `LEAD` 窗口函数毫秒级查询。
   - **会话直传即算 + 一键沉淀**：会话附件表格与 `my` / `team` 空间持久表格共享完全相同的 `tableHandle` 协议。用户拖入会话即可直接计算，无需先入库；需要长期复用时一键沉淀到 `my` / `team`（复用同一 `sha256` 派生目录，零重传零重算）；支持在同一调用中传入「会话临时表 + 历史持久表」联合计算同比/环比。
3. **只暴露 2 个模型工具（不穷举算子）**：
   - `table_inspect(handles)`：返回 Sheet 列表、行列尺寸、合并单元格范围、前 N 行坐标网格、类型分布样本及公式无缓存/截断警告。模型先看清表结构，再决定如何清洗和计算。
   - `table_exec(handles, code)`：在受控 Node 子进程中执行模型编写的短 JS/TS 计算脚本（复用 `@deepseek-ai/dsh-ptc-runtime-node` 的进程隔离、`timeoutMs`、`maxOldGenerationSizeMb`、`maxOutputBytes`），**默认禁任意文件系统访问与网络访问**，仅以只读方式暴露传入的 `handles`。上下文预装轻量 helper：
     - `sheet.rows(range?)` / `sheet.expandMerged()` / `parseNum(value)`（处理千分位、百分号、空值占位符等）；
     - `sql(query, params?)`：在只读 `:memory:` `node:sqlite` 连接中按 `handles` 白名单受控挂载对应 `.sqlite` 镜像（禁写、禁 `load_extension`、禁挂载白名单外路径）；
     - 可选 `emitTable(...)`：将汇总结果通过 `workdsh-tabular` 的 `writeWorksheetTables` 导出为可下载 `.xlsx`（受单元与体积上限保护）。
4. **老格式 `.xls` 与公式重算边界**：
   - `@deepseek-ai/libreoffice-kit` 的 `optionalDependencies` 不包含 `linux-x64` 原生包（仅 darwin / win32 / wasm）。在海光 openEuler 实机完成 `wasm` 或系统 LibreOffice 验证前，产品**不得宣称** `.xls` 或「无缓存值公式自动重算」双壳全支持；遇到缺失公式缓存值的单元格必须在 `table_inspect` 中显性告警。

## 为什么不选别的

- **纯 RAG 切片 + LLM 心算**：大表截断与 Top-K 召回必然漏数，结果不可复核。
- **纯 `node:sqlite` 强制入库归一化**：面对双行合并表头、小计行和百分号文本频繁误判，且报错阻断用户分析。
- **穷举固定算子工具（`calc_yoy` / `calc_mom` / `group_sum` 等）**：工具参数迅速膨胀，稍有变体（多期对比、去重计数、剔除特定地区、交叉校验合计行）就覆盖不了。
- **默认依赖系统 Python + `pandas` / `openpyxl`**：离线海光容器与 Windows 桌面端环境差异大，且易让模型退化回 bash 啃裸文件路径、绕过统一权限与句柄。
- **多成员 Host 共写同一个业务 `.sqlite`**：违反 [B2-001](../batch2/B2-001：共享知识库靠文件锁与原子替换而不是单写服务.md) 的多进程并发约束，容易锁死或损坏库文件。

## 代价

- **依赖 Node `node:sqlite` 实验性 API**：Node v24 会输出 `ExperimentalWarning`，官方 DSH（`dsh-session-query-sqlite`）已使用同一 API；后续升级 Node 时需纳入单测回归。
- **模型需要两步调用（先 `inspect` 再 `exec`）**：比单次回答多一轮工具调用，但换来对脏表与大表的确定性准确率和可自检（如断言分项之和等于原表合计行）。
- **脚本运行时需严守资源与安全闸门**：`table_exec` 必须强制校验超时、堆内存、输出字节、句柄归属与 SQL 白名单只读约束，不能退化成无限制任意代码执行。
- **超大文件边界**：首期仍需明确单文件/单表解压字节与行上限（超限显性拒绝并提示拆分或转 CSV），不得静默截断数据去算错数。
