import * as React from 'react';
import type { Context } from '@deepseek-ai/cordis';
import { createAssetsClient } from './client/management.js';
import { AssetsPanel } from './client/AssetsPanel.js';
import { AssetsAssetPicker } from './client/AssetsPicker.js';
import { AssetsAssistantActions, AssetsTurnSources } from './client/AssetsTurnSources.js';
import {
  AssetsOriginalSurface,
  createAssetsNativeFileClient,
  createAssetsOriginalPanelClient,
  type AssetsOriginalSurfaceProps,
} from './client/AssetsOriginalSurface.js';

export const name = 'workdsh-assets-client';
export const inject = ['slots', 'layout'];

function AssetsNavIcon({ size = 20 }: { readonly size?: number }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M8 13h8M8 16h5" />
    </svg>
  );
}

/** Minimal pluggable preview registry compatible with `quality-analysis`. */
function createPreviewRegistry() {
  const providers = new Set<unknown>();
  return {
    register(provider: unknown) {
      providers.add(provider);
      return () => { providers.delete(provider); };
    },
    list: () => [...providers],
    resolve: () => undefined,
  };
}

export function apply(ctx: Context): void {
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort(), 'workdsh.assets.client');

  const management = createAssetsClient(ctx, lifetime.signal);
  const previewRegistry = createPreviewRegistry();
  ctx.provide('workdshAssetsPreview' as never, previewRegistry);

  const slots = ctx.get('slots') as unknown as {
    inject(key: string, factory: () => () => void): () => void;
    register(options: Record<string, unknown>, component: unknown): () => void;
  };
  const layout = ctx.get('layout') as unknown as {
    selectPanel?: (id: string | null) => void;
    toggleSidebar?: () => void;
  };

  ctx.effect(() =>
    slots.inject('main', () =>
      slots.register(
        {
          name: 'main',
          key: 'workdsh-assets',
          inject: () => ({ management, toggleNavigation: () => layout.toggleSidebar?.() }),
        },
        AssetsPanel,
      ),
    ),
  );

  ctx.effect(() =>
    slots.inject('sidebar.panellist', () =>
      slots.register(
        { name: 'sidebar.panellist', id: 'workdsh-assets', label: '资产', order: 35 },
        AssetsNavIcon,
      ),
    ),
  );

  ctx.effect(() =>
    slots.inject('conversation.input.left', () =>
      slots.register(
        {
          name: 'conversation.input.left',
          id: 'workdsh-assets-picker',
          order: 35,
          inject: () => ({
            management,
            openLibrary: () => layout.selectPanel?.('workdsh-assets'),
            onSelect: (entry: { space: string; id: string; name: string }) => {
              const handle = `asset:${entry.space}:${entry.id}`;
              const editor = document.querySelector<HTMLElement>(
                '[data-slot="conversation.input"] [contenteditable="true"], [contenteditable="true"][role="textbox"], textarea',
              );
              if (editor) {
                editor.focus();
                document.execCommand?.('insertText', false, ` [引用资产 ${entry.name} (${handle})] `);
              }
              return true;
            },
          }),
        },
        AssetsAssetPicker,
      ),
    ),
  );

  const loadCompiledTurns = async (sessionId: string) => (await management.listTurnCitations(sessionId)).turns;

  ctx.effect(() =>
    slots.inject('conversation.chat.turnTail', () =>
      slots.register(
        {
          name: 'conversation.chat.turnTail',
          id: 'workdsh-assets-sources',
          inject: () => ({ loadCompiledTurns }),
        },
        AssetsTurnSources,
      ),
    ),
  );

  ctx.effect(() =>
    slots.inject('conversation.chat.assistant-actions', () =>
      slots.register(
        {
          name: 'conversation.chat.assistant-actions',
          id: 'workdsh-assets-actions',
          order: -10,
          inject: () => ({ loadCompiledTurns }),
        },
        AssetsAssistantActions,
      ),
    ),
  );
}

export {
  createAssetsClient,
  AssetsAssetPicker,
  AssetsOriginalSurface,
  createAssetsNativeFileClient,
  createAssetsOriginalPanelClient,
};
export type { AssetsOriginalSurfaceProps };
export type { AssetsClient, AssetTreeEntryDto, AssetSpace } from './client/management.js';
export type { AssetsAssetPickerProps } from './client/AssetsPicker.js';
