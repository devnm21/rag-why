# Unit 02 · Document Vault, Replacement Uploads & Hard Delete API

## Scope

Build the authenticated document vault API on top of verified Unit 01: streaming uploads, filename-stem replacement detection, immutable version blobs, retryable ingest dispatch, authorized `Range` file streaming, and transactional hard delete with an asynchronous blob-purge outbox.

**Replacement-only versioning.** Uploading a replacement file adds a new `document_versions` row for the same document. The previously active version and its blob are retained immutably so historical citations keep resolving. There is **no** version history, manual activation, rollback, or `activate` endpoint in v1. The ingestion worker (Unit 03) automatically activates a replacement once it is `ready`; a queued or failed replacement leaves the current active version serving new answers. The current chat resolves each selected document to its active version only; explicit selection travels per request and only cited sources are saved with a message.

Out of scope: extraction, chunking, embeddings, brief generation, ingestion queue consumption, retrieval, chat, and all `apps/web` changes. This unit may implement the minimal `blob-delete` consumer only.

Boundaries: `packages/shared`, `apps/api/src/{db,storage,documents,repos,routes,http}`, plus new worker entrypoints for blob purge. Do not modify the applied `0000` migration; add a new tracked Drizzle migration.

## Data model changes (new migration `0001`)

Keep all existing columns and constraints. Add:

`document_versions`
- `ingest_generation uuid NOT NULL DEFAULT gen_random_uuid()` — deterministic work generation; changes on retry.
- `ingest_dispatched_at timestamptz` — set only after a successful queue publish.
- `ingest_dispatch_due_at timestamptz NOT NULL DEFAULT now()` — when the next publish attempt is due.
- `ingest_dispatch_attempts integer NOT NULL DEFAULT 0`.
- Partial unique index `document_versions_pending_content_unique` on `(document_id, sha256)` where `status IN ('queued', 'processing')` — rejects duplicate pending content under races.
- Index for recovery: `(status, ingest_dispatch_due_at)` where `ingest_dispatched_at IS NULL`.

`blob_deletion_jobs`
- `version_id uuid` (no FK — jobs outlive cascaded versions).
- `due_at timestamptz NOT NULL DEFAULT now()`.
- `last_error text`.
- Partial unique index `blob_deletion_jobs_pending_version_unique` on `(version_id)` where `processed_at IS NULL AND version_id IS NOT NULL` — at most one live purge intent per version.
- Index `(processed_at, due_at)` for the recovery scan.

No new tables and no generic job engine. `blob_deletion_jobs` doubles as the per-version upload-orphan guard:

1. Before uploading bytes, insert a pending job `{blob_path, version_id, reason: 'upload_orphan_guard', due_at: now + 15 minutes}`.
2. Upload the blob.
3. In the same transaction that inserts the version row, retire the guard with `processed_at = now()`.
4. On any failure before commit, leave the guard pending; after the bounded 15-minute upload window the purge consumer removes the blob. A crash at any point therefore leaves either a committed version or a due purge intent.

Document delete reuses the same rows: upsert one pending job per version (`processed_at IS NULL` conflict target), set `reason = 'document_deleted'` and `due_at = now()`.

## Shared contracts (`packages/shared`)

Add Zod schemas + inferred types, exported from the package index. No blob path, SHA-256 hash, generation, lease, SAS, or internal failure diagnostics beyond a user-safe message may appear in any DTO.

- `DocumentFileKind = 'pdf' | 'md' | 'txt' | 'csv'`.
- `DocumentBriefSchema`: `{ summary: string, docType: string, statedEffectiveDate: string | null, starterQuestions: string[] }`.
- `DocumentVersionSummarySchema`: `{ id, versionNumber, status: DocumentVersionStatus, ingestStage: IngestStage, sizeBytes, mimeType, pageCount: number | null, failure: { message: string, retryable: boolean } | null, createdAt, completedAt }` (ISO strings).
- `DocumentSummarySchema`: `{ id, title, filenameStem, createdAt, updatedAt, activeVersion: DocumentVersionSummary | null, latestVersion: DocumentVersionSummary | null, brief: DocumentBrief | null }`. `brief` is non-null only when the active version is `ready` and carries a complete brief.
- `DocumentListResponseSchema`: `{ documents: DocumentSummary[] }`.
- `DocumentDetailResponseSchema`: `{ document: DocumentSummary }`.
- `DocumentUploadAcceptedResponseSchema`: `{ document: DocumentSummary }` (status `202`).
- `UploadPreflightResponseSchema`: `{ filename, suggestedTitle, normalizedStem, file: { kind, mimeType, sizeBytes, pageCount: number | null }, matches: DocumentSummary[] }`. `matches` contains every owned document whose normalized stem equals the uploaded file's stem, newest first; it is advisory and side-effect free.
- Reuse `ApiErrorEnvelope`. Export a `DocumentApiErrorCode` union documenting the codes below.

## Filename normalization

`normalizeFilenameStem(filename)` is deterministic and server-side:
1. Take the basename (strip any path), decode only valid UTF-8, drop the final extension (case-insensitive allowlist).
2. NFKC-normalize, lowercase, replace every run of non-`[a-z0-9]` with `_`, trim `_`.
3. Strip one terminal version marker matching `_v\d+$`, then trim `_`.
4. An empty result is invalid (`422 INVALID_FILENAME`).

`suggestedTitle(filename)` trims the extension, strips one terminal `_vN`/` vN`/`-vN` marker, collapses whitespace, and preserves original case. A stored document's `filename_stem` is the normalized stem at creation and never changes on replacement. `title` is set at creation and never rewritten by replacement.

Matching is tenant-scoped (`user_id` equality) and returns all matches — "Keep as separate document" is allowed even when a stem matches, so duplicate stems must remain representable.

## API

All routes are mounted under `/api/documents`, require an authenticated session (`401 UNAUTHORIZED` envelope), and return uniform `404 NOT_FOUND` for missing, foreign-owned, and wrong-parent lineages. All non-GET/HEAD routes additionally require a trusted `Origin` header exactly equal to `NEXT_PUBLIC_APP_URL` (including multipart): `403 FORBIDDEN_ORIGIN` otherwise. Order: auth first, then origin.

Error codes: `UNAUTHORIZED`, `FORBIDDEN_ORIGIN`, `NOT_FOUND`, `MISSING_FILE`, `INVALID_MULTIPART`, `INVALID_FILENAME`, `UNSUPPORTED_FILE_TYPE`, `EMPTY_FILE`, `FILE_TOO_LARGE`, `PDF_PASSWORD_PROTECTED`, `PDF_CORRUPT`, `PAGE_LIMIT_EXCEEDED`, `DOCUMENT_QUOTA_EXCEEDED`, `UNCHANGED_CONTENT`, `DUPLICATE_PENDING_UPLOAD`, `VERSION_NOT_RETRYABLE`, `VERSION_NOT_LATEST`, `RANGE_NOT_SATISFIABLE`. `422` for content validation, `409` for state conflicts, `413` for size, `416` for bad ranges.

### `POST /check-upload` — multipart, field `file`, exactly one file

Side-effect free: streams the file to a temp path, validates it, unlinks it, and performs read-only DB queries. Never writes a blob, version, document, or queue message. Returns `200` with `UploadPreflightResponse` (`matches` may be empty). Validation failures use the same codes as upload.

### `POST /` — multipart, field `file`, exactly one file

Creates a new document (the explicit "Keep as separate document" decision) and returns `202` with `DocumentUploadAcceptedResponse`. The first version is `queued`; `activeVersion` stays `null` until Unit 03 activates it. Enforces `MAX_DOCS_PER_USER` under a per-user transaction advisory lock (`pg_advisory_xact_lock(hashtext(userId))`) with a second count check; the check is repeated inside the writing transaction.

### `POST /:id/versions` — multipart, field `file`, exactly one file

The explicit "Update document" decision for an owned document. `202` with the updated `DocumentSummary`. Under `SELECT ... FOR UPDATE` on the document row (never during upload):
- allocate `version_number = max(version_number) + 1`;
- keep `documents.active_version_id` unchanged;
- reject content identical to the active `ready` version's SHA-256 with `409 UNCHANGED_CONTENT`;
- reject content identical to any pending (`queued`/`processing`) version in that document with `409 DUPLICATE_PENDING_UPLOAD` (the partial unique index is the race-safe backstop; map its violation to the same code);
- re-check ownership; a document deleted during upload yields `404` and the guard purge removes the just-written blob.

### `POST /:id/versions/:verId/retry`

JSON/empty body. Only the document's latest version may retry, and only when it is `failed` with `retryable = true`; returns `202 DocumentDetailResponse` and:
- issues a new `ingest_generation`, resets status/stage to `queued`, clears `failure_message`/`retryable`, resets `processed_pages`, `ingest_dispatched_at = null`, `ingest_dispatch_attempts = 0`, `ingest_dispatch_due_at = now()`;
- publishes after commit; a failed publish still returns `202` and is recovered by the sweeper.

Repeating the retry while the version is already `queued`/`processing` is idempotent: `202` with the unchanged summary, no new generation, no new version row and no duplicate committed state (a republish uses the same generation and is duplicate-safe). `ready`/`superseded` or non-retryable `failed` → `409 VERSION_NOT_RETRYABLE`. Non-latest → `409 VERSION_NOT_LATEST`. Foreign or wrong-parent IDs → `404`.

### `GET /` and `GET /:id`

Return document summaries only (no version history array). Order by `updated_at DESC` for the list. `activeVersion`, `latestVersion` (max `version_number`) and `brief` are nullable. No upload internals are exposed.

### `GET | HEAD /:id/versions/:verId/file`

Authorize before touching storage: the version must join to the owned document and the URL's `:id` (wrong parent → `404`). Serve any owned version with a blob, including `superseded`, `failed`, and queued versions. Never redirect to Azure/SAS; stream through the API.

- Always: `Accept-Ranges: bytes`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, canonical `Content-Type` from the stored file kind (PDF `application/pdf`; md/txt/csv), safe `Content-Disposition` with RFC 5987 filename (`inline` for PDF, `attachment` for text formats), exact `Content-Length`.
- No `Range` → `200` full body.
- One `Range`:
  - `bytes=start-end` (closed, `start <= end < size`) → `206`;
  - `bytes=start-` → `206 start..size-1`;
  - `bytes=-N` suffix (`N > 0`) → last `min(N, size)` bytes, `206`;
  - unsatisfiable (`start >= size`, `start > end`, `N = 0`) → `416` with `Content-Range: bytes */<size>` and `RANGE_NOT_SATISFIABLE`;
  - syntactically invalid → ignore and return `200`;
  - multiple ranges → unsupported: return `200` full.
- `206` sends `Content-Range: bytes start-end/size` and the partial `Content-Length`.
- `HEAD` returns the same status/headers as `GET` (including range handling) with no body.
- Read only the requested bytes from Azure (`download(offset, count)`), pipe to the response, and destroy the stream if the client disconnects before completion. No handler-level full-file read.

### `DELETE /:id`

One transaction, document row locked (`404` when absent/foreign):
1. load versions (blob paths);
2. upsert one pending `blob_deletion_jobs` row per version (`reason = 'document_deleted'`, `due_at = now()`), reusing a live guard row;
3. scrub citations for this document in `messages` owned by the user: each matching citation becomes `{ sourceDeleted: true, marker, documentId, versionId, versionNumber, filename, title, location, extractionSource }` with `verbatimQuote` removed; unrelated citations and citation order are preserved; message rows and answer text are untouched;
4. `SET active_version_id = NULL` (required — the active-pointer FK is `NO ACTION`);
5. delete the document row, cascading versions and chunks.

Commit before publishing. Return `204`. Publish `{ jobId }` for each job afterwards; publish failures and process crashes are recovered by the outbox sweeper (duplicate delivery is safe). Access is gone at commit; physical blob purge is asynchronous.

## Upload pipeline

1. Fast pre-check (quota for new documents) before accepting bytes; repeat authoritative checks under lock.
2. Stream `multipart/form-data` through `busboy` (one file on field `file`; `limits.files = 1`, `limits.fileSize = MAX_UPLOAD_MB * 1024 * 1024`; unexpected field name/file count → `422 INVALID_MULTIPART`). Write to a unique temp file under the OS temp dir; compute SHA-256 while streaming. On size limit → abort, unlink, `413 FILE_TOO_LARGE`. Always unlink the temp file on success, failure, aborted request (`req.on('aborted')`/`close` before end), and thrown errors.
3. Validate: non-empty; extension allowlist; PDF starts with `%PDF-`; text files decode as UTF-8; PDFs are inspected with `pdfjs-dist` legacy build using a file-descriptor `PDFDataRangeTransport` (range reads; no full buffer in the route). Encrypted/password PDFs → `422 PDF_PASSWORD_PROTECTED`; parser rejection → `422 PDF_CORRUPT`; `pageCount > MAX_PAGES_PER_DOC` → `422 PAGE_LIMIT_EXCEEDED` with `details: { limit }`. All other kinds have `pageCount = null`.
4. Allocate `versionId = randomUUID()` and blob key `users/<userId>/documents/<documentId>/versions/<versionId>.<ext>` (for a new document, allocate `documentId` too). Insert the orphan-guard job, upload the temp file to the private container as a new immutable blob, then run the writing transaction (lock, ownership re-check, uniqueness/quota checks, insert row, retire guard). No DB row lock is held while streaming or uploading.
5. Commit, then publish `{ userId, documentId, versionId, generation }` to `document-ingest`. On success set `ingest_dispatched_at`. On failure increment `ingest_dispatch_attempts`, set `ingest_dispatch_due_at` with bounded backoff, log, and still return `202` (durable acceptance).

`MAX_UPLOAD_MB` (25), `MAX_PAGES_PER_DOC` (150), `MAX_DOCS_PER_USER` (25) come from validated env.

## Dispatch recovery & blob purge

- `document-ingest` messages are exactly `{ userId, documentId, versionId, generation }`; `blob-delete` messages are exactly `{ jobId }`. Payloads are Zod-parsed by consumers.
- API recovery loop (started from `server.ts`, and exposed as a callable function for tests) every ~30s: republish undelivered queued versions and due pending blob-deletion jobs in small bounded batches. Publishing uses the same generation; increments attempts; backs off (capped ≤ 5 min for ingest, ≤ 10 min for blobs). Never throws out of the loop.
- Minimal blob-purge consumer: receive `{ jobId }`, parse; ignore/ack malformed and missing/already-processed jobs; delete the blob (absent = success); only mark `processed_at` after the SDK delete succeeds; then acknowledge the message. On transient delete failure increment `attempts` and record `last_error`, do not acknowledge (message becomes visible again later); after repeated failures use a longer visibility timeout while keeping the job pending. Loop runs from a dedicated `src/blob-worker.ts` entrypoint (scripts `dev:blob-worker` / `start:blob-worker`); do not implement ingestion.

## Unit 03 dispatch contract (must be honored by the worker)

- Consume a message and claim the exact version with `(id, document_id, user_id, ingest_generation)`; a missing row, generation mismatch, `ready`, or non-retryable `failed` version is acknowledged and ignored (stale/deduped delivery).
- `queued` → set `processing`/stage before extraction. Re-delivery of the same generation in `processing` must not duplicate chunks (wipe-and-reinsert or claim guard).
- On success, in one transaction with the document row locked: write chunks/brief, mark the version `ready` + `completed_at`, mark the previous active version `superseded` (keep its rows and blob), and set `active_version_id` only when `version_number >= current active version_number` (or active is null). Activation is automatic on ready; there is no manual activation.
- On retryable failure set `failed`, `retryable = true`, a user-safe failure message; non-retryable failures set `retryable = false`.
- If the document/version was deleted mid-ingest, abort and acknowledge; the blob purge intent already exists.
- Dispatch is at-least-once. Unit 02 sets `ingest_dispatched_at` only after publish; the API sweeper republishes undelivered work. Duplicates are safe.

## Unit 04 citation persistence contract (deletion safety)

An ongoing chat turn must not restore excerpts erased by a concurrent delete:
- Persist an assistant message's citations inside the same transaction that inserts the message.
- Before inserting, verify every cited `(documentId, versionId)` still exists for the user and lock the parent `documents` rows `FOR SHARE` (or re-check with the same transaction isolation); a concurrent delete then waits.
- If a cited source is gone at that point, store that citation as `sourceDeleted: true` with the quote removed (schema-valid) rather than resurrecting text.
- Never write a citation whose document row is missing. This is the only way a later message can reference a deleted source safely.

## Implementation shape

Keep modules <300 lines; routes thin (parse multipart/HTTP, call domain + repos, map errors). Suggested layout:

- `packages/shared/src/documents.ts` — DTOs (exported).
- `apps/api/src/storage/blob-store.ts` — `BlobStore` interface + Azure implementation (`uploadFile`, `openRange`, `deleteIfExists`, `ensureContainer`).
- `apps/api/src/storage/queues.ts` — ingest/blob-delete publishers + consumers (Azure Storage Queues) with Zod payload schemas.
- `apps/api/src/storage/services.ts` — construct services from `AppEnv` for the app/worker/test wiring.
- `apps/api/src/documents/filename.ts` — normalization/suggestion.
- `apps/api/src/documents/upload-stream.ts` — busboy bounded temp-file streaming + hashing.
- `apps/api/src/documents/pdf-preflight.ts` — pdfjs range-transport inspection.
- `apps/api/src/documents/range.ts` — pure `Range` parsing/planning.
- `apps/api/src/documents/dispatch.ts` — post-commit publish + recovery sweeper + blob-purge consumer.
- `apps/api/src/repos/documents.ts`, `apps/api/src/repos/outbox.ts` — SQL only, `userId` first for user-owned functions.
- `apps/api/src/routes/documents.ts` — controllers.
- `apps/api/src/http/trusted-origin.ts` — mutation origin guard.
- `apps/api/src/blob-worker.ts` — minimal purge consumer loop.

`createApp` accepts injectable `storage` services and `enableTestRoutes` (existing) so tests can force publish/storage failures. Default services are built from env. Tests must not depend on the production recovery interval.

## Verification (real Postgres + real Azurite)

Integration tests use a disposable `rag_why_test_*` database (existing context) plus an isolated Azurite container and queue names per test context; never touch `rag_why` or shared containers/queues. Use supertest for HTTP, including binary range assertions through a custom parser, and a real listening server where abort behavior is checked.

Required cases:
1. `check-upload`: normalized stem and owned match for `Refund_Policy_v2.pdf` vs stored `refund_policy`; side-effect free (no rows, blobs, or queue messages); clean PDF page count; locked PDF → `422 PDF_PASSWORD_PROTECTED`; corrupt PDF → `422 PDF_CORRUPT`; page-limit rejection; unsupported extension; empty file; oversize → `413`; foreign documents never in matches.
2. New upload: `202`, queued version, blob exists at the deterministic private key, queue message `{userId,documentId,versionId,generation}`, response contains no blob key/hash/lease. Missing session `401`; missing/foreign Origin `403`.
3. Replacement: v2 queued while v1 stays active; summary shows `activeVersion = v1`, `latestVersion = v2`; `/file` serves both v1 (superseded/ready) and v2 bytes. Identical active content → `409 UNCHANGED_CONTENT`; duplicate pending content → `409 DUPLICATE_PENDING_UPLOAD` with no extra committed version and no live orphan blob after guard recovery.
4. Concurrency: two simultaneous replacements allocate distinct sequential version numbers; concurrent new-document uploads at quota never exceed `MAX_DOCS_PER_USER`.
5. Retry: latest retryable failed version → `202` queued with a new generation + queue message; immediate repeat → `202` idempotent (same generation, one row, no duplicate message/state); non-retryable → `409`; older version → `409 VERSION_NOT_LATEST`; foreign/wrong-parent → `404`.
6. Dispatch failure: injected publish failure still returns `202`, version stays `queued`, `ingest_dispatched_at` null; the recovery function publishes and marks it dispatched; a second run publishes nothing extra.
7. File endpoint: full `200`; closed/open/suffix `206` with exact bytes and `Content-Range`; unsatisfiable `416` with `bytes */size`; multi-range `200`; `HEAD` headers/no body; `Content-Type`, safe disposition filename, `nosniff`, `private, no-store`, `Accept-Ranges`; cross-account and wrong-parent `404`; unauthorized storage access never occurs for `404` (authorize first).
8. Delete: seeds conversations/messages with citations to the target and another document; `204`; rows and chunks gone; message text preserved; target citations in order become `sourceDeleted: true` with no `verbatimQuote`; other citations untouched; one pending job per version; blob still present immediately after response, then the purge consumer deletes it and marks the job processed; duplicate consumer delivery and an already-absent blob are safe idempotent successes. Failed delete never acknowledges.
9. Upload failure cleanup: storage write failure leaves no version row and a due guard job that purges the partial blob; delete during upload yields `404` and guard cleanup, not a resurrected document.
10. Upload/orphan guard: a pending guard job is not purged before `due_at`; after due it is published and purged.

Also run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm --filter @rag/api db:migrate` twice on a disposable DB, and `drizzle-kit generate` with no drift. If the Unit 05 web auth is unavailable, verify the multipart upload and `Range` behavior through the public Next rewrite only when a session can be established; otherwise record it as not exercised.

## Documentation updates

Update `context/project-overview.md`, `context/architecture.md`, `context/code-standards.md`, and `context/specs/00-build-plan.md` to remove version history, manual activation/rollback, and "Make active". Record the replacement-only decision, the retry endpoint's latest-version rule, automatic ready activation by Unit 03, the deletion transaction and Unit 04 citation contract in `context/progress-tracker.md`. Do not change `context/ui-context.md` (already replacement-only) unless a stale mention remains.

## Public web transport

The Next.js app forwards document uploads as streams to the internal API. The file path keeps a rewrite so `HEAD` and byte-range responses preserve their length headers. The production web path accepted a file at the inclusive 26,214,400-byte limit, returned the exact requested 64-byte range with `206`, rejected a file one byte over the limit with `413`, and returned `404` for the original file after deletion.
