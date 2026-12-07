/**
 * Retry semantics for the ingest state machine (D17 / P1-13, KB-04; plan
 * §7.5). The `KnowledgeService.retry` method itself lands with the KB-03
 * manager (it owns the documents table and the run pipeline); this module
 * fixes the decision semantics every caller shares:
 *
 *   - A `failed` document may retry while `attempts < retry.maxAttempts`; the
 *     retry flips it back to `pending` and the re-run follows the CURRENT rule
 *     (plan §7.5: rule changes do not auto-re-run stored documents — the
 *     explicit retry is the rebuild entry point).
 *   - A `ready` document may ALWAYS retry (KB-05, issue-006 v5): the explicit
 *     per-document rebuild is how an embedding-generation migration re-embeds
 *     the store (the `hadVectors` run flag lets the run through the generation
 *     gate). It is a deliberate management action, so the failure-retry budget
 *     does not throttle it; the re-run still increments `attempts` for the
 *     audit trail.
 *   - `attempts` counts whole parse+index runs: it is incremented when a run
 *     starts (the `pending → parsing` transition). Beyond the budget a FAILED
 *     document is returned with a warning and is NOT requeued.
 *   - Admission rejections (format/size/name/metadata/dedup — see
 *     `ADMISSION_REJECTION_CODES`) fail the document straight from `pending`
 *     to `failed` BEFORE a run starts, so they never consume an attempt.
 */
import type { KbIngestStatus } from 'workdsh-contracts/knowledge';

export type RetryPlan =
  | {
      /** Flip the document back to `pending`; the re-run increments attempts at its `pending → parsing` transition. */
      readonly action: 'requeue';
      readonly note: string;
    }
  | {
      /** Budget exhausted: return the current failed document with this warning; never requeue. */
      readonly action: 'exhausted';
      readonly warning: string;
    }
  | {
      /** The document is neither `failed` nor `ready` — retry is not applicable. */
      readonly action: 'invalid-state';
    };

export function planRetry(
  doc: { readonly status: KbIngestStatus; readonly attempts: number },
  maxAttempts: number,
): RetryPlan {
  // The explicit rebuild edge: a READY document re-ingests under the current
  // rule regardless of the failure budget (generation migration entry point).
  if (doc.status === 'ready') return { action: 'requeue', note: '已置回待处理，将按当前规则重新解析与索引（显式重建）。' };
  if (doc.status !== 'failed') return { action: 'invalid-state' };
  if (doc.attempts >= maxAttempts) {
    return { action: 'exhausted', warning: `重试已达上限（attempts=${doc.attempts}，maxAttempts=${maxAttempts}），不再置回 pending。` };
  }
  return { action: 'requeue', note: '已置回待处理，将按当前规则重新解析与索引。' };
}
