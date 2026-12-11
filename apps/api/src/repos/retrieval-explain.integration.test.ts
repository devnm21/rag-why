import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createIntegrationTestContext,
  zeroEmbeddingLiteral,
  type IntegrationTestContext,
} from "../test/integration-context.js";
import { explainDenseRecallPlan, explainHnswEligibilityProbe } from "./retrieval.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 60_000);

afterAll(async () => {
  await ctx.dispose();
}, 60_000);

describe("retrieveScopedChunks EXPLAIN", () => {
  it("records inlined view plans and HNSW on the large fixture", async () => {
    const user = `user_${randomUUID()}`;
    const doc = randomUUID();
    const ver = randomUUID();
    const vector = zeroEmbeddingLiteral();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'U', $2, true, now(), now())`,
      [user, `${user}@example.com`],
    );
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'Plan', 'plan')`,
      [doc, user],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
       VALUES ($1, $2, $3, 1, 'ready', 'ready', 'plan.txt')`,
      [ver, doc, user],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [ver, doc]);
    await ctx.pool.query(
      `INSERT INTO document_chunks (chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES (0, $1, $2, $3, 'plan probe 0', 'plan probe 0', 'verbatim', $4::jsonb, $5::vector)`,
      [
        ver,
        doc,
        user,
        JSON.stringify({ kind: "text", lineStart: 1, lineEnd: 1 }),
        vector,
      ],
    );

    const smallNatural = await explainDenseRecallPlan(ctx.db, user, [doc], [ver], vector, false);
    const smallForced = await explainDenseRecallPlan(ctx.db, user, [doc], [ver], vector, true);
    expect(smallNatural.toLowerCase()).toContain("document_versions");
    expect(smallForced.toLowerCase()).toContain("document_versions");

    await ctx.pool.query(
      `INSERT INTO document_chunks (chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       SELECT g, $1, $2, $3, 'plan probe ' || g, 'plan probe ' || g, 'verbatim',
         jsonb_build_object('kind', 'text', 'lineStart', g + 1, 'lineEnd', g + 1),
         $4::vector
       FROM generate_series(1, 2999) AS g`,
      [ver, doc, user, vector],
    );
    await ctx.pool.query("ANALYZE document_chunks");
    await ctx.pool.query("ANALYZE documents");
    await ctx.pool.query("ANALYZE document_versions");

    const largeNatural = await explainDenseRecallPlan(ctx.db, user, [doc], [ver], vector, false);
    const largeForced = await explainDenseRecallPlan(ctx.db, user, [doc], [ver], vector, true);
    const probe = await explainHnswEligibilityProbe(ctx.db, user, vector);

    expect(largeNatural.toLowerCase()).toContain("document_versions");
    expect(largeForced.toLowerCase()).toContain("document_versions");
    expect(largeNatural).toContain("document_chunks_embedding_hnsw_idx");
    expect(largeForced).toContain("document_chunks_embedding_hnsw_idx");
    expect(smallNatural).not.toContain("document_chunks_embedding_hnsw_idx");
    expect(smallForced).not.toContain("document_chunks_embedding_hnsw_idx");
    expect(probe).toContain("document_chunks_embedding_hnsw_idx");
    expect(probe.toLowerCase()).not.toContain("document_versions");
  }, 120_000);
});
