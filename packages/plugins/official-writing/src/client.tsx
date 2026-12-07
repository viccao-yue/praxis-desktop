/**
 * Official-writing Web Client（OW-10）：官方 Client 插件入口（knowledge/OCR 先例）。
 *
 * - 页面经官方 `main` + `sidebar.panellist` Slot 配对贡献（`registerOfficialWritingSlots`）；
 * - 每次装配创建一个 AbortController 并由 `ctx.effect` 拥有，卸载时全量撤销；
 * - 不注册任何自有 registry/listener/timer/watcher；浏览器端不使用
 *   `crypto.randomUUID`（http:// 非 localhost 源属非安全上下文；本面板也无此类需求）。
 */
import type { Context } from "@deepseek-ai/cordis";
// `slots` 的 Context 增强与 SlotMap 的 main/sidebar.panellist 键声明来自官方 /client
// 类型面（OCR 先例同款；side-effect type import 让 PropsRuntime<'main'> 约束成立）。
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-slots";
import { createOfficialWritingClient } from "./client/management.js";
import { OfficialWritingNavigationIcon } from "./client/OfficialWritingNavigationIcon.js";
import { registerOfficialWritingSlots } from "./client/slot.js";
import { WritingPanel } from "./client/WritingPanel.js";

export const name = "workdsh-official-writing-client";

/** Client 侧依赖：Slot 呈现（面板不再折叠主导航，2026-10-27 第三轮需求①）。 */
export const inject = ["slots"];

export function apply(ctx: Context): void {
  // 面板生命周期：卸载时 abort 页面桥接的全部在途请求（官方 effect 托管）。
  const lifetime = new AbortController();
  ctx.effect(
    () => () => lifetime.abort(),
    "workdsh.official-writing.client.lifetime",
  );
  const management = createOfficialWritingClient(ctx, lifetime.signal);
  registerOfficialWritingSlots(ctx, {
    panel: WritingPanel,
    navigation: OfficialWritingNavigationIcon,
    mainInject: () => ({ management }),
  });
}
