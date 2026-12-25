import * as React from 'react';
import { useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import { createDocRefFenceLayer } from './DocFence.js';
import { dispatchOpenTemplatesInWorkbench } from './api.js';
import { OfficialWritingNavigationIcon } from './OfficialWritingNavigationIcon.js';
import { TemplateDraftPicker } from './TemplateDraftPicker.js';
import { WorkbenchPanel } from './WorkbenchPanel.js';
import { applyDraftText, buildTemplateDraftPrompt } from '../templates/index.js';
import type { DocTemplate, OfficialDoc } from '../types.js';

export const OW_SLOT_ID = 'workdsh-official-writing';
export const OW_NAV_ORDER = 38;
export const OW_NAV_LABEL = '公文写作';
export const OW_TEMPLATE_PICKER_ORDER = 37;

export const OW_SLOTS = {
  main: { name: 'main', key: OW_SLOT_ID },
  navigation: { name: 'sidebar.panellist', id: OW_SLOT_ID, label: OW_NAV_LABEL, order: OW_NAV_ORDER },
  fence: { name: 'conversation.chat.markdown.fence', key: 'doc-ref', id: 'workdsh-official-writing/fence/doc-ref' },
  inputOverlay: { name: 'conversation.input.overlay', id: 'workdsh-official-doc-draft' },
  inputLeft: { name: 'conversation.input.left', id: 'workdsh-official-writing-templates', order: OW_TEMPLATE_PICKER_ORDER },
} as const;

const PENDING_DRAFT_KEY = 'workdsh.pending-official-doc-draft';
const PENDING_DRAFT_EVENT = 'kaiwu:official-doc-draft-staged';
const APPLY_TEMPLATE_EVENT = 'kaiwu:official-doc-apply-template';

interface ApplyTemplateDetail {
  readonly sessionId?: string;
  readonly text: string;
  readonly mode: 'append' | 'replace';
  handled?: boolean;
}

interface OverlayProps {
  readonly inputActions?: { setDraft?: (text: string) => void };
  readonly useSession?: <T>(selector: (session: { sessionId: string }) => T) => T;
  readonly useInput?: <T>(selector: (state: { draft: string; attachmentIds: readonly unknown[]; phase: string }) => T) => T;
}

function placeCaretAtEnd(editor: HTMLElement): void {
  editor.focus();
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const len = editor.value.length;
    editor.setSelectionRange(len, len);
    editor.scrollTop = editor.scrollHeight;
    return;
  }
  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  editor.scrollTop = editor.scrollHeight;
}

function focusActiveComposer(): void {
  const move = () => {
    const editor = document.querySelector<HTMLElement>(
      '[data-slot="conversation.input"] [contenteditable="true"], [contenteditable="true"][role="textbox"], textarea',
    );
    if (editor) placeCaretAtEnd(editor);
  };
  window.requestAnimationFrame(() => {
    move();
    window.requestAnimationFrame(move);
  });
  window.setTimeout(move, 40);
}

/**
 * 当前会话输入框预填器（不渲染任何可见 DOM）。
 * - 接收输入框公文模板弹窗或工作台「用此模板去对话起草」的直填事件（默认追加，不新建会话、不清空草稿）；
 * - 兼容「在对话中继续修改」在新会话打开后的待填草稿。
 */
function PendingOfficialDocDraft({ inputActions, useSession, useInput }: OverlayProps): null {
  const sessionId = useSession ? useSession((s) => s.sessionId) : '';
  const input = useInput ? useInput((s) => s) : undefined;
  const draftRef = React.useRef('');
  draftRef.current = input?.draft ?? '';
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const onStaged = () => setTick((v) => v + 1);
    window.addEventListener(PENDING_DRAFT_EVENT, onStaged);
    return () => window.removeEventListener(PENDING_DRAFT_EVENT, onStaged);
  }, []);

  useEffect(() => {
    if (!sessionId || !inputActions?.setDraft) return;
    const onApplyTemplate = (event: Event) => {
      const detail = (event as CustomEvent<ApplyTemplateDetail>).detail;
      if (!detail || typeof detail.text !== 'string') return;
      if (detail.sessionId && detail.sessionId !== sessionId) return;
      detail.handled = true;
      window.sessionStorage.removeItem(PENDING_DRAFT_KEY);
      const next = applyDraftText(draftRef.current, detail.text, detail.mode);
      inputActions.setDraft?.(next);
      focusActiveComposer();
    };
    window.addEventListener(APPLY_TEMPLATE_EVENT, onApplyTemplate);
    return () => window.removeEventListener(APPLY_TEMPLATE_EVENT, onApplyTemplate);
  }, [sessionId, inputActions]);

  useEffect(() => {
    if (!sessionId || !inputActions?.setDraft) return;
    const raw = window.sessionStorage.getItem(PENDING_DRAFT_KEY);
    if (!raw) return;
    let pending: { sessionId: string; text: string; mode?: 'append' | 'replace'; expiresAt: number };
    try {
      pending = JSON.parse(raw) as { sessionId: string; text: string; mode?: 'append' | 'replace'; expiresAt: number };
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
    const next = applyDraftText(input?.draft ?? '', pending.text, pending.mode ?? 'append');
    inputActions.setDraft(next);
    focusActiveComposer();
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

  // 非阻塞探测官方会话/工作区控制器，仅在无当前会话时新建会话兜底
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

  const openWorkbenchTemplates = () => {
    dispatchOpenTemplatesInWorkbench();
    openWorkbench();
  };

  const currentSessionId = (): string | undefined => {
    if (!sessionDeps) return undefined;
    const byId = sessionDeps.sessions.list.getSnapshot().byId;
    return Object.values(byId).find((row) => (row.retainedBy?.mainView ?? 0) > 0)?.id;
  };

  const applyToCurrentSession = (draftText: string, mode: 'append' | 'replace', explicitSessionId?: string): boolean => {
    const layout = (ctx as unknown as { layout?: { selectPanel?: (id: string | null) => void } }).layout;
    const targetSessionId = explicitSessionId ?? currentSessionId();
    if (!targetSessionId) return false;
    layout?.selectPanel?.(null);
    const detail: ApplyTemplateDetail = { sessionId: targetSessionId, text: draftText, mode };
    window.dispatchEvent(new CustomEvent<ApplyTemplateDetail>(APPLY_TEMPLATE_EVENT, { detail }));
    if (detail.handled) {
      window.sessionStorage.removeItem(PENDING_DRAFT_KEY);
      return true;
    }
    window.sessionStorage.setItem(
      PENDING_DRAFT_KEY,
      JSON.stringify({ sessionId: targetSessionId, text: draftText, mode, expiresAt: Date.now() + 60_000 }),
    );
    window.dispatchEvent(new Event(PENDING_DRAFT_EVENT));
    return true;
  };

  const startNewSessionWithDraft = async (draftText: string): Promise<boolean> => {
    const layout = (ctx as unknown as { layout?: { selectPanel?: (id: string | null) => void } }).layout;
    if (sessionDeps) {
      const { sessions, workspaces, uiWorkspace } = sessionDeps;
      const items = workspaces.list.getSnapshot().items;
      const workspace = items[0];
      if (workspace) {
        const sessionId = await sessions.create({ workspaceId: workspace.workspaceId, cwd: workspace.path });
        window.sessionStorage.setItem(
          PENDING_DRAFT_KEY,
          JSON.stringify({ sessionId, text: draftText, mode: 'replace', expiresAt: Date.now() + 60_000 }),
        );
        uiWorkspace.openSession(sessionId);
        layout?.selectPanel?.(null);
        window.dispatchEvent(new Event(PENDING_DRAFT_EVENT));
        return true;
      }
    }
    try {
      await navigator.clipboard?.writeText(draftText);
    } catch {
      // 忽略非安全上下文错误
    }
    layout?.selectPanel?.(null);
    return false;
  };

  const onPickTemplate = (template: DocTemplate, mode: 'append' | 'replace', explicitSessionId?: string) => {
    const prompt = buildTemplateDraftPrompt(template);
    if (!applyToCurrentSession(prompt, mode, explicitSessionId)) {
      void startNewSessionWithDraft(prompt);
    }
  };

  const openChatWithDoc = async (doc: OfficialDoc) => {
    const cleanTitle = doc.title.replace(/\\r\\n|\\n|\r?\n/g, '');
    const prompt = `请先调用 doc_read（mode="full"）读取公文 ${doc.id}（《${cleanTitle}》），我要修改以下内容：`;
    if (!applyToCurrentSession(prompt, 'append')) {
      await startNewSessionWithDraft(prompt);
    }
  };

  const startDraftWithTemplate = async (template: DocTemplate) => {
    const prompt = buildTemplateDraftPrompt(template);
    if (!applyToCurrentSession(prompt, 'append')) {
      await startNewSessionWithDraft(prompt);
    }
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

  ctx.effect(() =>
    slots.inject('conversation.input.left', () =>
      slots.register(
        {
          ...OW_SLOTS.inputLeft,
          inject: () => ({
            onPickTemplate,
            onOpenWorkbench: openWorkbenchTemplates,
          }),
        },
        TemplateDraftPicker,
      ),
    ),
  );
}
