# Commands
- Install: `pnpm install`
- Full stack (1-command reviewer start): `docker compose up --build`
- Local dev: `pnpm dev` (`apps/api` on `:4000`, `apps/web` on `:3000`)
- Typecheck all workspaces: `pnpm typecheck`
- Run all tests: `pnpm test`
- Run single test file: `pnpm --filter @rag/api vitest run src/path/file.test.ts`
- Apply DB migrations: `pnpm --filter @rag/api db:migrate`
- Run retrieval & grounding eval suite: `pnpm eval`

# Non-Negotiable Invariants
- Tenant isolation: Every repository function in `apps/api/src/repos/` MUST accept `userId: string` as its first argument. Never query `documents`, `document_versions`, `document_chunks`, or `conversations` by ID alone. Return `404` (never `403`) when a resource is missing or owned by another user.
- Version isolation: Default retrieval queries ONLY `active_document_chunks` (`documents.active_version_id = document_versions.id` AND `status = 'ready'`). Never rely on prompt instructions or recency boosts alone to filter superseded versions.
- Multi-tenant pgvector recall: Always pair `WHERE user_id = $1` vector queries with `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` inside the transaction plus a B-tree index on `(user_id, version_id)`.
- Grounding & citations: Hydrate citation fields (`documentTitle`, `versionNumber`, `pageStart`, `pageEnd`, `quote`) server-side from verified retrieved `chunkId`s—never trust LLM-emitted titles or page numbers.
- Deletion & storage: Never buffer whole PDFs in RAM (`memoryStorage` is forbidden; stream via temp disk/BlobStore). Deleting a document runs one Postgres transaction (`ON DELETE CASCADE` + `INSERT INTO blob_deletion_jobs`) followed by immediate `BlobStore.delete` and worker retry cleanup. Ingestion workers must `SELECT ... FOR UPDATE` on `document_versions` before committing chunks.

# Code Conventions
- Keep all `import` statements at the top of the module—no inline `import()` in functions or type positions.
- Use exhaustive `switch` statements with `default: assertNever(x)` on all discriminated unions and status enums.
- Validate all HTTP inputs/outputs via shared Zod schemas in `packages/shared`.
- Git commits: concise summary line followed by bullet-point changes; commit only after `pnpm typecheck` and relevant tests pass.
