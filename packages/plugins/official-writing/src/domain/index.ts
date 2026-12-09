/**
 * OW-04/05 领域层公开入口（issue-004/005）：文种登记表/解析、主题（事由）校验，
 * 与提纲/草稿/引用/规范化报告的领域对象构造。
 * 纯数据与纯函数，无运行时外部查询、无 IO；服务层、存储层与页面组件共用本模块，
 * 保证「登记表、校验规则与对象构造只有一份」。
 */
export * from "./doc-type.js";
export * from "./subject.js";
export * from "./errors.js";
export * from "./outline.js";
export * from "./draft.js";
export * from "./citation.js";
export * from "./norm-report.js";
export * from "./record.js";
