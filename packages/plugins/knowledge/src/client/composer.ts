import type { Context } from '@deepseek-ai/cordis';
import type { KnowledgeBase } from 'workdsh-contracts/knowledge';
import type { ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { KnowledgeClient } from './management.js';
import { KnowledgePicker } from './KnowledgePicker.js';
import { KnowledgeSelectionChips } from './KnowledgeSelectionChips.js';
import { notifyKnowledgeSelectionChanged } from './knowledge-selection-events.js';

/**
 * Composer 勾选知识库（v9）：与资料库同形的三件套。
 *
 *  1. `@` 触发器 source：候选为当前用户 `active` 知识库，勾选即写入本会话
 *     选择（服务端 `selections` 表）并插入一个可读引用 token。
 *  2. `conversation.input.left` 按钮：以光标位置打开同一个 source，不另建下拉。
 *  3. `conversation.input.overlay` chips：已选库可单个移除，数据来自服务端。
 *
 * 选择只存库 id 关系；标题、归档过滤都在 Host 侧（`selectionRefs`）完成，
 * 客户端不持有第二份库状态。问答侧由 Host `system-prompt/assemble` 注入，
 * 见 `src/runtime/context-injection.ts`。
 */
const SOURCE = 'workdsh-knowledge';
const TRIGGER = '@' as const;

interface ComposerOptions {
  readonly management: KnowledgeClient;
  /** 打开知识库页面并定位到该库（引用 token 的预览手势）。 */
  readonly focusBase: (kbId: string) => void;
}

export function registerKnowledgeComposer(ctx: Context, { management, focusBase }: ComposerOptions): void {
  const sessions = ctx.sessions as unknown as ISessions;
  const referenceOf = (kbId: string, title: string): ReferenceInsert => ({
    source: SOURCE,
    ref: kbId,
    label: title,
    appearance: 'folder',
    clipboardText: `@知识库/${title}`,
  });
  /** 勾选即整组覆盖：读当前集 → 并集写回。写失败只影响提示，不阻断插入。 */
  const remember = (sessionId: string, kbId: string): void => {
    void management.taskSelection(sessionId)
      .then(current => management.setTaskSelection(sessionId, [...new Set([...current.map(row => row.kbId), kbId])]))
      .then(() => notifyKnowledgeSelectionChanged(sessionId))
      .catch(() => undefined);
  };
  const titleOf = async (kbId: string): Promise<string | undefined> => {
    const { bases } = await management.listBases().catch(() => ({ bases: [] as readonly KnowledgeBase[] }));
    return bases.find(base => base.id === kbId)?.title;
  };

  const source: InputTriggerSource = {
    trigger: TRIGGER,
    name: SOURCE,
    order: 31,
    showGroupTitle: false,
    /**
     * 新会话自动带入默认问答库（M2 优化二）。
     *
     * 官方在每个会话 scope 诞生时调一次 `warm`（fire-and-forget），这是「新建对话」
     * 唯一可靠的时点。规则：本会话当前没有任何勾选时才带入——用户在这个会话里手动
     * 增删过的，绝不被默认值覆盖。
     */
    warm: session => {
      const sessionId = String(session.sessionId);
      void management.taskSelection(sessionId)
        .then(async (current) => {
          if (current.length > 0) return undefined;
          const defaults = await management.defaultSelection();
          if (defaults.length === 0) return undefined;
          const written = await management.setTaskSelection(sessionId, defaults.map((ref) => ref.kbId));
          notifyKnowledgeSelectionChanged(sessionId);
          return written;
        })
        .catch(() => undefined);
    },
    candidates: async (_session, request) => {
      const query = request.query.trim().toLowerCase();
      const { bases } = await management.listBases().catch(() => ({ bases: [] as readonly KnowledgeBase[] }));
      return bases
        .filter(base => base.status === 'active')
        .filter(base => !query || base.title.toLowerCase().includes(query))
        .map(base => ({
        name: base.title,
        label: base.title,
        description: '知识库',
        icon: 'folder' as const,
        value: base.id,
      }));
    },
    onPick: pick => {
      const kbId = pick.candidate.value;
      if (!kbId) return undefined;
      const sessionId = String(pick.session.sessionId);
      remember(sessionId, kbId);
      return { insert: referenceOf(kbId, pick.candidate.label ?? pick.candidate.name) };
    },
    openReference: (_session, reference) => {
      focusBase(reference.ref);
      return true;
    },
    codec: {
      clipboardText: ref => `@知识库/${ref}`,
      // 触发发送时按出现次数补写选择：手打或粘贴的引用 token 也算勾选。
      serialize: async (ref, signal) => {
        signal.throwIfAborted();
        return `@知识库/${(await titleOf(ref)) ?? ref}`;
      },
    },
  };
  ctx.effect(() => ctx.inputTriggers.registerSource(source));

  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'workdsh-knowledge-picker',
    order: 36,
    inject: () => ({
      management,
      openPicker: (sessionId: string, draft: string, draftRev: number) => {
        const binding = sessions.binding(sessionId as never);
        if (!binding) return;
        const offset = draft.length;
        ctx.inputTriggers.sessionOf(binding.ctx).toggleSource(SOURCE, {
          trigger: TRIGGER,
          query: '',
          quoted: false,
          position: offset === 0 ? 'leading' : 'inline',
          span: { start: offset, end: offset, draftRev },
        });
      },
    }),
  }, KnowledgePicker));

  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: 'workdsh-knowledge-selection-chips',
    order: 10,
    inject: () => ({ management }),
  }, KnowledgeSelectionChips));
}
