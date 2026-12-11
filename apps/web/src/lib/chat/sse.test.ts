import type { ConversationDetail } from "@rag/shared";
import { describe, expect, it, vi } from "vitest";
import { decideReconcile, reconcileTurn } from "./reconcile";
import { consumeTurnStream, runAcceptedTurnStream } from "./sendTurn";
import { SseFrameParser } from "./sse";

const CONVERSATION_ID = "00000000-0000-4000-8000-0000000000aa";
const TURN_KEY = "00000000-0000-4000-8000-0000000000bb";
const ATTEMPT_ID = "00000000-0000-4000-8000-0000000000cc";
const OTHER_KEY = "00000000-0000-4000-8000-0000000000dd";

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function streamFromChunks(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function detailWith(overrides: Partial<ConversationDetail["turns"][number]> = {}): ConversationDetail {
  return {
    id: CONVERSATION_ID,
    title: "Chat",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    turns: [
      {
        clientTurnKey: TURN_KEY,
        attemptId: ATTEMPT_ID,
        status: "answered",
        question: "What is due?",
        answer: {
          content: "Saved answer text.",
          answerStatus: "answered",
          citations: [],
        },
        ...overrides,
      },
    ],
  };
}

describe("SseFrameParser", () => {
  it("splits frames across chunk boundaries and parses named events", () => {
    const parser = new SseFrameParser();
    const first = parser.push("event: accepted\nda");
    expect(first).toEqual([]);
    const rest = parser.push(
      `ta: ${JSON.stringify({ conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY, attemptId: ATTEMPT_ID })}\n\n` +
        frame("progress", { stage: "retrieving" }),
    );
    expect(rest).toEqual([
      { type: "accepted", conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY, attemptId: ATTEMPT_ID },
      { type: "progress", stage: "retrieving" },
    ]);
  });

  it("handles CRLF frames and drops transport metadata fields", () => {
    const parser = new SseFrameParser();
    const events = parser.push(
      "id: 42\r\nevent: progress\r\ndata: {\"stage\":\"checking\",\"extra\":true}\r\n\r\n",
    );
    expect(events).toEqual([{ type: "progress", stage: "checking" }]);
  });

  it("ignores delta and unknown events", () => {
    const parser = new SseFrameParser();
    const events = parser.push(
      frame("delta", { text: "partial" }) + frame("token", { text: "more" }) + frame("progress", { stage: "answering" }),
    );
    expect(events).toEqual([{ type: "progress", stage: "answering" }]);
  });

  it("reports malformed JSON and unknown stages for known events", () => {
    const parser = new SseFrameParser();
    expect(parser.push("event: done\ndata: {not json}\n\n")).toEqual([
      { type: "malformed", event: "done" },
    ]);
    expect(parser.push(frame("progress", { stage: "thinking" }))).toEqual([
      { type: "malformed", event: "progress" },
    ]);
  });
});

describe("consumeTurnStream", () => {
  it("decodes multibyte UTF-8 split across chunks", async () => {
    const accepted = frame("accepted", {
      conversationId: CONVERSATION_ID,
      clientTurnKey: TURN_KEY,
      attemptId: ATTEMPT_ID,
    });
    const progress = frame("progress", { stage: "answering" });
    // A delta carrying multibyte text is ignored but must not corrupt decoding.
    const bytes = encode(accepted + frame("delta", { text: "café 𝄞" }) + progress + frame("done", {
      conversationId: CONVERSATION_ID,
      clientTurnKey: TURN_KEY,
      attemptId: ATTEMPT_ID,
      status: "answered",
    }));
    const splitAt = bytes.indexOf(0xc3); // first byte of "é"
    expect(splitAt).toBeGreaterThan(0);
    const chunks = [bytes.slice(0, splitAt + 1), bytes.slice(splitAt + 1)];
    const stages: string[] = [];
    const result = await consumeTurnStream(
      streamFromChunks(chunks),
      { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY },
      { onStage: (stage) => stages.push(stage) },
    );
    expect(result.accepted).toBe(true);
    expect(result.outcome).toEqual({ kind: "done", attemptId: ATTEMPT_ID });
    expect(stages).toEqual(["answering"]);
  });

  it("fences done events to the wrong turn key as inconsistent", async () => {
    const text =
      frame("accepted", { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY, attemptId: ATTEMPT_ID }) +
      frame("done", {
        conversationId: CONVERSATION_ID,
        clientTurnKey: OTHER_KEY,
        attemptId: ATTEMPT_ID,
        status: "answered",
      });
    const result = await consumeTurnStream(streamFromChunks([encode(text)]), {
      conversationId: CONVERSATION_ID,
      clientTurnKey: TURN_KEY,
    });
    expect(result.outcome.kind).toBe("inconsistent");
  });

  it("fences done events to a wrong attempt as inconsistent", async () => {
    const text =
      frame("accepted", { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY, attemptId: ATTEMPT_ID }) +
      frame("done", {
        conversationId: CONVERSATION_ID,
        clientTurnKey: TURN_KEY,
        attemptId: OTHER_KEY,
        status: "answered",
      });
    const result = await consumeTurnStream(streamFromChunks([encode(text)]), {
      conversationId: CONVERSATION_ID,
      clientTurnKey: TURN_KEY,
    });
    expect(result.outcome.kind).toBe("inconsistent");
  });

  it("reports interrupted events fenced to this turn", async () => {
    const text =
      frame("accepted", { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY, attemptId: ATTEMPT_ID }) +
      frame("interrupted", {
        conversationId: CONVERSATION_ID,
        clientTurnKey: TURN_KEY,
        attemptId: ATTEMPT_ID,
      });
    const result = await consumeTurnStream(streamFromChunks([encode(text)]), {
      conversationId: CONVERSATION_ID,
      clientTurnKey: TURN_KEY,
    });
    expect(result.outcome).toEqual({ kind: "interrupted", attemptId: ATTEMPT_ID });
  });
});

describe("reconcile decisions", () => {
  it("renders a saved answer only from authoritative detail", () => {
    const decision = decideReconcile(detailWith(), TURN_KEY);
    expect(decision.kind).toBe("saved");
    if (decision.kind === "saved") {
      expect(decision.turn.answer?.content).toBe("Saved answer text.");
    }
  });

  it("never fabricates an answer from a running or null-answer turn", () => {
    expect(decideReconcile(detailWith({ status: "running", answer: null }), TURN_KEY).kind).toBe(
      "running",
    );
    expect(
      decideReconcile(detailWith({ status: "answered", answer: null }), TURN_KEY).kind,
    ).toBe("couldnt-check");
  });

  it("decides interrupted from detail status or an interrupted hint", () => {
    expect(
      decideReconcile(detailWith({ status: "interrupted", answer: null }), TURN_KEY).kind,
    ).toBe("interrupted");
    expect(
      decideReconcile(detailWith({ status: "running", answer: null }), TURN_KEY, {
        interruptedHint: true,
      }).kind,
    ).toBe("interrupted");
    // A saved answer still wins over an interrupted hint.
    expect(
      decideReconcile(detailWith(), TURN_KEY, { interruptedHint: true }).kind,
    ).toBe("saved");
  });

  it("is couldnt-check when the turn is absent or the fetch fails", async () => {
    expect(decideReconcile(detailWith(), OTHER_KEY).kind).toBe("couldnt-check");
    const failed = await reconcileTurn(
      () => Promise.reject(new Error("network down")),
      TURN_KEY,
    );
    expect(failed).toEqual({ kind: "couldnt-check" });
  });

  it("reconciles after done by fetching detail, matching the turn key", async () => {
    const fetchDetail = vi.fn(async () => detailWith());
    const text =
      frame("accepted", { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY, attemptId: ATTEMPT_ID }) +
      frame("done", {
        conversationId: CONVERSATION_ID,
        clientTurnKey: TURN_KEY,
        attemptId: ATTEMPT_ID,
        status: "answered",
      });
    const response = new Response(streamFromChunks([encode(text)]), { status: 200 });
    const decision = await runAcceptedTurnStream(
      response,
      { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY },
      fetchDetail,
    );
    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(decision.kind).toBe("saved");
  });

  it("reconciles on EOF and on inconsistent events instead of trusting the stream", async () => {
    const fetchDetail = vi.fn(async () =>
      detailWith({ status: "running", answer: null }),
    );
    const wrongKeyDone =
      frame("accepted", { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY, attemptId: ATTEMPT_ID }) +
      frame("done", {
        conversationId: CONVERSATION_ID,
        clientTurnKey: OTHER_KEY,
        attemptId: ATTEMPT_ID,
        status: "answered",
      });
    const response = new Response(streamFromChunks([encode(wrongKeyDone)]), { status: 200 });
    const decision = await runAcceptedTurnStream(
      response,
      { conversationId: CONVERSATION_ID, clientTurnKey: TURN_KEY },
      fetchDetail,
    );
    // The fetched detail is authoritative and still running: a running
    // decision (no fabricated answer), not couldn't-check.
    expect(decision.kind).toBe("running");
  });
});
