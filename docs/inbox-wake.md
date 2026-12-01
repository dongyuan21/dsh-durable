# A6 · 二次崩溃后的 Inbox 唤醒

DSH `0.2.3-alpha.3` 会把已领取、尚未进入首个 Step 的续接消息放回队首。单独执行 `agents.resume()`、空的 `runMaintenance()` 和 `whenIdle()` 后，实测模型请求数为 0。再次对同一条待处理消息调用 `followup()` 会触发重复 ID 检查，Session 序号保持原值。

## 如何用公开接口交付原消息

宿主调用 `ctx.durable.wakeQueuedContinuation(sessionId, originalMessageId)`。插件在 `runMaintenance()` 中检查队首的 ID 和来源，遇到待处理的 next-step 输入就停下。它等待原生 `sessions.flush()`，再核对 Session 序号，最后通过 `followup()` 在队尾插入一个内容为空的 `dsh-durable-wake` 控制标记。标记带有目标消息 ID。

DSH 唤醒后，先领取队首原消息。插件的 `agent/pre-step` 监听器在模型请求前移除队尾标记。若进程已在这个窗口内退出，下一次 `agent/created` 在恢复时清理残余标记，原消息仍可由宿主显式唤醒。所有插入、领取、移除和消息消费都有原生 SessionEvent。普通队列只由 DSH 持有。

标记会被其他 Inbox 监听器看到。如果部署要求日志中完全没有附加消息，可以等待真实用户输入触发普通唤醒。若还要求无需新输入即可唤醒，建议上游提供带队首身份检查的原生入口，见文末。

## 实际故障与观测

每一行使用独立 JSONL 目录、真实 AgentLoop 与独立文件模拟外部回执。模型由确定性适配器驱动。Turn 1 的写工具写入并刷新回执后，父进程第一次发送 SIGKILL。另一进程通过业务回执核验该调用并提交文本续接；Turn 2 刚领取续接消息，两条普通输入已排在队中，父进程第二次发送 SIGKILL。各次强杀均等待子进程真实退出。

| 路径 | 原续接消息 | 排在后面的消息 | 标记进入模型请求 | 外部写入 |
|---|---|---|---:|---:|
| [显式唤醒](../results/A6-plugin-wake.json) | Turn 3 完成 | Turn 4、5 完成 | 0 | 1 |
| [唤醒中第三次强杀](../results/A6-third-crash.json) | Turn 3 在 Step 前中断，Turn 4 完成 | Turn 5、6 完成 | 0 | 1 |
| [追加真实用户输入](../results/A6-real-input.json) | Turn 3 完成 | 原两条在 Turn 4、5 完成，新输入在 Turn 6 完成 | 本路径未生成标记 | 1 |

第三次强杀位于真实插件唤醒路径中。观察器先于插件的 pre-step 清理运行，确认领取和标记已刷入 JSONL，再通知父进程终止子进程。下次恢复会清理该标记。三条路径都逐项比较原 ID、来源、核验结果、内容及后续队列顺序。每个原 ID 仅产生一条 `user/message`。模型在续接 Turn 再次请求同一个写工具，工具守卫拒绝执行，实验从外部文件独立核对回执条数。

JSON 中的 `snapshots` 保存各次强杀后的磁盘事件，`restored` 保存最终唤醒前的三个消息 ID，`beforeWake` 和 `final` 可对比执行前后的原生日志。`modelMessageIds` 记录适配器实际收到的历史消息 ID，因此同一条已消费消息也可能出现在后续请求历史中。`ends` 给出唤醒后每个 Turn 的结束原因。

## 竞争、取消与适用范围

- 错误 ID、其他来源占据队首、已有 next-step 输入时，插件保留队列。等待 flush 时另一个来源调整队首，插件返回 `state-changed`。第二个同时请求维护区的调用遵循原生互斥语义。
- 如果另一监听器在标记入队时取消目标，空标记独自被领取时，测试观察到一个无 Step 的已完成 Turn、零个模型请求。即使系统注册了必选 runtime context，结果也相同。若同时到达真实 steering，或另一个 pre-step 插件接纳真实输入，该输入和运行上下文仍能正常进入模型。
- `wake-requested` 表示已请求调度。DSH 会按正常规则继续处理其余 FIFO 输入，工具守卫只保护续接 Turn。完成判据是原消息进入 `user/message` 后，对应的 `turn/end` 为 `completed`。
- 结果覆盖 Linux、JSONL、单写入租约、检查点策略、插件持续挂载和确定性适配器。未经本插件清理的标记在卸载插件后的 profile 中仍可作为普通 Inbox 输入。部署应在待处理标记消失、相关 Turn 完成后再卸载。业务工具的一般性 exactly-once 和原 Step 的跨进程恢复均超出本实验。

## 上游最小接口建议

建议在原生 Agent 上增加 `wakePending(expectedHeadId)`。由 driver 在自己的调度边界检查当前队首、运行状态及待处理 steering，并返回接受、忙碌或队列已变。这样可在没有新增输入事件的情况下领取既有消息，跨进程仍从 Inbox 判断待处理状态。原 Turn/Step 原地恢复需要独立的[恢复决策扩展](recovery-extension.md)。

[固定版本的 Agent 契约](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent/src/runtime-types.ts) · [AgentLoop 唤醒与领取](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent-loop/src/agent.ts) · [Inbox 投影与恢复](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent-loop/src/inbox.ts)
