// Review this inventory when the kaiwu release adds or removes a package.
// Only product packages are selected or exposed by the default personal Profile.
export const PRODUCT_PACKAGES = Object.freeze([
  'workdsh-plugin-connectors',
  'workdsh-plugin-experts',
  'workdsh-plugin-library',
  'workdsh-plugin-knowledge',
  'workdsh-plugin-official-writing',
  'workdsh-plugin-projects',
  'workdsh-plugin-skills',
  'workdsh-plugin-workbenches',
])

// External enterprise packages: installed explicitly, never included in the base installer.
export const ENTERPRISE_PACKAGES = Object.freeze([
  'workdsh-provider-identity-enterprise',
  'workdsh-plugin-enterprise-collaboration',
  'workdsh-enterprise-connection',
])

/** Non-workdsh bundles activated for the default personal Profile. */
export const PERSONAL_DEFAULT_EXTRA_BUNDLES = Object.freeze([
  '@deepseek-ai/dsh-experimental-auto-review',
])

// Keep the already shipped community catalog integrations on the same Profile.
export const CATALOG_PACKAGES = Object.freeze({
  '@cocofhu/skillhub': '0.2.16',
  dshmarket: '1.66.8',
  // Praxis plugins that shipped preinstalled. Versions track DSH 0.2.1;
  // the 0.1.7 pins no longer resolve on this runtime.
  'dsh-ui-appearance': '0.1.23',
  'dsh-better-sidebar': '0.28.0',
  '@xmanrui/dsh-im': '5.4.0',
  // Praxis: layered memory + self-evolving skills (replaces dsh-living-memory).
  // Overlay upgrades strip living-memory and enable mnemon via local-runtime migration.
  'dsh-mnemon': '0.5.47',
  // Praxis: image transcription for text-only models (设置 → 视觉增强).
  'dsh-vision-plugin': '1.4.0',
  // Praxis default community plugins (personal base installer).
  'dsh-mineru': '0.1.15',
  // Skill command /drawai-canvas. https://www.npmjs.com/package/dsh-drawai
  'dsh-drawai': '0.3.4',
  // 0.8+ requires DSH >=0.2.1-rc.3. This runtime is 0.2.2-rc.5.
  'dsh-remotion': '0.7.0',
  // https://www.npmjs.com/package/dsh-comfyui
  'dsh-comfyui': '0.5.5',
  // Native browser_* tools for personal and enterprise Profiles.
  // https://www.npmjs.com/package/dsh-playwright-browser — verified on DSH 0.2.2-rc.5
  'dsh-playwright-browser': '0.1.3',
  // Praxis: conversation mic → 语音输入（浏览器 Web Speech / 云端 ASR）。
  // https://www.npmjs.com/package/@bittersmilezzz/dsh-asr-voice
  // https://github.com/bitterSmilezzz/dsh-asr-voice — peer range ^0.2.0-rc.2
  '@bittersmilezzz/dsh-asr-voice': '0.4.7',
  // Praxis: free web search tools (personal + enterprise same Profile).
  // https://www.npmjs.com/package/dsh-free-search — engines.dsh >=0.1.7-rc.1
  'dsh-free-search': '0.9.31',
  // Context dashboard and /context for both Desktop spaces.
  'dsh-context': '0.85.1',
  // WorkBuddy model bridge for personal and enterprise Homes.
  // https://www.npmjs.com/package/dsh-connect-workbuddy
  'dsh-connect-workbuddy': '5.36.1',
  // Do NOT default-install @lucagiftzek/dsh-mail yet: packaged Host smoke hits
  // ERR_REQUIRE_ESM_RACE_CONDITION via mailparser/htmlparser2/dom-serializer.
  // Keep dsh-email (paper-plane / sidebar workbench) out of defaults as well.
  // Session recycle bin for personal and enterprise Homes (GitHub-only; see
  // CATALOG_PACKAGE_INSTALL_SPECS). Do not use the npm package of the same
  // name — that is a different plugin (fountunt/dsh-session-cleaner).
  // 0.7.9 matches DSH 0.2.2-rc.5; 0.8.x requires >=0.2.3-alpha.2.
  'dsh-session-cleaner': '0.7.9',
})

/** Install specs that differ from the package version (GitHub-only catalog pins). */
export const CATALOG_PACKAGE_INSTALL_SPECS = Object.freeze({
  'dsh-session-cleaner': 'github:jackxiao17/dsh-session-cleaner#v0.7.9',
})

/** Dependency string written into the packaged kaiwu Profile. */
export function catalogDependencySpec(name) {
  return CATALOG_PACKAGE_INSTALL_SPECS[name] ?? CATALOG_PACKAGES[name]
}

/** Full dependency map for prepare/install of community catalog packages. */
export function catalogDependencies() {
  return Object.fromEntries(Object.keys(CATALOG_PACKAGES).map(name => [name, catalogDependencySpec(name)]))
}

export const RELEASE_PACKAGES = Object.freeze([
  'workdsh-contracts',
  'workdsh-ui',
  'workdsh-provider-identity-local',
  'workdsh-provider-browser-session',
  'workdsh-plugin-audit',
  'workdsh-plugin-access',
  'workdsh-plugin-skills',
  'workdsh-plugin-experts',
  'workdsh-plugin-connectors',
  'workdsh-plugin-library',
  'workdsh-plugin-knowledge',
  'workdsh-plugin-official-writing',
  'workdsh-bundle',
  'workdsh-plugin-projects',
  'workdsh-plugin-workbenches',
])

export const PACKAGE_DIRECTORIES = Object.freeze({
  'workdsh-contracts': './contracts',
  'workdsh-ui': './ui',
  'workdsh-provider-identity-local': './providers/identity-local',
  'workdsh-provider-browser-session': './providers/browser-session',
  'workdsh-plugin-audit': './plugins/audit',
  'workdsh-plugin-access': './plugins/access',
  'workdsh-plugin-skills': './plugins/skills',
  'workdsh-plugin-experts': './plugins/experts',
  'workdsh-plugin-connectors': './plugins/connectors',
  'workdsh-plugin-library': './plugins/library',
  'workdsh-plugin-knowledge': './plugins/knowledge',
  'workdsh-plugin-official-writing': './plugins/official-writing',
  'workdsh-bundle': './bundle',
  'workdsh-plugin-projects': './plugins/projects',
  'workdsh-plugin-workbenches': './plugins/workbenches',
  'workdsh-provider-identity-enterprise': './providers/identity-enterprise',
  'workdsh-plugin-enterprise-collaboration': './plugins/enterprise-collaboration',
})
