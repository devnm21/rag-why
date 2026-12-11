import { randomUUID } from "node:crypto";
import pg from "pg";
import { BlobServiceClient } from "@azure/storage-blob";
import { QueueClient } from "@azure/storage-queue";
import { createAuth } from "../auth/auth.js";
import { createApp, type CreateAppOptions } from "../app.js";
import { loadEnv, type AppEnv } from "../config/env.js";
import { createDb, createPool } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { createStorageServices, type StorageServices } from "../storage/services.js";

export const TEST_BETTER_AUTH_SECRET = "test-better-auth-secret-at-least-32-characters!!";
export const TEST_ORIGIN = "http://localhost:3000";

const ADMIN_DATABASE_URL =
  process.env.PG_ADMIN_URL ?? "postgresql://postgres:postgres@localhost:5432/postgres";

function databaseUrlWithName(adminConnectionString: string, dbName: string): string {
  const parsed = new URL(adminConnectionString);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

export type IntegrationTestContext = {
  databaseUrl: string;
  dbName: string;
  pool: pg.Pool;
  db: ReturnType<typeof createDb>;
  app: ReturnType<typeof createApp>;
  appEnv: AppEnv;
  storage: StorageServices;
  ingestQueueName: string;
  ingestPoisonQueueName: string;
  blobDeleteQueueName: string;
  containerName: string;
  dispose: () => Promise<void>;
};

export type IntegrationContextOptions = Pick<CreateAppOptions, "publishIngest" | "chat"> & {
  envOverrides?: Record<string, string | number | undefined>;
  storageOverrides?: Partial<StorageServices>;
};

export async function createIntegrationTestContext(
  options: IntegrationContextOptions = {},
): Promise<IntegrationTestContext> {
  const suffix = randomUUID().replace(/-/g, "").slice(0, 12);
  const dbName = `rag_why_test_${suffix}`;
  const containerName = `documents-test-${suffix}`;
  const ingestQueueName = `document-ingest-test-${suffix}`;
  const ingestPoisonQueueName = `document-ingest-poison-test-${suffix}`;
  const blobDeleteQueueName = `blob-delete-test-${suffix}`;
  let disposing = false;

  const adminPool = new pg.Pool({ connectionString: ADMIN_DATABASE_URL });
  adminPool.on("error", (error) => {
    if (disposing) {
      return;
    }
    console.error("[integration-test] unexpected admin pool error:", error);
  });

  try {
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
  } catch (error) {
    await adminPool.end();
    throw error;
  }

  const databaseUrl = databaseUrlWithName(ADMIN_DATABASE_URL, dbName);
  await runMigrations(databaseUrl);

  const pool = createPool(databaseUrl);
  pool.on("error", (error) => {
    if (disposing) {
      return;
    }
    console.error("[integration-test] unexpected app pool error:", error);
  });

  const db = createDb(pool);
  const connectionString = "UseDevelopmentStorage=true";
  const envInput: Record<string, string | number | undefined> = {
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_SECRET: TEST_BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: TEST_ORIGIN,
    NEXT_PUBLIC_APP_URL: TEST_ORIGIN,
    AZURE_STORAGE_CONNECTION_STRING: connectionString,
    AZURE_STORAGE_CONTAINER_NAME: containerName,
    AZURE_INGEST_QUEUE_NAME: ingestQueueName,
    AZURE_INGEST_POISON_QUEUE_NAME: ingestPoisonQueueName,
    AZURE_BLOB_DELETE_QUEUE_NAME: blobDeleteQueueName,
    ...options.envOverrides,
  };
  const appEnv = loadEnv(envInput as Record<string, string>);

  const storage = createStorageServices(appEnv, options.storageOverrides);
  await storage.blobs.ensureContainer();
  await storage.ingestQueue.ensureQueue();
  await storage.ingestPoisonQueue.ensureQueue();
  await storage.blobDeleteQueue.ensureQueue();

  const auth = createAuth(db, appEnv);
  const app = createApp({
    db,
    auth,
    env: appEnv,
    enableTestRoutes: true,
    storage,
    ...(options.publishIngest ? { publishIngest: options.publishIngest } : {}),
    ...(options.chat ? { chat: options.chat } : {}),
  });

  return {
    databaseUrl,
    dbName,
    pool,
    db,
    app,
    appEnv,
    storage,
    ingestQueueName,
    ingestPoisonQueueName,
    blobDeleteQueueName,
    containerName,
    dispose: async () => {
      disposing = true;
      await pool.end();
      const service = BlobServiceClient.fromConnectionString(connectionString);
      await service.getContainerClient(containerName).deleteIfExists().catch(() => undefined);
      const ingestClient = new QueueClient(connectionString, ingestQueueName);
      const poisonClient = new QueueClient(connectionString, ingestPoisonQueueName);
      const deleteClient = new QueueClient(connectionString, blobDeleteQueueName);
      await ingestClient.deleteIfExists().catch(() => undefined);
      await poisonClient.deleteIfExists().catch(() => undefined);
      await deleteClient.deleteIfExists().catch(() => undefined);
      await adminPool.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1
           AND pid <> pg_backend_pid()`,
        [dbName],
      );
      await adminPool.query(`DROP DATABASE "${dbName}"`);
      await adminPool.end();
    },
  };
}

export function zeroEmbeddingLiteral(): string {
  return `[${Array.from({ length: 1536 }, () => 0).join(",")}]`;
}