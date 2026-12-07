# src/services/engines —— 检索引擎适配器（已实现，KB-05）

职责：BM25 倒排检索（CJK bigram 分词）、embedding 引擎适配（custom / openai-compatible 协议）、rerank 适配、dims 校验、超时与失败映射（连接层 → `KB_RETRIEVAL_UNAVAILABLE`、HTTP/形状层 → `KB_RETRIEVAL_FAILED`，**全链路无 BM25 回退**）、模型指纹（sha256 `protocol|endpoint|model`）供检索层检测代际混用。

任务：KB-05（检索与问答，issue-006）。探针证据：scripts/probe-knowledge.mjs 第 2 项（.artifacts/kb-probe/report.json）。

已交付：

- `bm25.ts`：`tokenize`（CJK 连续 run bigram、拉丁/数字 run 小写词元、长度 1 退化 unigram）+ `Bm25Index`（`build`/`search`，k1=1.5、b=0.75、idf=ln(1+(N-df+0.5)/(df+0.5))，同分按 chunkId 升序）。纯函数无 I/O；得分归一化（按结果集 max）在检索服务层做。
- `http.ts`：`retrievalRequest` / `assertRetrievalOk` —— 连接类错误（refused/unreachable/TLS/timeout）→ `KB_RETRIEVAL_UNAVAILABLE`；非 2xx / 坏 JSON → `KB_RETRIEVAL_FAILED`；AbortError 以 `error.name === 'AbortError'` 原样传播（取消语义在上级按 name 识别）；64MiB 响应上限；`rejectUnauthorized = !allowSelfSignedTls`。
- `embedding.ts`：`resolveEmbeddingConfig`（loud 校验 + `details.field`，openai-compatible 协议 model 必填）、`embeddingModelFingerprint`（代际键）、`l2Normalize` / `l2Norm` / `dotProduct`、`EmbeddingClient.embed`（批量 64，custom `POST {endpoint}/embed {input}→{embeddings}`、openai `POST {endpoint}/embeddings {model,input}→{data[].embedding}` 按 index 排序，跨批 dims 一致性校验，响应形状/数量/有限数值违规 → FAILED）。
- `rerank.ts`：`RerankClient.rerank`（scores 等长 + 有限数值校验；**不可达也映射 `KB_RETRIEVAL_FAILED`**，与 embedding 的连接层语义相反——重排是检索主链路的可选增强，不可达即检索失败）。

验收条件：引擎故障不谎报成功；失败语义与契约 `KbErrorCode` 一致。已由 `tests/kb-retrieval.test.mjs` 覆盖：HTTP 500 → FAILED（write 路径）、closed port → UNAVAILABLE（连接层）、响应形状违规 → FAILED、检索路径无 BM25 回退（配置缺失/代际不匹配 → UNAVAILABLE）。
