# A8 · 续接 Step 内崩溃后的消息状态

在 DSH `0.2.3-alpha.3` 中，原生 Inbox 在 `step/start` 处结清本次领取。Loop 随后调用 `agent/request` 和 `prepareCall()`，之后才将接受的输入作为 `user/message` 追加到 Session。进程可能在这两条事件之间退出。此时重新打开 Session，队列里找不到原消息，模型历史也没有它。

## 三个故障位置

每个实验使用单独的 JSONL 目录。第一次强杀统一发生在 Turn 1 的写工具已经刷新外部回执、尚未返回结果时。新进程读取回执并提交已核验的文本续接。第二次强杀的位置如下。下表 seq 均来自附带的原生事件，适配器调用数由子进程独立报告。

| 第二次 SIGKILL 的位置 | Step 开始 seq | 原输入 seq | 助手消息 seq | 强杀前续接模型调用数 | 重启后重试新增调用数 |
|---|---:|---:|---:|---:|---:|
| [进入 agent/request，尚未提交原输入](../results/A8-review-before-message.json) | 22 | 无 | 无 | 0 | 0 |
| [模型适配器已接到请求，尚未回答](../results/A8-review-in-model.json) | 22 | 23 | 无 | 1 | 0 |
| [回答和 step/end 已刷新，尚无 turn/end](../results/A8-review-after-answer.json) | 22 | 23 | 25 | 1 | 0 |

最后一组在公开的 `agent/turn-stopping` 处停住。恢复后可按 seq 25 读到完整的夹具回答 `done`，同一个 Turn 的结束原因仍为 `interrupted`。三组都检查了磁盘前缀、空 Inbox、逐条核验的已提交消息、修复事件和唯一一条外部写回执。模型适配器、工具和回执文件是受控夹具。一般情况下，单凭已记录的输入或请求头无法推断供应商是否已接单、计费或出过回答。

## 修复了什么

原型从 `user/message` 开始识别“这是续接 Turn”。在第一个窗口对旧版本显式请求恢复 Turn 2，实际返回 `submitted`，额外发起了 1 个模型请求。本版本从原生 `agent/inbox/spliced` 的领取记录开始识别所属 Turn。它只跟踪最新续接的 ID 和当前队列位置，依次关联第一条 `step/start`、同 ID 的 `user/message`、该 Turn 最后一条已追加的 `assistant/message` 及 `turn/end`。队列的插入、移动、取消和重新领取均通过原生事件重建。

三组测试在冷启动上分别对原 Turn 重试、对续接 Turn 重试、按原 ID 请求唤醒，依次得到 `already-submitted`、`ineligible`、`not-at-head`。操作前后的 Session 序号相同。再次关闭并打开 handle 后结论相同；随后主动发送普通用户输入也不会改变历史续接的结束原因或回答位置。投影版本已更新为 2。回归用例用原生注册表恢复旧版格式检查点，确认从事件 0 回放能重建相同状态。持久日志保持原格式。

## 宿主如何判读

读取 `ctx.durable.inspect(sessionId).latestContinuation`。本次三个故障的状态均为 `needs-review`，所属 Turn 均为 2，`endReason` 均为 `interrupted`。用下列字段区分实际进度。

- `stepStartSeq` 证明本次领取进入了 Step。
- `userMessageSeq` 证明原 ID 进入了模型历史。该值为空时可回查 Inbox 入队事件中的原始输入和核验凭据。
- `assistantMessageSeq` 指向本次 Turn 已记录的最后一条助手消息。是否为完整回答要读取内容、工具调用和中断标志。
- `completed` 同时要求原输入被接纳，且它所属的 Turn 以 `completed` 收尾。对照用例用公开 pre-step 过滤了原消息，导致原生 Turn 空转完成，插件正确保留 `needs-review`。

此查询只保留最近一次续接。历史请求仍可从原生 Session 日志审计。若故障发生在首个 Step 之前，原生恢复会把消息放回 Inbox，按 [A6](inbox-wake.md) 的队首唤醒流程处理。本实验使用普通单写者会话，未验证 DSH 会话分叉或历史重写后的业务语义。

[固定版本 Step 提交顺序](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent-loop/src/agent.ts#L421-L478) · [原生 Inbox 领取结清](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/core/agent-loop/src/inbox.ts#L91-L107)
