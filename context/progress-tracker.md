# Progress Tracker

Update this file after every meaningful implementation change.

## Current Phase

- Unit 05 (web theme and auth) is implemented on `t3/web-theme-auth` (`/Users/devakumarnm/.t3/worktrees/rag-why/t3-371f38ad`). Unit 01's Better Auth API is not in this checkout. Live signup, sign-in, persistence, and sign-out were not run.

## Current Goal

- Repeat live signup, invalid credentials, session persistence, sign-out, and protected navigation against a real Unit 01 API. Those checks were not run here.

## Completed

- Initialized Six-File Context System (`CLAUDE.md`, `AGENTS.md`, `context/*`, `context/specs/00-build-plan.md`, `context/specs/01-monorepo-and-schema.md`).
- Provisioned Azure resource group `rg-rag-why` (`eastus2`) on `pydev21@gmail.com`: Azure AI Services (`ragwhy-ai-dn2612` with `gpt-4o`, `gpt-4.1-mini`, `text-embedding-3-small`), private Azure Blob Storage (`ragwhystoredn2612` / `documents`), and Azure Storage Queues (`document-ingest`, `document-ingest-poison`, `blob-delete`), and wrote gitignored `.env`.
- Scaffolded clean monorepo boilerplate (`pnpm-workspace.yaml`, `docker-compose.yml`, `packages/shared`, `apps/api` Express + worker entrypoints, `apps/web` Next.js + Tailwind + `ui-context.md` CSS variables).
- Created full Penpot design set for ViralLens Document Chat via Penpot MCP (local server, session `3cpjflprpj`): token set `rag-why` (26 color/radius tokens from `ui-context.md`) + 9 boards across 8 pages — Tokens/Components, Auth, Workspace empty vault, Orientation (Document Briefs), Grounded chat w/ citations+table, Trust States (abstained/conflict/processing/failed/superseded), Source Inspector, Upload replace-as-v2 modal + version history, Mobile chat + inspector sheet. Rebuildable scripts + PNG exports in `design/penpot/` (`README.md` documents the flow and Plugin API gotchas). Geist is not bundled in Penpot, so Inter + IBM Plex Mono are used (spec fallbacks). Follow-up variants added: `08 · Dark Mode` (4 boards), `09 · Tablet` (rail portrait, inspector overlay, landscape), `10 · Processing & Empty States` (ingest pipeline detail, no-docs-in-scope, brief-generation skeletons), and `11 · Prototype Flow` (SVG-copy boards wired with 17 hotspot click interactions: Auth→Orientation→Chat→Inspector, inspector ×→back, upload Replace→Chat / Keep→Orientation).
- Applied 2026-12-12 design-review revisions: new Penpot page `12 · Revised Handoff` (9 boards: signup+credential-error auth, first-upload with limits beside chooser + plain-language data handling, simple per-file Preparing/mixed-batch outcomes, Document briefs with search + New chat + scope-beside-composer, chat with per-turn scope line + citation on the table + streaming/interrupted-retry/abstained/conflict-both-sources states, version-activation own surface with Make active, deletion confirmation stating historical-chat effect + Source-deleted state, inspector with filename+version+location/Open source/preview-failure fallback/MD-TXT-CSV locations, 320px mobile with keyboard + table scroll region) and prototype v2 on page 11 (signup→upload→Preparing→briefs→chat→table citation→inspector→back, 15 hotspot interactions, upload branch). Contracts + AA token corrections (light muted `#78766F` 4.24:1 → `#625F55`; dark accent split fill `#35619E` / text `#7FA6D9`) recorded in `context/ui-context.md` (§ Contrast Corrections, § Interaction Contracts). Pages 01–10 kept as reference; page 12 + prototype v2 are the handoff source of truth.
- **Unit 05 implemented** (`apps/web` only): theme system and email auth screens per `context/specs/05-ui-theme-and-auth.md`, with `better-auth@1.7.30` pinned exactly, `vitest@^3.0.7` added as a web devDependency, and node-environment Vitest coverage for the session interpreter, routing table, error mapping, password/email validation, theme cookie parsing, and shipped-source guards. Lockfile updated by the install.

## In Progress

- **Unit 05** code is in this checkout and re-verified here after review. `better-auth` is pinned exactly `1.7.30`. `vitest` `^3.0.7` resolved to `3.2.7` during the test run. Commands run in `/Users/devakumarnm/.t3/worktrees/rag-why/t3-371f38ad` after the review fixes:
  - `pnpm --filter @rag/web typecheck` — exit 0.
  - `pnpm --filter @rag/web test` — exit 0. Vitest v3.2.7: 6 files passed, 62 tests passed.
  - `pnpm --filter @rag/web build` — exit 0. Next.js 15.5.29. Routes `/`, `/sign-in`, `/sign-up`, `/workspace` are all dynamic (`ƒ`).
- With no API on port 4000, `next start` on port 3215: `GET /`, `/sign-in`, `/sign-up`, and `/workspace` each returned HTTP 200 with the session-failure panel and no redirect. `Cookie: rag_theme=dark` rendered `data-theme="dark"`.
- T3 preview on that server, viewport 1280×900: grid columns `563.195px 716.797px`, editorial and form padding `64px`, card padding `40px`, card max-width `560px`. Theme toggle set `rag_theme=dark` and `data-theme="dark"` (body background `rgb(21, 20, 18)`). Toggling back removed `data-theme` and set `rag_theme=light` (background `rgb(248, 247, 244)`). A full navigation to `/sign-up` kept the dark attribute from the cookie. The sign-in form was not shown, because the session probe correctly treated the down API as unavailable.
- T3 preview's resize control did not change `window.innerWidth` (it stayed 1280). A local headless Chrome device-metrics check then measured `/sign-in`: at 320×800 CSS px, `scrollWidth === 320` (no horizontal overflow), one grid column, heading/toggle/card right edges at 304. The same at `html` font-size `32px` (200% text). At 1280×900, no overflow and the 44/56 split above.
- Live signup, invalid credentials, reload persistence, sign-out, and signed-in navigation were not run. No committed Unit 01 server was available without colliding with this check.

## Next Up

- Repeat live signup, invalid credentials, session persistence, sign-out, and protected navigation once a real Unit 01 API is available. Layout and theme were checked with the API down.
- **Unit 01**: Shared Contracts, `pgvector` Schema & `Better Auth` Foundation (`01-db-and-better-auth.md`) — parallel, not in this checkout.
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
- **Lease-Based Ingestion Worker (`locked_until` + `attempt_count`)**: Prevents documents from staying stuck in `processing` forever if an API container restarts mid-extraction.

## Caught AI Mistakes

- **Initial Draft Mistake #1 (Caught during pre-code review)**: Initial architecture draft proposed storing 25 MB PDFs in Postgres `bytea` AND proxying `/api/*` multipart uploads through Vercel Next.js rewrites using `multer.memoryStorage()`. Caught two production defects: (a) Vercel serverless functions reject request bodies `>4.5 MB` (`413 FUNCTION_PAYLOAD_TOO_LARGE`) unless configured/bypassed, and (b) `memoryStorage()` + `bytea` buffers entire PDFs in Node RAM. Replaced with streaming `busboy` -> `BlobStore` (`AzureBlobStore` / `LocalDiskBlobStore`) + `blob_deletion_jobs` outbox.
- *(Log implementation-time AI bugs caught by `vitest` / `pnpm eval` here during Units 01–08.)*
- **Unit 05 theme toggle (caught in review, before the browser check):** the first implementation set `document.documentElement.dataset.theme = "light"`, while the server render and the first-paint script remove `data-theme` for light. Dark styles still key off `[data-theme="dark"]`, so the screen looked light, but the attribute no longer matched the cookie path. The toggle now sets the attribute only for `dark` and removes it for `light`. Confirmed in the T3 preview: after switching back, `data-theme` was `null` and the canvas was `rgb(248, 247, 244)`.
- **Penpot Plugin API gotchas (caught while building `design/penpot/`)**: (1) `createBoard()` auto-adds to the *current* page — a newly created page must be `openPage()`d and awaited ~500ms before appending anywhere, else `Cannot modify a page that is not currently active` and orphan boards land on the wrong page (cleanup script in `design/penpot/cleanup.js`). (2) Shape names derived from text content can fail validation (`Code: :name`) — notably names **ending in `/`** after slicing; `safeName()` in `design/penpot/lib.js` sanitizes + trims trailing `/`. (3) Token-set names containing `/` are rejected by this build — set is named simply `rag-why`. (4) Remote Penpot MCP (`design.penpot.app/mcp/stream`) returns `401` without OAuth/`userToken`; the local `npx @penpot/mcp@latest` path (plugin `http://localhost:4400/manifest.json`, MCP `:4401`) works with no secret.

## Session Notes

- Git author verified as `Devakumar NM <pydev21@gmail.com>`; GitHub CLI authenticated as `devnm21`.
- Local Docker CLI (`27.3.1`), Node (`v22.14.0`), and `pnpm` (`9.15.4`) are installed; Docker Desktop daemon needs to be started (`open -a Docker`) before running DB migrations and integration tests in Unit 01.
