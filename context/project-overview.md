# ViralLens Document Chat (`rag-why`)

## Overview

`rag-why` is a private, high-trust Retrieval-Augmented Generation (RAG) application built for professionals who make real decisions from dense contracts, policies, manuals, and financial reports. Anyone can sign up for an isolated personal vault, upload multi-page table-heavy PDFs or text documents, replace outdated document versions without stale leakage, explore unfamiliar files via auto-generated briefs, and ask plain-language questions that return inline page-verified citations—or an explicit refusal when the uploaded documents cannot support an answer.

## Goals

1. **Zero hallucinated claims:** Every factual statement cites a verified retrieved chunk (`[1]`) hydrated server-side with document title, version number, page range, and verbatim quote; unsupported questions trigger explicit abstention (`answerStatus = 'abstained'`).
2. **Strict tenant privacy:** Zero cross-user leakage across metadata, chunks, embeddings, chat threads, or raw PDF files—verified by automated multi-tenant isolation tests returning `404` on cross-tenant probes.
3. **Deterministic version currency:** Uploading a newer version (`v2`) atomically supersedes `v1` on completion so default retrieval returns `0` chunks from superseded versions while preserving historical chat provenance.
4. **High-fidelity PDF table comprehension:** Multi-page tables retain column headers and cell alignment across page breaks and chunk splits so row/column numeric lookups succeed reliably.
5. **Instant orientation on unfamiliar docs:** Every ingested document produces a concise summary, detected effective date, document type, and 4 grounded starter questions within seconds of upload.
6. **True hard deletion:** Deleting a document immediately removes all database records, embeddings, and retrieval visibility in one ACID transaction and purges the underlying binary file via a transactional deletion outbox.

## Core User Flow

1. User signs up with email and password (`argon2id`) and lands in an empty, private Document Workspace.
2. User drags and drops one or more `.pdf`, `.md`, `.txt`, or `.csv` files (up to 25 MB / 150 pages each).
3. If the filename stem matches an existing document (e.g., `Refund_Policy_v2.pdf` matching `Refund_Policy_v1.pdf`), the upload modal offers a 1-click **"Replace as Version 2 (Recommended)"** action alongside *"Keep as separate document."*
4. Express streams the file to `BlobStore`, enqueues an ingestion job, and transitions the version badge from `Queued` -> `Processing` -> `Ready` in real time.
5. Once `Ready`, the user sees an auto-generated **Document Brief** (summary, stated effective date, page count, and 4 clickable starter questions) for unfamiliar files.
6. User clicks a starter question or types a custom question (scoped to all active documents or a selected subset).
7. Assistant streams a grounded answer with inline `[1]` citation pills, or clearly abstains / flags cross-document conflicts if two active documents disagree.
8. User clicks `[1]` to open the **Source Inspector** drawer showing the highlighted verbatim excerpt alongside the embedded PDF jumped directly to `#page=N`.
9. User uploads a revised version (`v2`) or deletes a document; subsequent answers immediately reflect `v2` (or omit the deleted document completely), while older chat messages display `v1 (superseded)` or `Source deleted` badges without breaking.

## Features

### Authentication & Tenant Isolation
- Email + password signup, login, logout, and session check using `argon2id` and `httpOnly` session cookies.
- Per-IP auth rate limiting and per-user upload/chat quotas to protect cloud AI credits on public URLs.

### Document Lifecycle, Versioning & Hard Deletion
- Streaming multipart file upload (`busboy`) with SHA-256 content-hash deduplication and immediate detection of password-protected or corrupt PDFs.
- First-class `documents` -> `document_versions` lineage with atomic `active_version_id` swap, version history viewer, and 1-click rollback to a prior version.
- Smart upload stem normalization (`_v1`, `_v2`, `-final`, `(1)`, year suffixes) to prevent accidental side-by-side stale versions.
- Transactional hard delete (`ON DELETE CASCADE` + `blob_deletion_jobs` outbox) guaranteeing both DB rows and object-store blobs are gone.

### Table-Aware Ingestion & Document Orientation
- In-house pure-TypeScript `HybridPdfExtractor`: parses `(x, y)` text coordinates and PDF vector drawing operators via `pdfjs-dist` to assemble clean prose pages directly in milliseconds, while rendering pages with detected table grids, multi-column alignments, or low text density via `@napi-rs/canvas` to Vision LLM (`gpt-4.1-mini` / `gpt-4o-mini`) with trailing header context from page `N-1`.
- Structure-aware Markdown chunking that keeps tables whole up to token budget and repeats Markdown header + separator rows across split sub-chunks.
- Contextual chunk headers (`[Document | Version | Effective Date | Pages | Heading Path]`) embedded alongside prose/tables.
- Auto-generated `DocumentBrief` (3-sentence summary, `docType`, `statedEffectiveDate`, 4 grounded starter questions).

### Grounded RAG Chat & Source Verification
- Multi-turn query condensation + hybrid retrieval (`pgvector` HNSW iterative scan + Postgres `tsvector` FTS) + cross-encoder reranking (`Cohere Rerank 4.0 Fast` on Azure Foundry, with weighted RRF fallback).
- Workspace Document Manifest injected into every chat turn so corpus-wide inventory questions (*"What documents did I upload?"*) know about every active file.
- Explicit cross-document conflict reporting (`conflict_flagged`) and evidence-floor abstention (`abstained`).
- Streaming SSE responses with side-by-side PDF viewer (`Range`-enabled authenticated route) and verbatim quote highlighting.

## Scope

### In Scope
- Full-stack TypeScript monorepo (`apps/web` Next.js + Tailwind, `apps/api` Express 5, `packages/shared` Zod contracts).
- PostgreSQL 16 + `pgvector` + Postgres FTS + Postgres lease-based async worker + `BlobStore` (`AzureBlobStore` + `LocalDiskBlobStore`).
- `.pdf`, `.md`, `.txt`, and `.csv` uploads up to 25 MB / 150 pages per file.
- Automated integration tests (tenant isolation, version swap, hard delete, table chunking) and CLI retrieval eval suite (`pnpm eval`).
- One-command local startup (`docker compose up --build`) and live cloud deployment.

### Out of Scope
- OAuth / Magic Links / Email verification / Password reset emails (adds evaluator signup friction without testing core RAG privacy).
- Multi-user shared workspaces, team invites, or RBAC (brief explicitly mandates strict single-owner privacy: *"Nobody else should ever see them"*).
- `.docx`, `.pptx`, `.xlsx`, Notion/Google Drive connectors, or >150-page OCR book scans in v1.
- External vector databases (Pinecone, Qdrant, Vectorize) or external Redis queues—intentionally excluded so deletion and version swaps remain 100% ACID inside Postgres.
- Editing PDFs in-app or annotating source files.

## Success Criteria

1. Reviewers can run `docker compose up --build` from a clean clone (with `.env` configured) or open the deployed URL, sign up two separate users, and verify zero cross-user visibility (`404` on all cross-tenant endpoints).
2. Asking for a specific cell in a multi-page PDF financial/policy table returns the exact number and opens the exact PDF page when clicking `[1]`.
3. Uploading `v2` of a policy with changed numbers causes the very next chat turn to cite `v2` exclusively, with `0` chunks from `v1` entering retrieval.
4. Asking an unanswerable or trick out-of-scope question returns an explicit abstention with zero fabricated citations.
5. Deleting a document removes all DB rows (`documents`, `document_versions`, `document_chunks`), purges the blob from `BlobStore`, and prevents all subsequent retrieval or file streaming immediately.
6. `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm eval` all pass cleanly.
