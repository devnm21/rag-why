import { describe, expect, it } from "vitest";
import type { PoolHit } from "./select-final-hits.js";
import { selectFinalHits } from "./select-final-hits.js";

function hit(chunkId: string): PoolHit {
  return {
    chunkId,
    documentId: "doc",
    versionId: "ver",
    versionNumber: 1,
    filename: "policy.pdf",
    title: "Policy",
    location: { kind: "pdf", pageStart: 1, pageEnd: 1 },
    extractionSource: "verbatim",
    sourceExcerpt: `excerpt ${chunkId}`,
    retrievalText: `retrieval ${chunkId}`,
  };
}

describe("selectFinalHits", () => {
  it("accepts a permutation of the returned hits and assigns markers after the slice", () => {
    const hits = [hit("a"), hit("b"), hit("c")];
    const selected = selectFinalHits(hits, ["c", "a", "b"]);
    expect(selected.map((row) => row.chunkId)).toEqual(["c", "a", "b"]);
    expect(selected.map((row) => row.marker)).toEqual([1, 2, 3]);
  });

  it("keeps RRF order when the provider list is not a permutation of the hits", () => {
    const hits = [hit("a"), hit("b"), hit("c")];
    const selected = selectFinalHits(hits, ["b", "a"]);
    expect(selected.map((row) => row.chunkId)).toEqual(["a", "b", "c"]);
    expect(selected.map((row) => row.marker)).toEqual([1, 2, 3]);
  });

  it("assigns markers 1 through 8 only after limiting the final hits", () => {
    const hits = Array.from({ length: 9 }, (_, index) => hit(`id-${index}`));
    const selected = selectFinalHits(
      hits,
      hits.map((row) => row.chunkId),
    );
    expect(selected).toHaveLength(8);
    expect(selected.map((row) => row.marker)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(selected.some((row) => row.marker === 0)).toBe(false);
  });
});
