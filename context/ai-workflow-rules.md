# AI Workflow Rules

## Approach

Build this project incrementally using a strict spec-driven workflow. The six files in `context/` and unit specs in `context/specs/` define what to build, how it fits together, and what "done" means. Implement strictly against the active unit spec—never infer, invent, or gold-plate unrequested features.

## Scoping Rules

- Work on **one unit** from `context/specs/00-build-plan.md` at a time.
- Prefer small, test-verified increments over sweeping multi-layer diffs.
- Do not install packages until the unit that first requires them.
- Do not refactor working code outside the current unit's boundary unless required to satisfy an invariant.

## When to Split Work

Split an implementation step immediately if it combines:

- Database schema/migration changes, background worker pipelines, and frontend UI components in the same step.
- Multiple unrelated API domains (e.g., Auth + RAG streaming chat in one step).
- Behavior that is ambiguous or conflicts with `context/architecture.md`.

If a unit cannot be verified end-to-end with automated tests or a deterministic CLI check in one session, split it first.

## Handling Missing Requirements

- Do not silently guess product behavior or security boundaries not covered in `context/`.
- If an edge case is clear from the 8 invariants in `context/architecture.md`, apply the invariant and note the decision in `context/progress-tracker.md`.
- If a genuine product or infrastructure decision is unresolved, record it under `## Open Questions` in `context/progress-tracker.md` and ask the user concisely before writing dependent code.

## Protected Files

Do not modify or delete the following without explicit instruction:

- Committed SQL migration files in `apps/api/drizzle/` once applied (create a new migration instead).
- `.env` or any credential file (keep secrets strictly out of git).
- Curated evaluation ground-truth questions in `apps/api/eval/dataset/` once baselined (unless expanding coverage intentionally).

## Recording AI Mistakes (Submission Requirement)

The ViralLens brief explicitly requires documenting **one concrete place the AI was wrong and how we caught it**. Whenever a test, `pnpm eval` run, `EXPLAIN` plan, or human review catches a subtle flaw in AI-generated code or design (e.g., RRF query bug, HNSW filtering trap, stream backpressure bug, table header loss), log the symptom, root cause, and fix in `context/progress-tracker.md` under `## Caught AI Mistakes`.

## Keeping Docs in Sync

Update the matching file in `context/` before continuing whenever implementation alters:

- System boundaries, SQL views, or invariants (`context/architecture.md`)
- Visual tokens or layout structure (`context/ui-context.md`)
- Code conventions (`context/code-standards.md`)
- In-scope / out-of-scope features (`context/project-overview.md`)

## Before Moving to the Next Unit

1. Every verification item in the active unit spec is checked and verified.
2. Zero invariants in `context/architecture.md` are violated.
3. `pnpm typecheck`, `pnpm test`, and `pnpm build` (for existing workspaces) pass with zero errors.
4. `context/progress-tracker.md` is updated with completed work and next steps.
5. Changes are committed cleanly with bullet-point commit messages.
