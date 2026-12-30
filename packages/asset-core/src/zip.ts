/**
 * Unified ZIP safety guard: protects against zip bombs, path traversal,
 * oversized single entries, excessive entry counts, and compression-ratio attacks.
 *
 * Counts ACTUAL inflated stream bytes rather than trusting ZIP header metadata.
 */
import JSZip from 'jszip';

export interface ZipBudgetLimits {
  readonly inputBytes?: number;
  readonly expandedBytes?: number;
  readonly entryBytes?: number;
  readonly entries?: number;
  readonly maxRatio?: number;
  readonly ratioMinUncompressedBytes?: number;
}

export const DEFAULT_ZIP_LIMITS: Required<ZipBudgetLimits> = Object.freeze({
  inputBytes: 50 * 1024 * 1024,
  expandedBytes: 100 * 1024 * 1024,
  entryBytes: 32 * 1024 * 1024,
  entries: 5_000,
  maxRatio: 200,
  ratioMinUncompressedBytes: 1024 * 1024,
});

export interface ArchiveBudgetReport {
  readonly inputBytes: number;
  readonly expandedBytes: number;
  readonly entries: number;
}

type ZipEntryDetails = { readonly compressedSize?: number; readonly uncompressedSize?: number };
type ZipInternalStream = {
  on(event: 'data', cb: (chunk: Uint8Array) => void): void;
  on(event: 'error', cb: (err: unknown) => void): void;
  on(event: 'end', cb: () => void): void;
  pause(): void;
  resume(): void;
};
type CheckedZipEntry = JSZip.JSZipObject & {
  readonly unsafeOriginalName?: string;
  readonly _data?: ZipEntryDetails;
  internalStream(type: 'uint8array'): ZipInternalStream;
};

function validateLimits(limits: ZipBudgetLimits = {}): Required<ZipBudgetLimits> {
  const budget: Required<ZipBudgetLimits> = { ...DEFAULT_ZIP_LIMITS, ...limits };
  for (const [key, value] of Object.entries(budget)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`ARCHIVE_INVALID_BUDGET:${key}`);
    }
  }
  return budget;
}

function assertSafeEntryPath(original: string, errorCode: string): void {
  if (
    original.startsWith('/')
    || /^[a-z]:/i.test(original)
    || /[\\:\u0000]/.test(original)
    || original.split('/').some(part => part === '..')
  ) {
    throw new Error(errorCode);
  }
}

/**
 * Counts actual inflated chunks before loading full buffers into memory.
 */
export async function checkArchiveBudget(
  bytes: Uint8Array,
  limits: ZipBudgetLimits = {},
  signal?: AbortSignal,
): Promise<ArchiveBudgetReport> {
  const budget = validateLimits(limits);
  signal?.throwIfAborted();
  if (bytes.byteLength > budget.inputBytes) throw new Error('ARCHIVE_INPUT_LIMIT');
  if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('ARCHIVE_INVALID');
  let zip: JSZip;
  // Disable CRC32 during preflight so we stream-count inflated bytes before any full entry buffer.
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false });
  } catch {
    throw new Error('ARCHIVE_INVALID');
  }
  const entries = Object.values(zip.files) as CheckedZipEntry[];
  if (entries.length > budget.entries) throw new Error('ARCHIVE_ENTRY_LIMIT');
  let expandedBytes = 0;
  for (const entry of entries) {
    signal?.throwIfAborted();
    const original = entry.unsafeOriginalName ?? entry.name;
    assertSafeEntryPath(original, 'ARCHIVE_UNSAFE_PATH');
    if (entry.dir) continue;
    const declaredCompressed = entry._data?.compressedSize ?? 0;
    let entryBytes = 0;
    const stream = entry.internalStream('uint8array');
    await new Promise<void>((resolve, reject) => {
      let finished = false;
      const end = (error?: unknown): void => {
        if (finished) return;
        finished = true;
        stream.pause();
        signal?.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve();
      };
      const abort = (): void => end(signal?.reason ?? new Error('ARCHIVE_ABORTED'));
      signal?.addEventListener('abort', abort, { once: true });
      stream.on('data', (chunk: Uint8Array) => {
        if (finished) return;
        entryBytes += chunk.byteLength;
        expandedBytes += chunk.byteLength;
        if (entryBytes > budget.entryBytes) {
          end(new Error('ARCHIVE_SINGLE_ENTRY_LIMIT'));
        } else if (expandedBytes > budget.expandedBytes) {
          end(new Error('ARCHIVE_EXPANDED_LIMIT'));
        } else if (
          entryBytes > budget.ratioMinUncompressedBytes
          && declaredCompressed >= 0
          && entryBytes / Math.max(1, declaredCompressed) > budget.maxRatio
        ) {
          end(new Error('ARCHIVE_RATIO_LIMIT'));
        }
      });
      stream.on('error', (error: unknown) => end(error));
      stream.on('end', () => end());
      if (signal?.aborted) abort();
      else stream.resume();
    });
  }
  signal?.throwIfAborted();
  return Object.freeze({ inputBytes: bytes.byteLength, expandedBytes, entries: entries.length });
}

/**
 * Safely opens an OOXML zip container after verifying actual inflated byte budgets,
 * compression ratios, entry paths, and CRC32 integrity.
 * Preserves legacy `library/*` error codes expected by existing consumers.
 */
export async function safeZip(
  bytes: Uint8Array,
  signal?: AbortSignal,
  limits: ZipBudgetLimits = {},
): Promise<JSZip> {
  signal?.throwIfAborted();
  if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('library/invalid-office-file');
  }
  try {
    await checkArchiveBudget(bytes, limits, signal);
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    if (code === 'ARCHIVE_UNSAFE_PATH') throw new Error('library/archive-path');
    if (
      code === 'ARCHIVE_INPUT_LIMIT'
      || code === 'ARCHIVE_ENTRY_LIMIT'
      || code === 'ARCHIVE_SINGLE_ENTRY_LIMIT'
      || code === 'ARCHIVE_EXPANDED_LIMIT'
      || code === 'ARCHIVE_RATIO_LIMIT'
    ) {
      throw new Error('library/archive-limit');
    }
    if (code === 'ARCHIVE_INVALID') throw new Error('library/invalid-office-file');
    throw error;
  }
  signal?.throwIfAborted();
  try {
    return await JSZip.loadAsync(bytes, { checkCRC32: true });
  } catch {
    throw new Error('library/invalid-office-file');
  }
}

/** Backwards-compatible alias for tabular callers expecting `checkTabularArchiveBudget`. */
export const checkTabularArchiveBudget = (
  bytes: Uint8Array,
  limits: { inputBytes?: number; expandedBytes?: number; entryBytes?: number; entries?: number } = {},
  signal?: AbortSignal,
): Promise<ArchiveBudgetReport> =>
  checkArchiveBudget(
    bytes,
    {
      inputBytes: limits.inputBytes ?? 8 * 1024 * 1024,
      expandedBytes: limits.expandedBytes ?? 64 * 1024 * 1024,
      entryBytes: limits.entryBytes ?? 16 * 1024 * 1024,
      entries: limits.entries ?? 1024,
    },
    signal,
  );
