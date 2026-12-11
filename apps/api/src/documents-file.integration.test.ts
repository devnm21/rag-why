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

  it("returns 404 for foreign or wrong-parent access", async () => {
    const owner = await authedAgent(ctx);
    const up = await uploadNew(owner, "secret.pdf", minimalPdfBuffer("secret"));
    const docId = up.body.document.id;
    const verId = up.body.document.latestVersion.id;
    const other = await authedAgent(ctx);
    expect((await other.get(`/api/documents/${docId}/versions/${verId}/file`)).status).toBe(404);
    expect(
      (await other.get(`/api/documents/${docId}/versions/${randomUUID()}/file`)).status,
    ).toBe(404);
  });
});