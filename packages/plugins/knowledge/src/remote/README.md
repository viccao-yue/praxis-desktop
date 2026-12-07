# src/remote —— Remote 通道（规划中）

职责：知识库 Remote/Client 连接通道（对照 library `remote/connection-api.ts` 模式），为 Client 端提供经 Host 的服务访问面；不持有第二套状态真源。

任务：KB-06（工具与 Slots，issue-007）配套；具体形态以 plan §5/§10 为准。

验收条件：通道仅转发服务调用，组织/主体上下文由服务端建立，不接受客户端伪造 actor。
