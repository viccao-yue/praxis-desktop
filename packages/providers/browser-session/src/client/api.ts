/** Same-origin client for the official Connection-owned browser route. */

import type { BrowserFrame } from '../index.js';

const PATH = '/api/workdsh-browser-session';

export class BrowserAccessDeniedError extends Error {
  constructor() { super('当前身份不可使用任务浏览器。'); }
}

async function available(signal?: AbortSignal): Promise<boolean> {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(PATH, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) return false;
  const body = await response.json() as { available?: unknown } | null;
  return body?.available === true;
}

async function request<T>(sessionId: string, operation: string, payload: object = {}, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, operation, ...payload }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (response.status === 404 && operation === 'status') return null as T;
  if (response.status === 403) throw new BrowserAccessDeniedError();
  if (!response.ok) throw new Error(response.status === 404 ? '浏览器会话已结束。' : '浏览器操作失败，请重试。');
  return response.json() as Promise<T>;
}

export const browserSessionClient = {
  available,
  status: (sessionId: string, signal?: AbortSignal) => request<{ active: boolean; revision: number } | null>(sessionId, 'status', {}, signal),
  capture: (sessionId: string, signal?: AbortSignal) => request<BrowserFrame>(sessionId, 'capture', {}, signal),
  click: (sessionId: string, x: number, y: number, signal?: AbortSignal) => request<BrowserFrame>(sessionId, 'click', { x, y }, signal),
  type: (sessionId: string, text: string, signal?: AbortSignal) => request<BrowserFrame>(sessionId, 'type', { text }, signal),
  press: (sessionId: string, key: string, signal?: AbortSignal) => request<BrowserFrame>(sessionId, 'press', { key }, signal),
  scroll: (sessionId: string, deltaX: number, deltaY: number, signal?: AbortSignal) => request<BrowserFrame>(sessionId, 'scroll', { deltaX, deltaY }, signal),
  navigate: (sessionId: string, url: string, signal?: AbortSignal) => request<BrowserFrame>(sessionId, 'navigate', { url }, signal),
};
