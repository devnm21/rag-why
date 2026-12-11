/** Pure focus/presentation decisions for mounting the inspector. */

export type InspectorPresentation = "pane" | "drawer" | "sheet";

/** >=1280 one non-modal pane; 768-1279 drawer; <768 full-height sheet. */
export function inspectorPresentation(width: number): InspectorPresentation {
  if (width >= 1280) {
    return "pane";
  }
  if (width >= 768) {
    return "drawer";
  }
  return "sheet";
}

/**
 * The element to refocus on inspector close: the invoking control when it is
 * still connected, otherwise null (no timer-based or guessed focus moves).
 */
export function closeFocusTarget<T extends { isConnected: boolean }>(invoker: T | null): T | null {
  if (invoker === null) {
    return null;
  }
  return invoker.isConnected ? invoker : null;
}

/** Snapshot the center-column scroll position before opening an overlay. */
export function captureScrollTop(scrollTop: number): number {
  return Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
}
