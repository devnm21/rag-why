# Unit 04 — Hybrid Retrieval, Grounded Chat, and `pnpm eval`

## Retrieval and evidence

Pure TypeScript modules under `apps/api/src/rag/` and owner-scoped retrieval in `apps/api/src/repos/retrieval.ts`:

- **RRF fusion** (`rankRetrievalCandidates`, K=60, limit 8) with optional rerank permutation validation. No provider call.
- **Evidence prompt** (`renderEvidencePrompt`, `renderScopedEvidencePrompt`) with tag-breakout escaping. Scoped render keeps only candidates whose version is the selected active version. Header-source text is not copied into the prompt.
- **Answer gate** (`releaseAnswerDraft`) with optional `headerSources`. Those sources are not citation markers. `verbatimQuote` stays the candidate `sourceExcerpt`.
- **Quote-aware table parsing** (`table-evidence.ts`). CSV uses `parseCsvRecords` plus `decodeCsvFields`.
- **Hybrid retrieval** (`retrieveScopedChunks`): one `REPEATABLE READ` transaction, scope checks, dense and lexical legs, exact dense fallback, and a bounded header prefetch.

**Still out of scope:** query condensation, reranker provider calls, send/retry SSE, and the full `pnpm eval` CLI. `apps/api/eval/retrieval-fixture.json` is a no-model fusion check run by `apps/api/src/eval/retrieval-scorer.test.ts`. Root `pnpm eval` is not wired for this slice.

## Scoped retrieval transaction

`retrieveScopedChunks(userId, documentIds, { text, embedding }, db, hooks?)` takes `userId` first. The caller injects the embedding. The transaction does not call the network.

1. Empty `documentIds` is `400 INVALID_SCOPE`. Blank query text, a non-finite embedding, or a length other than 1536 is `400 INVALID_RETRIEVAL_QUERY`. Values are not coerced. Invalid UUID, a missing id, or another tenant's id is `404 NOT_FOUND` with message `Document not found` and no title, filename, or id detail. An owned document whose `active_version_id` is null or whose active status is not exactly `ready` is `409 SCOPE_NOT_READY` with message `Document is not ready`. A mix of missing or foreign ids with an owned unready id is `404` (missing is checked before `409`).
2. Document ids are deduped in first-seen order. Empty scope does not search the vault.
3. `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` on that connection. Production never sets `enable_seqscan`.
4. Scope rows come from `documents` plus the active version for that owner. `hooks.onScopeResolved` runs after that read and before chunk recall, so a test can commit a version swap on another connection. This call still uses the snapshot pairs. A later call sees the new active version.
5. **Dense leg:** `active_document_chunks` only, filtered by `user_id` and the resolved `(document_id, version_id)` pairs, non-blank `source_excerpt`, non-null `embedding`. Cosine distance is `embedding <=> query`. A materialized CTE takes the ANN shortlist of 25, then the outer query re-sorts that shortlist by exact distance ascending, chunk id ascending, before ranks are assigned. Count, exact fallback, lexical search, hit load, and header prefetch use the same view and the same owner and pair filter.
6. **Exact fallback:** only when the scoped embedded citable count is `<= 64` and the ANN shortlist is shorter than `min(25, count)`. The fallback is `ORDER BY embedding <=> query, id LIMIT 25` on that same view filter.
7. **Lexical leg:** English `websearch_to_tsquery` on the generated `content` tsvector, top 25, `ts_rank_cd` descending, chunk id ascending. The raw query is not pre-stemmed. An empty tsquery matches nothing (`query::text <> ''`). Tokens matching `/[A-Za-z0-9]*[0-9][A-Za-z0-9-]*/g` must also occur as case-insensitive substrings (`position` on `lower(text)`). Rows that contain every such identifier are placed ahead of stem-only matches. Returned ids are chunk primary keys.
8. Both id lists go to `rankRetrievalCandidates`. Ties break by chunk id. An empty fusion returns `[]`.
9. Hits are loaded from `active_document_chunks` for this `user_id`. Null or blank `source_excerpt` is skipped and is never copied from `text`. Invalid `source_location` or `extraction_source` is skipped. Each hit carries `chunkId`, `documentId`, `versionId`, `versionNumber`, `title`, `originalFilename`, `sourceExcerpt`, `retrievalText`, a parsed `SourceLocation`, `extractionSource` (`verbatim` or `vision_extracted`), and the fusion marker.
10. When a hit has no local header, the same transaction loads at most 8 preceding chunks in that user, document, and version (`chunk_index` descending). Header proof is their `source_excerpt` only. They are passed as `headerSources`, not as citation markers.

### Exact dense fallback threshold

Measured on this machine: disposable database, random 1536-d vectors, one warmup, then five client timings of `ORDER BY embedding <=> $1::vector LIMIT 25`. Medians:

| N | Median ms |
| --- | --- |
| 16 | 2.04 |
| 32 | 2.06 |
| 64 | 2.10 |

Every measured N is at or under 15ms, so the cap is **64** (`EXACT_DENSE_FALLBACK_THRESHOLD`). A second five-run pass stayed under 3ms. An earlier pass reported 6.45 / 16.55 / 5.7 ms and was not used; 16.55ms at N=32 did not reproduce. The benchmark script is not part of `pnpm test`.

### EXPLAIN (local Postgres, same dense SQL builder)

Postgres inlines `active_document_chunks`, so plans name `document_chunks`, `documents`, and `document_versions`.

- **1 chunk, seq scans left on:** nested-loop index scan on `document_chunks_user_version_idx`, then `documents` and `document_versions`, then a sort by distance. No `document_chunks_embedding_hnsw_idx`.
- **1 chunk, `SET LOCAL enable_seqscan = off`:** the same btree plan. Still no HNSW index.
- **3000 chunks, after `ANALYZE`, seq scans left on:** the production statement uses `Index Scan using document_chunks_embedding_hnsw_idx` with `Order By: embedding <=> query` and `user_id` in the filter, joined to `documents` and `document_versions`. Those two small tables are seq-scanned. The outer sort reorders the CTE by distance and id.
- **3000 chunks, seq scans off:** the same HNSW index scan. `documents` and `document_versions` switch to index scans.
- **Separate probe, not used for recall:** `EXPLAIN` of `document_chunks` filtered only by `user_id`, with seq scans off, is `Index Scan using document_chunks_embedding_hnsw_idx`. That plan has no `document_versions` join.

`SET LOCAL hnsw.iterative_scan = 'relaxed_order'` is set in the explain transaction. The plan text does not print that GUC. The HNSW node filters `user_id` after the order-by, which is why the GUC is set.

## Evidence parsing

- **CSV:** logical records from `parseCsvRecords`, then `decodeCsvFields` (quoted commas, doubled quotes, newlines inside quotes). A local header exists only when `location.kind === 'csv'` and `rowStart === 1`, and it is the first logical record only. `rowStart > 1` is body-only. A `Columns:` prefix in `retrievalText` is not a header.
- **Pipe tables:** a real delimiter row is required (at least three dashes per column, optional colons). Header, delimiter, and every body row must share one column count. `\|` is one cell character, not a break. Bare pipe lines are not a header.
- **Continuation:** local source headers win. Otherwise a header may come from `headerSources` with the same `documentId` and `versionId` whose column count matches the body. Conflicting peer headers abstain. A retrieval echo (`Columns:` or a pipe header plus delimiter) that disagrees with that header abstains. A missing header abstains. The citation location and `verbatimQuote` stay on the target row. A continuation header may satisfy a column-name check and does not invent cell values; conflict values still have to occur in the cited `sourceExcerpt`.

## Answer gate

Status header, markers, prose and table checks, and the conflict table are unchanged. Table checks call `resolveSourceTable(candidate, headerSources)`.

## Later Unit 04 behavior (not built here)

Multi-turn query condensation, listwise reranker provider, send/retry SSE, and the full `pnpm eval` benchmark CLI.

## Depends on

Unit 03 chunk persistence, `active_document_chunks`, and embeddings.

## Done when (this slice)

`pnpm typecheck`, `pnpm test`, and `pnpm build` pass, and the transaction, query, and evidence behavior above match the code. Full-unit chat and `pnpm eval` remain open.
