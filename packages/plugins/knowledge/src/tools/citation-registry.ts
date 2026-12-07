/**
 * 轮次级引用编号注册表（v14，来源编号一致性）。
 *
 * 编号权威单点在 Host 侧：模型正文照抄工具回执里的编号，客户端「信息来源」
 * 框透传同一编号，三方同源，错位在构造上不可能发生。同一轮内多次
 * kb_search / kb_ask 连续编号，同一 chunk 复用同号。
 *
 * 轮次边界来自官方 `agent/inbox/claimed`（@deepseek-ai/dsh-agent
 * lib/types/runtime-types.d.ts:277-281，发布包实测载荷 `{ agent, message,
 * turn }`，经 `declare module '@deepseek-ai/cordis'` 并入 `ctx.on` 事件面，
 * agent-loop 每轮领取用户消息时派发）。监听器由 ctx.effect 拥有，插件卸载
 * 即撤销。事件未达时（外部调用方、宿主行为差异）分配器惰性建状态并退化为
 * 会话内单调编号——正文与来源框仍一致，仅跨轮不重置。
 *
 * 注册表是纯展示投影：不持有领域状态、不进存储，随插件 ctx 生命周期回收；
 * 会话条目上限护栏防止长驻进程无界增长。
 */
import type {} from '@deepseek-ai/dsh-agent';

/** 单会话（Agent）的当前轮编号状态。turn=0 表示惰性创建（尚无 claimed 事件）。 */
interface TurnState {
  readonly turn: number;
  next: number;
  readonly byChunk: Map<string, number>;
}

/** 会话条目上限；超出时淘汰最早的会话（Map 保持插入序）。 */
const MAX_SESSIONS = 500;

export class CitationRegistry {
  private readonly sessions = new Map<string, TurnState>();

  /** 官方 `agent/inbox/claimed`：新一轮开始即重置该会话编号；同轮重复事件不重置。 */
  beginTurn(sessionId: string, turn: number): void {
    const existing = this.sessions.get(sessionId);
    if (existing && existing.turn === turn) return;
    this.sessions.set(sessionId, { turn, next: 1, byChunk: new Map() });
    if (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== undefined) this.sessions.delete(oldest);
    }
  }

  /**
   * 分配/复用一条引用的本轮全局编号。会话尚无状态时惰性创建（turn=0，不会与
   * 真实轮次冲突）——即无 claimed 事件时的单调退化路径。
   */
  assign(sessionId: string, chunkKey: string): number {
    let state = this.sessions.get(sessionId);
    if (state === undefined) {
      state = { turn: 0, next: 1, byChunk: new Map() };
      this.sessions.set(sessionId, state);
    }
    const existing = state.byChunk.get(chunkKey);
    if (existing !== undefined) return existing;
    const index = state.next;
    state.next += 1;
    state.byChunk.set(chunkKey, index);
    return index;
  }
}
