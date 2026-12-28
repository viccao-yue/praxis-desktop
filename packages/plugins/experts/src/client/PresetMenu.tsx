import * as React from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { ExpertManagementClient } from './management.js';
import { isNativePreset } from './preset-policy.js';

/** A summoned expert is already bound; this surface names it without offering a preset swap. */
function SummonedExpertSeat(props: any) {
  const state = props.useAgentPresetSeat((snapshot: any) => snapshot);
  // A fresh slot callback must not turn a roster update into another roster request.
  const loadRef = React.useRef(props.load);
  loadRef.current = props.load;
  React.useEffect(() => { void loadRef.current(); }, [state.current]);
  const name = state.options.find((row: any) => row.id === state.current)?.name;
  return <span data-praxis-summoned-expert="" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, font: 'inherit', color: 'inherit' }} title={name || '已召唤数字员工'}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="12" cy="6" r="3"/><circle cx="5" cy="17" r="3"/><circle cx="19" cy="17" r="3"/><path d="M10 9 6.5 14M14 9l3.5 5M8 17h8"/></svg>
    {name || '已召唤数字员工'}
  </span>;
}

/**
 * Only standard mode is offered for regular sessions, so native mode chips and header badges
 * are suppressed. When a digital employee (`wd-exp-*`) is summoned, keep its non-interactive
 * identity indicator visible in both the new-session row and the session header.
 */
export function installExpertPresetMenu(ctx: Context, _management: ExpertManagementClient): void {
  const installHeroSeat = () => {
    const key = 'conversation.hero.agentPreset';
    let dispose: (() => void) | undefined;
    const ready = () => {
      if (dispose) return;
      const original = ctx.slots.entries(key as any).find((entry: any) => !!entry.inject);
      if (!original?.inject) return;
      function HeroPresetOrExpert(props: any) {
        const current = props.useAgentPresetSeat((state: any) => state.current);
        if (current && !isNativePreset(current)) return <SummonedExpertSeat {...props}/>;
        return null;
      }
      dispose = ctx.slots.register({ name: key, priority: -10, locale: 'settings.agentPreset', inject: original.inject } as any, HeroPresetOrExpert);
    };
    ctx.effect(() => { const stop = ctx.slots.subscribe(key as any, ready); ready(); return () => { stop(); dispose?.(); }; }, 'workdsh.expert-preset-menu.seat');
  };

  const installHeaderBadge = () => {
    const key = 'conversation.session.header.actions';
    let dispose: (() => void) | undefined;
    const ready = () => {
      if (dispose) return;
      const original = ctx.slots.entries(key as any).find((entry: any) => entry.options?.id === 'agent-preset' && !!entry.inject);
      if (!original?.inject) return;
      const Native = original.component as React.ComponentType<any>;
      function SummonedExpertHeaderBadge(props: any) {
        const preset = props.useSessions((state: any) => {
          const value = state.byId[props.sessionId]?.projectionValues?.agentPreset;
          return typeof value === 'string' ? value : undefined;
        });
        if (!preset || isNativePreset(preset)) return null;
        return <Native {...props} />;
      }
      dispose = ctx.slots.register({ name: key, id: 'agent-preset', order: -10, priority: -10, locale: 'settings.agentPreset', inject: original.inject } as any, SummonedExpertHeaderBadge);
    };
    ctx.effect(() => { const stop = ctx.slots.subscribe(key as any, ready); ready(); return () => { stop(); dispose?.(); }; }, 'workdsh.expert-preset-menu.header');
  };

  installHeroSeat();
  installHeaderBadge();
}
