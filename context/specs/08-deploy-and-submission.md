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
- Linux `@napi-rs/canvas` native binary plus `pdfjs-dist` `standard_fonts` via production `node_modules`. Debian runtime libs for canvas validated with `ldd` at image build.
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

## Cloud follow-up (not executed)

Planned target (documentation only — **no live URL**, no deployment in this unit):

- **Azure Container Apps (Consumption, lean)**:
  - External ingress: `apps/web`.
  - Internal ingress: `apps/api`, minimum replicas ≥ 1 so ingest-dispatch recovery keeps running.
  - Two worker Container Apps from the **same API image**, ingress disabled, scale to zero with **KEDA `azure-queue` rules** (`document-ingest`, `blob-delete`).
- **Azure Database for PostgreSQL Flexible Server 16** with `vector` extension, private access, TLS.
- One **manual migration Job** per release (compiled `migrate.js`, same `dist/drizzle` layout).
- Azure Blob + Storage Queues in cloud (`ragwhystoredn2612`); managed identity adapter and spend caps to be reviewed before cutover.
- Azure OpenAI (`ragwhy-ai-dn2612`) wired via env/Key Vault when product slices require it.
## Combined local verification

Built both images and started the isolated Compose project with the compiled ingest and purge processes, PostgreSQL and Azurite. A local deterministic model service exercised provider configuration without paid calls. The public origin passed signup and session retrieval, upload-to-ready, v2 activation while preserving v1, exact v1 byte ranges and HEAD length, hard delete and physical blob purge. A repeat run of the compiled migration command left three migrations applied. The API ran as uid 1000 with writable upload scratch, and the ingest process exited successfully with a clear message when run without model settings.

After integrating chat, both images were rebuilt from a Git archive of `1ba8a81`. The public origin passed upload-to-ready, incremental SSE progress before answer commit, duplicate send, abstention, same-slot retry, v2 activation and byte-identical v1 retrieval, citation scrubbing on delete, and eventual blob purge. The compiled migration replay left five records. The disposable Compose project and its volumes were removed after the run.

After the hourly chat quota landed, the same local release smoke passed with six migrations on images built from `6262d73`. At the configured cap, the public origin returned 429 and `Retry-After` for a new turn, and a replay still returned the original turn without spending budget. Typecheck, 394 tests, production build, and fixture-based eval passed on the integrated checkout.

## Azure deployment package

The Bicep package in `deploy/azure/` deploys the private network, Postgres, Container Apps environment, and migration job first. After the migration succeeds, it creates the public web app, private API and independently scaled workers. The operator supplies digest-pinned images and the existing storage and AI resources. See [the runbook](../../deploy/azure/README.md) for exact inputs and verification.

The subscription's East US 2 PostgreSQL capability response lists no server editions and reports that provisioning is restricted. Central US lists the planned Burstable SKU and Container Apps Consumption. The regional decision is pending. The packages have passed local Bicep checks and no additional Azure resources have been provisioned.
