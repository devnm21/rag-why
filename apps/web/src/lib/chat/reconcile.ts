import type {
  ConversationDetail,
  ConversationTurn,
  SavedAnswerStatus,
} from "@rag/shared";

const SAVED_STATUSES: readonly SavedAnswerStatus[] = [
  "answered",
  "abstained",
  "conflict_flagged",
];

/**
 * The only way a saved answer reaches the screen: the authoritative
 * conversation detail carries `answer` for this clientTurnKey with a saved
 * status. A null answer or a `running` turn is never rendered as an answer.
 */
export type ReconcileDecision =
  | { kind: "saved"; turn: ConversationTurn }
  | { kind: "running"; turn: ConversationTurn }
  | { kind: "interrupted"; turn: ConversationTurn | null }
  | { kind: "couldnt-check" };

export function decideReconcile(
  detail: ConversationDetail,
  clientTurnKey: string,
  options?: { interruptedHint?: boolean },
): ReconcileDecision {
  const turn = detail.turns.find((candidate) => candidate.clientTurnKey === clientTurnKey) ?? null;
  if (turn === null) {
    return { kind: "couldnt-check" };
  }
  if (
    turn.answer !== null &&
    (SAVED_STATUSES as readonly string[]).includes(turn.status) &&
    (SAVED_STATUSES as readonly string[]).includes(turn.answer.answerStatus)
  ) {
    return { kind: "saved", turn };
  }
  if (turn.status === "interrupted" || options?.interruptedHint === true) {
    return { kind: "interrupted", turn };
  }
  if (turn.status === "running" && turn.answer === null) {
    return { kind: "running", turn };
  }
  return { kind: "couldnt-check" };
}

/** Fetch authoritative detail and decide. Any fetch failure is couldnt-check. */
export async function reconcileTurn(
  fetchDetail: () => Promise<ConversationDetail>,
  clientTurnKey: string,
  options?: { interruptedHint?: boolean },
): Promise<ReconcileDecision> {
  let detail: ConversationDetail;
  try {
    detail = await fetchDetail();
  } catch {
    return { kind: "couldnt-check" };
  }
  return decideReconcile(detail, clientTurnKey, options);
}
