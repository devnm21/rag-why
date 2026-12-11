import { describe, expect, it } from "vitest";
import {
  AdmitTurnInputSchema,
  CreateConversationBodySchema,
  PatchConversationBodySchema,
  ScopedTurnDocumentIdsSchema,
  FinalizeAttemptOutcomeSchema,
} from "./conversations.js";
import { ChatTurnScopeSchema } from "./schemas.js";

describe("ChatTurnScopeSchema", () => {
  it("keeps explicit uuid array shape", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(ChatTurnScopeSchema.safeParse({ scopeDocumentIds: [id] }).success).toBe(true);
  });
});

describe("ScopedTurnDocumentIdsSchema", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";

  it("dedupes while preserving order", () => {
    const parsed = ScopedTurnDocumentIdsSchema.parse([a, b, a]);
    expect(parsed).toEqual([a, b]);
  });

  it("rejects empty and over-cap unique sets", () => {
    expect(ScopedTurnDocumentIdsSchema.safeParse([]).success).toBe(false);
    const many = Array.from({ length: 21 }, (_, i) => {
      const hex = (i + 1).toString(16).padStart(12, "0");
      return `00000000-0000-4000-8000-${hex}`;
    });
    expect(ScopedTurnDocumentIdsSchema.safeParse(many).success).toBe(false);
  });
});

describe("conversation HTTP body schemas", () => {
  it("accepts optional create title", () => {
    expect(CreateConversationBodySchema.safeParse({}).success).toBe(true);
    expect(CreateConversationBodySchema.safeParse({ title: "  " }).success).toBe(true);
  });

  it("validates patch title length", () => {
    expect(PatchConversationBodySchema.safeParse({ title: "a" }).success).toBe(true);
    expect(PatchConversationBodySchema.safeParse({ title: "" }).success).toBe(false);
    expect(PatchConversationBodySchema.safeParse({ title: "x".repeat(121) }).success).toBe(false);
  });
});

describe("AdmitTurnInputSchema", () => {
  const scopeId = "11111111-1111-4111-8111-111111111111";

  it("trims and bounds question text", () => {
    expect(
      AdmitTurnInputSchema.safeParse({
        clientTurnKey: "22222222-2222-4222-8222-222222222222",
        question: "  hi ",
        scopeDocumentIds: [scopeId],
      }).success,
    ).toBe(true);
    expect(
      AdmitTurnInputSchema.safeParse({
        clientTurnKey: "22222222-2222-4222-8222-222222222222",
        question: "",
        scopeDocumentIds: [scopeId],
      }).success,
    ).toBe(false);
  });
});

describe("FinalizeAttemptOutcomeSchema", () => {
  const citation = {
    sourceDeleted: false as const,
    marker: 1,
    documentId: "11111111-1111-4111-8111-111111111111",
    versionId: "22222222-2222-4222-8222-222222222222",
    versionNumber: 1,
    filename: "f.pdf",
    title: "T",
    location: { kind: "pdf" as const, pageStart: 1, pageEnd: 1 },
    extractionSource: "verbatim" as const,
    verbatimQuote: "quote",
  };

  it("requires abstained citations to be empty", () => {
    expect(
      FinalizeAttemptOutcomeSchema.safeParse({
        answerStatus: "abstained",
        content: "no evidence",
        citations: [citation],
      }).success,
    ).toBe(false);
    expect(
      FinalizeAttemptOutcomeSchema.safeParse({
        answerStatus: "abstained",
        content: "no evidence",
        citations: [],
      }).success,
    ).toBe(true);
  });

  it("requires answered outcomes to include citations", () => {
    expect(
      FinalizeAttemptOutcomeSchema.safeParse({
        answerStatus: "answered",
        content: "answer",
        citations: [],
      }).success,
    ).toBe(false);
    expect(
      FinalizeAttemptOutcomeSchema.safeParse({
        answerStatus: "answered",
        content: "answer",
        citations: [citation],
      }).success,
    ).toBe(true);
  });
});