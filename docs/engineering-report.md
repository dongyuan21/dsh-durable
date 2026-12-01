# DSH Native Durable Execution 工程验证报告

**工程** `dsh-durable`　 **验证日期** 2026-12-01　 **结论适用版本** DSH `0.2.3-alpha.3`

**实验 A 成立。** 原生 AgentLoop 恢复同一个 Session，插件可以在核验外部结果后接入一个新 Turn。验证用工具实际写入一次，进程在记录结果前被杀。恢复时插件先阻止续接；读取外部回执确认已执行后，新 Turn 只做文本处理。模型在另一个测试中主动要求调用工具，DSH 的工具守卫阻止了工具体运行。

**实验 B 给出了版本限定的否定结果。** 原生 `agents.resume()` 持写租约读取日志，先写入中断收尾事件，随后才调用公开 `setup` 并发布 `agent/created`。插件拿到 agent 时旧 Step 和 Turn 都已关闭。在 Turn 1 / Step 2 强杀后，恢复态的 `steer()` 实际进入 Turn 2 / Step 1。活进程对照中，请求重试仍在 Turn 1 / Step 1，随后 steering 能进入 Turn 1 / Step 2。

**交付范围。** 独立 Cordis 插件、锁定依赖、21 个实验和回归用例、JSONL 持久化后读出的原始事件及上游扩展草案均随源码提供。宿主可核验未知工具结果、按原消息 ID 唤醒队首续接，也可在重启后读出最近一次续接的消费及结束状态。若崩溃发生在续接 Step 内，插件保留已有回答和中断证据，由宿主核对。此时重新请求原 Turn 或该续接 Turn 都不会重发模型请求。

## 基线与证据来源

| 对象 | 实际版本或提交 | 用途 |
|---|---|---|
| deepseek-ai/deepseek-harness | `841f76d3c51966375ebed9b25512ebce4ac02079`，默认分支 HEAD 与 `dsh-v0.2.3-alpha.3` 相同 | 官方源码、声明、发布说明及检查点测试 |
| npm @deepseek-ai/dsh | `alpha=0.2.3-alpha.3`，`latest=next=0.2.2-rc.5` | 明确 alpha 与默认安装版本的区别；本次只测试 alpha |
| dongyuan21/pi-fork | `55a08f5d8163dcf0ba2a2b1c238182c51708d079` | 对照 durable task、恢复条件和外部副作用 |
| dongyuan21/pi-agent-note | `5f4abd34d3d4d756e016b78bfbfe90d97cd9c7cf` | 对照 Pi Agent Loop、Tools、Event、Session 笔记 |
| 云端工具链 | Node 24.22.3，npm 11.19.1，TypeScript 5.9.3，Cordis 4.2.0-alpha.2 | 独立目录、npm 锁文件；运行时通过正式包名导入 |

编码前已在空 Cordis Context 中加载实际发布的 LLM、SessionStore、SessionProjection、SystemPrompt、Tools、NativeToolRegistry、AgentRegistry、AgentLoop、JSONL 和检查点插件，确认 `agents.resume`、`sessionPersistence.open`、`tools.execute` 和 `sessions.flush` 存在。DSH 和 Pi 用独立本地副本只读查阅。运行时代码、类型检查和实验依赖均使用发布包；模型适配器和带回执的工具是测试夹具。原对话指定的五类测试场景均有记录。

[DSH 发布页](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.3) · [原项目对齐记录](https://chatgpt.com/share/6b0e951e-be00-83e8-b1d2-86f00f131be1)

## 从两份 Pi 资料提取了什么

| 来源 | 查明的机制 | 对本插件的影响 |
|---|---|---|
| pi-fork 的 `packages/durable` README、scheduler、generation、tool | 调度器重开持久任务，generation 拥有工具子任务；阶段决策进入存储，允许重放的工具显式声明 `replay: "safe"`，有重启次数上限。 | 检查 DSH 是否有等价的阶段状态和重入所有者。DSH 的 Session 写入屏障足以恢复历史；测试版本的 Loop 仍用进程内 phase 驱动下一步。 |
| pi-fork 中的嵌套调用与外部写入 | 调用方可按子调用 key 找回已提交结果；写外部服务前持久化业务幂等键。运行时重放安全仍取决于目的系统。 | 用独立回执核验未知结果；callId 用于定位原始调用，业务系统须自行保证幂等。 |
| pi-agent-note TypeScript 第 3、5 章 | 笔记中的 Pi Turn 包含一次模型调用及其工具批次；描述了 steering、follow-up，以及特定版本的整批串行判定。 | 测试使用 DSH 自身的 Turn/Step 编号和批调度逻辑。单用 Pi 的术语会把 DSH 的“新 Step”误判为“新 Turn”。 |
| pi-agent-note TypeScript 第 7、10 章 | 区分发布观察与可等待的扩展回调；Session 树重建上下文，沿历史节点投影消息。 | 比较 DSH 的原生投影、检查点与可改变控制流的 Hook，通过前缀比较证明旧历史保留。 |

[Pi Durable README](https://github.com/dongyuan21/pi-fork/blob/55a08f5d8163dcf0ba2a2b1c238182c51708d079/packages/durable/README.md) · [调度器](https://github.com/dongyuan21/pi-fork/blob/55a08f5d8163dcf0ba2a2b1c238182c51708d079/packages/durable/src/harness/scheduler.ts) · [恢复测试](https://github.com/dongyuan21/pi-fork/blob/55a08f5d8163dcf0ba2a2b1c238182c51708d079/packages/durable/test/harness-tasks-recovery.test.ts) · [Pi 研究笔记](https://github.com/dongyuan21/pi-agent-note/tree/5f4abd34d3d4d756e016b78bfbfe90d97cd9c7cf/pi-agent/pi_source_dive/typescript)

## DSH 工具调用与崩溃窗口

1. 模型请求前，Loop 记录已接纳的输入和请求头。检查点策略在 `agent/pre-step` 刷新前序事件，在 `llm/stream` 开始下游适配器前刷新当前 Session。模型已经收到了请求，也可能产生计费，但本机尚未得到可提交的 Assistant 消息。
2. 模型答复作为 `assistant/message` 写入。Loop 从内容提取工具调用块，并将调用列表、Turn/Step、signal、并行上限和本步工具快照传入 `ctx.tools.execute()`。
3. 批调度器在 prepare 前逐项记录 `tool/call`。只有工具的并发判定明确返回 true 才能进入有界并行池；独占调用构成屏障。prepare 处理查找、参数、审批和工具守卫。通过后才进入 `tools/execute` 包装和工具体。官方策略在顶层工具体执行前刷新已记录的意图；嵌套调用沿用外层屏障。
4. 工具体可能乱序完成。调度器按模型声明顺序提交连续可结算的结果，写 `tool/result` 并用序号关联调用。先返回的后续工具可能只在进程内留下结果。下一步的屏障才会确保此前的一批结果已持久化。实验 A3 特意保留了这个窗口。
5. 冷启动的 `ToolCallRecovery` 从已持久化事件配对 Assistant 请求、`tool/call` 和 `tool/result`。已记录调用但缺结果会得到 `TOOL_OUTCOME_UNKNOWN`；请求已出现但没有已记录的调用会得到 `TOOL_NOT_STARTED`。已提交的正常结果保留。然后关闭尚未结束的 Step 和 Turn。外部服务的成功和本地结果的持久化之间没有跨系统事务。

[Loop 进入 tools.execute](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent-loop/src/agent.ts#L548-L586) · [批调度](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/tools/src/batch.ts#L126-L232) · [执行管线](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/tools/src/pipeline.ts) · [检查点策略](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/session/session-checkpoint-policy/src/index.ts) · [恢复配对与收尾](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/session/src/repair.ts)

## 插件设计

`ctx.agents.resume()` 由调用方取得原生 Session 的写所有权；`ctx.durable.inspect()` 从 `sessionProjections` 获取只读派生状态。当前 Turn、请求过的工具、已保存结果、续接消息来源都从原生 SessionEvent 折叠得到。投影无需单独数据库。

`continueInterrupted(sessionId, expectedTurn, verify?)` 利用原生 maintenance 串行化同一个 agent 的提交。它只接受最后一个已中断的普通 Turn。Inbox 有旧工作时保留其顺序；已有续接入队记录时不重复投递。对已执行但缺少结果、报错或状态不完整的工具，核验器按调用查询外部系统。每一个核验结果都必须确定，未知、核验抛错或状态发生变化时停止提交。

续接使用原生 `followup()`。带来源标记的消息进入 `agent/inbox/spliced`，并在新 Turn 产生 `user/message`。消息保存来源 Turn 及逐项核验结果，投影可以在进程重启后重建去重依据。投递前后分别等待 `sessions.flush()`。Turn 活跃期间，插件的 `tools.guard()` 阻止模型驱动的工具执行。这里选择了保守的文本续接策略；自动重跑某一类写工具不属于此原型。

## 实验与断言

测试在指定故障点通过父子进程 IPC 握手。父进程发送 SIGKILL，等待真实退出信号，先以只读句柄读取磁盘，再调用生产 `agents.resume()`。测试将恢复后的前缀与崩溃日志逐项比较，并从独立测试回执读取外部副作用次数。完整 JSON 保存 `raw`、`resumed`、`final` 等快照，包含原生 seq、Turn、Step 和工具调用 ID。

| 用例 | 注入或对照 | 实测 |
|---|---|---|
| A1 模型请求中断 | 已进入适配器、尚无答复时杀进程 | 原 Session 新开 Turn 2。模型主动请求工具被 `DURABLE_REVIEW_ONLY` 拒绝，工具体进入 0 次。重复调用及再次冷加载都未重新提交。插件卸载后服务退出。 |
| A2 工具中断 | Turn 1 / Step 1 已完成，Step 2 的外部写入成功，尚无工具结果 | 一条真实回执对应一个 unknown；无核验时恢复模型请求 0 次。核验后 Turn 2 / Step 1 完成，外部写入总数保持 1。 |
| A3 并行崩溃 | 并行池内第一项悬挂，第二项已完成外部写入并返回，随后一项独占工具尚未启动 | 两项都被修复为 unknown，第三项为 not-started。只核实其中一项时，仍暂停。 |
| A4 并行异常 | 一个工具先写外部系统后抛错，另一个成功；下一次模型请求时杀进程 | 磁盘保留一个报错和一个成功结果；已报错的调用仍需核验。 |
| A5 Inbox 恢复 | 模型请求中断时另有已落盘的下一轮输入 | 原消息 ID 保留且继续排队，插件没有插入恢复消息。 |
| A6 二次崩溃 | 恢复消息已经入队并在新轮次领取，尚未出现新 step/start 时再杀进程 | 第二次恢复将原始 claim 放回 Inbox；一条恢复消息待处理。重复请求原 Turn 得到 already-submitted。 |
| A6 唤醒补验 | 对已回队首的续接消息显式唤醒，并在控制标记落盘后追加一次强杀 | 两次强杀后原消息在 Turn 3 完成，三次强杀后在 Turn 4 完成。两条排队消息按原顺序各执行一次，写工具回执总数均为 1。[方法与证据](inbox-wake.md) |
| A7 竞争 | 核验未结束时并发恢复，另一个来源写入 Inbox | 另一恢复请求因维护区占用被拒；初始请求发现 seq 变化，返回 state-changed。原用户输入保留。 |
| A8 续接 Step 内中断 | 分别在输入提交前、适配器接到请求后、回答已写入但 Turn 尚未关闭时强杀 | 恢复后分别读到零条消息记录、仅有输入、已有输入和回答。三种情况下均为 needs-review，重试产生 0 个模型请求。[实验记录](continuation-status.md) |
| B 冷恢复 | 原 Turn 1 / Step 2 工具中断；在 setup 和 agent/created 时取证，然后 idle steer | setup 时已无 open Turn。冷启动本身发起 0 个模型请求。steer 实际进入 Turn 2 / Step 1。 |
| B 活进程对照 | 首次模型请求失败，公开 request-error 返回 retry，随后在运行中 steer | 三次模型请求，只有两个 step/start（1/1、1/2）；重试确实复用 1/1。 |

**决定实验 B 的事件。** `results/B-steer.json` 中，seq 12 是 Turn 1 的 Step 2 开始，seq 14 是工具调用。恢复追加 seq 15 的未知结果、seq 16 的 Step 结束、seq 17 的 interrupted Turn 结束和 seq 18 的 end-seed。随后新的 turn/start 在 seq 20，step/start 在 seq 22。整个过程中 Step 1 已有的正常工具结果（seq 10）只出现一次。原生 resume 在交付 setup 前完成这组写入。已安装类型还表明 ResumeAgentOptions 没有目标 Step 或 Recovery Strategy 字段；测试对命名接口做负向类型断言，配合源码限定结论。

[原生 resume 写租约、修复与发布顺序](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent-loop/src/index.ts#L792-L835) · [Agent 公共 API 与 Hook](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent/src/runtime-types.ts) · [实验事件轨迹](../results/B-steer.json)

## 适用边界

- 宿主调用 `continueInterrupted` 才启动续接。它确认的是输入已入队；完成需关联对应的 `user/message` 和 `turn/end`。重复提交保护只覆盖该插件的恢复请求。其他调用方仍可直接使用 DSH。
- 工具检查点策略和 JSONL 后端必须从故障发生前就有效。外部回执在本次测试中用独立文件并刷新；真实业务需要自己的可查询回执或幂等接口。模型服务的计费、外部系统的 exactly-once、任意时刻的断电持久性均未验证。
- 二次崩溃可能留下待唤醒的续接消息。宿主可以按原消息 ID 调用 `wakeQueuedContinuation`。是否完成取决于该消息所属 Turn 的结束原因。唤醒采用 DSH 的普通队列调度，随后的用户 Turn 可能执行工具。实验覆盖插件持续挂载的单宿主配置。
- 验证范围为 Linux、Native Tool Registry、单写入租约、JSONL 和确定性适配器。SQLite、PTC 嵌套工具、Web 界面、多宿主生产负载及真实供应商未纳入本轮实验。安装包已由真实 Cordis Loader 加载并卸载，未更改用户的 DSH profile。
