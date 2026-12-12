import { describe, expect, it } from "vitest";
import { aggregate, leaksForbidden, scoreRanking } from "./metrics.js";
import type { GoldSpan, RankedChunk } from "./span-match.js";

const spans: GoldSpan[] = [
  { doc: "d", version: 1, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "alpha fact" },
  { doc: "d", version: 1, location: { kind: "text", lineStart: 50, lineEnd: 50 }, quote: "beta fact" },
];

function c(id: string, line: number, excerpt: string, version = 1): RankedChunk {
  return {
    chunkId: id,
    docKey: "d",
    version,
    location: { kind: "text", lineStart: line, lineEnd: line },
    extractionSource: "verbatim",
    sourceExcerpt: excerpt,
  };
}

describe("scoreRanking", () => {
  it("scores a perfect ranking", () => {
    const ranked = [c("a", 1, "alpha fact"), c("b", 50, "beta fact")];
    const s = scoreRanking(ranked, spans);
    expect(s.recallAt8).toBe(1);
    expect(s.mrr).toBe(1);
    expect(s.ndcgAt8).toBeCloseTo(1, 5);
    expect(s.precisionAt8).toBe(1);
  });

  it("requires all spans for full recall and gives reciprocal rank of the first hit", () => {
    const ranked = [c("x", 99, "noise"), c("a", 1, "alpha fact")];
    const s = scoreRanking(ranked, spans);
    expect(s.recallAt8).toBe(0.5);
    expect(s.hitAt8).toBe(1);
    expect(s.mrr).toBe(0.5);
    expect(s.precisionAt8).toBe(0.5);
  });

  it("separates recall at 8 from recall at 25", () => {
    const filler = Array.from({ length: 9 }, (_, i) => c(`f${i}`, 200 + i, "noise"));
    const ranked = [...filler, c("a", 1, "alpha fact"), c("b", 50, "beta fact")];
    const s = scoreRanking(ranked, spans);
    expect(s.recallAt8).toBe(0);
    expect(s.recallAt25).toBe(1);
    expect(s.hitAt8).toBe(0);
  });
});

describe("leaksForbidden", () => {
  it("detects a superseded-version chunk in the top 8", () => {
    const forbidden: GoldSpan[] = [
      { doc: "d", version: 1, location: { kind: "text", lineStart: 1, lineEnd: 1 }, quote: "old fee 320" },
    ];
    expect(leaksForbidden([c("old", 1, "old fee 320", 1)], forbidden)).toBe(true);
    expect(leaksForbidden([c("new", 1, "new fee 350", 2)], forbidden)).toBe(false);
    expect(leaksForbidden([c("old", 1, "old fee 320", 1)], undefined)).toBe(false);
  });
});

describe("aggregate", () => {
  it("averages scores", () => {
    const a = scoreRanking([c("a", 1, "alpha fact"), c("b", 50, "beta fact")], spans);
    const b = scoreRanking([c("x", 9, "noise")], spans);
    const agg = aggregate([a, b]);
    expect(agg.n).toBe(2);
    expect(agg.recallAt8).toBe(0.5);
  });
});
