import { describe, expect, it } from "vitest";
import {
  ChatAcceptedEventSchema,
  ChatDoneEventSchema,
  ChatInterruptedEventSchema,
  ChatProgressEventSchema,
} from "./chat-events.js";

describe("chat SSE event schemas", () => {
  const ids = {
    conversationId: "11111111-1111-4111-8111-111111111111",
    clientTurnKey: "22222222-2222-4222-8222-222222222222",
    attemptId: "33333333-3333-4333-8333-333333333333",
  };

  it("accepts accepted payload", () => {
    expect(ChatAcceptedEventSchema.safeParse(ids).success).toBe(true);
  });

  it("accepts progress payload", () => {
    expect(ChatProgressEventSchema.safeParse({ stage: "retrieving", attemptId: ids.attemptId }).success).toBe(
      true,
    );
  });

  it("accepts done payload", () => {
    expect(
      ChatDoneEventSchema.safeParse({ ...ids, status: "answered" }).success,
    ).toBe(true);
  });

  it("accepts interrupted payload", () => {
    expect(ChatInterruptedEventSchema.safeParse(ids).success).toBe(true);
  });
});