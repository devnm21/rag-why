import type { DatabaseError } from "pg";
import { AppHttpError } from "./errors.js";

const CONSTRAINT_CODES: Record<string, { status: number; code: string; message: string }> = {
  document_versions_pending_content_unique: {
    status: 409,
    code: "DUPLICATE_PENDING_UPLOAD",
    message: "A version with the same content is already being processed",
  },
};

export function uniqueViolationConstraint(error: unknown): string | null {
  return findPgError(error)?.constraint ?? null;
}

export function rethrowIfUniqueViolation(error: unknown): never {
  const pgError = findPgError(error);
  if (!pgError) {
    throw error;
  }
  const mapping = pgError.constraint ? CONSTRAINT_CODES[pgError.constraint] : undefined;
  if (mapping) {
    throw new AppHttpError(mapping.status, mapping.code, mapping.message);
  }
  throw error;
}

function findPgError(error: unknown): DatabaseError | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (
      typeof current === "object" &&
      current !== null &&
      "code" in current &&
      (current as DatabaseError).code === "23505"
    ) {
      return current as DatabaseError;
    }
    if (typeof current === "object" && current !== null && "cause" in current) {
      current = (current as { cause: unknown }).cause;
      continue;
    }
    break;
  }
  return null;
}