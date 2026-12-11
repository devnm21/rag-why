import type { z } from "zod";
import { AppHttpError } from "./errors.js";

export function parseJsonBody<T>(body: unknown, schema: z.ZodType<T>): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Validation failed", result.error.flatten());
  }
  return result.data;
}