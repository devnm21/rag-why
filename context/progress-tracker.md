# Progress Tracker

Update this file after every meaningful implementation change.

## Current Phase

- Phase 0: Foundation & Context Setup (Complete) -> Ready for Unit 01

## Current Goal

- Confirm cloud credentials / local Docker daemon readiness and execute `Unit 01` (`context/specs/00-build-plan.md`): Monorepo workspace, `docker-compose.yml` (`pgvector:pg16`), shared Zod contracts, and Drizzle database schema/migrations.

## Completed

- Initialized Six-File Context System (`CLAUDE.md`, `AGENTS.md`, `context/project-overview.md`, `context/architecture.md`, `context/ui-context.md`, `context/code-standards.md`, `context/ai-workflow-rules.md`, `context/progress-tracker.md`) and `context/specs/00-build-plan.md`.
- Created `.gitignore` and `.env.example` covering Azure AI Foundry, Azure Document Intelligence, Azure Blob Storage, OpenAI fallback, and local Docker defaults.

## In Progress

- Confirming Azure subscription / API credentials and starting local Docker daemon for Postgres + `pgvector` integration tests.

## Next Up

- **Unit 01**: Monorepo Workspace, Docker Compose (`pgvector:pg16`), Shared Contracts & Database Schema.
- **Unit 02**: `argon2id` Session Auth, Rate Limiting & Multi-Tenant Isolation Tests.

## Open Questions

- Waiting on user to run `az login` (and `az account set --subscription "<personal-subscription>"`) into their personal Azure credits account before running `az` resource provisioning (currently `az` points to `Strata-Dev`, which will NOT be touched).

## Locked Infrastructure Decisions

- **Target Cloud**: 100% Azure (`Azure Container Apps` for `apps/web` + `apps/api`, `Azure Database for PostgreSQL Flexible Server` with `vector` extension, `Azure Blob Storage`, and `Azure AI Foundry` for `gpt-4.1` / `gpt-4.1-mini` / `text-embedding-3-small` / `Cohere Rerank 4.0 Fast`) in a dedicated resource group (`rg-rag-why`) on `pydev21@gmail.com` (`Azure subscription 1`, via `AZURE_CONFIG_DIR=~/.azure-personal`).
- **PDF Table Extraction**: Dropped Azure Document Intelligence completely so we don't outsource a core take-home engineering problem or introduce separate codepaths for local reviewers. Built 100% in-house in TypeScript using `pdfjs-dist` coordinate/ruling-line inspection + `@napi-rs/canvas` page rendering + `gpt-4.1-mini` Vision Markdown extraction on table/complex pages.
- **Credential Setup**: Provision Azure AI Foundry and Blob Storage resources via `AZURE_CONFIG_DIR=~/.azure-personal az` directly into local gitignored `.env`.

## Architecture Decisions

- **Postgres 16 + `pgvector` over Cloudflare Vectorize / Pinecone**: Vectorize has up to 30s–2m eventual-consistency lag on inserts/deletes (verified July 2026 Cloudflare changelog), breaking immediate Q&A after `v2` upload or hard delete. Single Postgres keeps version swaps and deletes ACID.
- **`BlobStore` (`AzureBlobStore` + `LocalDiskBlobStore`) + `blob_deletion_jobs` Outbox over Postgres `bytea`**: Storing 25 MB PDFs in `bytea` bloats WAL/backups and buffers full files in Node heap. Object storage + local disk volume preserves 1-command `docker compose up` while transactional outbox guarantees zero orphan blobs on delete.
- **Azure Document Intelligence `prebuilt-layout` + `HybridPdfJsVisionExtractor` Fallback over OSS Python Containers (`Docling` / `Marker`)**: CPU benchmarks show `Docling` needs 2.2 GB compressed image / 4.7 GB RAM / ~5s per page and `Marker` needs 12.3 GB RAM without GPU—breaking fast local Docker startup and cheap containers. Pure-TS adapters keep `docker compose up` fast and lightweight.
- **`SET LOCAL hnsw.iterative_scan = 'relaxed_order'` + `(user_id, version_id)` B-tree**: Prevents `pgvector` HNSW post-filter starvation where small tenants get 0 or truncated rows when filtering by `WHERE user_id = $1`.
- **Lease-Based Ingestion Worker (`locked_until` + `attempt_count`)**: Prevents documents from staying stuck in `processing` forever if an API container restarts mid-extraction.

## Caught AI Mistakes

- **Initial Draft Mistake #1 (Caught during pre-code review)**: Initial architecture draft proposed storing 25 MB PDFs in Postgres `bytea` AND proxying `/api/*` multipart uploads through Vercel Next.js rewrites using `multer.memoryStorage()`. Caught two production defects: (a) Vercel serverless functions reject request bodies `>4.5 MB` (`413 FUNCTION_PAYLOAD_TOO_LARGE`) unless configured/bypassed, and (b) `memoryStorage()` + `bytea` buffers entire PDFs in Node RAM. Replaced with streaming `busboy` -> `BlobStore` (`AzureBlobStore` / `LocalDiskBlobStore`) + `blob_deletion_jobs` outbox.
- *(Log implementation-time AI bugs caught by `vitest` / `pnpm eval` here during Units 01–08.)*

## Session Notes

- Git author verified as `Devakumar NM <pydev21@gmail.com>`; GitHub CLI authenticated as `devnm21`.
- Local Docker CLI (`27.3.1`), Node (`v22.14.0`), and `pnpm` (`9.15.4`) are installed; Docker Desktop daemon needs to be started (`open -a Docker`) before running DB migrations and integration tests in Unit 01.
