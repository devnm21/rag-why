# Eval dataset authoring guide

Used by anyone (person or model) drafting questions for `apps/api/eval/dataset/`. Read `corpus.json` first, then `src/eval/dataset/schema.ts` and `src/eval/dataset/validate.ts` (the validator is the source of truth).

## Setup

From `apps/api`:

```
pnpm eval:dataset:dump /tmp/eval-native      # writes <doc>.v<N>.dump.txt with location markers
pnpm eval:dataset:validate                   # validates every file in eval/dataset/drafts/ and questions.json
```

The dump files show exactly the native text the validator checks quotes against. **Copy quotes from the dump, not from the original file.** PDF headings can contain odd spacing (for example `Patent   a pplication   f iling   f ees`). Table rows are clean, so quote rows, not headings.

Location markers in the dump:
- PDF: `[PAGE n]` → `{ "kind": "pdf", "pageStart": n, "pageEnd": n }`
- Markdown: `[LINE n]` → `{ "kind": "markdown", "lineStart": n, "lineEnd": m }`
- Text: `[LINE n]` → `{ "kind": "text", "lineStart": n, "lineEnd": m }`
- CSV: `[ROW n]` (row 1 is the header) → `{ "kind": "csv", "rowStart": n, "rowEnd": m }`

## Question record

Each draft file is a JSON array of records that match `QuestionSchema`. Required habits:

- `id`: `<category>-NN`, for example `table_cell-03`. The prefix must equal `category`.
- `split`: `"dev"` for every draft. The human assigns the final split.
- `draftedBy`: the drafting model name. `review`: `null`. Only a human sets `review`.
- `scope`: the document keys the user has selected for that turn (see `corpus.json`).
- `goldSpans`: the smallest verbatim spans that support the answer. `version` is the document version the span comes from. For `d1_fees` use version `2` unless the question is about the older schedule.
- `quote`: verbatim from the dump, as short as possible while still containing the answer. It must be inside the stated location.
- `expected`:
  - `{"kind":"value","value":"$350.00","aliases":["350","$350"]}` for answers that are one value. Set `"computed": true` when the value is derived (sum, count) and does not appear verbatim.
  - `{"kind":"text","reference":"..."}` for answers that need a sentence or two.
  - `{"kind":"abstain","absentTerms":["..."]}` for unanswerable questions: terms that must not appear anywhere in the scoped documents.
  - `{"kind":"conflict","values":["$350","$380"]}`: the differing values, each present in a gold quote from a different document.

## Question quality rules

- Write the question the way a user would type it. No mention of "the document", "the passage" or page numbers.
- Never leak the answer in the question.
- One clear correct answer. If a human cannot decide the answer in under a minute from the gold spans, rewrite it.
- Vary the wording and difficulty inside a category. Do not produce near-duplicates.
- `paraphrased`: use synonyms and a different sentence structure from the source, with few shared content words.
- `multi_chunk`: the answer needs two or more separated spans (at least 40 lines or one page apart) and each span needs its own `goldSpans` entry.
- `aggregation`: the gold set must be small (at most 8 rows or table lines), each as its own span, with `computed: true`. State the arithmetic in `reference`-style form inside a `tags` entry such as `"sum:350+300"`.
- `unanswerable`: topically adjacent to the scoped documents but not answered by them. Check the `absentTerms` against the dump with grep before saving. Avoid questions where a reasonable reader could infer the answer.
- `version_currency` (only `d1_fees`): pick fees whose value changed between v1 and v2. `goldSpans` come from v2 and `forbiddenSpans` from v1, both verbatim. Verify the numbers differ.
- `conflict`: scope is `["d1_fees","d5_memo"]`. The memo deliberately contradicts the fee schedule, so each question's `expected.values` holds the schedule value and the memo value.

## Process

1. Draft 7 questions per assigned category (5 to keep and 2 spares), in your own file `drafts/<name>.json`.
2. Run `pnpm eval:dataset:validate` and fix every problem reported for your ids. Problems in other agents' files are not yours.
3. Do not edit any other file. Do not modify documents under `docs/`.
4. A human reviews every question before it enters `questions.json`. Reviewers fix gold labels and drop weak drafts.
