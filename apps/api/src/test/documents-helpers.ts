import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { expect } from "vitest";
import { documentVersions, documents } from "../db/domain-schema.js";
import type { IntegrationTestContext } from "./integration-context.js";
import { TEST_ORIGIN } from "./integration-context.js";
import { signUp } from "./auth-helpers.js";
import { DocumentIngestMessageSchema, parseQueueBodyRaw } from "../storage/queues.js";

export async function authedAgent(ctx: IntegrationTestContext) {
  const agent = request.agent(ctx.app);
  await signUp(agent, `${randomUUID()}@example.com`);
  return agent;
}

export function uploadNew(agent: request.Agent, name: string, body: Buffer) {
  return agent.post("/api/documents").set("Origin", TEST_ORIGIN).attach("file", body, name);
}

export async function drainIngestRaw(ctx: IntegrationTestContext) {
  const messages = await ctx.storage.ingestQueue.receiveBatch(32);
  const parsed = [];
  for (const message of messages) {
    if (!message.messageText) {
      continue;
    }
    const body = parseQueueBodyRaw(message.messageText);
    parsed.push(DocumentIngestMessageSchema.parse(body));
    if (message.messageId && message.popReceipt) {
      await ctx.storage.ingestQueue.acknowledge(message.messageId, message.popReceipt);
    }
  }
  return parsed;
}

export function assertResponseHasNoInternalUploadFields(body: unknown): void {
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/blobPath|blob_path|"sha256"/i);
  expect(text).not.toMatch(/ingestGeneration|ingest_generation/i);
  if (body && typeof body === "object") {
    const visit = (value: unknown) => {
      if (!value || typeof value !== "object") {
        return;
      }
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      for (const key of Object.keys(value as Record<string, unknown>)) {
        expect(["blobPath", "sha256", "ingestGeneration", "generation"]).not.toContain(key);
        visit((value as Record<string, unknown>)[key]);
      }
    };
    visit(body);
  }
}

export async function markVersionReady(
  ctx: IntegrationTestContext,
  documentId: string,
  versionId: string,
  setActive: boolean,
): Promise<void> {
  await ctx.db
    .update(documentVersions)
    .set({ status: "ready", ingestStage: "ready", completedAt: new Date() })
    .where(eq(documentVersions.id, versionId));
  if (setActive) {
    await ctx.db
      .update(documents)
      .set({ activeVersionId: versionId })
      .where(eq(documents.id, documentId));
  }
}