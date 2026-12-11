/**
 * Server-sent chat turn events (Unit 04). Stable contract for API and web proxy tests.
 */
import { z } from "zod";

export const ChatProgressStageSchema = z.enum(["retrieving", "answering", "checking"]);
export type ChatProgressStage = z.infer<typeof ChatProgressStageSchema>;

export const ChatAcceptedEventSchema = z.object({
  conversationId: z.string().uuid(),
  clientTurnKey: z.string().uuid(),
  attemptId: z.string().uuid(),
});
export type ChatAcceptedEvent = z.infer<typeof ChatAcceptedEventSchema>;

export const ChatProgressEventSchema = z.object({
  stage: ChatProgressStageSchema,
  attemptId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
});
export type ChatProgressEvent = z.infer<typeof ChatProgressEventSchema>;

export const ChatDoneStatusSchema = z.enum(["answered", "abstained", "conflict_flagged"]);
export type ChatDoneStatus = z.infer<typeof ChatDoneStatusSchema>;

export const ChatDoneEventSchema = z.object({
  conversationId: z.string().uuid(),
  clientTurnKey: z.string().uuid(),
  attemptId: z.string().uuid(),
  status: ChatDoneStatusSchema,
});
export type ChatDoneEvent = z.infer<typeof ChatDoneEventSchema>;

export const ChatInterruptedEventSchema = z.object({
  conversationId: z.string().uuid(),
  clientTurnKey: z.string().uuid(),
  attemptId: z.string().uuid(),
});
export type ChatInterruptedEvent = z.infer<typeof ChatInterruptedEventSchema>;

export const AdmitTurnDuplicateResponseSchema = z.object({
  outcome: z.literal("duplicate"),
  turn: z.unknown(),
  deferred: z.literal("detail").optional(),
});
export type AdmitTurnDuplicateResponse = z.infer<typeof AdmitTurnDuplicateResponseSchema>;