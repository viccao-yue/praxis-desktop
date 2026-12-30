/**
 * Pull and apply organization-delivered MCP servers and Skills inside the Desktop Host.
 *
 * Organization plugin bundle distribution happens in Desktop Main before Host launch;
 * this module deliberately handles only runtime MCP & Skill synchronization.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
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

export interface OrganizationMcpSyncResult {
  readonly applied: readonly string[];
  readonly failed: readonly { id: string; reason: string }[];
}

export interface ToolingSyncReport {
  readonly tooling: OrganizationTooling;
  readonly skipped: boolean;
  readonly partial: boolean;
  readonly failedMcps: readonly { id: string; reason: string }[];
  readonly failedSkills: readonly { id: string; reason: string }[];
}

interface ToolingState {
  fingerprint: string;
  skills: string[];
}

interface ConnectorSync {
  syncOrganization?(servers: readonly OrganizationMcp[]): Promise<readonly string[] | OrganizationMcpSyncResult>;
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
  return {
    fingerprint: row.fingerprint,
    mcps: row.mcps as OrganizationMcp[],
    skills: row.skills as OrganizationSkill[],
  };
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
  const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await rename(temp, path);
}

async function applySkills(
  skills: SkillSync,
  delivered: readonly OrganizationSkill[],
  previous: readonly string[],
): Promise<{ managed: string[]; failed: Array<{ id: string; reason: string }> }> {
  const attempted = new Set<string>();
  const managed = new Set<string>();
  const failed: Array<{ id: string; reason: string }> = [];

  for (const skill of delivered) {
    if (skill.kind && skill.kind !== 'markdown') continue;
    const candidateName = skillNameOf(skill.id);
    if (skillNamePattern.test(candidateName)) attempted.add(candidateName);
    try {
      const { name, document } = skillDocument(skill);
      attempted.add(name);
      const current = await skills.detail(name);
      if (!current) {
        const draft = await skills.saveDraft({ name, document, scope: 'shared-agents' });
        await skills.publishDraft(draft.id, draft.revision);
        managed.add(name);
        continue;
      }
      if (current.state === 'disabled') await skills.setEnabled(name, true);
      const latest = await skills.detail(name);
      if (latest?.revision && latest.document !== document) {
        await skills.update({ name, document, expectedRevision: latest.revision });
      }
      managed.add(name);
    } catch (error) {
      // Keep previously managed skill tracked so a transient update error does not disable it.
      if (previous.includes(candidateName)) managed.add(candidateName);
      failed.push({ id: skill.id, reason: error instanceof Error ? error.message : 'skill/apply-failed' });
    }
  }

  for (const name of previous) {
    if (attempted.has(name)) continue;
    try {
      const current = await skills.detail(name);
      if (current?.state === 'enabled' || current?.state === 'invalid') {
        await skills.setEnabled(name, false);
      }
    } catch (error) {
      managed.add(name);
      failed.push({ id: name, reason: error instanceof Error ? error.message : 'skill/disable-failed' });
    }
  }

  return { managed: [...managed], failed };
}

/** Pull the member's effective MCP/Skill set and apply it incrementally to the local Desktop runtime. */
export async function syncDesktopTooling(
  authority: DesktopAuthority,
  connectors: ConnectorSync | undefined,
  skills: SkillSync | undefined,
  stateFile: string,
  signal?: AbortSignal,
): Promise<ToolingSyncReport> {
  const delivered = parseOrganizationTooling(await authority.tooling(signal));
  const previous = await readState(stateFile);
  if (previous?.fingerprint === delivered.fingerprint) {
    return { tooling: delivered, skipped: true, partial: false, failedMcps: [], failedSkills: [] };
  }

  let failedMcps: Array<{ id: string; reason: string }> = [];
  if (connectors?.syncOrganization) {
    const mcpResult = await connectors.syncOrganization(delivered.mcps);
    if (!Array.isArray(mcpResult) && 'failed' in mcpResult && Array.isArray(mcpResult.failed)) {
      failedMcps = [...mcpResult.failed];
    }
  } else if (delivered.mcps.length > 0) {
    throw new Error('organization connectors unavailable');
  }

  let managedSkills = previous?.skills ?? [];
  let failedSkills: Array<{ id: string; reason: string }> = [];
  if (skills) {
    const skillResult = await applySkills(skills, delivered.skills, previous?.skills ?? []);
    managedSkills = skillResult.managed;
    failedSkills = skillResult.failed;
  } else if (delivered.skills.length > 0 || (previous?.skills.length ?? 0) > 0) {
    throw new Error('organization skills unavailable');
  }

  const partial = failedMcps.length > 0 || failedSkills.length > 0;
  // Never advance the cached fingerprint on partial failure so the next poll retries automatically.
  const nextFingerprint = partial ? (previous?.fingerprint ?? '') : delivered.fingerprint;
  await writeState(stateFile, { fingerprint: nextFingerprint, skills: managedSkills });
  return { tooling: delivered, skipped: false, partial, failedMcps, failedSkills };
}

export function toolingStateFile(authFile: string): string {
  return join(dirname(authFile), 'enterprise-tooling.json');
}
