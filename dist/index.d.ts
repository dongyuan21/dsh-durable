import { Context, Service } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import { type CallFact, type RecoveryState } from './projection.js';
import { type WakeDecision } from './wake.js';
export type { CallFact, CheckedCall } from './projection.js';
export type { Continuation } from './continuation.js';
export type { WakeDecision } from './wake.js';
export type Verifier = (fact: Readonly<CallFact & {
    sessionId: SessionId;
    turn: number;
}>, signal: AbortSignal) => Promise<'applied' | 'absent' | 'unknown'>;
export type Decision = {
    kind: 'submitted';
    messageId: string;
} | {
    kind: 'requires-verification';
    calls: CallFact[];
} | {
    kind: 'already-submitted' | 'ineligible' | 'pending-input' | 'state-changed';
};
declare module '@deepseek-ai/cordis' {
    interface Context {
        durable: Durable;
    }
}
export default class Durable extends Service {
    static inject: string[];
    private projection;
    constructor(ctx: Context);
    protected [Service.init](): Promise<void>;
    /** Inspect a caller-owned live agent after agents.resume(). Detached copy for the caller. */
    inspect(id: SessionId): Readonly<RecoveryState>;
    /** Wake a parked review by its original message ID. Later queued turns may also run. */
    wakeQueuedContinuation(id: SessionId, messageId: string): Promise<WakeDecision>;
    /** Admit one text-only review of an explicitly named, repaired turn. */
    continueInterrupted(id: SessionId, expectedTurn: number, verify?: Verifier): Promise<Decision>;
    private requireAgent;
}
