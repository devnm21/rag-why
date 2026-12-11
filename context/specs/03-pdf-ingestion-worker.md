# Unit 03 · Extraction, Chunking & Ingestion Worker

Unit 03 is split into two landed slices:

1. **Extraction and chunking** (`apps/api/src/ingest`) — parse bytes into typed chunks; inject Vision via callback only.
2. **Ingest worker** (`apps/api/src/worker.ts`, migration `0002_ingest_worker.sql`) — queue claim, blob read, persistence, embeddings, brief, automatic ready activation.

## Provider configuration (runtime worker only)

The ingest worker fails closed at startup unless a model backend is configured. **Vitest integration tests inject a deterministic fake provider and do not call paid APIs.**

| Mode | Required env | Endpoints |
| --- | --- | --- |
| Azure OpenAI (preferred) | `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, optional `AZURE_OPENAI_API_VERSION` (default `2025-01-01-preview`), `AZURE_OPENAI_MINI_DEPLOYMENT` (default `gpt-4.1-mini`), `AZURE_OPENAI_EMBEDDING_DEPLOYMENT` (default `text-embedding-3-small`) | Deployment URLs under `{endpoint}/openai/deployments/{name}/…` with `api-key` header |
| OpenAI fallback | `OPENAI_API_KEY` when Azure endpoint+key are unset | `gpt-4.1-mini` chat + `text-embedding-3-small` embeddings (`dimensions: 1536`) |

Poison queue name: `AZURE_INGEST_POISON_QUEUE_NAME` (default `document-ingest-poison`).

Claim eligibility is the SQL predicate only (`queued`, or `processing` with a null or expired `lease_expires_at`). Receive visibility is 30 seconds and the DB lease is 45 seconds from Postgres `now()`. An active claim renews both together about every 10 seconds, one renew in flight, and ack uses the latest pop receipt. A missing document or version is `noop_ack`. Abort releases an owned row to `queued` and does not poison it.

## Worker integration interface

The worker calls one function for parsing. It does not re-parse file formats elsewhere.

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

`ExtractionFailedError` carries `classification`, `retryable`, and `pageNumber`. The worker maps these to queued retry, terminal failure + poison, or user retry.

### Persistence mapping

| Chunk field | Column / behavior |
| --- | --- |
| `retrievalText` | `document_chunks.text` (embedded + FTS via generated `tsvector`) |
| `sourceExcerpt` | `document_chunks.source_excerpt` — citation `verbatimQuote` source for Unit 04; native evidence only |
| `extractionSource` | `document_chunks.extraction_source` |
| `location` | `document_chunks.source_location` |
| `highlightable` | Source Inspector: highlight only when `extraction_source = verbatim` |
| `pageCount` | Worker writes `document_versions.page_count` when present |

**CSV / PDF table evidence:** oversized PDF table body rows may be hard-split without column headers on fragments; fragments are not column-aligned evidence (see extraction rules below). Legacy rows with `source_excerpt IS NULL` may fall back to `text` in a future citation reader.

Brief: worker validates model output (non-empty `summary`/`docType`, `statedEffectiveDate` null or `YYYY-MM-DD`, exactly four non-empty `starterQuestions`) before the completion transaction. API summaries expose briefs only when the active version is `ready`.

## Shared extraction rules

- Reuse `@rag/shared` `SourceLocation` and `ExtractionSource`. Ranges are one-based and inclusive. Parse every emitted location with `SourceLocationSchema` before returning.
- Token estimate is `Math.ceil(characterCount / 4)` for non-empty text. Default `targetTokens` is 600 and `maxTokens` is 800.
- Pack whole units until the next unit would pass the target. A unit larger than `maxTokens` is split on whitespace, then on characters if needed. Concatenating split `sourceExcerpt` values restores the original unit.
- The hard bound applies to `sourceExcerpt`. `retrievalText` may be larger because of derived context (`File:`, `Heading:`, `Columns:`, repeated markdown table headers in retrieval only).
- `highlightable === (extractionSource === "verbatim")`. Vision table text is labelled extracted and is not a highlightable quote.
- Empty inputs return `{ chunks: [] }` at extraction time; the worker treats zero chunks as ingest failure.

## PDF

Use `pdfjs-dist/legacy/build/pdf.mjs` with `isEvalSupported: false` and `standardFontDataUrl` pointing at the installed `standard_fonts` directory (trailing separator). Reading order, sparse-image and table-structure Vision pages, inherited headers, row packing, caption/trailing prose on mixed pages, and oversized row hard-splits follow the extraction slice rules (unchanged).

Password-protected or corrupt PDFs → `pdf_unreadable` (`retryable: false`).

## Markdown, text, and CSV

Unchanged from the extraction slice: markdown heading paths, text line spans, CSV logical rows with quote rules, and retrieval-only header/column context.

## Verification

- `pnpm typecheck`, `pnpm test`, and `pnpm build` — no live Azure/OpenAI calls in tests (fake `IngestModelProvider` in test files only).
- Integration: Azurite queues + Postgres disposable DBs (`rag_why_test_*`), upload → receive → `ready`, `source_excerpt` ≠ `text`, stale generation no-op, single claim winner, transient provider retry on same generation, pop-receipt renew, out-of-order activation guard, delete during processing (`noop_ack` only — not `leave`), user retry resets claim columns.
- **Atomic transaction**: Postgres integration test runs `completeIngestVersion` inside a transaction and throws before commit; version must stay non-`ready` and pre-seeded `document_chunks` rows must be unchanged after rollback.
- Extraction unit tests remain in `extract-and-chunk.*.test.ts` with injected Vision fixtures.
## Compiled-process verification

The production Next.js path, Express, both compiled worker processes, real Azurite queues and blobs, and disposable PostgreSQL passed the upload, ready brief, replacement, historical file, hard delete, and purge flow. A deterministic local HTTP provider supplied embeddings and brief responses through the Azure-format adapter. Real provider quality and live OCR remain Azure acceptance checks.
