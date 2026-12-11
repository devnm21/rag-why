import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

const ADMIN_DB_NAME = "postgres";
const DEFAULT_HOSTS = ["127.0.0.1", "localhost"] as const;

export type AdminConnectionInfo = {
  host: string;
  connectionString: string;
  pool: pg.Pool;
};

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildAdminUrl(host: string, user: string, password: string): string {
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:5432/${ADMIN_DB_NAME}`;
}

function resolveConfiguredAdminUrl(): string | null {
  const raw = process.env.PG_ADMIN_URL;
  if (!raw) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    return null;
  }
  const dbName = url.pathname.replace(/^\//, "");
  if (dbName !== ADMIN_DB_NAME) {
    return null;
  }
  return raw;
}

async function canConnect(connectionString: string): Promise<boolean> {
  const pool = new pg.Pool({ connectionString, max: 1 });
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
}

function startComposePostgres(): void {
  const root = repoRoot();
  execSync("docker compose up -d postgres", { cwd: root, stdio: "pipe" });
}

async function waitForLocalPostgres(candidates: string[]): Promise<string> {
  for (let attempt = 0; attempt < 45; attempt += 1) {
    for (const connectionString of candidates) {
      if (await canConnect(connectionString)) {
        return connectionString;
      }
    }
    await sleep(1000);
  }
  throw new Error("Could not connect to local Postgres admin database postgres");
}

export async function connectAdminPool(): Promise<AdminConnectionInfo> {
  const configured = resolveConfiguredAdminUrl();
  let candidates: string[];
  if (configured) {
    candidates = [configured];
    if (!(await canConnect(configured))) {
      startComposePostgres();
      candidates = [configured, ...DEFAULT_HOSTS.map((host) => buildAdminUrl(host, "postgres", "postgres"))];
    }
  } else {
    candidates = DEFAULT_HOSTS.map((host) => buildAdminUrl(host, "postgres", "postgres"));
    const anyUp = await candidates.reduce(
      async (prev, url) => (await prev) || (await canConnect(url)),
      Promise.resolve(false),
    );
    if (!anyUp) {
      startComposePostgres();
    }
  }

  const connectionString = await waitForLocalPostgres(
    configured ? [configured, ...DEFAULT_HOSTS.map((host) => buildAdminUrl(host, "postgres", "postgres"))] : candidates,
  );
  const host = new URL(connectionString).hostname;
  console.log(`[eval] admin host ${host} database ${ADMIN_DB_NAME}`);

  const pool = new pg.Pool({ connectionString, max: 4 });
  pool.on("error", () => undefined);
  return { host, connectionString, pool };
}

export function assertEvalDatabaseName(dbName: string): void {
  if (!/^rag_why_eval_[a-z0-9]+$/.test(dbName)) {
    throw new Error(`Refusing database operation on non-eval name: ${dbName}`);
  }
}

export async function dropEvalDatabase(adminPool: pg.Pool, dbName: string): Promise<void> {
  assertEvalDatabaseName(dbName);
  await adminPool.query(
    `SELECT pg_terminate_backend(pid)
     FROM pg_stat_activity
     WHERE datname = $1
       AND pid <> pg_backend_pid()`,
    [dbName],
  );
  await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
}