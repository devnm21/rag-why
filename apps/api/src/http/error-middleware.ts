import type { ErrorRequestHandler } from "express";
import { AppHttpError } from "./errors.js";

export const errorMiddleware: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppHttpError) {
    if (err.retryAfterSeconds !== undefined) {
      res.setHeader("Retry-After", String(err.retryAfterSeconds));
    }
    res.status(err.status).json(err.toEnvelope());
    return;
  }

  if (isJsonParseError(err)) {
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Validation failed",
      },
    });
    return;
  }

  const message = err instanceof Error ? err.message : "Unexpected error";
  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message,
    },
  });
};

function isJsonParseError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "type" in err &&
    (err as { type?: unknown }).type === "entity.parse.failed"
  );
}