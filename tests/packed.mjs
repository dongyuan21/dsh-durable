// Run against the actual npm tarball. The disposable consumer is below the
// project so both plugin and host resolve the same locked peer dependencies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { parseEntryYaml, applyEntryPatches } from '@deepseek-ai/cordis-plugin-include'
import { host, id, route, textAnswer } from './host.mjs'

const parent = resolve('runs')
await mkdir(parent, {recursive:true})
const dir = await mkdtemp(join(parent, 'packed-'))
try {
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', dir], {encoding:'utf8'}))
  const pkg = join(dir, 'node_modules', 'dsh-durable')
  await mkdir(pkg, {recursive:true})
  execFileSync('tar', ['-xzf', join(dir,pack.filename), '-C',pkg,'--strip-components=1'])
  const manifest = JSON.parse(await readFile(join(pkg,'package.json'),'utf8'))
  for (const lang of ['en','zh']) assert.ok(JSON.parse(await readFile(join(pkg,'locale',lang+'.json'))).meta.title)
  const baseUrl = pathToFileURL(join(dir, 'cordis.yml')).href
  await writeFile(join(dir,'package.json'), '{"name":"durable-test-consumer","private":true,"type":"module"}')
  const patch = parseEntryYaml(await readFile(join(pkg,manifest.dsh.bundle.patch),'utf8'))
  const { data: entries } = applyEntryPatches([],patch, message => { throw Error(message) })
  assert.deepEqual(entries.map(e=>e.name),['dsh-durable'])
  for (const name of ['inbox-wake', 'engineering-report', 'continuation-status']) {
    const doc = await readFile(join(pkg, 'docs', name + '.md'), 'utf8')
    for (const [, path] of doc.matchAll(/\]\(\.\.\/(results\/[^)]+\.json)\)/g)) {
      JSON.parse(await readFile(join(pkg, path), 'utf8'))
    }
  }
  const {ctx} = await host(join(dir,'sessions'), () => textAnswer('ready'), {mountDurable:false})
  try {
    await ctx.plugin(Loader,{baseUrl})
    const row = await ctx.loader.create(entries[0])
    await ctx.loader.await()
    const installed = ctx.loader.resolve(row)
    await installed.fiber.await()
    const { default: expectedClass } = await import(pathToFileURL(join(pkg,manifest.main)).href)
    assert.equal(installed.moduleNamespace.default, expectedClass)
    const {agent, dispose} = await ctx.agents.create({sessionId:id,agentOptions:route})
    assert.equal(ctx.durable.inspect(agent.id).turn,0)
    assert.equal(ctx.durable.inspect(agent.id).latestContinuation, null)
    assert.equal(await ctx.durable.wakeQueuedContinuation(agent.id, 'no-pending-review'), 'not-at-head')
    await ctx.loader.remove(row)
    await ctx.loader.await()
    assert.equal(ctx.get('durable'),undefined)
    await dispose()
    console.log(JSON.stringify({package:pack.name,version:pack.version,files:pack.files.map(f=>f.path),
      sha512:pack.integrity, loadedFromTarball:true, serviceRead:true, wakeApiCalled:true, unloaded:true},null,2))
  } finally { await ctx.fiber.dispose() }
} finally { await rm(dir,{recursive:true,force:true}) }
