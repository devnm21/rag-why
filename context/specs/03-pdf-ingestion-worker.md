# Unit 03 · Extraction, Chunking & Ingestion Worker

Unit 03 is split. This spec currently locks the **extraction and chunking slice** only. The queue claim, persistence, embeddings, document brief, and worker entrypoint are a later slice and are not implemented here.

## Slice boundary

**This slice**

- Parse `.pdf`, `.md`, `.txt`, and `.csv` bytes into typed chunks.
- Preserve Unit 01 `SourceLocation` and `ExtractionSource` values.
- Inject a Vision callback for the specific page image that needs it. Do not call a model provider.

**Later Unit 03 slice** (do not build in this slice)

- Azure queue generation, claim, heartbeats, and poison handling.
- Chunk persistence, migrations, and `active_version_id` publish rules.
- Embedding and document-brief clients.
- `apps/api/src/worker.ts` orchestration.

Unit 02 owns storage and document routes. Do not edit those files, `packages/shared`, `apps/api/src/db`, or `apps/api/src/worker.ts` for this slice. Stay in `apps/api/src/ingest`, the API package manifest and lockfile, this spec, and `context/progress-tracker.md`.

## Worker integration interface

The later worker calls one function. It does not re-parse files.

```ts
extractAndChunk(input: {
  filename: string;
  bytes: Uint8Array;
  format: "pdf" | "markdown" | "text" | "csv";
  vision?: VisionExtractor;
  chunking?: { targetTokens?: number; maxTokens?: number };
}): Promise<IngestExtractionResult>
```

```ts
type VisionExtractor = (input: {
  pageNumber: number;
  reason: "table_structure" | "sparse_image";
  png: Uint8Array;
  width: number;
  height: number;
  inheritedHeaderCells: readonly string[] | null;
}) => Promise<{ markdown: string }>;

type IngestChunk = {
  chunkIndex: number;
  retrievalText: string;
  sourceExcerpt: string;
  extractionSource: "verbatim" | "vision_extracted";
  highlightable: boolean;
  location: SourceLocation;
};

type IngestExtractionResult = {
  format: "pdf" | "markdown" | "text" | "csv";
  chunks: IngestChunk[];
  pageCount?: number;
};
```

`ExtractionFailedError` carries `classification` (`vision_required_failed` | `invalid_vision_output` | `unsupported_format` | `pdf_unreadable`), `retryable: boolean`, and `pageNumber: number | null`. The worker uses that classification to retry. This slice does not catch it inside the extractor and return a partial success.

Mapping the later worker owns, and this slice must make safe:

| Chunk field | Later persistence |
| --- | --- |
| `retrievalText` | `document_chunks.text` (embedded / FTS). May include filename, heading, or a repeated table header. |
| `sourceExcerpt` | Citation `verbatimQuote`. Native evidence only. |
| `extractionSource` | `document_chunks.extraction_source`. |
| `location` | `document_chunks.source_location`, already valid for `SourceLocationSchema`. |
| `highlightable` | Source Inspector may highlight only when true. |
| `pageCount` | Progress display for PDFs. Not a database column. |

Invariant: `highlightable === (extractionSource === "verbatim")`. Vision text is labelled extracted text and is not a highlightable quote. There is no confidence score and no extractor plugin system.

`chunkIndex` is contiguous from 0. `sourceExcerpt` is non-empty for every chunk. Empty inputs return `{ chunks: [] }` and do not throw. `format` outside the four literals throws `unsupported_format` with `retryable: false`.

## Shared rules

- Reuse `@rag/shared` `SourceLocation` and `ExtractionSource`. Ranges are one-based and inclusive. Parse every emitted location with `SourceLocationSchema` before returning.
- Token estimate is `Math.ceil(characterCount / 4)` for non-empty text. Default `targetTokens` is 600 and `maxTokens` is 800. Those two options are the only chunking knobs.
- Pack whole units (paragraph, line, row, or table-row group) until the next unit would pass the target. A unit larger than `maxTokens` is split on whitespace, then on characters if a token has no whitespace. Concatenating the split `sourceExcerpt` values restores the original unit. Never drop the tail.
- The hard bound applies to `sourceExcerpt`. `retrievalText` may be larger because of derived context.
- Derived context is a short prefix separated from the excerpt by a blank line. It may contain `File: <filename>`, `Heading: <path>`, `Columns: <csv header record>`, and a repeated markdown header plus separator. None of those derived lines appear inside `sourceExcerpt`.
- Do not add a tokenizer, an LLM client, or a PDF generator dependency. Runtime dependencies for this slice are `pdfjs-dist` (4.10.x legacy Node build) and `@napi-rs/canvas`.

## PDF

Use `pdfjs-dist/legacy/build/pdf.mjs` with `isEvalSupported: false` and `standardFontDataUrl` set to the filesystem `standard_fonts` directory (trailing path separator, resolved from the installed `pdfjs-dist` package). Pdfjs 4.10’s legacy Node build does not expose `disableWorker`; do not set it. Read text from `getTextContent`. Coordinates are PDF user space (`transform[4]` is x, `transform[5]` is y). Higher y is higher on the page.

Reconstruct prose in reading order: cluster items into lines by y, sort each line by x, then sort lines from top to bottom. Join words on a line with a single space and lines with `\n`.

Evidence stays on one page. Every PDF location has `pageStart === pageEnd`. Do not merge two pages into one chunk.

Choose one treatment per page:

1. **Sparse image.** The operator list contains an image paint op (`paintImageXObject`, `paintJpegXObject`, `paintInlineImageXObject`, or `paintImageXObjectRepeat`) and the page has fewer than 20 words. Render that page and call Vision with `reason: "sparse_image"`.
2. **Table structure.** At least three lines have two or more cells, and at least two x-positions align across those lines. A cell break is a horizontal gap clearly larger than a normal word space. Render that page and call Vision with `reason: "table_structure"`.
3. **Prose.** Otherwise keep the reconstructed text as `verbatim`.

Low word count without an image paint op is prose. Do not send it to Vision. A `table_structure` page still emits clearly separate native captions and non-table prose above or below the aligned grid y-span as `verbatim`, highlightable chunks on that same page, in reading order (caption, vision table row groups, trailing prose). Lines inside the table y-span that are not part of the aligned grid are not emitted as native prose. The vision markdown table remains the evidence for the grid; native table cell strings are not duplicated as a second prose stream.

Render at most one page image at a time. Scale so the longer edge is at most 1024 pixels, encode PNG, pass those bytes to Vision, then drop the canvas and the buffer before the next page. Do not retain a list of page images on the result.

Vision output is a GitHub-style markdown table: header, separator, and zero or more body rows, with a consistent column count. Empty cells and the tokens `?`, `[unreadable]`, `[unknown]`, and `unknown` become the cell text `unknown`. Do not guess a value. Body rows alone are accepted only when `inheritedHeaderCells` is set and the column count matches. Any other shape throws `invalid_vision_output` (`retryable: true`) for that page.

A thrown Vision callback, or a missing callback when a page needs Vision, throws `vision_required_failed`. A thrown callback is `retryable: true`. A missing callback is `retryable: false`. Either way the function throws. It does not return earlier pages as a successful document.

Table continuity:

- A header parsed from the current page is the local header and wins.
- The previous page's local header is passed as `inheritedHeaderCells` and may be repeated in later `retrievalText`.
- Inherited headers are not copied into `sourceExcerpt` and do not change the current page number.
- When a local header exists, do not also prepend the inherited header, even if the two headers differ.
- Vision tables are row-packable units. Compatible rows are complete markdown body rows whose column count matches the genuine header and whose `sourceExcerpt` fits within `maxTokens`. Pack those rows into chunks at the target boundary. Later chunks repeat the genuine header and separator in `retrievalText` only; later `sourceExcerpt` values contain whole body rows only. When the page has a local header, the first chunk's `sourceExcerpt` includes that header and separator plus its rows.
- A single body row larger than `maxTokens` is an explicit hard-bound split via `splitByTokenBudget`. Fragments omit the column header and separator from both `sourceExcerpt` and derived retrieval context. Fragments are not packed with complete aligned rows. Concatenating fragment excerpts restores the full row. That split is not column-aligned evidence.

Password-protected, corrupt, or non-PDF bytes thrown by pdfjs become `pdf_unreadable` with `retryable: false`.

## Markdown, text, and CSV

Markdown locations use `kind: "markdown"`. The heading path is the ancestor chain joined with ` > `, stored on `location.heading`. Omit `heading` when the excerpt is before the first heading. `lineStart` and `lineEnd` are the original file lines of `sourceExcerpt`, not rewritten.

Fenced code (` ``` ` or `~~~`, including longer fences) is opaque: headings and tables inside it stay literal. A backslash-escaped `#` does not open a heading. A backslash-escaped `|` does not split a table cell. Markdown tables keep their original lines. Continuation chunks repeat the real header and separator only in `retrievalText`.

Text locations use `kind: "text"` and original line spans.

CSV locations use `kind: "csv"`. Parse records with quotes: commas and newlines inside quotes belong to the cell, and `""` is an escaped quote. Row 1 is the header record. A quoted multiline record counts as one row. `rowStart` and `rowEnd` are those logical records. Keep each record's original text. A chunk that starts after row 1 may put that header record in a derived `Columns:` line. That line is not evidence, is absent from `sourceExcerpt`, and does not move `rowStart` back to 1.

## Verification

Use generated in-memory fixtures. Run real `pdfjs` and `@napi-rs/canvas` for prose, a short low-word page, a scanned page, a native text table, and a two-page table. Inject Vision results for a matching header, a mismatched header, an `unknown` cell, and a thrown callback. Assert the failure classification and that a failed necessary page is not returned as success.

Add focused tests for markdown fences and escaped delimiters, text line spans, CSV quotes and multiline records, header context excluded from excerpts, and the token hard bound including a unit larger than `maxTokens`.

Include one larger generated input (many prose pages, or a long text buffer) and assert three things: excerpts cover the input without a silent cut, PDF chunks stay on a single page, and an in-flight page render never overlaps the next page.

Run `pnpm typecheck`, `pnpm test`, and `pnpm build`. Do not call Azure or OpenAI. Do not mark Unit 03 complete.
