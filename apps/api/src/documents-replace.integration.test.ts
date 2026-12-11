import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentVersions } from "./db/domain-schema.js";
import {
  authedAgent,
  drainIngestRaw,
  markVersionReady,
  uploadNew,
} from "./test/documents-helpers.js";
import { minimalPdfBuffer } from "./test/pdf-fixtures.js";
import { createIntegrationTestContext, TEST_ORIGIN, type IntegrationTestContext } from "./test/integration-context.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext({ envOverrides: { MAX_DOCS_PER_USER: 4 } });
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

describe("replacement uploads", () => {
  it("keeps active v1 and queues v2 with conflicts", async () => {
    const agent = await authedAgent(ctx);
    const first = await uploadNew(agent, "doc.pdf", minimalPdfBuffer("v1"));
    const docId = first.body.document.id;
    const v1 = first.body.document.latestVersion.id;
    await markVersionReady(ctx, docId, v1, true);

    const second = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v2"), "doc.pdf");
    expect(second.status).toBe(202);
    expect(second.body.document.activeVersion.versionNumber).toBe(1);
    expect(second.body.document.latestVersion.versionNumber).toBe(2);
    expect(second.body.document.latestVersion.originalFilename).toBe("doc.pdf");

    const v1File = await agent.get(`/api/documents/${docId}/versions/${v1}/file`);
    const v2 = second.body.document.latestVersion.id;
    const v2File = await agent.get(`/api/documents/${docId}/versions/${v2}/file`);
    expect(v1File.status).toBe(200);
    expect(v2File.status).toBe(200);
    expect(v1File.body.equals(minimalPdfBuffer("v1"))).toBe(true);

    const same = await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v1"), "doc.pdf");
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

  it("allocates distinct version numbers concurrently", async () => {
    const agent = await authedAgent(ctx);
    const first = await uploadNew(agent, "c.pdf", minimalPdfBuffer("base"));
    const docId = first.body.document.id;
    await markVersionReady(ctx, docId, first.body.document.latestVersion.id, true);
    const [a, b] = await Promise.all([
      agent
        .post(`/api/documents/${docId}/versions`)
        .set("Origin", TEST_ORIGIN)
        .attach("file", minimalPdfBuffer("c1"), "c.pdf"),
      agent
        .post(`/api/documents/${docId}/versions`)
        .set("Origin", TEST_ORIGIN)
        .attach("file", minimalPdfBuffer("c2"), "c.pdf"),
    ]);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    const nums = new Set([a.body.document.latestVersion.versionNumber, b.body.document.latestVersion.versionNumber]);
    expect(nums.size).toBe(2);
  });

  it("enforces quota concurrently for new documents", async () => {
    const quotaCtx = await createIntegrationTestContext({ envOverrides: { MAX_DOCS_PER_USER: 2 } });
    const agent = await authedAgent(quotaCtx);
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        agent.post("/api/documents").set("Origin", TEST_ORIGIN).attach("file", minimalPdfBuffer(`q${index}`), `d${index}.pdf`),
      ),
    );
    const ok = results.filter((r) => r.status === 202);
    const denied = results.filter((r) => r.status === 409);
    expect(ok.length).toBeLessThanOrEqual(2);
    expect(denied.length).toBeGreaterThan(0);
    await quotaCtx.dispose();
  });

  it("retry matrix and foreign lineage 404", async () => {
    const agent = await authedAgent(ctx);
    const doc = await uploadNew(agent, "r.pdf", minimalPdfBuffer("fail"));
    const docId = doc.body.document.id;
    const latestId = doc.body.document.latestVersion.id;
    await ctx.db
      .update(documentVersions)
      .set({ status: "failed", retryable: true, failureMessage: "oops" })
      .where(eq(documentVersions.id, latestId));
    await drainIngestRaw(ctx);

    const retry = await agent
      .post(`/api/documents/${docId}/versions/${latestId}/retry`)
      .set("Origin", TEST_ORIGIN)
      .send({});
    expect(retry.status).toBe(202);
    const gen1 = (await ctx.db.select().from(documentVersions).where(eq(documentVersions.id, latestId)))[0]
      ?.ingestGeneration;
    const msgs1 = await drainIngestRaw(ctx);
    expect(msgs1).toHaveLength(1);
    const retry2 = await agent
      .post(`/api/documents/${docId}/versions/${latestId}/retry`)
      .set("Origin", TEST_ORIGIN)
      .send({});
    expect(retry2.status).toBe(202);
    const gen2 = (await ctx.db.select().from(documentVersions).where(eq(documentVersions.id, latestId)))[0]
      ?.ingestGeneration;
    expect(gen2).toBe(gen1);
    expect(await drainIngestRaw(ctx)).toHaveLength(0);

    await ctx.db
      .update(documentVersions)
      .set({ status: "failed", retryable: false, failureMessage: "nope" })
      .where(eq(documentVersions.id, latestId));
    const notRetry = await agent
      .post(`/api/documents/${docId}/versions/${latestId}/retry`)
      .set("Origin", TEST_ORIGIN)
      .send({});
    expect(notRetry.status).toBe(409);

    const multi = await uploadNew(agent, "m.pdf", minimalPdfBuffer("m1"));
    const multiDocId = multi.body.document.id;
    const v1Id = multi.body.document.latestVersion.id;
    await markVersionReady(ctx, multiDocId, v1Id, true);
    const v2Upload = await agent
      .post(`/api/documents/${multiDocId}/versions`)
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("m2"), "m.pdf");
    expect(v2Upload.status).toBe(202);
    const v2Id = v2Upload.body.document.latestVersion.id;
    await ctx.db
      .update(documentVersions)
      .set({ status: "failed", retryable: true, failureMessage: "old" })
      .where(eq(documentVersions.id, v1Id));
    const notLatest = await agent
      .post(`/api/documents/${multiDocId}/versions/${v1Id}/retry`)
      .set("Origin", TEST_ORIGIN)
      .send({});
    expect(notLatest.status).toBe(409);
    expect(notLatest.body.error.code).toBe("VERSION_NOT_LATEST");
    expect(v2Id).not.toBe(v1Id);

    const wrongParent = await agent
      .post(`/api/documents/${randomUUID()}/versions/${latestId}/retry`)
      .set("Origin", TEST_ORIGIN)
      .send({});
    expect(wrongParent.status).toBe(404);
  });
});