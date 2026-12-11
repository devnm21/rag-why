import type { ConversationDetail } from "@rag/shared";
import { reconcileTurn, type ReconcileDecision } from "./reconcile";
import { SseFrameParser, type ProgressStage } from "./sse";

export type TurnStreamOutcome =
  | { kind: "done"; attemptId: string }
  | { kind: "interrupted"; attemptId: string }
  | { kind: "eof"; attemptId: string | null }
  | { kind: "inconsistent"; attemptId: string | null }
  | { kind: "timeout"; attemptId: string | null };

export type TurnStreamCallbacks = {
  onAccepted?: (attemptId: string) => void;
  onStage?: (stage: ProgressStage) => void;
};

export type ConsumeTurnStreamResult = {
  outcome: TurnStreamOutcome;
  accepted: boolean;
};

/**
 * Consume an accepted send/retry SSE body. Deltas and unknown events never
 * reach the callbacks. Events fenced to another conversation, turn key, or
 * attempt are inconsistent: the caller reconciles from authoritative detail
 * instead of trusting the stream. A non-2xx body must never be passed here.
 */
export async function consumeTurnStream(
  body: ReadableStream<Uint8Array> | null,
  expected: { conversationId: string; clientTurnKey: string },
  callbacks?: TurnStreamCallbacks,
  timeoutMs = 120_000,
): Promise<ConsumeTurnStreamResult> {
  if (body === null) {
    return { outcome: { kind: "eof", attemptId: null }, accepted: false };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseFrameParser();
  let attemptId: string | null = null;
  let accepted = false;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, timeoutMs);

  const handle = (
    events: ReturnType<SseFrameParser["push"]>,
  ): TurnStreamOutcome | null => {
    for (const event of events) {
      switch (event.type) {
        case "accepted": {
          if (
            event.conversationId !== expected.conversationId ||
            event.clientTurnKey !== expected.clientTurnKey
          ) {
            return { kind: "inconsistent", attemptId };
          }
          attemptId = event.attemptId;
          accepted = true;
          callbacks?.onAccepted?.(event.attemptId);
          break;
        }
        case "progress": {
          callbacks?.onStage?.(event.stage);
          break;
        }
        case "done": {
          if (
            event.conversationId !== expected.conversationId ||
            event.clientTurnKey !== expected.clientTurnKey ||
            attemptId === null ||
            event.attemptId !== attemptId
          ) {
            return { kind: "inconsistent", attemptId };
          }
          return { kind: "done", attemptId };
        }
        case "interrupted": {
          if (
            event.conversationId !== expected.conversationId ||
            event.clientTurnKey !== expected.clientTurnKey ||
            attemptId === null ||
            event.attemptId !== attemptId
          ) {
            return { kind: "inconsistent", attemptId };
          }
          return { kind: "interrupted", attemptId };
        }
        case "malformed": {
          return { kind: "inconsistent", attemptId };
        }
      }
    }
    return null;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        const events = parser.push(decoder.decode(value, { stream: true }));
        const outcome = handle(events);
        if (outcome !== null) {
          return { outcome, accepted };
        }
      }
      if (timedOut) {
        break;
      }
    }
    if (timedOut) {
      return { outcome: { kind: "timeout", attemptId }, accepted };
    }
    const flushed = decoder.decode();
    const tail = [...parser.push(flushed), ...parser.flush()];
    const outcome = handle(tail);
    if (outcome !== null) {
      return { outcome, accepted };
    }
    return { outcome: { kind: "eof", attemptId }, accepted };
  } catch {
    if (timedOut) {
      return { outcome: { kind: "timeout", attemptId }, accepted };
    }
    return { outcome: { kind: "eof", attemptId }, accepted };
  } finally {
    clearTimeout(timer);
    try {
      reader.releaseLock();
    } catch {
      // Reader may already be released after cancellation.
    }
  }
}

/**
 * Run one accepted POST's stream to a reconcile decision. The POST itself is
 * the caller's single action and is never replayed here; every stream ending
 * reconciles against uncached authoritative detail.
 */
export async function runAcceptedTurnStream(
  response: Response,
  expected: { conversationId: string; clientTurnKey: string },
  fetchDetail: () => Promise<ConversationDetail>,
  callbacks?: TurnStreamCallbacks,
  timeoutMs?: number,
): Promise<ReconcileDecision> {
  const { outcome } = await consumeTurnStream(
    response.body,
    expected,
    callbacks,
    timeoutMs,
  );
  return reconcileTurn(fetchDetail, expected.clientTurnKey, {
    interruptedHint: outcome.kind === "interrupted",
  });
}
