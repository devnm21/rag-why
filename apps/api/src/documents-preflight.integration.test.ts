import { randomUUID } from "node:crypto";
import { count } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blobDeletionJobs, documentVersions, documents } from "./db/domain-schema.js";
import {
  authedAgent,
  drainIngestRaw,
  markVersionReady,
  uploadNew,
} from "./test/documents-helpers.js";
import { corruptPdfBuffer, encryptedPdfBuffer, minimalPdfBuffer, multiPagePdfBuffer } from "./test/pdf-fixtures.js";
import { createIntegrationTestContext, TEST_ORIGIN, type IntegrationTestContext } from "./test/integration-context.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext({ envOverrides: { MAX_PAGES_PER_DOC: 2 } });
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

describe("document preflight", () => {
  it("matches stem side-effect free and validates PDF cases", async () => {
    const owner = await authedAgent(ctx);
    const seed = await uploadNew(owner, "refund_policy.pdf", minimalPdfBuffer("seed"));
    expect(seed.status).toBe(202);
    await drainIngestRaw(ctx);
    await markVersionReady(ctx, seed.body.document.id, seed.body.document.latestVersion.id, true);

    const docsBefore = await ctx.db.select({ value: count() }).from(documents);
    const versionsBefore = await ctx.db.select({ value: count() }).from(documentVersions);
    const jobsBefore = await ctx.db.select({ value: count() }).from(blobDeletionJobs);
    const queueBefore = await ctx.storage.ingestQueue.peekLength();

    const res = await owner
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer("v2"), "Refund_Policy_v2.pdf");
    expect(res.status).toBe(200);
    expect(res.body.normalizedStem).toBe("refund_policy");
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.file.pageCount).toBe(1);
    expect(res.body.document).toBeUndefined();

    const docsAfter = await ctx.db.select({ value: count() }).from(documents);
    expect(docsAfter[0]?.value).toBe(docsBefore[0]?.value);
    expect((await ctx.db.select({ value: count() }).from(documentVersions))[0]?.value).toBe(
      versionsBefore[0]?.value,
    );
    expect((await ctx.db.select({ value: count() }).from(blobDeletionJobs))[0]?.value).toBe(
      jobsBefore[0]?.value,
    );
    expect(await ctx.storage.ingestQueue.peekLength()).toBe(queueBefore);

    const locked = await owner
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", encryptedPdfBuffer(), "locked.pdf");
    expect(locked.status).toBe(422);
    expect(locked.body.error.code).toBe("PDF_PASSWORD_PROTECTED");

    const corrupt = await owner
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", corruptPdfBuffer(), "bad.pdf");
    expect(corrupt.status).toBe(422);
    expect(corrupt.body.error.code).toBe("PDF_CORRUPT");

    const tooManyPages = await owner
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", multiPagePdfBuffer(3), "big.pdf");
    expect(tooManyPages.status).toBe(422);
    expect(tooManyPages.body.error.code).toBe("PAGE_LIMIT_EXCEEDED");

    const foreign = await authedAgent(ctx);
    const foreignCheck = await foreign
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer(), "Refund_Policy_v2.pdf");
    expect(foreignCheck.body.matches).toHaveLength(0);
  });

  it("rejects empty, unsupported extension, invalid multipart", async () => {
    const agent = await authedAgent(ctx);
    const empty = await agent
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", Buffer.alloc(0), "empty.pdf");
    expect(empty.status).toBe(422);
    expect(empty.body.error.code).toBe("EMPTY_FILE");

    const badExt = await agent
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", minimalPdfBuffer(), "virus.exe");
    expect(badExt.status).toBe(422);

    const notMultipart = await agent
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .send({ hello: "world" });
    expect(notMultipart.status).toBe(422);
    expect(notMultipart.body.error.code).toBe("INVALID_MULTIPART");
  });

  it("accepts the inclusive size limit and rejects the next byte without storing a document", async () => {
    const small = await createIntegrationTestContext({
      envOverrides: { MAX_UPLOAD_MB: 1 },
    });
    try {
      const agent = await authedAgent(small);
      const limit = 1024 * 1024;
      const preflight = (bytes: number) => agent
        .post("/api/documents/check-upload")
        .set("Origin", TEST_ORIGIN)
        .attach("file", Buffer.alloc(bytes, "a"), "sample.txt");

      const exact = await preflight(limit);
      expect(exact.status).toBe(200);
      expect(exact.body.file.sizeBytes).toBe(limit);

      const oversized = await preflight(limit + 1);
      expect(oversized.status).toBe(413);
      expect(oversized.body.error.code).toBe("FILE_TOO_LARGE");
      expect((await small.db.select({ value: count() }).from(documents))[0]?.value).toBe(0);
    } finally {
      await small.dispose();
    }
  });

  it("rejects invalid UTF-8 text", async () => {
    const agent = await authedAgent(ctx);
    const invalid = Buffer.from([0xff, 0xfe, 0x68, 0x69]);
    const res = await agent
      .post("/api/documents/check-upload")
      .set("Origin", TEST_ORIGIN)
      .attach("file", invalid, "bad.txt");
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("UNSUPPORTED_FILE_TYPE");
  });
});
