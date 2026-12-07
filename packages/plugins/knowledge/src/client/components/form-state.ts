/**
 * Knowledge settings form state (KB-06) — framework-free helpers for the
 * `settings.section` form, kept out of the React component so Node tests can
 * exercise the exact validation and option set the page renders (OCR-08
 * precedent).
 *
 * The client never talks to the Host settings service directly: reads and
 * writes go through the official `ctx.configForms` form (`client.tsx` passes
 * it into the section via the slot inject face), and the two API Key
 * plaintexts go through the plugin credential bridge (`management.ts`), which
 * fronts the Host `ctx.credentials` domain. No response in either path can
 * carry a Key.
 */

export type KbEmbeddingProtocol = 'custom' | 'openai-compatible';

/** Shape of the `workdsh-knowledge` settings section as the page edits it. */
export interface KbSettingsFormValues {
  embeddingProtocol: KbEmbeddingProtocol;
  embeddingEndpoint: string;
  embeddingModel: string;
  /** `''` while the number input stands cleared (a draft-only state the save validation refuses). */
  embeddingTimeoutMs: number | '';
  embeddingAllowSelfSignedTls: boolean;
  rerankEndpoint: string;
  rerankTimeoutMs: number | '';
  rerankAllowSelfSignedTls: boolean;
}

/**
 * One serialized field operation of the official `ConfigForm.mutate(ops)`
 * atomic namespace write (same wire shape the OCR settings page verified
 * against the locked official bundle).
 */
export type KbSettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly [string]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly [string] };

/**
 * Structural slice of the official `ConfigForm<T>` the section consumes
 * (runtime object passed by `client.tsx` is the official
 * `ctx.configForms.get('workdsh-knowledge')` form).
 */
export interface KbSettingsForm {
  getSnapshot(): {
    status: 'loading' | 'ready' | 'unavailable';
    value: KbSettingsFormValues | undefined;
    writable: boolean;
    mode: 'host' | 'memory';
  };
  subscribe(listener: () => void): () => void;
  set(field: string, value: unknown): Promise<boolean>;
  unset(field: string): Promise<boolean>;
  /** One atomic namespace write: one revision fence, one Host validation, one persistence decision. */
  mutate(ops: readonly KbSettingsPathOp[], expectedRevision?: number): Promise<boolean>;
}

/**
 * The CredentialRefs the page writes the two API Keys under. MUST stay equal
 * to the Host's `KB_EMBEDDING_CREDENTIAL_REF_DEFAULT` /
 * `KB_RERANK_CREDENTIAL_REF_DEFAULT` (src/settings/index.ts): the page has no
 * ref input, so both sides fix the same refs by convention.
 */
export const KB_EMBEDDING_CREDENTIAL_REF_FALLBACK = 'WORKDSH_KB_EMBEDDING_API_KEY';
export const KB_RERANK_CREDENTIAL_REF_FALLBACK = 'WORKDSH_KB_RERANK_API_KEY';

/** The embedding protocol dropdown. */
export const KB_EMBEDDING_PROTOCOL_OPTIONS: readonly { readonly value: KbEmbeddingProtocol; readonly label: string }[] = [
  { value: 'custom', label: '自建契约（custom，POST /embed）' },
  { value: 'openai-compatible', label: 'OpenAI 兼容（POST /embeddings）' },
] as const;

/** Protocols addressed by model name; the page shows (and requires) `model` for them only. */
export const KB_MODEL_REQUIRED_PROTOCOLS: readonly KbEmbeddingProtocol[] = ['openai-compatible'] as const;

export function isEmbeddingModelRequired(protocol: KbEmbeddingProtocol): boolean {
  return KB_MODEL_REQUIRED_PROTOCOLS.includes(protocol);
}

const ENDPOINT_PREFIX = /^https?:\/\//i;

/**
 * Normalize one count-style `<input type="number">` value: a cleared or
 * unparseable field reads as `''` (rendered empty) instead of snapping to 0.
 */
export function readCountInput(value: string): number | '' {
  if (!value.trim()) return '';
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : '';
}

/**
 * Client-side validation mirroring the Host engine adapters so the form
 * refuses the same inputs before a write crosses the wire. An endpoint left
 * blank means "unconfigured" (vector retrieval unavailable) — that is a legal
 * state, not an error. Returns the first error message, or null.
 */
export function validateKbSettingsInput(input: KbSettingsFormValues): string | null {
  const embeddingEndpoint = input.embeddingEndpoint.trim();
  if (embeddingEndpoint && !ENDPOINT_PREFIX.test(embeddingEndpoint)) return 'embedding 端点必须以 http:// 或 https:// 开头。';
  if (isEmbeddingModelRequired(input.embeddingProtocol) && embeddingEndpoint && !input.embeddingModel.trim()) {
    return `embedding 协议 ${input.embeddingProtocol} 必须配置模型名。`;
  }
  const rerankEndpoint = input.rerankEndpoint.trim();
  if (rerankEndpoint && !ENDPOINT_PREFIX.test(rerankEndpoint)) return 'rerank 端点必须以 http:// 或 https:// 开头。';
  for (const [field, raw] of [['embeddingTimeoutMs', input.embeddingTimeoutMs], ['rerankTimeoutMs', input.rerankTimeoutMs]] as const) {
    const value = typeof raw === 'string' ? Number(raw) : raw;
    if (!Number.isInteger(value) || value < 1) return `配置项 ${field} 必须为正整数。`;
  }
  return null;
}
