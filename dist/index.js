import { Service } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { recoveryProjection } from './projection.js';
import { installWakeHooks, wakeQueued } from './wake.js';
export default class Durable extends Service {
    static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'tools'];
    projection;
    constructor(ctx) { super(ctx, 'durable'); }
    async [Service.init]() {
        this.projection = await this.ctx.sessionProjections.register(recoveryProjection);
        installWakeHooks(this.ctx);
        this.ctx.tools.guard(exec => {
            if (exec.agent && this.projection.stateOf(exec.agent.session).inContinuation
                && this.ctx.agents.turnBoundaryOf(exec.agent.session).openTurnStartSeq !== null) {
                return { reason: 'Recovery review is text-only. Use the recorded outcomes.',
                    info: { name: 'DurableReviewGuard', code: 'DURABLE_REVIEW_ONLY' } };
            }
            return undefined;
        });
    }
    /** Inspect a caller-owned live agent after agents.resume(). Detached copy for the caller. */
    inspect(id) {
        return structuredClone(this.projection.stateOf(this.requireAgent(id).session));
    }
    /** Wake a parked review by its original message ID. Later queued turns may also run. */
    wakeQueuedContinuation(id, messageId) {
        return wakeQueued(this.ctx, this.requireAgent(id), messageId);
    }
    /** Admit one text-only review of an explicitly named, repaired turn. */
    async continueInterrupted(id, expectedTurn, verify) {
        const agent = this.requireAgent(id);
        return agent.runMaintenance(async (signal) => {
            const state = this.projection.stateOf(agent.session);
            if (state.lastSubmitted === expectedTurn && expectedTurn > 0)
                return { kind: 'already-submitted' };
            if (!state.interrupted || state.turn !== expectedTurn || state.inContinuation)
                return { kind: 'ineligible' };
            if (agent.inbox.nextStep.length || agent.inbox.nextTurn.length)
                return { kind: 'pending-input' };
            const cursor = agent.session.seq;
            const verified = [];
            const unresolved = [];
            for (const fact of state.calls) {
                // A tool can throw after producing an effect.
                if (fact.outcome === 'recorded' || fact.outcome === 'not-started')
                    continue;
                signal.throwIfAborted();
                const result = await verify?.({ ...fact, sessionId: id, turn: expectedTurn }, signal);
                if (result !== 'applied' && result !== 'absent')
                    unresolved.push({ ...fact });
                else
                    verified.push({ step: fact.step, callId: fact.callId, outcome: result });
            }
            if (unresolved.length)
                return { kind: 'requires-verification', calls: unresolved };
            if (!await this.ctx.sessions.flush(agent.session))
                throw new Error('Missing session durability listener');
            signal.throwIfAborted();
            this.ctx.fiber.assertActive();
            if (agent.session.seq !== cursor)
                return { kind: 'state-changed' };
            const message = createUserMessage({
                source: { kind: 'dsh-durable', interruptedTurn: expectedTurn, verified },
                content: [{ type: 'text', text: [
                            'Continue the interrupted task from the recorded history. Reply with text only.',
                            'Summarize completed work and identify any remaining operations for the caller.',
                            'Read-only verification of uncertain tool effects: ' + JSON.stringify(verified),
                        ].join('\n') }],
            });
            agent.followup(message);
            if (!await this.ctx.sessions.flush(agent.session))
                throw new Error('Admission durability unconfirmed');
            return { kind: 'submitted', messageId: message.id };
        });
    }
    requireAgent(id) {
        const agent = this.ctx.agents.get(id);
        if (!agent)
            throw new Error('Resume the session through ctx.agents.resume() before recovery');
        return agent;
    }
}
