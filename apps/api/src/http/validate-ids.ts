import { z } from "zod";
import { AppHttpError } from "./errors.js";

const uuidSchema = z.string().uuid();

export function requireUuidParam(value: string, _label: string): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }
  return parsed.data;
}

export function requireConversationUuid(value: string): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppHttpError(404, "NOT_FOUND", "Conversation not found");
  }
  return parsed.data;
}

export function parseRouteIds(
  params: Record<string, string | string[] | undefined>,
  keys: {
    documentId?: string;
    versionId?: string;
    conversationId?: string;
    attemptId?: string;
  },
): {
  documentId?: string;
  versionId?: string;
  conversationId?: string;
  attemptId?: string;
} {
  const result: {
    documentId?: string;
    versionId?: string;
    conversationId?: string;
    attemptId?: string;
  } = {};
  if (keys.documentId) {
    result.documentId = requireUuidParam(routeParam(params, keys.documentId), keys.documentId);
  }
  if (keys.versionId) {
    result.versionId = requireUuidParam(routeParam(params, keys.versionId), keys.versionId);
  }
  if (keys.conversationId) {
    result.conversationId = requireConversationUuid(routeParam(params, keys.conversationId));
  }
  if (keys.attemptId) {
    result.attemptId = requireConversationUuid(routeParam(params, keys.attemptId));
  }
  return result;
}

function routeParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
): string {
  const value = params[key];
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return "";
}