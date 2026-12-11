import { describe, expect, it } from "vitest";
import { HealthResponseSchema } from "./index.js";

describe("@rag/shared boilerplate", () => {
  it("validates health response contract", () => {
    const parsed = HealthResponseSchema.safeParse({
      status: "ok",
      service: "rag-why-api",
    });
    expect(parsed.success).toBe(true);
  });
});
