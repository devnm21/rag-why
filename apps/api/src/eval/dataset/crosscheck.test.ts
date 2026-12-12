import { describe, expect, it } from "vitest";
import { compareCrossAnswer } from "./crosscheck.js";
import { QuestionSchema } from "./schema.js";

const span = { doc: "d", version: 1, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "x" };
function q(expected: unknown, category = "single_fact") {
  return QuestionSchema.parse({
    id: `${category}-01`,
    category,
    split: "dev",
    question: "A question here?",
    scope: ["d"],
    expected,
    goldSpans: [span],
  });
}

describe("compareCrossAnswer", () => {
  it("matches values ignoring currency symbols, commas and trailing zeros", () => {
    const question = q({ kind: "value", value: "$13,655.00" });
    expect(compareCrossAnswer(question, { id: "x", status: "answered", answer: "13655" })).toBe("agree");
    expect(compareCrossAnswer(question, { id: "x", status: "answered", answer: "$13,000.00" })).toBe("disagree");
  });

  it("treats abstention as disagreement for answerable questions", () => {
    const question = q({ kind: "value", value: "30 seconds" });
    expect(compareCrossAnswer(question, { id: "x", status: "abstained", answer: "" })).toBe("disagree");
  });

  it("expects abstention for abstain questions", () => {
    const question = q({ kind: "abstain", absentTerms: ["zzz"] }, "unanswerable");
    expect(compareCrossAnswer(question, { id: "x", status: "abstained", answer: "" })).toBe("agree");
    expect(compareCrossAnswer(question, { id: "x", status: "answered", answer: "yes" })).toBe("disagree");
  });

  it("requires both values for conflicts", () => {
    const question = q({ kind: "conflict", values: ["350.00", "380.00"] }, "conflict");
    expect(compareCrossAnswer(question, { id: "x", status: "conflict", answer: "$350 vs $380" })).toBe("agree");
    expect(compareCrossAnswer(question, { id: "x", status: "answered", answer: "$350" })).toBe("disagree");
  });

  it("sends free-text answers and missing answers to a human", () => {
    expect(compareCrossAnswer(q({ kind: "text", reference: "ref" }), { id: "x", status: "answered", answer: "a" })).toBe("needs_human");
    expect(compareCrossAnswer(q({ kind: "value", value: "1" }), undefined)).toBe("needs_human");
  });
});
