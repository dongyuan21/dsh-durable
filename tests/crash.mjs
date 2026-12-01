import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function crash(dir, mode) {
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
    return { mode, marker: marker.label, signal: 'SIGKILL', ...(marker.details ? { details: marker.details } : {}) }
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}

export async function receipts(dir) {
  try { return (await readFile(join(dir, 'effects.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse) }
  catch (err) { if (err.code === 'ENOENT') return []; throw err }
}
