import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DesktopAuthority } from './desktop-authority.js';

export interface OrganizationSecret {
  name: string;
  value?: string | null;
}
export interface OrganizationMcp {
  id: string;
  displayName?: string;
  transport: string;
  command?: string | null;
  args?: readonly string[] | null;
  url?: string | null;
  headers?: readonly OrganizationSecret[] | null;
  env?: readonly OrganizationSecret[] | null;
}
export interface OrganizationSkill {
  id: string;
  displayName?: string;
  kind?: string;
  body?: string | null;
}
export interface OrganizationTooling {
  fingerprint: string;
  mcps: OrganizationMcp[];
  skills: OrganizationSkill[];
}

interface ToolingState {
  fingerprint: string;
  skills: string[];
}

interface ConnectorSync {
  syncOrganization?(servers: readonly OrganizationMcp[]): Promise<readonly string[]>;
}
interface SkillSync {
  detail(name: string): Promise<{ revision?: string; state?: string; document?: string } | undefined>;
  update(request: { name: string; document: string; expectedRevision: string }): Promise<unknown>;
  saveDraft(request: { name: string; document: string; scope?: 'shared-agents' | 'profile' }): Promise<{ id: string; revision: string }>;
  publishDraft(id: string, expectedRevision: string): Promise<unknown>;
  setEnabled(name: string, enabled: boolean): Promise<unknown>;
}

const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function skillNameOf(id: string): string {
  return id.trim().toLowerCase().replace(/_+/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
}

export function skillDocument(skill: OrganizationSkill): { name: string; document: string } {
  const name = skillNameOf(skill.id);
  if (!skillNamePattern.test(name)) throw new Error('organization skill id is invalid');
  const body = (skill.body ?? '').trim();
  if (!body) throw new Error('organization skill body is empty');
  if (/^---\s*\r?\n/.test(body)) return { name, document: body.endsWith('\n') ? body : `${body}\n` };
  const description = (skill.displayName?.trim() || name).replace(/\r?\n/g, ' ');
  return { name, document: `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n` };
}

export function parseOrganizationTooling(value: unknown): OrganizationTooling {
  if (!value || typeof value !== 'object') throw new Error('organization tooling response invalid');
  const row = value as Record<string, unknown>;
  if (typeof row.fingerprint !== 'string' || !row.fingerprint || !Array.isArray(row.mcps) || !Array.isArray(row.skills))
    throw new Error('organization tooling response invalid');
  return { fingerprint: row.fingerprint, mcps: row.mcps as OrganizationMcp[], skills: row.skills as OrganizationSkill[] };
}

async function readState(path: string): Promise<ToolingState | undefined> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as ToolingState;
    if (typeof value.fingerprint === 'string' && Array.isArray(value.skills)) return value;
  } catch { /* first sync or unreadable state */ }
  return undefined;
}

async function writeState(path: string, state: ToolingState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}

async function applySkills(skills: SkillSync, delivered: readonly OrganizationSkill[], previous: readonly string[]): Promise<string[]> {
  const wanted = new Set<string>();
  for (const skill of delivered) {
    if (skill.kind && skill.kind !== 'markdown') continue;
    try {
      const { name, document } = skillDocument(skill);
      wanted.add(name);
      const current = await skills.detail(name);
      if (!current) {
        const draft = await skills.saveDraft({ name, document, scope: 'shared-agents' });
        await skills.publishDraft(draft.id, draft.revision);
        continue;
      }
      if (current.state === 'disabled') await skills.setEnabled(name, true);
      const latest = await skills.detail(name);
      if (latest?.revision && latest.document !== document) await skills.update({ name, document, expectedRevision: latest.revision });
    } catch { /* Keep other delivered skills even if one document cannot be installed. */ }
  }
  for (const name of previous) {
    if (wanted.has(name)) continue;
    const current = await skills.detail(name);
    if (current?.state === 'enabled' || current?.state === 'invalid') await skills.setEnabled(name, false).catch(() => undefined);
  }
  return [...wanted];
}

/** Pull the member's effective MCP/Skill set and apply it to the local Desktop runtime. */
export async function syncDesktopTooling(
  authority: DesktopAuthority,
  connectors: ConnectorSync | undefined,
  skills: SkillSync | undefined,
  stateFile: string,
  signal?: AbortSignal,
): Promise<OrganizationTooling> {
  const delivered = parseOrganizationTooling(await authority.tooling(signal));
  const previous = await readState(stateFile);
  if (previous?.fingerprint === delivered.fingerprint) return delivered;
  if (delivered.mcps.length && !connectors?.syncOrganization) throw new Error('organization connectors unavailable');
  if (connectors?.syncOrganization) await connectors.syncOrganization(delivered.mcps);
  if (delivered.skills.length && !skills) throw new Error('organization skills unavailable');
  const managedSkills = skills ? await applySkills(skills, delivered.skills, previous?.skills ?? []) : previous?.skills ?? [];
  await writeState(stateFile, { fingerprint: delivered.fingerprint, skills: managedSkills });
  return delivered;
}

export function toolingStateFile(authFile: string): string {
  return join(dirname(authFile), 'enterprise-tooling.json');
}
