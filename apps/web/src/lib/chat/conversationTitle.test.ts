import { readFileSync } from "node:fs";
import { CONVERSATION_TITLE_MAX_LENGTH } from "@rag/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConversation } from "../api/conversations";
import {
  AUTO_CONVERSATION_TITLE_LIMIT,
  conversationTitleFromQuestion,
  createTitledConversation,
} from "./conversationTitle";

const CONVERSATION_ID = "00000000-0000-4000-8000-0000000000aa";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("conversationTitleFromQuestion", () => {
  it("collapses whitespace and falls back when the question is blank", () => {
    expect(conversationTitleFromQuestion("  What   changed?\n")).toBe("What changed?");
    expect(conversationTitleFromQuestion(" \n\t ")).toBe("New chat");
  });

  it("keeps a question that already fits and slices a single long token to the limit", () => {
    const exact = "y".repeat(AUTO_CONVERSATION_TITLE_LIMIT);
    expect(conversationTitleFromQuestion(exact)).toBe(exact);
    const limit = Math.min(AUTO_CONVERSATION_TITLE_LIMIT, CONVERSATION_TITLE_MAX_LENGTH);
    const longSingle = conversationTitleFromQuestion("x".repeat(200));
    expect(Array.from(longSingle).length).toBe(limit);
    expect(longSingle.endsWith("…")).toBe(true);
    const longEmoji = conversationTitleFromQuestion("👍".repeat(90));
    expect(Array.from(longEmoji).length).toBe(limit);
    expect(longEmoji.endsWith("…")).toBe(true);
  });

  it("slices a long question on a word boundary inside the 40-char limit with an ellipsis", () => {
    const question =
      "What is the fee for filing a notice of appeal under 37 CFR 41.20(b)(1)?";
    const title = conversationTitleFromQuestion(question);
    expect(title).toBe("What is the fee for filing a notice of…");
    expect(Array.from(title).length).toBeLessThanOrEqual(AUTO_CONVERSATION_TITLE_LIMIT);
    expect(Array.from(title).length).toBeLessThanOrEqual(CONVERSATION_TITLE_MAX_LENGTH);
    expect(title.endsWith(" ")).toBe(false);
  });
});

describe("createTitledConversation", () => {
  it("posts { title } derived from the first question", async () => {
    const question = "  What   changed?\n";
    const title = conversationTitleFromQuestion(question);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            conversation: {
              id: CONVERSATION_ID,
              title,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const created = await createTitledConversation(question, createConversation);

    expect(created.conversation.title).toBe("What changed?");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/conversations",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ title: "What changed?" }),
      }),
    );
  });

  it("is what sendMessage uses when the thread has no conversation yet", () => {
    const source = readFileSync(new URL("./useConversationChat.ts", import.meta.url), "utf8");
    expect(source).toMatch(
      /if \(conversationIdRef\.current === null\) \{[\s\S]*?createTitledConversation\(question, createConversation\)/,
    );
    expect(source).toContain("onConversationCreated?.(created.conversation)");
    expect(source).toContain("onConversationsChanged?.()");
  });
});
