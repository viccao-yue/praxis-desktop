import * as React from 'react';
import { assetFileUrl, type AssetSpace } from './management.js';

export interface AssetsOriginalSurfaceProps {
  readonly source: {
    readonly assetId: string;
    readonly revisionId: string;
    readonly name: string;
    readonly kind?: string;
    readonly space?: AssetSpace;
  };
  readonly management?: unknown;
  readonly previewRegistry?: unknown;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly onSaved?: (entry: any) => void;
}

export function AssetsOriginalSurface({ source }: AssetsOriginalSurfaceProps): React.ReactElement {
  const space: AssetSpace = source.space ?? 'my';
  return (
    <div style={{ padding: 16, fontSize: 13 }}>
      <strong>{source.name}</strong>
      <div style={{ marginTop: 8 }}>
        <a href={assetFileUrl(space, source.assetId, true)}>下载原件</a>
      </div>
    </div>
  );
}

export function createAssetsNativeFileClient(_ctx?: unknown) {
  return {
    open: async (input: { assetId: string; revisionId: string; sessionId?: string; space?: AssetSpace; returnPanel?: { id: string; label: string } }, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const url = assetFileUrl(input.space ?? 'my', input.assetId, true);
      window.open(url, '_blank', 'noopener');
    },
  };
}

export function createAssetsOriginalPanelClient() {
  return createAssetsNativeFileClient();
}
