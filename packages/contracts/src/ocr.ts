import type { ActorContext, ResourceOwner } from './governance.js';

/**
 * OCR service contract (subpath `workdsh-contracts/ocr`).
 *
 * DTOs and the service surface only — no business implementation, no Cordis,
 * UI or storage dependency. The single self-hosted engine (model deployed by
 * the operator, never hard-coded by the plugin) is reached through a thin
 * protocol adapter (OCR-03/OCR-09); this contract fixes the task object, the
 * status machine and the normalized result shape those adapters must produce.
 */

export type OcrSourceKind = 'image' | 'pdf-scanned' | 'pdf-image';
export type OcrTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/**
 * Self-hosted OCR service protocol family. All four values are implemented in
 * 0.1; the value only selects the request/response encoding of the one engine.
 * A value outside this whitelist fails loud with `OCR_ENGINE_UNAVAILABLE`.
 */
export type OcrSelfHostedProtocol = 'custom' | 'openai-vision' | 'paddle-serving' | 'ollama';

/** Engine configuration persisted through `ctx.settings`; `credentialRef` is a CredentialRef, never plaintext. */
export interface OcrEngineConfig {
  /** Local server endpoint, e.g. `http://127.0.0.1:8xxx`. */
  readonly endpoint: string;
  readonly protocol: OcrSelfHostedProtocol; // default 'custom'
  readonly credentialRef?: string;          // CredentialRef; empty for unauthenticated intranet
  /**
   * Model name; required for `openai-vision`/`ollama`, optional and usually
   * blank for `custom`/`paddle-serving` (the service's default model is used).
   */
  readonly model?: string;
  /** Optional display alias only; never sent in a request. */
  readonly modelHint?: string;
  readonly timeoutMs?: number;              // single HTTP request timeout
  readonly maxConcurrency?: number;         // submit concurrency ceiling
  readonly preferAsync?: boolean;           // prefer async when the service supports it
  readonly allowSelfSignedTls?: boolean;    // default false (verify the certificate chain)
  /** Read-only: whether `endpoint` (and, when present, its credential) is configured. */
  readonly configured?: boolean;
}

export type OcrErrorCode =
  | 'OCR_SOURCE_INVALID'
  | 'OCR_SOURCE_TOO_LARGE'
  | 'OCR_SOURCE_CORRUPT'
  | 'OCR_PAGE_RANGE_INVALID'
  | 'OCR_ENGINE_UNAVAILABLE'
  | 'OCR_ENGINE_FAILED'
  | 'OCR_TASK_NOT_FOUND'
  | 'OCR_TASK_TERMINAL'
  | 'OCR_TASK_ACTIVE'
  | 'OCR_CONCURRENCY_LIMIT'
  | 'OCR_INGEST_TARGET_UNAVAILABLE'
  | 'OCR_UNAUTHORIZED';

export interface OcrSubmitInput {
  readonly kind: OcrSourceKind;
  readonly name: string;
  /** Exactly one of: library original (assetId), verbatim host path, or agent artifact. */
  readonly ref: { readonly assetId?: string; readonly revisionId?: string; readonly hostPath?: string };
  readonly options?: {
    readonly language?: string;
    /** 1-based inclusive absolute page range; PDF only. Out of range → OCR_PAGE_RANGE_INVALID. */
    readonly pageRange?: readonly [number, number];
  };
  /** Idempotency key: repeating the same operationId returns the original task. */
  readonly operationId: string;
}

export interface OcrPageResult {
  readonly page: number;
  readonly text: string;
  readonly blocks: readonly { type: string; bbox?: readonly number[]; text: string }[];
}

export interface OcrTask {
  readonly id: string;
  readonly status: OcrTaskStatus;
  readonly kind: OcrSourceKind;
  readonly name: string;
  readonly owner: ResourceOwner;
  readonly progress: { readonly done: number; readonly total: number };
  /** Self-hosted async job id; reconcile against the remote before refreshing local state. */
  readonly engineJobId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly failure?: { readonly code: OcrErrorCode; readonly message: string };
}

export interface OcrResult {
  readonly taskId: string;
  readonly pages: readonly OcrPageResult[];
  readonly markdown: string;
  readonly warnings: readonly string[];
}

export interface OcrService {
  submit(actor: ActorContext, input: OcrSubmitInput, signal?: AbortSignal): Promise<OcrTask>;
  status(actor: ActorContext, taskId: string, signal?: AbortSignal): Promise<OcrTask>;
  /** Task list (for the task page/service surface, not a model tool). */
  list(
    actor: ActorContext,
    query?: { readonly status?: OcrTaskStatus; readonly limit?: number },
    signal?: AbortSignal,
  ): Promise<readonly OcrTask[]>;
  /** Only a `succeeded` task yields a result; other states fail with the matching error. */
  result(actor: ActorContext, taskId: string, signal?: AbortSignal): Promise<OcrResult>;
  cancel(actor: ActorContext, taskId: string, signal?: AbortSignal): Promise<OcrTask>;
  /**
   * Remove a TERMINAL task and its stored result from the task page. A task
   * that is still queued/running fails with `OCR_TASK_ACTIVE` — cancel it
   * first. Removal is permanent: the result record is deleted, not archived.
   */
  remove(actor: ActorContext, taskId: string, signal?: AbortSignal): Promise<void>;
  /**
   * Follow-up ingest. The OCR markdown is always landed as a library asset
   * (idempotent on `ocr-ingest:<taskId>`); when `knowledge.kbId` is given the
   * same asset is additionally REGISTERED as a KB document through
   * `KnowledgeService.upload` with `attach` (no body copy, no second asset).
   * A requested target whose service was never attached fails loud with
   * `OCR_INGEST_TARGET_UNAVAILABLE` rather than being silently dropped.
   */
  ingest(
    actor: ActorContext,
    taskId: string,
    target: { readonly library?: { readonly parentId?: string }; readonly knowledge?: { readonly kbId: string } },
    signal?: AbortSignal,
  ): Promise<{ readonly assetId: string; readonly revisionId: string }>;
}
