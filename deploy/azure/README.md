# Azure deployment package (`deploy/azure`)

Container Apps and PostgreSQL run in Central US. The existing Azure OpenAI and storage accounts remain in East US 2.

Local development remains **`docker compose up --build`** at the repo root.

## Hosted deployment

The live release uses resource group `rg-rag-why`, the `rag-why-central` Container Apps environment, and private Burstable PostgreSQL `ragwhydn2612-pg` in Central US. The existing `ragwhy-ai-dn2612` and `ragwhystoredn2612` accounts serve inference and storage from East US 2. [Open the hosted app](https://rag-why-web.proudgrass-a2d59e91.centralus.azurecontainerapps.io)

The images were built for `linux/amd64` with local Docker Buildx and pushed to the Basic registry `ragwhydn2612` in Central US after the subscription rejected ACR Tasks. The web image was built from `ecd30a1` with `API_INTERNAL_URL=http://rag-why-api`. The API-family image is shared by the API, both workers, and the migration job.

| Image | Source commit | Registry digest |
| --- | --- | --- |
| `rag-why-web` | `ecd30a1` | `sha256:0f5f84a6e9df6f486f2259a415764606a46821fc9edc9d5764d782d9f38a5bcb` |
| `rag-why-api` | `c3fdd12` | `sha256:5f48428badceab71608259a753641d17935b984ebe7c5c6efe7afe2cd969dd72` |

Web revision `rag-why-web--0000003` runs the workspace and auth polish through `3a30d3c`. It appends the rebuilt Next standalone output and static assets to the Linux runtime. The resulting image is `sha256:0dbd208485fc78bbdd9aa17cf6b8eff30b02a077f8ec3fc170dcb375f7a86808`. The live browser smoke verified sign-up and sign-out, the 960px workspace, and the theme icon inside both auth card headers.

Web revision `rag-why-web--0000004` adds the sign-in and sign-up citation example from `160b467`. The image digest is `sha256:02987b2f3df3e4fbc1dc840e0cd6b10e732d27a19f2a62c92c31853ff5c06da1`. The hosted example passed both themes and the 320px sign-up check at 200% text.

Current live revisions run `rag-why-web--0000008` (`sha256:43d90bd6ab13d2a2d355715c5dace6a0134cd25ee3603b0de804044f7cd5d938`, adding per-document Replace, auto-scrolling upload activity, single-line short Recent chats titles, immediate composer clear on send, drag-and-drop upload, and non-selectable vault cards) and `rag-why-api--0000009` / `rag-why-ingest--0000006` / `rag-why-blobdel--0000006` / `rag-why-migrate` (`sha256:0a50a986481807b3eb21ea2d8687f8b627f297ecb542f2cada25b918998de062`, broadening version/duplicate stem matching and deriving short conversation titles alongside extractive retry, list-per-line evidence gating, `EXTRA_TRUSTED_ORIGINS`, and `NO_TABLE` / `sparse_image` PDF Vision fallback).

The rollout starts with the private database and environment, runs the migration job inside that network, and then brings up the apps. The live database reports PostgreSQL `16.16`, pgvector `0.8.7`, and six applied migrations. Only the web app has public ingress. See the [hosted verification](../../context/specs/08-deploy-and-submission.md#hosted-verification).

## What it provisions

On the **create** path (`existingManagedEnvironmentId` and `existingPostgresResourceId` empty), the template may create:

- VNet `10.40.0.0/16` with ACA (`10.40.0.0/27`) and Postgres (`10.40.1.0/28`) subnets (no NSG)
- Private DNS zone `<namePrefix>.private.postgres.database.azure.com` linked to the VNet
- PostgreSQL Flexible Server **16**, Burstable **Standard_B1ms**, **32 GB** storage (auto-grow off), **7-day** backup, HA disabled, private access, `azure.extensions=vector`, `require_secure_transport=ON`, database `rag_why`
- User-assigned managed identity plus **AcrPull** (existing registry) and **Storage Queue Data Contributor** (existing storage account, scaler only)
- External **Workload profiles** Container Apps environment (Consumption only) with default ingress and no external log destination
- Manual **migration job** (same digest-pinned API image as runtime; does not auto-run on deploy)
- When `includeApps=true`: API (internal ingress), web (external HTTPS), ingest and blob-delete workers (no ingress, KEDA **azure-queue** with managed identity)

**Intentionally not created:** NAT Gateway, public IPs, Application Gateway, Front Door, Key Vault, Log Analytics workspace, new storage account, new OpenAI account, ACR, NSG changes, storage firewall/retention/versioning changes.

## Inputs (existing Azure resources)

| Input | Purpose |
| --- | --- |
| Resource group (deployment target) | New network, Postgres, environment, identity, job, and apps. ACR and storage may live in another resource group; role assignments use each resource id's own scope. |
| ACR + digest-pinned `apiImage` / `webImage` (`repo@sha256:<64 hex>`; tags rejected) | API, workers, migrate job share `apiImage`. Web image must be built with `API_INTERNAL_URL=http://<apiAppName>` (no port, path, or trailing slash)—same string at **build arg and runtime**. |
| Storage account (name + resource ID) + connection string (secret, out-of-band) | Blob container `documents` and queues `document-ingest`, `document-ingest-poison`, `blob-delete` are ensured by `deploy.sh` (create-only). App uses connection string in env (not MI data plane). |
| Azure OpenAI endpoint + API key (secret) | Deployments `gpt-4o`, `gpt-4.1-mini`, `text-embedding-3-small`, API version `2025-01-01-preview`. |
| Auth secrets | `BETTER_AUTH_SECRET` (≥32 chars), runtime `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` both set to the **exact** public web origin `https://<webApp>.<env defaultDomain>` with **no trailing slash** (phase 2 override). |
| `databaseUrl` (secret) or `postgresHostFqdn` + admin login/password | `deploy.sh` can assemble `postgresql://…:5432/rag_why?sslmode=verify-full` with URL-encoded password into a mode-`600` file created for that deployment. |

## Two-phase deployment order

1. **`includeApps=false`** — network (if needed), Postgres (if needed), identity, roles, environment (if needed), migrate **job** definition (job does **not** start).
2. Operator runs **`deploy.sh deploy`**, which:
   - Refuses `parameters.example.json`, `EXAMPLE_NOT_A_SECRET`, or the example subscription id
   - Writes secrets into a private temporary directory and removes them on exit
   - Phase-1 ARM deploy (`--mode Incremental` only)
   - Create-only storage container/queues (public access off) using the connection string from the secrets file. An existing container or queue is left unchanged. A storage error stops the script before the migration job and before apps. Command output that contains a connection string is not printed.
   - **Starts** the manual migration job, records that execution name, and polls it (name and status only) until `Succeeded` or about 35 minutes. Any other terminal status, or a timeout, exits before apps.
   - Phase-2 ARM deploy with `includeApps=true` and `publicWebOrigin` set to the computed `https://<webAppName>.<defaultDomain>`

Phase 2 is skipped automatically when migration fails; apps are not updated.

## Public origin and internal API URL

- Browser origin: `https://<webAppName>.<environmentDefaultDomain>` — supplied as API env at runtime, **not** baked into the web image (except `API_INTERNAL_URL`).
- Inside the environment, the API is `http://<apiAppName>` on port 80 (Envoy → target port 4000). Internal ingress uses `allowInsecure: true` so uploads/SSE are not broken by HTTPS redirects.

## Deletion and storage behavior (application vs account)

Three separate facts:

1. **App hard-delete** removes database rows and enqueues **blob-delete** work; superseded version blobs are kept on purpose.
2. A **successful SDK delete** makes that blob absent to the application (a later read does not return those bytes).
3. **Storage soft-delete or blob versioning**, if already enabled on the **existing** account, can still retain the physical bytes. This package does not read or change those retention settings. Superseded versions stay until the document is hard-deleted; that is separate from account-level retention.

## Cost-bearing resources (create path)

- Burstable Postgres B1ms, 32 GB, 7-day backup
- API **minimum 1** replica (always on)
- Web **min 0** by default (`webMinReplicas`)
- Ingest scales **0–2** and blob purge **0–1** on queue depth, at **1 vCPU / 2 GiB** per running replica. API, web, and the migrate job request **0.5 vCPU / 1 GiB**.
- Private DNS zone; platform-managed environment infrastructure

NAT, premium ingress tiers, Log Analytics, Key Vault, new storage, and new OpenAI are **not** part of this package.

## Prerequisites and blockers

- **Contributor** on the deployment resource group, plus permission to create role assignments on the existing ACR and storage account (their own scopes)
- Region **`centralus`** for the application and PostgreSQL (`location` parameter)
- Digest-pinned images in ACR; web built with the exact `API_INTERNAL_URL`. A subscription without a registry needs an ACR before image publishing.
- Storage firewall must already allow the operator and the ACA subnet (template does not change firewall)
- Reusing an environment requires an external **Consumption** workload-profiles environment in **Central US** and an `existingPostgresResourceId`. The private server is created together with a new ACA network.
- Reusing Postgres: **v16**, private access, `vector` allowlisted, `require_secure_transport=ON`, database `rag_why`, DNS linked to the ACA VNet (no peering created here). Pass its resource id and a `databaseUrl` that already uses `sslmode=verify-full`.
- Postgres admin login must not be reserved (`azure_superuser`, `azure_pg_admin`, `admin`, `root`, `public`) — not enforceable in Bicep; validate manually
- Default ingress uses a **240-second** request timeout. Chat attempts use the application's shorter deadline. [Azure ingress configuration](https://learn.microsoft.com/en-us/azure/container-apps/ingress-environment-configuration)

## Local checks (no Azure deploy)

From repo root:

```bash
bash deploy/azure/check.sh
```

Runs `bash -n` on shell scripts, `az bicep build`, `az bicep lint`, and `check.mjs` policy validation on compiled JSON.

## Operator entrypoint (live — not run in CI)

```bash
cp deploy/azure/parameters.example.json deploy/azure/parameters.local.json
# edit parameters.local.json with real subscription RG, resource IDs, digests, and secrets

bash deploy/azure/deploy.sh check
bash deploy/azure/deploy.sh deploy --parameters deploy/azure/parameters.local.json --resource-group <your-rg>
```

`parameters.local.json` holds deployment credentials. Keep it local with mode `600`.

## Template limits

- **ACR/storage scope:** `acr-pull-role.bicep` and `storage-queue-role.bicep` assign AcrPull and Storage Queue Data Contributor on the resource ids you pass, including another resource group. Bicep cannot place those assignments in the resource-group template itself. The deploying identity needs role-assignment write on those scopes.
- **Reserved Postgres logins**, **digest-pinned images**, **`sslmode=verify-full`**, storage-name/resource-id agreement, and the existing-environment/existing-Postgres pairing are checked by `deploy.sh` before a deployment. `check.mjs` checks the example file and the compiled template, not a live subscription.
- **CPU allocation** uses numeric 0.5 vCPU for the API, web, and migration job, and 1 vCPU for each worker. See [the Container Apps Bicep quickstart](https://containerapps.azure.com/docs/containerapps/quickstart/setup-bicep).
- The migrate job resource does not start during the infrastructure deployment. `deploy.sh` starts that execution only after the deployment succeeds, so a new database, `vector` allowlist, and TLS setting exist first. Do not start the job by hand while that deployment is still running. An existing Postgres server is not modified, including its password.
- **Existing environment reuse** skips all VNet/environment properties; the template cannot assert the environment is external + Consumption workload profile.
