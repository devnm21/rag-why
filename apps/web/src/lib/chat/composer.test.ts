import { describe, expect, it } from "vitest";
import {
  canSendQuestion,
  composerMaxHeightPx,
  resolveRetryScope,
  shouldSendOnKey,
} from "./composer";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

describe("canSendQuestion", () => {
  it("blocks send at empty scope", () => {
    expect(
      canSendQuestion({ draft: "q", selectedDocumentIds: [], selectionReviewPending: false }),
    ).toBe(false);
  });

  it("blocks send when the draft trims empty", () => {
    expect(
      canSendQuestion({ draft: "   ", selectedDocumentIds: [A], selectionReviewPending: false }),
    ).toBe(false);
  });

  it("blocks send while a selection disappearance review is pending", () => {
    expect(
      canSendQuestion({ draft: "q", selectedDocumentIds: [A], selectionReviewPending: true }),
    ).toBe(false);
  });

  it("allows send with a draft and an explicit scope", () => {
    expect(
      canSendQuestion({ draft: "q", selectedDocumentIds: [A], selectionReviewPending: false }),
    ).toBe(true);
  });
});

describe("resolveRetryScope", () => {
  it("reuses the in-session stored scope intersected with ready ids", () => {
    expect(
      resolveRetryScope({
        storedScopeDocumentIds: [A, B],
        readyDocumentIds: [A, C],
        composerSelectionIds: [C],
      }),
    ).toEqual({ kind: "ready", scopeDocumentIds: [A] });
  });

  it("after reload does not invent the old scope", () => {
    expect(
      resolveRetryScope({
        storedScopeDocumentIds: null,
        readyDocumentIds: [A, B],
        composerSelectionIds: [],
      }),
    ).toEqual({ kind: "needs-selection" });
  });

  it("after reload uses only the user's current composer selection", () => {
    expect(
      resolveRetryScope({
        storedScopeDocumentIds: null,
        readyDocumentIds: [A, B],
        composerSelectionIds: [B],
      }),
    ).toEqual({ kind: "ready", scopeDocumentIds: [B] });
  });

  it("needs selection when a known stored scope has no ready id left", () => {
    expect(
      resolveRetryScope({
        storedScopeDocumentIds: [C],
        readyDocumentIds: [A],
        composerSelectionIds: [A],
      }),
    ).toEqual({ kind: "needs-selection" });
  });
});

describe("composerMaxHeightPx", () => {
  it("caps at 240px on tall viewports and ~35% on short ones", () => {
    expect(composerMaxHeightPx(1200)).toBe(240);
    expect(composerMaxHeightPx(700)).toBe(240);
    expect(composerMaxHeightPx(400)).toBe(140);
  });

  it("never drops below a usable 120px box on very short viewports", () => {
    expect(composerMaxHeightPx(200)).toBe(120);
    expect(composerMaxHeightPx(0)).toBe(160);
    expect(composerMaxHeightPx(Number.NaN)).toBe(160);
  });
});

describe("shouldSendOnKey", () => {
  it("Cmd/Ctrl+Enter submits, plain Enter does not, IME never submits", () => {
    expect(shouldSendOnKey({ key: "Enter", metaKey: true, ctrlKey: false, isComposing: false })).toBe(true);
    expect(shouldSendOnKey({ key: "Enter", metaKey: false, ctrlKey: true, isComposing: false })).toBe(true);
    expect(shouldSendOnKey({ key: "Enter", metaKey: false, ctrlKey: false, isComposing: false })).toBe(false);
    expect(shouldSendOnKey({ key: "Enter", metaKey: true, ctrlKey: false, isComposing: true })).toBe(false);
  });
});
