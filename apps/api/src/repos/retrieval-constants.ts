/** Largest measured N at or under the 64-row cap whose exact-scan median is <= 15ms. */
export const EXACT_DENSE_FALLBACK_THRESHOLD = 64;

/**
 * Median client ms for `ORDER BY embedding <=> $1::vector LIMIT 25`
 * on local Postgres, five runs after one warmup (N = 16 / 32 / 64).
 */
export const EXACT_DENSE_BENCHMARK_MEDIANS_MS: Readonly<Record<16 | 32 | 64, number>> = {
  16: 2.04,
  32: 2.06,
  64: 2.1,
};
