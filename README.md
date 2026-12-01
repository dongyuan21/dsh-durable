# dsh-durable

DeepSeek Harness 的独立 Cordis Host 插件。它在同一个 Session 里检查刚刚中断的 Turn，核验可能已产生的工具副作用，然后提交一次仅允许文本答复的新 Turn。宿主通过 `ctx.durable` 调用；安装本身不会主动唤醒已有会话。

实测基线为 DSH `0.2.3-alpha.3`、Cordis `4.2.0-alpha.2`、Linux、Node `24.22.3`。原 Turn 的指定 Step 续跑需要上游新增扩展点。实验测到的竞态和二次崩溃边界见 [实验与架构报告](docs/engineering-report.md)，建议的最小接口见 [恢复扩展提案](docs/recovery-extension.md)。

## 构建和复现

从源码包解压后进入 `dsh-durable/`。使用 Node 24 和 npm，首次安装需要访问 npm registry；后续实验使用本机进程、本机临时目录和确定性模型适配器，无需模型密钥。崩溃测试需要支持 SIGKILL 的操作系统；记录的结果来自 Linux。

```sh
npm ci --ignore-scripts
npm test
npm run test:pack
```

`npm test` 编译插件、检查正式发布包的 API 类型，并执行 21 个测试。以下命令将本次运行的原始事件写入单独目录。

```sh
DSH_EVIDENCE=runs/my-evidence npm test
```

`npm run test:pack` 用 npm 生成真实 tarball，在隔离的消费工程目录解包，使用官方 Include 解析补丁、Cordis Loader 按包名加载并卸载该 tarball。源码包中的 `dist/` 可直接用于本地安装；从新 checkout 构建时先运行 `npm run build`。兼容的 DSH 测试 profile 中可通过 Plugins → Add plugin 选择工程目录。宿主应启用原生 AgentLoop、Session、Session Projection、持久化、Tools 及官方 session-checkpoint-policy。实验使用 JSONL 和 Native Tool Registry。

## 宿主调用

```ts
// ctx 为已经装载插件及依赖的 Cordis Context，sessionId 为 DSH SessionId。
// 此示例假设调用方取得中断会话的写租约，尚无其他活跃 handle。
const handle = await ctx.agents.resume({ resumeSessionId: sessionId })
try {
  const before = ctx.durable.inspect(sessionId)
  if (before.interrupted) {
    const decision = await ctx.durable.continueInterrupted(sessionId, before.turn)
    if (decision.kind === 'requires-verification') {
      // 业务宿主根据工具自己的权威回执核验，然后以同一 turn 再次调用。
      // 核验器签名和结果见下表。没有可靠证据时保持待核验。
      console.log(decision.calls)
    } else if (decision.kind === 'submitted') {
      await handle.agent.whenIdle()
      await ctx.sessions.flush(handle.agent.session)
      // 按 decision.messageId 关联 user/message，再读取该 Turn 的 turn/end。
    }
  }
} finally {
  await handle.dispose()
}
```

宿主已持有该会话的 agent 时可直接调用 `ctx.durable`。调用参数中的 `expectedTurn` 应来自发起恢复的请求；重试时复用同一值。业务核验器的签名是 `(fact, signal) => Promise<'applied' | 'absent' | 'unknown'>`。输入含 Session、Turn、Step、callId、工具名及原始参数。调用方根据工具业务幂等键查询外部回执；通用插件无法从一条错误结果断定外部系统发生了什么。测试的追加式文件模拟外部服务回执。核验通过只授权汇总，后续写操作需要另一个正常工作轮次。

| 返回值或异常 | 宿主应如何解释 |
|---|---|
| `submitted` | 原生 Inbox 已接纳续接消息，返回消息 ID；该 Turn 最终结果由原生事件给出。 |
| `requires-verification` | 列出尚无可靠结论的调用。可重复只读核验。 |
| `pending-input` | Inbox 中已有用户输入或恢复的 claim，交由宿主处理原消息。 |
| `already-submitted` | 原生日志已有这个 Turn 的续接入队记录，即使回复尚未产生。 |
| `ineligible` | Turn 已变更、正常关闭，或被检查的是中断的续接轮次本身。 |
| `state-changed` | 核验期间会话新增了事件，应重新检查。 |
| 运行中或已有 maintenance、写租约冲突、持久化失败 | 异常向上传递。写入报错后重新加载并核对原生日志，再决定是否重试。 |

### 唤醒已入队的续接消息

如果进程在续接消息被领取后、首个 `step/start` 之前退出，DSH 冷启动会把它放回队首。宿主用首次投递的消息 ID 请求唤醒。插件从队列中核对来源和 ID。驱动启动后也会按顺序处理后面的普通输入。宿主应在整个处理期间保持插件挂载。

```ts
const result = await ctx.durable.wakeQueuedContinuation(sessionId, originalMessageId)
if (result === 'wake-requested') {
  await handle.agent.whenIdle()
  await ctx.sessions.flush(handle.agent.session)
  // 用 originalMessageId 定位 user/message，再检查所属 Turn 的 turn/end。
}
```

`not-at-head` 表示当前队首与该续接消息不符，消息已完成时也会返回此值。`pending-steering` 表示尚有 next-step 输入，`state-changed` 表示等待持久化期间发生了并发编辑。这三种返回值都保留当时的排队内容。实现会在原生 Inbox 日志中留下控制标记。故障窗口和三组实测结果见 [A6 唤醒实验](docs/inbox-wake.md)。

### 重启后查明上一次续接的结果

取得 `agents.resume()` 返回的 handle 后读取 `ctx.durable.inspect(sessionId).latestContinuation`。即使调用方在收到提交回执前退出，也可以从此处找回最近一次续接的 `messageId` 和原 `interruptedTurn`。查询只读取原生事件投影。

| `status` | 宿主处理 |
|---|---|
| 无记录（`latestContinuation === null`） | 若原业务 Turn 中断，按上面的核验流程首次提交。 |
| `queued` | 核对原业务 Turn 和消息 ID。队首是目标且允许执行后续 FIFO 输入时，调用 `wakeQueuedContinuation`。 |
| `claimed`、`step-started`、`admitted` | 当前读取的是尚未收尾的执行，等待或观察所属 Turn。 |
| `completed` | 原 ID 已进入历史且所属 Turn 正常完成。可通过 `assistantMessageSeq` 查阅该 Turn 已记录的最后一条助手消息。 |
| `needs-review` | 核对 `stepStartSeq`、`userMessageSeq`、`assistantMessageSeq` 和 `endReason`。有回答记录时先读取原内容，保留业务方对下一次模型请求的决定权。 |
| `discarded` | 原输入被取消或替换，遵循该操作。 |

三个 Step 内故障点、旧版检查点回放和修复细节见 [A8 续接状态实验](docs/continuation-status.md)。

## 工程内容

| 路径 | 内容 |
|---|---|
| `src/` | 插件服务、原生事件投影、工具守卫、业务核验契约 |
| `cordis.patch.yml`、`locale/`、`icon.svg` | DSH bundle 注册和显示资源 |
| `tests/` | 已发布 API 类型探针、真实子进程崩溃、对照组、打包安装测试 |
| `results/` | 捕获的完整 SessionEvent JSON、运行环境、测试输出和打包核对 |
| `docs/` | 版本基线、Pi 对照、工具执行生命周期、A/B 证据及上游接口草案 |
