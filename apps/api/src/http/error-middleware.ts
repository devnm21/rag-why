import type { ErrorRequestHandler } from "express";
import { AppHttpError } from "./errors.js";

export const errorMiddleware: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppHttpError) {
    res.status(err.status).json(err.toEnvelope());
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