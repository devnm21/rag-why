import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, "../../../../.env") });

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://postgres:postgres@localhost:5432/rag_why"),
  SESSION_SECRET: z
    .string()
    .min(32)
    .default("dev-only-session-secret-at-least-32-chars!!"),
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
});

export type AppEnv = z.infer<typeof EnvSchema>;

export const env: AppEnv = EnvSchema.parse(process.env);
