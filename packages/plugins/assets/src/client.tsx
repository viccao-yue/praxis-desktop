import * as React from 'react';
import type { Context } from '@deepseek-ai/cordis';
import { createAssetsClient } from './client/management.js';
import { AssetsPanel } from './client/AssetsPanel.js';
import { AssetsAssetPicker } from './client/AssetsPicker.js';
import { AssetsSelectionChips } from './client/AssetsSelectionChips.js';
import { AssetsAssistantActions, AssetsTurnSources } from './client/AssetsTurnSources.js';
import { OcrCenterPanel } from './client/OcrCenterPanel.js';
import { OcrProgressPill } from './client/OcrProgressPill.js';
import {
  AssetsOriginalSurface,
  createAssetsNativeFileClient,
  createAssetsOriginalPanelClient,
  type AssetsOriginalSurfaceProps,
} from './client/AssetsOriginalSurface.js';
import { notifyAssetsSelectionChanged } from './client/selection-events.js';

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

function OcrNavIcon({ size = 20 }: { readonly size?: number }): React.ReactElement {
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
      <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2" />
      <path d="M7 9h10M7 12h10M7 15h6" />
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

interface InputTriggerSourceLike {
  readonly trigger: '@';
  readonly name: string;
  readonly order: number;
  readonly showGroupTitle: boolean;
  warm?: (session: { sessionId: unknown }) => void;
  candidates: (
    session: { sessionId: unknown },
    request: { query: string },
  ) => Promise<Array<{ name: string; label: string; description?: string; icon?: 'folder' | 'file'; value: string }>>;
  onPick: (pick: {
    session: { sessionId: unknown };
    candidate: { value?: string; label?: string; name?: string; icon?: 'folder' | 'file' };
  }) => { insert: { source: string; ref: string; label: string; appearance: 'folder' | 'file'; clipboardText: string } } | undefined;
  openReference?: (session: unknown, reference: { ref: string }) => boolean;
  codec?: {
    clipboardText: (ref: string) => string;
    serialize: (ref: string) => Promise<string>;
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
        { name: 'sidebar.panellist', id: 'workdsh-assets', label: '资料与知识库', order: 35 },
        AssetsNavIcon,
      ),
    ),
  );

  // Member-private OCR Recognition Center parked under global sidebar 「更多」 (B7-003)
  ctx.effect(() =>
    slots.inject('main', () =>
      slots.register(
        {
          name: 'main',
          key: 'workdsh-ocr-center',
          inject: () => ({ management }),
        },
        OcrCenterPanel,
      ),
    ),
  );

  ctx.effect(() =>
    slots.inject('sidebar.panellist', () =>
      slots.register(
        { name: 'sidebar.panellist', id: 'workdsh-ocr-center', label: 'OCR 识别', order: 36 },
        OcrNavIcon,
      ),
    ),
  );

  // Floating progress pill shown during B7-002 synchronous chat attachment parsing / OCR waits
  ctx.effect(() =>
    slots.inject('shell.overlay', () =>
      slots.register(
        {
          name: 'shell.overlay',
          id: 'workdsh-ocr-progress',
          order: 20,
          inject: () => ({ management }),
        },
        OcrProgressPill,
      ),
    ),
  );

  // Composer left picker: multi-select folders/files for current session + star defaults (NEVER injects raw text!)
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
          }),
        },
        AssetsAssetPicker,
      ),
    ),
  );

  // Composer top overlay: active session asset chips (instant one-click removal without polluting prompt text)
  ctx.effect(() =>
    slots.inject('conversation.input.overlay', () =>
      slots.register(
        {
          name: 'conversation.input.overlay',
          id: 'workdsh-assets-selection-chips',
          order: 10,
          inject: () => ({ management }),
        },
        AssetsSelectionChips,
      ),
    ),
  );

  // Native `@` inline mention trigger (optional service: warms new sessions with starred defaults & inserts native chips)
  ctx.inject(['inputTriggers'] as never, (scope: Context) => {
    const inputTriggers = scope.get('inputTriggers') as {
      registerSource?: (source: InputTriggerSourceLike) => () => void;
    } | undefined;
    if (!inputTriggers?.registerSource) return;

    const source: InputTriggerSourceLike = {
      trigger: '@',
      name: 'workdsh-assets',
      order: 31,
      showGroupTitle: false,
      warm: (session) => {
        const sid = String(session.sessionId);
        void management.applyDefaultsIfUnset(sid)
          .then((res) => { if (res.applied) notifyAssetsSelectionChanged(sid); })
          .catch(() => undefined);
      },
      candidates: async (_session, request) => {
        const q = request.query.trim().toLowerCase();
        const [teamRows, myRows] = await Promise.all([
          management.listAll('team').catch(() => []),
          management.listAll('my').catch(() => []),
        ]);
        const combined = [...teamRows, ...myRows];
        return combined
          .filter((row) => !q || row.name.toLowerCase().includes(q) || (row.folderPath ?? '').toLowerCase().includes(q))
          .slice(0, 40)
          .map((row) => {
            const spaceLabel = row.space === 'team' ? '团队共享' : '我的资料';
            const desc = row.folderPath ? `${spaceLabel}/${row.folderPath}` : spaceLabel;
            return {
              name: row.name,
              label: row.name,
              description: desc,
              icon: row.kind === 'folder' ? 'folder' : 'file',
              value: `asset:${row.space}:${row.id}`,
            };
          });
      },
      onPick: (pick) => {
        const val = pick.candidate.value;
        if (!val) return undefined;
        const sid = String(pick.session.sessionId);
        const label = pick.candidate.label ?? pick.candidate.name ?? val;
        const appearance = pick.candidate.icon === 'folder' ? 'folder' : 'file';
        // Also union-add into session selection so backend hard-scope allows reading/searching it.
        const space = val.startsWith('asset:team:') ? 'team' : 'my';
        const nodeId = val.replace(/^asset:(?:team|my):/, '');
        void management.taskSelection(sid)
          .then((current) => {
            const exists = current.some((r) => r.space === space && r.nodeId === nodeId);
            if (exists) return undefined;
            return management.setTaskSelectionRefs(sid, [...current, { space, nodeId }]);
          })
          .then((written) => { if (written) notifyAssetsSelectionChanged(sid); })
          .catch(() => undefined);
        return {
          insert: {
            source: 'workdsh-assets',
            ref: val,
            label,
            appearance,
            clipboardText: `@资料/${label}`,
          },
        };
      },
      openReference: () => {
        layout.selectPanel?.('workdsh-assets');
        return true;
      },
      codec: {
        clipboardText: (ref) => `@资料/${ref}`,
        serialize: async (ref) => `@资料/${ref}`,
      },
    };
    scope.effect(() => inputTriggers.registerSource!(source));
  });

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
  AssetsSelectionChips,
  AssetsOriginalSurface,
  createAssetsNativeFileClient,
  createAssetsOriginalPanelClient,
};
export type { AssetsOriginalSurfaceProps };
export type { AssetsClient, AssetTreeEntryDto, AssetSpace } from './client/management.js';
export type { AssetsAssetPickerProps } from './client/AssetsPicker.js';
export type { AssetsSelectionChipsProps } from './client/AssetsSelectionChips.js';
