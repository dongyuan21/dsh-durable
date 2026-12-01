import { z } from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'

const tool = z.object({
  step: z.number(), callId: z.string(), name: z.string(), arguments: z.string(),
  outcome: z.enum(['requested', 'started', 'unknown', 'not-started', 'recorded', 'error']),
})
export type CallFact = z.infer<typeof tool>
export type CheckedCall = { step: number; callId: string; outcome: 'applied' | 'absent' }

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-durable': { kind: 'dsh-durable'; interruptedTurn: number; verified: CheckedCall[] }
  }
}
const state = z.object({
  turn: z.number(), interrupted: z.boolean(), inContinuation: z.boolean(),
  lastSubmitted: z.number(), calls: z.array(tool),
})
export type RecoveryState = z.infer<typeof state>

export const recoveryProjection: ProjectionDefinition<'dsh-durable.recovery', RecoveryState> = {
  key: 'dsh-durable.recovery',
  stateVersion: 1,
  stateSchema: state,
  init: () => ({ turn: 0, interrupted: false, inContinuation: false, lastSubmitted: 0, calls: [] }),
  apply(previous, event) {
    switch (event.type) {
      case 'turn/start':
        return { ...previous, turn: event.data.turn, interrupted: false, inContinuation: false, calls: [] }
      case 'turn/end':
        return { ...previous, interrupted: event.data.reason.kind === 'interrupted' }
      case 'agent/inbox/spliced': {
        let last = previous.lastSubmitted
        for (const { source } of event.data.inserted) {
          if (source.kind === 'dsh-durable') last = Math.max(last, source.interruptedTurn)
        }
        return last === previous.lastSubmitted ? previous : { ...previous, lastSubmitted: last }
      }
      case 'user/message':
        return event.data.source.kind === 'dsh-durable'
          ? { ...previous, inContinuation: true } : previous
      case 'assistant/message': {
        const calls: CallFact[] = []
        for (const block of event.data.message.content) {
          if (block.type === 'tool-call') calls.push({
            step: event.data.step, callId: block.id, name: block.name, arguments: block.arguments,
            outcome: 'requested',
          })
        }
        return calls.length ? { ...previous, calls: [...previous.calls, ...calls] } : previous
      }
      case 'tool/call':
        return outcome(previous, event.data.step, event.data.callId, 'started')
      case 'tool/result': {
        if (event.surfaceOp !== 'append') return previous
        const { step, message, error } = event.data
        const status = error?.code === TOOL_OUTCOME_UNKNOWN ? 'unknown'
          : error?.code === TOOL_NOT_STARTED ? 'not-started'
          : message.isError ? 'error' : 'recorded'
        return outcome(previous, step, message.source.callId, status)
      }
      default: return previous
    }
  },
}
function outcome(state: RecoveryState, step: number, id: string, status: CallFact['outcome']): RecoveryState {
  return { ...state, calls: state.calls.map(call =>
    call.step === step && call.callId === id ? { ...call, outcome: status } : call) }
}
