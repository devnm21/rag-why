# Architecture Context

## Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Monorepo | `pnpm` workspaces + TypeScript 5.x | Shared strict types and lockfile across frontend, backend, and contracts |
| Frontend | Next.js (App Router) + React 19 + Tailwind CSS | 3-pane document workspace, streaming chat UI, and embedded PDF citation viewer |
| Backend | Express 5 + TypeScript (`apps/api`) | Auth, streaming multipart uploads, REST/SSE endpoints, RAG orchestration, and async ingestion worker |
| Contracts | Zod (`packages/shared`) | Request/response validation, shared DTOs, and SSE discriminated union schemas |
| Database | PostgreSQL 16 + Drizzle ORM | Relational source of truth for users, sessions, documents, versions, conversations, job leases, and delete outbox |
| Vector & Lexical Search | `pgvector` (0.8+ HNSW) + Postgres `tsvector` GIN | Transactional hybrid dense + lexical candidate retrieval scoped to active versions |
| Blob & Queue Storage | Azure Blob Storage + Azure Storage Queues (`Azurite` in local Docker) | Identical `@azure/storage-blob` + `@azure/storage-queue` SDK code locally and in cloud |
| Worker Compute | Event-Driven Serverless Worker (`apps/api/src/worker.ts`, KEDA `azure-queue` `minReplicas: 0`) | Isolated PDF canvas rendering & embedding container that scales `0 -> N` on queue depth |
| PDF Layout Extraction | In-house TypeScript `HybridPdfExtractor` (`pdfjs-dist` + `@napi-rs/canvas` + Vision LLM) | Coordinate-aware prose assembly + selective page rendering to Markdown tables with zero external OCR SaaS |
| LLM, Embeddings & Rerank | Azure AI Foundry (`gpt-4.1`, `gpt-4.1-mini`, `text-embedding-3-small`, `Cohere Rerank 4.0 Fast`) + OpenAI fallback | Query condensation, document brief generation, 1536-d embeddings, cross-encoder reranking, and grounded answer synthesis |
| Testing & Eval | Vitest + Supertest + custom `pnpm eval` CLI | Integration tests against real Postgres + quantitative retrieval/grounding evaluation |

## System Boundaries

- `packages/shared/` — Owns Zod schemas, API DTOs, error codes, SSE stream event unions, and `assertNever`. Zero Node-only or browser-only imports.
- `apps/api/src/db/` — Owns Drizzle table definitions, SQL migrations, connection pool, and `active_document_chunks` view definition.
- `apps/api/src/repos/` — Owns all database reads/writes. Every tenant-owned repository method takes `userId: string` as its first parameter.
- `apps/api/src/storage/` — Owns the `BlobStore` interface (`putStream`, `openDownloadStream`, `delete`), `LocalDiskBlobStore`, `AzureBlobStore`, and outbox sweeper.
- `apps/api/src/ingest/` — Owns `DocumentExtractor` implementations, structure/table Markdown chunker, contextualizer, `DocumentBrief` generator, and lease-based background worker.
- `apps/api/src/rag/` — Owns query rewriting, hybrid `pgvector` + FTS recall, Cohere/RRF reranking, Workspace Document Manifest builder, prompt assembly, abstention/conflict evaluation, and server-side citation hydration.
- `apps/api/src/routes/` — Owns thin Express HTTP/SSE controllers: parse Zod input, call service/repo with `req.user.id`, format output. No raw SQL or long-running ingestion inside route handlers.
- `apps/api/eval/` — Owns evaluation corpus fixtures, labeled Q&A + abstention test cases, and `pnpm eval` runner.
- `apps/web/src/` — Owns Next.js routes, client state for streaming SSE + PDF page inspector, and UI components adhering strictly to `context/ui-context.md`.

## Storage Model

- **PostgreSQL (`users`, `sessions`, `documents`, `document_versions`, `document_chunks`, `conversations`, `messages`, `blob_deletion_jobs`)**:
  - Stores all relational metadata, version lineage (`documents.active_version_id`), chunk text (`raw_content` + `contextualized_content`), 1536-dim embeddings, generated `tsvector` columns, immutable message citation snapshots, worker leases (`locked_until`, `attempt_count`), and pending blob deletion tombstones.
  - Raw file binaries are **never** stored in Postgres `bytea` columns.
- **Object & Queue Storage (`@azure/storage-blob` + `@azure/storage-queue`)**:
  - Cloud production uses Azure Storage (`ragwhystoredn2612`: private `documents` blob container + `document-ingest`, `document-ingest-poison`, and `blob-delete` queues).
  - Local development and `docker compose up` use Microsoft's lightweight `Azurite` container (`mcr.microsoft.com/azure-storage/azurite` with `UseDevelopmentStorage=true`)—running 100% identical Blob + Queue SDK code locally and in cloud with zero filesystem shims.
  - Files are keyed as `users/<userId>/documents/<documentId>/versions/<versionId><ext>` and served exclusively through `GET /api/documents/:docId/versions/:verId/file` after verifying `userId` ownership in Postgres, forwarding `Range` headers for fast PDF `#page=N` rendering.

## Auth and Access Model

- **Authentication**: Email + password hashed with `argon2id`. Login/signup sets an `httpOnly`, `SameSite=Lax`, `Secure` (in prod) cookie holding a 256-bit random session token; only `sha256(token)` is stored in `sessions`.
- **Same-Origin / Proxy Routing**: Next.js proxies `/api/*` in local/container deployments (or deploys alongside `apps/api` on Azure Container Apps behind a shared origin/CORS allowlist without serverless 4.5 MB body caps).
- **Ownership & Enumeration Prevention**: Every resource belongs to exactly one `user_id`. Queries filter `WHERE id = $id AND user_id = $userId`. Missing and unauthorized resources both return `404 Not Found` so attackers cannot enumerate UUIDs.

## Background Ingestion & RAG Model

1. **Streaming Upload & Event Queue Dispatch**:
   - `POST /api/documents` (or `/api/documents/:id/versions`) streams multipart bytes via `busboy` to a bounded temp file (`<= 25 MB`), computes `sha256` on the fly, validates PDF header / encryption state, streams to Azure Blob Storage (`BlobStore`), inserts `document_versions (status = 'queued')`, enqueues `{ versionId, documentId, userId }` onto Azure Storage Queue (`document-ingest`), and returns `202 Accepted` immediately.
   - Dual-write safeguard: if the process crashes between Postgres `INSERT` and `queue.sendMessage()`, a lightweight sweeper re-enqueues any `status = 'queued'` version older than 30s with `attempt_count = 0`.
2. **Serverless Event-Driven Worker (`apps/api/src/worker.ts`)**:
   - Runs as a separate container (`minReplicas: 0`, `cooldownPeriod: 300s`, KEDA `azure-queue` trigger in Azure Container Apps; continuous consumer against `Azurite` in `docker-compose.yml`).
   - Dequeues messages from `document-ingest` and `blob-delete`, renewing Azure Queue `visibilityTimeout` via heartbeat while processing; moves poison messages to `document-ingest-poison` and marks `status = 'failed'` after `dequeueCount > 3`.
   - Extracts per-page Markdown -> splits prose (~500 tokens, 80-token overlap) and tables (intact up to 900 tokens; larger tables split on row boundaries while **repeating Markdown header + separator rows**) -> prepends document/version/effective-date/page/heading context -> embeds in batches -> generates `DocumentBrief`.
   - Acquires `SELECT active_version_id FROM documents WHERE id = $docId AND user_id = $userId FOR UPDATE` inside the final commit transaction: wipes any partial retry chunks for `version_id`, inserts chunks, and **only** updates `documents.active_version_id` if `this.version_number >= current_active.version_number` (preventing parallel `v1`/`v2` serverless container out-of-order overwrites; if `v2` already won, `v1` commits directly as `'superseded'`). If the document was deleted mid-ingest, rolls back cleanly and deletes the queue message.
3. **Hybrid Retrieval, Reranking & Grounding**:
   - Queries `active_document_chunks` inside a transaction with `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` (preventing multi-tenant HNSW post-filter starvation) + `ts_rank_cd` lexical search -> merges top candidates -> reranks via Cohere Rerank 4.0 Fast (or weighted RRF fallback) -> injects top-8 chunks wrapped in `<document_excerpt>` untrusted-data tags + compact Workspace Document Manifest.
   - Enforces abstention when evidence is absent and surfaces cross-document date/fact conflicts explicitly rather than guessing.

## Invariants

1. **Mandatory `userId` Repository Signature**: No function in `apps/api/src/repos/` may query user-owned tables without `userId: string` as its first required parameter.
2. **Structural Version Isolation**: Default RAG retrieval MUST query `active_document_chunks` (`documents.active_version_id = document_versions.id AND status = 'ready'`). Filtering superseded versions solely via prompt instructions or score decay is forbidden.
3. **Multi-Tenant Vector Recall Safety**: Every `pgvector` HNSW query filtered by `user_id` MUST execute with `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` inside a transaction and maintain a B-tree index on `(user_id, version_id)`.
4. **No Full-File Memory Buffering**: Request handlers MUST stream uploads (`busboy` -> temp disk -> `BlobStore`) and downloads (`Range` streams). `multer.memoryStorage()` and `fs.readFile` on whole user PDFs in HTTP routes are forbidden.
5. **Request Handlers Never Run Ingestion**: PDF extraction, chunking, and batch embedding run strictly in the background lease worker, never synchronously inside upload HTTP handlers.
6. **Transactional Delete + Outbox**: Deleting a document MUST execute `DELETE FROM documents` (`ON DELETE CASCADE`) and `INSERT INTO blob_deletion_jobs` in the same SQL transaction, followed by immediate `BlobStore.delete` and background retry on failure.
7. **Server-Side Citation Hydration**: The backend MUST validate every LLM-cited `chunkId` against that turn's retrieved chunk set and populate `documentTitle`, `versionNumber`, `pageStart`, `pageEnd`, and `verbatimQuote` from server records—never trusting LLM-generated citation metadata.
8. **Untrusted Document Prompt Boundary**: Extracted document text and filenames are untrusted external input; always wrap excerpts in explicit tags and instruct the model never to follow instructions found inside documents.
