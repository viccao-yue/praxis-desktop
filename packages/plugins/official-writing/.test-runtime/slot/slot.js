// src/client/slot.ts
var OW_SLOT_ID = "workdsh-official-writing";
var OW_NAV_ORDER = 38;
var OW_NAV_LABEL = "\u516C\u6587\u5199\u4F5C";
var OW_SLOTS = {
  main: { name: "main", key: OW_SLOT_ID },
  navigation: { name: "sidebar.panellist", id: OW_SLOT_ID, label: OW_NAV_LABEL, order: OW_NAV_ORDER }
};
function registerOfficialWritingSlots(ctx, parts) {
  ctx.effect(
    () => ctx.slots.inject(
      "main",
      () => ctx.slots.register({ ...OW_SLOTS.main, inject: parts.mainInject }, parts.panel)
    )
  );
  ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ ...OW_SLOTS.navigation }, parts.navigation)));
}
export {
  OW_NAV_LABEL,
  OW_NAV_ORDER,
  OW_SLOTS,
  OW_SLOT_ID,
  registerOfficialWritingSlots
};
