/** Pure composer/send/retry scope decisions. No storage, no fetching. */

export function canSendQuestion(input: {
  draft: string;
  selectedDocumentIds: readonly string[];
  selectionReviewPending: boolean;
}): boolean {
  if (input.draft.trim() === "") {
    return false;
  }
  if (input.selectedDocumentIds.length === 0) {
    return false;
  }
  if (input.selectedDocumentIds.length > 20) {
    return false;
  }
  if (input.selectionReviewPending) {
    return false;
  }
  return true;
}

export type RetryScopeDecision =
  | { kind: "ready"; scopeDocumentIds: readonly string[] }
  | { kind: "needs-selection" };

/**
 * Resolve the scope for retrying an interrupted turn.
 * In-session, the explicit ready scope sent for that clientTurnKey is reused
 * (intersected with currently askable ids). After a reload the stored scope
 * is unknown, so only the user's current composer selection may be used;
 * the old (unknown) scope is never invented.
 */
export function resolveRetryScope(input: {
  storedScopeDocumentIds: readonly string[] | null;
  readyDocumentIds: readonly string[];
  composerSelectionIds: readonly string[];
}): RetryScopeDecision {
  const ready = new Set(input.readyDocumentIds);
  if (input.storedScopeDocumentIds !== null) {
    const stored = input.storedScopeDocumentIds.filter((id) => ready.has(id));
    if (stored.length > 0) {
      return { kind: "ready", scopeDocumentIds: stored };
    }
    // Known scope, nothing in it still ready: ask the user to re-select
    // rather than silently substituting the composer selection.
    return { kind: "needs-selection" };
  }
  const composer = input.composerSelectionIds.filter((id) => ready.has(id));
  if (composer.length > 0) {
    return { kind: "ready", scopeDocumentIds: composer };
  }
  return { kind: "needs-selection" };
}

/**
 * Viewport-aware cap for the auto-growing composer: about a third of the
 * viewport height, never below a usable three-line box and never above
 * 240px, so the composer cannot swallow a short or 320px-wide viewport.
 */
export function composerMaxHeightPx(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return 160;
  }
  return Math.min(240, Math.max(120, Math.floor(viewportHeight * 0.35)));
}

/** Cmd/Ctrl+Enter submits; plain Enter inserts a newline; IME composition never submits. */
export function shouldSendOnKey(input: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  isComposing: boolean;
}): boolean {
  if (input.isComposing) {
    return false;
  }
  return input.key === "Enter" && (input.metaKey || input.ctrlKey);
}
