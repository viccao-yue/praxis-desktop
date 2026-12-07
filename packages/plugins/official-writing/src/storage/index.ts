/**
 * Storage entry for the official-writing plugin (OW-05, issue-005).
 *
 * `openOfficialWritingDomain` is the only sanctioned seam from a Host context
 * to the durable writing data: it opens the single official domain
 * (`workdsh_official_writing`) through `ctx.storageDomain` and registers the
 * close on `ctx.effect` so the lifecycle owns disposal. No second storage
 * backend, no direct KV access anywhere else in the plugin.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import { officialWritingDomainSpec } from './domain.js';
import { WritingStore } from './writing-store.js';

export type OfficialWritingDomain = Domain<typeof officialWritingDomainSpec>;

/** Open the official-writing domain; close is owned by the caller's `ctx.effect`. */
export async function openOfficialWritingDomain(ctx: Context): Promise<OfficialWritingDomain> {
  const domain = await ctx.storageDomain.open(officialWritingDomainSpec);
  ctx.effect(
    () => () => {
      void domain.close();
    },
    'workdshOfficialWriting.domainClose',
  );
  return domain;
}

export { officialWritingDomainSpec, WritingStore };
export type { WritingTaskInput, WritingTaskView } from './writing-store.js';
export {
  blankInputKey,
  citationBindingRecordSchema,
  citationKey,
  draftKey,
  draftRecordSchema,
  inputKey,
  inputSectionDraftSchema,
  outlineKey,
  outlineRecordSchema,
  recordKey,
  sessionInputRecordSchema,
  sessionKey,
  taskKey,
  writingRecordSchema,
  writingSessionRecordSchema,
  writingTaskRecordSchema,
} from './domain.js';
export type {
  CitationBindingRecord,
  DraftRecord,
  OutlineRecord,
  SessionInputRecord,
  WritingRecordRecord,
  WritingSessionRecord,
  WritingTaskRecord,
} from './domain.js';
export type { OfficialWritingErrorCode } from '../domain/errors.js';
export { OfficialWritingError } from '../domain/errors.js';
