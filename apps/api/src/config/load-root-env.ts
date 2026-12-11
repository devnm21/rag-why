import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const repoRootEnvPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../.env",
);

/** Loads repo-root `.env` unless the process is running under Vitest or `NODE_ENV=test`. */
export function loadRootEnvUnlessTest(): void {
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return;
  }
  dotenv.config({ path: repoRootEnvPath });
}