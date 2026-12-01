# Recovery Extension API 提案（未提交）

## 需要上游决定的能力

DSH 在持有写租约后，调用 `interruptedTurnClosers` 将原 Step 和 Turn 永久收尾，再发布 agent。原型可以依靠现有公开接口安全新开 Turn。若产品要求“保留原 Turn 编号，并从最后一个可验证边界继续”，需要 Loop 在这个时间窗口内接收恢复决策，并由原生 driver 重建合法的执行状态。单纯增加一条“已恢复”的通知无法实现这一点。

## 最小契约草案

以下是设计示意，名称均为提案，不是 DSH 现有接口。建议仅在原生默认策略能够识别的中断尾部调用一次可等待的决策 Hook。输入是不可变日志前缀、写租约下的尾部版本、会话身份、最后一个有凭据支持的阶段和可取消信号。扩展只返回决策。

```ts
type RecoveryDecision =
  | { kind: 'use-default' }
  | { kind: 'continue-turn'; expectedTailSeq: number;
      from: 'after-durable-step' | 'retry-recorded-request' }
  | { kind: 'await-reconciliation'; expectedTailSeq: number; callIds: readonly string[] }
```

| 原生所有者 | 应负责的行为 |
|---|---|
| AgentLoop 的 resume | 在默认收尾前取证。无扩展保留现有行为；只有一个策略能接管同一快照，冲突返回可诊断结果。 |
| SessionPersistence | 在现有写租约中执行尾序号检查和决策持久化。崩溃重开复用同一决策身份，防止重复接管。 |
| 原生 Step driver | 已结束的步骤只读重放；若恢复同一未结束请求，在原 Turn/Step 上分配新的 attempt。下一个 Step 从已提交位置开始，不能重复打开已结束的 Step。 |
| Tool Pipeline | 标识 Turn、Step、callId 及业务幂等键。复用已记录的结果；缺失结果先分类，可选只读核验。对不明写操作返回待核验并保持停驻。 |
| 扩展插件 | 声明适用的工具语义、提供只读核验器、建议执行决策。原始 SessionEvent 和执行游标由 DSH 写入。 |

**第一版范围。** 建议从“同一 Turn、已落盘的 Step 边界”起步；正在流式生成的 token、任意 JS 栈、本地函数中间变量、尚未提交的并行子调用都超出这个边界。恢复原请求只能是有新 attempt 身份的重试；对外部计费或副作用需要另有证明。若保持待核验状态，应释放可释放的资源，并在重新取得写租约后再次检查相同的尾序号。

## 上游验收

1. 同一会话双宿主竞争接管时，最多一个写者完成决策提交；旧租约和旧尾序号均失败。
2. 在决策写入前后、原 Step 完成后、后继请求派发前分别强杀。重开后同一决策只生效一次；历史事件前缀逐项一致。
3. 针对相同 Turn 的已完成 Step、未知工具结果、未开始工具和乱序并行结果分别构造样例。已完成子调用不得再次派发；未知工具不得按普通失败自动重试。
4. 用本工程 B 对照比较默认策略与 opt-in 恢复策略。默认恢复仍得到 interrupted 加新 Turn；启用策略的可恢复边界产生原 Turn 下的合法后继 Step 或同 Step 下的新 attempt。
5. 验证插件缺席、策略撤销、核验超时、策略抛错、连续崩溃次数达到上限等情况。允许保守收尾或显式停驻；回退决策需可审计。
