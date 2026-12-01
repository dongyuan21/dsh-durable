# dsh-durable · Crash recovery for DeepSeek Harness

English · [简体中文](README.zh-CN.md)

A tool writes to an external system. The agent process dies before it saves the result. On restart, did the write happen? **dsh-durable** gives a DeepSeek Harness (DSH) host a way to check the receipt and continue the conversation in a new, text-only turn. The original tool call stays in the session history.

The design draws on **Pi Durable** (`@earendil-works/pi-durable`), especially its treatment of interrupted tools and duplicate submissions. This Cordis plugin runs on DSH's own session log, inbox and tool guard. On the tested release, DSH closes the interrupted step before handing the session back to the plugin.

![A real tool crash in DeepSeek Harness. Dispatch at seq 14, unknown result at seq 15, external receipt checked, review completed at seq 28.](docs/figures/tool-crash-en.png)

In this run the tool wrote once. When the host had no receipt, the plugin returned `requires-verification`. After the host checked the receipt, Turn 2 completed in the same session. [A2 event log](results/A2-tool.json)

## Install the Cordis plugin

Tested with **DSH 0.2.3-alpha.3**, Cordis 4.2.0-alpha.2 and Node.js 24.22.3 on Linux. Install the versioned GitHub package into a test profile:

```sh
dsh plugin --profile durable-test add https://raw.githubusercontent.com/dongyuan21/dsh-durable/main/downloads/dongyuan21-dsh-durable-0.1.2.tgz
dsh --profile durable-test --dump-config
```

Look for `@dongyuan21/dsh-durable` in the profile. A host calls `ctx.durable` to start recovery. Installing the bundle alone leaves existing sessions idle. To install via the DSH **Discover** tab, enable **Custom plugin indexes** and add the [index URL](https://raw.githubusercontent.com/dongyuan21/dsh-durable/main/market/index.json).

## What we borrowed from Pi Durable

![How Pi Durable's persisted phases, submission IDs and explicit replay policy map to DSH session events, inbox IDs and read-only receipt checks.](docs/figures/pi-durable-design-en.png)

- **Record the intent before running a tool.** Pi records a tool as a child task. Here the host enables DSH's checkpoint policy, which flushes the native tool-call event before the top-level tool runs.
- **Give a submission a stable identity.** Pi can return the original submission for a duplicate `requestId`. Here the caller retries against the same interrupted turn. If a second crash puts the review back in the inbox, the host wakes its existing message ID.
- **Make replay an explicit tool decision.** Pi permits automatic re-execution for tools marked `replay: "safe"`. For a DSH write with an unknown outcome, the host supplies a read-only verifier. The review turn can report what happened. Its tool guard blocks another write.

Pi's scheduler can reopen a persisted task phase. DSH `0.2.3-alpha.3` settles the old step during cold resume, so this plugin starts a new turn. [Pi Durable design and examples](https://github.com/dongyuan21/pi-fork/tree/55a08f5d8163dcf0ba2a2b1c238182c51708d079/packages/durable) · [DSH step-recovery experiment](results/B-steer.json)

## Resume a session

Use a Cordis context with the native AgentLoop, session persistence, session projections, checkpoint policy and tools enabled. Take the session's write handle once. If the host already owns it, use the existing handle.

```ts
const handle = await ctx.agents.resume({ resumeSessionId: sessionId })
try {
  const state = ctx.durable.inspect(sessionId)
  if (state.interrupted && !state.inContinuation) {
    const result = await ctx.durable.continueInterrupted(sessionId, state.turn)
    if (result.kind === 'requires-verification') {
      console.log(result.calls) // Query the tool's external receipt store.
    }
    if (result.kind === 'submitted') await handle.agent.whenIdle()
  }
} finally {
  await handle.dispose()
}
```

| What the host finds | What the host can do |
| --- | --- |
| A write may already have happened | Pass a verifier as the third argument to `continueInterrupted`. Return `applied`, `absent` or `unknown` from an authoritative business receipt. An unresolved call keeps the review parked. |
| A previously submitted review is back at the inbox head | Check its ID and call `wakeQueuedContinuation(sessionId, messageId)`. Later ordinary inputs may also run in FIFO order. |
| The review already entered a step | Read `inspect(sessionId).latestContinuation`. Use `userMessageSeq`, `assistantMessageSeq` and `endReason` to see what survives. A stored answer can belong to an interrupted turn. |

## What survived a hard kill

![Three SIGKILL tests in the same review step. Only the final test retained an assistant message. Recovery generated zero additional model requests in all three.](docs/figures/crash-windows-en.png)

The fixture uses a real DSH AgentLoop, JSONL persistence, a deterministic model adapter and an external receipt file. A parent process waits for each fault point, sends `SIGKILL`, then reads the stored events. The 21 tests also cover out-of-order parallel tools, a tool that throws after writing, duplicate submissions and competing inbox updates. These measurements cover the tested fixtures and DSH version.

| Evidence | What to look for |
| --- | --- |
| [Crash during inbox wake](results/A6-third-crash.json) | The review keeps its ID across three process kills. Two waiting user messages retain their order. |
| [Crash inside the model adapter](results/A8-review-in-model.json) | The input is recorded. The assistant has no committed message. |
| [Crash after the answer](results/A8-review-after-answer.json) | The answer survives even though the review turn ends as interrupted. |

### Run the suite

```sh
npm ci --ignore-scripts
npm test
npm run test:pack
```

Use `DSH_EVIDENCE=runs/local npm test` for fresh traces. The packed-plugin check loads and unloads the actual tarball with the Cordis Loader. [Engineering report (Chinese)](docs/engineering-report.md) · [Recovery API proposal (Chinese)](docs/recovery-extension.md)
