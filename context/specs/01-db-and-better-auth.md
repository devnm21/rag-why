# Unit 01 · Shared Contracts, pgvector Schema & Better Auth Foundation

## Scope

Build the shared contracts, PostgreSQL schema and migration, email/password session handling, and tenant-scoped repository foundation. The vault API, ingestion, chat retrieval, and web auth screens belong to their respective later units.

## Shared contracts

- Define Zod schemas and inferred TypeScript types for `DocumentVersionStatus`, `IngestStage`, `AnswerStatus`, `ExtractionSource`, `SourceLocation`, `CitationSnapshot`, and `ApiErrorEnvelope`. Keep the existing health contract and `assertNever` export.
- Model source locations by format. Use PDF page ranges, Markdown line ranges with an optional heading, text line ranges, and CSV row ranges.
- A saved citation records the original document version, location, and quote. A deleted source has an explicit `sourceDeleted` state with no quote. The hard-delete operation in Unit 02 will scrub saved excerpts.
- The chat request carries the selected document IDs. Resolve those documents to their current active versions when answering. Persist the evidence cited in the answer. Omit a stored list of every document selected for the turn.

## PostgreSQL

- Manage the schema with Drizzle. The initial migration enables `vector` before creating vector columns and indexes. A second run through the migration command should leave the schema intact.
- Create the Better Auth `user`, `session`, `account`, and `verification` tables. Create `documents`, `document_versions`, `document_chunks`, `blob_deletion_jobs`, `conversations`, and `messages`. Store citation snapshots on messages.
- Use composite foreign keys to enforce ownership across documents, versions, and chunks. A document's active version must belong to that document and owner. Allow a null active version while the first version prepares. Cascade document deletion through versions and chunks. [PostgreSQL foreign-key constraints](https://www.postgresql.org/docs/16/ddl-constraints.html#DDL-CONSTRAINTS-FK)
- Store 1,536-dimensional embeddings, searchable `tsvector` text, extraction source, and source location on chunks. Provide HNSW and GIN indexes plus a B-tree on `(user_id, version_id)`.
- Expose chunks through `active_document_chunks` only when the parent version is both active and `ready`. A pending replacement leaves the current version visible. Once activated, the replacement is the only version visible to new retrieval.

## Auth and repository access

- Use Better Auth's email/password flow and PostgreSQL Drizzle adapter. Mount its Express 5 handler at `/api/auth/*splat` before JSON parsing. Use the existing Next.js API rewrite for browser auth requests in local development. Configure Better Auth's base URL and allowed origin for the public web address. Keep credentialed CORS restricted to that origin. Use `BETTER_AUTH_SECRET` as the auth secret. [Better Auth Express integration](https://better-auth.com/docs/integrations/express)
- Resolve the session from request headers inside `requireAuth`. Pass the authenticated account ID as the first argument to tenant-owned repository methods. Scope lookups by both owner and resource ID.
- Return `401` when a protected request lacks a valid session. Return the same `404` envelope for a missing resource and a resource owned by another account. Use a test-only protected route to verify the boundary before the production vault routes arrive in Unit 02.

## Verification

- Apply migrations twice against the local PostgreSQL 16 pgvector service and check the extension, tables, indexes, and view.
- Verify cross-owner references and an active-version pointer to a different document are rejected. Delete a document with an active version and confirm its versions and chunks are removed.
- Seed a ready v1 and a preparing v2. Confirm only v1 is visible, then complete and activate v2 and confirm only v2 is visible.
- Use Vitest and Supertest to verify signup, sign-in, session retrieval, authenticated access, sign-out, and access with an invalidated session. With two accounts, verify that each can access its own record and that another account's ID yields the same result as a missing ID.
- Run `pnpm typecheck`, `pnpm test`, and `pnpm build` before closing the unit.
