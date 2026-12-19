import * as React from 'react';
import { useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import { createDocRefFenceLayer } from './DocFence.js';
import { OfficialWritingNavigationIcon } from './OfficialWritingNavigationIcon.js';
import { WorkbenchPanel } from './WorkbenchPanel.js';
import type { DocTemplate, OfficialDoc } from '../types.js';

export const OW_SLOT_ID = 'workdsh-official-writing';
export const OW_NAV_ORDER = 38;
export const OW_NAV_LABEL = '公文写作';

export const OW_SLOTS = {
  main: { name: 'main', key: OW_SLOT_ID },
  navigation: { name: 'sidebar.panellist', id: OW_SLOT_ID, label: OW_NAV_LABEL, order: OW_NAV_ORDER },
  fence: { name: 'conversation.chat.markdown.fence', key: 'doc-ref', id: 'workdsh-official-writing/fence/doc-ref' },
  inputOverlay: { name: 'conversation.input.overlay', id: 'workdsh-official-doc-draft' },
} as const;

const PENDING_DRAFT_KEY = 'workdsh.pending-official-doc-draft';
const PENDING_DRAFT_EVENT = 'kaiwu:official-doc-draft-staged';

interface OverlayProps {
  readonly inputActions?: { setDraft?: (text: string) => void };
  readonly useSession?: <T>(selector: (session: { sessionId: string }) => T) => T;
  readonly useInput?: <T>(selector: (state: { draft: string; attachmentIds: readonly unknown[]; phase: string }) => T) => T;
}

/**
 * 一次性新会话输入框预填器（同 experts/skills 官方范式，不渲染任何可见 DOM）。
 * 当从工作台点击「用此模板去对话起草」或「在对话中继续修改」新开会话时，
 * 自动将引导语写入新会话输入框，用户直接补充主题/要求即可发送。
 */
function PendingOfficialDocDraft({ inputActions, useSession, useInput }: OverlayProps): null {
  const sessionId = useSession ? useSession((s) => s.sessionId) : '';
  const input = useInput ? useInput((s) => s) : undefined;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const onStaged = () => setTick((v) => v + 1);
    window.addEventListener(PENDING_DRAFT_EVENT, onStaged);
    return () => window.removeEventListener(PENDING_DRAFT_EVENT, onStaged);
  }, []);

  useEffect(() => {
    if (!sessionId || !inputActions?.setDraft) return;
    const raw = window.sessionStorage.getItem(PENDING_DRAFT_KEY);
    if (!raw) return;
    let pending: { sessionId: string; text: string; expiresAt: number };
    try {
      pending = JSON.parse(raw) as { sessionId: string; text: string; expiresAt: number };
    } catch {
      window.sessionStorage.removeItem(PENDING_DRAFT_KEY);
      return;
    }
    if (!pending || typeof pending.text !== 'string' || pending.expiresAt <= Date.now()) {
      window.sessionStorage.removeItem(PENDING_DRAFT_KEY);
      return;
    }
    if (pending.sessionId !== sessionId) return;
    window.sessionStorage.removeItem(PENDING_DRAFT_KEY);
    if (!input || (input.draft.length === 0 && input.attachmentIds.length === 0 && input.phase === 'plain')) {
      inputActions.setDraft(pending.text);
    }
  }, [sessionId, input, inputActions, tick]);

  return null;
}

interface SessionControllerLike {
  readonly list: { getSnapshot: () => { byId: Record<string, { id: string; cwd?: string; retainedBy?: { mainView?: number } }> } };
  create: (opts: { workspaceId: string; cwd: string }) => Promise<string>;
}
interface WorkspaceControllerLike {
  readonly list: { getSnapshot: () => { items: readonly { workspaceId: string; path: string; sessionIds: readonly string[] }[] } };
}
interface UiWorkspaceLike {
  openSession: (sessionId: string) => void;
}

export function registerOfficialWritingClientSlots(ctx: Context): void {
  const slots = ctx.slots as unknown as {
    inject(name: string, factory: () => () => void): () => void;
    register(options: Record<string, unknown>, component: unknown): () => void;
  };

  let sessionDeps:
    | {
        sessions: SessionControllerLike;
        workspaces: WorkspaceControllerLike;
        uiWorkspace: UiWorkspaceLike;
      }
    | undefined;

  // 非阻塞探测官方会话/工作区控制器，用于真正新建会话并预填输入框
  ctx.inject(['sessions', 'workspaces', 'uiWorkspace'] as never, (scope: Context) => {
    const s = scope as unknown as {
      sessions: SessionControllerLike;
      workspaces: WorkspaceControllerLike;
      uiWorkspace: UiWorkspaceLike;
    };
    sessionDeps = { sessions: s.sessions, workspaces: s.workspaces, uiWorkspace: s.uiWorkspace };
  });

  const openWorkbench = () => {
    const layout = (ctx as unknown as { layout?: { selectPanel?: (id: string | null) => void } }).layout;
    layout?.selectPanel?.(OW_SLOT_ID);
  };

  const startNewSessionWithDraft = async (draftText: string): Promise<boolean> => {
    const layout = (ctx as unknown as { layout?: { selectPanel?: (id: string | null) => void } }).layout;
    if (sessionDeps) {
      const { sessions, workspaces, uiWorkspace } = sessionDeps;
      const sessionState = sessions.list.getSnapshot();
      const currentId = Object.values(sessionState.byId).find((row) => (row.retainedBy?.mainView ?? 0) > 0)?.id;
      const items = workspaces.list.getSnapshot().items;
      const workspace =
        (currentId ? items.find((w) => w.sessionIds.includes(currentId)) : undefined) ??
        items.find((w) => w.path === (currentId ? sessionState.byId[currentId]?.cwd : undefined)) ??
        items[0];
      if (workspace) {
        const sessionId = await sessions.create({ workspaceId: workspace.workspaceId, cwd: workspace.path });
        window.sessionStorage.setItem(
          PENDING_DRAFT_KEY,
          JSON.stringify({ sessionId, text: draftText, expiresAt: Date.now() + 60_000 }),
        );
        uiWorkspace.openSession(sessionId);
        layout?.selectPanel?.(null);
        window.dispatchEvent(new Event(PENDING_DRAFT_EVENT));
        return true;
      }
    }
    // 兜底：若工作区控制器未就绪，复制到剪贴板并切回会话
    try {
      await navigator.clipboard?.writeText(draftText);
    } catch {
      // 忽略非安全上下文错误
    }
    layout?.selectPanel?.(null);
    return false;
  };

  const openChatWithDoc = async (doc: OfficialDoc) => {
    const cleanTitle = doc.title.replace(/\\r\\n|\\n|\r?\n/g, '');
    await startNewSessionWithDraft(
      `请先调用 doc_read（mode="full"）读取公文 ${doc.id}（《${cleanTitle}》），我要修改以下内容：`,
    );
  };

  const startDraftWithTemplate = async (template: DocTemplate) => {
    await startNewSessionWithDraft(
      `请使用「${template.name}」（template_id: ${template.id}）模板帮我起草一篇公文，主题是：`,
    );
  };

  ctx.effect(() =>
    slots.inject('main', () =>
      slots.register({ ...OW_SLOTS.main, inject: () => ({ openChatWithDoc, startDraftWithTemplate }) }, WorkbenchPanel),
    ),
  );

  ctx.effect(() =>
    slots.inject('sidebar.panellist', () =>
      slots.register({ ...OW_SLOTS.navigation }, OfficialWritingNavigationIcon),
    ),
  );

  const DocRefFence = createDocRefFenceLayer(openWorkbench);
  ctx.effect(() =>
    slots.inject('conversation.chat.markdown.fence', () =>
      slots.register({ ...OW_SLOTS.fence }, DocRefFence),
    ),
  );

  ctx.effect(() =>
    slots.inject('conversation.input.overlay', () =>
      slots.register({ ...OW_SLOTS.inputOverlay }, PendingOfficialDocDraft),
    ),
  );
}
