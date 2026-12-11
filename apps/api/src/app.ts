import type { HealthResponse } from "@rag/shared";
import cors from "cors";
import express, { type Express } from "express";

export function createApp(): Express {
  const app = express();

  app.use(
    cors({
      origin: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    const body: HealthResponse = {
      status: "ok",
      service: "rag-why-api",
    };
    res.status(200).json(body);
  });

  return app;
}
