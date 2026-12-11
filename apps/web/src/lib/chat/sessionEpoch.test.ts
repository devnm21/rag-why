import { describe, expect, it } from "vitest";
import { isEpochCurrent, nextEpoch } from "./sessionEpoch";

describe("session epoch guard", () => {
  it("accepts a captured epoch while the session is unchanged", () => {
    const captured = 0;
    expect(isEpochCurrent(captured, captured)).toBe(true);
  });

  it("rejects a captured epoch after a bump (New chat / 401)", () => {
    let current = 0;
    const captured = current;
    current = nextEpoch(current);
    expect(isEpochCurrent(captured, current)).toBe(false);
    // A fresh capture after the bump is current again.
    expect(isEpochCurrent(current, current)).toBe(true);
    expect(nextEpoch(current)).toBe(current + 1);
  });
});
