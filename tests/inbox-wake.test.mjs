import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { crash, receipts } from './crash.mjs'
import { host, id, route, registerTool, prompt, textAnswer, callTools, readDisk } from './host.mjs'

const wakeSource = 'dsh-durable-wake'
const inserted = events => events.filter(e => e.type === 'agent/inbox/spliced').flatMap(e => e.data.inserted)
const parkedFixture = () => createUserMessage({
  source: { kind: 'dsh-durable', interruptedTurn: 1, verified: [] },
  content: [{ type: 'text', text: 'fixture: review' }],
})

for (const scenario of ['A6-plugin-wake', 'A6-third-crash', 'A6-real-input']) {
  test(scenario + ': a parked review keeps its identity and FIFO position', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-wake-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const { ctx, requests } = await host(join(dir, 'sessions'),
      n => n === 1 ? callTools('change') : textAnswer('finished'))
    t.after(() => ctx.fiber.dispose())
    registerTool(ctx, 'change', exec => appendFile(join(dir, 'effects.jsonl'),
      JSON.stringify({ id, call: exec.callId, name: exec.name }) + '\n', { flush: true }))

    const crashes = []
    const snapshots = []
    const modes = ['tool', 'admission-queue']
    if (scenario === 'A6-third-crash') modes.push('wake-claimed')
    for (const mode of modes) {
      crashes.push(await crash(dir, mode))
      const disk = await readDisk(ctx)
      if (snapshots.length) assert.deepEqual(disk.slice(0, snapshots.at(-1).length), snapshots.at(-1))
      snapshots.push(disk)
    }
    const original = inserted(snapshots[1]).find(m => m.source.kind === 'dsh-durable')
    assert.deepEqual(original.source.verified, [{ step: 2, callId: 'change-id', outcome: 'applied' }])
    const queued = inserted(snapshots[1]).filter(m => ['queued one', 'queued two'].includes(m.content[0]?.text))
    assert.deepEqual(queued.map(m => m.content[0].text), ['queued one', 'queued two'])
    const expected = [original.id, ...queued.map(m => m.id)]
    if (modes.length === 3) {
      assert.ok(snapshots[2].some(e => e.type === 'turn/start' && e.data.turn === 3))
      assert.equal(snapshots[2].some(e => e.type === 'step/start' && e.data.turn === 3), false)
      const markers = inserted(snapshots[2]).filter(m => m.source.kind === wakeSource)
      assert.equal(markers.length, 1)
      assert.deepEqual(crashes[2].details, {
        claimedId: original.id, markerId: markers[0].id, pendingIds: [...expected.slice(1), markers[0].id],
      })
    }
    const handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
    const { agent } = handle
    const restored = agent.inbox.nextTurn.map(m => m.id)
    assert.deepEqual(restored, expected)
    const parked = ctx.durable.inspect(id).latestContinuation
    assert.deepEqual([parked.status, parked.messageId, parked.queue], ['queued', original.id, { target: 'next-turn', index: 0 }])
    assert.equal(await ctx.durable.wakeQueuedContinuation(id, queued[0].id), 'not-at-head')
    assert.equal((await ctx.durable.continueInterrupted(id, 1)).kind, 'already-submitted')
    const seq = agent.session.seq
    assert.throws(() => agent.followup(agent.inbox.nextTurn[0]), /already pending/)
    await agent.runMaintenance(async () => {})
    await agent.whenIdle()
    assert.equal(agent.session.seq, seq)
    assert.equal(requests.length, 0)
    await ctx.sessions.flush(agent.session)
    const beforeWake = await readDisk(ctx)
    assert.deepEqual(beforeWake.slice(0, snapshots.at(-1).length), snapshots.at(-1))

    if (scenario === 'A6-real-input') {
      const input = prompt('genuine new user input')
      expected.push(input.id)
      agent.followup(input)
    } else {
      assert.equal(await ctx.durable.wakeQueuedContinuation(id, original.id), 'wake-requested')
    }
    await agent.whenIdle()
    assert.equal(await ctx.durable.wakeQueuedContinuation(id, original.id), 'not-at-head')
    await ctx.sessions.flush(agent.session)
    const final = await readDisk(ctx)
    assert.deepEqual(final.slice(0, beforeWake.length), beforeWake)
    const delivery = final.slice(beforeWake.length)
    const users = delivery.filter(e => e.type === 'user/message' && e.data.source.kind !== 'runtime-context')
    assert.deepEqual(users.map(e => e.data.id), expected)
    assert.deepEqual(users[0].data, original)
    for (const messageId of expected) {
      assert.equal(final.filter(e => e.type === 'user/message' && e.data.id === messageId).length, 1)
    }
    const ends = delivery.filter(e => e.type === 'turn/end').map(e => [e.data.turn, e.data.reason.kind])
    const firstTurn = modes.length + 1
    assert.deepEqual(ends, expected.map((_, i) => [firstTurn + i, 'completed']))
    const finished = ctx.durable.inspect(id).latestContinuation
    assert.deepEqual([finished.status, finished.turn, finished.messageId], ['completed', firstTurn, original.id])
    let currentTurn
    const admissions = []
    for (const event of delivery) {
      if (event.type === 'turn/start') currentTurn = event.data.turn
      if (event.type === 'user/message' && expected.includes(event.data.id)) admissions.push([currentTurn, event.data.id])
      if (event.type === 'turn/end') currentTurn = undefined
    }
    assert.deepEqual(admissions, expected.map((messageId, i) => [firstTurn + i, messageId]))
    assert.equal(delivery.filter(e => e.type === 'tool/result' && e.data.error?.code === 'DURABLE_REVIEW_ONLY').length, 1)
    const external = await receipts(dir)
    assert.deepEqual(external, [{ id, call: 'change-id', name: 'change' }])
    assert.deepEqual([agent.inbox.nextTurn, agent.inbox.nextStep], [[], []])
    const markers = inserted(final).filter(m => m.source.kind === wakeSource).map(m => m.id)
    assert.equal(markers.length, scenario === 'A6-real-input' ? 0 : modes.length - 1)
    const modelMessageIds = requests.map(r => r.messages.map(m => m.id))
    assert.equal(requests.length, expected.length + 1) // The review needs a second step after its refused tool.
    assert.ok(modelMessageIds[0].includes(original.id))
    assert.ok(markers.every(marker => !modelMessageIds.flat().includes(marker)))
    assert.ok(final.every(e => e.type !== 'user/message' || !markers.includes(e.data.id)))
    if (process.env.DSH_EVIDENCE) {
      await mkdir(process.env.DSH_EVIDENCE, { recursive: true })
      await writeFile(join(process.env.DSH_EVIDENCE, scenario + '.json'),
        JSON.stringify({ crashes, snapshots, restored, beforeWake, final, admissions, modelMessageIds, external, ends }, null, 2) + '\n')
    }
    await handle.dispose()
  })
}

test('A6 wake refuses an unrelated head, parked steering and a concurrent edit at the flush barrier', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wake-refusal-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { ctx, requests } = await host(dir, () => textAnswer('unexpected'))
  t.after(() => ctx.fiber.dispose())
  const { agent, dispose } = await ctx.agents.create({ sessionId: id, agentOptions: route })
  const regular = prompt('earlier user work')
  const review = parkedFixture()
  agent.send(regular, 'next-turn', false)
  agent.send(review, 'next-turn', false)
  assert.equal(await ctx.durable.wakeQueuedContinuation(id, review.id), 'not-at-head')
  assert.equal(await ctx.durable.wakeQueuedContinuation(id, regular.id), 'not-at-head')
  assert.deepEqual(agent.inbox.nextTurn.map(m => m.id), [regular.id, review.id])
  agent.inbox.remove(regular.id)
  const steering = prompt('keep pending steering')
  agent.inject(steering)
  assert.equal(await ctx.durable.wakeQueuedContinuation(id, review.id), 'pending-steering')
  assert.deepEqual(agent.inbox.nextStep.map(m => m.id), [steering.id])
  agent.inbox.remove(steering.id)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const stop = ctx.on('session/flush', () => { entered.resolve(); return release.promise })
  const pending = ctx.durable.wakeQueuedContinuation(id, review.id)
  await entered.promise
  try {
    assert.throws(() => ctx.durable.wakeQueuedContinuation(id, review.id), /already has active work/)
    agent.inbox.prepend('next-turn', regular)
  } finally {
    stop()
    release.resolve()
  }
  assert.equal(await pending, 'state-changed')
  await agent.whenIdle()
  await ctx.sessions.flush(agent.session)
  assert.deepEqual(agent.inbox.nextTurn.map(m => m.id), [regular.id, review.id])
  assert.equal(inserted(await readDisk(ctx)).some(m => m.source.kind === wakeSource), false)
  assert.equal(requests.length, 0)
  await dispose()
})

for (const replacement of ['none', 'steering', 'pre-step']) {
  test('A6 wake target canceled before claim; replacement input: ' + replacement, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-wake-cancel-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const { ctx, requests } = await host(dir, () => textAnswer('steering delivered'))
    t.after(() => ctx.fiber.dispose())
    const { agent, dispose } = await ctx.agents.create({ sessionId: id, agentOptions: route })
    const review = parkedFixture()
    const steering = prompt('new steering')
    ctx.systemPrompt.context({ name: 'fixture-runtime', order: 1, text: 'ambient context', required: true })
    agent.send(review, 'next-turn', false)
    ctx.on('agent/inbox/inserted', ({ message }) => {
      if (message.source.kind !== wakeSource) return
      agent.inbox.remove(review.id)
      if (replacement === 'steering') agent.inject(steering)
    })
    if (replacement === 'pre-step') {
      ctx.on('agent/pre-step', async (_, next) => {
        const decision = await next()
        return { ...decision, messages: [...decision.messages, steering] }
      })
    }
    assert.equal(await ctx.durable.wakeQueuedContinuation(id, review.id), 'wake-requested')
    await agent.whenIdle()
    await ctx.sessions.flush(agent.session)
    const events = await readDisk(ctx)
    const admitted = events.filter(e => e.type === 'user/message')
    assert.deepEqual(admitted.filter(e => e.data.source.kind !== 'runtime-context').map(e => e.data.id),
      replacement === 'none' ? [] : [steering.id])
    assert.equal(requests.length, replacement === 'none' ? 0 : 1)
    if (replacement === 'none') assert.equal(admitted.length, 0)
    assert.equal(events.filter(e => e.type === 'turn/end').at(-1).data.reason.kind, 'completed')
    assert.deepEqual([agent.inbox.nextTurn, agent.inbox.nextStep], [[], []])
    await dispose()
  })
}
