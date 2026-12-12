# Unit 04 — Hybrid Retrieval, Grounded Chat, and `pnpm eval`

## Retrieval and evidence

Pure TypeScript modules under `apps/api/src/rag/` and owner-scoped retrieval in `apps/api/src/repos/retrieval.ts`:

- **RRF fusion** (`rankRetrievalCandidates`, K=60, limit 8) with optional rerank permutation validation. No provider call.
- **Evidence prompt** (`renderEvidencePrompt`, `renderScopedEvidencePrompt`) with tag-breakout escaping. Scoped render keeps only candidates whose version is the selected active version. Header-source text is not copied into the prompt.
- **Answer gate** (`releaseAnswerDraft`) with optional `headerSources`. Those sources are not citation markers. `verbatimQuote` stays the candidate `sourceExcerpt`.
- **Quote-aware table parsing** (`table-evidence.ts`). CSV uses `parseCsvRecords` plus `decodeCsvFields`.
- **Hybrid retrieval** (`retrieveScopedChunks`): one `REPEATABLE READ` transaction, scope checks, dense and lexical legs, exact dense fallback, and a bounded header prefetch.

Query condensation, listwise rerank, and send/retry SSE are specified in the conversation section below. `apps/api/eval/retrieval-fixture.json` remains a no-model fusion check in `apps/api/src/eval/retrieval-scorer.test.ts`. Root `pnpm eval` builds `@rag/shared` then runs `apps/api/src/eval/cli.ts` (disposable `rag_why_eval_*` database, no root `.env`).

First turns search the original question. Later turns may use a single-line rewrite that preserves identifiers. A rewrite that contains a formatted answer falls back to the original question. A PostgreSQL text-query complexity error rolls back only the full-text search savepoint, preserving the vector and exact-identifier hits.

### Retrieval shortlist options

`retrieveScopedChunks(..., options?)` extends the existing optional object (same fifth argument as `onScopeResolved` hooks):

- `candidateLimit?: number` — integer **1–50** only; omitted means **8** (`FINAL_CANDIDATE_LIMIT`). Invalid values throw `400 INVALID_RETRIEVAL_QUERY` (no coercion).
- `includeLegRankings?: boolean` — default `false`. When `true`, the result adds `legRankings` with `denseIds`, `lexicalIds`, and `scope` (`documents` active pairs in request order, `citableEmbeddedCount`).
- Dense and lexical legs stay at **25** each (`denseAnnSelect` / `denseExactSelect` unchanged). `candidateLimit` only slices fused output via `rankRetrievalCandidates({ ..., limit })` (max fused pool **50**).
- **Markers:** default / `candidateLimit` 8 → fusion markers **1..n**. `candidateLimit` **> 8** → hydrated hits use **marker 0** (not citation markers; chat assigns markers after rerank + slice to 8). `headerSources` unchanged.
- **Bounded embedded count:** exact fallback uses a count of at most **65** rows (`LIMIT EXACT_DENSE_FALLBACK_THRESHOLD + 1` with the same scope predicates). Count **65** means more than **64** embedded citable chunks; otherwise the count is exact.

## Scoped retrieval transaction

`retrieveScopedChunks(userId, documentIds, { text, embedding }, db, options?)` takes `userId` first. The caller injects the embedding. The transaction does not call the network. `options.onScopeResolved` still runs after scope resolution and before chunk recall.

1. Empty `documentIds` is `400 INVALID_SCOPE`. Blank query text, a non-finite embedding, or a length other than 1536 is `400 INVALID_RETRIEVAL_QUERY`. Values are not coerced. Invalid UUID, a missing id, or another tenant's id is `404 NOT_FOUND` with message `Document not found` and no title, filename, or id detail. An owned document whose `active_version_id` is null or whose active status is not exactly `ready` is `409 SCOPE_NOT_READY` with message `Document is not ready`. A mix of missing or foreign ids with an owned unready id is `404` (missing is checked before `409`).
2. Document ids are deduped in first-seen order. Empty scope does not search the vault.
3. `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` on that connection. Production never sets `enable_seqscan`.
4. Scope rows come from `documents` plus the active version for that owner. `options.onScopeResolved` runs after that read and before chunk recall, so a test can commit a version swap on another connection. This call still uses the snapshot pairs. A later call sees the new active version.
5. **Dense leg:** `active_document_chunks` only, filtered by `user_id` and the resolved `(document_id, version_id)` pairs, non-blank `source_excerpt`, non-null `embedding`. Cosine distance is `embedding <=> query`. A materialized CTE takes the ANN shortlist of 25, then the outer query re-sorts that shortlist by exact distance ascending, chunk id ascending, before ranks are assigned. Count, exact fallback, lexical search, hit load, and header prefetch use the same view and the same owner and pair filter.
6. **Exact fallback:** only when the bounded scoped embedded citable count is `<= 64` and the ANN shortlist is shorter than `min(25, count)`. The fallback is `ORDER BY embedding <=> query, id LIMIT 25` on that same view filter. The count query caps at **65** rows (see shortlist options).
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

## `pnpm eval` (local benchmark CLI)

- **Command:** root `pnpm eval` (exit **0** when hybrid + fixture-rerank core retrieval cases and all grounding gates pass and the disposable DB is dropped; core retrieval miss or failed cleanup → **1**).
- **Admin DB only:** `127.0.0.1` / `localhost`, database name `postgres` only; default `postgresql://postgres:postgres@127.0.0.1:5432/postgres` with one `localhost` retry. No root `.env`, `DATABASE_URL`, or credential logging.
- **Fixture:** deterministic 1536-d embeddings in code; realistic seed rows (CSV quoted body, pipe continuation, identifier, active `v2` with inactive `v1` history, unsupported trap, two-doc conflict, other-tenant isolation). Case expectations in `apps/api/eval/eval-expectations.json`. stdout labels oracle rerank and draft text as fixtures, not model output.
- **Metrics (supervisor re-run on this machine, 2026-12-12):** recall and MRR matched the first run. Latency was lower on the re-run. Answered citations are checked against the expected chunk's document, version, location, and `verbatimQuote`. Conflict citations are checked the same way for both sources.

```
[eval] rerank and draft text are oracle fixtures, not model output.
recall@8 dense=1.000 lexical=1.000 hybrid_rrf=1.000 fixture_rerank=1.000 (denominator: cases with gold; unsupported has no gold)
MRR dense=0.750 lexical=1.000 hybrid_rrf=1.000 fixture_rerank=1.000
retrieveScopedChunks latency_ms min=7.2 median=8.4 max=15.4
grounding outcomes: all gates satisfied in run
PASS eval retrieval and grounding
```

## Conversation send, retry, cancel, and SSE

`POST /api/conversations/:id/messages` body is `AdmitTurnInput`. `POST /api/conversations/:id/messages/retry` body is `RetryTurnInput`. `POST /api/conversations/:id/attempts/:attemptId/cancel` has no body. Mutations require auth and a trusted `Origin`. Unknown conversation ids, including another tenant's, are `404 NOT_FOUND` with message `Conversation not found`. Invalid conversation ids use that same message.

JSON errors are returned before SSE. A missing provider (no complete Azure endpoint+key pair, and no OpenAI key) is `503 PROVIDER_NOT_READY` with message `Chat provider is not configured`. A partial Azure pair is not mixed with an OpenAI key. A missing scope id is `404 NOT_FOUND` with message `Document not found`. An owned document whose active version is not exactly `ready` is `409 SCOPE_NOT_READY` with message `Document is not ready`. The same client turn key and the same question return `200` JSON `{ outcome: "duplicate", turn }` when the attempt is already finished or interrupted, and `{ outcome: "duplicate", deferred: "detail", turn }` while it is running. A different question for that key is `409 CLIENT_TURN_CONFLICT`. A different key while an attempt is running is `409 ATTEMPT_IN_PROGRESS`. Retry of a turn that is not the latest interrupted turn is `409 ATTEMPT_NOT_RETRYABLE`. Cancel of an attempt that is not the current running attempt is `409 ATTEMPT_NOT_CURRENT`. Successful cancel is `200` JSON `{ turn }` with `turn.status` `interrupted`.

Per-user chat quota is enforced on send and retry before SSE starts. `MAX_CHAT_TURNS_PER_HOUR` from `createApp` env (default `60`) is passed into admit/retry repository admission. One durable counter row per Better Auth `user` account lives in `user_chat_hour_quota` (`user_id` PK, `window_start` timestamptz, `turn_count`). The window is the UTC hour when PostgreSQL starts the quota statement. If another admission already advanced the window, it uses the newer counter. Consumption runs in the same transaction as a newly admitted send or a retry that actually starts, after ownership, busy, and duplicate checks and after the user/assistant insert or retry update succeeds; failure rolls the admission back. Duplicate client turn keys (including at the cap), `CLIENT_TURN_CONFLICT`, `ATTEMPT_IN_PROGRESS`, rejected scope, missing conversation, origin/auth failures, `PROVIDER_NOT_READY`, cancel, reads, and non-starting retries do not spend. A retry that starts spends one turn even though it reuses the stored question. Deleting conversations does not decrement the counter; deleting the user account cascades the quota row. At the cap the API returns `429` JSON `{ error: { code: "CHAT_QUOTA_EXCEEDED", message } }` with a message explaining when the hour resets. The public Next.js endpoint forwards `Retry-After` in whole seconds rounded up to the next UTC hour.

Accepted SSE events, in `packages/shared/src/chat-events.ts`: `accepted` `{ conversationId, clientTurnKey, attemptId }`; `progress` `{ stage: "retrieving" | "answering" | "checking", attemptId?, conversationId? }`; `done` `{ conversationId, clientTurnKey, attemptId, status: "answered" | "abstained" | "conflict_flagged" }`; `interrupted` `{ conversationId, clientTurnKey, attemptId }`. Heartbeats are SSE comments. This slice does not emit token deltas. `GET /api/conversations/:id` sets `Cache-Control: no-store`.

When `createApp` is not given a retriever, the pipeline calls `retrieveScopedChunks(userId, documentIds, { text, embedding }, db, { candidateLimit: 50, includeLegRankings: true })`. Hits keep that RRF order and arrive with marker `0`. A listwise order is used only when it is a permutation of those returned hit ids; otherwise the RRF order is kept. Markers `1` through `8` are assigned after the final slice. `headerSources` are passed to `releaseAnswerDraft` and are not citation markers and are not on the HTTP turn. An empty pool finalizes `abstained` without calling the answer model. An injected retriever remains a test double. `pnpm eval` keeps its own fixtures and is not driven by this route.

`ConversationTurn.conflictPair` is optional and present only when `status` is `conflict_flagged` and the saved markdown is the canonical Issue/Value table whose value-cell markers both appear on saved citations. The shape is `{ issue, left: { marker, value }, right: { marker, value } }`. It is omitted when that parse fails. The API does not infer a pair from citation order.

## Depends on

Unit 03 chunk persistence, `active_document_chunks`, and embeddings.

## Done when

`pnpm typecheck`, `pnpm test`, and `pnpm build` pass for this runtime slice. `pnpm eval` remains the retrieval CLI described above; this slice does not replace its fixtures.
