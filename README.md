# ViralLens Document Chat (`rag-why`)

Private, citation-grounded document chat. Run the app locally with Docker or use the Azure Container Apps deployment package.

## Prerequisites

- Docker Desktop (or Docker Engine) with Compose v2
- Enough disk for two Node 22 images and Postgres/Azurite volumes

Optional for development outside Docker: Node **22.14+**, pnpm **9.15.4** (`corepack enable`).

## One-command local stack

From a clean clone:

```bash
docker compose up --build
```

Then open **http://localhost:3000**.

Services bind to **loopback** by default:

| URL | Purpose |
| --- | --- |
| http://localhost:3000 | Web UI |
| http://localhost:4000 | API (direct; most browser traffic goes through the web proxy) |
| 127.0.0.1:5432 | PostgreSQL (`rag_why`) |
| 127.0.0.1:10000 | Azurite blob |
| 127.0.0.1:10001 | Azurite queue |

### Override host ports

Set environment variables before `docker compose up`:

- `WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `AZURITE_BLOB_PORT`, `AZURITE_QUEUE_PORT`
- `PUBLIC_APP_URL` is the exact browser origin for auth and upload checks. It defaults to `http://localhost:3000`.

Example for a second stack alongside another Postgres on 5432:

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

Tear down only the project you started: `docker compose down` with the same `COMPOSE_PROJECT_NAME`.

## Configuration

For custom local Postgres credentials that require URL encoding, set a matching `COMPOSE_DATABASE_URL` using the Compose host `postgres`.

- **Do not commit `.env`** — credentials stay local. `.dockerignore` excludes env files from image builds.
- Compose supplies **local-only** auth defaults (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` aimed at `http://localhost:3000`). Use separate secrets for production.
- **To prepare documents**, set `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_API_KEY`, or set `OPENAI_API_KEY`, in the shell or local `.env`. Run `docker compose up -d api ingest-worker` to apply provider settings. With no provider configured, auth and uploads work and documents remain queued.

## Architecture

- Next.js serves the workspace and proxies same-origin requests to Express. Better Auth sessions identify the owner for PostgreSQL and exact-version file reads.
- The ingest worker reads from Azure Queue Storage, prepares the uploaded blob, and publishes searchable chunks, the brief, and the active version in one PostgreSQL transaction. Local Compose uses Azurite for the same SDK calls.
- Chat searches the explicitly selected ready documents with pgvector and PostgreSQL full-text search. The API streams progress and commits validated answers with their original citation snapshots. The browser then loads the saved answer.
- [AGENTS.md](AGENTS.md) links the six context files. The [build plan](context/specs/00-build-plan.md) contains unit specs and verification gates. The [progress tracker](context/progress-tracker.md#caught-ai-mistakes) records issues found during AI-assisted implementation, including the upload rewrite limit and the concurrent citation scrub race.

## Product boundaries

- A replacement becomes current when preparation succeeds. Earlier citations retain their original file and page. The vault offers automatic updates without version history or rollback controls.
- The evidence gate releases supported source spans and table cells. Ambiguous evidence produces an abstention. Vision evidence is labeled **Extracted text**. The local eval uses deterministic fixtures, so production model quality needs its own PDF acceptance run.
- Deletion removes retrieval and file access and scrubs citation excerpts in the same transaction. A worker purges the blobs asynchronously. Azure account retention settings determine whether Azure retains deleted bytes after that operation.

## Azure deployment

The [Azure runbook](deploy/azure/README.md) covers building and publishing the two images, preparing the deployment inputs, and running the migration job before revealing the web app.

The hosted app runs in Central US with private PostgreSQL and uses the existing East US 2 AI and storage accounts. [Open ViralLens Document Chat](https://rag-why-web.proudgrass-a2d59e91.centralus.azurecontainerapps.io) · [Deployment verification](context/specs/08-deploy-and-submission.md#hosted-verification)

## Demo walkthrough

1. Create an account, upload a multi-page table PDF, and wait for its brief. Select that document and ask for a known value on a continuation page. Open the citation to show the exact file version, excerpt, and page.
2. Upload a replacement with a changed value. Show that v1 remains usable during preparation, then ask again after v2 is ready. Reopen the first answer's citation to show that it still opens v1.
3. Ask an unsupported question and show the abstention with zero citations. Delete the document and return to the earlier answer to show **Source deleted**, with its excerpt and file access removed.
4. Use a separate account to verify that the original account's document and conversation are private. For the deployed stack, verify the purge queue finishes and check the storage account retention settings separately.

## Development without full compose

```bash
pnpm install
pnpm dev   # API :4000, web :3000 — requires local Postgres/Azurite or infra-only compose
pnpm test
pnpm typecheck
pnpm build
pnpm eval
```

Migrations via TypeScript entrypoint: `pnpm db:migrate` (uses `tsx`, not the Docker `node dist/...` path).
