import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'dsh-durable-wake': {
            kind: 'dsh-durable-wake';
            continuationId: string;
        };
    }
}
export type WakeDecision = 'wake-requested' | 'not-at-head' | 'pending-steering' | 'state-changed';
export declare function installWakeHooks(ctx: Context): void;
/** Request ordinary FIFO delivery of an identified, already-admitted review. */
export declare function wakeQueued(ctx: Context, agent: Agent, continuationId: string): Promise<WakeDecision>;
