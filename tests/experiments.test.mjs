import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { host, id, route, registerTool, prompt, textAnswer, callTools, readDisk } from './host.mjs'

async function crash(dir, mode) {
  const child = fork(new URL('./crash-child.mjs', import.meta.url), [dir, mode], { silent: true, execArgv: [] })
  let errors = ''
  child.stderr.on('data', chunk => { errors += chunk })
  child.stdout.resume()
  const exited = once(child, 'exit')
  let timer
  try {
    const marker = await Promise.race([
      once(child, 'message').then(([m]) => m),
      exited.then(([code, signal]) => { throw Error('Child exited early: ' + [code, signal, errors].join(' ')) }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Failpoint timeout: ' + errors)), 12000) }),
    ])
    assert.equal(marker.phase, 'ready')
    child.kill('SIGKILL')
    assert.deepEqual(await exited, [null, 'SIGKILL'])
    return { mode, marker: marker.label, signal: 'SIGKILL' }
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}
const boundaries = events => events.filter(e => ['step/start', 'step/end', 'turn/start', 'turn/end'].includes(e.type))
const starts = events => events.filter(e => e.type === 'step/start').map(e => [e.data.turn, e.data.step])
async function receipts(dir) {
  try { return (await readFile(join(dir, 'effects.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse) }
  catch (err) { if (err.code === 'ENOENT') return []; throw err }
}
async function recover(t, scenario, mode, adapter = () => textAnswer('review complete')) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-durable-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const trace = { crashes: [await crash(dir, mode)] }
  const { ctx, requests, fiber } = await host(join(dir, 'sessions'), adapter)
  const close = () => ctx.fiber.dispose()
  t.after(close)
  trace.raw = await readDisk(ctx)
  const pre = []
  const count = () => requests.length
  trace.hooks = []
  ctx.on('agent/created', ({ source, agent }) => { trace.hooks.push({ at: 'created', source, state: ctx.durable.inspect(agent.id) }) })
  ctx.on('agent/pre-step', async (payload, next) => { pre.push([payload.turn, payload.step]); return next() })
  const handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route,
    setup: (_ctx, agent) => { trace.hooks.push({ at: 'setup', boundary: ctx.agents.turnBoundaryOf(agent.session) }) } })
  const { agent } = handle
  assert.equal(agent.session.id, id)
  await ctx.sessions.flush(agent.session)
  trace.resumed = await readDisk(ctx)
  assert.deepEqual(trace.resumed.slice(0, trace.raw.length), trace.raw)
  assert.equal(trace.raw.some(e => e.type === 'turn/end'), false)
  assert.ok(trace.raw.some(e => e.type === 'request/header'))
  assert.equal(trace.resumed.filter(e => e.type === 'turn/end').length, 1)
  assert.equal(trace.resumed.find(e => e.type === 'turn/end').data.reason.kind, 'interrupted')
  assert.equal(trace.hooks[0].boundary.openTurnStartSeq, null)
  assert.equal(trace.hooks[1].state.interrupted, true)
  assert.equal(count(), 0)
  assert.deepEqual(pre, [])
  async function save() {
    await agent.whenIdle()
    await ctx.sessions.flush(agent.session)
    trace.final = await readDisk(ctx)
    trace.preStep = pre
    trace.requests = count()
    trace.external = await receipts(dir)
    if (process.env.DSH_EVIDENCE) {
      await mkdir(process.env.DSH_EVIDENCE, { recursive: true })
      await writeFile(join(process.env.DSH_EVIDENCE, scenario + '.json'), JSON.stringify(trace, null, 2) + '\n')
    }
    return trace.final
  }
  return { dir, ctx, handle, agent, fiber, trace, pre, requests, save, close }
}

test('A1: model crash, same session, one guarded continuation and durable deduplication', async t => {
  const x = await recover(t, 'A1-model', 'request', n => n === 1 ? callTools('forbidden') : textAnswer('reviewed'))
  let bodies = 0
  registerTool(x.ctx, 'forbidden', () => { bodies++ })
  assert.deepEqual(starts(x.trace.raw), [[1,1]])
  const decision = await x.ctx.durable.continueInterrupted(id, 1)
  assert.equal(decision.kind, 'submitted')
  const events = await x.save()
  assert.deepEqual(starts(events), [[1,1],[2,1],[2,2]])
  assert.equal(events.filter(e => e.type === 'user/message' && e.data.id === decision.messageId).length, 1)
  assert.ok(x.requests[0].messages.some(m => m.content.some(b => b.text === 'fixture: complete the work')))
  assert.equal(events.find(e => e.type === 'tool/result').data.error.code, 'DURABLE_REVIEW_ONLY')
  assert.equal(events.filter(e => e.type === 'turn/end').at(-1).data.reason.kind, 'completed')
  assert.equal(bodies, 0)
  assert.equal((await x.ctx.durable.continueInterrupted(id, 1)).kind, 'already-submitted')
  await x.handle.dispose()
  const reopened = await x.ctx.agents.resume({resumeSessionId:id, agentOptions:route})
  assert.equal((await x.ctx.durable.continueInterrupted(id, 1)).kind, 'already-submitted')
  assert.equal(x.requests.length, 2)
  await reopened.dispose()
  await x.fiber.dispose()
  assert.equal(x.ctx.get('durable'), undefined)
})

test('A2: result unknown after effect, read-only reconciliation, no repeat execution', async t => {
  const x = await recover(t, 'A2-tool', 'tool')
  const effects = await receipts(x.dir)
  assert.deepEqual(effects.map(e => e.name), ['change'])
  assert.deepEqual(starts(x.trace.raw), [[1,1],[1,2]])
  const unresolved = await x.ctx.durable.continueInterrupted(id, 1)
  assert.equal(unresolved.kind, 'requires-verification')
  assert.deepEqual(unresolved.calls.map(c => [c.name,c.step,c.outcome]), [['change',2,'unknown']])
  assert.equal(x.requests.length, 0)
  const verified = await x.ctx.durable.continueInterrupted(id, 1, async fact =>
    effects.some(e => e.id === fact.sessionId && e.call === fact.callId && e.name === fact.name) ? 'applied' : 'unknown')
  assert.equal(verified.kind, 'submitted')
  const ev = await x.save()
  assert.deepEqual(starts(ev), [[1,1],[1,2],[2,1]])
  assert.deepEqual(ev.find(e => e.type === 'user/message' && e.data.source.kind === 'dsh-durable').data.source.verified,
    [{step:2,callId:'change-id',outcome:'applied'}])
  assert.deepEqual(x.trace.external, effects)
})

test('A3: parallel siblings, held result and undispatched exclusive call', async t => {
  const x = await recover(t, 'A3-parallel', 'parallel')
  const raw = x.trace.raw
  assert.deepEqual(raw.filter(e => e.type === 'tool/call').map(e=>e.data.name), ['slow','fast'])
  assert.equal(raw.some(e=>e.type==='tool/result'), false)
  assert.deepEqual(x.ctx.durable.inspect(id).calls.map(c=>[c.name,c.outcome]),
    [['slow','unknown'],['fast','unknown'],['exclusive','not-started']])
  const decision = await x.ctx.durable.continueInterrupted(id,1, async c => c.name === 'slow' ? 'applied' : 'unknown')
  assert.equal(decision.kind, 'requires-verification')
  assert.deepEqual(decision.calls.map(c=>c.name), ['fast'])
  await x.save()
  assert.deepEqual(x.trace.external.map(e=>e.name).sort(), ['fast','slow'])
  assert.equal(x.requests.length, 0)
})

test('A4: a parallel tool throwing after its effect does not erase sibling success', async t => {
  const x = await recover(t, 'A4-parallel-error', 'parallel-error')
  assert.deepEqual(x.ctx.durable.inspect(id).calls.map(c=>[c.name,c.outcome]), [['fails','error'],['fast','recorded']])
  const decision = await x.ctx.durable.continueInterrupted(id,1)
  assert.equal(decision.kind, 'requires-verification')
  await x.save()
  assert.deepEqual(x.trace.external.map(e=>e.name).sort(), ['fails','fast'])
  assert.equal(x.requests.length,0)
})

test('A5: preexisting pending input remains parked and keeps its original identity', async t => {
  const x = await recover(t, 'A5-inbox', 'queued')
  const pending = x.agent.inbox.nextTurn.map(m=>m.id)
  assert.equal(pending.length,1)
  assert.equal((await x.ctx.durable.continueInterrupted(id,1)).kind,'pending-input')
  assert.deepEqual(x.agent.inbox.nextTurn.map(m=>m.id),pending)
  await x.save()
  assert.equal(x.requests.length,0)
})

test('B: cold resume closes turn 1 step 2 before setup; steer from idle enters turn 2 step 1', async t => {
  const x = await recover(t, 'B-steer', 'tool')
  assert.deepEqual(starts(x.trace.raw), [[1,1],[1,2]])
  const added = x.trace.resumed.slice(x.trace.raw.length)
  assert.deepEqual(boundaries(added).map(e=>[e.type,e.data.turn,e.data.step??null]), [['step/end',1,2],['turn/end',1,null]])
  assert.equal(added.find(e=>e.type==='tool/result').data.error.code,'TOOL_OUTCOME_UNKNOWN')
  x.agent.steer(prompt('text-only B probe'))
  const end = await x.save()
  assert.deepEqual(starts(end), [[1,1],[1,2],[2,1]])
  assert.deepEqual(boundaries(end).filter(e=>e.type==='turn/start').map(e=>e.data.turn), [1,2])
  assert.equal(x.trace.external.length,1)
})

test('A6: crash after durable admission before the new step does not enqueue the same follow-up twice', async t => {
  const x = await recover(t, 'A6-repeat-crash', 'request')
  await x.handle.dispose()
  x.trace.crashes.push(await crash(x.dir,'admission'))
  const raw2 = await readDisk(x.ctx)
  x.trace.secondRaw = raw2
  assert.deepEqual(starts(raw2),[[1,1]])
  assert.ok(raw2.some(e=>e.type==='turn/start' && e.data.turn===2))
  const reopened = await x.ctx.agents.resume({ resumeSessionId:id,agentOptions:route })
  const retained = reopened.agent.inbox.nextTurn.filter(m=>m.source.kind==='dsh-durable')
  assert.equal(retained.length,1)
  assert.equal((await x.ctx.durable.continueInterrupted(id,1)).kind,'already-submitted')
  await x.ctx.sessions.flush(reopened.agent.session)
  x.trace.secondResume = await readDisk(x.ctx)
  assert.deepEqual(x.trace.secondResume.filter(e=>e.type==='turn/end').map(e=>e.data.reason.kind),['interrupted','interrupted'])
  assert.equal(x.requests.length,0)
  if (process.env.DSH_EVIDENCE) await writeFile(join(process.env.DSH_EVIDENCE,'A6-repeat-crash.json'),JSON.stringify(x.trace,null,2))
  await reopened.dispose()
})

test('B control: live request retry stays in step 1 and live steering enters step 2 of turn 1', async t => {
  const dir = await mkdtemp(join(tmpdir(),'dsh-live-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  let agent
  const x = await host(dir, n => {
    if (n === 1) return [{type:'finish',reason:{kind:'error',failure:{message:'fixture retry',code:'SERVER'}}}]
    if (n === 2) agent.steer(prompt('live steering'))
    return textAnswer('ok')
  })
  t.after(() => x.ctx.fiber.dispose())
  const retries = []
  x.ctx.on('agent/request-error', async ({turn,step}) => { retries.push([turn,step]); return {kind:'retry'} })
  const handle = await x.ctx.agents.create({sessionId:id,agentOptions:route})
  agent = handle.agent
  agent.followup(prompt('control'))
  await agent.whenIdle()
  await x.ctx.sessions.flush(agent.session)
  const events = await readDisk(x.ctx)
  assert.deepEqual(retries, [[1,1]])
  assert.deepEqual(starts(events), [[1,1],[1,2]])
  assert.equal(x.requests.length,3)
  assert.equal(events.filter(e=>e.type==='assistant/attempt').length,1)
  if (process.env.DSH_EVIDENCE) await writeFile(join(process.env.DSH_EVIDENCE,'B-live-control.json'),JSON.stringify({events,retries},null,2))
})

test('A7: racing recovery and normal input cannot insert a second follow-up', async t => {
  const x = await recover(t,'A7-race','tool')
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const attempt = x.ctx.durable.continueInterrupted(id,1,async () => {
    entered.resolve()
    await release.promise
    return 'applied'
  })
  await entered.promise
  try {
    await assert.rejects(x.ctx.durable.continueInterrupted(id,1), /already has active work/)
    x.agent.send(prompt('keep concurrent user input'), 'next-turn', false)
  } finally { release.resolve() }
  assert.equal((await attempt).kind,'state-changed')
  assert.equal(x.agent.inbox.nextTurn.length,1)
  assert.equal(x.ctx.durable.inspect(id).lastSubmitted,0)
  await x.save()
  assert.equal(x.requests.length,0)
})
