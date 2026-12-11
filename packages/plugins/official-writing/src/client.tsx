import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import { registerOfficialWritingClientSlots } from './client/slot.js';

export const name = 'workdsh-official-writing-client';
export const inject = ['slots', 'layout'];

export function apply(ctx: Context): void {
  registerOfficialWritingClientSlots(ctx);
}
