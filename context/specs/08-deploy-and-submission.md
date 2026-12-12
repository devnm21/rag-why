# Unit 08 — Deploy & Submission

## Local Docker slice (implemented)

### Images

| Image | Dockerfile | Role |
| --- | --- | --- |
| `rag-why-api:local` | `Dockerfile.api` | Express API, ingest worker, blob-delete worker, one-shot migrate, one-shot Azurite bootstrap |
| `rag-why-web:local` | `Dockerfile.web` | Next.js 15 standalone front door |

There are **two** production images, not separate worker images. Workers reuse the API image with different `command` values.

### API-family entrypoints

All commands use `working_dir: /app/apps/api` and run as the `node` user.

| Service | Command |
| --- | --- |
| `api` | `node dist/src/server.js` |
| `ingest-worker` | `node dist/src/worker.js` when a model provider is configured |
| `blob-delete-worker` | `node dist/src/blob-worker.js` (long-running poll loop) |
| `migrate` | `node dist/src/db/migrate.js` (compiled migrator, not `tsx`) |
| `bootstrap` | `node dist/src/scripts/bootstrap-storage.js` |

### SQL migrations in the image

`apps/api/src/db/migrate.ts` resolves migrations relative to the compiled file:

`path.resolve(dirname(import.meta.url), '../../drizzle')`

With `outDir: dist`, that is **`apps/api/dist/drizzle`**, not `apps/api/drizzle`. The Docker build runs `cp -r apps/api/drizzle apps/api/dist/drizzle` after `tsc`. Source `pnpm --filter @rag/api db:migrate` still uses `tsx` against `src/` and reads `apps/api/drizzle` unchanged.

A second `migrate` one-shot on an already-migrated database is a no-op (Drizzle migrator).

### Compose startup order

1. **postgres** — `pg_isready` healthcheck (`pgvector/pgvector:pg16`).
2. **azurite** — pinned `mcr.microsoft.com/azure-storage/azurite:3.34.0`; blob/queue on `0.0.0.0`; healthcheck via in-container `node` `fetch` (any HTTP response counts as up).
3. **migrate** — after postgres healthy; `restart: on-failure:3`.
4. **bootstrap** — after azurite healthy; creates private `documents` container plus `document-ingest`, `document-ingest-poison`, and `blob-delete` queues; `restart: on-failure:5`.
5. **api**, **ingest-worker**, **blob-delete-worker** — after **both** one-shots complete successfully.
6. **web** — after **api** healthy.

The API still calls `ensureContainer` / `ensureQueue` asynchronously on boot; compose depends on **bootstrap** so Azurite resources exist before traffic. No duplicate recovery was added to `server.ts`.

### Loopback ports (defaults)

| Host (loopback) | Service |
| --- | --- |
| `127.0.0.1:3000` | web |
| `127.0.0.1:4000` | api (operator convenience) |
| `127.0.0.1:5432` | postgres |
| `127.0.0.1:10000` | azurite blob |
| `127.0.0.1:10001` | azurite queue |

Override with `WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `AZURITE_BLOB_PORT`, `AZURITE_QUEUE_PORT`. Host integration tests often point `DATABASE_URL` at `127.0.0.1` with non-default ports while the stack runs under a unique `COMPOSE_PROJECT_NAME`.

Inside the compose network, `DATABASE_URL` uses hostname **`postgres`**. Blob/queue clients use an explicit Azurite connection string with `BlobEndpoint=http://azurite:10000/devstoreaccount1` and `QueueEndpoint=http://azurite:10001/devstoreaccount1`. **`UseDevelopmentStorage=true` is not used inside containers** — it targets `127.0.0.1` within the container, not the `azurite` service.

### Web image behavior

- `output: "standalone"` with `outputFileTracingRoot` at the monorepo root.
- Build arg / env `API_INTERNAL_URL=http://api:4000` for compiled rewrites (`beforeFiles` exact file path + fallback `/api`).
- Runtime `API_INTERNAL_URL` for SSR session probe and streaming document upload proxy.
- `HOSTNAME=0.0.0.0`, `PORT=3000`. No `app/api/auth` route (auth stays on the API rewrite).
- `public/` is copied only if present (currently absent).

### Runtime hardening

- Base image: `node:22.14.0-bookworm-slim`, pnpm `9.15.4`, frozen lockfile. The API runtime runs `pnpm install --prod`. Direct devDependencies are omitted. `better-auth` optional peers recorded in the lockfile (`vitest`, `next`, and their tools) still install; dropping them would require a lockfile change, so they remain.
- `NODE_ENV=production` on API-family services — auth env must be supplied by compose (no dev Zod defaults).
- Local-only compose values: `BETTER_AUTH_SECRET` (dev fallback string). `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` default to `http://localhost:3000` and follow `PUBLIC_APP_URL` when the published web port is not 3000, so Origin checks match the browser origin.
- Process user: `node`. Upload scratch uses `TMPDIR=/tmp/rag-scratch` in the writable API container filesystem, owned by uid 1000.
- Linux `@napi-rs/canvas` native binary plus `pdfjs-dist` `standard_fonts` via production `node_modules`. The API image build renders a PNG with the canvas binding Node loads.
- No `.env` or secrets baked into image layers.

### Worker behavior on this branch

- **Ingest worker**: Compose forwards runtime Azure OpenAI or OpenAI settings. Without a complete provider configuration, the service logs that preparation is paused and exits successfully. The API continues to accept queued uploads.
- **Blob-delete worker**: real loop; `restart: unless-stopped`.
- Ingest dispatch in the API is unchanged (publish + recovery interval).

### AI / Azure OpenAI

In a clean clone, the default stack starts without a model provider. Sign-up, sign-in, vault CRUD, uploads, and blob purge work. To enable document preparation and chat, set the provider variables described in the root README and recreate `api` and `ingest-worker`. The worker then consumes the queued uploads and prepares briefs and embeddings.

## Clean clone (local)

```bash
git clone <repo-url> rag-why && cd rag-why
docker compose up --build
```

Open **http://localhost:3000**. Do not commit `.env`; compose supplies local defaults.

## Combined local verification

Built both images and started the isolated Compose project with the compiled ingest and purge processes, PostgreSQL and Azurite. A local deterministic model service exercised provider configuration without paid calls. The public origin passed signup and session retrieval, upload-to-ready, v2 activation while preserving v1, exact v1 byte ranges and HEAD length, hard delete and physical blob purge. A repeat run of the compiled migration command left three migrations applied. The API ran as uid 1000 with writable upload scratch, and the ingest process exited successfully with a clear message when run without model settings.

Both images were rebuilt from a Git archive of `a756851`. Through the public origin, upload reached Ready, SSE progress arrived before a committed answer, retry reused the same slot, unsupported questions abstained, and the new file activated while the original version remained byte-identical. At the hourly cap, a new turn returned 429 and `Retry-After`, and a duplicate returned the original turn without spending budget. Deletion removed file access and the cited excerpt immediately, then the purge worker removed both blobs. Replaying compiled migrations left six records. Typecheck, 408 tests, production build, and fixture-based eval passed on the integrated release. The disposable Compose project and its volumes were removed after verification.

## Azure deployment package

The Bicep package in `deploy/azure/` deploys the private network, Postgres, Container Apps environment, and migration job first. After the migration succeeds, it creates the public web app, private API and independently scaled workers. The operator supplies digest-pinned images and the existing storage and AI resources. See [the runbook](../../deploy/azure/README.md) for exact inputs and verification.

The subscription restricts Flexible Server in East US 2. The release uses Container Apps Consumption and private PostgreSQL Flexible Server `Standard_B1ms` in Central US. The existing Azure OpenAI and Storage accounts in East US 2 are configured through Container Apps secret references.

## Hosted verification

Azure ran the initial migration job before making the web app public. The live database reports PostgreSQL `16.16` and pgvector `0.8.7`, with required TLS and six applied migrations. The API has internal ingress and one minimum replica. Both queue-driven workers have no ingress and can scale to zero. [Open the hosted app](https://rag-why-web.proudgrass-a2d59e91.centralus.azurecontainerapps.io)

Synthetic data through the public HTTPS origin verified signup, session retrieval, protected workspace access, tenant isolation, upload through actual Azure ingest, and SSE progress before a saved answer. The replacement check answered from v1 and then v2, served the exact v1 byte range after activation, and abstained on an unsupported question. The text fixture used an exact-quote question after a broader phrasing abstained. Delete removed file access and scrubbed the earlier citation excerpt immediately. The purge worker removed both test blobs, and the Storage account reported blob soft delete disabled with versioning unset.

The final deployed API and ingest worker processed a synthetic two-page PDF with Azure Vision. Chat returned the expected value from the headerless continuation on page 2, saved a page 2 `vision_extracted` citation without copying page 1's header into its excerpt, and served the cited version's original bytes with HTTP 206. Sign-out closed access to the workspace. The hosted checks used synthetic fixtures and live models. Local typecheck, all 414 tests, production build, fixture-based eval, and the Azure Bicep checks passed.
