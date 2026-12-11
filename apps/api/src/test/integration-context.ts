import { randomUUID } from "node:crypto";
import pg from "pg";
import { createAuth } from "../auth/auth.js";
import { createApp } from "../app.js";
import { loadEnv } from "../config/env.js";
import { createDb, createPool } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

export const TEST_BETTER_AUTH_SECRET = "test-better-auth-secret-at-least-32-characters!!";
export const TEST_ORIGIN = "http://localhost:3000";

const ADMIN_DATABASE_URL =
  process.env.PG_ADMIN_URL ?? "postgresql://postgres:postgres@localhost:5432/postgres";

export type IntegrationTestContext = {
  databaseUrl: string;
  dbName: string;
  pool: pg.Pool;
  db: ReturnType<typeof createDb>;
  app: ReturnType<typeof createApp>;
  appEnv: ReturnType<typeof loadEnv>;
  dispose: () => Promise<void>;
};

export async function createIntegrationTestContext(): Promise<IntegrationTestContext> {
  const dbName = `rag_why_test_${randomUUID().replace(/-/g, "")}`;
  const adminPool = new pg.Pool({ connectionString: ADMIN_DATABASE_URL });
  try {
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
  } catch (error) {
    await adminPool.end();
    throw error;
  }

  const databaseUrl = `postgresql://postgres:postgres@localhost:5432/${dbName}`;
  await runMigrations(databaseUrl);

  const pool = createPool(databaseUrl);
  const db = createDb(pool);
  const appEnv = loadEnv({
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_SECRET: TEST_BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: TEST_ORIGIN,
    NEXT_PUBLIC_APP_URL: TEST_ORIGIN,
  });
  const auth = createAuth(db, appEnv);
  const app = createApp({ db, auth, env: appEnv, enableTestRoutes: true });

  return {
    databaseUrl,
    dbName,
    pool,
    db,
    app,
    appEnv,
    dispose: async () => {
      await pool.end();
      await adminPool.query(`DROP DATABASE "${dbName}" WITH (FORCE)`);
      await adminPool.end();
    },
  };
}

export function zeroEmbeddingLiteral(): string {
  return `[${Array.from({ length: 1536 }, () => 0).join(",")}]`;
}