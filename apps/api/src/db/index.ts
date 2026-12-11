import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { AppEnv } from "../config/env.js";
import { schema } from "./domain-schema.js";

export type Db = ReturnType<typeof createDb>;
export type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export function createPool(
  databaseUrl: string,
  onIdleError: (error: Error) => void = (error) => {
    console.error("[postgres] Idle connection lost:", error.message);
  },
): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  pool.on("error", onIdleError);
  return pool;
}

export function createDb(pool: pg.Pool) {
  return drizzle(pool, { schema });
}

export function createDbFromEnv(env: AppEnv) {
  const pool = createPool(env.DATABASE_URL);
  return createDb(pool);
}
