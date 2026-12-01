import { z } from 'zod'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'

const seq = z.number().int().nonnegative().nullable()
export const continuationSchema = z.object({
  messageId: z.string(), interruptedTurn: z.number(),
  status: z.enum(['queued', 'claimed', 'step-started', 'admitted', 'completed', 'needs-review', 'discarded']),
  queue: z.object({ target: z.enum(['next-turn', 'next-step']), index: z.number().int().nonnegative() }).nullable(),
  turn: z.number().nullable(), stepStartSeq: seq, userMessageSeq: seq, assistantMessageSeq: seq,
  endReason: z.string().nullable(),
})
export type Continuation = z.infer<typeof continuationSchema>

/** Follow one identified continuation through normalized native splice coordinates. */
function foldSplice(current: Continuation | null, turn: number, event: SessionEvent<'agent/inbox/spliced'>) {
  const { target, start, removedCount = 0, inserted, outcome } = event.data
  let newest: Continuation | null = null
  for (const [offset, message] of inserted.entries()) {
    if (message.source.kind !== 'dsh-durable') continue
    const { interruptedTurn } = message.source
    if (interruptedTurn < (newest?.interruptedTurn ?? current?.interruptedTurn ?? 0)) continue
    newest = {
      messageId: message.id, interruptedTurn, status: 'queued', queue: { target, index: start + offset },
      turn: null, stepStartSeq: null, userMessageSeq: null, assistantMessageSeq: null, endReason: null,
    }
  }
  if (newest) return newest
  const queue = current?.queue
  if (!current || !queue || queue.target !== target || queue.index < start) return current
  if (queue.index < start + removedCount) {
    if (outcome === 'canceled') return { ...current, status: 'discarded' as const, queue: null }
    return { ...current, status: 'claimed' as const, queue: null, turn }
  }
  const delta = inserted.length - removedCount
  return delta ? { ...current, queue: { target, index: queue.index + delta } } : current
}

export function foldContinuation(current: Continuation | null, turn: number, event: SessionEvent): Continuation | null {
  if (event.type === 'agent/inbox/spliced') return foldSplice(current, turn, event)
  if (!current || current.turn === null || current.endReason !== null) return current
  switch (event.type) {
    case 'step/start':
      if (event.data.turn === current.turn && current.status === 'claimed') {
        return { ...current, status: 'step-started', stepStartSeq: event.seq }
      }
      break
    case 'user/message':
      if (turn === current.turn && event.surfaceOp === 'append' && event.data.id === current.messageId
        && event.data.source.kind === 'dsh-durable' && current.userMessageSeq === null) {
        return { ...current, status: 'admitted', userMessageSeq: event.seq }
      }
      break
    case 'assistant/message':
      if (event.data.turn === current.turn && event.surfaceOp === 'append' && current.userMessageSeq !== null) {
        return { ...current, assistantMessageSeq: event.seq }
      }
      break
    case 'turn/end':
      if (event.data.turn === current.turn) {
        const endReason = event.data.reason.kind
        const completed = endReason === 'completed' && current.userMessageSeq !== null
        return { ...current, endReason, status: completed ? 'completed' : 'needs-review' }
      }
  }
  return current
}
