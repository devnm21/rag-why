import { describe, expect, it } from "vitest";
import {
  STANDARD_ABSTENTION_MARKDOWN,
  releaseAnswerDraft,
  releaseExtractiveAnswer,
  type EvidenceCandidate,
} from "./evidence-gate.js";

const DOC = "11111111-1111-4111-8111-111111111111";
const VER = "22222222-2222-4222-8222-222222222222";

function cand(
  marker: number,
  excerpt: string,
  extras?: Partial<EvidenceCandidate>,
): EvidenceCandidate {
  return {
    marker,
    chunkId: `chunk-${marker}`,
    documentId: DOC,
    versionId: VER,
    versionNumber: 2,
    filename: "msa.pdf",
    title: "Master Agreement",
    location: { kind: "pdf", pageStart: 4, pageEnd: 4 },
    extractionSource: "verbatim",
    sourceExcerpt: excerpt,
    retrievalText: `HEADER_ONLY_${marker}\n${excerpt}`,
    ...extras,
  };
}

describe("releaseAnswerDraft", () => {
  it("releases exact prose quote with snapshot excerpt and location", () => {
    const excerpt = "Liability cap 500 USD.";
    const candidates = [cand(1, excerpt)];
    const draft = `STATUS: ANSWERED\n\nLiability cap 500 USD [1]`;
    const out = releaseAnswerDraft(draft, candidates);
    expect(out.status).toBe("answered");
    expect(out.citations[0]?.verbatimQuote).toBe(excerpt);
    expect(out.citations[0]?.versionNumber).toBe(2);
    expect(out.citations[0]?.location).toEqual({ kind: "pdf", pageStart: 4, pageEnd: 4 });
    expect(out.citations[0]?.verbatimQuote).not.toContain("HEADER_ONLY");
  });

  it("releases a matching pipe table row with unit", () => {
    const excerpt = "| Fee | Rate |\n| --- | --- |\n| Service | 12 kg |";
    const candidates = [cand(1, excerpt)];
    const draft = `STATUS: ANSWERED\n\n| Fee | Rate |\n| --- | --- |\n| Service | 12 kg [1] |`;
    const out = releaseAnswerDraft(draft, candidates);
    expect(out.status).toBe("answered");
  });

  it("accepts a citation before the final period while rejecting an invented condition", () => {
    const excerpt = "Refund requests must be submitted within 30 calendar days.";
    const candidates = [cand(1, excerpt)];
    const supported = releaseAnswerDraft(
      "STATUS: ANSWERED\n\nRefund requests must be submitted within 30 calendar days [1].",
      candidates,
    );
    expect(supported.status).toBe("answered");
    expect(supported.citations[0]?.verbatimQuote).toBe(excerpt);
    expect(releaseAnswerDraft(
      "STATUS: ANSWERED\n\nRefund requests must be submitted within 30 calendar days of purchase [1].",
      candidates,
    ).status).toBe("abstained");
  });

  it("validates prose containing a literal pipe without waiting for another block", () => {
    const line = "Allowed statuses are Open | Closed.";
    const out = releaseAnswerDraft(`STATUS: ANSWERED\n\n${line} [1]`, [cand(1, line)]);
    expect(out.status).toBe("answered");
  });

  it("abstains on table unit mismatch or wrong number", () => {
    const excerpt = "| Fee | Rate |\n| --- | --- |\n| Service | 12 kg |";
    const candidates = [cand(1, excerpt)];
    const unitMismatch = `STATUS: ANSWERED\n\n| Fee | Rate |\n| --- | --- |\n| Service | 12 [1] |`;
    const unitReason = releaseAnswerDraft(unitMismatch, candidates).fallbackReason;
    expect(unitReason === "unsupported_claim" || unitReason === "wrong_number").toBe(true);
    const proseWrong = `STATUS: ANSWERED\n\nThe rate is 99 [1].`;
    expect(releaseAnswerDraft(proseWrong, candidates).fallbackReason).toBe("wrong_number");
  });

  it("abstains on uncited sentence", () => {
    const out = releaseAnswerDraft(
      `STATUS: ANSWERED\n\nNo marker here.`,
      [cand(1, "No marker here.")],
    );
    expect(out.fallbackReason).toBe("uncited_claim");
  });

  it("ignores markers in fence, inline code, links, and escapes", () => {
    const excerpt = "Plain claim text.";
    const candidates = [cand(1, excerpt)];
    const cases = [
      "STATUS: ANSWERED\n\n```\n[1]\n```\n\nPlain claim text.",
      "STATUS: ANSWERED\n\nPlain ` [1] ` claim text.",
      "STATUS: ANSWERED\n\nPlain claim [label](http://x) text.",
      "STATUS: ANSWERED\n\nPlain claim text \\[1\\].",
    ];
    for (const draft of cases) {
      expect(releaseAnswerDraft(draft, candidates).fallbackReason).toBe("uncited_claim");
    }
  });

  it("abstains on unsupported markers even when another sentence quotes", () => {
    const candidates = [cand(1, "Valid line ok.")];
    expect(
      releaseAnswerDraft(`STATUS: ANSWERED\n\nValid line ok [1].\n\nAlso [9].`, candidates)
        .fallbackReason,
    ).toBe("unsupported_marker");
    expect(
      releaseAnswerDraft(`STATUS: ANSWERED\n\nValid line ok [1].\n\nExtra [2].`, candidates)
        .fallbackReason,
    ).toBe("unsupported_marker");
  });

  it("treats malformed status and interrupted as malformed_status", () => {
    const candidates = [cand(1, "x")];
    for (const header of ["STATUS: BOGUS", "STATUS: INTERRUPTED"]) {
      const out = releaseAnswerDraft(`${header}\n\nBody [1].`, candidates);
      expect(out.status).toBe("abstained");
      expect(out.fallbackReason).toBe("malformed_status");
      expect(out.markdown).toBe(STANDARD_ABSTENTION_MARKDOWN);
    }
  });

  it("returns standard abstention without citations on clean STATUS: ABSTAINED", () => {
    const out = releaseAnswerDraft(`STATUS: ABSTAINED\n\nModel tried anyway.`, [cand(1, "x")]);
    expect(out.status).toBe("abstained");
    expect(out.markdown).toBe(STANDARD_ABSTENTION_MARKDOWN);
    expect(out.citations).toEqual([]);
    expect(out.fallbackReason).toBeUndefined();
  });

  it("flags abstained_with_markers when abstained body includes a marker", () => {
    const out = releaseAnswerDraft(`STATUS: ABSTAINED\n\n[1]`, [cand(1, "x")]);
    expect(out.fallbackReason).toBe("abstained_with_markers");
  });

  it("releases a list where each item cites the same source", () => {
    const excerpt =
      "Confidentiality prevents disclosure to unauthorized parties. Integrity keeps information accurate and complete. Availability keeps information accessible when needed.";
    const draft = [
      "STATUS: ANSWERED",
      "",
      "The three aspects are:",
      "",
      "1. **Confidentiality** prevents disclosure to unauthorized parties [1]",
      "2. **Integrity** keeps information accurate and complete [1]",
      "3. **Availability** keeps information accessible when needed [1]",
    ].join("\n");
    const out = releaseAnswerDraft(draft, [cand(1, excerpt)]);
    expect(out.status).toBe("answered");
    expect(out.citations).toHaveLength(1);
  });

  it("rejects a list whose item invents words", () => {
    const excerpt = "Confidentiality prevents disclosure to unauthorized parties.";
    const draft = [
      "STATUS: ANSWERED",
      "",
      "1. **Confidentiality** prevents disclosure to all external auditors [1]",
    ].join("\n");
    expect(releaseAnswerDraft(draft, [cand(1, excerpt)]).status).toBe("abstained");
  });

  it("drops a colon lead-in that states no fact", () => {
    const excerpt = "Refund requests must be submitted within 30 calendar days.";
    const draft = `STATUS: ANSWERED\n\nHere is what the policy says:\n\nRefund requests must be submitted within 30 calendar days [1]`;
    const out = releaseAnswerDraft(draft, [cand(1, excerpt)]);
    expect(out.status).toBe("answered");
    expect(out.markdown).not.toContain("Here is what");
  });

  it("still rejects an uncited claim that does not end in a colon", () => {
    const out = releaseAnswerDraft(
      `STATUS: ANSWERED\n\nThis is an invented summary of the policy.\n\nLiability cap 500 USD [1]`,
      [cand(1, "Liability cap 500 USD.")],
    );
    expect(out.fallbackReason).toBe("uncited_claim");
  });

  it("accepts bold emphasis around an exact quote but not invented words", () => {
    const excerpt = "Liability cap 500 USD.";
    expect(
      releaseAnswerDraft(`STATUS: ANSWERED\n\n**Liability cap 500 USD** [1]`, [cand(1, excerpt)]).status,
    ).toBe("answered");
    expect(
      releaseAnswerDraft(`STATUS: ANSWERED\n\n**Liability cap 900 USD** [1]`, [cand(1, excerpt)])
        .fallbackReason,
    ).toBe("wrong_number");
  });

  it("releases a multi-row table citing several sources", () => {
    const left = cand(1, "| Fee | Rate |\n| --- | --- |\n| Service | 12 kg |");
    const right = cand(2, "| Fee | Rate |\n| --- | --- |\n| Support | 4 kg |", { chunkId: "chunk-2" });
    const draft = [
      "STATUS: ANSWERED",
      "",
      "| Fee | Rate |",
      "| --- | --- |",
      "| Service | 12 kg [1] |",
      "| Support | 4 kg [2] |",
    ].join("\n");
    const out = releaseAnswerDraft(draft, [left, right]);
    expect(out.status).toBe("answered");
    expect(out.citations.map((c) => c.marker)).toEqual([1, 2]);
  });

  it("releases conflict_flagged for two-row Issue/Value table", () => {    const left = cand(1, "Cap is 10% for refunds.");
    const right = cand(2, "Cap is 20% for refunds.", {
      chunkId: "chunk-2",
      filename: "refund.pdf",
    });
    const draft = `STATUS: CONFLICT\n\n| Issue | Value |\n| --- | --- |\n| Cap | 10% [1] |\n| Cap | 20% [2] |`;
    const out = releaseAnswerDraft(draft, [left, right]);
    expect(out.status).toBe("conflict_flagged");
    expect(out.citations).toHaveLength(2);
    expect(out.conflictPair?.left.value).toBe("10%");
    expect(out.conflictPair?.right.value).toBe("20%");
  });

  it("abstains same_value_conflict when values match", () => {
    const left = cand(1, "Cap is 10%.");
    const right = cand(2, "Cap is 10% too.", { chunkId: "chunk-2" });
    const draft = `STATUS: CONFLICT\n\n| Issue | Value |\n| --- | --- |\n| Cap | 10% [1] |\n| Cap | 10% [2] |`;
    expect(releaseAnswerDraft(draft, [left, right]).fallbackReason).toBe("same_value_conflict");
  });

  it("abstains conflict_unpaired for prose conflict", () => {
    const draft = `STATUS: CONFLICT\n\nSources disagree [1] and [2].`;
    expect(
      releaseAnswerDraft(draft, [cand(1, "a"), cand(2, "b", { chunkId: "chunk-2" })]).fallbackReason,
    ).toBe("conflict_unpaired");
  });

  it("abstains when a number is not in the cited excerpt", () => {
    const out = releaseAnswerDraft(
      `STATUS: ANSWERED\n\nThe total is 404 [1].`,
      [cand(1, "The total is 200.")],
    );
    expect(out.fallbackReason).toBe("wrong_number");
  });

  it("does not treat a shorter number as support for a longer one", () => {
    const out = releaseAnswerDraft(`STATUS: ANSWERED\n\nThe fee is 10 [1]`, [
      cand(1, "The fee is 100."),
    ]);
    expect(out.status).toBe("abstained");
    expect(out.fallbackReason).toBe("wrong_number");
    expect(out.citations).toEqual([]);
  });

  it("allows a connective before an exact excerpt span", () => {
    const excerpt = "Liability cap 500 USD.";
    const out = releaseAnswerDraft(`STATUS: ANSWERED\n\nThe Liability cap 500 USD [1]`, [
      cand(1, excerpt),
    ]);
    expect(out.status).toBe("answered");
    expect(out.citations[0]?.verbatimQuote).toBe(excerpt);
  });

  it("abstains when the only support is retrieval text", () => {
    const out = releaseAnswerDraft(`STATUS: ANSWERED\n\nHeading: Title [1]`, [
      cand(1, "Body only.", { retrievalText: "Heading: Title\nBody only." }),
    ]);
    expect(out.status).toBe("abstained");
    expect(out.fallbackReason).toBe("unsupported_claim");
    expect(out.citations).toEqual([]);
  });

  it("does not count a marker nested inside a link label", () => {
    const out = releaseAnswerDraft(
      `STATUS: ANSWERED\n\nThe fee is 12% [note [1]](http://example.test).`,
      [cand(1, "The fee is 12%.")],
    );
    expect(out.fallbackReason).toBe("uncited_claim");
  });

  it("does not count an image marker", () => {
    const out = releaseAnswerDraft(
      `STATUS: ANSWERED\n\nLiability cap 500 USD ![1](http://example.test/a.png).`,
      [cand(1, "Liability cap 500 USD.")],
    );
    expect(out.fallbackReason).toBe("uncited_claim");
  });

  it("abstains when a conflict value is empty or the issue is only a word prefix", () => {
    const empty = releaseAnswerDraft(
      `STATUS: CONFLICT\n\n| Issue | Value |\n| --- | --- |\n| Cap | [1] |\n| Cap | 20% [2] |`,
      [cand(1, "Cap is 10%."), cand(2, "Cap is 20%.", { chunkId: "chunk-2" })],
    );
    expect(empty.status).toBe("abstained");
    expect(empty.fallbackReason).toBe("conflict_unpaired");
    expect(empty.conflictPair).toBeUndefined();

    const prefix = releaseAnswerDraft(
      `STATUS: CONFLICT\n\n| Issue | Value |\n| --- | --- |\n| Cap | 10% [1] |\n| Cap | 20% [2] |`,
      [
        cand(1, "Capital charge is 10%."),
        cand(2, "Capital charge is 20%.", { chunkId: "chunk-2" }),
      ],
    );
    expect(prefix.fallbackReason).toBe("conflict_unpaired");
  });
});

describe("releaseExtractiveAnswer", () => {
  const excerpt = "Refund requests must be submitted within 30 calendar days.";
  const candidates = [cand(1, excerpt)];

  it("accepts an exact passage and emits a cited paragraph", () => {
    const out = releaseExtractiveAnswer(
      JSON.stringify({ passages: [{ marker: 1, text: excerpt }] }),
      candidates,
    );
    expect(out.status).toBe("answered");
    expect(out.markdown).toBe(`${excerpt} [1]`);
    expect(out.citations).toHaveLength(1);
  });

  it("tolerates a ```json fence around the object", () => {
    const reply = ["```json", JSON.stringify({ passages: [{ marker: 1, text: excerpt }] }), "```"].join("\n");
    expect(releaseExtractiveAnswer(reply, candidates).status).toBe("answered");
  });

  it("abstains on invented words, unknown markers, empty passages, or prose", () => {
    for (const reply of [
      JSON.stringify({ passages: [{ marker: 1, text: `${excerpt} unless waived.` }] }),
      JSON.stringify({ passages: [{ marker: 2, text: excerpt }] }),
      JSON.stringify({ passages: [] }),
      "not json at all",
    ]) {
      expect(releaseExtractiveAnswer(reply, candidates).status).toBe("abstained");
    }
  });
});
