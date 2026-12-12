import { CONVERSATION_TITLE_MAX_LENGTH } from "@rag/shared";
import { describe, expect, it } from "vitest";
import {
  AUTO_CONVERSATION_TITLE_LIMIT,
  isDefaultConversationTitle,
  shortConversationTitleFromQuestion,
} from "./conversation-title.js";

describe("shortConversationTitleFromQuestion", () => {
  it("recognizes empty and default titles", () => {
    expect(isDefaultConversationTitle("")).toBe(true);
    expect(isDefaultConversationTitle("   ")).toBe(true);
    expect(isDefaultConversationTitle("New chat")).toBe(true);
    expect(isDefaultConversationTitle("Refund policy")).toBe(false);
  });

  it("keeps short questions intact and falls back on blank input", () => {
    expect(shortConversationTitleFromQuestion("  What   changed?\n")).toBe("What changed?");
    expect(shortConversationTitleFromQuestion(" \n\t ")).toBe("New chat");
  });

  it("shortens long questions at a word boundary with an ellipsis within the 40-char limit", () => {
    const title = shortConversationTitleFromQuestion(
      "What is the fee for filing a notice of appeal under 37 CFR 41.20(b)(1)?",
    );
    expect(title).toBe("What is the fee for filing a notice of…");
    expect(Array.from(title).length).toBeLessThanOrEqual(AUTO_CONVERSATION_TITLE_LIMIT);
    expect(Array.from(title).length).toBeLessThanOrEqual(CONVERSATION_TITLE_MAX_LENGTH);
  });

  it("truncates a single unbroken long token cleanly within the limit", () => {
    const exact = "y".repeat(AUTO_CONVERSATION_TITLE_LIMIT);
    expect(shortConversationTitleFromQuestion(exact)).toBe(exact);
    const over = shortConversationTitleFromQuestion("x".repeat(120));
    expect(Array.from(over).length).toBe(AUTO_CONVERSATION_TITLE_LIMIT);
    expect(over.endsWith("…")).toBe(true);
  });
});
