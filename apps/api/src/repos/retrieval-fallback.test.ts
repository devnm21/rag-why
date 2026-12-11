import { describe, expect, it } from "vitest";
import { shouldUseExactDenseFallback } from "./retrieval-fallback.js";

describe("shouldUseExactDenseFallback", () => {
  it("runs when underfilled and count is within threshold", () => {
    expect(shouldUseExactDenseFallback(10, 5, 64)).toBe(true);
  });

  it("skips when ann shortlist is already full for scope size", () => {
    expect(shouldUseExactDenseFallback(10, 10, 64)).toBe(false);
    expect(shouldUseExactDenseFallback(40, 25, 64)).toBe(false);
  });

  it("skips when scoped count exceeds threshold", () => {
    expect(shouldUseExactDenseFallback(65, 0, 64)).toBe(false);
  });
});