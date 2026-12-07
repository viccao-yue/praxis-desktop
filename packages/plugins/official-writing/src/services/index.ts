/**
 * OW-04 服务层公开入口（issue-004）：写作会话业务服务的统一出口。
 * 工具入口（OW-10 的 ow_* 工具）与页面入口（Client Slot 组件经 Host 桥）都必须
 * 调用本层，不得绕过另建执行路径。
 */
export * from "./writing-service.js";
