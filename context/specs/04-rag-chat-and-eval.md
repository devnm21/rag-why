# Unit 04 — Hybrid Retrieval, Grounded Chat, and `pnpm eval`

## Implemented in this worktree (partial slice only)

This branch implements **only** pure TypeScript modules under `apps/api/src/rag/`:

- Reciprocal-rank-fusion candidate ordering with optional rerank permutation validation (`rankRetrievalCandidates`).
- Untrusted evidence prompt rendering with tag-breakout escaping (`renderEvidencePrompt`).
- Server-side answer release gate for model drafts (`releaseAnswerDraft`), including marker scanning, prose/table support checks, and `CONFLICT` pairing.

**Unit 04 is not complete.** There is no retrieval SQL, chat API, SSE streaming, reranker provider, eval CLI, or persistence in this slice.

## Ranking (this slice)

Later chat will query the owner’s active `ready` chunks (`active_document_chunks`):

- Dense recall: HNSW cosine with `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` inside a transaction, then application re-sort.
- Lexical recall: Postgres FTS (`websearch_to_tsquery` / `tsvector`).
- Pass dense and lexical id lists into `rankRetrievalCandidates` (RRF `K=60`, default limit 8).
- Optional listwise rerank output is accepted only when it is an exact permutation of fused ids; otherwise RRF order stands.
- Markers `[1]`..`[8]` are assigned once on the final limited list.

No SQL or worker code lives in this slice.

## Evidence prompt (this slice)

Top candidates become `EvidenceCandidate` rows (marker, metadata, `sourceExcerpt`, separate `retrievalText`). `renderEvidencePrompt` emits, per marker:

- `<workspace_manifest>` with filename, version number, and title.
- `<document_excerpt>` with **only** `sourceExcerpt` (never `retrievalText`).

Untrusted fields are case-insensitively escaped so they cannot close or spoof the wrapper tags. Server-added wrapper tags remain intact.

## Answer gate (this slice)

The model draft must start with exactly `STATUS: ANSWERED`, `STATUS: ABSTAINED`, or `STATUS: CONFLICT` (after optional BOM). Anything else, including `STATUS: INTERRUPTED`, yields standard abstention — this function never returns `interrupted`.

- **Markers:** Eligible `[n]` for `n` in `1..8`, ignoring fenced code, inline code, images, inline links (including a marker nested in the link label), and `\[` / `\]` escapes. Reference definitions count only at line start, so a mid-line `[1]:` stays a citation. Unsupported bracket numbers fail the whole draft.
- **ANSWERED:** Each non-empty prose/table block must contain exactly one eligible marker. A prose span must occur in the cited `sourceExcerpt` on alphanumeric boundaries after whitespace collapse, so `10` does not verify `100` and `Cap` does not verify `Capital`. A fixed connective list may sit outside that span. Table claims must match one source row's cells under the same headers, including units. `retrievalText` does not count as evidence. CSV sources are split on commas and do not honor quoted commas.
- **ABSTAINED:** Always the standard abstention sentence, no citations; markers in the body set `abstained_with_markers`.
- **CONFLICT:** Only a two-column, two-row `Issue` / `Value` pipe table with non-empty values. The server rebuilds canonical markdown and `ConflictPairing`. Same-value pairs, empty values, and issue labels that are only prefixes abstain. `ConflictPairing` is the smallest structured pair a later model/parser/UI must carry when a draft cannot fit this table. This slice does not accept side-channel JSON.

Released citations parse through `CitationSnapshotSchema`; `verbatimQuote` is the original `sourceExcerpt` string.

The gate does **not** verify arbitrary paraphrase, entailment, or Vision pixel-level accuracy — only exact excerpt and table-cell equality checks.

Invalid server-built candidate lists (duplicate marker/chunk, empty excerpt) throw `Error` rather than abstaining.

## Later Unit 04 behavior (not built here)

- Multi-turn query condensation, scoped hybrid retrieval, `gpt-4.1-mini` listwise reranker, Workspace Manifest assembly, and SSE streaming.
- Persist only gate-accepted assistant output; read saved turns uncached; do not store the full retrieval scope list on the message.
- Save transaction: lock cited `documents` rows, then the single assistant slot, in stable order; retry replaces that slot using explicit scope and current active versions.
- Citations retain the cited version; historical opens read that version’s blob.
- Unit 02 locked citation scrub on hard delete must still prevent a later message write from restoring a scrubbed quote (do not reimplement delete here).
- `pnpm eval` retrieval/grounding benchmark CLI and integration tests for scope, abstention, conflict, and version currency.

## Depends on

Unit 03 chunk persistence and embeddings before retrieval SQL can be wired.

## Done when (full unit — not this slice)

Integration tests and `pnpm eval` meet the build plan; this slice is done when its vitest files pass and the gate/rank contracts match this spec.