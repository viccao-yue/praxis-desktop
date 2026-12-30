/**
 * Drop-in Cordis replacement for official `id: attachment-local` (B5-001 / B7-001).
 *
 * Preserves the full `@deepseek-ai/dsh-attachment` contract and verbatim byte-for-byte
 * persistence by subclassing `@deepseek-ai/dsh-attachment-local`, while automatically
 * triggering `workdsh-asset-core` `sha256`-keyed immutable derivation & speculative P0
 * offline OCR on BOTH saved files (`saveFile`/`saveFileStream`) and saved chat images
 * (`saveImage`/`saveImages`).
 *
 * Fail-open guarantee: parse failures, OCR outages, encrypted files, or unsupported
 * extensions NEVER block attachment uploads or sending messages.
 */
import { readFile } from 'node:fs/promises';
import type { Context } from '@deepseek-ai/cordis';
import type {
  FileAttachmentRef,
  ImageAttachmentRef,
  SaveFileAttachment,
  SaveFileStreamAttachment,
  SaveImageAttachment,
} from '@deepseek-ai/dsh-attachment';
import {
  LocalAttachmentStore,
  type Config as LocalAttachmentConfig,
} from '@deepseek-ai/dsh-attachment-local';
import {
  OCR_PRIORITY_CHAT,
  deriveAndCacheAsset,
  normalizeSha256,
  type DerivedAssetMeta,
  type OcrProgressEvent,
} from 'workdsh-asset-core';
import { TABULAR_ASSETS_ENABLED, isTabularExtension } from 'workdsh-asset-core/formats';
import { createOcrGateway, type OcrGateway } from './ocr-client.js';
import { resolveAssetsCacheRoot } from './registry.js';

export interface KaiwuAttachmentConfig extends LocalAttachmentConfig {
  /** Override derived cache root; defaults to `WORKDSH_ASSETS_CACHE_ROOT` or `<DSH_HOME>/assets-cache`. */
  assetsCacheRoot?: string;
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Emitted (best-effort) whenever a file or image attachment finishes sha256 derivation. */
    'workdsh-assets/derived'(payload: {
      ref: FileAttachmentRef | ImageAttachmentRef;
      isImage?: boolean;
      meta: DerivedAssetMeta;
      hostPath?: string;
    }): void;
  }
}

function extForImageMediaType(mediaType?: string): string {
  if (mediaType === 'image/jpeg') return '.jpg';
  if (mediaType === 'image/webp') return '.webp';
  if (mediaType === 'image/gif') return '.gif';
  return '.png';
}

function imageDisplayName(ref: ImageAttachmentRef): string {
  const raw = ref.name?.trim();
  if (raw && /\.[a-z0-9]{2,5}$/i.test(raw)) return raw;
  const ext = extForImageMediaType(ref.mediaType);
  if (raw) return `${raw}${ext}`;
  const shortHex = String(ref.attachmentId).replace(/^sha256:/, '').slice(0, 8);
  return `image-${shortHex}${ext}`;
}

export class KaiwuAttachmentStore extends LocalAttachmentStore {
  readonly assetsCacheRoot: string;
  private readonly ownerCtx: Context;
  private ocrGateway: OcrGateway;
  private readonly inflightDerivations = new Map<string, Promise<DerivedAssetMeta | undefined>>();

  constructor(ctx: Context, config: KaiwuAttachmentConfig = {}) {
    super(ctx, config);
    this.ownerCtx = ctx;
    this.assetsCacheRoot = resolveAssetsCacheRoot(config.assetsCacheRoot);
    this.ocrGateway = createOcrGateway();
  }

  /** Attach the shared plugin `OcrGateway` so chat pre-warm shares live progress tracking. */
  setOcrGateway(gateway: OcrGateway): void {
    this.ocrGateway = gateway;
  }

  override async saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    const ref = await super.saveFile(input);
    // Preserve caller buffer integrity and pre-warm derivation/OCR immediately on upload.
    void this.ensureDerived(ref, Uint8Array.from(input.data)).catch(() => {});
    return ref;
  }

  override async saveFileStream(input: SaveFileStreamAttachment): Promise<FileAttachmentRef> {
    const ref = await super.saveFileStream(input);
    void this.ensureDerived(ref).catch(() => {});
    return ref;
  }

  override async saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    const ref = await super.saveImage(input);
    void this.ensureDerivedImage(ref).catch(() => {});
    return ref;
  }

  override async saveImages(inputs: readonly SaveImageAttachment[]): Promise<readonly ImageAttachmentRef[]> {
    const refs = await super.saveImages(inputs);
    for (const ref of refs) {
      void this.ensureDerivedImage(ref).catch(() => {});
    }
    return refs;
  }

  /**
   * Ensure a `sha256` derived cache exists for a file attachment. Idempotent & deduplicated
   * across speculative upload pre-warm and synchronous `agent/pre-step` waits (B7-002).
   */
  async ensureDerived(
    ref: FileAttachmentRef,
    knownBytes?: Uint8Array,
    signal?: AbortSignal,
    options?: { readonly sessionId?: string; readonly onProgress?: (evt: OcrProgressEvent) => void },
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
    const inflightKey = `file:${hex}`;
    const existing = this.inflightDerivations.get(inflightKey);
    if (existing) {
      return this.awaitWithSignal(existing, signal);
    }

    const job = (async (): Promise<DerivedAssetMeta | undefined> => {
      const hostPath = this.fileHostPath(ref);
      const bytes = knownBytes ?? (hostPath ? new Uint8Array(await readFile(hostPath)) : undefined);
      if (!bytes) return undefined;
      const ocrStatus = await this.ocrGateway.getStatus();
      const meta = await deriveAndCacheAsset({
        cacheRoot: this.assetsCacheRoot,
        sha256: hex,
        name: ref.name,
        bytes,
        ...(ocrStatus.configured
          ? {
              ocrFingerprint: ocrStatus.fingerprint,
              ocrPriority: OCR_PRIORITY_CHAT,
              ocrRunner: (req) =>
                this.ocrGateway.runOcr({
                  ...req,
                  source: 'chat',
                  ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
                }),
              onProgress: options?.onProgress,
            }
          : {}),
      });
      try {
        this.ownerCtx.emit('workdsh-assets/derived', { ref, isImage: false, meta, hostPath });
      } catch {
        // Observer failures never fail derivation.
      }
      return meta;
    })().finally(() => {
      this.inflightDerivations.delete(inflightKey);
    });

    this.inflightDerivations.set(inflightKey, job);
    return this.awaitWithSignal(job, signal);
  }

  /**
   * Ensure a `sha256` derived OCR cache exists for a chat image attachment (`type: 'image'`).
   */
  async ensureDerivedImage(
    ref: ImageAttachmentRef,
    signal?: AbortSignal,
    options?: { readonly sessionId?: string; readonly onProgress?: (evt: OcrProgressEvent) => void },
  ): Promise<DerivedAssetMeta | undefined> {
    let hex: string;
    try {
      hex = normalizeSha256(String(ref.attachmentId));
    } catch {
      return undefined;
    }
    const inflightKey = `image:${hex}`;
    const existing = this.inflightDerivations.get(inflightKey);
    if (existing) {
      return this.awaitWithSignal(existing, signal);
    }

    const displayName = imageDisplayName(ref);
    const job = (async (): Promise<DerivedAssetMeta | undefined> => {
      const hostPath = this.imageHostPath(ref);
      const bytes = hostPath ? new Uint8Array(await readFile(hostPath)) : undefined;
      if (!bytes) return undefined;
      const ocrStatus = await this.ocrGateway.getStatus();
      const meta = await deriveAndCacheAsset({
        cacheRoot: this.assetsCacheRoot,
        sha256: hex,
        name: displayName,
        bytes,
        ...(ocrStatus.configured
          ? {
              ocrFingerprint: ocrStatus.fingerprint,
              ocrPriority: OCR_PRIORITY_CHAT,
              ocrRunner: (req) =>
                this.ocrGateway.runOcr({
                  ...req,
                  source: 'chat',
                  ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
                }),
              onProgress: options?.onProgress,
            }
          : {}),
      });
      try {
        this.ownerCtx.emit('workdsh-assets/derived', { ref, isImage: true, meta, hostPath });
      } catch {
        // Observer failures never fail derivation.
      }
      return meta;
    })().finally(() => {
      this.inflightDerivations.delete(inflightKey);
    });

    this.inflightDerivations.set(inflightKey, job);
    return this.awaitWithSignal(job, signal);
  }

  private awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(signal.reason ?? new Error('ABORTED'));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error('ABORTED'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (val) => {
          signal.removeEventListener('abort', onAbort);
          resolve(val);
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  }
}

export default KaiwuAttachmentStore;
