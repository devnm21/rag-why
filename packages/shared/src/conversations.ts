/**
 * Conversation HTTP contracts and repository admission inputs.
 *
 * Mounted routes (API): list/create/get/patch/delete under `/api/conversations`.
 * Send, retry, cancel, and finalize are repository-only until the next slice adds HTTP.
 * Retry replaces only the latest interrupted turn. It keeps the stored question and does not insert another prompt.
 * Per-turn `scopeDocumentIds` is validated on admission/retry then discarded (not stored).
 * Response turn status `running` is derived when assistant `answer_status` is null and the deadline is still open.
 * `interrupted` is server-owned. A model draft is not a saved answer.
 */
import { z } from "zod";
import { CitationSnapshotSchema } from "./schemas.js";
import { TurnConflictDetailSchema } from "./conflict-detail.js";

export const CONVERSATION_TITLE_MAX_LENGTH = 120;
export const CONVERSATION_LIST_LIMIT = 50;

export const ConversationSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export const ConversationListResponseSchema = z.object({
  conversations: z.array(ConversationSummarySchema),
  truncated: z.boolean(),
});
export type ConversationListResponse = z.infer<typeof ConversationListResponseSchema>;

export const CreateConversationBodySchema = z.object({
  title: z.string().trim().optional(),
});
export type CreateConversationBody = z.infer<typeof CreateConversationBodySchema>;

export const PatchConversationBodySchema = z.object({
  title: z.string().trim().min(1).max(CONVERSATION_TITLE_MAX_LENGTH),
});
export type PatchConversationBody = z.infer<typeof PatchConversationBodySchema>;

export const ConversationMutationResponseSchema = z.object({
  conversation: ConversationSummarySchema,
});
export type ConversationMutationResponse = z.infer<typeof ConversationMutationResponseSchema>;

export const TurnResponseStatusSchema = z.enum([
  "running",
  "answered",
  "abstained",
  "conflict_flagged",
  "interrupted",
]);
export type TurnResponseStatus = z.infer<typeof TurnResponseStatusSchema>;

export const SavedAnswerStatusSchema = z.enum(["answered", "abstained", "conflict_flagged"]);
export type SavedAnswerStatus = z.infer<typeof SavedAnswerStatusSchema>;

const TurnAnswerSchema = z.object({
  content: z.string(),
  answerStatus: SavedAnswerStatusSchema,
  citations: z.array(CitationSnapshotSchema),
});

export const ConversationTurnSchema = z.object({
  clientTurnKey: z.string().uuid(),
  attemptId: z.string().uuid(),
  status: TurnResponseStatusSchema,
  question: z.string(),
  answer: TurnAnswerSchema.nullable(),
  conflictPair: TurnConflictDetailSchema.optional(),
});
export type ConversationTurn = z.infer<typeof ConversationTurnSchema>;

export const ConversationDetailSchema = ConversationSummarySchema.extend({
  turns: z.array(ConversationTurnSchema),
});
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;

export const ConversationDetailResponseSchema = z.object({
  conversation: ConversationDetailSchema,
});
export type ConversationDetailResponse = z.infer<typeof ConversationDetailResponseSchema>;

/** Validates scope for admission/retry; dedupes UUIDs in first-seen order (max 20 unique). */
export const ScopedTurnDocumentIdsSchema = z
  .array(z.string().uuid())
  .superRefine((ids, ctx) => {
    const seen = new Set<string>();
    for (const id of ids) {
      seen.add(id);
    }
    if (seen.size === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "scopeDocumentIds must not be empty" });
    }
    if (seen.size > 20) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "scopeDocumentIds must have at most 20 unique ids",
      });
    }
  })
  .transform((ids) => {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }
    return deduped;
  });

export const AdmitTurnInputSchema = z.object({
  clientTurnKey: z.string().uuid(),
  question: z.string().trim().min(1).max(4000),
  scopeDocumentIds: ScopedTurnDocumentIdsSchema,
});
export type AdmitTurnInput = z.infer<typeof AdmitTurnInputSchema>;

export const RetryTurnInputSchema = z.object({
  clientTurnKey: z.string().uuid(),
  scopeDocumentIds: ScopedTurnDocumentIdsSchema,
});
export type RetryTurnInput = z.infer<typeof RetryTurnInputSchema>;

function refineFinalizeCitations(
  val: { answerStatus: SavedAnswerStatus; citations: z.infer<typeof CitationSnapshotSchema>[] },
  ctx: z.RefinementCtx,
): void {
  const markers = val.citations.map((c) => c.marker);
  const uniqueMarkers = new Set(markers);
  if (uniqueMarkers.size !== markers.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "citation markers must be unique", path: ["citations"] });
  }
  if (val.answerStatus === "abstained") {
    if (val.citations.length !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "abstained outcomes require empty citations",
        path: ["citations"],
      });
    }
    return;
  }
  if (val.citations.length < 1 || val.citations.length > 8) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "answered and conflict_flagged outcomes require 1 to 8 citations",
      path: ["citations"],
    });
  }
}

export const FinalizeAttemptOutcomeSchema = z
  .object({
    answerStatus: SavedAnswerStatusSchema,
    content: z.string().trim().min(1).max(20000),
    citations: z.array(CitationSnapshotSchema),
  })
  .superRefine(refineFinalizeCitations);
export type FinalizeAttemptOutcome = z.infer<typeof FinalizeAttemptOutcomeSchema>;