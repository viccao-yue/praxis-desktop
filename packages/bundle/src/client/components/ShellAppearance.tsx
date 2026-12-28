import * as React from 'react';

/** Renders nothing when shadowing an official UI slot we intentionally hide. */
export function EmptySlot(): null {
  return null;
}

/** Marker rendered inside `settings.section.icon` so CSS hides the owning nav button across locales. */
export function hiddenSettingsSectionMarker(sectionId: string): () => React.ReactElement {
  return function HiddenSettingsSectionMarker() {
    return <span data-praxis-hidden-settings-section={sectionId} />;
  };
}

/** Presentation-only adapter for the pinned Harness layout. Never changes hit areas. */
export function ShellAppearance() {
  return <style>{`
    [class$="_sidebarCol"] { border-right-color: transparent; }
    [data-platform="darwin"] [class$="_centerCol"] { border-left-color: transparent; }
    [data-side="sidebar"]:hover { background: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); }
    [data-side="sidebar"][data-dragging] { background: color-mix(in srgb, var(--dsw-alias-label-primary) 9%, transparent); }
    /* Slot wrappers nest the mark; hide residual EmptyHero headline + preview badge. */
    [class*="_headline"]:has([data-praxis-hero-lockup]) > [class*="_titleGroup"] { display: none !important; }
    [data-praxis-hero-lockup] { animation: none !important; transform: translateY(-20px) !important; }
    /* Sidebar lockup already includes wordmark; drop duplicate name and clip rail to capsule. */
    [class*="_brandIdentity"]:has([data-praxis-sidebar-lockup]) [class*="_brandName"] { display: none !important; }
    [class*="_brandIdentity"]:has([data-praxis-sidebar-lockup]) { gap: 0 !important; }
    [class*="_railMark"] [data-praxis-sidebar-lockup] {
      width: 24px !important;
      overflow: hidden;
    }
    /* Hide permission selector in composer and collapse its wrapper when no sibling control renders. */
    [data-slot="conversation.input.permission"] { display: none !important; }
    [class*="_modes"]:has(> [data-slot="conversation.input.permission"]):not(:has(> [data-slot="conversation.input.plan"] > *)) {
      display: none !important;
    }
    /* Hide native agent-preset mode switcher above composer (keep summoned digital employee indicator). */
    [data-slot="conversation.hero.agentPreset"]:not(:has([data-praxis-summoned-expert])) {
      display: none !important;
    }
    /* Hide Agent Presets navigation item in Settings dialog (standard mode only). */
    button:has([data-praxis-hidden-settings-section="agent-presets"]) {
      display: none !important;
    }
    /* Hide thumbs-up / thumbs-down feedback buttons across all turns. */
    [data-turn-tail] [data-clock="end"] button[aria-label="好的回答"],
    [data-turn-tail] [data-clock="end"] button[aria-label="有问题的回答"],
    [data-turn-tail] [data-clock="end"] button[aria-label="取消标记"],
    [data-turn-tail] [data-clock="end"] button[aria-label="Good response"],
    [data-turn-tail] [data-clock="end"] button[aria-label="Bad response"],
    [data-turn-tail] [data-clock="end"] button[aria-label="Remove rating"] {
      display: none !important;
    }
    /* On turns with asset/KB sources, hide the un-sourced built-in copy icon only once copy-with-sources is rendered. */
    [data-turn-tail]:has(:is([data-source="assets-turn-tail"], [data-source="kb-turn-tail"])):has([data-action="copy-answer-with-sources"]) [data-clock="end"] > button:not([data-action="copy-answer-with-sources"]):is(
      [aria-label="复制"],
      [aria-label="复制成功"],
      [aria-label="已复制"],
      [aria-label="Copy"],
      [aria-label="Copied"],
      [aria-label="コピー"],
      [aria-label="コピーしました"],
      [aria-label="Copiar"],
      [aria-label="Copiado"],
      [aria-label="Copier"],
      [aria-label="Copié"],
      [aria-label="Kopieren"],
      [aria-label="Kopiert"],
      [aria-label="Копировать"],
      [aria-label="Скопировано"]
    ) {
      display: none !important;
    }
    [data-sidebar-scrollport] > nav { overscroll-behavior: contain; }
  `}</style>;
}
