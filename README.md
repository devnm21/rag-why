# ViralLens Document Chat (`rag-why`)

Private, citation-grounded document chat built with Next.js, Tailwind CSS, Express, PostgreSQL (`pgvector` + full-text search), and Azure Blob/Queue Storage.

- **Live deployment:** [https://rag-why-web.proudgrass-a2d59e91.centralus.azurecontainerapps.io](https://rag-why-web.proudgrass-a2d59e91.centralus.azurecontainerapps.io)
- **Local startup:** `docker compose up --build`

## How to Run It

### Prerequisites

- Docker Desktop (or Docker Engine) with Compose v2
- Enough disk for two Node 22 images and Postgres/Azurite volumes
- Optional for running outside Docker: Node **22.14+**, pnpm **9.15.4** (`corepack enable`)

### One-command local stack

From a clean clone:

```bash
docker compose up --build
```

Then open **http://localhost:3000**.

Services bind to **loopback** by default:

| URL | Purpose |
| --- | --- |
| http://localhost:3000 | Web UI |
| http://localhost:4000 | API (direct; most browser traffic goes same-origin through the web app) |
| 127.0.0.1:5432 | PostgreSQL (`rag_why`) |
| 127.0.0.1:10000 | Azurite blob |
| 127.0.0.1:10001 | Azurite queue |

### Configuration

- **Do not commit `.env`** — credentials stay local, and `.dockerignore` excludes env files from image builds.
- Compose supplies **local-only** auth defaults (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` aimed at `http://localhost:3000`). Use separate secrets in production.
- **To prepare documents and run chat**, set `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_API_KEY` (or `OPENAI_API_KEY`) in your shell or local `.env`, then run `docker compose up -d api ingest-worker`. Without an LLM key configured, auth and uploads still work and uploaded documents remain queued.
- For custom local Postgres credentials that require URL encoding, set a matching `COMPOSE_DATABASE_URL` using the Compose host `postgres`.

### Override host ports

Set environment variables before `docker compose up` if default ports are busy:

- `WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `AZURITE_BLOB_PORT`, `AZURITE_QUEUE_PORT`
- `PUBLIC_APP_URL` sets the exact browser origin for auth and upload origin checks (defaults to `http://localhost:3000`; `EXTRA_TRUSTED_ORIGINS` accepts additional comma-separated origins if needed).

```bash
export COMPOSE_PROJECT_NAME=rag-why-alt
export POSTGRES_PORT=55432
export AZURITE_BLOB_PORT=11000
export AZURITE_QUEUE_PORT=11001
export WEB_PORT=3100
export API_PORT=4100
export PUBLIC_APP_URL=http://127.0.0.1:3100
docker compose up --build
```

Tear down only that stack with `docker compose down` using the same `COMPOSE_PROJECT_NAME`.

### Development without full Compose

```bash
pnpm install
pnpm dev        # API :4000, web :3000 (requires local Postgres + Azurite)
pnpm db:migrate # Run Drizzle migrations via tsx
pnpm typecheck
pnpm test
pnpm build
pnpm eval       # Tier 1: fast deterministic retrieval + grounding gate (no API keys)
pnpm eval:live  # Tier 2: 50-question span-labeled live RAG benchmark (uses root .env)
```

### Azure deployment

The [Azure runbook](deploy/azure/README.md) covers building and pushing images, provisioning Azure Container Apps (public web, private API, KEDA queue workers) and private PostgreSQL 16 (`pgvector`) in Central US alongside Azure OpenAI and Storage in East US 2, and running the migration job before exposing traffic. See [deployment verification](context/specs/08-deploy-and-submission.md#hosted-verification) for hosted checks.

---

## How It Works

1. **Isolated accounts & vault:** Self-hosted `Better Auth` (`emailAndPassword` + Drizzle PostgreSQL + `httpOnly` sessions + trusted-origin checks) authenticates users with zero external auth SaaS dependencies. Every document, version, chunk, conversation, and byte-range PDF stream is scoped to `ownerId`, returning `404` on cross-user probes.
2. **Streaming upload & table-aware ingestion:** Express streams `.pdf`, `.md`, `.txt`, and `.csv` uploads (`<= 25 MB`, `<= 150` PDF pages) via `busboy` to Azure Blob Storage (`Azurite` locally), rejects password-protected or corrupt PDFs upfront, and enqueues a `document-ingest` job. An event-driven worker runs `HybridPdfExtractor`: native `pdfjs-dist` reading-order extraction on text pages, and `@napi-rs/canvas` + `gpt-4.1-mini` Vision Markdown extraction on table/grid or sparse scanned pages (passing `N-1` table headers across page breaks, and falling back to native prose if a multi-column text page has no real table).
3. **Structure-aware chunking, briefs & atomic versioning:** Chunks preserve section headings and repeat Markdown table header + separator rows across split tables. Once embeddings (`text-embedding-3-small`) and a `DocumentBrief` (3-sentence summary, document type, effective date, and 4 grounded starter questions) are ready, a single PostgreSQL transaction marks the version `ready` and updates `documents.active_version_id`. Uploading a replacement (`v2`—either via the per-document **Replace** action or filename stem matching) leaves `v1` active during preparation and cuts over atomically when `v2` finishes.
4. **Scoped hybrid retrieval & commit-after-verify answers:** Each turn queries `active_document_chunks` restricted to the user's explicitly selected documents, combining `pgvector` HNSW (`hnsw.iterative_scan = 'relaxed_order'`) and PostgreSQL `tsvector` full-text search via Reciprocal Rank Fusion and a `gpt-4.1-mini` listwise reranker. SSE streams live stage progress (`Retrieving` → `Answering` → `Checking`) while the server runs `releaseAnswerDraft` (checking every cited claim and table cell against retrieved evidence, with one extractive JSON retry) and commits the verified answer plus immutable `CitationSnapshot`s under `FOR SHARE` document locks. Unsupported questions return an explicit abstention with zero citations.
5. **Version-pinned Source Inspector & transactional hard delete:** Clicking `[1]` opens the exact `documentVersionId` cited by that message—even if a newer version now exists—showing the verbatim excerpt (labeling Vision table output as **Extracted text**) above a `pdfjs-dist` canvas viewer (`HTTP 206` range requests) with quote highlighting. Hard deleting a document cascades DB rows and embeddings, scrubs stored citation excerpts under `FOR UPDATE` locks so older messages show **Source deleted**, and purges blobs via `blob_deletion_jobs` + `blob-delete`.
6. **Two-tier retrieval & grounding evaluation (`apps/api/eval`):** `pnpm eval` runs a deterministic fixture gate on disposable PostgreSQL with zero API keys, while `pnpm eval:live` ingests a 5-document / 6-file corpus (USPTO `v1`/`v2` PDF fee schedules, Kubernetes Markdown spec, FDIC 477-row CSV, RFC 6585 text, and a conflicting fee memo) through the live Vision + embedding pipeline and scores 50 human-reviewed span-labeled questions (`30 dev / 20 holdout` across 10 categories, with `eval:live:promptfoo` replay export)—achieving `0.796` recall@8, `+0.089` MRR lift from reranking (`0.504` → `0.593`), and `0` superseded-version leakage on the dev split while surfacing real Vision row-drop failure modes on dense multi-page PDFs.

---

## Decisions and Trade-offs

- **Commit-after-verify instead of raw token streaming:** Early users told us *"a wrong answer is worse than no answer."* Streaming tokens as the model generates them can flash unverified numbers or bad `[n]` citations before a post-generation check can retract them. Waiting for `releaseAnswerDraft` adds a few seconds before text appears (mitigated by live SSE stage progress), but guarantees unverified text never reaches the UI.
- **Explicit per-turn document scope instead of silent vault-wide search:** Searching every uploaded file by default mixes clauses from unrelated contracts, policies, or periods. Requiring explicit document selection in the composer (auto-filled when clicking a brief's starter question) prevents cross-document contamination at the cost of one deliberate selection step.
- **Automatic version replacement + immutable historical citations:** Replacing a policy or fee schedule switches future retrieval to `v2` the moment preparation completes (`0` chunks retrieved from superseded versions), while keeping superseded version blobs so earlier chat citations still open the exact `v1` page the user originally relied on.
- **Selective Vision extraction over full-PDF OCR or text-only parsing:** Text-only PDF parsers scramble multi-column and borderless tables, while running Vision OCR on every page is slow and costly. Classifying pages per page and routing only table-structured or sparse/scanned pages to `gpt-4.1-mini` Vision keeps table lookups accurate while prose pages ingest quickly in pure TypeScript.
- **Single PostgreSQL (`pgvector` + FTS) + self-hosted auth:** Keeping relational metadata, `pgvector` embeddings, `tsvector` FTS, version cutovers, and hard-delete citation scrubbing in one PostgreSQL database gives ACID guarantees and zero third-party SaaS keys (no Clerk, Pinecone, or Cohere), trading off dedicated vector-engine features for transactional simplicity.

---

## What We Chose Not to Build (and Why)

- **Shared workspaces, team invites, and RBAC:** Users emphasized strict personal privacy (*"nobody else should ever see them"*). Enforcing single-owner isolation (`ownerId` across every table and blob check) avoids sharing-permission failure modes in v1.
- **Version history UI and manual rollback:** Users needed answers to stop coming from outdated files after uploading a newer version, not a full document-management history tree. Atomic cutover on `Ready` plus version-pinned historical citations solves the core currency problem cleanly.
- **OAuth, magic links, and password-reset emails:** External OAuth client secrets and SMTP providers add setup friction and break zero-account `docker compose up --build` testing.
- **Office formats (`.docx`, `.xlsx`, `.pptx`), cloud connectors (Drive/Notion), and >150-page book OCR:** Scoped v1 to `.pdf`, `.md`, `.txt`, and `.csv` (`<= 25 MB`, `<= 150` pages, per-user upload/chat quotas) so table extraction quality, worker memory, and cloud LLM spend stay predictable.
- **In-app PDF editing or freehand annotations:** Outside the core job of grounded question answering and source verification.

---

## Biggest Product Risks in the Wild

- **Scope blindness (user omits a controlling document):** Because retrieval is strictly restricted to the user's selected scope (`selectedDocumentIds`) to prevent cross-matter leakage, an answer is only as complete as the chosen files. If a master agreement sits in the vault unselected while the user queries only an amendment—or if a critical schedule was never uploaded—the app will answer from partial truth without knowing an overriding clause exists elsewhere.
- **Over-abstention on derived math & synthesis vs. hallucination:** Our deterministic post-generation evidence gate (`releaseAnswerDraft` + extractive fallback) intentionally optimizes for *"a wrong answer is worse than no answer."* In the wild, questions asking for derived arithmetic (e.g., summing rows, computing percentage deltas) or broad multi-section synthesis have higher false-abstention rates because derived numbers do not appear verbatim in a single source span—creating user frustration if people expect spreadsheet-style calculation rather than strict extractive grounding.
- **Silent Vision OCR misreads on dense or degraded PDFs:** `gpt-4.1-mini` Vision dramatically outperforms text-only parsers on borderless and multi-page tables, but on low-DPI scans, rotated wide financial statements, footnote superscripts (`1,000¹` read as `1,0001`), or ambiguous merged cells, Vision can misread a digit during ingestion. Because the evidence gate verifies the answer against the *extracted* table text, a mis-extracted cell passes server verification; the user's last line of defense is our **Extracted text** badge paired with the live rendered PDF page right below it in the Source Inspector.
- **Conversational drift (assuming chat updates Vault truth):** Users frequently treat chat as stateful memory (*"Actually, assume the cap is $50k from now on"*). Because `rag-why` treats uploaded documents as the sole source of truth and never mutates Vault knowledge from chat turns, users can be surprised on later turns or new chats unless they upload an updated document version.
- **Third-party LLM & cloud-storage retention expectations:** Hard delete immediately removes PostgreSQL rows, embeddings, citation snapshots, and application blobs/queues, **but** enterprise users handling sensitive legal/financial PDFs may assume zero external trace. In production, true zero-retention additionally requires Azure OpenAI abuse-monitoring opt-out (ZDR) and disabling Azure Storage soft-delete/blob-versioning windows at the cloud account level.

---

## AI Setup

AI-assisted development is structured around [CLAUDE.md](CLAUDE.md) / [AGENTS.md](AGENTS.md) and six living context documents under `context/`:

1. [`context/project-overview.md`](context/project-overview.md) — product promises, user flows, scope, and success criteria
2. [`context/architecture.md`](context/architecture.md) — stack boundaries, PostgreSQL/storage schema, RAG + versioning pipeline, and invariants
3. [`context/ui-context.md`](context/ui-context.md) — design tokens, typography, responsive layout rules, and Source Inspector UX
4. [`context/code-standards.md`](context/code-standards.md) — TypeScript, Next.js, Express, repository, and testing conventions
5. [`context/ai-workflow-rules.md`](context/ai-workflow-rules.md) — spec-driven unit workflow, verification gates, and mistake logging rules
6. [`context/progress-tracker.md`](context/progress-tracker.md) — completed units, architecture log, and [`## Caught AI Mistakes`](context/progress-tracker.md#caught-ai-mistakes) documenting places where AI-generated code was wrong (such as concurrent hard-delete citation scrubbing without `FOR UPDATE` row locks, blank Vision PNG renders when `standard_fonts` wasn't configured in `pdfjs`, and Next.js proxy truncation on >10 MiB uploads) and how tests/reviews caught them.

Per-unit implementation specs and verification gates live in [`context/specs/00-build-plan.md`](context/specs/00-build-plan.md).
