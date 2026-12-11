import { EMBEDDING_DIMENSIONS } from "../ingest/embeddings.js";

function hashKey(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Deterministic 1536-d vector for eval fixtures (not committed raw arrays). */
export function deterministicEmbedding(key: string, slot = 0): number[] {
  const values = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);
  const base = hashKey(`${key}:${slot}`) % EMBEDDING_DIMENSIONS;
  values[base] = 1;
  const secondary = (base + 1 + (slot % 7)) % EMBEDDING_DIMENSIONS;
  values[secondary] = 0.05 * ((slot % 5) + 1);
  return values;
}