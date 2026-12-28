/**
 * Drop-in Cordis replacement for official `id: attachment-local`.
 *
 * Preserves the full `@deepseek-ai/dsh-attachment` contract and verbatim byte-for-byte
 * persistence by subclassing `@deepseek-ai/dsh-attachment-local`, while automatically
 * triggering `workdsh-asset-core` `sha256`-keyed immutable derivation on every saved file.
 *
 * Fail-open guarantee: parse failures, encrypted files, scanned PDFs, or unsupported
 * extensions NEVER block attachment uploads or sending messages.
 */
import { readFile } from 'node:fs/promises';
import type { Context } from '@deepseek-ai/cordis';
import type {
  FileAttachmentRef,
  SaveFileAttachment,
  SaveFileStreamAttachment,
} from '@deepseek-ai/dsh-attachment';
import {
  LocalAttachmentStore,
  type Config as LocalAttachmentConfig,
} from '@deepseek-ai/dsh-attachment-local';
import {
  deriveAndCacheAsset,
  normalizeSha256,
  type DerivedAssetMeta,
} from 'workdsh-asset-core';
import { TABULAR_ASSETS_ENABLED, isTabularExtension } from 'workdsh-asset-core/formats';
import { resolveAssetsCacheRoot } from './registry.js';

export interface KaiwuAttachmentConfig extends LocalAttachmentConfig {
  /** Override derived cache root; defaults to `WORKDSH_ASSETS_CACHE_ROOT` or `<DSH_HOME>/assets-cache`. */
  assetsCacheRoot?: string;
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Emitted (best-effort) whenever a file attachment finishes sha256 derivation. */
    'workdsh-assets/derived'(payload: {
      ref: FileAttachmentRef;
      meta: DerivedAssetMeta;
      hostPath?: string;
    }): void;
  }
}

export class KaiwuAttachmentStore extends LocalAttachmentStore {
  readonly assetsCacheRoot: string;
  private readonly ownerCtx: Context;
  private readonly inflightDerivations = new Map<string, Promise<DerivedAssetMeta | undefined>>();

  constructor(ctx: Context, config: KaiwuAttachmentConfig = {}) {
    super(ctx, config);
    this.ownerCtx = ctx;
    this.assetsCacheRoot = resolveAssetsCacheRoot(config.assetsCacheRoot);
  }

  override async saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    const ref = await super.saveFile(input);
    // Preserve caller buffer integrity and never block or fail upload on derivation errors.
    void this.ensureDerived(ref, Uint8Array.from(input.data)).catch(() => {});
    return ref;
  }

  override async saveFileStream(input: SaveFileStreamAttachment): Promise<FileAttachmentRef> {
    const ref = await super.saveFileStream(input);
    // Read verbatim stored file lazily instead of holding full stream in memory during upload.
    void this.ensureDerived(ref).catch(() => {});
    return ref;
  }

  /**
   * Ensure a `sha256` derived cache exists for `ref`. Idempotent across calls
   * and safe across multiple Web member Host processes.
   */
  async ensureDerived(
    ref: FileAttachmentRef,
    knownBytes?: Uint8Array,
    signal?: AbortSignal,
  ): Promise<DerivedAssetMeta | undefined> {
    if (!TABULAR_ASSETS_ENABLED && isTabularExtension(ref.name, { enableTabular: true })) {
      return undefined;
    }
    let hex: string;
    try {
      hex = normalizeSha256(String(ref.attachmentId));
    } catch {
      return undefined;
    }
    const existing = this.inflightDerivations.get(hex);
    if (existing) return existing;

    const job = (async (): Promise<DerivedAssetMeta | undefined> => {
      const hostPath = this.fileHostPath(ref);
      const bytes = knownBytes ?? (hostPath ? new Uint8Array(await readFile(hostPath)) : undefined);
      if (!bytes) return undefined;
      const meta = await deriveAndCacheAsset({
        cacheRoot: this.assetsCacheRoot,
        sha256: hex,
        name: ref.name,
        bytes,
        signal,
      });
      try {
        this.ownerCtx.emit('workdsh-assets/derived', { ref, meta, hostPath });
      } catch {
        // Observer failures never fail derivation.
      }
      return meta;
    })().finally(() => {
      this.inflightDerivations.delete(hex);
    });

    this.inflightDerivations.set(hex, job);
    return job;
  }
}

export default KaiwuAttachmentStore;
