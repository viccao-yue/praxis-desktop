import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-skill';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-tools';
import { professionalAuthoringSkills, skillCreatorContent, skillCreatorMeta } from './authoring/professional.js';
import { SkillManager, type SkillManagerOptions } from './services/manager.js';
import { registerSkillManagementConnection } from './services/connection-api.js';
import { registerSkillLifecycleTools } from './services/lifecycle-tools.js';

export * from './services/manager.js';
export * from './shared.js';
export { registerSkillManagementConnection } from './services/connection-api.js';
export { registerSkillLifecycleTools } from './services/lifecycle-tools.js';

export const name = 'workdsh-plugin-skills';
export const inject = ['skills', 'connection', 'tools'];

export { skillCreatorContent } from './authoring/professional.js';

/**
 * Built-in skills gated behind administrator feature-pack toggles (B8-003).
 * Off by default so enterprise deployments do not expose external video tools
 * or internal vendor-specific playbooks unless explicitly enabled in `/admin`.
 */
export const OPTIONAL_BUNDLED_SKILLS: ReadonlySet<string> = new Set([
  'libtv-skill',
  'changqingyun-product-intro',
  'expense-invoices',
  'kubercon-deploy',
  'kubercon-kubectl',
]);

export function parseEnabledOptionalSkills(raw: string | undefined = process.env.WORKDSH_ENABLED_OPTIONAL_SKILLS): ReadonlySet<string> {
  if (!raw) return new Set();
  return new Set(raw.split(',').map(item => item.trim()).filter(Boolean));
}

export function isBundledSkillEnabled(skillName: string, enabledOptional: ReadonlySet<string> = parseEnabledOptionalSkills()): boolean {
  return !OPTIONAL_BUNDLED_SKILLS.has(skillName) || enabledOptional.has(skillName);
}

export interface SkillsHostOptions extends SkillManagerOptions {
  readonly enabledOptionalSkills?: ReadonlySet<string> | readonly string[];
}

export function applySkillsHost(ctx: Context, options: SkillsHostOptions = {}): void {
  new SkillManager(ctx, options);
  const enabledOptional = options.enabledOptionalSkills !== undefined
    ? new Set(options.enabledOptionalSkills)
    : parseEnabledOptionalSkills();
  for (const skill of professionalAuthoringSkills) {
    if (!isBundledSkillEnabled(skill.name, enabledOptional)) continue;
    ctx.effect(() => ctx.skills.register({
      ...skill,
      source: 'bundled',
      resourceBase: { kind: 'directory', path: fileURLToPath(new URL(`../resources/skills/${skill.name}/`, import.meta.url)) },
    }));
  }
  registerSkillManagementConnection(ctx);
  registerSkillLifecycleTools(ctx);
  ctx.effect(() => ctx.skills.register({
    ...skillCreatorMeta,
    source: 'bundled',
    content: skillCreatorContent,
    resourceBase: { kind: 'directory', path: fileURLToPath(new URL('../resources/skills/workdsh-skill-creator', import.meta.url)) },
  }));
}

export const apply = applySkillsHost;
