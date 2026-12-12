import { describe, expect, it } from "vitest";
import { deterministicUuid } from "./harness.js";

describe("deterministicUuid", () => {
  it("is stable and distinct per seed, and a valid v4-shaped uuid", () => {
    const a = deterministicUuid("chunk:d1:1:0");
    expect(a).toBe(deterministicUuid("chunk:d1:1:0"));
    expect(a).not.toBe(deterministicUuid("chunk:d1:1:1"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
