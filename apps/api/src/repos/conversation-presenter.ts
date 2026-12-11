import {
  assertNever,
  CitationSnapshotSchema,
  parseTurnConflictDetail,
  type CitationSnapshot,
  type ConversationDetail,
  type ConversationSummary,
  type ConversationTurn,
  type TurnResponseStatus,
} from "@rag/shared";
import { AppHttpError } from "../http/errors.js";
import type { conversations, messages } from "../db/domain-schema.js";

type ConversationRow = typeof conversations.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

export function mapConversationSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function turnStatusFromAssistant(assistant: MessageRow): TurnResponseStatus {
  if (assistant.answerStatus === null) {
    return "running";
  }
  switch (assistant.answerStatus) {
    case "answered":
      return "answered";
    case "abstained":
      return "abstained";
    case "conflict_flagged":
      return "conflict_flagged";
    case "interrupted":
      return "interrupted";
    default:
      return assertNever(assistant.answerStatus);
  }
}

function parseCitationSnapshots(raw: unknown): CitationSnapshot[] {
  if (raw === null || raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new AppHttpError(500, "INTERNAL_ERROR", "Invalid stored citations");
  }
  const parsed: ReturnType<typeof CitationSnapshotSchema.parse>[] = [];
  for (const entry of raw) {
    const result = CitationSnapshotSchema.safeParse(entry);
    if (!result.success) {
      throw new AppHttpError(500, "INTERNAL_ERROR", "Invalid stored citations");
    }
    parsed.push(result.data);
  }
  return parsed;
}

export function mapTurnFromRows(user: MessageRow, assistant: MessageRow): ConversationTurn {
  if (!user.clientTurnKey || !assistant.clientTurnKey || !assistant.attemptId) {
    throw new AppHttpError(500, "INTERNAL_ERROR", "Invalid turn rows");
  }
  const status = turnStatusFromAssistant(assistant);
  let answer: ConversationTurn["answer"] = null;
  if (status !== "running" && status !== "interrupted") {
    answer = {
      content: assistant.content,
      answerStatus: status,
      citations: parseCitationSnapshots(assistant.citations),
    };
  }
  const turn: ConversationTurn = {
    clientTurnKey: user.clientTurnKey,
    attemptId: assistant.attemptId,
    status,
    question: user.content,
    answer,
  };
  if (status === "conflict_flagged" && answer) {
    const conflict = parseTurnConflictDetail({
      content: answer.content,
      citations: answer.citations,
    });
    if (conflict) {
      turn.conflictPair = conflict;
    }
  }
  return turn;
}

export function buildConversationDetail(
  conversation: ConversationRow,
  turnRows: ConversationTurn[],
): ConversationDetail {
  return {
    ...mapConversationSummary(conversation),
    turns: turnRows,
  };
}