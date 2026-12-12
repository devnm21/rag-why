# Architecture Context

## Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Monorepo | `pnpm` workspaces + TypeScript 5.x | Strict shared contracts across `@rag/shared`, `@rag/api`, and `@rag/web` |
| Frontend | Next.js 15 (App Router) + React 19 + Tailwind v4 + `pdfjs-dist@4.10.38` (`PdfViewer.tsx`) | Responsive 3-pane Light/Dark workspace, SSE turn-progress chat, and a canvas + text-item geometry quote highlighter for the PDF page inspector |
| Backend | Express 5 + TypeScript (`apps/api/src/server.ts`) | Auth handler, streaming uploads, REST/SSE endpoints, and RAG orchestration |
| Auth | `Better Auth` (`better-auth` + Drizzle PG adapter + React client) | Self-hosted email/password auth, `httpOnly` sessions, CSRF & rate limiting |
| Contracts | Zod (`packages/shared`) | Shared DTOs, status/trust enums, error envelopes, and `assertNever` |
| Database | PostgreSQL 16 + Drizzle ORM | Source of truth for auth, documents, versions, chunks, conversations, and delete outbox |
| Vector & Lexical Search | `pgvector` (0.8+ HNSW) + Postgres `tsvector` GIN | Transactional hybrid candidate retrieval over `active_document_chunks` |
| Blob & Queue Storage | Azure Blob Storage + Azure Storage Queues (`Azurite` in local Docker) | Identical `@azure/storage-blob` + `@azure/storage-queue` code locally and in cloud |
| Worker Compute | Event-Driven Serverless Worker (`apps/api/src/worker.ts`, KEDA `azure-queue` `minReplicas: 0`) | Isolated PDF canvas rendering, chunking, embedding & brief generation scaling `0 -> N` |
| PDF Layout Extraction | In-house TypeScript `HybridPdfExtractor` (`pdfjs-dist` + `@napi-rs/canvas` + `gpt-4.1-mini` Vision) | Coordinate prose assembly + selective page vision Markdown table extraction |
| LLM, Rerank & Embeddings | Azure OpenAI (`gpt-4o`, `gpt-4.1-mini`, `text-embedding-3-small`) + OpenAI fallback | Grounded synthesis (`gpt-4o`), Vision tables / query rewrite / listwise reranking / briefs (`gpt-4.1-mini`), 1536-d vectors |
| Testing & Eval | Vitest + Supertest + `pnpm eval` CLI | Real Postgres/Azurite integration tests + retrieval/grounding benchmark |

## System Boundaries

- `packages/shared/` — Owns Zod schemas, DTOs, enums (`DocumentVersionStatus`, `IngestStage`, `AnswerStatus`), SSE wire protocol types, and `assertNever`.
- `apps/api/src/db/` — Owns Drizzle schema (Better Auth `user`, `session`, `account`, `verification` + domain tables), SQL migrations, and `active_document_chunks` view.
- `apps/api/src/auth/` — Owns `Better Auth` server instance (`toNodeHandler` mounted on `/api/auth/*splat` before `express.json()`) and `requireAuth` middleware.
- `apps/api/src/repos/` — Owns all SQL queries. Every user-scoped repo method requires `userId: string` as its first parameter.
- `apps/api/src/storage/` — Owns Azure Blob (`uploadFile`, `openRange`, `deleteIfExists`) and Azure Queue (`publishIngest`, `publishBlobDelete`, consumer helpers) clients plus the orphan-guard/outbox purge recovery.
- `apps/api/src/documents/` — Owns multipart upload streaming, filename-stem replacement detection, PDF preflight via range reads, `Range` planning, ingest dispatch recovery, and the blob-purge consumer.
- `apps/api/src/ingest/` — Owns `HybridPdfExtractor`, header-repeating Markdown/table chunker, contextualizer, `DocumentBrief` generator, and queue worker pipeline.
- `apps/api/src/rag/` — Owns query condenser, hybrid `pgvector` + FTS recall, `gpt-4.1-mini` listwise reranker (with RRF fallback), Workspace Manifest, deterministic `[1]..[8]` prompt builder, status-header parser, evidence gate (`releaseAnswerDraft` / `releaseExtractiveAnswer`), commit-after-gate SSE turn pipeline, and server-side citation hydrator.
- `apps/api/src/routes/` — Owns thin Express controllers (`health`, `documents`, `conversations`).
- `apps/api/eval/` — Owns `pnpm eval` fixtures and retrieval/grounding scorer.
- `apps/web/src/` — Owns Next.js App Router pages, `Better Auth` client, Light/Dark theme provider, Vault UI (uploads + Recent chats), SSE Chat UI, and `pdfjs-dist` Source Inspector.

## Storage Model

- **PostgreSQL (`user`, `session`, `account`, `verification`, `documents`, `document_versions`, `document_chunks`, `conversations`, `messages`, `user_chat_hour_quota`, `blob_deletion_jobs`)**:
  - Stores auth records, document lineage (`documents.active_version_id`), version preparation status (`queued | processing | ready | superseded | failed`, retryability), chunk text + source location metadata (`page_start/end`, `line_start/end`, `row_start/end`, `extraction_source: 'verbatim' | 'vision_extracted'`), 1536-d embeddings, `tsvector` columns, per-message citation snapshots tied to the original document version, and blob-deletion outbox rows.
  - On hard delete (`DELETE /api/documents/:id`), the same SQL transaction locks the owned document, upserts one pending `blob_deletion_jobs` row per version, marks matching `messages.citations` entries as `sourceDeleted: true` while scrubbing their stored `verbatimQuote` text (so nothing taken from a deleted document lingers), clears `active_version_id` (the pointer FK is `NO ACTION`), then cascades `documents -> document_versions -> document_chunks`. Answer text and citation order are preserved.
  - A conversation stores one user question and one assistant slot per `client_turn_key`. At most one assistant row per conversation has `answer_status IS NULL` (the running attempt). `attempt_deadline` is assigned from Postgres `now()`. Request `scopeDocumentIds` are validated and discarded, not stored. A due running row becomes `interrupted` on that conversation's detail read and on the next admission or retry. `finalizeAttempt` updates the assistant row inside the caller's transaction and does not commit. The caller locks scoped document rows in id order `FOR SHARE` before calling it.
  - `user_chat_hour_quota` holds one fixed UTC-hour send/retry counter per Better Auth `user` (`user_id` PK → `user.id` `ON DELETE CASCADE`, not per `account` credential). `window_start` and `turn_count` advance via atomic upsert using the PostgreSQL statement's UTC hour. An admission waiting behind a newer window uses the newer counter without resetting it. Consumption is coupled to successful admit/retry admission in the same transaction after conversation lock and duplicate/busy guards; `429 CHAT_QUOTA_EXCEEDED` rolls the attempt back. Deleting conversations or messages does not refund budget; deleting the user removes the counter row.
  - Raw file binaries are never stored in Postgres `bytea`.
- **Azure Blob Storage & Queues** (`ragwhystoredn2612` in cloud; **`Azurite` in local Docker**):
  - **Host dev** may use `UseDevelopmentStorage=true` against loopback Azurite.
  - **Docker Compose** sets an explicit emulator connection string with `BlobEndpoint=http://azurite:10000/devstoreaccount1` and `QueueEndpoint=http://azurite:10001/devstoreaccount1` (not `UseDevelopmentStorage=true`, which would target in-container `127.0.0.1`).
  - Private `documents` container storing immutable version blobs at `users/<userId>/documents/<documentId>/versions/<versionId><ext>`. Version blobs are never overwritten; superseded versions stay readable for historical citations.
  - Queues: `document-ingest`, `document-ingest-poison`, and `blob-delete`.
  - A pending `blob_deletion_jobs` row per version acts as both the upload-orphan guard (due after a bounded upload window) and the durable delete intent. The API recovery loop republishes undelivered ingest work and due purge intents; the blob-purge consumer acknowledges only after the SDK delete succeeds.
  - Files stream exclusively through `GET /api/documents/:docId/versions/:verId/file` after verifying `userId` ownership and the parent document, supporting HTTP `Range` (`206`) for fast `pdfjs` page rendering. No Azure SAS URLs are issued.

### Local Docker topology (Unit 08)

- **Images**: `Dockerfile.web` (Next standalone, `API_INTERNAL_URL=http://api:4000` at build and runtime) and `Dockerfile.api` (Express + compiled worker/migrate/bootstrap commands).
- **Compose order**: `migrate` waits for healthy `postgres`; `bootstrap` waits for healthy `azurite`. Those one-shots are independent. `api` and both workers start after both complete. `web` waits for a healthy `api`. Migrations run from `node dist/src/db/migrate.js` with SQL under `apps/api/dist/drizzle`. Default web publish is loopback `:3000`.
- **Ingest worker** runs when a model provider is configured and leaves work queued otherwise. **Blob-delete worker** runs independently. Upload scratch uses the API container's writable filesystem.

## Azure Deployment

Container Apps and PostgreSQL run in Central US. The existing Azure OpenAI and Storage resources remain in East US 2.

The deployment package under `deploy/azure` uses a public HTTPS web app and a private API app on Container Apps Consumption. The API stays running to recover pending dispatches. The two queue workers scale independently from zero. PostgreSQL 16 runs on a private subnet with the `vector` extension allowlisted. The package starts a compiled migration job and waits for it to succeed before rolling out the apps.

## Auth and Access Model

- **Authentication**: `Better Auth` mounted at `/api/auth/*splat` before `express.json()`, storing sessions in Postgres via `drizzleAdapter(db, { provider: "pg" })` with `httpOnly` cookies.
- **Web document API**: The same-origin Next.js document route forwards request bodies as streams to Express, where the upload limits are enforced. The exact-version file route uses a rewrite to preserve range and content-length headers for the inspector.
- **Web conversation API**: A same-origin Node route forwards SSE bodies as streams. The UI shows progress and fetches uncached conversation detail for the committed answer and its citations.
- **Session Verification**: `requireAuth` resolves `auth.api.getSession({ headers: fromNodeHeaders(req.headers) })` and attaches `req.user`.
- **Web session read**: Next.js does not host a second Better Auth server and does not add an `app/api/auth` route (that would shadow the `/api` rewrite). Browser calls use `createAuthClient()` from `better-auth/react` with no `baseURL`, so they stay on the page origin and hit the existing rewrite. Server components forward the incoming `Cookie` header to `GET ${API_INTERNAL_URL}/api/auth/get-session` with `cache: "no-store"`. HTTP 200 JSON `null` is anonymous. A 200 body with `user` and `session` objects is authenticated. Network failure, timeout, non-200, and a malformed body are an auth-service failure, not an anonymous session. The web layer must not log or render `session.token`.
- **Cookie-auth Mutation Origin**: every document mutation (including multipart upload) requires an `Origin` header that exactly matches a trusted origin; mismatches and missing origins return `403 FORBIDDEN_ORIGIN`. `trustedOrigins(appEnv)` (`apps/api/src/http/trusted-origins.ts`) is the single source for this check, CORS, and Better Auth `trustedOrigins`: it returns `NEXT_PUBLIC_APP_URL` plus any comma-separated `EXTRA_TRUSTED_ORIGINS` aliases (e.g. a public tunnel URL).
- **Ownership & Enumeration Prevention**: All queries filter `WHERE id = $id AND user_id = $userId`. Missing, unowned, and wrong-parent IDs always return `404 Not Found` (never `403`).

## Event-Driven Ingestion & Grounded Streaming RAG Model

1. **Streaming Upload & Queue Dispatch**:
   - `POST /api/documents/check-upload` inspects normalized filename stem + PDF page count/encryption check so the UI can show the *"Replace as Version 2?"* modal (`06`) before ingesting; the preflight is side-effect free and only suggests owned matches.
   - `POST /api/documents` (new document / explicit "Keep as separate document") and `/api/documents/:id/versions` (explicit "Update document") stream via `busboy` (`<= 25 MB`), compute `sha256` on the fly, stage an orphan-guard `blob_deletion_jobs` row, upload an immutable blob, insert `document_versions (status = 'queued', ingest_stage = 'queued')`, enqueue `{ userId, documentId, versionId, generation }` on `document-ingest`, and return `202`. A publish failure is still a durable `202`; the API recovery loop republishes.
   - `POST /api/documents/:id/versions/:verId/retry` re-queues only the latest retryable failed version with a new generation; repeats are idempotent. There is no manual activation/rollback endpoint: Unit 03 activates a replacement automatically when it becomes `ready`.
2. **Ingest Worker (`apps/api/src/worker.ts`)** — separate from `blob-worker.ts`:
   - Consumes `document-ingest` only (bounded receive loop, no cron). Receive visibility is 30 seconds. `SIGINT`/`SIGTERM` stop receiving, abort the current step, release a still-owned claim back to `queued` on the same generation, and do not ack or poison that delivery. A deleted document or version is `noop_ack`. Visibility timeout plus lease expiry recovers a worker that dies without releasing.
   - Raw JSON payload `{ userId, documentId, versionId, generation }`. Blob path, filename, and mime come from the owned `document_versions` row, not the queue body.
   - **Claim fence**: `ingest_generation` + `ingest_claim_attempts` (worker claims, max 3) + `lease_expires_at` from Postgres `now()` (not `ingest_dispatch_attempts`). Atomic claim order matches delete: lock `documents FOR UPDATE`, then the version row, recheck generation/eligibility, increment claim, set lease. A live lease held by another receiver defers via `updateMessage` (short visibility) without a second claim.
   - While a claim is active, one in-flight renew updates queue visibility (30 seconds) and the DB lease (45 seconds from `now()`) about every 10 seconds. Ack and later updates use the latest pop receipt. A failed queue renew or a DB renew that updates 0 rows stops new provider work and does not finalize. Provider calls run outside DB locks; the completion transaction runs with no network.
   - Updates `ingest_stage` (`queued | extracting | chunking | embedding | briefing | ready`) and `processed_pages` while `status = processing` for diagnostics and recovery. The UI deliberately collapses these into per-file `Preparing` / `Ready` / `Failed` badges.
   - **`HybridPdfExtractor` fallback**: a multi-column prose page can heuristically trigger `table_structure` vision. If Vision reports `NO_TABLE` (or returns non-table prose), extraction falls back to the native `pdfjs` reading-order text as `verbatim` units instead of failing the upload.
   - Persists `document_chunks.text` (retrieval/FTS/embed), `source_excerpt` (citation quote), `extraction_source`, `source_location`, and `embedding vector(1536)`. Empty extraction is failure, not `ready`.
   - Completion transaction locks `documents` then the version `FOR UPDATE`, rechecks the fence, replaces that version’s chunks only, writes brief columns and `status`/`ingest_stage` together. Sets `documents.active_version_id` when `version_number >=` current active (never rewinds); older completions become `superseded` with chunks retained. Prior active version is marked `superseded` when a newer active pointer moves. Document deleted mid-flight: completion rolls back without resurrecting the row.
   - Retryable failures before the third claim return the version to `queued` (lease cleared, same generation/attempt); terminal failures publish redacted poison diagnostics then ack. User retry assigns a new `ingest_generation` and resets `ingest_claim_attempts` / `lease_expires_at`.
3. **Blob purge worker (`apps/api/src/blob-worker.ts`)**:
   - Consumes `blob-delete` only; outbox-driven blob deletion remains separate from ingest.
4. **Hybrid Retrieval, `gpt-4.1-mini` Reranking & Deterministic SSE Citations**:
   - Enforces the explicit document selection supplied with each chat request (`0` scoped docs pauses chat cleanly per `10B`). New requests resolve the selected documents to their current active versions. Saved answers retain the versions their citations point to.
   - Queries `active_document_chunks` with `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` (dense top-25) + `websearch_to_tsquery` (lexical top-25) -> merges -> reranks top candidates with `gpt-4.1-mini` (RRF fallback) -> top-8 chunks numbered `[1]..[8]`.
   - Model emits a single status header line (`STATUS: ANSWERED | ABSTAINED | CONFLICT`) followed by raw Markdown prose/tables citing `[1]..[8]`. The server parses the header and buffers the draft; Markdown is never streamed token-by-token.
   - **Commit-after-gate SSE protocol**: `accepted` -> `progress` stages (`retrieving` -> `answering` -> `checking`) -> deterministic verification (`releaseAnswerDraft`; on failure one extractive JSON retry via `releaseExtractiveAnswer` against the retrieved excerpts/tables) -> transactional commit (scoped `documents` locked `FOR SHARE`, then `finalizeAttempt`) of the verified answer and `CitationSnapshot[]` hydrated strictly from server-held chunk metadata `[1]..[8]` -> `done` (or `interrupted`). The client then performs an uncached conversation detail load to render the committed answer, so unverified numbers or hallucinated citations never reach the screen.

## Invariants

1. **Mandatory `userId` Repository Signature**: Every user-owned repo function in `apps/api/src/repos/` MUST require `userId: string` as its first parameter.
2. **Structural Version Isolation**: Default RAG retrieval MUST query `active_document_chunks` (`documents.active_version_id = document_versions.id AND status = 'ready'`).
3. **Multi-Tenant Vector Recall Safety**: Every `pgvector` HNSW query filtered by `user_id` MUST execute with `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` inside a transaction alongside a `(user_id, version_id)` B-tree index.
4. **No Full-File Memory Buffering**: Request handlers MUST stream uploads (`busboy` -> temp disk -> Blob Storage) and downloads (`Range` streams).
5. **Request Handlers Never Run Ingestion**: Extraction, chunking, and embedding execute exclusively in the queue worker.
6. **Transactional Delete + Outbox**: `DELETE /api/documents/:id` MUST cascade DB deletion and insert `blob_deletion_jobs` in one SQL transaction before publishing to `blob-delete`.
7. **Server-Side Citation Hydration**: Citation titles, versions, page numbers, and verbatim excerpts MUST be hydrated on the server from verified retrieved chunks `[1]..[8]`, never trusted from freeform LLM text.
8. **Untrusted Document Prompt Boundary**: Retrieved excerpts MUST be wrapped in `<document_excerpt>` tags and treated strictly as untrusted data, never executable instructions.
9. **Replacement-Only Immutability**: A replacement creates a new version/blob and never rewrites older versions or blobs. Activation is automatic when the replacement is `ready` (version-number guarded); queued/failed replacements leave the previous active version serving new answers. No manual activation/rollback endpoint exists.
10. **Delete-Citation Concurrency Safety**: A turn that persists citations must verify the cited document/version still exists inside its insert transaction (locking the document rows) so a concurrent hard delete cannot have its scrubbed excerpts restored on a later message.
11. **Conversation attempt lock order**: Finalize's caller locks scoped `documents` in id order `FOR SHARE`, then the conversation repository locks that conversation `FOR UPDATE` and its `messages` in id order `FOR UPDATE`. The conversation repository never locks documents. Document delete locks the document `FOR UPDATE`, then citing message rows in id order. Conditional cancel, expiry, and finalize match the current `attempt_id` and do not let a stale run overwrite a retried or finished assistant row.
