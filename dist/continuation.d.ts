import { z } from 'zod';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
export declare const continuationSchema: z.ZodObject<{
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
}, z.core.$strip>;
export type Continuation = z.infer<typeof continuationSchema>;
export declare function foldContinuation(current: Continuation | null, turn: number, event: SessionEvent): Continuation | null;
