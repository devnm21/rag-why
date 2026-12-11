import type { EvidenceCandidate } from "./evidence-gate.js";

export const CHAT_HIT_POOL_LIMIT = 50;
export const CHAT_FINAL_MARKER_LIMIT = 8;

export type PoolHit = {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  filename: string;
  title: string;
  location: EvidenceCandidate["location"];
  extractionSource: EvidenceCandidate["extractionSource"];
  sourceExcerpt: string;
  retrievalText: string;
};

function uniqueHits(hits: readonly PoolHit[]): PoolHit[] {
  const seen = new Set<string>();
  const ordered: PoolHit[] = [];
  for (const hit of hits) {
    if (seen.has(hit.chunkId)) {
      continue;
    }
    seen.add(hit.chunkId);
    ordered.push(hit);
  }
  return ordered;
}

export function isExactHitPermutation(
  candidate: readonly string[],
  hitIds: readonly string[],
): boolean {
  if (candidate.length !== hitIds.length) {
    return false;
  }
  const expected = new Set(hitIds);
  if (expected.size !== hitIds.length) {
    return false;
  }
  const seen = new Set<string>();
  for (const id of candidate) {
    if (!expected.has(id) || seen.has(id)) {
      return false;
    }
    seen.add(id);
  }
  return seen.size === hitIds.length;
}

/**
 * `hitsInRrfOrder` is the returned pool (marker 0 when the pool is wider than 8).
 * A provider list is accepted only when it is a permutation of those hit ids.
 * Markers 1..n are assigned after the final slice.
 */
export function selectFinalHits(
  hitsInRrfOrder: readonly PoolHit[],
  rerankedIds: readonly string[] | null,
  limit = CHAT_FINAL_MARKER_LIMIT,
): EvidenceCandidate[] {
  const hits = uniqueHits(hitsInRrfOrder);
  const hitIds = hits.map((hit) => hit.chunkId);
  const useRerank = rerankedIds !== null && isExactHitPermutation(rerankedIds, hitIds);
  const order = useRerank ? [...rerankedIds] : hitIds;
  const byId = new Map(hits.map((hit) => [hit.chunkId, hit]));
  const selected = order.slice(0, limit);
  const evidence: EvidenceCandidate[] = [];
  for (let index = 0; index < selected.length; index += 1) {
    const hit = byId.get(selected[index] ?? "");
    if (!hit) {
      continue;
    }
    evidence.push({
      marker: index + 1,
      chunkId: hit.chunkId,
      documentId: hit.documentId,
      versionId: hit.versionId,
      versionNumber: hit.versionNumber,
      filename: hit.filename,
      title: hit.title,
      location: hit.location,
      extractionSource: hit.extractionSource,
      sourceExcerpt: hit.sourceExcerpt,
      retrievalText: hit.retrievalText,
    });
  }
  return evidence;
}
