/**
 * Official-writing slot identity and pairing (OW-04, the knowledge/OCR precedent).
 *
 * The writing page is an addressable `main` panel; its `sidebar.panellist`
 * entry must carry the *same* key, otherwise the navigation entry opens
 * nothing. These ids/orders live here — free of React — as a single source of
 * truth, and {@link registerOfficialWritingSlots} performs the two
 * registrations, each owned by `ctx.effect` so unloading the plugin fully
 * revokes both. Actual host wiring (import from `src/index.ts`, panel
 * assembly) lands with OW-10; this module and its pairing assertions ship
 * now so the page entry contract is fixed and testable in Node.
 */
export const OW_SLOT_ID = "workdsh-official-writing";
export const OW_NAV_ORDER = 38; // knowledge = 36, admin = 40
export const OW_NAV_LABEL = "公文写作";

/** The writing page's slot contributions, minus components/inject callbacks. */
export const OW_SLOTS = {
  main: { name: "main", key: OW_SLOT_ID },
  navigation: { name: "sidebar.panellist", id: OW_SLOT_ID, label: OW_NAV_LABEL, order: OW_NAV_ORDER },
} as const;

/**
 * The slice of the client context {@link registerOfficialWritingSlots} needs.
 * Structural so the module stays free of the official client packages.
 */
export interface OfficialWritingSlotHost {
  effect(callback: () => () => void, name?: string): void;
  slots: {
    inject(key: string, callback: () => () => void): () => void;
    register(options: Record<string, unknown>, component: unknown): () => void;
  };
}

/** Components + the `main` panel's injected face, supplied by the client wiring (OW-10). */
export interface OfficialWritingSlotParts {
  panel: unknown;
  navigation: unknown;
  mainInject: () => Record<string, unknown>;
}

/**
 * Register the writing `main` panel and its paired `sidebar.panellist` entry.
 * Each registration is owned by `ctx.effect`, so unloading the plugin revokes
 * both (page entry disappears with the plugin — no leaked navigation).
 */
export function registerOfficialWritingSlots(ctx: OfficialWritingSlotHost, parts: OfficialWritingSlotParts): void {
  ctx.effect(() =>
    ctx.slots.inject("main", () =>
      ctx.slots.register({ ...OW_SLOTS.main, inject: parts.mainInject }, parts.panel),
    ),
  );
  ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ ...OW_SLOTS.navigation }, parts.navigation)));
}
