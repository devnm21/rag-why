import { randomUUID } from "node:crypto";
import { QueueClient } from "@azure/storage-queue";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { documentChunks, documentVersions, documents } from "./db/domain-schema.js";
import type { IngestModelProvider } from "./ingest/model-provider.js";
import { EMBEDDING_DIMENSIONS } from "./ingest/embeddings.js";
import { BriefValidationError, validateWorkerBrief } from "./ingest/worker-brief.js";
import { deleteDocumentWithCleanup } from "./repos/documents.js";
import { completeIngestVersion, tryClaimIngestWork, type IngestLeaseFence } from "./repos/ingest-worker.js";
import {
  authedAgent,
  uploadNew,
} from "./test/documents-helpers.js";
import {
  createIntegrationTestContext,
  type IntegrationTestContext,
} from "./test/integration-context.js";
import {
  DEFAULT_LEASE_SECONDS,
  QUEUE_VISIBILITY_SECONDS,
  processIngestMessage,
  type IngestWorkerDeps,
} from "./worker/process-ingest.js";

function createFakeProvider(options?: {
  failEmbedTimes?: number;
  failBriefTimes?: number;
}): IngestModelProvider {
  const state = { failEmbed: options?.failEmbedTimes ?? 0, failBrief: options?.failBriefTimes ?? 0 };
  return {
    async extractPageImage() {
      return { markdown: "| A |\n| --- |\n| x |" };
    },
    async embed(input) {
      if (state.failEmbed > 0) {
        state.failEmbed -= 1;
        throw new Error("transient embed");
      }
      const embeddings = input.texts.map((text, index) => {
        const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, dim) => {
          const seed = text.length + index * 17 + dim;
          return ((seed % 1000) - 500) / 1000;
        });
        return vector;
      });
      return { embeddings };
    },
    async generateBrief(input) {
      if (state.failBrief > 0) {
        state.failBrief -= 1;
        throw new BriefValidationError("forced");
      }
      return validateWorkerBrief({
        summary: `Summary for ${input.filename}`,
        docType: "note",
        statedEffectiveDate: null,
        starterQuestions: ["Q1?", "Q2?", "Q3?", "Q4?"],
      });
    },
  };
}

async function receiveOneIngest(ctx: IntegrationTestContext) {
  const messages = await ctx.storage.ingestQueue.receiveBatch(1, QUEUE_VISIBILITY_SECONDS);
  return messages[0] ?? null;
}

function workerDeps(ctx: IntegrationTestContext, provider: IngestModelProvider): IngestWorkerDeps {
  return {
    db: ctx.db,
    storage: ctx.storage,
    provider,
    maxUploadBytes: ctx.appEnv.MAX_UPLOAD_MB * 1024 * 1024,
    leaseSeconds: DEFAULT_LEASE_SECONDS,
  };
}

async function processUntilEmpty(ctx: IntegrationTestContext, provider: IngestModelProvider) {
  for (let i = 0; i < 20; i += 1) {
    const message = await receiveOneIngest(ctx);
    if (!message) {
      return;
    }
    const outcome = await processIngestMessage(workerDeps(ctx, provider), message);
    const popReceipt = outcome.popReceipt ?? message.popReceipt;
    if (
      (outcome.action === "ack" || outcome.action === "noop_ack") &&
      message.messageId &&
      popReceipt
    ) {
      await ctx.storage.ingestQueue.acknowledge(message.messageId, popReceipt);
    }
  }
}

describe("ingest worker integration", () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await createIntegrationTestContext();
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it("processes upload through queue to ready with source_excerpt and brief", async () => {
    const agent = await authedAgent(ctx);
    const body = Buffer.from("Hello ingest worker.\nSecond line.\n", "utf8");
    const upload = await uploadNew(agent, "worker-note.txt", body);
    expect(upload.status).toBe(202);
    const docId = upload.body.document.id as string;

    const before = await agent.get(`/api/documents/${docId}`).set("Origin", "http://localhost:3000");
    expect(before.body.document.brief).toBeNull();

    await processUntilEmpty(ctx, createFakeProvider());

    const after = await agent.get(`/api/documents/${docId}`).set("Origin", "http://localhost:3000");
    expect(after.body.document.activeVersion?.status).toBe("ready");
    expect(after.body.document.brief?.summary).toContain("worker-note");
    expect(after.body.document.brief?.starterQuestions).toHaveLength(4);

    const chunks = await ctx.db.execute<{
      text: string;
      source_excerpt: string;
    }>(sql`
      SELECT text, source_excerpt
      FROM active_document_chunks
      WHERE document_id = ${docId}::uuid
      ORDER BY chunk_index
    `);
    expect(chunks.rows.length).toBeGreaterThan(0);
    const row = chunks.rows[0];
    expect(row?.source_excerpt).toBeTruthy();
    expect(row?.text).not.toEqual(row?.source_excerpt);
  });

  it("acks stale generation without mutating the version", async () => {
    const agent = await authedAgent(ctx);
    const upload = await uploadNew(agent, "stale.txt", Buffer.from("x", "utf8"));
    const docId = upload.body.document.id as string;
    const versionId = upload.body.document.latestVersion.id as string;
    const drained = await receiveOneIngest(ctx);
    if (drained?.messageId && drained.popReceipt) {
      await ctx.storage.ingestQueue.acknowledge(drained.messageId, drained.popReceipt);
    }
    const version = await ctx.db
      .select({ generation: documentVersions.ingestGeneration })
      .from(documentVersions)
      .where(eq(documentVersions.id, versionId));
    const ownerRow = (
      await ctx.db.select({ userId: documents.userId }).from(documents).where(eq(documents.id, docId))
    )[0];
    expect(ownerRow?.userId).toBeTruthy();
    const stale = {
      userId: ownerRow!.userId,
      documentId: docId,
      versionId,
      generation: randomUUID(),
    };
    await ctx.storage.ingestQueue.publish(stale);
    const message = await receiveOneIngest(ctx);
    expect(message).toBeTruthy();
    const outcome = await processIngestMessage(workerDeps(ctx, createFakeProvider()), message!);
    expect(["ack", "noop_ack"]).toContain(outcome.action);
    const rows = await ctx.db
      .select({ status: documentVersions.status })
      .from(documentVersions)
      .where(eq(documentVersions.id, versionId));
    expect(rows[0]?.status).toBe("queued");
    expect(version[0]?.generation).toBeTruthy();
  });

  it("allows only one concurrent claim winner (atomic claim)", async () => {
    const agent = await authedAgent(ctx);
    const upload = await uploadNew(agent, "claim.txt", Buffer.from("claim race", "utf8"));
    const docId = upload.body.document.id as string;
    const versionId = upload.body.document.latestVersion.id as string;
    const owner = (
      await ctx.db.select({ userId: documents.userId }).from(documents).where(eq(documents.id, docId))
    )[0]?.userId as string;
    const generation = (
      await ctx.db
        .select({ generation: documentVersions.ingestGeneration })
        .from(documentVersions)
        .where(eq(documentVersions.id, versionId))
    )[0]?.generation as string;

    const results = await Promise.all([
      ctx.db.transaction((tx) =>
        tryClaimIngestWork(owner, docId, versionId, generation, tx, DEFAULT_LEASE_SECONDS),
      ),
      ctx.db.transaction((tx) =>
        tryClaimIngestWork(owner, docId, versionId, generation, tx, DEFAULT_LEASE_SECONDS),
      ),
    ]);

    const claimed = results.filter((r) => r.outcome === "claimed");
    expect(claimed).toHaveLength(1);
  });

  it("recovers from transient embed failure on the same generation", async () => {
    const agent = await authedAgent(ctx);
    const upload = await uploadNew(agent, "retry.txt", Buffer.from("retry body", "utf8"));
    const docId = upload.body.document.id as string;
    const versionId = upload.body.document.latestVersion.id as string;

    const provider = createFakeProvider({ failEmbedTimes: 1 });
    const message = await receiveOneIngest(ctx);
    const failOutcome = await processIngestMessage(workerDeps(ctx, provider), message!);
    expect(failOutcome.action).toBe("leave");
    const failReceipt = failOutcome.popReceipt ?? message!.popReceipt!;
    await ctx.storage.ingestQueue.renewVisibility(
      message!.messageId!,
      failReceipt,
      message!.messageText!,
      0,
    );

    const rowAfterFail = (
      await ctx.db
        .select({ status: documentVersions.status, generation: documentVersions.ingestGeneration, attempts: documentVersions.ingestClaimAttempts })
        .from(documentVersions)
        .where(eq(documentVersions.id, versionId))
    )[0];
    expect(rowAfterFail?.status).toBe("queued");
    expect(rowAfterFail?.attempts).toBe(1);

    const message2 = await receiveOneIngest(ctx);
    const okOutcome = await processIngestMessage(workerDeps(ctx, provider), message2!);
    expect(okOutcome.action).toBe("ack");
    if (message2?.messageId && okOutcome.popReceipt) {
      await ctx.storage.ingestQueue.acknowledge(message2.messageId, okOutcome.popReceipt);
    }

    const ready = (
      await ctx.db
        .select({ status: documentVersions.status })
        .from(documentVersions)
        .where(eq(documentVersions.id, versionId))
    )[0];
    expect(ready?.status).toBe("ready");
  });

  it("renews pop receipt before ack", async () => {
    const agent = await authedAgent(ctx);
    await uploadNew(agent, "renew.txt", Buffer.from("renew test", "utf8"));
    const message = await receiveOneIngest(ctx);
    expect(message?.messageId).toBeTruthy();
    const client = new QueueClient("UseDevelopmentStorage=true", ctx.ingestQueueName);
    const renewed = await ctx.storage.ingestQueue.renewVisibility(
      message!.messageId!,
      message!.popReceipt!,
      message!.messageText!,
      QUEUE_VISIBILITY_SECONDS,
    );
    await expect(
      client.deleteMessage(message!.messageId!, message!.popReceipt!),
    ).rejects.toBeTruthy();
    const outcome = await processIngestMessage(workerDeps(ctx, createFakeProvider()), {
      ...message!,
      popReceipt: renewed,
    });
    expect(outcome.action).toBe("ack");
    await client.deleteMessage(message!.messageId!, outcome.popReceipt ?? renewed);
  });

  it("does not rewind active_version_id when older version completes later", async () => {
    const agent = await authedAgent(ctx);
    const v1 = await uploadNew(agent, "order.txt", Buffer.from("version one", "utf8"));
    const docId = v1.body.document.id as string;
    const v1Id = v1.body.document.latestVersion.id as string;
    await processUntilEmpty(ctx, createFakeProvider());

    const v2Upload = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", "http://localhost:3000")
      .attach("file", Buffer.from("version two", "utf8"), "order.txt");
    expect(v2Upload.status).toBe(202);
    const v2Id = v2Upload.body.document.latestVersion.id as string;
    await processUntilEmpty(ctx, createFakeProvider());

    const activeAfterV2 = (
      await ctx.db.select({ activeVersionId: documents.activeVersionId }).from(documents).where(eq(documents.id, docId))
    )[0];
    expect(activeAfterV2?.activeVersionId).toBe(v2Id);

    const v1Generation = (
      await ctx.db
        .select({ generation: documentVersions.ingestGeneration })
        .from(documentVersions)
        .where(eq(documentVersions.id, v1Id))
    )[0]?.generation as string;
    const owner = (
      await ctx.db.select({ userId: documents.userId }).from(documents).where(eq(documents.id, docId))
    )[0]?.userId as string;

    await ctx.db
      .update(documentVersions)
      .set({ status: "queued", ingestStage: "queued", leaseExpiresAt: null })
      .where(eq(documentVersions.id, v1Id));
    await ctx.storage.ingestQueue.publish({
      userId: owner,
      documentId: docId,
      versionId: v1Id,
      generation: v1Generation,
    });
    await processUntilEmpty(ctx, createFakeProvider());

    const activeAfterLateV1 = (
      await ctx.db.select({ activeVersionId: documents.activeVersionId }).from(documents).where(eq(documents.id, docId))
    )[0];
    expect(activeAfterLateV1?.activeVersionId).toBe(v2Id);
    const v1Status = (
      await ctx.db
        .select({ status: documentVersions.status })
        .from(documentVersions)
        .where(eq(documentVersions.id, v1Id))
    )[0];
    expect(v1Status?.status).toBe("superseded");
  });

  it("does not resurrect a document deleted during processing", async () => {
    const agent = await authedAgent(ctx);
    const upload = await uploadNew(agent, "delete-mid.txt", Buffer.from("delete me", "utf8"));
    const docId = upload.body.document.id as string;
    const owner = (
      await ctx.db.select({ userId: documents.userId }).from(documents).where(eq(documents.id, docId))
    )[0]?.userId as string;

    const slowProvider: IngestModelProvider = {
      async extractPageImage() {
        return { markdown: "| A |\n| --- |\n| x |" };
      },
      async embed(input) {
        return createFakeProvider().embed(input);
      },
      async generateBrief(input) {
        await ctx.db.transaction((tx) => deleteDocumentWithCleanup(owner, docId, tx));
        return createFakeProvider().generateBrief(input);
      },
    };

    const message = await receiveOneIngest(ctx);
    const outcome = await processIngestMessage(workerDeps(ctx, slowProvider), message!);
    const doc = await ctx.db.select().from(documents).where(eq(documents.id, docId));
    expect(doc.length, `outcome=${outcome.action}`).toBe(0);
    expect(["ack", "noop_ack"]).toContain(outcome.action);
    expect(outcome.action).not.toBe("leave");
  });

  it("rolls back completion when the database transaction aborts (atomic chunk + status)", async () => {
    const agent = await authedAgent(ctx);
    const upload = await uploadNew(agent, "atomic.txt", Buffer.from("atomic rollback", "utf8"));
    const docId = upload.body.document.id as string;
    const versionId = upload.body.document.latestVersion.id as string;
    const owner = (
      await ctx.db.select({ userId: documents.userId }).from(documents).where(eq(documents.id, docId))
    )[0]?.userId as string;
    const generation = (
      await ctx.db
        .select({ generation: documentVersions.ingestGeneration })
        .from(documentVersions)
        .where(eq(documentVersions.id, versionId))
    )[0]?.generation as string;

    const claim = await ctx.db.transaction((tx) =>
      tryClaimIngestWork(owner, docId, versionId, generation, tx, DEFAULT_LEASE_SECONDS),
    );
    expect(claim.outcome).toBe("claimed");

    const seedText = "pre-existing-chunk";
    await ctx.db.insert(documentChunks).values({
      userId: owner,
      documentId: docId,
      versionId,
      chunkIndex: 0,
      text: seedText,
      sourceExcerpt: seedText,
      extractionSource: "verbatim",
      sourceLocation: { kind: "text", lineStart: 1, lineEnd: 1 },
    });

    const fence: IngestLeaseFence = {
      userId: owner,
      documentId: docId,
      versionId,
      generation,
      attempt: claim.outcome === "claimed" ? claim.attempt : 0,
    };

    const zeroVector = `[${Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0).join(",")}]`;

    await expect(
      ctx.db.transaction(async (tx) => {
        await completeIngestVersion(
          {
            fence,
            chunks: [
              {
                chunkIndex: 0,
                text: "would-be-ready",
                sourceExcerpt: "would-be-ready",
                extractionSource: "verbatim",
                sourceLocation: { kind: "text", lineStart: 1, lineEnd: 1 },
                embedding: zeroVector,
              },
            ],
            pageCount: null,
            brief: {
              summary: "Never committed",
              docType: "note",
              statedEffectiveDate: null,
              starterQuestions: ["Q1?", "Q2?", "Q3?", "Q4?"],
            },
          },
          tx,
        );
        throw new Error("forced rollback");
      }),
    ).rejects.toThrow("forced rollback");

    const version = (
      await ctx.db
        .select({ status: documentVersions.status })
        .from(documentVersions)
        .where(eq(documentVersions.id, versionId))
    )[0];
    expect(version?.status).toBe("processing");

    const chunks = await ctx.db
      .select({ text: documentChunks.text })
      .from(documentChunks)
      .where(eq(documentChunks.versionId, versionId));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe(seedText);
  });
});

describe("ingest worker retry resets claim budget", () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await createIntegrationTestContext();
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it("resets ingest_claim_attempts when user retries failed version", async () => {
    const agent = await authedAgent(ctx);
    const upload = await uploadNew(agent, "user-retry.txt", Buffer.from("x", "utf8"));
    const docId = upload.body.document.id as string;
    const versionId = upload.body.document.latestVersion.id as string;
    const beforeGen = (
      await ctx.db
        .select({ generation: documentVersions.ingestGeneration, attempts: documentVersions.ingestClaimAttempts })
        .from(documentVersions)
        .where(eq(documentVersions.id, versionId))
    )[0];

    await ctx.db
      .update(documentVersions)
      .set({
        status: "failed",
        retryable: true,
        ingestClaimAttempts: 3,
        failureMessage: "test",
      })
      .where(eq(documentVersions.id, versionId));

    const retry = await agent
      .post(`/api/documents/${docId}/versions/${versionId}/retry`)
      .set("Origin", "http://localhost:3000");
    expect(retry.status).toBe(202);

    const after = (
      await ctx.db
        .select({
          generation: documentVersions.ingestGeneration,
          attempts: documentVersions.ingestClaimAttempts,
          status: documentVersions.status,
        })
        .from(documentVersions)
        .where(eq(documentVersions.id, versionId))
    )[0];
    expect(after?.status).toBe("queued");
    expect(after?.attempts).toBe(0);
    expect(after?.generation).not.toEqual(beforeGen?.generation);
  });
});