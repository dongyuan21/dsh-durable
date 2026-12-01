// Compile-time probes against the installed package declarations. New API in a
// future release makes an unused @ts-expect-error fail the contract check.
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ResumeAgentOptions } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from 'dsh-durable'
export function check(ctx: Context, agent: Agent, id: SessionId) {
  const resume: ResumeAgentOptions = { resumeSessionId: id }
  void ctx.agents.resume(resume)
  void ctx.durable.continueInterrupted(id, 1)
  // @ts-expect-error no historical position on the native resume contract
  const byStep: ResumeAgentOptions = { resumeSessionId: id, step: 2 }
  // @ts-expect-error no repair strategy on the native resume contract
  const strategy: ResumeAgentOptions = { resumeSessionId: id, recoveryStrategy: 'continue' }
  // @ts-expect-error no Agent method by this spelling
  agent.resumeStep(1, 2)
  void [byStep, strategy]
}
