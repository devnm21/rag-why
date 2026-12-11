# Progress Tracker

Update this file after every meaningful implementation change.

## Current Phase

- **Unit 01 complete** — Shared contracts, pgvector schema, Better Auth foundation, tenant-scoped repos, and integration tests.

## Current Goal

- **Unit 02**: Document Vault, Versioning, `Make active` Rollback & Hard Delete API (`02-document-vault-api.md`).

## Completed

- Initialized Six-File Context System (`CLAUDE.md`, `AGENTS.md`, `context/*`, `context/specs/00-build-plan.md`, `context/specs/01-monorepo-and-schema.md`).
- Provisioned Azure resource group `rg-rag-why` (`eastus2`) on `pydev21@gmail.com`: Azure AI Services (`ragwhy-ai-dn2612` with `gpt-4o`, `gpt-4.1-mini`, `text-embedding-3-small`), private Azure Blob Storage (`ragwhystoredn2612` / `documents`), and Azure Storage Queues (`document-ingest`, `document-ingest-poison`, `blob-delete`), and wrote gitignored `.env`.
- Scaffolded clean monorepo boilerplate (`pnpm-workspace.yaml`, `docker-compose.yml`, `packages/shared`, `apps/api` Express + worker entrypoints, `apps/web` Next.js + Tailwind + `ui-context.md` CSS variables).
- Created full Penpot design set for ViralLens Document Chat via Penpot MCP (local server, session `3cpjflprpj`): token set `rag-why` (26 color/radius tokens from `ui-context.md`) + 9 boards across 8 pages — Tokens/Components, Auth, Workspace empty vault, Orientation (Document Briefs), Grounded chat w/ citations+table, Trust States (abstained/conflict/processing/failed/superseded), Source Inspector, Upload replace-as-v2 modal + version history, Mobile chat + inspector sheet. Rebuildable scripts + PNG exports in `design/penpot/` (`README.md` documents the flow and Plugin API gotchas). Geist is not bundled in Penpot, so Inter + IBM Plex Mono are used (spec fallbacks). Follow-up variants added: `08 · Dark Mode` (4 boards), `09 · Tablet` (rail portrait, inspector overlay, landscape), `10 · Processing & Empty States` (ingest pipeline detail, no-docs-in-scope, brief-generation skeletons), and `11 · Prototype Flow` (SVG-copy boards wired with 17 hotspot click interactions: Auth→Orientation→Chat→Inspector, inspector ×→back, upload Replace→Chat / Keep→Orientation).
- Applied 2026-12-12 design-review revisions: new Penpot page `12 · Revised Handoff` (9 boards: signup+credential-error auth, first-upload with limits beside chooser + plain-language data handling, simple per-file Preparing/mixed-batch outcomes, Document briefs with search + New chat + scope-beside-composer, chat with per-turn scope line + citation on the table + streaming/interrupted-retry/abstained/conflict-both-sources states, version-activation own surface with Make active, deletion confirmation stating historical-chat effect + Source-deleted state, inspector with filename+version+location/Open source/preview-failure fallback/MD-TXT-CSV locations, 320px mobile with keyboard + table scroll region) and prototype v2 on page 11 (signup→upload→Preparing→briefs→chat→table citation→inspector→back, 15 hotspot interactions, upload branch). Contracts + AA token corrections (light muted `#78766F` 4.24:1 → `#625F55`; dark accent split fill `#35619E` / text `#7FA6D9`) recorded in `context/ui-context.md` (§ Contrast Corrections, § Interaction Contracts). Pages 01–10 kept as reference; page 12 + prototype v2 are the handoff source of truth.
- **Unit 01 (2026-12-12)**: `packages/shared` Zod contracts (`DocumentVersionStatus`, `IngestStage`, `AnswerStatus`, `ExtractionSource`, `SourceLocation` w/ union-level range refine, `CitationSnapshot`, `ApiErrorEnvelope`, `ChatTurnScope`) + schema unit tests. `apps/api` Drizzle schema + tracked migration (`vector` extension first, Better Auth `user`/`session`/`account`/`verification`, domain tables, composite ownership FKs, `active_version_id` `ON DELETE NO ACTION`, HNSW/GIN/B-tree indexes, `active_document_chunks` view + `pgView`). Better Auth Express mount (`/api/auth/*splat` before JSON), credentialed CORS to `NEXT_PUBLIC_APP_URL`, `session.cookieCache` disabled, `requireAuth`, `ApiErrorEnvelope` errors, test-only `/api/test/documents/:id` (injected in tests only; `server.ts` does not mount it), `repos/documents` with `userId`-first `findDocumentForUser`. Vitest integration tests use disposable `rag_why_test_*` databases derived from `PG_ADMIN_URL` (never `rag_why`). Verified `pnpm typecheck`, `pnpm build`, `pnpm test` ×5 (all exit 0, no unhandled teardown errors), `db:migrate` via root `.env` when `DATABASE_URL` is unset, double `db:migrate` on a fresh disposable DB (10 tables + `vector`, FKs/indexes/view), and `drizzle-kit generate` with no schema drift (`0000_snapshot.json` baselined).

## In Progress

- None.

## Next Up

- **Unit 02**: Document Vault, Versioning, `Make active` Rollback & Hard Delete API (`02-document-vault-api.md`).

## Open Questions

- None — all product, UX (`12 · Revised Handoff`), auth (`Better Auth`), reranking (`gpt-4.1-mini`), streaming, storage, queue, and Azure cloud decisions are approved.

## Locked Infrastructure & Architecture Decisions

- **Target Cloud**: 100% Azure (`Azure Container Apps` for `apps/web`, `apps/api`, and KEDA `azure-queue` `minReplicas: 0` serverless `worker`; `Azure Database for PostgreSQL Flexible Server` with `vector` extension; `Azure Blob Storage` + `Azure Storage Queues`; and `Azure OpenAI` `gpt-4o`, `gpt-4.1-mini`, `text-embedding-3-small`) in `rg-rag-why` on `pydev21@gmail.com` (`AZURE_CONFIG_DIR=~/.azure-personal`).
- **Auth**: Self-hosted `Better Auth` (Express 5 `toNodeHandler` + Drizzle PostgreSQL adapter + headless React client) — zero external Clerk/Auth0 keys needed for `docker compose up`.
- **PDF Table & Multi-Format Extraction**: In-house pure-TypeScript `HybridPdfExtractor` (`pdfjs-dist` coordinate prose + `@napi-rs/canvas` `gpt-4.1-mini` Vision Markdown tables labelled *Extracted text*) + MD/TXT line-range & CSV row-range chunking.
- **Reranking & Streaming Citations**: Hybrid recall (`SET LOCAL hnsw.iterative_scan = 'relaxed_order'` + `tsvector`) + `gpt-4.1-mini` listwise reranking (no 3rd-party Cohere Marketplace billing), deterministic `[1]..[8]` chunk map + status header SSE stream, and `pdfjs` (`react-pdf`) Source Inspector with quote highlighting + fallback.

## Architecture Decisions

- **Postgres 16 + `pgvector` over Cloudflare Vectorize / Pinecone**: Vectorize has up to 30s–2m eventual-consistency lag on inserts/deletes (verified July 2026 Cloudflare changelog), breaking immediate Q&A after `v2` upload or hard delete. Single Postgres keeps version swaps and deletes ACID.
- **`BlobStore` (`AzureBlobStore` + `LocalDiskBlobStore`) + `blob_deletion_jobs` Outbox over Postgres `bytea`**: Storing 25 MB PDFs in `bytea` bloats WAL/backups and buffers full files in Node heap. Object storage + local disk volume preserves 1-command `docker compose up` while transactional outbox guarantees zero orphan blobs on delete.
- **Azure Document Intelligence `prebuilt-layout` + `HybridPdfJsVisionExtractor` Fallback over OSS Python Containers (`Docling` / `Marker`)**: CPU benchmarks show `Docling` needs 2.2 GB compressed image / 4.7 GB RAM / ~5s per page and `Marker` needs 12.3 GB RAM without GPU—breaking fast local Docker startup and cheap containers. Pure-TS adapters keep `docker compose up` fast and lightweight.
- **`SET LOCAL hnsw.iterative_scan = 'relaxed_order'` + `(user_id, version_id)` B-tree**: Prevents `pgvector` HNSW post-filter starvation where small tenants get 0 or truncated rows when filtering by `WHERE user_id = $1`.
- **Lease-Based Ingestion Worker (`locked_until` + `attempt_count`)**: Prevents documents from staying stuck in `processing` forever if an API container restarts mid-extraction. *(Unit 01 schema omits lease columns; queue visibility owns leases per revised plan.)*
- **Unit 01 additions**: `active_document_chunks` view filters `documents.active_version_id` + `document_versions.status = 'ready'`. `documents.active_version_id` composite FK uses `ON DELETE NO ACTION` so active versions cannot be deleted until deactivated. Better Auth `session.cookieCache.enabled = false` for immediate sign-out. `BETTER_AUTH_*` + `NEXT_PUBLIC_APP_URL` env validation with dev-only localhost defaults.

## Caught AI Mistakes

- **Initial Draft Mistake #1 (Caught during pre-code review)**: Initial architecture draft proposed storing 25 MB PDFs in Postgres `bytea` AND proxying `/api/*` multipart uploads through Vercel Next.js rewrites using `multer.memoryStorage()`. Caught two production defects: (a) Vercel serverless functions reject request bodies `>4.5 MB` (`413 FUNCTION_PAYLOAD_TOO_LARGE`) unless configured/bypassed, and (b) `memoryStorage()` + `bytea` buffers entire PDFs in Node RAM. Replaced with streaming `busboy` -> `BlobStore` (`AzureBlobStore` / `LocalDiskBlobStore`) + `blob_deletion_jobs` outbox.
- **Penpot Plugin API gotchas (caught while building `design/penpot/`)**: (1) `createBoard()` auto-adds to the *current* page — a newly created page must be `openPage()`d and awaited ~500ms before appending anywhere, else `Cannot modify a page that is not currently active` and orphan boards land on the wrong page (cleanup script in `design/penpot/cleanup.js`). (2) Shape names derived from text content can fail validation (`Code: :name`) — notably names **ending in `/`** after slicing; `safeName()` in `design/penpot/lib.js` sanitizes + trims trailing `/`. (3) Token-set names containing `/` are rejected by this build — set is named simply `rag-why`. (4) Remote Penpot MCP (`design.penpot.app/mcp/stream`) returns `401` without OAuth/`userToken`; the local `npx @penpot/mcp@latest` path (plugin `http://localhost:4400/manifest.json`, MCP `:4401`) works with no secret.
- **Unit 01 #1 — `db/migrate.ts` CLI guard (Vitest `process.exit`)**: **Symptom**: `pnpm test` reported 13 passing tests but failed with unhandled `process.exit(1)` because importing `runMigrations` executed `main()` without `DATABASE_URL`. **Root cause**: migration module always invoked CLI entry on import. **Fix**: run `main()` only when `import.meta.url` matches the executed `tsx` entry file.
- **Unit 01 #2 — `authSchema` export typecheck**: **Symptom**: `tsc` failed on missing `session` / `verification` bindings in `domain-schema.ts`. **Root cause**: shorthand `authSchema` object referenced symbols not imported from `auth-schema.ts`. **Fix**: import `session` and `verification` alongside `user` / `account`.
- **Unit 01 #3 — SQL fixture ordering for composite active pointer**: **Symptom**: integration seeds could violate `documents_active_version_fk` when setting `active_version_id` before the version row existed. **Root cause**: insert order in hand-written SQL fixtures. **Fix**: insert version first, then `UPDATE documents SET active_version_id`.
- **Unit 01 review — flaky test teardown (57P01)**: **Symptom**: ~1/3 Vitest runs exited 1 with unhandled `terminating connection due to administrator command` after passing tests. **Root cause**: `pool.end()` then `DROP DATABASE … WITH (FORCE)` raced idle pool sockets without an `error` listener. **Fix**: attach scoped pool `error` handlers, `pg_terminate_backend` for the disposable DB, then `DROP DATABASE` (test DB name only).
- **Unit 01 review — drizzle-kit + snapshot**: **Symptom**: `drizzle-kit generate` crashed resolving `@rag/shared` (no CJS `default` export) and lacked `0000_snapshot.json`, so the next generate would re-emit the whole schema. **Root cause**: `exports` import-only + missing baseline snapshot. **Fix**: add `default` export condition on `@rag/shared`, declare composite `foreignKey`s in ORM, commit `drizzle/meta/0000_snapshot.json`; generate now reports no changes.
- **Unit 01 review — `db:migrate` env loading**: **Symptom**: `env -u DATABASE_URL pnpm --filter @rag/api db:migrate` failed despite repo-root `.env`. **Root cause**: migrate CLI read only `process.env.DATABASE_URL` and skipped `loadEnv()` / root dotenv. **Fix**: shared `loadRootEnvUnlessTest()` and migrate entry uses `loadEnv().DATABASE_URL` (explicit env still wins).
- **Unit 01 review — repo `userId` invariant**: **Symptom**: `findDocumentForUser(db, userId, documentId)` violated architecture invariant 1. **Root cause**: repository signature ordered `db` before `userId`. **Fix**: `findDocumentForUser(userId, documentId, db)` and updated test route caller.

## Session Notes

- Git author verified as `Devakumar NM <pydev21@gmail.com>`; GitHub CLI authenticated as `devnm21`.
- Local Docker CLI (`27.3.1`), Node (`v22.14.0`), and `pnpm` (`9.15.4`) are installed; Docker Desktop daemon needs to be started (`open -a Docker`) before running DB migrations and integration tests in Unit 01.