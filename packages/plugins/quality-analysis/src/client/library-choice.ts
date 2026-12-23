import type { QualityLibraryChoice } from './QualityLibraryImport.js';
export interface ChoiceEntryLike {
  readonly kind: 'folder' | 'asset';
  readonly name: string;
  readonly assetId?: string;
  readonly asset?: { readonly id: string; readonly kind: string; readonly status: string };
  readonly revision?: { readonly id: string; readonly assetId: string };
}
/** A display entry is only a reference. Host independently checks ownership and revision. */
export function qualityLibraryChoice(entry: ChoiceEntryLike): QualityLibraryChoice | undefined {
  const { asset, revision } = entry;
  if (entry.kind !== 'asset' || !asset || !revision || asset.status !== 'active' ||
    entry.assetId !== asset.id || revision.assetId !== asset.id ||
    (asset.kind !== 'csv' && asset.kind !== 'xlsx')) return undefined;
  return Object.freeze({ assetId: asset.id, revisionId: revision.id, title: entry.name, format: asset.kind });
}
