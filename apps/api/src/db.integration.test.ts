import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "./db/migrate.js";
import {
  createIntegrationTestContext,
  zeroEmbeddingLiteral,
  type IntegrationTestContext,
} from "./test/integration-context.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 60_000);

afterAll(async () => {
  await ctx.dispose();
}, 60_000);

async function countUserTables(): Promise<number> {
  const result = await ctx.pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  return Number(result.rows[0]?.count ?? 0);
}

describe("database migrations and integrity", () => {
  it("applies migrations idempotently and enables vector", async () => {
    const before = await countUserTables();
    await runMigrations(ctx.databaseUrl);
  const after = await countUserTables();
    expect(after).toBe(before);

    const ext = await ctx.pool.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname = 'vector'",
    );
    expect(ext.rowCount).toBe(1);
  });

  it("rejects cross-owner version references", async () => {
    const ownerA = `user_${randomUUID()}`;
    const ownerB = `user_${randomUUID()}`;
    const docA = randomUUID();
    const docB = randomUUID();
    const versionB = randomUUID();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'A', $2, true, now(), now()), ($3, 'B', $4, true, now(), now())`,
      [ownerA, `${ownerA}@example.com`, ownerB, `${ownerB}@example.com`],
    );
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem)
       VALUES ($1, $2, 'Doc A', 'doc-a'), ($3, $4, 'Doc B', 'doc-b')`,
      [docA, ownerA, docB, ownerB],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
       VALUES ($1, $2, $3, 1, 'ready', 'ready')`,
      [versionB, docB, ownerB],
    );

    await expect(
      ctx.pool.query(
        `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
         VALUES ($1, $2, $3, 1, 'ready', 'ready')`,
        [randomUUID(), docB, ownerA],
      ),
    ).rejects.toThrow();
  });

  it("rejects active_version_id pointing at another document", async () => {
    const owner = `user_${randomUUID()}`;
    const docA = randomUUID();
    const docB = randomUUID();
    const versionOnB = randomUUID();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Owner', $2, true, now(), now())`,
      [owner, `${owner}@example.com`],
    );
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem)
       VALUES ($1, $2, 'A', 'a'), ($3, $2, 'B', 'b')`,
      [docA, owner, docB],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
       VALUES ($1, $2, $3, 1, 'ready', 'ready')`,
      [versionOnB, docB, owner],
    );

    await expect(
      ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
        versionOnB,
        docA,
      ]),
    ).rejects.toThrow();
  });

  it("cascades document deletion through versions and chunks", async () => {
    const owner = `user_${randomUUID()}`;
    const docId = randomUUID();
    const versionId = randomUUID();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Owner', $2, true, now(), now())`,
      [owner, `${owner}@example.com`],
    );
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem)
       VALUES ($1, $2, 'Cascade', 'cascade')`,
      [docId, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
       VALUES ($1, $2, $3, 1, 'ready', 'ready')`,
      [versionId, docId, owner],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
      versionId,
      docId,
    ]);
    await ctx.pool.query(
      `INSERT INTO document_chunks (chunk_index, version_id, document_id, user_id, text, extraction_source, source_location, embedding)
       VALUES (0, $1, $2, $3, 'chunk', 'verbatim', '{}'::jsonb, $4::vector)`,
      [versionId, docId, owner, zeroEmbeddingLiteral()],
    );

    await ctx.pool.query(`DELETE FROM documents WHERE id = $1`, [docId]);

    const versions = await ctx.pool.query(`SELECT 1 FROM document_versions WHERE document_id = $1`, [
      docId,
    ]);
    const chunks = await ctx.pool.query(`SELECT 1 FROM document_chunks WHERE document_id = $1`, [
      docId,
    ]);
    expect(versions.rowCount).toBe(0);
    expect(chunks.rowCount).toBe(0);
  });

  it("allows deleting a document with only a prospective version", async () => {
    const owner = `user_${randomUUID()}`;
    const docId = randomUUID();
    const versionId = randomUUID();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Owner', $2, true, now(), now())`,
      [owner, `${owner}@example.com`],
    );
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem)
       VALUES ($1, $2, 'Prospective', 'prospective')`,
      [docId, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
       VALUES ($1, $2, $3, 1, 'processing', 'extracting')`,
      [versionId, docId, owner],
    );

    await ctx.pool.query(`DELETE FROM documents WHERE id = $1`, [docId]);
    const leftover = await ctx.pool.query(`SELECT 1 FROM document_versions WHERE id = $1`, [
      versionId,
    ]);
    expect(leftover.rowCount).toBe(0);
  });

  it("rejects deleting the active version directly", async () => {
    const owner = `user_${randomUUID()}`;
    const docId = randomUUID();
    const versionId = randomUUID();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Owner', $2, true, now(), now())`,
      [owner, `${owner}@example.com`],
    );
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem)
       VALUES ($1, $2, 'Active', 'active')`,
      [docId, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
       VALUES ($1, $2, $3, 1, 'ready', 'ready')`,
      [versionId, docId, owner],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
      versionId,
      docId,
    ]);

    await expect(
      ctx.pool.query(`DELETE FROM document_versions WHERE id = $1`, [versionId]),
    ).rejects.toThrow();
  });

  it("exposes indexes for vector, tsvector, and tenant-version btree", async () => {
    const indexes = await ctx.pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'document_chunks'
       ORDER BY indexname`,
    );
    const names = indexes.rows.map((row) => row.indexname);
    expect(names.some((name) => name.includes("embedding") && name.includes("hnsw"))).toBe(true);
    expect(names.some((name) => name.includes("content") && name.includes("gin"))).toBe(true);
    expect(names).toContain("document_chunks_user_version_idx");
  });

  it("filters active_document_chunks by ready active version only", async () => {
    const owner = `user_${randomUUID()}`;
    const docId = randomUUID();
    const v1 = randomUUID();
    const v2 = randomUUID();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Owner', $2, true, now(), now())`,
      [owner, `${owner}@example.com`],
    );
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem)
       VALUES ($1, $2, 'Versions', 'versions')`,
      [docId, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
       VALUES
         ($1, $3, $4, 1, 'ready', 'ready'),
         ($2, $3, $4, 2, 'processing', 'extracting')`,
      [v1, v2, docId, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_chunks (chunk_index, version_id, document_id, user_id, text, extraction_source, source_location, embedding)
       VALUES
         (0, $1, $3, $4, 'v1 chunk', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $5::vector),
         (0, $2, $3, $4, 'v2 chunk', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $5::vector)`,
      [v1, v2, docId, owner, zeroEmbeddingLiteral()],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [v1, docId]);

    let rows = await ctx.pool.query<{ text: string }>(
      `SELECT text FROM active_document_chunks WHERE document_id = $1`,
      [docId],
    );
    expect(rows.rows.map((r) => r.text)).toEqual(["v1 chunk"]);

    await ctx.pool.query(
      `UPDATE document_versions SET status = 'ready', ingest_stage = 'ready' WHERE id = $1`,
      [v2],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [v2, docId]);

    rows = await ctx.pool.query<{ text: string }>(
      `SELECT text FROM active_document_chunks WHERE document_id = $1`,
      [docId],
    );
    expect(rows.rows.map((r) => r.text)).toEqual(["v2 chunk"]);
  });

  it("never leaks another tenant via the view", async () => {
    const ownerA = `user_${randomUUID()}`;
    const ownerB = `user_${randomUUID()}`;
    const docA = randomUUID();
    const docB = randomUUID();
    const verA = randomUUID();
    const verB = randomUUID();

    await ctx.pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'A', $2, true, now(), now()), ($3, 'B', $4, true, now(), now())`,
      [ownerA, `${ownerA}@example.com`, ownerB, `${ownerB}@example.com`],
    );
    for (const [docId, verId, owner] of [
      [docA, verA, ownerA],
      [docB, verB, ownerB],
    ] as const) {
      await ctx.pool.query(
        `INSERT INTO documents (id, user_id, title, filename_stem)
         VALUES ($1, $2, 'Doc', 'doc')`,
        [docId, owner],
      );
      await ctx.pool.query(
        `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
         VALUES ($1, $2, $3, 1, 'ready', 'ready')`,
        [verId, docId, owner],
      );
      await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
        verId,
        docId,
      ]);
      await ctx.pool.query(
        `INSERT INTO document_chunks (chunk_index, version_id, document_id, user_id, text, extraction_source, source_location, embedding)
         VALUES (0, $1, $2, $3, $4, 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $5::vector)`,
        [verId, docId, owner, `${owner}-chunk`, zeroEmbeddingLiteral()],
      );
    }

    const forA = await ctx.pool.query(`SELECT user_id FROM active_document_chunks WHERE user_id = $1`, [
      ownerA,
    ]);
    expect(forA.rowCount).toBe(1);
    expect(forA.rows[0]?.user_id).toBe(ownerA);
  });
});