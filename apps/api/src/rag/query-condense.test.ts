import { describe, expect, it } from "vitest";
import { extractQuestionIdentifiers, rewriteDroppedIdentifiers } from "./query-condense.js";

describe("query condense identifier guard", () => {
  it("detects dropped UUIDs in rewrite", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const original = `What about contract ${id}?`;
    expect(rewriteDroppedIdentifiers(original, "What about the contract terms?")).toBe(true);
    expect(rewriteDroppedIdentifiers(original, `Summarize ${id}`)).toBe(false);
  });

  it("collects quoted spans and numeric tokens", () => {
    const ids = extractQuestionIdentifiers('Find "Section 9.2" limit of 42 units');
    expect(ids).toContain('"Section 9.2"');
    expect(ids).toContain("42");
  });
});