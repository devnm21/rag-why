import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embeddingVectorLiteral } from "../ingest/embeddings.js";
import { createIntegrationTestContext, type IntegrationTestContext } from "../test/integration-context.js";
import { retrieveScopedChunks } from "./retrieval.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 60_000);

afterAll(async () => {
  await ctx.dispose();
}, 60_000);

function unitVector(index: number): number[] {
  const values = Array.from({ length: 1536 }, () => 0);
  values[index] = 1;
  return values;
}

async function insertUser(userId: string): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'U', $2, true, now(), now())`,
    [userId, `${userId}@example.com`],
  );
}

async function seedReadyDocument(input: {
  userId: string;
  documentId: string;
  versionId: string;
  title: string;
  chunks: Array<{
    chunkId?: string;
    chunkIndex: number;
    text: string;
    sourceExcerpt: string | null;
    embedding: number[];
    location: object;
  }>;
}): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO documents (id, user_id, title, filename_stem)
     VALUES ($1, $2, $3, 'file')`,
    [input.documentId, input.userId, input.title],
  );
  await ctx.pool.query(
    `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
     VALUES ($1, $2, $3, 1, 'ready', 'ready', 'policy.txt')`,
    [input.versionId, input.documentId, input.userId],
  );
  await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
    input.versionId,
    input.documentId,
  ]);
  for (const chunk of input.chunks) {
    const chunkId = chunk.chunkId ?? randomUUID();
    await ctx.pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'verbatim', $8::jsonb, $9::vector)`,
      [
        chunkId,
        chunk.chunkIndex,
        input.versionId,
        input.documentId,
        input.userId,
        chunk.text,
        chunk.sourceExcerpt,
        JSON.stringify(chunk.location),
        embeddingVectorLiteral(chunk.embedding),
      ],
    );
  }
}

describe("retrieveScopedChunks", () => {
  it("keeps dense results when PostgreSQL rejects a formatted text query", async () => {
    const userId = `user_${randomUUID()}`;
    const documentId = randomUUID();
    const versionId = randomUUID();
    const embedding = unitVector(0);
    const text = "| Service tier | Handling fee (USD) |\n|--------------|--------------------|\n| Aurora | $15 [source](https://example.com/fees) |";
    await insertUser(userId);
    await seedReadyDocument({
      userId,
      documentId,
      versionId,
      title: "Fee schedule",
      chunks: [{
        chunkIndex: 0,
        text: "Aurora has a handling fee.",
        sourceExcerpt: "Aurora has a handling fee.",
        embedding,
        location: { kind: "text", lineStart: 1, lineEnd: 1 },
      }],
    });

    await expect(ctx.pool.query("select websearch_to_tsquery('english', $1)", [text]))
      .rejects.toThrow(/tsquery (?:is too complex|stack too small)/);
    const result = await retrieveScopedChunks(userId, [documentId], { text, embedding }, ctx.db, {
      includeLegRankings: true,
    });
    expect(result.hits.map((hit) => hit.versionId)).toEqual([versionId]);
    expect(result.legRankings?.lexicalIds).toEqual([]);
  });

  it("rejects empty scope, blank query, and bad embeddings", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    await seedReadyDocument({
      userId: user,
      documentId: doc,
      versionId: ver,
      title: "Secret Title",
      chunks: [
        {
          chunkIndex: 0,
          text: "body",
          sourceExcerpt: "body",
          embedding: unitVector(0),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
      ],
    });

    await expect(
      retrieveScopedChunks(user, [], { text: "q", embedding: unitVector(0) }, ctx.db),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_SCOPE" });

    await expect(
      retrieveScopedChunks(user, [doc], { text: "   ", embedding: unitVector(0) }, ctx.db),
    ).rejects.toMatchObject({ code: "INVALID_RETRIEVAL_QUERY" });

    await expect(
      retrieveScopedChunks(user, [doc], { text: "q", embedding: [Number.NaN] }, ctx.db),
    ).rejects.toMatchObject({ code: "INVALID_RETRIEVAL_QUERY" });

    await expect(
      retrieveScopedChunks(user, ["not-a-uuid"], { text: "q", embedding: unitVector(0) }, ctx.db),
    ).rejects.toMatchObject({ status: 404, message: "Document not found" });
  });

  it("returns 404 for foreign or missing ids without leaking titles", async () => {
    const ownerA = `user_${randomUUID()}`;
    const ownerB = `user_${randomUUID()}`;
    await insertUser(ownerA);
    await insertUser(ownerB);
    const docB = randomUUID();
    const verB = randomUUID();
    await seedReadyDocument({
      userId: ownerB,
      documentId: docB,
      versionId: verB,
      title: "Tenant B Private",
      chunks: [
        {
          chunkIndex: 0,
          text: "b-only",
          sourceExcerpt: "b-only",
          embedding: unitVector(1),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
      ],
    });

    let err: unknown;
    try {
      await retrieveScopedChunks(ownerA, [docB], { text: "b-only", embedding: unitVector(1) }, ctx.db);
    } catch (error) {
      err = error;
    }
    expect(err).toMatchObject({ status: 404, message: "Document not found" });
    expect(JSON.stringify(err)).not.toContain("Tenant B Private");

    const docA = randomUUID();
    const verA = randomUUID();
    await seedReadyDocument({
      userId: ownerA,
      documentId: docA,
      versionId: verA,
      title: "A",
      chunks: [],
    });
    const missing = randomUUID();
    await expect(
      retrieveScopedChunks(ownerA, [docA, missing], { text: "q", embedding: unitVector(0) }, ctx.db),
    ).rejects.toMatchObject({ status: 404, message: "Document not found" });
  });

  it("returns 409 when an owned document is not ready", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'X', 'x')`,
      [doc, user],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage)
       VALUES ($1, $2, $3, 1, 'processing', 'extracting')`,
      [ver, doc, user],
    );
    await expect(
      retrieveScopedChunks(user, [doc], { text: "q", embedding: unitVector(0) }, ctx.db),
    ).rejects.toMatchObject({ status: 409, code: "SCOPE_NOT_READY", message: "Document is not ready" });
  });

  it("retrieves only active ready chunks for the owner", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const v1 = randomUUID();
    const v2 = randomUUID();
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'Doc', 'doc')`,
      [doc, user],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
       VALUES ($1, $3, $4, 1, 'ready', 'ready', 'a.txt'),
              ($2, $3, $4, 2, 'ready', 'ready', 'b.txt')`,
      [v1, v2, doc, user],
    );
    const oldChunk = randomUUID();
    const newChunk = randomUUID();
    await ctx.pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, 0, $2, $4, $5, 'BETTER_MATCH_OLD', 'old-excerpt', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $6::vector),
              ($3, 0, $7, $4, $5, 'weaker new', 'new-excerpt', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $8::vector)`,
      [
        oldChunk,
        v1,
        newChunk,
        doc,
        user,
        embeddingVectorLiteral(unitVector(2)),
        v2,
        embeddingVectorLiteral(unitVector(3)),
      ],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [v2, doc]);

    const result = await retrieveScopedChunks(
      user,
      [doc],
      { text: "BETTER_MATCH_OLD", embedding: unitVector(2) },
      ctx.db,
    );
    expect(result.hits.map((hit) => hit.chunkId)).toEqual([newChunk]);
    expect(result.hits[0]?.sourceExcerpt).toBe("new-excerpt");
  });

  it("skips null source_excerpt chunks", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    await seedReadyDocument({
      userId: user,
      documentId: doc,
      versionId: ver,
      title: "Legacy",
      chunks: [
        {
          chunkIndex: 0,
          text: "legacy text must not quote",
          sourceExcerpt: null,
          embedding: unitVector(4),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
      ],
    });
    const result = await retrieveScopedChunks(
      user,
      [doc],
      { text: "legacy", embedding: unitVector(4) },
      ctx.db,
    );
    expect(result.hits).toEqual([]);
  });

  it("fuses lexical identifier and vector neighbors", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    const idChunk = randomUUID();
    const refundChunk = randomUUID();
    await seedReadyDocument({
      userId: user,
      documentId: doc,
      versionId: ver,
      title: "Mix",
      chunks: [
        {
          chunkId: idChunk,
          chunkIndex: 0,
          text: "Columns: id\nZXQ4419 token",
          sourceExcerpt: "ZXQ4419 token",
          embedding: unitVector(10),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
        {
          chunkId: refundChunk,
          chunkIndex: 1,
          text: "Customer refunded yesterday",
          sourceExcerpt: "Customer refunded yesterday",
          embedding: unitVector(11),
          location: { kind: "text", lineStart: 2, lineEnd: 2 },
        },
      ],
    });

    const idResult = await retrieveScopedChunks(
      user,
      [doc],
      { text: "ZXQ4419", embedding: unitVector(10) },
      ctx.db,
    );
    expect(idResult.hits[0]?.chunkId).toBe(idChunk);
    expect(idResult.hits[0]?.retrievalText).toContain("Columns:");
    expect(idResult.hits[0]?.sourceExcerpt).toBe("ZXQ4419 token");
    expect(idResult.hits[0]?.sourceExcerpt).not.toContain("Columns:");
    expect(idResult.hits[0]?.originalFilename).toBe("policy.txt");
    expect(idResult.hits[0]?.title).toBe("Mix");

    const cross = await retrieveScopedChunks(
      user,
      [doc],
      { text: "ZXQ4419", embedding: unitVector(11) },
      ctx.db,
    );
    expect(cross.hits[0]?.chunkId).toBe(idChunk);

    const stemResult = await retrieveScopedChunks(
      user,
      [doc],
      { text: "refund", embedding: unitVector(0) },
      ctx.db,
    );
    expect(stemResult.hits[0]?.chunkId).toBe(refundChunk);
  });

  it("returns empty list for valid scope with no overlap", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    await seedReadyDocument({
      userId: user,
      documentId: doc,
      versionId: ver,
      title: "Sparse",
      chunks: [
        {
          chunkIndex: 0,
          text: "alpha-only corpus text",
          sourceExcerpt: "alpha-only corpus text",
          embedding: unitVector(20),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
      ],
    });
    await ctx.pool.query(`UPDATE document_chunks SET embedding = NULL WHERE document_id = $1`, [
      doc,
    ]);
    const result = await retrieveScopedChunks(
      user,
      [doc],
      { text: "zzzznomatch", embedding: unitVector(21) },
      ctx.db,
    );
    expect(result.hits).toEqual([]);
  });

  it("keeps snapshot scope when active version swaps mid-transaction", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const v1 = randomUUID();
    const v2 = randomUUID();
    const chunkV1 = randomUUID();
    const chunkV2 = randomUUID();
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'Swap', 'swap')`,
      [doc, user],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
       VALUES ($1, $3, $4, 1, 'ready', 'ready', 'v1.txt'),
              ($2, $3, $4, 2, 'ready', 'ready', 'v2.txt')`,
      [v1, v2, doc, user],
    );
    await ctx.pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, 0, $2, $4, $5, 'v1-body', 'v1-excerpt', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $6::vector),
              ($3, 0, $7, $4, $5, 'v2-body', 'v2-excerpt', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $8::vector)`,
      [
        chunkV1,
        v1,
        chunkV2,
        doc,
        user,
        embeddingVectorLiteral(unitVector(30)),
        v2,
        embeddingVectorLiteral(unitVector(31)),
      ],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [v1, doc]);

    const first = await retrieveScopedChunks(
      user,
      [doc],
      { text: "v1-body", embedding: unitVector(30) },
      ctx.db,
      {
        onScopeResolved: async () => {
          await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [v2, doc]);
        },
      },
    );
    expect(first.hits[0]?.chunkId).toBe(chunkV1);

    const second = await retrieveScopedChunks(
      user,
      [doc],
      { text: "v2-body", embedding: unitVector(31) },
      ctx.db,
    );
    expect(second.hits[0]?.chunkId).toBe(chunkV2);
  });
});
