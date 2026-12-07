/**
 * OW-03 规则引擎公开入口（issue-003）：类型、规则数据与执行引擎的统一出口。
 * 纯 TypeScript、零外部进程；后续 WritingService.normalize/applyFixes（OW-07）直接包装本模块。
 * 引擎层类型先于契约层落地；正式契约化（contracts/official-writing）在后续 issue 登记。
 */
export * from "./types.js";
export * from "./severity.js";
export * from "./common.js";
export * from "./types/notice.js";
export * from "./types/report.js";
export * from "./types/request.js";
export * from "./engine.js";
