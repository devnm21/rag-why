import { z } from "zod";

export function assertNever(value: never, message?: string): never {
  throw new Error(message ?? `Unhandled discriminated union variant: ${JSON.stringify(value)}`);
}

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("rag-why-api"),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export * from "./schemas.js";
export * from "./documents.js";
export * from "./conversations.js";
export * from "./chat-events.js";
export * from "./conflict-detail.js";