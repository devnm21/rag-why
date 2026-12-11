import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentVersions } from "./db/domain-schema.js";
import { runDispatchRecovery } from "./documents/dispatch.js";
import {
  assertResponseHasNoInternalUploadFields,
  authedAgent,
  drainIngestRaw,
  uploadNew,
} from "./test/documents-helpers.js";
import { minimalPdfBuffer } from "./test/pdf-fixtures.js";
import { createIntegrationTestContext, TEST_ORIGIN, type IntegrationTestContext } from "./test/integration-context.js";
import { parseQueueBodyRaw } from "./test/queue-helpers.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

describe("document uploads", () => {
  it("returns 401 on vault routes without session", async () => {
    const docId = randomUUID();
    const verId = randomUUID();
    const unauth = request(ctx.app);
    expect((await unauth.get("/api/documents")).status).toBe(401);
    expect((await unauth.get(`/api/documents/${docId}`)).status).toBe(401);
    expect((await unauth.post("/api/documents/check-upload")).status).toBe(401);
    expect((await unauth.post("/api/documents")).status).toBe(401);
    expect((await unauth.post(`/api/documents/${docId}/versions`)).status).toBe(401);
    expect((await unauth.post(`/api/documents/${docId}/versions/${verId}/retry`)).status).toBe(401);
    expect((await unauth.delete(`/api/documents/${docId}`)).status).toBe(401);
    expect((await unauth.get(`/api/documents/${docId}/versions/${verId}/file`)).status).toBe(401);
    expect((await unauth.head(`/api/documents/${docId}/versions/${verId}/file`)).status).toBe(401);
  });

  it("uploads with raw JSON queue payload and original filename", async () => {
    const agent = await authedAgent(ctx);
    const badOrigin = await agent
      .post("/api/documents")
      .set("Origin", "http://evil.example")
      .attach("file", minimalPdfBuffer("alpha"), "My Policy.pdf");
    expect(badOrigin.status).toBe(403);

    const res = await uploadNew(agent, "My Policy.pdf", minimalPdfBuffer("alpha"));
    expect(res.status).toBe(202);
    assertResponseHasNoInternalUploadFields(res.body);
    expect(res.body.document.latestVersion.originalFilename).toBe("My Policy.pdf");

    const session = await agent.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    const userId = session.body.user.id as string;
    const versionId = res.body.document.latestVersion.id as string;
    const docId = res.body.document.id as string;
    const key = `users/${userId}/documents/${docId}/versions/${versionId}.pdf`;
    expect(await ctx.storage.blobs.exists(key)).toBe(true);

    const received = await ctx.storage.ingestQueue.receiveBatch(1);
    expect(received[0]?.messageText).toBeTruthy();
    const payload = parseQueueBodyRaw(received[0]!.messageText!);
    expect(payload).toEqual({
      userId,
      documentId: docId,
      versionId,
      generation: expect.any(String),
    });
  });

  it("returns 404 for invalid document UUID", async () => {
    const agent = await authedAgent(ctx);
    const res = await agent
      .get("/api/documents/not-a-uuid")
      .set("Origin", TEST_ORIGIN);
    expect(res.status).toBe(404);
  });

  it("accepts md/txt/csv with null page counts", async () => {
    const agent = await authedAgent(ctx);
    const md = await uploadNew(agent, "notes.md", Buffer.from("# Title\n", "utf8"));
    expect(md.status).toBe(202);
    expect(md.body.document.latestVersion.pageCount).toBeNull();
    const docId = md.body.document.id;
    const verId = md.body.document.latestVersion.id;
    const file = await agent.get(`/api/documents/${docId}/versions/${verId}/file`);
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toContain("text/markdown");
    expect(file.headers["content-disposition"]).toContain("notes.md");
  });

  it("publish failure still 202 then recovery publishes once", async () => {
    let calls = 0;
    const failCtx = await createIntegrationTestContext({
      publishIngest: async () => {
        calls += 1;
        return false;
      },
    });
    const agent = await authedAgent(failCtx);
    const res = await uploadNew(agent, "retry.pdf", minimalPdfBuffer("pub"));
    expect(res.status).toBe(202);
    expect(calls).toBe(1);
    const versionId = res.body.document.latestVersion.id;
    const rows = await failCtx.db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(rows[0]?.ingestDispatchedAt).toBeNull();
    await runDispatchRecovery(failCtx.db, failCtx.storage);
    const after = await failCtx.db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    const rowAfter = after[0];
    expect(rowAfter?.ingestDispatchedAt).not.toBeNull();
    const msgs = await drainIngestRaw(failCtx);
    expect(msgs).toHaveLength(1);
    await runDispatchRecovery(failCtx.db, failCtx.storage);
    const msgs2 = await drainIngestRaw(failCtx);
    expect(msgs2).toHaveLength(0);
    await failCtx.dispose();
  });
});