# ViralLens Document Chat — V1 Engineering Specification

## 1. Product Goal & Core User Promises
A private, multi-tenant RAG web application where anyone can sign up, upload complex PDFs and text documents, manage document revisions, and ask plain-language questions backed by verifiable page-level citations—or get an explicit refusal when the uploaded corpus does not support an answer.

Mapped directly to early user requirements:
1. **"A wrong answer is worse than no answer, and I need to see where each answer came from."**
   - Retrieval confidence floor + structured grounding contract (`answered | abstained | conflict_flagged`).
   - Inline citations (`[1]`) hydrated server-side from verified chunk IDs with verbatim excerpt, document version, and clickable jump to the exact page in an authenticated PDF viewer drawer.
2. **"My documents are private. Nobody else should ever see them, or anything taken from them."**
   - `argon2id` + `httpOnly` session cookies, mandatory `userId` first-parameter repository signatures, `404` on cross-tenant ID probes, private `BlobStore` streaming with ownership verification, and XML-delimited prompt-injection boundaries around retrieved chunks.
3. **"I often upload a newer version of a document. I can't have answers coming from the old one."**
   - Logical `documents` decoupled from immutable `document_versions`.
   - New versions ingest asynchronously while the prior active version keeps serving; swap happens atomically via `documents.active_version_id` in a single Postgres transaction once ready.
   - Upload-time filename stem normalization (`Policy_v1.pdf` -> `Policy_v2.pdf`) prompts 1-click **"Replace existing as v2"** even when dragged into the main upload dropzone.
   - Superseded versions stay archived (supporting version history & 1-click rollback) and are structurally excluded from default retrieval via the `active_document_chunks` SQL view.
4. **"My files are long PDFs full of tables, not neat text."**
   - Strategy-based `DocumentExtractor` producing page-indexed Markdown (`AzureLayoutExtractor` via Azure Document Intelligence `prebuilt-layout` primary; `HybridPdfJsVisionExtractor` via `pdfjs-dist` + Vision LLM fallback on table/low-density pages).
   - Structure-aware Markdown chunker keeps tables intact up to budget and repeats Markdown table header + separator rows on every split sub-chunk.
5. **"Half my documents were written by other people. I don't always know what's in them."**
   - Ingestion generates a `DocumentBrief` (`docType`, `statedEffectiveDate`, concise summary, key topics, and 4 grounded starter questions) + injects a lightweight Workspace Document Manifest into chat context so corpus-wide orientation questions never miss active files.
6. **"When I delete something, I expect it to be gone."**
   - Single transactional metadata/index store (`Postgres 16 + pgvector`) with `ON DELETE CASCADE` across `documents -> document_versions -> document_chunks`, paired with a **Transactional Deletion Outbox (`blob_deletion_jobs`)** guaranteeing zero orphan PDFs in Azure Blob Storage or local disk even across network failures or container restarts.

---

## 2. Production Stack & Infrastructure Architecture
- **Monorepo (`pnpm` workspaces, TypeScript throughout):**
  - `apps/web`: Next.js (App Router, TypeScript, Tailwind CSS).
  - `apps/api`: Express 5 (TypeScript, Drizzle ORM, `pg`, `argon2`, `busboy` streaming uploads, lease-based Postgres background worker).
  - `packages/shared`: Shared Zod API contracts, SSE event discriminated unions, and `assertNever` helpers.
- **Database & Retrieval Store:** PostgreSQL 16 + `pgvector` (0.8+) + native `tsvector` full-text search.
- **Blob Storage (`BlobStore` interface):**
  - Cloud production: `AzureBlobStore` (`@azure/storage-blob`, private container, HTTP `Range` streaming support for instant PDF `#page=N` seeks).
  - Local / `docker compose up`: `LocalDiskBlobStore` writing to a mounted Docker volume (`/data/blobs`) so reviewers run everything in one command without cloud storage credentials.
- **AI & Parsing Providers (Azure AI Foundry primary, OpenAI-compatible fallback):**
  - Chat & Vision fallback: Azure OpenAI `gpt-4.1` / `gpt-4.1-mini` (or standard `OPENAI_API_KEY`).
  - Embeddings: `text-embedding-3-small` (1536 dims).
  - Reranker: Azure AI Foundry `Cohere Rerank 4.0 Fast` (`/v1/rerank`), with graceful fallback to weighted RRF when unconfigured.
  - Layout/Table Extraction: Azure Document Intelligence `prebuilt-layout` (`outputContentFormat: "markdown"`), with automatic fallback to `HybridPdfJsVisionExtractor`.
- **Cloud Deployment Target (100% covered by Azure credits, or Vercel + Azure):**
  - `apps/web` + `apps/api` on **Azure Container Apps** (avoids Vercel's 4.5 MB serverless request body limit on 25 MB multipart uploads and keeps cookies/SSE on clean HTTPS origins) + **Azure Database for PostgreSQL Flexible Server (`vector` extension)** + **Azure Blob Storage**.

---

## 3. Data Model & Operational Safeguards
- `users`: `id (uuid pk)`, `email (citext/lower unique)`, `password_hash`, `created_at`
- `sessions`: `id (text pk, sha256 of cookie token)`, `user_id (fk -> users cascade)`, `expires_at`, `created_at`
- `documents`: `id (uuid pk)`, `user_id (fk -> users cascade)`, `title`, `normalized_stem`, `active_version_id (uuid nullable)`, `created_at`, `updated_at`
  - Index `(user_id, normalized_stem)`.
- `document_versions`:
  - `id (uuid pk)`, `document_id (fk -> documents cascade)`, `user_id (fk -> users cascade)`, `version_number (int)`, `original_filename`, `mime_type`, `byte_size`, `sha256_hash`, `storage_key`, `page_count`
  - `status ('queued' | 'processing' | 'ready' | 'superseded' | 'failed')`
  - Worker lease fields: `locked_until (timestamptz nullable)`, `attempt_count (int default 0)`, `error_code (text nullable)`, `error_message (text nullable)`
  - Brief metadata: `stated_effective_date (text nullable)`, `doc_type (text nullable)`, `summary (text nullable)`, `suggested_questions (jsonb)`
  - `created_at`, unique `(document_id, version_number)`.
- `blob_deletion_jobs`: `id (uuid pk)`, `storage_key (text not null)`, `attempt_count (int default 0)`, `next_attempt_at (timestamptz default now())`, `last_error (text nullable)`, `created_at`
- `document_chunks`:
  - `id (uuid pk)`, `version_id (fk -> document_versions cascade)`, `document_id (fk -> documents cascade)`, `user_id (fk -> users cascade)`, `chunk_index (int)`, `block_type ('prose' | 'table')`, `page_start (int)`, `page_end (int)`, `heading_path (text[])`, `raw_content (text)`, `contextualized_content (text)`, `token_count (int)`, `embedding (vector(1536))`, `search_vector (tsvector generated always as to_tsvector('english', contextualized_content) stored)`
  - Indexes: HNSW (`vector_cosine_ops`) on `embedding`, GIN on `search_vector`, B-tree on `(user_id, version_id)` (prevents multi-tenant HNSW post-filter starvation).
- SQL View `active_document_chunks`:
  - Strict inner join enforcing `documents.active_version_id = document_versions.id AND document_versions.status = 'ready'`.
- `conversations` & `messages`:
  - `messages.citations (jsonb)` stores immutable provenance snapshots (`citationIndex`, `chunkId`, `documentId`, `documentTitle`, `versionNumber`, `pageStart`, `pageEnd`, `verbatimQuote`) so superseded or deleted documents never corrupt historical threads (UI badges `v1 (superseded)` or `Source deleted`).

---

## 4. Production Hardening Details Over Toy RAG
1. **Zero-Buffer Streaming Uploads & Content-Hash Dedup:**
   - Multipart uploads stream via `busboy` to a bounded temp file (25 MB hard cap), computing `sha256` on the fly before streaming to `BlobStore` and unlinking temp storage in `finally`.
   - Rejects encrypted/password-protected or corrupt PDFs immediately with structured error codes (`PDF_ENCRYPTED`, `PDF_CORRUPT`, `EMPTY_DOCUMENT`).
   - If `sha256_hash` matches the current active version on a replace attempt, short-circuits cleanly without re-billing parsing/embedding APIs.
2. **Crash-Resilient Lease Worker:**
   - Polls `(status = 'queued') OR (status = 'processing' AND locked_until < NOW() AND attempt_count < 3)` with `FOR UPDATE SKIP LOCKED`, renewing a 90s heartbeat lease during multi-page extraction so container restarts never strand documents in `"Processing..."`.
   - Before inserting chunks, re-acquires `SELECT id FROM document_versions WHERE id = $1 AND user_id = $2 FOR UPDATE` so deleting a doc mid-ingest aborts cleanly.
3. **Multi-Tenant `pgvector` Recall Guarantee:**
   - Runs vector recall inside a transaction with `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` and outer exact distance re-sort, combined with the `(user_id, version_id)` B-tree so small tenants never suffer HNSW post-filter starvation.
4. **Abuse & Credit Protection on Public Deployment:**
   - IP rate limits on `/api/auth/*` and per-user sliding-window limits + configurable account quotas (`MAX_DOCS_PER_USER=25`, `MAX_PAGES_PER_DOC=150`, `MAX_CHAT_TURNS_PER_HOUR=60`).

---

## 5. Retrieval, Conflict Resolution & Grounding Pipeline
1. **Follow-up Condensation:** Rewrites conversational follow-ups into standalone search queries using recent chat history.
2. **Hybrid Recall + Cross-Encoder Reranking:**
   - Queries `active_document_chunks WHERE user_id = $1` (optionally scoped to user-selected document filter).
   - Dense top-25 (`pgvector`) + lexical top-25 (`websearch_to_tsquery`) -> deduplicated -> reranked via **Cohere Rerank 4.0 Fast** -> top-8 evidence chunks.
3. **Workspace Document Manifest:** Always injects active document summaries/effective dates (~300–500 tokens) so high-level inventory questions (*"Which policies did I upload?"*) work across all files.
4. **Prompt Injection & Temporal Conflict Rules:**
   - Excerpts wrapped in `<document_excerpt ...>` tags and treated strictly as untrusted data.
   - Cross-document conflicts: Prefer explicit amending/newer `stated_effective_date` while citing both; if ambiguous, return `conflict_flagged` and present both sources side-by-side rather than guessing.
   - Missing evidence: Return `abstained` with zero fabricated citations.

---

## 6. Explicit V1 Scope Cuts
- **Email + password auth only:** Zero inbox/OAuth friction for evaluators testing multi-tenant privacy.
- **Single-user private vaults (no shared org RBAC):** Directly enforces strict document privacy.
- **Supported formats `.pdf`, `.md`, `.txt`, `.csv` up to 25 MB / 150 pages:** Focuses engineering budget on rock-solid PDF table fidelity rather than half-baked `.docx`/`.pptx` converters.
- **No external Redis or external vector DB:** Postgres handles relational state, vectors, FTS, job leases, and blob-delete outbox atomically.
