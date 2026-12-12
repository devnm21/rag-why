import { describe, expect, it } from "vitest";
import type { CorpusText } from "./corpus.js";
import { QuestionSchema, type Corpus, type Question } from "./schema.js";
import { validateQuestions } from "./validate.js";

const corpus: Corpus = {
  documents: [
    { key: "fees", title: "Fees", format: "text", versions: [{ version: 1, file: "a" }, { version: 2, file: "b" }] },
    { key: "memo", title: "Memo", format: "text", versions: [{ version: 1, file: "c" }] },
  ],
};

const text: CorpusText = new Map([
  ["fees@1", { format: "text", units: ["Filing fee is $320.", "Late fee is $50."] }],
  ["fees@2", { format: "text", units: ["Filing fee is $350.", "Late fee is $50."] }],
  ["memo@1", { format: "text", units: ["We budget a filing fee of $380."] }],
]);

function q(overrides: Partial<Question> & Record<string, unknown>): Question {
  return QuestionSchema.parse({
    id: "single_fact-01",
    category: "single_fact",
    split: "dev",
    question: "What is the filing fee?",
    scope: ["fees"],
    expected: { kind: "value", value: "$350" },
    goldSpans: [{ doc: "fees", version: 2, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "Filing fee is $350." }],
    ...overrides,
  });
}

const draft = { final: false };

describe("validateQuestions", () => {
  it("accepts a well-formed question", () => {
    expect(validateQuestions([q({})], corpus, text, draft)).toEqual([]);
  });

  it("rejects a quote that is not verbatim at the stated location", () => {
    const bad = q({
      goldSpans: [{ doc: "fees", version: 2, location: { kind: "text", lineStart: 2, lineEnd: 2 }, quote: "Filing fee is $350." }],
    });
    expect(validateQuestions([bad], corpus, text, draft).map((i) => i.message).join("\n")).toContain("not verbatim");
  });

  it("tolerates whitespace and punctuation variants in quotes", () => {
    const loose = q({
      goldSpans: [{ doc: "fees", version: 2, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "Filing   fee is  $350." }],
    });
    expect(validateQuestions([loose], corpus, text, draft)).toEqual([]);
  });

  it("requires the expected value to appear in a gold quote unless computed", () => {
    const wrong = q({ expected: { kind: "value", value: "$999" } });
    expect(validateQuestions([wrong], corpus, text, draft)[0]?.message).toContain("does not appear");
    const computed = q({ expected: { kind: "value", value: "$999", computed: true } });
    expect(validateQuestions([computed], corpus, text, draft)).toEqual([]);
  });

  it("rejects an abstain question whose absent term exists in scope", () => {
    const abstain = q({
      id: "unanswerable-01",
      category: "unanswerable",
      expected: { kind: "abstain", absentTerms: ["late fee"] },
      goldSpans: [],
    });
    expect(validateQuestions([abstain], corpus, text, draft)[0]?.message).toContain("appears in");
    const ok = q({
      id: "unanswerable-02",
      category: "unanswerable",
      expected: { kind: "abstain", absentTerms: ["refund"] },
      goldSpans: [],
    });
    expect(validateQuestions([ok], corpus, text, draft)).toEqual([]);
  });

  it("requires forbidden spans from the superseded version for version_currency", () => {
    const base = {
      id: "version_currency-01",
      category: "version_currency",
    } as const;
    const missing = q(base);
    expect(validateQuestions([missing], corpus, text, draft).map((i) => i.message).join("\n")).toContain("forbiddenSpans");
    const ok = q({
      ...base,
      forbiddenSpans: [{ doc: "fees", version: 1, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "Filing fee is $320." }],
    });
    expect(validateQuestions([ok], corpus, text, draft)).toEqual([]);
  });

  it("requires conflict values to appear in spans from two documents", () => {
    const conflict = q({
      id: "conflict-01",
      category: "conflict",
      scope: ["fees", "memo"],
      expected: { kind: "conflict", values: ["$350", "$380"] },
      goldSpans: [
        { doc: "fees", version: 2, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "Filing fee is $350." },
        { doc: "memo", version: 1, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "filing fee of $380" },
      ],
    });
    expect(validateQuestions([conflict], corpus, text, draft)).toEqual([]);
  });

  it("enforces final-dataset shape", () => {
    const issues = validateQuestions([q({})], corpus, text, { final: true });
    expect(issues.some((i) => i.message.includes("human review"))).toBe(true);
    expect(issues.some((i) => i.message.includes("final dataset needs 5"))).toBe(true);
  });
});
