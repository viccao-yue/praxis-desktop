/**
 * Shared handle resolver & paths for `workdsh-plugin-assets`.
 *
 * Wave 1 supports session attachment handles (`sha256:<64hex>` or `<64hex>`).
 * Wave 3 extends the same registry to resolve persistent `my` / `team` assets
 * so `table_exec` seamlessly mixes session temporary tables and team tables.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  deriveAndCacheAsset,
  extensionToKind,
  normalizeSha256,
  readDerivedMeta,
  type DerivedAssetMeta,
} from 'workdsh-asset-core';

export interface ResolvedAssetLocation {
  readonly handle: string;
  readonly sha256: string;
  readonly name: string;
  readonly originalPath?: string;
  readonly meta: DerivedAssetMeta;
  readonly cacheRoot: string;
}

export type ExternalHandleResolver = (handle: string) => Promise<ResolvedAssetLocation | undefined>;

export function resolveAssetsCacheRoot(configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return resolve(explicit);
  const envRoot = process.env.WORKDSH_ASSETS_CACHE_ROOT?.trim();
  if (envRoot) return resolve(envRoot);
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return resolve(join(dshHome, 'assets-cache'));
}

/**
 * Shared derived cache root for `team` assets on Web (`WORKDSH_ASSETS_TEAM_CACHE_ROOT`).
 * Falls back to `resolveAssetsCacheRoot()` in single-user Desktop or test environments.
 */
export function resolveTeamAssetsCacheRoot(configured?: string): string {
  const explicit = configured?.trim();
  if (explicit) return resolve(explicit);
  const envRoot = process.env.WORKDSH_ASSETS_TEAM_CACHE_ROOT?.trim();
  if (envRoot) return resolve(envRoot);
  return resolveAssetsCacheRoot();
}

export function resolveExportsDir(cacheRoot: string): string {
  return join(cacheRoot, 'exports');
}

export interface HandleRegistry {
  registerOriginal(sha256: string, info: { name: string; originalPath?: string }): void;
  registerExternalResolver(resolver: ExternalHandleResolver): () => void;
  resolve(handle: string, signal?: AbortSignal): Promise<ResolvedAssetLocation | undefined>;
}

/**
 * Process-local handle lookup backed by the content-addressed derived cache on disk
 * (so entries survive restarts as long as `sha256` derived artifacts exist).
 */
export function createHandleRegistry(cacheRoot: string, teamCacheRoot?: string): HandleRegistry {
  const originals = new Map<string, { name: string; originalPath?: string }>();
  const externalResolvers = new Set<ExternalHandleResolver>();
  const searchRoots = teamCacheRoot && teamCacheRoot !== cacheRoot ? [cacheRoot, teamCacheRoot] : [cacheRoot];

  return {
    registerOriginal(sha256, info) {
      const hex = normalizeSha256(sha256);
      originals.set(hex, info);
    },
    registerExternalResolver(resolver) {
      externalResolvers.add(resolver);
      return () => {
        externalResolvers.delete(resolver);
      };
    },
    async resolve(handle, signal) {
      const trimmed = handle.trim();
      if (!trimmed) return undefined;

      // Try external persistent asset resolvers first (Wave 3 `my`/`team` handles).
      for (const resolver of externalResolvers) {
        const hit = await resolver(trimmed);
        if (hit) return hit;
      }

      let hex: string;
      try {
        hex = normalizeSha256(trimmed);
      } catch {
        return undefined;
      }

      const orig = originals.get(hex);
      const expectedKind = orig?.name ? (extensionToKind(orig.name) ?? 'unknown') : undefined;
      for (const root of searchRoots) {
        const cached = await readDerivedMeta(root, hex, expectedKind);
        if (cached) {
          return {
            handle: `sha256:${hex}`,
            sha256: hex,
            name: orig?.name ?? cached.name,
            ...(orig?.originalPath ? { originalPath: orig.originalPath } : {}),
            meta: cached,
            cacheRoot: root,
          };
        }
      }

      // Lazy derivation fallback if the original was registered on disk without cached metadata yet.
      if (orig?.originalPath && existsSync(orig.originalPath)) {
        const bytes = new Uint8Array(await readFile(orig.originalPath));
        const meta = await deriveAndCacheAsset({
          cacheRoot,
          sha256: hex,
          name: orig.name,
          bytes,
          signal,
        });
        return {
          handle: `sha256:${hex}`,
          sha256: hex,
          name: orig.name,
          originalPath: orig.originalPath,
          meta,
          cacheRoot,
        };
      }
      return undefined;
    },
  };
}
