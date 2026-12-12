# Code Standards

## General

- Keep modules small, cohesive, and single-purpose (target `<300` lines per file; hard ceiling `<500` lines).
- Fix root causes rather than layering defensive workarounds or silent `try/catch` blocks that swallow errors.
- Do not mix HTTP parsing, business orchestration, and SQL queries in a single file.

## TypeScript

- `strict: true`, `noUncheckedIndexedAccess: true`, and `exactOptionalPropertyTypes: false` across all `tsconfig.json` files.
- **No inline imports**: Always place `import` statements at the top of the module. Never use inline `import(...)` in function bodies, type annotations, or interface fields unless solving a documented circular dependency.
- **Exhaustive `switch` statements**: Every `switch` over a discriminated union or enum (`DocumentVersionStatus`, `AnswerStatus`, `SseEvent`, `BlockType`) MUST include `default: return assertNever(value)` from `@rag/shared`.
- Never use `any` or blind `as SomeType` casts on external inputs (HTTP bodies, query params, DB JSONB columns, LLM outputs)—parse through Zod schemas at the boundary.

## Next.js (`apps/web`)

- Use Next.js App Router (`src/app/`). Default to Server Components for shells/layouts and mark interactive leaves with `'use client'`.
- Centralize typed API calls and SSE stream readers in `apps/web/src/lib/api/`—components must not construct raw `fetch` URLs inline.
- Render Markdown tables inside chat messages with horizontal scroll containers (`overflow-x-auto`) and `tabular-nums` so wide financial tables never break layout.

## Styling

- Reference semantic CSS custom properties defined in `context/ui-context.md`—no arbitrary hardcoded hex values in JSX class strings.
- Follow the border radius, typography, and icon sizing rules in `context/ui-context.md`.

## Express API Routes (`apps/api`)

- Validate `req.body`, `req.params`, and `req.query` using shared Zod schemas via a reusable `validateRequest` middleware before executing controller logic.
- Enforce `requireAuth` on application API routes that access private data. Keep `/api/health` public and let Better Auth handle session checks for its own endpoints under `/api/auth/*splat`.
- Return consistent JSON error shapes: `{ error: { code: string, message: string, details?: unknown } }` mapped cleanly via a centralized Express 5 error middleware.
- Return `404` (never `403`) whenever a requested document, version, blob, or conversation ID does not exist under `req.user.id`.

## Data, Repositories & Storage

- All SQL queries live in `apps/api/src/repos/*.ts` and require `userId: string` as the first parameter.
- Relational metadata, chunks, embeddings, and `tsvector` columns live in PostgreSQL; binary documents live exclusively in `BlobStore` (`LocalDiskBlobStore` / `AzureBlobStore`).
- Wrap multi-step state transitions (document creation + version insert, retry reset, document deletion + citation scrubbing + `blob_deletion_jobs` upsert) in `db.transaction(...)`; never hold row locks while streaming or uploading to storage.
- Authorize file access before reading storage; parse `Range` into a closed byte interval and stream only those bytes.

## File Organization

- `packages/shared/src/` — Zod schemas, TypeScript types, error codes, `assertNever`.
- `apps/api/src/config/` — Zod-validated environment configuration (`env.ts`).
- `apps/api/src/db/` — Drizzle schema, SQL migrations, DB client.
- `apps/api/src/repos/` — Tenant-scoped repositories (`documents`, `retrieval`, `conversations`, `ingest-worker`, `outbox`, `user-chat-hour-quota`, plus small helpers).
- `apps/api/src/storage/` — `BlobStore` interface and local/Azure adapters.
- `apps/api/src/ingest/` — PDF/text extractors, Markdown/table chunker, brief generator, lease worker.
- `apps/api/src/rag/` — Query rewriter, hybrid retriever, `gpt-4.1-mini` listwise reranker with RRF fallback, evidence gate, grounded responder, citation hydrator.
- `apps/api/src/routes/` — Express routers (`auth`, `documents`, `conversations`, `health`).
- `apps/api/eval/` — `pnpm eval` retrieval/grounding benchmark suite and fixtures.
- `apps/web/src/app/` — Next.js routes and layouts.
- `apps/web/src/components/` — `auth/` sign-in/up shell and forms, `workspace/` vault, uploads, briefs, and Recent chats, `chat/` thread/composer/citations, `inspector/` PDF (`PdfViewer`) & quote drawer, `ui/` shared primitives.

## Git Commit Messages

- Use a concise imperative summary line (`feat:`, `fix:`, `test:`, `chore:`, `docs:`) followed by **bullet-point changes** detailing what changed and why.
- Never commit `.env` files, secrets, local blob directories, or failing builds.
