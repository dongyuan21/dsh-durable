import { z } from 'zod';
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';
declare const tool: z.ZodObject<{
    step: z.ZodNumber;
    callId: z.ZodString;
    name: z.ZodString;
    arguments: z.ZodString;
    outcome: z.ZodEnum<{
        error: "error";
        requested: "requested";
        started: "started";
        unknown: "unknown";
        "not-started": "not-started";
        recorded: "recorded";
    }>;
}, z.core.$strip>;
export type CallFact = z.infer<typeof tool>;
export type CheckedCall = {
    step: number;
    callId: string;
    outcome: 'applied' | 'absent';
};
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'dsh-durable': {
            kind: 'dsh-durable';
            interruptedTurn: number;
            verified: CheckedCall[];
        };
    }
}
declare const state: z.ZodObject<{
    turn: z.ZodNumber;
    interrupted: z.ZodBoolean;
    inContinuation: z.ZodBoolean;
    lastSubmitted: z.ZodNumber;
    calls: z.ZodArray<z.ZodObject<{
        step: z.ZodNumber;
        callId: z.ZodString;
        name: z.ZodString;
        arguments: z.ZodString;
        outcome: z.ZodEnum<{
            error: "error";
            requested: "requested";
            started: "started";
            unknown: "unknown";
            "not-started": "not-started";
            recorded: "recorded";
        }>;
    }, z.core.$strip>>;
    latestContinuation: z.ZodNullable<z.ZodObject<{
        messageId: z.ZodString;
        interruptedTurn: z.ZodNumber;
        status: z.ZodEnum<{
            queued: "queued";
            claimed: "claimed";
            "step-started": "step-started";
            admitted: "admitted";
            completed: "completed";
            "needs-review": "needs-review";
            discarded: "discarded";
        }>;
        queue: z.ZodNullable<z.ZodObject<{
            target: z.ZodEnum<{
                "next-turn": "next-turn";
                "next-step": "next-step";
            }>;
            index: z.ZodNumber;
        }, z.core.$strip>>;
        turn: z.ZodNullable<z.ZodNumber>;
        stepStartSeq: z.ZodNullable<z.ZodNumber>;
        userMessageSeq: z.ZodNullable<z.ZodNumber>;
        assistantMessageSeq: z.ZodNullable<z.ZodNumber>;
        endReason: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>>;
}, z.core.$strip>;
export type RecoveryState = z.infer<typeof state>;
export declare const recoveryProjection: ProjectionDefinition<'dsh-durable.recovery', RecoveryState>;
export {};
