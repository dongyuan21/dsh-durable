import { z } from 'zod';
import { TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN } from '@deepseek-ai/dsh-session';
import { continuationSchema, foldContinuation } from './continuation.js';
const tool = z.object({
    step: z.number(), callId: z.string(), name: z.string(), arguments: z.string(),
    outcome: z.enum(['requested', 'started', 'unknown', 'not-started', 'recorded', 'error']),
});
const state = z.object({
    turn: z.number(), interrupted: z.boolean(), inContinuation: z.boolean(),
    lastSubmitted: z.number(), calls: z.array(tool), latestContinuation: continuationSchema.nullable(),
});
export const recoveryProjection = {
    key: 'dsh-durable.recovery',
    stateVersion: 2,
    stateSchema: state,
    init: () => ({ turn: 0, interrupted: false, inContinuation: false, lastSubmitted: 0, calls: [], latestContinuation: null }),
    apply(previous, event) {
        const latest = foldContinuation(previous.latestContinuation, previous.turn, event);
        const state = latest === previous.latestContinuation ? previous : { ...previous, latestContinuation: latest };
        switch (event.type) {
            case 'turn/start':
                return { ...state, turn: event.data.turn, interrupted: false, inContinuation: false, calls: [] };
            case 'turn/end':
                return { ...state, interrupted: event.data.reason.kind === 'interrupted' };
            case 'agent/inbox/spliced': {
                if (state === previous || !latest)
                    return state;
                return { ...state, lastSubmitted: Math.max(state.lastSubmitted, latest.interruptedTurn),
                    inContinuation: state.inContinuation || (latest.status === 'claimed' && latest.turn === state.turn) };
            }
            case 'user/message':
                return event.data.source.kind === 'dsh-durable'
                    ? { ...state, inContinuation: true } : state;
            case 'assistant/message': {
                const calls = [];
                for (const block of event.data.message.content) {
                    if (block.type === 'tool-call')
                        calls.push({
                            step: event.data.step, callId: block.id, name: block.name, arguments: block.arguments,
                            outcome: 'requested',
                        });
                }
                return calls.length ? { ...state, calls: [...state.calls, ...calls] } : state;
            }
            case 'tool/call':
                return outcome(state, event.data.step, event.data.callId, 'started');
            case 'tool/result': {
                if (event.surfaceOp !== 'append')
                    return state;
                const { step, message, error } = event.data;
                const status = error?.code === TOOL_OUTCOME_UNKNOWN ? 'unknown'
                    : error?.code === TOOL_NOT_STARTED ? 'not-started'
                        : message.isError ? 'error' : 'recorded';
                return outcome(state, step, message.source.callId, status);
            }
            default: return state;
        }
    },
};
function outcome(state, step, id, status) {
    return { ...state, calls: state.calls.map(call => call.step === step && call.callId === id ? { ...call, outcome: status } : call) };
}
