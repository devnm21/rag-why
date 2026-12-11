import type {
  CitationSnapshot,
  ConversationDetail,
  ConversationTurn,
} from "@rag/shared";
import type { ProgressStage } from "./sse";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isConversationId(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && UUID_PATTERN.test(value);
}

export type ChatTurnPhase =
  | "sending"
  | "in-progress"
  | "saved"
  | "interrupted"
  | "couldnt-check"
  | "running";

export type TurnAnswerView = {
  content: string;
  answerStatus: "answered" | "abstained" | "conflict_flagged";
  citations: readonly CitationSnapshot[];
};

export type ChatTurnView = {
  clientTurnKey: string;
  question: string;
  phase: ChatTurnPhase;
  stage: ProgressStage | null;
  attemptId: string | null;
  answer: TurnAnswerView | null;
};

export function turnViewFromDetail(turn: ConversationTurn): ChatTurnView {
  if (turn.answer !== null && turn.status !== "running" && turn.status !== "interrupted") {
    return {
      clientTurnKey: turn.clientTurnKey,
      question: turn.question,
      phase: "saved",
      stage: null,
      attemptId: turn.attemptId,
      answer: turn.answer,
    };
  }
  if (turn.status === "interrupted") {
    return {
      clientTurnKey: turn.clientTurnKey,
      question: turn.question,
      phase: "interrupted",
      stage: null,
      attemptId: turn.attemptId,
      answer: null,
    };
  }
  return {
    clientTurnKey: turn.clientTurnKey,
    question: turn.question,
    phase: "running",
    stage: null,
    attemptId: turn.attemptId,
    answer: null,
  };
}

export function turnViewsFromDetail(detail: ConversationDetail): ChatTurnView[] {
  return detail.turns.map(turnViewFromDetail);
}

/**
 * Immediately tombstone every citation for a deleted document in the open
 * conversation: no verbatim quote survives, so a stale detail or file read
 * cannot restore it. The answer body is kept. Callers then reconcile from
 * authoritative detail, re-applying this transform to the result.
 */
export function tombstoneDocumentCitations(
  turns: readonly ChatTurnView[],
  documentId: string,
): ChatTurnView[] {
  return turns.map((turn) => {
    if (turn.answer === null) {
      return turn;
    }
    let changed = false;
    const citations = turn.answer.citations.map((citation) => {
      if (citation.documentId !== documentId || citation.sourceDeleted) {
        return citation;
      }
      changed = true;
      return deletedCitation(citation);
    });
    if (!changed) {
      return turn;
    }
    return { ...turn, answer: { ...turn.answer, citations } };
  });
}

function deletedCitation(citation: CitationSnapshot): CitationSnapshot {
  return {
    sourceDeleted: true,
    marker: citation.marker,
    documentId: citation.documentId,
    versionId: citation.versionId,
    versionNumber: citation.versionNumber,
    filename: citation.filename,
    title: citation.title,
    location: citation.location,
    extractionSource: citation.extractionSource,
  };
}
