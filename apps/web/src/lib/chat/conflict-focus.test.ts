import type { CitationSnapshot } from "@rag/shared";
import { describe, expect, it } from "vitest";
import { currencyLabelFor, extractConflictPair } from "./conflict";
import { captureScrollTop, closeFocusTarget, inspectorPresentation } from "./focus";
import { tombstoneDocumentCitations, type ChatTurnView } from "./turnView";

function citation(marker: number, overrides: Partial<CitationSnapshot> = {}): CitationSnapshot {
  return {
    sourceDeleted: false,
    marker,
    documentId: "00000000-0000-4000-8000-00000000000a",
    versionId: "00000000-0000-4000-8000-000000000011",
    versionNumber: 1,
    filename: "alpha.pdf",
    title: "Alpha",
    location: { kind: "pdf", pageStart: 3, pageEnd: 3 },
    extractionSource: "verbatim",
    verbatimQuote: "secret quote",
    ...overrides,
  } as CitationSnapshot;
}

describe("extractConflictPair", () => {
  it("returns null when the detail carries no pair field", () => {
    const turn = { clientTurnKey: "k", status: "conflict_flagged" };
    expect(extractConflictPair(turn, [citation(1), citation(2)])).toBeNull();
  });

  it("requires both markers to exist on the validated citations", () => {
    const turn = {
      conflictPair: {
        issue: "Due dates differ",
        left: { marker: 1, value: "30 days" },
        right: { marker: 9, value: "45 days" },
      },
    };
    expect(extractConflictPair(turn, [citation(1), citation(2)])).toBeNull();
  });

  it("accepts a canonical pair whose markers both exist", () => {
    const turn = {
      conflictPair: {
        issue: "Due dates differ",
        left: { marker: 1, value: "30 days" },
        right: { marker: 2, value: "45 days" },
      },
    };
    expect(extractConflictPair(turn, [citation(1), citation(2)])).toEqual({
      issue: "Due dates differ",
      left: { marker: 1, value: "30 days" },
      right: { marker: 2, value: "45 days" },
    });
  });

  it("does not infer a pair from the first two markers", () => {
    expect(extractConflictPair({}, [citation(1), citation(2)])).toBeNull();
    expect(extractConflictPair(null, [citation(1)])).toBeNull();
  });
});

describe("currencyLabelFor", () => {
  it("labels Active and Superseded only when the active version is known", () => {
    expect(currencyLabelFor("v1", "v1")).toBe("Active");
    expect(currencyLabelFor("v1", "v2")).toBe("Superseded");
    expect(currencyLabelFor("v1", null)).toBeUndefined();
    expect(currencyLabelFor("v1", undefined)).toBeUndefined();
  });
});

describe("inspector presentation and focus helpers", () => {
  it("uses pane at >=1280, drawer at 768-1279, sheet below 768 (one overlay)", () => {
    expect(inspectorPresentation(1280)).toBe("pane");
    expect(inspectorPresentation(1600)).toBe("pane");
    expect(inspectorPresentation(1279)).toBe("drawer");
    expect(inspectorPresentation(768)).toBe("drawer");
    expect(inspectorPresentation(767)).toBe("sheet");
    expect(inspectorPresentation(320)).toBe("sheet");
  });

  it("close target is the invoking control when still connected", () => {
    const invoker = { isConnected: true };
    expect(closeFocusTarget(invoker)).toBe(invoker);
    expect(closeFocusTarget({ isConnected: false })).toBeNull();
    expect(closeFocusTarget(null)).toBeNull();
  });

  it("close target falls back to the composer textarea when the invoker is gone", () => {
    const fallback = { isConnected: true };
    expect(closeFocusTarget(null, fallback)).toBe(fallback);
    expect(closeFocusTarget({ isConnected: false }, fallback)).toBe(fallback);
    expect(closeFocusTarget(null, { isConnected: false })).toBeNull();
    const invoker = { isConnected: true };
    expect(closeFocusTarget(invoker, fallback)).toBe(invoker);
  });

  it("captures scroll position for restore", () => {
    expect(captureScrollTop(240)).toBe(240);
    expect(captureScrollTop(0)).toBe(0);
    expect(captureScrollTop(-5)).toBe(0);
  });
});

describe("tombstoneDocumentCitations", () => {
  it("removes the quote and marks citations deleted while keeping the body", () => {
    const docId = "00000000-0000-4000-8000-00000000000a";
    const turns: ChatTurnView[] = [
      {
        clientTurnKey: "k1",
        question: "q",
        phase: "saved",
        stage: null,
        attemptId: "a1",
        answer: {
          content: "Answer body stays [1].",
          answerStatus: "answered",
          citations: [citation(1)],
        },
      },
    ];
    const [turn] = tombstoneDocumentCitations(turns, docId);
    expect(turn?.answer?.content).toBe("Answer body stays [1].");
    const [deleted] = turn?.answer?.citations ?? [];
    expect(deleted?.sourceDeleted).toBe(true);
    expect(JSON.stringify(deleted)).not.toContain("secret quote");
    expect(deleted && "verbatimQuote" in deleted ? deleted.verbatimQuote : undefined).toBeUndefined();
  });

  it("leaves other documents' citations untouched", () => {
    const turns: ChatTurnView[] = [
      {
        clientTurnKey: "k1",
        question: "q",
        phase: "saved",
        stage: null,
        attemptId: "a1",
        answer: {
          content: "Body [1].",
          answerStatus: "answered",
          citations: [citation(1)],
        },
      },
    ];
    const [turn] = tombstoneDocumentCitations(turns, "00000000-0000-4000-8000-000000000099");
    expect(turn?.answer?.citations[0]?.sourceDeleted).toBe(false);
  });
});
