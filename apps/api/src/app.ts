import type { HealthResponse } from "@rag/shared";
import cors from "cors";
import express, { type Express } from "express";
import { toNodeHandler } from "better-auth/node";
import { createAuth, type Auth } from "./auth/auth.js";
import { env, type AppEnv } from "./config/env.js";
import { db } from "./db/client.js";
import type { Db } from "./db/index.js";
import { errorMiddleware } from "./http/error-middleware.js";
import { AppHttpError } from "./http/errors.js";
import { createTestRoutes } from "./routes/test-routes.js";
import { createDocumentRoutes } from "./routes/documents.js";
import { createConversationRoutes } from "./routes/conversations.js";
import type { PublishIngestFn } from "./documents/publish-ingest.js";
import { createStorageServices, type StorageServices } from "./storage/services.js";
import type { ChatModels } from "./rag/chat-models.js";
import type { HybridRetriever } from "./rag/retriever.js";
import { trustedOrigins } from "./http/trusted-origins.js";

export type CreateAppOptions = {
  db?: Db;
  auth?: Auth;
  env?: AppEnv;
  enableTestRoutes?: boolean;
  storage?: StorageServices;
  publishIngest?: PublishIngestFn;
  chat?: {
    retriever?: HybridRetriever;
    models?: ChatModels;
  };
};

export function createApp(options: CreateAppOptions = {}): Express {
  const appEnv = options.env ?? env;
  const database = options.db ?? db;
  const auth = options.auth ?? createAuth(database, appEnv);
  const app = express();

  app.use(
    cors({
      origin: trustedOrigins(appEnv),
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "Cookie"],
    }),
  );

  app.all("/api/auth/*splat", toNodeHandler(auth));

  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    const body: HealthResponse = {
      status: "ok",
      service: "rag-why-api",
    };
    res.status(200).json(body);
  });

  const storage = options.storage ?? createStorageServices(appEnv);

  app.use(
    "/api/documents",
    createDocumentRoutes({
      db: database,
      auth,
      appEnv,
      storage,
      ...(options.publishIngest ? { publishIngest: options.publishIngest } : {}),
    }),
  );

  app.use(
    "/api/conversations",
    createConversationRoutes({
      db: database,
      auth,
      appEnv,
      ...(options.chat?.models ? { models: options.chat.models } : {}),
      ...(options.chat?.retriever ? { retriever: options.chat.retriever } : {}),
    }),
  );

  if (options.enableTestRoutes) {
    app.use("/api/test", createTestRoutes(database, auth));
  }

  app.use((_req, _res, next) => {
    next(new AppHttpError(404, "NOT_FOUND", "Route not found"));
  });

  app.use(errorMiddleware);

  return app;
}