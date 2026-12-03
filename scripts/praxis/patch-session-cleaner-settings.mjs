#!/usr/bin/env node
/**
 * Move dsh-session-cleaner「会话回收站」from the sidebar footer into 设置.
 * Optional community plugin: missing package is a no-op. Personal and
 * enterprise share the same settings shell once the plugin is installed.
 *
 * Usage:
 *   node scripts/praxis/patch-session-cleaner-settings.mjs <profile-root>
 *   node scripts/praxis/patch-session-cleaner-settings.mjs --self-test
 */
import { existsSync, globSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const PACKAGE_NAME = 'dsh-session-cleaner'
const MARKER = '/* praxis-session-cleaner-settings */'

const FOOTER = `ctx.slots.inject("sidebar.footer.action", function* () {
        yield ctx.slots.register({
          name: "sidebar.footer.action",
          id: "session-cleaner-trash",
          order: 30, // 侧栏底部，归档入口之下
          locale: NS,
          inject: footerInjected
        }, TrashFooterAction);
      });`

const SETTINGS = `${MARKER}
      ctx.slots.inject("settings.section", function* () {
        yield ctx.slots.register({
          name: "settings.section",
          id: "session-cleaner-trash",
          order: 72,
          label: "会话回收站",
          locale: NS,
          inject: footerInjected
        }, TrashSettingsSection);
      });`

const SETTINGS_COMPONENT = `function TrashSettingsSection(props) {
      const { t, openTrashUi: openPanel } = props;
      React.useEffect(() => { try { openPanel(); } catch { /* ignore */ } }, []);
      try {
        return h("section", {
          className: "scl-settings",
          style: { padding: "8px 0", display: "grid", gap: "12px", maxWidth: "420px" }
        },
          h("p", {
            style: { margin: 0, color: "var(--dsw-alias-label-secondary)", fontSize: "14px", lineHeight: "22px" }
          }, t("dialog.retention")),
          h("button", {
            type: "button",
            className: "scl-footerBtn",
            "aria-label": t("trash.title"),
            onClick: () => openPanel()
          },
            h(P.IconArchiveOutlineRegular, { size: 16 }),
            h("span", null, t("trash.title"))
          )
        );
      } catch { return null; }
    }

    `

const FOOTER_ANCHOR = 'function TrashFooterAction(props) {'

export function patchSessionCleanerSettingsSource(source) {
  if (source.includes(MARKER) && source.includes('TrashSettingsSection') && !source.includes('sidebar.footer.action')) {
    return { source, changed: false, already: true }
  }

  let next = source
  if (!next.includes('TrashSettingsSection')) {
    const at = next.indexOf(FOOTER_ANCHOR)
    if (at < 0) throw new Error('session-cleaner TrashFooterAction missing; refuse to leave 会话回收站 in the sidebar')
    next = next.slice(0, at) + SETTINGS_COMPONENT + next.slice(at)
  }

  if (next.includes(FOOTER)) {
    next = next.replace(FOOTER, SETTINGS)
  } else if (next.includes('sidebar.footer.action') && next.includes('session-cleaner-trash')) {
    throw new Error('session-cleaner sidebar.footer.action changed; refuse to leave 会话回收站 in the sidebar')
  } else if (!next.includes(MARKER)) {
    throw new Error('session-cleaner sidebar.footer.action missing; refuse to leave 会话回收站 unmoved')
  }

  if (!next.includes(MARKER) || !next.includes('settings.section') || !next.includes('TrashSettingsSection') || next.includes('sidebar.footer.action')) {
    throw new Error('session-cleaner settings patch did not apply')
  }
  return { source: next, changed: next !== source, already: false }
}

function collectTargets(root) {
  const targets = new Set()
  const direct = join(resolve(root), 'node_modules', PACKAGE_NAME, 'lib', 'client.js')
  if (existsSync(direct)) targets.add(realpathSync(direct))
  for (const match of globSync(`**/node_modules/${PACKAGE_NAME}/lib/client.js`, {
    cwd: resolve(root),
    absolute: true,
    nodir: true,
  })) {
    if (existsSync(match)) targets.add(realpathSync(match))
  }
  return [...targets]
}

export function patchSessionCleanerSettingsAt(profile) {
  const targets = collectTargets(profile)
  if (!targets.length) return []
  const results = []
  for (const path of targets) {
    const patched = patchSessionCleanerSettingsSource(readFileSync(path, 'utf8'))
    if (patched.changed) writeFileSync(path, patched.source)
    results.push({ file: path, ...patched })
  }
  return results
}

const invoked = process.argv[1]?.endsWith('patch-session-cleaner-settings.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const sample = `${FOOTER_ANCHOR}
      const { t } = props;
    }
    const footerInjected = () => ({ openTrashUi });
    function apply(ctx) {
      ${FOOTER}
    }`
  const once = patchSessionCleanerSettingsSource(sample)
  if (!once.changed || !once.source.includes(MARKER) || !once.source.includes('settings.section') || !once.source.includes('TrashSettingsSection') || once.source.includes('sidebar.footer.action')) {
    throw new Error('self-test did not move 会话回收站 into 设置')
  }
  const twice = patchSessionCleanerSettingsSource(once.source)
  if (!twice.already || twice.source !== once.source) throw new Error('self-test was not idempotent')
  let missing = false
  try { patchSessionCleanerSettingsSource('no session cleaner') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted an unknown session-cleaner bundle')
  console.log('session-cleaner-settings patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  patchSessionCleanerSettingsAt(process.argv[2])
}
