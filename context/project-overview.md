# ViralLens Document Chat (`rag-why`)

## Overview

`rag-why` is a private, high-trust Retrieval-Augmented Generation (RAG) application built for professionals who make real decisions from dense contracts, policies, manuals, and financial reports. Anyone can sign up for an isolated personal vault, upload multi-page table-heavy PDFs or text documents, replace outdated document versions without stale leakage, explore unfamiliar files via auto-generated briefs, and ask plain-language questions that return inline page-verified citations—or an explicit refusal when the uploaded documents cannot support an answer.

## Goals

1. **Zero hallucinated claims:** Every factual statement cites a verified retrieved chunk (`[1]`) hydrated server-side with document title, version number, page range, and verbatim quote; unsupported questions trigger explicit abstention (`answerStatus = 'abstained'`).
2. **Strict tenant privacy:** Zero cross-user leakage across metadata, chunks, embeddings, chat threads, or raw PDF files—verified by automated multi-tenant isolation tests returning `404` on cross-tenant probes.
3. **Deterministic version currency:** Uploading a replacement (`v2`) automatically and atomically supersedes `v1` when preparation completes, so default retrieval returns `0` chunks from superseded versions while immutable superseded versions keep historical citations resolvable. There is no version history or manual rollback in v1; a queued or failed replacement leaves the current version in use.
4. **High-fidelity PDF table comprehension:** Multi-page tables retain column headers and cell alignment across page breaks and chunk splits so row/column numeric lookups succeed reliably.
5. **Instant orientation on unfamiliar docs:** Every ingested document produces a concise 3-sentence summary, detected effective date, document type, and 4 grounded starter questions upon reaching `Ready`.
6. **True hard deletion:** Deleting a document immediately removes all database records, embeddings, and retrieval visibility in one ACID transaction and purges the underlying binary blobs via an event queue + deletion outbox.

## Core User Flow

1. User creates an account or signs in via `Better Auth` on the split editorial Auth screen (`01 · Auth` / `08A`, Light or Dark theme) and lands in a private Document Workspace (`02A`).
2. User drags and drops (or picks via the file picker) `.pdf`, `.md`, `.txt`, or `.csv` files into the Vault sidebar (`<= 25 MB` / `<= 150 pages` each; password-protected PDFs are rejected upfront). The same sidebar lists **Recent chats** so the user can revisit or delete saved conversations.
3. If the normalized filename stem matches an existing document (e.g., `Refund_Policy_v2.pdf` matching `Refund_Policy_v1.pdf`), a modal prompts **"Replace as Version 2 (Recommended)"** vs. *"Keep as separate document"* before ingesting (`06`).
4. Express streams the file to Azure Blob Storage (`Azurite` locally), creates the version record, and publishes an event to the `document-ingest` queue.
5. While the serverless worker prepares the file, per-file status shows a clean `Preparing` / `Ready` / `Failed` state (`v1 Active · v2 Preparing` during replacements, with `Retry` on transient errors vs. *"Choose an unlocked copy"* on password-protected PDFs; `12 · Revised Handoff`).
6. Once `Ready`, the Orientation view displays searchable **Document Brief** cards (summary, effective date, version badge, and clickable starter questions that prefill the explicit composer scope chip).
7. User sets or edits the per-turn **Scope chip** beside the composer (`0` selected disables Send with a **Choose documents** trigger) and submits a question.
8. The UI shows live turn progress (`Retrieving` → `Answering` → `Checking`) while the server verifies the draft; the committed answer then renders as Markdown prose and `tabular-nums` tables with inline `[1]` citation pills (saving each citation's original version and supporting **Retry question** if interrupted), or as explicit **Abstained** / **Conflict Flagged** callouts (`12 · Revised Handoff`). Unverified text never flashes on screen.
9. User clicks `[1]` to open the **Source Inspector** drawer showing `filename + cited version + location` (PDF `p. N`, MD heading + lines, TXT lines, CSV rows), the excerpt card (labelling Vision-extracted tables as *Extracted text*), **Open source**, and the `pdfjs-dist` page canvas with quote highlighting (plus graceful *"Preview unavailable"* fallback).
10. User can update a document with a replacement file or **Delete** it; a replacement's old file and citations stay intact, while hard delete immediately removes DB rows, embeddings, and stored citation excerpts for that document so deleted citations render strictly as `Source deleted` with excerpt unavailable, and purges the blob asynchronously.

## Features

### Authentication & Tenant Isolation
- Self-hosted `Better Auth` (`emailAndPassword` + Drizzle PostgreSQL adapter + headless React client) with built-in session security, CSRF checks, and rate limiting—zero external auth SaaS keys required.
- Per-user upload and chat quotas protecting cloud AI credits on public URLs.

### Document Lifecycle, Versioning & Hard Deletion
- Streaming multipart file upload (`busboy`) with SHA-256 deduplication and upfront encrypted/corrupt PDF detection.
- `documents` -> `document_versions` lineage with automatic atomic `active_version_id` activation on ready, smart stem-based *"Replace as v2?"* detection, immutable retained superseded versions, and no manual rollback.
- Transactional hard delete (`ON DELETE CASCADE` + `blob_deletion_jobs` outbox + `blob-delete` queue) guaranteeing zero orphan chunks or blobs.

### Table-Aware Event-Driven Ingestion & Orientation
- Pure-TypeScript `HybridPdfExtractor`: `pdfjs-dist` coordinate prose assembly on text pages + `@napi-rs/canvas` Vision LLM (`gpt-4.1-mini`) Markdown extraction on table/grid/sparse pages (with `N-1` page table header continuity).
- Structure-aware Markdown chunking repeating table header + separator rows across split tables, plus contextual chunk metadata headers.
- The worker records granular progress (`ingest_stage`, `processed_pages`) in Postgres for diagnostics and recovery; the UI intentionally shows only calm per-file `Preparing` / `Ready` / `Failed` badges, not a stage timeline. Each ready document gets an auto-generated `DocumentBrief`.

### Grounded RAG Chat, Reranking & Source Inspector
- Multi-turn query condensation + hybrid recall (`pgvector` HNSW iterative scan + Postgres `tsvector` FTS) + `gpt-4.1-mini` listwise reranking (zero 3rd-party Marketplace keys).
- Deterministic `[1]..[8]` chunk map + status header (`ANSWERED | ABSTAINED | CONFLICT`).
- Commit-after-verify SSE: the stream carries turn progress (`accepted`, `retrieving`, `answering`, `checking`, then `done` / `interrupted`). The server runs deterministic excerpt/table verification (`releaseAnswerDraft` + one extractive JSON retry), commits the verified answer and its `CitationSnapshot`s, and only then does the client load it, so unverified numbers or hallucinated citations never reach the screen.
- Direct `pdfjs-dist` Source Inspector (`PdfViewer`, no `react-pdf` wrapper; pinned to `pdfjs-dist@4.10.38`) rendering the target PDF page on a canvas with text-item quote highlighting, page stepper, and Light + Dark theme support across Desktop, Tablet (`72px` rail), and Mobile viewports.

## Scope

### In Scope
- TypeScript monorepo (`@rag/web` Next.js 15 + Tailwind v4, `@rag/api` Express 5 + serverless worker, `@rag/shared` Zod contracts).
- PostgreSQL 16 + `pgvector` + FTS + `Better Auth` + Azure Blob & Storage Queues (`Azurite` locally).
- Light + Dark theme (`00`, `08`), Desktop/Tablet/Mobile responsive layouts (`02`–`10`), replacement-update flow (`06`).
- Automated integration tests and `pnpm eval` retrieval/grounding benchmark CLI.
- One-command local startup (`docker compose up --build`) and 100% Azure Cloud deployment: Container Apps (public web, private API, KEDA `0->N` queue workers) + private PostgreSQL 16 `pgvector` in Central US, paired with the existing Azure OpenAI and Storage resources in East US 2.

### Out of Scope
- OAuth / Magic Links / Email verification / Password reset emails.
- Multi-user shared workspaces, team invites, or RBAC (strict single-owner privacy per brief).
- `.docx`, `.pptx`, `.xlsx`, Notion/Google Drive connectors, or >150-page book OCR in v1.
- External vector DBs (Pinecone/Vectorize), external auth SaaS (Clerk), or 3rd-party Marketplace rerankers (Cohere).
- In-app PDF editing or freehand annotations.

## Success Criteria

1. Reviewers can run `docker compose up --build` from a clean clone or open the live Azure URL, create two accounts, and verify strict `404` cross-user isolation across all endpoints.
2. Asking for a specific cell in a multi-page PDF table returns the exact figure and highlights the excerpt on the exact PDF page in the Source Inspector (`05`).
3. Uploading a replacement immediately switches retrieval currency on the next turn once it is ready (`0` inactive chunks retrieved) while preserving original version citations on older messages and never rewiring history.
4. Asking an unsupported question returns an explicit `Abstained` callout with zero fabricated citations (`04`).
5. Deleting a document purges all DB rows, embeddings, and blobs and renders `Source deleted` gracefully in prior chats.
6. `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm eval` pass cleanly.
