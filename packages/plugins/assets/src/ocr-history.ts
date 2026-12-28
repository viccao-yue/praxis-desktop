/**
 * Strictly member-private OCR recognition history store (`<myRoot>/index/ocr-history.json`).
 *
 * Honors B1-002 / B7-003 privacy boundaries: every member only sees their own OCR jobs
 * (chat uploads, standalone OCR panel uploads, `my` assets, and `team` uploads they triggered).
 * Never written to the shared `team` space.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  OcrParserEngine,
  OcrRuntimeOptions,
  OcrStatus,
  OcrVisualClass,
} from 'workdsh-asset-core';
import type { AssetSpace } from './storage.js';

export type OcrHistorySource = 'chat' | 'assets' | 'standalone';
export type OcrHistoryTrigger = 'auto-scanned' | 'auto-image' | 'manual' | 'rerun';

export interface OcrHistoryEntry {
  readonly id: string;
  readonly sha256: string;
  readonly kind: 'pdf' | 'image';
  readonly fileName: string;
  readonly mediaType: string;
  readonly bytes: number;
  readonly source: OcrHistorySource;
  readonly trigger: OcrHistoryTrigger;
  readonly space?: AssetSpace;
  readonly nodeId?: string;
  readonly assetHandle?: string;
  readonly originalPath?: string;
  readonly cacheRoot: string;
  readonly status: 'queued' | 'running' | 'ready' | 'no_text' | 'failed';
  readonly visualClass?: OcrVisualClass;
  readonly parserEngine?: OcrParserEngine;
  readonly pageCount?: number;
  readonly extractedChars: number;
  readonly durationMs?: number;
  readonly errorMessage?: string;
  readonly warnings?: readonly string[];
  readonly options?: Partial<OcrRuntimeOptions>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const MAX_HISTORY_ENTRIES = 500;

function writeAtomicSync(target: string, data: string | Uint8Array): void {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, data);
  renameSync(tmp, target);
}

export class OcrHistoryStore {
  readonly myRoot: string;
  private readonly filePath: string;

  constructor(myRoot: string) {
    this.myRoot = myRoot;
    this.filePath = join(myRoot, 'index', 'ocr-history.json');
  }

  private readAll(): OcrHistoryEntry[] {
    if (!existsSync(this.filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as OcrHistoryEntry[]) : [];
    } catch {
      return [];
    }
  }

  private writeAll(entries: readonly OcrHistoryEntry[]): void {
    const trimmed = entries.slice(0, MAX_HISTORY_ENTRIES);
    writeAtomicSync(this.filePath, JSON.stringify(trimmed, null, 2));
  }

  /** Save original bytes for standalone / chat previews under member-private directory. */
  storeStandaloneOriginal(sha256: string, bytes: Uint8Array): string {
    const target = join(this.myRoot, 'ocr-originals', sha256.slice(0, 2), sha256);
    if (!existsSync(target)) {
      writeAtomicSync(target, bytes);
    }
    return target;
  }

  list(filter?: {
    readonly source?: OcrHistorySource;
    readonly status?: OcrHistoryEntry['status'];
    readonly query?: string;
    readonly limit?: number;
  }): OcrHistoryEntry[] {
    let items = this.readAll();
    if (filter?.source) items = items.filter((e) => e.source === filter.source);
    if (filter?.status) items = items.filter((e) => e.status === filter.status);
    if (filter?.query?.trim()) {
      const q = filter.query.trim().toLowerCase();
      items = items.filter((e) => e.fileName.toLowerCase().includes(q) || e.sha256.startsWith(q));
    }
    const limit = Math.max(1, Math.min(MAX_HISTORY_ENTRIES, filter?.limit ?? 200));
    return items.slice(0, limit);
  }

  get(id: string): OcrHistoryEntry | undefined {
    return this.readAll().find((e) => e.id === id);
  }

  record(input: Omit<OcrHistoryEntry, 'id' | 'createdAt' | 'updatedAt'> & { readonly id?: string }): OcrHistoryEntry {
    const now = new Date().toISOString();
    const list = this.readAll();
    const existingIdx = input.id
      ? list.findIndex((e) => e.id === input.id)
      : list.findIndex(
          (e) =>
            e.sha256 === input.sha256 &&
            e.source === input.source &&
            (e.nodeId ?? '') === (input.nodeId ?? '') &&
            (e.source === 'chat' || e.status === 'queued' || e.status === 'running'),
        );
    const entry: OcrHistoryEntry = {
      ...input,
      id: existingIdx >= 0 ? list[existingIdx]!.id : (input.id ?? `ocr-${randomUUID().slice(0, 12)}`),
      createdAt: existingIdx >= 0 ? list[existingIdx]!.createdAt : now,
      updatedAt: now,
    };
    const next = existingIdx >= 0
      ? [entry, ...list.slice(0, existingIdx), ...list.slice(existingIdx + 1)]
      : [entry, ...list];
    this.writeAll(next);
    return entry;
  }

  update(id: string, patch: Partial<Omit<OcrHistoryEntry, 'id' | 'createdAt'>>): OcrHistoryEntry | undefined {
    const list = this.readAll();
    const idx = list.findIndex((e) => e.id === id);
    if (idx < 0) return undefined;
    const updated: OcrHistoryEntry = {
      ...list[idx]!,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    const next = [updated, ...list.slice(0, idx), ...list.slice(idx + 1)];
    this.writeAll(next);
    return updated;
  }

  remove(id: string): boolean {
    const list = this.readAll();
    const next = list.filter((e) => e.id !== id);
    if (next.length === list.length) return false;
    this.writeAll(next);
    return true;
  }
}

export function ocrStatusToHistoryStatus(status?: OcrStatus): OcrHistoryEntry['status'] {
  if (status === 'ready') return 'ready';
  if (status === 'no_text') return 'no_text';
  if (status === 'pending') return 'queued';
  if (status === 'failed') return 'failed';
  return 'ready';
}
