/**
 * Composer 勾选知识库的跨组件通知（v9）。picker（输入框左槽）写入选择后广播，
 * chips（overlay）刷新；chips 点击「@知识库」反向请求打开 picker。
 * 只传 sessionId 与会话内 id，不缓存库对象 —— 标题/状态仍以服务端返回为准。
 */
export const knowledgeSelectionChangedEvent = 'workdsh:knowledge-selection-changed';
export const knowledgePickerRequestedEvent = 'workdsh:knowledge-picker-requested';

export function notifyKnowledgeSelectionChanged(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(knowledgeSelectionChangedEvent, { detail: { sessionId } }));
}

export function requestKnowledgePicker(): void {
  window.dispatchEvent(new Event(knowledgePickerRequestedEvent));
}

export function listenForKnowledgeSelection(sessionId: string, refresh: () => void): () => void {
  const listener = (event: Event) => {
    if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId === sessionId) refresh();
  };
  window.addEventListener(knowledgeSelectionChangedEvent, listener);
  return () => window.removeEventListener(knowledgeSelectionChangedEvent, listener);
}
