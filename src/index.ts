import { Context, Service } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-tools'
import { recoveryProjection, type CallFact, type CheckedCall, type RecoveryState } from './projection.js'
import { installWakeHooks, wakeQueued, type WakeDecision } from './wake.js'

export type { CallFact, CheckedCall } from './projection.js'
export type { Continuation } from './continuation.js'
export type { WakeDecision } from './wake.js'
export type Verifier = (fact: Readonly<CallFact & { sessionId: SessionId; turn: number }>,
  signal: AbortSignal) => Promise<'applied' | 'absent' | 'unknown'>
export type Decision =
  | { kind: 'submitted'; messageId: string }
  | { kind: 'requires-verification'; calls: CallFact[] }
  | { kind: 'already-submitted' | 'ineligible' | 'pending-input' | 'state-changed' }

declare module '@deepseek-ai/cordis' {
  interface Context { durable: Durable }
}
export default class Durable extends Service {
  static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'tools']
  private projection!: ProjectionHandle<RecoveryState>

  constructor(ctx: Context) { super(ctx, 'durable') }

  protected async [Service.init]() {
    this.projection = await this.ctx.sessionProjections.register(recoveryProjection)
    installWakeHooks(this.ctx)
    this.ctx.tools.guard(exec => {
      if (exec.agent && this.projection.stateOf(exec.agent.session).inContinuation
        && this.ctx.agents.turnBoundaryOf(exec.agent.session).openTurnStartSeq !== null) {
        return { reason: 'Recovery review is text-only. Use the recorded outcomes.',
          info: { name: 'DurableReviewGuard', code: 'DURABLE_REVIEW_ONLY' } }
      }
      return undefined
    })
  }

  /** Inspect a caller-owned live agent after agents.resume(). Detached copy for the caller. */
  inspect(id: SessionId): Readonly<RecoveryState> {
    return structuredClone(this.projection.stateOf(this.requireAgent(id).session))
  }

  /** Wake a parked review by its original message ID. Later queued turns may also run. */
  wakeQueuedContinuation(id: SessionId, messageId: string): Promise<WakeDecision> {
    return wakeQueued(this.ctx, this.requireAgent(id), messageId)
  }

  /** Admit one text-only review of an explicitly named, repaired turn. */
  async continueInterrupted(id: SessionId, expectedTurn: number, verify?: Verifier): Promise<Decision> {
    const agent = this.requireAgent(id)
    return agent.runMaintenance(async signal => {
      const state = this.projection.stateOf(agent.session)
      if (state.lastSubmitted === expectedTurn && expectedTurn > 0) return { kind: 'already-submitted' }
      if (!state.interrupted || state.turn !== expectedTurn || state.inContinuation) return { kind: 'ineligible' }
      if (agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return { kind: 'pending-input' }
      const cursor = agent.session.seq
      const verified: CheckedCall[] = []
      const unresolved: CallFact[] = []
      for (const fact of state.calls) {
        // A tool can throw after producing an effect.
        if (fact.outcome === 'recorded' || fact.outcome === 'not-started') continue
        signal.throwIfAborted()
        const result = await verify?.({ ...fact, sessionId: id, turn: expectedTurn }, signal)
        if (result !== 'applied' && result !== 'absent') unresolved.push({ ...fact })
        else verified.push({ step: fact.step, callId: fact.callId, outcome: result })
      }
      if (unresolved.length) return { kind: 'requires-verification', calls: unresolved }
      if (!await this.ctx.sessions.flush(agent.session)) throw new Error('Missing session durability listener')
      signal.throwIfAborted()
      this.ctx.fiber.assertActive()
      if (agent.session.seq !== cursor) return { kind: 'state-changed' }
      const message = createUserMessage({
        source: { kind: 'dsh-durable', interruptedTurn: expectedTurn, verified },
        content: [{ type: 'text', text: [
          'Continue the interrupted task from the recorded history. Reply with text only.',
          'Summarize completed work and identify any remaining operations for the caller.',
          'Read-only verification of uncertain tool effects: ' + JSON.stringify(verified),
        ].join('\n') }],
      })
      agent.followup(message)
      if (!await this.ctx.sessions.flush(agent.session)) throw new Error('Admission durability unconfirmed')
      return { kind: 'submitted', messageId: message.id }
    })
  }

  private requireAgent(id: SessionId) {
    const agent = this.ctx.agents.get(id)
    if (!agent) throw new Error('Resume the session through ctx.agents.resume() before recovery')
    return agent
  }
}
