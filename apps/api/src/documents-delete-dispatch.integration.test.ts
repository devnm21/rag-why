import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blobDeletionJobs, documents, messages } from "./db/domain-schema.js";
import { processBlobDeleteMessage, runDispatchRecovery } from "./documents/dispatch.js";
import {
  authedAgent,
  markVersionReady,
  uploadNew,
} from "./test/documents-helpers.js";
import { minimalPdfBuffer } from "./test/pdf-fixtures.js";
import { createIntegrationTestContext, TEST_ORIGIN, type IntegrationTestContext } from "./test/integration-context.js";
import type { BlobStore } from "./storage/blob-store.js";
import { createAzureBlobStore } from "./storage/blob-store.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

describe("delete and dispatch guards", () => {
  it("scrubs citations and purges blobs via worker", async () => {
    const agent = await authedAgent(ctx);
    const target = await uploadNew(agent, "delete-me.pdf", minimalPdfBuffer("delete"));
    await markVersionReady(ctx, target.body.document.id, target.body.document.latestVersion.id, true);
    const other = await uploadNew(agent, "other.pdf", minimalPdfBuffer("other"));
    const docId = target.body.document.id;
    const verId = target.body.document.latestVersion.id;
    const session = await agent.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    const userId = session.body.user.id as string;
    const convId = randomUUID();
    await ctx.pool.query(`INSERT INTO conversations (id, user_id, title) VALUES ($1,$2,'t')`, [convId, userId]);
    const citationA = {
      sourceDeleted: false,
      marker: 1,
      documentId: docId,
      versionId: verId,
      versionNumber: 1,
      filename: "delete-me.pdf",
      title: "delete-me",
      location: { kind: "pdf", pageStart: 1, pageEnd: 1 },
      extractionSource: "verbatim",
      verbatimQuote: "delete",
    };
    const citationB = {
      sourceDeleted: false,
      marker: 2,
      documentId: other.body.document.id,
      versionId: other.body.document.latestVersion.id,
      versionNumber: 1,
      filename: "other.pdf",
      title: "other",
      location: { kind: "pdf", pageStart: 1, pageEnd: 1 },
      extractionSource: "verbatim",
      verbatimQuote: "other",
    };
    const msgId = randomUUID();
    await ctx.pool.query(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, citations) VALUES ($1,$2,$3,'assistant','answer', $4::jsonb)`,
      [msgId, convId, userId, JSON.stringify([citationA, citationB])],
    );

    const del = await agent.delete(`/api/documents/${docId}`).set("Origin", TEST_ORIGIN);
    expect(del.status).toBe(204);
    const msg = await ctx.db.select().from(messages).where(eq(messages.id, msgId));
    const citations = msg[0]?.citations as Array<Record<string, unknown>>;
    expect(citations?.[0]?.sourceDeleted).toBe(true);
    expect(citations?.[0]?.filename).toBe("delete-me.pdf");
    expect(citations?.[0]?.verbatimQuote).toBeUndefined();
    expect(citations?.[1]?.verbatimQuote).toBe("other");
    expect((await ctx.db.select().from(documents).where(eq(documents.id, docId)))).toHaveLength(0);

    const jobs = await ctx.db.select().from(blobDeletionJobs).where(eq(blobDeletionJobs.versionId, verId));
    expect(jobs.some((j) => !j.processedAt)).toBe(true);
    const received = await ctx.storage.blobDeleteQueue.receiveBatch(2);
    for (const raw of received) {
      if (!raw.messageText) {
        continue;
      }
      const outcome = await processBlobDeleteMessage(ctx.db, ctx.storage, raw.messageText);
      if (outcome === "ack" && raw.messageId && raw.popReceipt) {
        await ctx.storage.blobDeleteQueue.acknowledge(raw.messageId, raw.popReceipt);
      }
    }
    const processed = await ctx.db.select().from(blobDeletionJobs).where(eq(blobDeletionJobs.versionId, verId));
    expect(processed[0]?.processedAt).not.toBeNull();
  });

  it("orphan guard waits until due then purges partial blob", async () => {
    const base = createAzureBlobStore("UseDevelopmentStorage=true", ctx.containerName);
    const failing: BlobStore = {
      ...base,
      async uploadFile() {
        throw new Error("disk full");
      },
    };
    const failCtx = await createIntegrationTestContext({ storageOverrides: { blobs: failing } });
    const agent = await authedAgent(failCtx);
    const res = await uploadNew(agent, "orphan.pdf", minimalPdfBuffer("orphan"));
    expect(res.status).toBe(500);
    const guards = await failCtx.db
      .select()
      .from(blobDeletionJobs)
      .where(eq(blobDeletionJobs.reason, "upload_orphan_guard"));
    expect(guards.length).toBe(1);
    expect(guards[0]?.dueAt.getTime()).toBeGreaterThan(Date.now());
    await runDispatchRecovery(failCtx.db, failCtx.storage);
    expect(await failCtx.storage.blobDeleteQueue.peekLength()).toBe(0);
    await failCtx.db
      .update(blobDeletionJobs)
      .set({ dueAt: new Date(Date.now() - 60_000) })
      .where(eq(blobDeletionJobs.id, guards[0]!.id));
    await runDispatchRecovery(failCtx.db, failCtx.storage);
    const msgs = await failCtx.storage.blobDeleteQueue.receiveBatch(1);
    expect(msgs.length).toBe(1);
    await failCtx.dispose();
  });

  it("acks malformed blob-delete messages", async () => {
    const outcome = await processBlobDeleteMessage(ctx.db, ctx.storage, "not-json");
    expect(outcome).toBe("ack");
  });
});