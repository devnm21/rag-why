# CLAUDE.md — Application Building Context

Read the following files in order before implementing or making any architectural decision:

1. `context/project-overview.md` — product definition, user promises, features, scope, and success criteria
2. `context/architecture.md` — stack, system boundaries, storage model, RAG/versioning pipeline, and non-negotiable invariants
3. `context/ui-context.md` — visual language, CSS color tokens, typography, layout patterns, and citation drawer UX
4. `context/code-standards.md` — TypeScript, Next.js, Express, repository, and git commit conventions
5. `context/ai-workflow-rules.md` — spec-driven unit workflow, scoping rules, verification gates, and AI mistake logging
6. `context/progress-tracker.md` — current phase, completed units, open infra questions, architecture log, and next steps

Build sequence and unit breakdown live in `context/specs/00-build-plan.md`, with per-unit specs in `context/specs/NN-*.md`.

## Verification Commands
- Install dependencies: `pnpm install`
- Start full stack in one command: `docker compose up --build`
- Local dev servers: `pnpm dev` (`apps/api` on `:4000`, `apps/web` on `:3000`)
- Typecheck all workspaces: `pnpm typecheck`
- Run test suite: `pnpm test`
- Run single test file: `pnpm --filter @rag/api vitest run src/path/file.test.ts`
- Apply DB migrations: `pnpm --filter @rag/api db:migrate`
- Run retrieval & grounding eval suite: `pnpm eval`

## Session Discipline
- Update `context/progress-tracker.md` after each meaningful implementation change (including logging any caught AI bug or rejected approach under `## Caught AI Mistakes`).
- If implementation changes architecture, scope, or standards, update the matching file in `context/` before continuing.
