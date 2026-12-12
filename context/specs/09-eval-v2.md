# Unit 09 — Eval v2: Live, Span-Labeled RAG Evaluation

Status: **Approved 2026-12-12. E1 and E2 done (live harness, retrieval metrics, cache, report, promptfoo replay viewer). E3 to E5 not started.**

## Goal

Measure retrieval, citation, and answer quality of the real pipeline on a small, human-reviewed corpus, and make chunking and retrieval changes comparable with numbers. Today's `pnpm eval` is a deterministic regression test (5 retrieval cases, 3 grounding cases, seeded chunks, fake embeddings, oracle rerank and draft text). It cannot judge a chunker, an embedding model, a reranker, or an answer prompt.

## Non-goals

- No change to `pnpm eval` (Tier 1). It stays the fast, free, deterministic gate.
- No production traffic, user documents, or user questions in the dataset.
- No new product features, schema changes, or migrations.
- No attempt at statistically strong per-category claims. 5 questions per category cannot support them (see Statistical limits).

## Two tiers

| Tier | Command | Models | Cost | Runs |
| --- | --- | --- | --- | --- |
| 1 Deterministic gate | `pnpm eval` (unchanged) | none | free | every change, CI |
| 2 Live eval | `pnpm eval:live` | real embeddings, rerank, answerer, judge | paid | on demand, optionally nightly |

Tier 2 never runs inside `pnpm test`. It reads the Azure settings through the app's existing env loader (root `.env`) and never prints them. Tier 1 does not load them.

## Corpus: 5 logical documents

Public or public-domain sources first. A model generates only what cannot be found (marked synthetic). Final picks are made in slice E1 and recorded in `apps/api/eval/dataset/SOURCES.md` with URL, license, and retrieval date.

| Key | Format | Role | Source |
| --- | --- | --- | --- |
| `d1_fees` | PDF, **two real versions** | USPTO fee schedule. v1 is the patent-only schedule effective through 2025-01-18 (8 pages), v2 is the current full schedule (15 pages). Multi-page tables, repeated and missing headers, real fee changes for version-currency questions | Public domain (US federal) |
| `d2_spec` | Markdown | Kubernetes "Pod Lifecycle" page: deep heading paths, identifiers, long prose spanning chunks | CC BY 4.0 |
| `d3_data` | CSV, 477 rows | FDIC bank failures 2008–2012: row lookups, exact identifiers, small aggregations | Public domain (US federal) |
| `d4_rfc` | Text | RFC 6585 "Additional HTTP Status Codes": numbered identifiers, line-range citations | IETF Trust (unmodified redistribution) |
| `d5_memo` | Markdown, synthetic | Dated after v2, presents fee figures as current and contradicts v2 on 7 of them, so conflict questions scope `d1_fees` + `d5_memo` | Synthetic (Cursor Composer 2.5, human reviewed) |

Exact URLs, retrieval date and licenses are in `apps/api/eval/dataset/SOURCES.md`.

Formats covered: PDF, Markdown, CSV, text. Documents with two versions count once. Total files: 6. The image-only page is a separate small derived fixture created in E2, not an edit of `d1_fees`.

## Question set: 10 categories × 5 = 50

| # | Category | Mainly drawn from |
| --- | --- | --- |
| 1 | Single-fact lookup | `d2_spec`, `d4_rfc` |
| 2 | Table cell lookup | `d1_fees`, `d3_data` |
| 3 | Multi-page table | `d1_fees` |
| 4 | Exact identifier | `d2_spec`, `d3_data` |
| 5 | Paraphrased (little word overlap with source) | `d2_spec`, `d4_rfc` |
| 6 | Multi-chunk (answer needs 2+ spans) | `d2_spec`, `d1_fees` |
| 7 | Aggregation (sum, count, max over rows) | `d3_data`, `d1_fees` |
| 8 | Version currency (answer differs between v1 and v2) | `d1_fees` |
| 9 | Conflict (two scoped documents disagree) | `d1_fees` + `d5_memo` |
| 10 | Unanswerable (topically adjacent, absent from scope) | all |

Split: 3 per category `dev` (30), 2 per category `holdout` (20). Tuning uses `dev`. Claims about a change are confirmed on `holdout` once.

### Question record

Stored in `apps/api/eval/dataset/questions.json`, validated by a Zod schema:

```ts
{
  id: string,                       // e.g. "tablecell-03"
  category: Category,               // one of the 10 above
  tags: string[],                   // e.g. ["vision", "paraphrase"]
  split: "dev" | "holdout",
  question: string,
  scope: string[],                  // document keys in scope for the turn
  expected:
    | { kind: "value", value: string, aliases?: string[] }   // deterministic match
    | { kind: "text", reference: string }                    // judged
    | { kind: "abstain" }
    | { kind: "conflict", values: string[] },
  goldSpans: Array<{
    doc: string, version?: number,
    location: SourceLocation,       // page / line / row range, same shape as the product
    quote: string,                  // verbatim text from the source
  }>,
  forbiddenSpans?: Array<{ doc: string, version?: number, quote: string }>, // e.g. superseded v1 text
  review: { by: string, date: string },
}
```

### Gold labels are spans, not chunk ids

Chunk ids change whenever the chunker changes. A retrieved chunk is **relevant** to a gold span when its `sourceExcerpt` contains the normalized gold `quote`, or overlaps at least 50% of the quote's characters (covers quotes split across a chunk boundary). A gold span is **covered** at k when any of the top-k chunks is relevant to it. This lets the same dataset score any chunking configuration.

**Exception for vision-read PDF pages.** The product extractor reads table-structured PDF pages through the vision model, so those chunks are `vision_extracted` Markdown, not the native text the gold quotes come from. A verbatim substring match would never succeed there, and "page overlap plus the gold value" is also unsafe: aggregation and text answers have no single value, and the same number can appear in several rows. For PDF spans, a chunk is relevant when its page range overlaps the span's page range **and** at least 60% of the gold quote's tokens appear in the chunk excerpt after both sides are stripped of Markdown table syntax (`|`, `---`, `*`, backticks) and normalized with the same rules as the validator. Tokens are whitespace-split, compared case-insensitively, and counted once per distinct token. The 60% threshold is a starting point. E2 checks it against real vision output on `dev` questions only, and it is never tuned on `holdout`.

### Authoring workflow

1. Human selects documents and records sources.
2. A script extracts each document's text with page, line, or row anchors.
3. **A free model drafts questions** per category: question, expected answer, and a verbatim evidence quote. Candidates:
   - OpenCode Zen free models. The free list changes and some entries are limited-time, so list the catalog at `https://opencode.ai/zen/v1/models` (or `/models` in the OpenCode TUI) when running slice E1 and pick one then.
   - Cursor Composer 2.5 (`composer-2.5`), which per Cursor's docs is available inside Cursor. It may not be scriptable from our code, in which case it is a manual drafting step.
   - Only public or synthetic text is sent to these. Their data-use terms are checked before sending anything. The generator does not need to be pinned because the finished dataset is a frozen, committed artifact.
4. **Validator script** (`pnpm eval:dataset:validate`): every gold `quote` must appear verbatim in the source after whitespace normalization, locations must match the quote, `abstain` questions must not have their key terms in the scoped documents, and v1/v2 and conflict questions must have the declared differing values in the declared documents. Failing drafts are dropped. This removes hallucinated evidence.
5. **Independent cross-check**: a second, different model answers each draft with the scoped text in context. Disagreements with `expected` are flagged for the human.
6. **Human review of all 50** (plus spares). Fix gold, rewrite weak questions, sign off in `review`. Unreviewed model output is not allowed in the dataset.
7. Freeze. After baselining, `apps/api/eval/dataset/` is protected per `context/ai-workflow-rules.md`. Changes are intentional expansions with a note in the progress tracker.

## Harness (Tier 2)

For each config in the matrix:

1. Create a disposable `rag_why_eval_*` database (reuse `admin-connection.ts` guards).
2. Run each corpus file through the real `extractAndChunk` with the config's `ChunkingOptions`, the real vision extractor for the image-only page, and real embeddings. Insert as ready versions. Version `v2` activates over `v1` the same way production does.
3. For each question, run the real retrieval path (`retrieveScopedChunks`, rerank, evidence prompt, answer, `releaseAnswerDraft`), capturing: retrieved candidates with ranks per leg, final top 8, the released answer, status, and citations.
4. Score and write results.

**Content-hash cache** on embeddings, vision output, rerank, answer, and judge calls. Key is sha256 of (deployment, parameters, input). Stored in `apps/api/eval/.cache/` (gitignored). Re-runs on unchanged inputs are free and reproducible. The cache is bypassed with `--no-cache`.

### Config matrix

Declared in `apps/api/eval/configs/*.json`. Starting set:

- `baseline`: current defaults (600/800, no overlap, prefix on, rerank on, top 8).
- `tokens-400`, `tokens-512`, `tokens-800`.
- `no-prefix` (drop `File:`/`Heading:`/header repeat from `retrievalText`).
- `no-rerank` (RRF only).

Later additions, only if the first results justify them: LLM-written chunk context, proposition index, parent-child expansion.

## Metrics

All metrics are reported overall, per category, per document, and per tag.

**Retrieval** (deterministic, span-based)
- recall@8 and recall@25: fraction of gold spans covered. Multi-chunk questions need all spans.
- hit@k: at least one gold span covered.
- MRR: reciprocal rank of the first relevant chunk.
- nDCG@8 with binary relevance.
- context precision@8: fraction of the final 8 chunks that are relevant to some gold span.
- Per-leg ablation (dense, lexical, hybrid, reranked) and rerank lift (reranked minus hybrid).
- Forbidden-span leakage rate (stale v1 chunks, out-of-scope chunks in the top 8). Must be 0.

**Citations** (deterministic)
- Citation precision: fraction of the answer's citations whose chunk covers a gold span.
- Citation recall: fraction of gold spans cited.
- Verbatim check: each citation's quote is a substring of its stored `sourceExcerpt` (existing gate behaviour, now measured).

**Answer** (deterministic where possible, judged otherwise)
- Correctness: `value` kind uses normalized exact or alias match (numbers normalized for thousands separators and units). `text` kind uses the judge against the reference.
- Faithfulness: claim-level judge. Every factual claim must be supported by a retrieved chunk the answer cites.
- Answer relevance: judge scores whether the answer addresses the question asked.
- Abstention recall on `abstain` questions and false-abstain rate on answerable ones.
- Conflict detection: status is `conflict` and both values appear with citations to both documents.
- Version currency: answer uses the v2 value and no v1 citation appears.

**Operations**
- Latency p50 and p95 per stage, tokens and estimated cost per question, rerank fallback rate.

### Judge reliability

- The judge is a different deployment from the answerer, temperature 0, fixed rubric prompts, JSON output.
- Calibration: the human hand-labels faithfulness and relevance for 30 answers from the first full run. `pnpm eval:judge:calibrate` reports agreement and Cohen's kappa. Judged metrics are labeled "uncalibrated" in reports until this is done.
- Deterministic checks take priority wherever they exist.

## Using a ready-made suite: promptfoo (recommended)

Options considered from published comparisons:

| Tool | Fit |
| --- | --- |
| **promptfoo** | Node CLI, YAML/JS config, local web viewer (`promptfoo view`), built-in RAG-style assertions (answer-relevance, context-faithfulness, context-recall), custom providers and assertions. Fits a pnpm TypeScript monorepo |
| Ragas, DeepEval, TruLens | Python-centric. Adds a second toolchain and a bridge to our TS pipeline |
| Langfuse, Arize Phoenix | Tracing and observability UIs. They run as extra services and are aimed at production traces, not offline dataset runs |

**Plan:** use promptfoo as the runner and results UI for the generation-side metrics and for side-by-side config comparison, and keep our own TypeScript code for the span-based retrieval and citation metrics, which no off-the-shelf tool provides.

- Each config in the matrix is a promptfoo **provider** whose function runs our harness and returns the answer plus metadata (retrieved chunks, ranks, citations).
- Retrieval and citation metrics are **custom JavaScript assertions** returning scores, so they appear in the same viewer.
- Faithfulness, relevance, and `text` correctness use promptfoo's model-graded assertions with the grader pointed at the chosen judge deployment.
- `pnpm eval:live:view` opens the local viewer.

**Fit check result (E2, 2026-12-12).** promptfoo works for this use with these limits:
- The latest release needs Node `^22.22.2 || ^24.15.0 || >=26`. This repo's machine runs 22.14.0, so the exporter pins `promptfoo@0.120.18` (the newest release that accepts Node >=20) and runs it through `npx`. It is **not** added to `package.json`, so there is no lockfile change.
- JavaScript custom providers and custom assertions returning `namedScores` work. The viewer (`promptfoo view`) starts locally, needs no account, and telemetry and update checks are disabled with `PROMPTFOO_DISABLE_TELEMETRY=1 PROMPTFOO_DISABLE_UPDATE=1`.
- Azure OpenAI as a grader is **not yet checked**. That is an E4 question.
- Integration is a replay, not a live provider: `pnpm --filter @rag/api eval:live:promptfoo [run-dir]` writes `<run>/promptfoo/` (provider, assertions, config) from a finished run's `results.json`, so promptfoo makes no model call and never changes our scores. Open it with the command the script prints. If a later slice needs promptfoo to call models itself (judge assertions), add it as a devDependency then.

`promptfoo` is added as an `apps/api` devDependency in E2, the first slice that needs it.

## Comparison and gating

- Reports compare any run to a baseline: paired per-question deltas on aggregate metrics with a bootstrap 95% confidence interval.
- A committed baseline snapshot lives in `apps/api/eval/baselines/`.
- `pnpm eval:live --compare baseline` exits non-zero when a core metric drops below its threshold or when forbidden-span leakage is above 0.
- Thresholds are set from the first measured baseline, not guessed now.

## Statistical limits

- 50 questions, 5 per category. A per-category score moves 20 points on a single question. Category numbers are diagnostic, not evidence.
- Only large aggregate differences (roughly 10 points or more) should drive a decision, and the confidence interval must exclude zero.
- Comparing close chunk sizes (for example 512 vs 600) will usually be inconclusive at this size. The dataset is designed to be expanded; the schema and validator make that cheap.
- Free-model drafting plus human review is the same quality bar as hand-writing only if the review is real.

## Slices

| Slice | Delivers | Done when |
| --- | --- | --- |
| **E1 Corpus and labels** | 5 documents, `SOURCES.md`, question schema, authoring scripts, validator, 50 reviewed questions with `dev`/`holdout` split | `pnpm eval:dataset:validate` passes and the human review sign-off is recorded for all 50 |
| **E2 Live harness and retrieval metrics** | Real ingest and retrieval into the disposable database, span matching, retrieval and citation metrics, cache, report, promptfoo wiring and fit check | One command produces a full retrieval and citation report for `baseline`, reproducible from cache |
| **E3 Config matrix and comparison** | Matrix runner, paired deltas with bootstrap CIs, baseline snapshot, first chunk-size sweep | A report states which configs differ from baseline and whether the difference is outside the CI |
| **E4 Answers and judge** | Correctness, faithfulness, relevance, abstention, conflict, and version-currency metrics, judge calibration | Judge agreement with 30 hand labels is reported and judged metrics show as calibrated or uncalibrated |
| **E5 Gating and docs** | Thresholds, `--compare` exit codes, README section for running and reading evals, tracker update | A deliberately broken change (for example disabling rerank) fails the gate |

E1 to E3 alone answer the chunking questions and need no LLM judge. Each slice stays inside `apps/api/{eval,src/eval}` and ends with `pnpm typecheck`, `pnpm test`, and Tier 1 `pnpm eval` still passing.

## Verification commands (target)

- `pnpm eval` — Tier 1, unchanged.
- `pnpm eval:dataset:validate`
- `pnpm eval:live [--config <name>] [--split dev|holdout] [--no-cache]`
- `pnpm eval:live --compare baseline`
- `pnpm eval:live:view`
- `pnpm eval:judge:calibrate`

## Privacy and safety

- Corpus is public or synthetic only. No tenant data, user questions, or production text.
- Provider keys are read from environment variables, never logged, never written to reports or the cache.
- The disposable database name guard from Tier 1 stays in force.
- Cache and run outputs are gitignored. Only the dataset, configs, and baseline snapshots are committed.

## Open decisions

1. **Judge deployment.** It must differ from the answerer and should not be weaker than it. Which Azure deployments are available beyond `gpt-4o`, `gpt-4.1-mini`, and `text-embedding-3-small`?
2. **Composer 2.5 scriptability.** If it cannot be called from a script, question drafting through it is a manual step. The free OpenCode model is the scripted path.
3. **Run budget.** Manual local runs only, or also nightly with CI secrets?
4. **Image-only page.** The vision call on the rasterized page uses the real model on every uncached run. Acceptable?
5. **Final document picks** are made in E1 against the selection criteria above.
