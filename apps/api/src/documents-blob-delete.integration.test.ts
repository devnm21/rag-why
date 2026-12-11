import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blobDeletionJobs, documents } from "./db/domain-schema.js";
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

async function ackAllBlobDeleteMessages(testCtx: IntegrationTestContext): Promise<string[]> {
  const jobIds: string[] = [];
  const batch = await testCtx.storage.blobDeleteQueue.receiveBatch(8);
  for (const raw of batch) {
    if (!raw.messageText) {
      continue;
    }
    const parsed = JSON.parse(raw.messageText) as { jobId: string };
    jobIds.push(parsed.jobId);
    const outcome = await processBlobDeleteMessage(testCtx.db, testCtx.storage, raw.messageText);
    expect(outcome).toBe("ack");
    if (raw.messageId && raw.popReceipt) {
      await testCtx.storage.blobDeleteQueue.acknowledge(raw.messageId, raw.popReceipt);
    }
  }
  return jobIds;
}

describe("blob delete worker", () => {
  it("enqueues one job and message per version on multi-version delete", async () => {
    const agent = await authedAgent(ctx);
    const first = await uploadNew(agent, "a.pdf", minimalPdfBuffer("v1"));
    const docId = first.body.document.id;
    const v1 = first.body.document.latestVersion.id;
    await markVersionReady(ctx, docId, v1, true);
    const second = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v2"), "a.pdf");
    expect(second.status).toBe(202);
    const v2 = second.body.document.latestVersion.id;

    const del = await agent.delete(`/api/documents/${docId}`).set("Origin", TEST_ORIGIN);
    expect(del.status).toBe(204);
    const deleteJobs = await ctx.db
      .select()
      .from(blobDeletionJobs)
      .where(
        inArray(blobDeletionJobs.versionId, [v1, v2]),
      );
    const pendingDeleteJobs = deleteJobs.filter(
      (j) => j.reason === "document_deleted" && j.processedAt === null,
    );
    expect(pendingDeleteJobs).toHaveLength(2);

    const messageJobIds = await ackAllBlobDeleteMessages(ctx);
    expect(new Set(messageJobIds)).toEqual(new Set(pendingDeleteJobs.map((j) => j.id)));
  });

  it("retries transient blob delete failures then succeeds", async () => {
    let deleteCalls = 0;
    const base = createAzureBlobStore("UseDevelopmentStorage=true", ctx.containerName);
    const flaky: BlobStore = {
      ...base,
      async deleteIfExists(blobPath: string) {
        deleteCalls += 1;
        if (deleteCalls === 1) {
          throw new Error("network blip");
        }
        return base.deleteIfExists(blobPath);
      },
    };
    const flakyCtx = await createIntegrationTestContext({ storageOverrides: { blobs: flaky } });
    const agent = await authedAgent(flakyCtx);
    const uploaded = await uploadNew(agent, "transient.pdf", minimalPdfBuffer("t"));
    const docId = uploaded.body.document.id;
    const verId = uploaded.body.document.latestVersion.id;
    await markVersionReady(flakyCtx, docId, verId, true);

    const del = await agent.delete(`/api/documents/${docId}`).set("Origin", TEST_ORIGIN);
    expect(del.status).toBe(204);
    const job = (
      await flakyCtx.db.select().from(blobDeletionJobs).where(eq(blobDeletionJobs.versionId, verId))
    ).find((row) => row.reason === "document_deleted");
    expect(job).toBeTruthy();
    const msg = (await flakyCtx.storage.blobDeleteQueue.receiveBatch(1))[0];
    expect(msg?.messageText).toBeTruthy();

    const firstTry = await processBlobDeleteMessage(flakyCtx.db, flakyCtx.storage, msg!.messageText!);
    expect(firstTry).toBe("retry");
    const afterFail = (await flakyCtx.db.select().from(blobDeletionJobs).where(eq(blobDeletionJobs.id, job!.id)))[0];
    expect(afterFail?.processedAt).toBeNull();
    expect(afterFail?.attempts).toBeGreaterThan(0);

    await flakyCtx.db
      .update(blobDeletionJobs)
      .set({ dueAt: new Date(Date.now() - 1_000) })
      .where(eq(blobDeletionJobs.id, job!.id));

    const secondTry = await processBlobDeleteMessage(flakyCtx.db, flakyCtx.storage, msg!.messageText!);
    expect(secondTry).toBe("ack");
    const afterSuccess = (await flakyCtx.db.select().from(blobDeletionJobs).where(eq(blobDeletionJobs.id, job!.id)))[0];
    expect(afterSuccess?.processedAt).not.toBeNull();
    await flakyCtx.dispose();
  });

  it("acks duplicate delivery when blob is already gone", async () => {
    const agent = await authedAgent(ctx);
    const uploaded = await uploadNew(agent, "gone.pdf", minimalPdfBuffer("gone"));
    const docId = uploaded.body.document.id;
    const verId = uploaded.body.document.latestVersion.id;
    await markVersionReady(ctx, docId, verId, true);
    const session = await agent.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    const userId = session.body.user.id as string;
    const key = `users/${userId}/documents/${docId}/versions/${verId}.pdf`;

    await agent.delete(`/api/documents/${docId}`).set("Origin", TEST_ORIGIN);
    const msg = (await ctx.storage.blobDeleteQueue.receiveBatch(1))[0];
    await ctx.storage.blobs.deleteIfExists(key);
    const first = await processBlobDeleteMessage(ctx.db, ctx.storage, msg!.messageText!);
    const second = await processBlobDeleteMessage(ctx.db, ctx.storage, msg!.messageText!);
    expect(first).toBe("ack");
    expect(second).toBe("ack");
  });

  it("does not resurrect document when delete wins during blocked replacement", async () => {
    const pauseCtx = await createIntegrationTestContext();
    const agent = await authedAgent(pauseCtx);
    const seeded = await uploadNew(agent, "keep.pdf", minimalPdfBuffer("seed"));
    const docId = seeded.body.document.id;
    await markVersionReady(pauseCtx, docId, seeded.body.document.latestVersion.id, true);

    const base = createAzureBlobStore("UseDevelopmentStorage=true", pauseCtx.containerName);
    let releaseUpload!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const pausable: BlobStore = {
      ...base,
      async uploadFile(localPath, blobPath) {
        await gate;
        return base.uploadFile(localPath, blobPath);
      },
    };
    pauseCtx.storage.blobs = pausable;

    const uploadPromise = agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v2"), "keep.pdf");

    await new Promise((r) => setTimeout(r, 250));
    const del = await agent.delete(`/api/documents/${docId}`).set("Origin", TEST_ORIGIN);
    expect(del.status).toBe(204);
    releaseUpload();
    const uploadRes = await uploadPromise;
    expect(uploadRes.status).toBe(404);

    expect((await pauseCtx.db.select().from(documents).where(eq(documents.id, docId)))).toHaveLength(0);
    const guards = await pauseCtx.db
      .select()
      .from(blobDeletionJobs)
      .where(eq(blobDeletionJobs.reason, "upload_orphan_guard"));
    const pendingGuard = guards.find((g) => g.processedAt === null);
    expect(pendingGuard?.dueAt.getTime()).toBeLessThanOrEqual(Date.now() + 2_000);
    await runDispatchRecovery(pauseCtx.db, pauseCtx.storage);
    for (let round = 0; round < 4; round += 1) {
      const batch = await pauseCtx.storage.blobDeleteQueue.receiveBatch(4);
      if (batch.length === 0) {
        break;
      }
      for (const purgeMsg of batch) {
        if (!purgeMsg.messageText) {
          continue;
        }
        const outcome = await processBlobDeleteMessage(pauseCtx.db, pauseCtx.storage, purgeMsg.messageText);
        if (outcome === "ack" && purgeMsg.messageId && purgeMsg.popReceipt) {
          await pauseCtx.storage.blobDeleteQueue.acknowledge(purgeMsg.messageId, purgeMsg.popReceipt);
        }
      }
    }
    const afterPurge = await pauseCtx.db
      .select()
      .from(blobDeletionJobs)
      .where(eq(blobDeletionJobs.reason, "upload_orphan_guard"));
    expect(afterPurge.every((g) => g.processedAt !== null)).toBe(true);
    await pauseCtx.dispose();
  });
});