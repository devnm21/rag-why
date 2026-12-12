import { describe, expect, it } from "vitest";
import { extractQuestionIdentifiers, rewriteDroppedIdentifiers, searchQueryFromRewrite } from "./query-condense.js";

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

  it("keeps the original question when the rewrite is empty or formatted as an answer", () => {
    const question = "What is the handling fee for Aurora?";
    expect(searchQueryFromRewrite(question, "")).toBe(question);
    expect(searchQueryFromRewrite(question, "| Tier | Fee |\n| --- | --- |\n| Aurora | $15 | ")).toBe(question);
    expect(searchQueryFromRewrite(question, "[Fee source](https://example.com/fees)")).toBe(question);
    expect(searchQueryFromRewrite(question, "Aurora handling fee")).toBe("Aurora handling fee");
  });
});
