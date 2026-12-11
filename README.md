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

## Architecture pointer

- Six-file context: `context/project-overview.md`, `context/architecture.md`, `context/specs/08-deploy-and-submission.md`
- Two images: `Dockerfile.web` (Next standalone) and `Dockerfile.api` (API + workers + migrate + bootstrap commands)

## Azure deployment

The [Azure runbook](deploy/azure/README.md) covers building and publishing the two images, preparing the deployment inputs, and running the migration job before revealing the web app.

## Development without full compose

```bash
pnpm install
pnpm dev   # API :4000, web :3000 — requires local Postgres/Azurite or infra-only compose
pnpm test
pnpm typecheck
```

Migrations via TypeScript entrypoint: `pnpm db:migrate` (uses `tsx`, not the Docker `node dist/...` path).