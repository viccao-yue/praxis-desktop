/**
 * 表单 SSR 渲染入口（仅测试用）：把组件与 react-dom/server 打进同一 bundle，
 * 保证测试与组件共用同一份 React 实例（避免双实例 hooks 失效）。
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DocTypeSubjectForm } from "../../src/client/components/DocTypeSubjectForm.js";

export { createElement, renderToStaticMarkup, DocTypeSubjectForm };
