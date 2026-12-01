import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { host, id, route, registerTool, prompt, park, textAnswer, callTools } from './host.mjs'

const [dir, mode] = process.argv.slice(2)
const ready = label => process.send({ phase: 'ready', label })
const effect = async exec => {
  // External-system oracle for tests. The plugin cannot read this file on its own.
  await appendFile(join(dir, 'effects.jsonl'), JSON.stringify({ id, call: exec.callId, name: exec.name }) + '\n', { flush: true })
}
const { ctx } = await host(join(dir, 'sessions'), async n => {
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
})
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
if (mode === 'admission') {
  const { agent } = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
  ctx.on('agent/pre-step', async ({ turn }, next) => {
    if (turn === 2) {
      await ctx.sessions.flush(agent.session)
      ready('continuation-claimed-before-step'); return park()
    }
    return next()
  })
  await ctx.durable.continueInterrupted(id, 1)
} else {
  const { agent } = await ctx.agents.create({ sessionId: id, agentOptions: route })
  agent.followup(prompt('fixture: complete the work'))
}
// Keep the intentionally blocked child alive until the parent signals it.
setInterval(() => {}, 60000)
