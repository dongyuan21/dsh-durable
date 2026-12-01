import { appendFile, readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import Durable from '@dongyuan21/dsh-durable'
import { host, id, route, registerTool, prompt, park, textAnswer, callTools } from './host.mjs'

const [dir, mode] = process.argv.slice(2)
const ready = (label, details) => process.send({ phase: 'ready', label, details })
const effect = async exec => {
  // External-system oracle for tests. The plugin cannot read this file on its own.
  await appendFile(join(dir, 'effects.jsonl'), JSON.stringify({ id, call: exec.callId, name: exec.name }) + '\n', { flush: true })
}
const { ctx, requests } = await host(join(dir, 'sessions'), async n => {
  if (mode === 'review-in-model') {
    ready('review-adapter-entered', { modelCalls: n, live: ctx.durable.inspect(id).latestContinuation }); return park()
  }
  if (mode === 'request' || mode === 'queued') {
    if (mode === 'queued') {
      ctx.agents.get(id).send(prompt('keep this queue item'), 'next-turn', false)
      await ctx.sessions.flush(ctx.agents.get(id).session)
    }
    ready('model-dispatched'); return park()
  }
  if (mode === 'tool') return n === 1 ? callTools('read_probe') : callTools('change')
  if (mode === 'parallel') return callTools('slow', 'fast', 'exclusive')
  if (mode === 'parallel-error') {
    if (n === 1) return callTools('fails', 'fast')
    ready('error-and-sibling-checkpointed'); return park()
  }
  return textAnswer('done')
}, { mountDurable: mode !== 'wake-claimed' })
registerTool(ctx, 'read_probe', () => {})
registerTool(ctx, 'change', async exec => { await effect(exec); ready('effect-without-result'); return park() })
let fastDone
const fastSignal = new Promise(resolve => { fastDone = resolve })
registerTool(ctx, 'slow', async exec => { await effect(exec); await fastSignal; return park() }, true)
registerTool(ctx, 'fast', async exec => {
  await effect(exec); fastDone()
  if (mode === 'parallel') setImmediate(() => ready('second-body-returned-first-pending'))
}, true)
registerTool(ctx, 'fails', async exec => { await fastSignal; await effect(exec); throw Error('fault after side effect') }, true)
registerTool(ctx, 'exclusive', effect)
if (mode === 'wake-claimed') {
  // Register an external observer before Durable's pre-step hook. The native
  // claim and the control message are both on disk at this third kill.
  ctx.on('agent/pre-step', async ({ agent, turn, messages }, next) => {
    if (turn !== 3) return next()
    await ctx.sessions.flush(agent.session)
    const marker = agent.inbox.nextTurn.find(m => m.source.kind === 'dsh-durable-wake')
    assert.ok(marker)
    assert.deepEqual(messages.map(m => m.id), [marker.source.continuationId])
    ready('third-turn-claimed-with-wake-marker-on-disk', {
      claimedId: messages[0].id, markerId: marker.id, pendingIds: agent.inbox.nextTurn.map(m => m.id),
    })
    return park()
  })
  await ctx.plugin(Durable)
  const { agent } = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
  await ctx.durable.wakeQueuedContinuation(id, agent.inbox.nextTurn[0].id)
} else if (mode === 'admission' || mode === 'admission-queue' || mode.startsWith('review-')) {
  const { agent } = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
  if (mode === 'review-before-message' || mode === 'review-after-answer') {
    const hook = mode === 'review-before-message' ? 'agent/request' : 'agent/turn-stopping'
    ctx.on(hook, async () => {
      await ctx.sessions.flush(agent.session)
      ready(mode, { modelCalls: requests.length, live: ctx.durable.inspect(id).latestContinuation }); return park()
    })
  }
  ctx.on('agent/pre-step', async ({ turn }, next) => {
    if (turn === 2 && !mode.startsWith('review-')) {
      if (mode === 'admission-queue') {
        for (const text of ['queued one', 'queued two']) agent.send(prompt(text), 'next-turn', false)
      }
      await ctx.sessions.flush(agent.session)
      ready('continuation-claimed-before-step'); return park()
    }
    return next()
  })
  await ctx.durable.continueInterrupted(id, 1, async fact => {
    const lines = (await readFile(join(dir, 'effects.jsonl'), 'utf8')).trim().split('\n')
    return lines.map(JSON.parse).some(row =>
      row.id === fact.sessionId && row.call === fact.callId && row.name === fact.name) ? 'applied' : 'unknown'
  })
} else {
  const { agent } = await ctx.agents.create({ sessionId: id, agentOptions: route })
  agent.followup(prompt('fixture: complete the work'))
}
// Keep the intentionally blocked child alive until the parent signals it.
setInterval(() => {}, 60000)
