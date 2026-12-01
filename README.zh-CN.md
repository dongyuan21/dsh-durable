# dsh-durable · DeepSeek Harness 会话崩溃恢复插件

[English](README.md) · 简体中文

工具已经把数据写进外部系统，进程却在保存结果前退出了。重启后，怎么知道这笔操作是否成功？**dsh-durable** 让 DeepSeek Harness（DSH）宿主先查业务回执，再在原会话中开启一个只读结果、只回复文本的新 Turn。原工具调用留在会话历史中，方便核对。

设计借鉴了 **Pi Durable**（`@earendil-works/pi-durable`）处理工具中断和重复提交的方式。插件直接使用 DSH 的会话日志、Inbox 和 Cordis 工具守卫。在已验证的版本上，DSH 会在交回会话前关闭旧 Step。

![DSH 写工具崩溃恢复实测：序号 14 派发写工具，序号 15 记录结果未知，宿主核对回执后在序号 28 完成新的 Turn。](docs/figures/tool-crash-zh.png)

这次实验中，外部系统只写入了一次。查不到回执时，插件返回 `requires-verification`；宿主用回执确认写入成功后，Turn 2 在同一会话中完成。[A2 原始事件](results/A2-tool.json)

## 安装到 DSH

验证环境为 Linux、**DSH 0.2.3-alpha.3**、Cordis 4.2.0-alpha.2 和 Node.js 24.22.3。将 GitHub 上的版本包安装到独立测试 profile：

```sh
dsh plugin --profile durable-test add https://raw.githubusercontent.com/dongyuan21/dsh-durable/main/downloads/dongyuan21-dsh-durable-0.1.2.tgz
dsh --profile durable-test --dump-config
```

配置中应出现 `@dongyuan21/dsh-durable`。由宿主调用 `ctx.durable` 发起恢复，安装后已有会话保持空闲。也可以在 DSH 启用「自定义插件索引」，在「发现」页添加[索引地址](https://raw.githubusercontent.com/dongyuan21/dsh-durable/main/market/index.json)。

## 从 Pi Durable 借鉴了什么

![Pi Durable 的持久化任务阶段、提交标识和工具重放策略，对应到 DSH 的会话事件、原 Inbox 消息 ID 和业务回执核验。](docs/figures/pi-durable-design-zh.png)

- **调用工具前先留下记录。** Pi 把工具调用作为子任务保存。本插件沿用 DSH 的检查点策略，在顶层工具体运行之前刷新原生调用事件。
- **同一笔提交沿用同一个身份。** Pi 可以按重复的 `requestId` 找回原提交。这里按原中断 Turn 去重。如果续接时再次崩溃，DSH 把未进入 Step 的消息放回队首，宿主按原消息 ID 唤醒它。
- **能否重放，取决于工具。** Pi 对声明了 `replay: "safe"` 的工具允许自动重跑。对于结果未知的 DSH 写操作，宿主先用只读核验器查询外部回执。续接 Turn 可以汇总结果，工具守卫会拦截新写操作。

Pi 的调度器可以重新进入已保存的任务阶段。DSH `0.2.3-alpha.3` 冷启动时会给旧 Step 收尾，因此这个插件使用新 Turn 续接。[Pi Durable 源码与示例](https://github.com/dongyuan21/pi-fork/tree/55a08f5d8163dcf0ba2a2b1c238182c51708d079/packages/durable) · [原 Step 恢复实验](results/B-steer.json)

## 宿主如何恢复会话

profile 需要启用原生 AgentLoop、会话持久化、会话投影、检查点策略及工具服务。如果宿主已经持有该会话的写 handle，直接复用。

```ts
const handle = await ctx.agents.resume({ resumeSessionId: sessionId })
try {
  const state = ctx.durable.inspect(sessionId)
  if (state.interrupted && !state.inContinuation) {
    const result = await ctx.durable.continueInterrupted(sessionId, state.turn)
    if (result.kind === 'requires-verification') {
      console.log(result.calls) // 根据工具的业务键查询外部回执。
    }
    if (result.kind === 'submitted') await handle.agent.whenIdle()
  }
} finally {
  await handle.dispose()
}
```

| 宿主读到的状态 | 处理方式 |
| --- | --- |
| 一笔写操作可能已经成功 | 给 `continueInterrupted` 传入第三个参数：只读核验函数。根据业务回执返回 `applied`、`absent` 或 `unknown`。仍有未知结果时保持停驻。 |
| 已经提交的续接消息回到 Inbox 队首 | 核对原消息 ID，再调用 `wakeQueuedContinuation(sessionId, messageId)`。后续普通输入也可能按排队顺序执行。 |
| 续接消息已经进入 Step | 读取 `inspect(sessionId).latestContinuation`，核对 `userMessageSeq`、`assistantMessageSeq` 和 `endReason`。即使 Turn 被标记为中断，已经写入的回答仍可读取。 |

[宿主 API、返回值和重试条件](docs/host-api.zh-CN.md)

## 强杀进程后，磁盘上留下了什么

![三个 SIGKILL 故障位置的对照：只有回答落盘后的实验保留了助手消息，三个窗口重启后的恢复操作都没有新增模型请求。](docs/figures/crash-windows-zh.png)

测试使用真实 DSH AgentLoop、JSONL 持久化、确定性模型适配器和独立的回执文件。父进程等到故障点再发送 `SIGKILL`，随后直接读取磁盘事件。21 项测试还覆盖并行工具乱序返回、写入后抛错、重复提交和并发修改 Inbox。结论限于这套测试环境和 DSH 版本。

| 原始记录 | 可以核对什么 |
| --- | --- |
| [唤醒期间第三次崩溃](results/A6-third-crash.json) | 续接消息保留原 ID，后面的两条普通输入仍按原顺序处理。 |
| [模型已收到请求时崩溃](results/A8-review-in-model.json) | 有已提交的用户输入，尚无已提交的助手消息。 |
| [回答落盘后崩溃](results/A8-review-after-answer.json) | 助手回答仍在，所属 Turn 的结束原因是中断。 |

### 复现实验

```sh
npm ci --ignore-scripts
npm test
npm run test:pack
```

使用 `DSH_EVIDENCE=runs/local npm test` 可另存本次的完整事件。打包测试会用 Cordis Loader 加载、调用并卸载实际 tarball。[工程报告](docs/engineering-report.md) · [上游恢复接口草案](docs/recovery-extension.md)
