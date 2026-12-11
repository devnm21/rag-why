import { describe, expect, it } from "vitest";
import { RRF_K, rankRetrievalCandidates } from "./rank.js";

describe("rankRetrievalCandidates", () => {
  it("dedupes duplicate ids inside a leg and keeps first rank", () => {
    const hits = rankRetrievalCandidates({
      denseIds: ["b", "a", "b"],
      lexicalIds: [],
      limit: 8,
    });
    expect(hits).toHaveLength(2);
    expect(hits[0]?.chunkId).toBe("b");
    expect(hits[0]?.score).toBeCloseTo(1 / (RRF_K + 1));
    expect(hits[1]?.chunkId).toBe("a");
    expect(hits[1]?.score).toBeCloseTo(1 / (RRF_K + 2));
  });

  it("scores a single first-place id as 1/61", () => {
    const hits = rankRetrievalCandidates({
      denseIds: ["only"],
      lexicalIds: [],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.score).toBeCloseTo(1 / 61);
    expect(hits[0]?.marker).toBe(1);
  });

  it("handles one empty leg", () => {
    const hits = rankRetrievalCandidates({
      denseIds: [],
      lexicalIds: ["x"],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.chunkId).toBe("x");
  });

  it("returns empty when both legs are empty", () => {
    expect(rankRetrievalCandidates({ denseIds: [], lexicalIds: [] })).toEqual([]);
  });

  it("breaks cross-leg ties by chunkId ascending", () => {
    const hits = rankRetrievalCandidates({
      denseIds: ["b"],
      lexicalIds: ["a"],
    });
    expect(hits.map((h) => h.chunkId)).toEqual(["a", "b"]);
    expect(hits[0]?.score).toBeCloseTo(hits[1]?.score ?? 0);
  });

  it("limits to eight fused ids with markers 1..8", () => {
    const dense = Array.from({ length: 10 }, (_, i) => `id-${String(i).padStart(2, "0")}`);
    const hits = rankRetrievalCandidates({ denseIds: dense, lexicalIds: [] });
    expect(hits).toHaveLength(8);
    expect(hits.map((h) => h.marker)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("accepts a valid rerank permutation, reorders, and keeps RRF scores", () => {
    const dense = ["c", "b", "a"];
    const fused = rankRetrievalCandidates({ denseIds: dense, lexicalIds: dense });
    const reranked = ["a", "c", "b"];
    const hits = rankRetrievalCandidates({
      denseIds: dense,
      lexicalIds: dense,
      rerankedIds: reranked,
      limit: 8,
    });
    expect(hits.map((h) => h.chunkId)).toEqual(["a", "c", "b"]);
    const byId = new Map(fused.map((h) => [h.chunkId, h.score]));
    for (const hit of hits) {
      expect(hit.score).toBeCloseTo(byId.get(hit.chunkId) ?? 0);
    }
  });

  it("falls back to RRF when reranker has duplicates, missing ids, or unknown ids", () => {
    const dense = ["a", "b", "c"];
    const base = rankRetrievalCandidates({ denseIds: dense, lexicalIds: [] });
    expect(
      rankRetrievalCandidates({ denseIds: dense, lexicalIds: [], rerankedIds: ["a", "a", "b"] }).map(
        (h) => h.chunkId,
      ),
    ).toEqual(base.map((h) => h.chunkId));
    expect(
      rankRetrievalCandidates({ denseIds: dense, lexicalIds: [], rerankedIds: ["a", "b"] }).map(
        (h) => h.chunkId,
      ),
    ).toEqual(base.map((h) => h.chunkId));
    expect(
      rankRetrievalCandidates({ denseIds: dense, lexicalIds: [], rerankedIds: ["a", "b", "z"] }).map(
        (h) => h.chunkId,
      ),
    ).toEqual(base.map((h) => h.chunkId));
  });

  it("keeps a valid rerank order and still limits to eight markers", () => {
    const dense = Array.from({ length: 10 }, (_, i) => `id-${String(i).padStart(2, "0")}`);
    const hits = rankRetrievalCandidates({
      denseIds: dense,
      lexicalIds: [],
      rerankedIds: [...dense].reverse(),
    });
    expect(hits).toHaveLength(8);
    expect(hits[0]?.chunkId).toBe("id-09");
    expect(hits.map((hit) => hit.marker)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("limit zero yields empty hits", () => {
    expect(
      rankRetrievalCandidates({ denseIds: ["a"], lexicalIds: [], limit: 0 }),
    ).toEqual([]);
  });
});