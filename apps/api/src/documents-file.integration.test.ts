import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authedAgent, uploadNew } from "./test/documents-helpers.js";
import { minimalPdfBuffer } from "./test/pdf-fixtures.js";
import { createIntegrationTestContext, type IntegrationTestContext } from "./test/integration-context.js";
let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

describe("document file endpoint", () => {
  it("serves bytes, ranges, disposition, and multi-range 200", async () => {
    const agent = await authedAgent(ctx);
    const body = minimalPdfBuffer("RANGE");
    const res = await uploadNew(agent, "shown-name.pdf", body);
    const docId = res.body.document.id;
    const verId = res.body.document.latestVersion.id;

    const full = await agent.get(`/api/documents/${docId}/versions/${verId}/file`);
    expect(full.status).toBe(200);
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(full.headers["cache-control"]).toContain("no-store");
    expect(full.headers["x-content-type-options"]).toBe("nosniff");
    expect(full.headers["content-disposition"]).toContain("shown-name.pdf");
    expect(Number(full.headers["content-length"])).toBe(body.length);

    const partial = await agent
      .get(`/api/documents/${docId}/versions/${verId}/file`)
      .set("Range", "bytes=0-4");
    expect(partial.status).toBe(206);
    expect(partial.headers["content-range"]).toMatch(/^bytes 0-4\//);
    expect(partial.body.slice(0, 5).toString("utf8")).toBe("%PDF-");

    const suffix = await agent
      .get(`/api/documents/${docId}/versions/${verId}/file`)
      .set("Range", `bytes=-5`);
    expect(suffix.status).toBe(206);
    const lastFive = body.subarray(body.length - 5);
    expect(suffix.headers["content-range"]).toBe(`bytes ${body.length - 5}-${body.length - 1}/${body.length}`);
    expect(Buffer.from(suffix.body).equals(lastFive)).toBe(true);

    const open = await agent
      .get(`/api/documents/${docId}/versions/${verId}/file`)
      .set("Range", "bytes=5-");
    expect(open.status).toBe(206);
    expect(open.headers["content-range"]).toBe(`bytes 5-${body.length - 1}/${body.length}`);
    expect(open.body.length).toBe(body.length - 5);
    expect(Buffer.from(open.body).equals(body.subarray(5))).toBe(true);

    const multi = await agent
      .get(`/api/documents/${docId}/versions/${verId}/file`)
      .set("Range", "bytes=0-1,2-3");
    expect(multi.status).toBe(200);
    expect(Number(multi.headers["content-length"])).toBe(body.length);

    const bad = await agent
      .get(`/api/documents/${docId}/versions/${verId}/file`)
      .set("Range", "bytes=999999-");
    expect(bad.status).toBe(416);
    expect(bad.headers["content-range"]).toBe(`bytes */${body.length}`);

    const head = await agent.head(`/api/documents/${docId}/versions/${verId}/file`).set("Range", "bytes=0-0");
    expect(head.status).toBe(206);
    expect(head.body).toEqual({});
  });

  it("returns 404 for foreign or wrong-parent access without opening blobs", async () => {
    const spyCtx = await createIntegrationTestContext();
    const realBlobs = spyCtx.storage.blobs;
    let openRangeCalls = 0;
    spyCtx.storage.blobs = {
      ...realBlobs,
      async openRange(blobPath, start, count) {
        openRangeCalls += 1;
        return realBlobs.openRange(blobPath, start, count);
      },
    };
    try {
      const owner = await authedAgent(spyCtx);
      const up = await uploadNew(owner, "secret.pdf", minimalPdfBuffer("secret"));
      const docId = up.body.document.id;
      const verId = up.body.document.latestVersion.id;
      const other = await authedAgent(spyCtx);
      openRangeCalls = 0;
      expect((await other.get(`/api/documents/${docId}/versions/${verId}/file`)).status).toBe(404);
      expect(openRangeCalls).toBe(0);
      expect(
        (await other.get(`/api/documents/${docId}/versions/${randomUUID()}/file`)).status,
      ).toBe(404);
      expect(openRangeCalls).toBe(0);
      const ok = await owner.get(`/api/documents/${docId}/versions/${verId}/file`);
      expect(ok.status).toBe(200);
      expect(openRangeCalls).toBe(1);
    } finally {
      await spyCtx.dispose();
    }
  });
});