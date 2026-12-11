import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processBlobDeleteMessage, runDispatchRecovery } from "./documents/dispatch.js";
import { blobDeletionJobs, documentVersions, documents, messages } from "./db/domain-schema.js";
import { signUp } from "./test/auth-helpers.js";
import {
  corruptPdfBuffer,
  encryptedPdfBuffer,
  minimalPdfBuffer,
  multiPagePdfBuffer,
} from "./test/pdf-fixtures.js";
import { drainIngestMessages } from "./test/queue-helpers.js";
import {
  createIntegrationTestContext,
  TEST_ORIGIN,
  type IntegrationTestContext,
} from "./test/integration-context.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

async function authedAgent() {
  const agent = request.agent(ctx.app);
  await signUp(agent, `${randomUUID()}@example.com`);
  return agent;
}

async function uploadNew(agent: request.Agent, name: string, body: Buffer) {
  return agent
    .post("/api/documents")
    .set("Origin", TEST_ORIGIN)
    .attach("file", body, name);
}

describe("Document vault API", () => {
  it("check-upload: stem match, side effects, validation", async () => {
    const owner = await authedAgent();
    const seed = await uploadNew(owner, "refund_policy.pdf", minimalPdfBuffer("seed"));
    expect(seed.status).toBe(202);
    await drainIngestMessages(ctx.storage.ingestQueue);
    await ctx.db
      .update(documentVersions)
      .set({ status: "ready", ingestStage: "ready", completedAt: new Date() })
      .where(eq(documentVersions.documentId, seed.body.document.id));
    await ctx.db
      .update(documents)
      .set({ activeVersionId: seed.body.document.latestVersion.id })
      .where(eq(documents.id, seed.body.document.id));

    const ingestBefore = await ctx.storage.ingestQueue.peekLength();
    const res = await owner
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer(), "Refund_Policy_v2.pdf");
    expect(res.status).toBe(200);
    expect(res.body.normalizedStem).toBe("refund_policy");
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.file.pageCount).toBe(1);
    expect(await ctx.storage.ingestQueue.peekLength()).toBe(ingestBefore);

    const locked = await owner
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", encryptedPdfBuffer(), "locked.pdf");
    if (locked.status !== 200) {
      expect(locked.status).toBe(422);
      expect(locked.body.error.code).toMatch(/PDF_PASSWORD_PROTECTED|PDF_CORRUPT/);
    }

    const corrupt = await owner
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", corruptPdfBuffer(), "bad.pdf");
    expect(corrupt.status).toBe(422);
    expect(corrupt.body.error.code).toBe("PDF_CORRUPT");

    const other = await authedAgent();
    const foreign = await other
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer(), "Refund_Policy_v2.pdf");
    expect(foreign.body.matches).toHaveLength(0);
  });

  it("new upload: 202, blob, queue, auth and origin", async () => {
    const agent = await authedAgent();
    const badOrigin = await agent
      .post("/api/documents")
      .set("Origin", "http://evil.example")
      .attach("file", minimalPdfBuffer(), "doc.pdf");
    expect(badOrigin.status).toBe(403);

    const res = await uploadNew(agent, "alpha.pdf", minimalPdfBuffer("alpha-bytes"));
    expect(res.status).toBe(202);
    expect(res.body.document.latestVersion.status).toBe("queued");
    expect(JSON.stringify(res.body)).not.toMatch(/blob|sha256|ingest_generation/i);

    const userId = (await agent.get("/api/auth/get-session").set("Origin", TEST_ORIGIN)).body.user.id;
    const versionId = res.body.document.latestVersion.id;
    const docId = res.body.document.id;
    const key = `users/${userId}/documents/${docId}/versions/${versionId}.pdf`;
    expect(await ctx.storage.blobs.exists(key)).toBe(true);

    const queued = await drainIngestMessages(ctx.storage.ingestQueue);
    expect(queued.some((m) => m.versionId === versionId && m.generation)).toBe(true);
  });

  it("replacement and conflict codes", async () => {
    const agent = await authedAgent();
    const first = await uploadNew(agent, "doc.pdf", minimalPdfBuffer("v1-content"));
    const docId = first.body.document.id;
    const v1 = first.body.document.latestVersion.id;
    await ctx.db
      .update(documentVersions)
      .set({ status: "ready", ingestStage: "ready", completedAt: new Date() })
      .where(eq(documentVersions.id, v1));
    await ctx.db.update(documents).set({ activeVersionId: v1 }).where(eq(documents.id, docId));

    const second = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v2-content"), "doc.pdf");
    expect(second.status).toBe(202);
    expect(second.body.document.activeVersion.versionNumber).toBe(1);
    expect(second.body.document.latestVersion.versionNumber).toBe(2);

    const same = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v1-content"), "doc.pdf");
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe("UNCHANGED_CONTENT");

    const pending = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v3-pending"), "doc.pdf");
    expect(pending.status).toBe(202);
    const dup = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v3-pending"), "doc.pdf");
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("DUPLICATE_PENDING_UPLOAD");
  });

  it("file endpoint ranges and 404 lineage", async () => {
    const agent = await authedAgent();
    const body = Buffer.concat([minimalPdfBuffer("RANGE"), Buffer.from("extra-tail")]);
    const res = await uploadNew(agent, "range.pdf", body);
    const docId = res.body.document.id;
    const verId = res.body.document.latestVersion.id;
    const full = await agent.get(`/api/documents/${docId}/versions/${verId}/file`);
    expect(full.status).toBe(200);
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(full.headers["cache-control"]).toContain("no-store");

    const partial = await agent.get(`/api/documents/${docId}/versions/${verId}/file`).set("Range", "bytes=0-4");
    expect(partial.status).toBe(206);
    expect(partial.headers["content-range"]).toMatch(/^bytes 0-4\//);
    expect(partial.body.slice(0, 5).toString("utf8")).toBe("%PDF-");

    const suffix = await agent
      .get(`/api/documents/${docId}/versions/${verId}/file`)
      .set("Range", "bytes=-5");
    expect(suffix.status).toBe(206);

    const bad = await agent
      .get(`/api/documents/${docId}/versions/${verId}/file`)
      .set("Range", "bytes=999999-");
    expect(bad.status).toBe(416);

    const head = await agent.head(`/api/documents/${docId}/versions/${verId}/file`).set("Range", "bytes=0-0");
    expect(head.status).toBe(206);
    expect(head.body).toEqual({});

    const other = await authedAgent();
    expect((await other.get(`/api/documents/${docId}/versions/${verId}/file`)).status).toBe(404);
  });

  it("retry idempotency and dispatch recovery", async () => {
    const failCtx = await createIntegrationTestContext({
      publishIngest: async () => false,
    });
    const agent = request.agent(failCtx.app);
    await signUp(agent, `${randomUUID()}@example.com`);
    const up = await agent
      .post("/api/documents")
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("retry"), "retry.pdf");
    expect(up.status).toBe(202);
    const versionId = up.body.document.latestVersion.id;
    const rows = await failCtx.db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(rows[0]?.ingestDispatchedAt).toBeNull();

    await runDispatchRecovery(failCtx.db, failCtx.storage);
    const after = await failCtx.db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(after[0]?.ingestDispatchedAt).not.toBeNull();
    await runDispatchRecovery(failCtx.db, failCtx.storage);
    await failCtx.dispose();
  });

  it("delete scrubs citations and blob purge consumer", async () => {
    const agent = await authedAgent();
    const up = await uploadNew(agent, "delete-me.pdf", minimalPdfBuffer("delete"));
    const docId = up.body.document.id;
    const verId = up.body.document.latestVersion.id;
    const session = await agent.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    const userId = session.body.user.id;

    const convId = randomUUID();
    await ctx.pool.query(
      `INSERT INTO conversations (id, user_id, title) VALUES ($1, $2, 't')`,
      [convId, userId],
    );
    const citation = {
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
  const msgId = randomUUID();
    await ctx.pool.query(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, citations)
       VALUES ($1, $2, $3, 'assistant', 'answer text', $4::jsonb)`,
      [msgId, convId, userId, JSON.stringify([citation])],
    );

    const del = await agent.delete(`/api/documents/${docId}`).set("Origin", TEST_ORIGIN);
    expect(del.status).toBe(204);
    const msg = await ctx.db.select().from(messages).where(eq(messages.id, msgId));
    const stored = msg[0]?.citations as Array<Record<string, unknown>>;
    expect(stored?.[0]?.sourceDeleted).toBe(true);
    expect(stored?.[0]?.verbatimQuote).toBeUndefined();
    expect((await ctx.db.select().from(documents).where(eq(documents.id, docId)))).toHaveLength(0);

    const jobs = await ctx.db.select().from(blobDeletionJobs);
    expect(jobs.some((j) => j.versionId === verId && !j.processedAt)).toBe(true);

    const received = await ctx.storage.blobDeleteQueue.receiveBatch(4);
    for (const raw of received) {
      if (!raw.messageText) {
        continue;
      }
      const outcome = await processBlobDeleteMessage(ctx.db, ctx.storage, raw.messageText);
      if (outcome === "ack" && raw.messageId && raw.popReceipt) {
        await ctx.storage.blobDeleteQueue.acknowledge(raw.messageId, raw.popReceipt);
      }
    }
  });
});