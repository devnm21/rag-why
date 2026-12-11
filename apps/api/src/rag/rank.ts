export const RRF_K = 60;
export const FINAL_CANDIDATE_LIMIT = 8;

export type RankedHit = {
  chunkId: string;
  score: number;
  marker: number;
};

function dedupeStable(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (id.length === 0) {
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function rankMap(ids: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  ids.forEach((id, index) => {
    map.set(id, index + 1);
  });
  return map;
}

function computeRrfScore(denseRank: number | undefined, lexicalRank: number | undefined): number {
  const denominators: number[] = [];
  if (denseRank !== undefined) {
    denominators.push(RRF_K + denseRank);
  }
  if (lexicalRank !== undefined) {
    denominators.push(RRF_K + lexicalRank);
  }
  denominators.sort((a, b) => a - b);
  let sum = 0;
  for (const denom of denominators) {
    sum += 1 / denom;
  }
  return sum;
}

function compareChunkId(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function isAcceptedRerank(
  rerankedIds: readonly string[],
  knownIds: ReadonlySet<string>,
): boolean {
  if (knownIds.size === 0) {
    return rerankedIds.length === 0;
  }
  if (rerankedIds.length === 0 || rerankedIds.length !== knownIds.size) {
    return false;
  }
  const seen = new Set<string>();
  for (const id of rerankedIds) {
    if (id.length === 0 || !knownIds.has(id) || seen.has(id)) {
      return false;
    }
    seen.add(id);
  }
  return true;
}

export function rankRetrievalCandidates(input: {
  denseIds: readonly string[];
  lexicalIds: readonly string[];
  rerankedIds?: readonly string[] | null;
  limit?: number;
}): RankedHit[] {
  const limit = input.limit ?? FINAL_CANDIDATE_LIMIT;
  const dense = dedupeStable(input.denseIds);
  const lexical = dedupeStable(input.lexicalIds);
  const denseRanks = rankMap(dense);
  const lexicalRanks = rankMap(lexical);

  const known = new Set<string>();
  for (const id of dense) {
    known.add(id);
  }
  for (const id of lexical) {
    known.add(id);
  }

  const fused: Array<{ chunkId: string; score: number }> = [];
  for (const chunkId of known) {
    fused.push({
      chunkId,
      score: computeRrfScore(denseRanks.get(chunkId), lexicalRanks.get(chunkId)),
    });
  }

  fused.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return compareChunkId(a.chunkId, b.chunkId);
  });

  let ordered = fused;
  const reranked = input.rerankedIds;
  if (reranked != null) {
    const knownSet = new Set(fused.map((row) => row.chunkId));
    if (isAcceptedRerank(reranked, knownSet)) {
      const scoreById = new Map(fused.map((row) => [row.chunkId, row.score]));
      ordered = reranked.map((chunkId) => ({
        chunkId,
        score: scoreById.get(chunkId) ?? 0,
      }));
    }
  }

  return ordered.slice(0, limit).map((row, index) => ({
    chunkId: row.chunkId,
    score: row.score,
    marker: index + 1,
  }));
}