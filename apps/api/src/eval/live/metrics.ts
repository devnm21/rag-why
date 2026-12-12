import { chunkRelevantToAny, chunkRelevantToSpan, type GoldSpan, type RankedChunk } from "./span-match.js";

export type RankingScores = {
  /** Fraction of gold spans covered by at least one chunk in the top k. */
  recallAt8: number;
  recallAt25: number;
  /** 1 when at least one gold span is covered in the top 8. */
  hitAt8: number;
  mrr: number;
  ndcgAt8: number;
  /** Fraction of the returned top 8 that carries gold evidence. */
  precisionAt8: number;
};

function coveredFraction(ranked: readonly RankedChunk[], spans: readonly GoldSpan[], k: number): number {
  const top = ranked.slice(0, k);
  const covered = spans.filter((span) => top.some((chunk) => chunkRelevantToSpan(chunk, span)));
  return covered.length / spans.length;
}

/** Scores one ranked list for an answerable question (spans.length > 0). */
export function scoreRanking(ranked: readonly RankedChunk[], spans: readonly GoldSpan[]): RankingScores {
  const relevance = ranked.slice(0, 25).map((chunk) => chunkRelevantToAny(chunk, spans));

  const firstRelevant = relevance.findIndex(Boolean);
  const top8 = relevance.slice(0, 8);

  let dcg = 0;
  top8.forEach((isRelevant, index) => {
    if (isRelevant) {
      dcg += 1 / Math.log2(index + 2);
    }
  });
  const idealCount = Math.min(8, spans.length);
  let idcg = 0;
  for (let index = 0; index < idealCount; index += 1) {
    idcg += 1 / Math.log2(index + 2);
  }

  const returned = top8.length;
  return {
    recallAt8: coveredFraction(ranked, spans, 8),
    recallAt25: coveredFraction(ranked, spans, 25),
    hitAt8: coveredFraction(ranked, spans, 8) > 0 ? 1 : 0,
    mrr: firstRelevant >= 0 ? 1 / (firstRelevant + 1) : 0,
    ndcgAt8: idcg === 0 ? 0 : dcg / idcg,
    precisionAt8: returned === 0 ? 0 : top8.filter(Boolean).length / returned,
  };
}

/** True when any returned chunk carries text the question forbids (for example a superseded version). */
export function leaksForbidden(
  ranked: readonly RankedChunk[],
  forbidden: readonly GoldSpan[] | undefined,
  k = 8,
): boolean {
  if (!forbidden || forbidden.length === 0) {
    return false;
  }
  return ranked.slice(0, k).some((chunk) => chunkRelevantToAny(chunk, forbidden));
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? Number.NaN : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export type Aggregate = RankingScores & { n: number };

export function aggregate(rows: readonly RankingScores[]): Aggregate {
  return {
    n: rows.length,
    recallAt8: mean(rows.map((r) => r.recallAt8)),
    recallAt25: mean(rows.map((r) => r.recallAt25)),
    hitAt8: mean(rows.map((r) => r.hitAt8)),
    mrr: mean(rows.map((r) => r.mrr)),
    ndcgAt8: mean(rows.map((r) => r.ndcgAt8)),
    precisionAt8: mean(rows.map((r) => r.precisionAt8)),
  };
}
