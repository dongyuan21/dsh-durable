import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-durable-wake': { kind: 'dsh-durable-wake'; continuationId: string }
  }
}

export type WakeDecision = 'wake-requested' | 'not-at-head' | 'pending-steering' | 'state-changed'

const isMarker = (message: UserMessage) => message.source.kind === 'dsh-durable-wake'
// This source is contributed by the native loop at runtime, outside the base Agent types.
const runtimeContextKind: string = 'runtime-context'

function discardPendingMarkers(agent: Agent): void {
  for (const message of agent.inbox.nextTurn) {
    if (isMarker(message)) agent.inbox.remove(message.id)
  }
}

export function installWakeHooks(ctx: Context): void {
  ctx.on('agent/created', ({ agent, source }) => {
    if (source === 'resume') discardPendingMarkers(agent)
    return undefined
  })
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    // The driver has claimed the real head. Discard our trailing control input
    // before the driver can start a turn for it.
    discardPendingMarkers(agent)
    if (!messages.some(isMarker)) return next()
    // Another inbox owner may have canceled the real head before the claim.
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const accepted = decision.messages.filter(message => !isMarker(message))
    // A runtime context snapshot alone must not turn a canceled wake into a
    // request. Preserve genuine input admitted by another pre-step listener.
    const contextOnly = accepted.every(message => message.source.kind === runtimeContextKind)
    return { ...decision, messages: messages.every(isMarker) && contextOnly ? [] : accepted }
  })
}

/** Request ordinary FIFO delivery of an identified, already-admitted review. */
export function wakeQueued(ctx: Context, agent: Agent, continuationId: string): Promise<WakeDecision> {
  return agent.runMaintenance(async signal => {
    const head = agent.inbox.nextTurn[0]
    if (head?.source.kind !== 'dsh-durable' || head.id !== continuationId) return 'not-at-head'
    if (agent.inbox.nextStep.length) return 'pending-steering'
    const seq = agent.session.seq
    if (!await ctx.sessions.flush(agent.session)) throw new Error('Missing session durability listener')
    signal.throwIfAborted()
    ctx.fiber.assertActive()
    if (agent.session.seq !== seq) return 'state-changed'
    agent.followup(createUserMessage({
      source: { kind: 'dsh-durable-wake', continuationId },
      content: [],
    }))
    return 'wake-requested'
  })
}
