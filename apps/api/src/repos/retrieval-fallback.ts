import { EXACT_DENSE_FALLBACK_THRESHOLD } from "./retrieval-constants.js";

export function shouldUseExactDenseFallback(
  citableEmbeddedCount: number,
  annShortlistLength: number,
  threshold: number = EXACT_DENSE_FALLBACK_THRESHOLD,
): boolean {
  if (citableEmbeddedCount > threshold) {
    return false;
  }
  const target = Math.min(25, citableEmbeddedCount);
  return annShortlistLength < target;
}