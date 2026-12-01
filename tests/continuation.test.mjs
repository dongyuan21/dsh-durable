import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { crash, receipts } from './crash.mjs'
import { host, id, prompt, readDisk, route, textAnswer } from './host.mjs'

const windows = [
  { mode: 'review-before-message', requests: 0, admitted: false, answered: false },
  { mode: 'review-in-model', requests: 1, admitted: true, answered: false },
  { mode: 'review-after-answer', requests: 1, admitted: true, answered: true },
]
for (const window of windows) {
  test('A8 ' + window.mode + ': recover the disposition without another model request', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-review-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const firstKill = await crash(dir, 'tool')
    const { ctx, requests } = await host(join(dir, 'sessions'), () => textAnswer('ordinary turn'))
    t.after(() => ctx.fiber.dispose())
    const firstRaw = await readDisk(ctx)
    const secondKill = await crash(dir, window.mode)
    const secondRaw = await readDisk(ctx)
    assert.deepEqual(secondRaw.slice(0, firstRaw.length), firstRaw)
    const start = secondRaw.findIndex(e => e.type === 'turn/start' && e.data.turn === 2)
    assert.ok(start > 0)
    const attempt = secondRaw.slice(start)
    const message = secondRaw.flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : [])
      .find(m => m.source.kind === 'dsh-durable')
    assert.deepEqual(message.source.verified, [{ step: 2, callId: 'change-id', outcome: 'applied' }])
    const step = attempt.find(e => e.type === 'step/start')
    assert.deepEqual(step.data, { turn: 2, step: 1 })
    const admitted = attempt.filter(e => e.type === 'user/message' && e.data.id === message.id)
    const answers = attempt.filter(e => e.type === 'assistant/message')
    assert.equal(admitted.length, Number(window.admitted))
    assert.equal(answers.length, Number(window.answered))
    if (window.answered) assert.deepEqual(answers[0].data.message.content, [{ type: 'text', text: 'done' }])
    assert.equal(attempt.some(e => e.type === 'turn/end'), false)
    assert.equal(secondKill.details.modelCalls, window.requests)
    const live = { messageId: message.id, interruptedTurn: 1, queue: null, turn: 2, stepStartSeq: step.seq,
      userMessageSeq: admitted[0]?.seq ?? null, assistantMessageSeq: answers[0]?.seq ?? null, endReason: null,
      status: window.admitted ? 'admitted' : 'step-started' }
    assert.deepEqual(secondKill.details.live, live)

    const handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
    const { agent } = handle
    await ctx.sessions.flush(agent.session)
    const resumed = await readDisk(ctx)
    assert.deepEqual(resumed.slice(0, secondRaw.length), secondRaw)
    assert.deepEqual(resumed.slice(secondRaw.length).filter(e => e.type === 'turn/end').map(e => e.data),
      [{ turn: 2, reason: { kind: 'interrupted' } }])
    const expected = { ...live, status: 'needs-review', endReason: 'interrupted' }
    const inspected = ctx.durable.inspect(id)
    assert.deepEqual(inspected.latestContinuation, expected)
    assert.equal(inspected.inContinuation, true)
    if (!window.admitted) {
      // A v1 checkpoint predates tracking the claim, and contains the wrong
      // classification. Exercise the registry's versioned cold-restore API.
      const key = 'dsh-durable.recovery'
      const rows = ctx.sessionProjections.checkpoint(agent.session)
      const legacy = { ...rows, [key]: { ver: 1, seq: rows[key].seq, val: {
        turn: 2, interrupted: true, inContinuation: false, lastSubmitted: 1, calls: [],
      } } }
      const floor = ctx.sessionProjections.restoreFloor(legacy)
      assert.equal(floor, 0)
      const cold = ctx.sessionProjections.restore(legacy, resumed, floor, agent.session.header, agent.session.inheritedEventCount)
      assert.equal(cold.checkpoint[key].ver, 2)
      assert.deepEqual(cold.checkpoint[key].val, inspected)
    }
    assert.deepEqual([agent.inbox.nextTurn, agent.inbox.nextStep], [[], []])
    const cursor = agent.session.seq
    const originalRetry = await ctx.durable.continueInterrupted(id, 1)
    const reviewRetry = await ctx.durable.continueInterrupted(id, 2)
    const wake = await ctx.durable.wakeQueuedContinuation(id, message.id)
    assert.deepEqual([originalRetry.kind, reviewRetry.kind, wake], ['already-submitted', 'ineligible', 'not-at-head'])
    await agent.whenIdle()
    assert.equal(agent.session.seq, cursor)
    assert.equal(requests.length, 0)
    const external = await receipts(dir)
    assert.deepEqual(external, [{ id, call: 'change-id', name: 'change' }])
    await handle.dispose()
    const reopened = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
    assert.deepEqual(ctx.durable.inspect(id).latestContinuation, expected)
    // An unrelated completed turn must never supply a missing review answer or closing reason.
    reopened.agent.followup(prompt('fresh user input'))
    await reopened.agent.whenIdle()
    assert.equal(requests.length, 1)
    assert.deepEqual(ctx.durable.inspect(id).latestContinuation, expected)
    await reopened.dispose()
    if (process.env.DSH_EVIDENCE) {
      await mkdir(process.env.DSH_EVIDENCE, { recursive: true })
      const evidence = { firstKill, secondKill, firstRaw, secondRaw, resumed, inspected,
        originalRetry, reviewRetry, wake, modelRequestsDuringRecovery: 0, external }
      await writeFile(join(process.env.DSH_EVIDENCE, 'A8-' + window.mode + '.json'), JSON.stringify(evidence, null, 2) + '\n')
    }
  })
}

test('A8 review tracking follows native queue edits, cancellation and a completed delivery', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-review-queue-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { ctx } = await host(dir, () => textAnswer('completed review'))
  t.after(() => ctx.fiber.dispose())
  const { agent, dispose } = await ctx.agents.create({ sessionId: id, agentOptions: route })
  const inspect = () => ctx.durable.inspect(id).latestContinuation
  assert.equal(inspect(), null)
  const source = { kind: 'dsh-durable', interruptedTurn: 1, verified: [] }
  const review = createUserMessage({ source, content: [{ type: 'text', text: 'review' }] })
  agent.inbox.append('next-turn', review)
  const ordinary = prompt('first')
  agent.inbox.prepend('next-turn', ordinary)
  agent.inbox.replace(ordinary.id, prompt('replaced first'))
  assert.deepEqual(inspect().queue, { target: 'next-turn', index: 1 })
  agent.inbox.splice('next-turn', 0, 1, [])
  assert.deepEqual(inspect().queue, { target: 'next-turn', index: 0 })
  agent.inbox.remove(review.id)
  assert.equal(inspect().status, 'discarded')
  assert.equal(inspect().turn, null)
  const review2 = createUserMessage({ source: { ...source, interruptedTurn: 2 }, content: review.content })
  agent.inbox.append('next-turn', review2)
  const later = prompt('unrelated')
  agent.inbox.append('next-turn', later)
  assert.equal(await ctx.durable.wakeQueuedContinuation(id, review2.id), 'wake-requested')
  await agent.whenIdle()
  await ctx.sessions.flush(agent.session)
  const events = await readDisk(ctx)
  const status = inspect()
  assert.deepEqual([status.status, status.messageId, status.endReason, status.turn],
    ['completed', review2.id, 'completed', 1])
  assert.equal(events[status.userMessageSeq].data.id, review2.id)
  assert.equal(events[status.assistantMessageSeq].data.turn, 1)
  assert.equal(events[status.stepStartSeq].data.turn, 1)
  await dispose()
})

test('A8 a completed empty turn cannot mark a claimed but filtered review as completed', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-review-filtered-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { ctx, requests } = await host(dir, () => textAnswer('unexpected'))
  t.after(() => ctx.fiber.dispose())
  ctx.on('agent/pre-step', async () => ({ kind: 'enter', messages: [] }))
  const { agent, dispose } = await ctx.agents.create({ sessionId: id, agentOptions: route })
  agent.followup(createUserMessage({ source: { kind: 'dsh-durable', interruptedTurn: 1, verified: [] },
    content: [{ type: 'text', text: 'filtered review' }] }))
  await agent.whenIdle()
  const { status, endReason, userMessageSeq } = ctx.durable.inspect(id).latestContinuation
  assert.deepEqual([status, endReason, userMessageSeq], ['needs-review', 'completed', null])
  assert.equal(requests.length, 0)
  await dispose()
})
