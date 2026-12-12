import { z } from "zod";
import { loadRootEnvUnlessTest } from "./load-root-env.js";

loadRootEnvUnlessTest();

const isProduction = process.env.NODE_ENV === "production";

/** Development-only fallbacks; production must supply real values via env. */
const devAuthDefaults = isProduction
  ? {
      BETTER_AUTH_SECRET: z.string().min(32),
      BETTER_AUTH_URL: z.string().url(),
      NEXT_PUBLIC_APP_URL: z.string().url(),
    }
  : {
      BETTER_AUTH_SECRET: z
        .string()
        .min(32)
        .default("dev-only-better-auth-secret-at-least-32-chars!!"),
      BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
      NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
    };

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z
      .string()
      .min(1)
      .default("postgresql://postgres:postgres@localhost:5432/rag_why"),
    AZURE_STORAGE_CONNECTION_STRING: z
      .string()
      .min(1)
      .default("UseDevelopmentStorage=true"),
    AZURE_STORAGE_CONTAINER_NAME: z.string().min(1).default("documents"),
    AZURE_INGEST_QUEUE_NAME: z.string().min(1).default("document-ingest"),
    AZURE_INGEST_POISON_QUEUE_NAME: z.string().min(1).default("document-ingest-poison"),
    AZURE_BLOB_DELETE_QUEUE_NAME: z.string().min(1).default("blob-delete"),
    AZURE_OPENAI_ENDPOINT: z.string().optional(),
    AZURE_OPENAI_API_KEY: z.string().optional(),
    AZURE_OPENAI_API_VERSION: z.string().default("2025-01-01-preview"),
    AZURE_OPENAI_CHAT_DEPLOYMENT: z.string().default("gpt-4o"),
    AZURE_OPENAI_MINI_DEPLOYMENT: z.string().default("gpt-4.1-mini"),
    AZURE_OPENAI_EMBEDDING_DEPLOYMENT: z.string().default("text-embedding-3-small"),
    AZURE_COHERE_RERANK_ENDPOINT: z.string().optional(),
    AZURE_COHERE_RERANK_KEY: z.string().optional(),
    AZURE_COHERE_RERANK_MODEL: z.string().default("Cohere-rerank-v4.0-fast"),
    OPENAI_API_KEY: z.string().optional(),
    MAX_UPLOAD_MB: z.coerce.number().int().positive().default(25),
    MAX_PAGES_PER_DOC: z.coerce.number().int().positive().default(150),
    MAX_DOCS_PER_USER: z.coerce.number().int().positive().default(25),
    MAX_CHAT_TURNS_PER_HOUR: z.coerce.number().int().positive().default(60),
    /**
     * Comma-separated extra browser origins accepted alongside
     * `NEXT_PUBLIC_APP_URL` (for example a Cloudflare tunnel hostname while
     * still using `http://localhost:3000`). Empty by default.
     */
    EXTRA_TRUSTED_ORIGINS: z.string().optional(),
  })
  .extend(devAuthDefaults);

export type AppEnv = z.infer<typeof EnvSchema>;

export const env: AppEnv = EnvSchema.parse(process.env);

export function loadEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  return EnvSchema.parse({ ...process.env, ...overrides });
}