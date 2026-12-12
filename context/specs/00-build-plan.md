# Build Plan (`00-build-plan.md`)

Unit specs (`context/specs/NN-*.md`) are generated **just-in-time** immediately before each unit is implemented—never mass-generated upfront. Each unit stays within a clean boundary, builds directly on verified predecessors, and ends with passing `pnpm typecheck`, `pnpm test`, and `pnpm build`.

## Completed Baseline (Pre-Unit 01)
- [x] **Six-File Context System**: `CLAUDE.md`, `AGENTS.md`, and `context/*` aligned and approved.
- [x] **Monorepo Boilerplate**: `pnpm` workspaces (`@rag/shared`, `@rag/api`, `@rag/web`), `docker-compose.yml` (`pgvector:pg16` + `azurite`), Express `/api/health` + `worker.ts` entrypoints, Next.js 15 + Tailwind v4 shell.
- [x] **Cloud Primitives (`.env`)**: Azure AI Services (`gpt-4o`, `gpt-4.1-mini`, `text-embedding-3-small`), private Azure Blob container (`documents`), and Azure Storage Queues (`document-ingest`, `document-ingest-poison`, `blob-delete`).
- [x] **UI Design System (`design/penpot/`)**: Penpot pages `00`–`12` (`12 · Revised Handoff` + Prototype v2 on page `11` as handoff source of truth, governed by `context/ui-context.md` § Contrast Corrections & § Interaction Contracts).

---

## Unit 01: Shared Contracts, `pgvector` Schema & `Better Auth` Foundation
- **Spec**: `context/specs/01-db-and-better-auth.md` (drafted just before implementation)
- **Boundary**: `packages/shared`, `apps/api/src/{db,auth,repos}`
- **Builds**:
  - Shared Zod schemas & TypeScript unions (`DocumentVersionStatus`, `AnswerStatus`, `ExtractionSource`, `SourceLocation`, `CitationSnapshot`, `ApiErrorEnvelope`).
  - Drizzle PostgreSQL schema + idempotent SQL migration: `Better Auth` tables (`user`, `session`, `account`, `verification`), domain tables (`documents`, `document_versions`, `document_chunks` with PDF page / MD-TXT line / CSV row locations + `extraction_source` + HNSW/GIN/B-tree indexes, `blob_deletion_jobs`, `conversations`, `messages` with versioned citations), and `active_document_chunks` SQL view.
  - `Better Auth` mounted on Express 5 (`/api/auth/*splat` before `express.json()`), `requireAuth` middleware, and `userId`-first base repository helpers.
- **Depends on**: Baseline.
- **Done when**: Migrations apply cleanly on `pgvector:pg16`, and Vitest + Supertest prove signup/signin/signout/session lifecycle, `active_document_chunks` version filtering, `ON DELETE CASCADE`, and `404` cross-tenant isolation.

---

## Unit 02: Document Vault, Replacement Uploads & Hard Delete API
- **Spec**: `context/specs/02-document-vault-api.md`
- **Boundary**: `apps/api/src/{storage,documents,routes/documents,repos}`
- **Builds**:
  - `@azure/storage-blob` (`BlobStore` with `Range` `206` streaming and immutable version keys) + `@azure/storage-queue` (`document-ingest`, `document-ingest-poison`, `blob-delete`) verified against `Azurite`, plus a minimal `blob-delete` consumer.
  - `POST /api/documents/check-upload` (side-effect-free filename stem normalization + PDF page count & password/corruption check via range reads).
  - Streaming `busboy` upload (`POST /api/documents` for a new document, `POST /api/documents/:id/versions` for an explicit update), `POST /api/documents/:id/versions/:verId/retry` (latest retryable failure only, idempotent), `GET /api/documents`, `GET /api/documents/:id` (summary with nullable active/latest versions), `GET | HEAD /api/documents/:id/versions/:verId/file` (authorized `Range` stream including superseded versions), and transactional hard delete (`DELETE /api/documents/:id` -> ownership lock + citation scrubbing + `blob_deletion_jobs` + `blob-delete` queue).
  - Durable dispatch: orphan-guard outbox rows, publish-after-commit with `202` even on publish failure, and a bounded API recovery loop. Replacement-only semantics: no version history, activation endpoint, or rollback; Unit 03 activates a ready replacement automatically.
- **Depends on**: Unit 01.
- **Done when**: Integration tests against real Postgres + Azurite verify streaming uploads, password/corrupt PDF rejection, pending/duplicate content handling, `v1` stays active while a replacement is queued, retry idempotency, `Range` byte streaming, cross-user/wrong-parent `404`s, publish-failure recovery, and hard deletion purging DB rows, citation excerpts, and later the `Azurite` blob asynchronously.

---

## Unit 03: `HybridPdfExtractor`, Location-Preserving Chunker & Ingestion Worker
- **Spec**: `context/specs/03-pdf-ingestion-worker.md`
- **Boundary**: `apps/api/src/{ingest,worker.ts}`
- **Builds**:
  - Pure-TS `HybridPdfExtractor` (`pdfjs-dist` coordinate prose assembly tagged `'verbatim'` + `@napi-rs/canvas` `gpt-4.1-mini` Vision Markdown table extraction tagged `'vision_extracted'` with `N-1` page header continuity) + `.md`/`.txt` (heading + line ranges) & `.csv` (row ranges) parsers.
  - Structure-aware chunker preserving `heading_path`/locations and repeating Markdown table header + separator rows across split tables, plus contextual metadata prefixing.
  - `DocumentBrief` generator (summary, `docType`, `statedEffectiveDate`, 4 grounded starter questions) + batched `text-embedding-3-small` embeddings—all completed before atomic `Ready` transition.
  - Queue consumer (`worker.ts`) with visibility heartbeats, poison-queue failure marking, delete-during-ingest safety, and atomic `active_version_id` swap (guarded against out-of-order parallel `v1`/`v2` completion).
- **Depends on**: Unit 02.
- **Done when**: Unit + integration tests verify multi-page table header preservation, MD/TXT/CSV location metadata, full queue-to-`Ready` pipeline, `v2` superseding `v1` with `0` stale chunks in `active_document_chunks`, and clean abort if deleted mid-ingest.

---

## Unit 04: Hybrid Retrieval, `gpt-4.1-mini` Reranker, Grounded SSE Chat & `pnpm eval`
- **Spec**: `context/specs/04-rag-chat-and-eval.md`
- **Boundary**: `apps/api/src/{rag,routes/conversations}`, `apps/api/eval`
- **Builds**:
  - Multi-turn query condenser + hybrid recall (`SET LOCAL hnsw.iterative_scan = 'relaxed_order'` + `websearch_to_tsquery`) strictly constrained to the turn's explicit `scopeDocumentIds` + `gpt-4.1-mini` listwise reranker (RRF fallback).
  - `pnpm eval` benchmark CLI testing financial table lookups, `v1 -> v2` policy flips, exact identifiers, and unanswerable trap questions across retrieval modes.
  - Conversations CRUD + `POST /api/conversations/:id/messages` (and interrupted-attempt replacement retry): Workspace Manifest for scoped docs, `<document_excerpt>` prompt-injection guard, deterministic `[1]..[8]` chunk map + `STATUS: ANSWERED | ABSTAINED | CONFLICT` header + raw Markdown SSE stream, and server-side `CitationSnapshot` hydration.
- **Depends on**: Unit 03.
- **Done when**: Integration tests verify explicit per-turn scope enforcement, grounded `[1]` citations, `0` `v1` leakage, `Abstained` copy/state on unsupported queries, `Conflict` with both sources cited, and `pnpm eval` outputs baseline vs. reranked metrics.

---

## Unit 05: Web Theme System (`Light` + `Dark` AA) & Auth Screens
- **Spec**: `context/specs/05-ui-theme-and-auth.md`
- **Boundary**: `apps/web/src/{app,lib/auth,components/ui}`
- **Builds**:
  - WCAG AA Light + Dark (`[data-theme="dark"]`) CSS custom properties (`ui-context.md` § Contrast Corrections, including `--text-muted: #625F55` and `--accent-text`), theme toggle, and accessible UI primitives (`>= 40px` hit targets, focus trapping/return).
  - `Better Auth` React client (`createAuthClient`) + route protection.
  - Sign-in & Create-account screens (`12 · Revised Handoff`: **Email** label, inline + error-summary focus management, Light/Dark modes).
- **Depends on**: Unit 01.
- **Done when**: `pnpm --filter @rag/web typecheck` and `build` pass; users can sign up, sign in, handle credential errors accessibly, toggle Light/Dark mode, and sign out.

---

## Unit 06: Responsive Workspace, Vault, Versioning Surface & Document Briefs
- **Spec**: `context/specs/06-ui-vault-and-orientation.md`
- **Boundary**: `apps/web/src/components/{layout,vault,orientation}`
- **Builds**:
  - Responsive 3-pane workspace (`12 · Revised Handoff`, working cleanly down to `320px` @ 200% zoom without horizontal page scroll; Desktop sidebar, Tablet rail, Mobile sheets).
  - First-upload dropzone (file limits beside chooser + plain-language AI data-handling & deletion disclosure), mixed-batch upload handling, simple per-file `Preparing` / `Ready` / `Failed` (`Retry` vs. *"This PDF is password-protected. Choose an unlocked copy."*), and *"Replace as Version 2?"* modal with explicit **Update document** / **Keep as separate document** actions.
  - Update flow (`v1 Active · v2 Preparing`, automatic currency switch on ready, no history/rollback) and Hard Delete confirmation stating historical-chat `Source deleted` behavior.
  - Searchable Document Briefs orientation view (`New chat`, starter question chips prefilling the composer's explicit per-turn **Scope chip**).
- **Depends on**: Unit 02, Unit 03, Unit 05.
- **Done when**: Users can upload mixed batches & `v2` replacements, search Briefs, configure per-turn scope beside the composer, rely on automatic replacement activation, and hard-delete documents.

---

## Unit 07: Streaming Grounded Chat, Trust States & Multi-Format Source Inspector
- **Spec**: `context/specs/07-ui-chat-and-inspector.md`
- **Boundary**: `apps/web/src/components/{chat,inspector}`
- **Builds**:
  - Streaming chat thread with original cited versions, scrollable `tabular-nums` table regions with citations, interactive `[1]` pills, `aria-live` completion announcements, and `Answer interrupted` -> **Retry question** replacement flow.
  - Exact `12 · Revised Handoff` answer states: `Abstained` (*"I couldn't find enough evidence in the selected documents to answer this."* + what's missing), `Conflict Flagged` (both sources/dates cited + inspectable), `v1 (superseded)`, and `Source deleted` (excerpt unavailable).
  - Right **Source Inspector** drawer: header with `filename + cited version + location` (PDF `p. N`, MD heading + lines, TXT lines, CSV rows), excerpt card (*Extracted text* label on Vision tables), **Open source**, `pdfjs` (`react-pdf`) page view with quote highlight + *"Preview unavailable"* fallback, and focus/scroll restoration on close (`×`/`Esc`/back).
- **Depends on**: Unit 04, Unit 06.
- **Done when**: Full upload -> scope -> send -> inspect -> return journey passes across Desktop, Tablet, and `320px` Mobile in Light & Dark modes with zero TS/console errors.

---

## Unit 08: One-Command Docker Stack, Azure Serverless Deploy & Submission Package
- **Spec**: `context/specs/08-deploy-and-submission.md`
- **Boundary**: Root Dockerfiles/`docker-compose.yml`, Azure deployment scripts, `README.md`
- **Builds**:
  - Production multi-stage `Dockerfile`s for `api`, `worker`, and `web` wired into `docker-compose.yml` (with auto-migration on boot) so `docker compose up --build` starts the entire stack in one command.
  - Cloud deployment to **Azure Container Apps** (`web`, `api`, and KEDA `azure-queue` `minReplicas: 0` serverless `worker`) + **Azure Database for PostgreSQL Flexible Server (`vector`)** + provisioned `ragwhy-ai-dn2612` & `ragwhystoredn2612`, verified with live E2E smoke tests.
  - Submission `README.md` (how to run locally & live URL, architecture, explicit scope cuts & trade-offs, product risks, Six-File AI setup, and documented real caught AI mistakes) + demo video walkthrough notes.
- **Depends on**: Unit 07.
- **Done when**: Clean-clone `docker compose up --build` works in one command, live Azure URL passes all 6 user-quote acceptance scenarios, and repo commit history is clean and secret-free.

---

## Unit 09: Eval v2 — Live, Span-Labeled RAG Evaluation (E1–E2 complete)
- **Spec**: `context/specs/09-eval-v2.md`
- **Boundary**: `apps/api/{eval,src/eval}`
- **Builds**: 5-document public/synthetic corpus, 50 human-reviewed questions (10 categories × 5) with span-based gold labels, live harness running the real ingest and retrieval path, retrieval/citation/answer metrics, config matrix with bootstrap comparison, promptfoo as runner and viewer (fit to be verified), calibrated LLM judge, regression gate.
- **Depends on**: Unit 08. Tier 1 `pnpm eval` is unchanged.
- **Done when**: Slices E1–E5 in the spec each pass their stated checks.
