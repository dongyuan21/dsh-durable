import { Context } from '@deepseek-ai/cordis'
import Agents from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import Sessions from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as Policy from '@deepseek-ai/dsh-session-checkpoint-policy'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-registry-native'
import Durable from '@dongyuan21/dsh-durable'

export const id = 'durable-experiment'
export const route = { provider: 'fixture', model: 'scripted' }
export const prompt = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
export const park = () => new Promise(() => {})
export const textAnswer = text => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'finish', reason: { kind: 'stop' } },
]
export function callTools(...names) {
  return [...names.flatMap((name, index) => [
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'block-end', index, block: { type: 'tool-call', id: name + '-id', name, arguments: '{}' } },
  ]), { type: 'finish', reason: { kind: 'tool-calls' } }]
}
export function registerTool(ctx, name, run, parallel = false) {
  ctx.tools.register({ name, description: 'Experiment fixture ' + name, parameters: {},
    isConcurrencySafe: () => parallel,
    output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'done' }] },
    async execute(args, exec) { await run(exec); return null },
  })
}
export async function host(root, respond, { mountDurable = true } = {}) {
  const ctx = new Context()
  for (const plugin of [Llm, Sessions, Projections, SystemPrompt, Tools, Native, Agents]) {
    await ctx.plugin(plugin, {})
  }
  await ctx.plugin(AgentLoop, { agents: [], maxParallelToolCalls: 2 })
  await ctx.plugin(Jsonl, { root, compression: 'none' })
  await ctx.plugin(Policy)
  const fiber = mountDurable ? await ctx.plugin(Durable) : undefined
  const requests = []
  class Adapter extends LlmAdapter {
    async *stream(options) {
      requests.push(options)
      yield* await respond(requests.length, options)
    }
  }
  ctx.llm.registerAdapter(['fixture'], new Adapter())
  return { ctx, requests, fiber }
}
export async function readDisk(ctx) {
  const h = await ctx.sessionPersistence.open(id, 'read')
  try { return (await h.read()).events } finally { await h.close() }
}
